// Every podium-reporter the server has heard from (issue #142, SPEC 7.2 and 7.7). One row per machine and reporter (#849), keyed on the
// machine id the reporter sends, or on its source address when it sends none. Retention does not touch the
// table, so a reporter outlives its sessions; only the Admin removes one, or the forget-by-age setting (#167). A reporter that stops is "silent", which is all the server can
// know: it cannot tell a reporter that is turned off from one that cannot reach it. All statements are parameterized.
import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { checkReporter } from '../../fleet/compat.js';
import { chunksOf } from '../batches.js';
import { clampPage, likeTerm } from './people.js';
import type { PeerReporterLookup, ReporterRef } from '../../fleet/peerTypes.js';
import { checkTime, keyOf, REFUSED_TOKEN_RETAIN_MS, type CredentialKind, type RefusedTokenReporter, apartKeyOf, SOURCE_MAX, canonicalReporterName, storedReporterNames, REPORTING_MS, IDLE_MS, type ReporterState, REPORTER_STATES, type ReporterSort, ADMIN_SECRET, sameAccount, type ReporterSeen, type ReporterRow, type ReporterList, type ReporterDetail, type ReporterVersionCount, type ReporterPlatformCount, type IgnoreKind, IGNORE_KINDS, type IgnoreRule, type IgnoreTarget, type ForgetSetting } from '../rows.js';
const MAX_REJECTED = 200;
const SHOWN_REJECTED = 20;
const DAY_MS = 24 * 60 * 60_000;
/** After a start, reporters are not forgotten for this long, so a long outage does not empty the list before anyone could report. */
const FORGET_GRACE_MS = 60 * 60_000;
const MAX_PATTERN = 120;
const MAX_FORGET_DAYS = 3650;
const DEFAULT_FORGET_DAYS = 30;
const SORTS: readonly ReporterSort[] = ['state', 'name', 'who', 'token', 'ver', 'last', 'sessions'];

interface DbReporter {
  key: string;
  kind: 'mod' | 'hooks';
  reporter_name: string;
  machine_id: string | null;
  machine_name: string | null;
  source_address: string | null;
  owner: string | null;
  owner_id: number | null;
  credential: string | null;
  credential_kind: CredentialKind | null;
  reporter_version: string;
  reporter_build: string | null;
  reporter_nightly: string | null;
  engine_version: string | null;
  first_seen_at: number;
  last_seen_at: number;
  os: string | null;
  peers: number | null;
  state: ReporterState;
  sessions: number;
  live: number;
  project: string | null;
}

type DbPeerRef = Pick<DbReporter, 'key' | 'machine_name' | 'owner' | 'owner_id' | 'credential' | 'credential_kind' | 'os' | 'peers' | 'reporter_version' | 'reporter_build' | 'reporter_nightly' | 'reporter_name'>;

/** The state, in SQL, from the last report, the time the server started, now and the store's reporting threshold (`:reportingMs`, #1623). */
const STATE_SQL = `CASE WHEN r.last_seen_at < :started THEN 'restart'
  WHEN :now - r.last_seen_at < :reportingMs THEN 'reporting'
  WHEN :now - r.last_seen_at < ${IDLE_MS} THEN 'idle' ELSE 'silent' END`;
/** The project of the newest session a reporter reported: what an unnamed reporter is called. */
const PROJECT_SQL = `SELECT COALESCE(s.repo_name, s.name) FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
  WHERE x.reporter_key = r.key ORDER BY s.last_seen_at DESC, s.id DESC LIMIT 1`;
const NAME_SQL = `COALESCE(r.machine_name, CASE r.kind WHEN 'hooks' THEN 'Hooks only' ELSE COALESCE((${PROJECT_SQL}), r.source_address, 'Unnamed reporter') END)`;
const SESSIONS_SQL = 'SELECT COUNT(*) FROM reporter_sessions x WHERE x.reporter_key = r.key';
const LIVE_SQL = `SELECT COUNT(*) FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
  WHERE x.reporter_key = r.key AND s.ended_at IS NULL AND s.dropped_at IS NULL`;
const ORDER: Record<ReporterSort, string> = {
  state: `CASE state WHEN 'reporting' THEN 0 WHEN 'idle' THEN 1 WHEN 'silent' THEN 2 ELSE 3 END`,
  name: `lower(${NAME_SQL.replace(/r\./g, 'q.')})`,
  who: `lower(COALESCE(q.owner, 'Unassigned'))`,
  token: `CASE WHEN q.credential = '${ADMIN_SECRET}' THEN 0 ELSE 1 END, q.credential`,
  ver: 'q.reporter_version',
  last: 'q.last_seen_at',
  sessions: 'q.sessions',
};

export class ReporterStore {
  private readonly stmts = new Map<string, StatementSync>();
  private rejections: { source: string; t: number; reason: string }[] = [];

  constructor(
    readonly db: DatabaseSync,
    /** When the server started: a reporter last heard before this has not reported since the restart. */
    private readonly startedAt: number,
    /** How long a reporter heard from stays "reporting" (`REPORTING_MS` unless the store was opened with another, #1623). */
    private readonly reportingMs: number = REPORTING_MS,
  ) {}

  /** The values STATE_SQL reads besides `:now`. */
  private get stateParams() {
    return { started: this.startedAt, reportingMs: this.reportingMs };
  }

  private stmt(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** The key a reporter is known by. */
  static keyOf(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'reporterName'>): string {
    return keyOf(s);
  }

  /**
   * The key one account on a machine is filed under (#221). Two accounts on a machine report the same machine id, so
   * the first one keeps the machine id as its key (rows and ignore rules made before this stay valid) and each
   * other account gets `<machine id>#<owner>`. A reporter with no machine id is keyed by `keyOf` alone.
   */
  private accountKey(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'owner' | 'ownerId' | 'reporterName'>): string {
    const own = ReporterStore.keyOf(s);
    if (!s.machineId) return own;
    const apart = apartKeyOf(s);
    const has = (key: string) => this.stmt('SELECT owner, owner_id FROM reporters WHERE key = ?').get(key) as { owner: string | null; owner_id: number | null } | undefined;
    if (has(apart)) return apart;
    const bare = has(own);
    return !bare || sameAccount(bare, s) ? own : apart;
  }

  /**
   * The key an earlier report of the same session was filed under, for a reporter that sends no machine id. A session
   * belongs to one reporter, so a report from a new source address that carries a known session is the same reporter
   * on a new address (a container that restarted), not a new one (issue #166). The oldest row wins.
   */
  private knownKey(s: ReporterSeen): string | undefined {
    if (s.machineId) return undefined;
    // A byte comparison, not LIKE: SQLite's LIKE folds ASCII case and PostgreSQL's does not (#943).
    const prefix = s.kind === 'hooks' ? 'hooks:' : 'addr:';
    // A row made before the rename holds the legacy name (#967).
    const names = storedReporterNames(s.reporterName);
    const hit = this.stmt(
      `SELECT r.key FROM reporter_sessions x JOIN reporters r ON r.key = x.reporter_key
       WHERE x.session_id = ? AND r.machine_id IS NULL AND r.kind = ? AND r.reporter_name IN (?, ?) AND substr(r.key, 1, ?) = ? ORDER BY r.first_seen_at, r.key LIMIT 1`,
    ).get(s.sessionId, s.kind, ...names, prefix.length, prefix) as { key: string } | undefined;
    return hit?.key;
  }

  /** Every key a report from this sender can be known by: its own, and the row that already holds its session (#166). */
  keysFor(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'sessionId' | 'reporterName'> & { owner?: string | null; ownerId?: number | null }): string[] {
    const own = ReporterStore.keyOf(s);
    const known = this.knownKey(s as ReporterSeen);
    const account = this.accountKey({ ...s, owner: s.owner ?? null });
    // The machine id comes first, so a rule on it covers every account on the machine (#221).
    // The per-account form is always included, so a rule on `<machine id>#<owner>` still turns that account away when its row is keyed on the bare machine id.
    const apart = s.machineId ? [apartKeyOf(s)] : [];
    // A rule on the bare machine id also covers a reporter other than the Claude Code one on that machine (#849).
    const machine = s.machineId ? [s.machineId] : [];
    return [...new Set([own, account, ...machine, ...apart, ...(known ? [known] : [])])];
  }

  /** Notes one accepted report: creates the reporter or updates it, and links the session. Returns the reporter's key. */
  record(s: ReporterSeen, now: number): string {
    const own = ReporterStore.keyOf(s);
    const known = this.knownKey(s);
    const key = known ?? this.accountKey(s);
    // A row made for this address before a known session turned up here is the same reporter: fold it in.
    if (known && known !== own) this.merge(own, known);
    this.takeover(key, s);
    const peers = s.peers === undefined || s.peers === null ? null : Number(s.peers);
    this.stmt(
      `INSERT INTO reporters (key, kind, reporter_name, machine_id, machine_name, source_address, owner, owner_id, credential, credential_kind, reporter_version, engine_version, first_seen_at, last_seen_at, reporter_build, reporter_nightly, os, peers)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET kind = excluded.kind, reporter_name = excluded.reporter_name, machine_name = excluded.machine_name, source_address = excluded.source_address,
         owner = excluded.owner, owner_id = excluded.owner_id, credential = excluded.credential, credential_kind = excluded.credential_kind, reporter_version = excluded.reporter_version,
         engine_version = excluded.engine_version, last_seen_at = excluded.last_seen_at,
         reporter_build = excluded.reporter_build, reporter_nightly = excluded.reporter_nightly,
         os = COALESCE(excluded.os, os), peers = COALESCE(excluded.peers, peers)`,
    ).run(
      key,
      s.kind,
      canonicalReporterName(s.reporterName),
      s.machineId,
      s.machineName?.slice(0, 64) ?? null,
      s.source?.slice(0, SOURCE_MAX) ?? null,
      s.owner,
      s.ownerId ?? null,
      s.credential,
      s.credentialKind ?? null,
      s.version.slice(0, 64),
      s.engineVersion?.slice(0, 64) ?? null,
      now,
      now,
      s.build ?? null,
      s.nightly ?? null,
      s.os?.slice(0, 80) ?? null,
      peers,
    );
    this.stmt(
      `INSERT INTO reporter_sessions (reporter_key, session_id, peers) VALUES (?, ?, ?)
       ON CONFLICT(reporter_key, session_id) DO UPDATE SET peers = COALESCE(excluded.peers, peers)`,
    ).run(key, s.sessionId, peers);
    // A person's reporter that now connects with a certificate is no longer a refused token reporter (#684): its record goes, by machine name when the record has one, and by source address only when it has none (two machines behind one address do not clear each other).
    if (s.credentialKind === 'certificate' && s.ownerId !== undefined && s.ownerId !== null) {
      this.stmt('DELETE FROM reporter_refusals WHERE person_id = ? AND ((machine_name IS NOT NULL AND machine_name = ?) OR (machine_name IS NULL AND source_address = ?))').run(s.ownerId, s.machineName?.slice(0, 64) ?? null, s.source?.slice(0, SOURCE_MAX) ?? null);
    }
    // The reporter takes part while any live session does (#838): a session that reports false (a `claude -p` run) leaves it On.
    if (peers === 0) {
      this.stmt(
        `UPDATE reporters SET peers = 1 WHERE key = ? AND EXISTS (
           SELECT 1 FROM reporter_sessions x WHERE x.reporter_key = reporters.key AND x.peers = 1 AND x.session_id != ?
             AND NOT EXISTS (SELECT 1 FROM sessions v WHERE v.id = x.session_id AND (v.ended_at IS NOT NULL OR v.dropped_at IS NOT NULL)))`,
      ).run(key, s.sessionId);
    }
    return key;
  }

  /**
   * Reporters as orchestrator messaging needs them (#347): one by key, and one owner's, compared case-insensitively. The
   * owner's read on My reporters also gets each one's state and last report, from the same STATE_SQL as the Admin's list (#415).
   */
  peerLookup(): PeerReporterLookup {
    const ref = (r: DbPeerRef): ReporterRef => ({
      key: r.key,
      machine: r.machine_name ?? r.key,
      owner: r.owner,
      ownerId: r.owner_id,
      adminSecret: r.credential === ADMIN_SECRET,
      credentialKind: r.credential_kind,
      os: r.os,
      peers: r.peers === null ? null : r.peers === 1,
      version: r.reporter_version,
      build: r.reporter_build,
      nightly: r.reporter_nightly,
      reporterName: canonicalReporterName(r.reporter_name),
    });
    const cols = 'key, machine_name, owner, owner_id, credential, credential_kind, os, peers, reporter_version, reporter_build, reporter_nightly, reporter_name';
    // A person's reporters are the rows that carry the person's id (#1284): a row with none (the admin secret's, or one whose person was deleted) is nobody's.
    const mine = `owner_id = :ownerId AND kind = 'mod' ORDER BY lower(COALESCE(machine_name, key)), key`;
    return {
      startedAt: this.startedAt,
      ofOwnerSeen: (ownerId, now) =>
        ownerId === null
          ? []
          : (this.stmt(`SELECT ${cols}, last_seen_at, ${STATE_SQL} AS state FROM reporters r WHERE ${mine}`).all({ ownerId, now, ...this.stateParams }) as unknown as (DbPeerRef & Pick<DbReporter, 'last_seen_at' | 'state'>)[]).map(
              (r) => ({ ...ref(r), state: r.state, lastSeenAt: r.last_seen_at, compat: checkReporter(r.reporter_version, canonicalReporterName(r.reporter_name)) }),
            ),
      get: (key) => {
        // Mod reporters only, as ofOwner: a hooks-only reporter has no orchestrator to message, so no right can name it.
        const r = this.stmt(`SELECT ${cols} FROM reporters WHERE key = ? AND kind = 'mod'`).get(key) as DbPeerRef | undefined;
        return r ? ref(r) : null;
      },
      // order-insensitive: the reporters are put into a map by key.
      getMany: (keys) => chunksOf([...new Set(keys)]).flatMap((part) => (this.db.prepare(`SELECT ${cols} FROM reporters WHERE kind = 'mod' AND key IN (${part.map(() => '?').join(', ')})`).all(...part) as unknown as DbPeerRef[]).map(ref)),
      ofOwner: (ownerId) => (ownerId === null ? [] : (this.stmt(`SELECT ${cols} FROM reporters WHERE ${mine}`).all({ ownerId }) as unknown as DbPeerRef[]).map(ref)),
    };
  }

  /** Whether any reporter has ever reported to this server: an existing install, for the TLS defaults (#589). */
  hasAny(): boolean {
    return this.stmt('SELECT 1 FROM reporters LIMIT 1').get() !== undefined;
  }

  /** Moves `from`'s session links to `into`, keeps the earlier first-seen time, and drops `from`. */
  private merge(from: string, into: string): void {
    this.stmt('INSERT OR IGNORE INTO reporter_sessions (reporter_key, session_id, peers) SELECT ?, session_id, peers FROM reporter_sessions WHERE reporter_key = ?').run(into, from);
    this.stmt('UPDATE reporters SET first_seen_at = MIN(first_seen_at, COALESCE((SELECT first_seen_at FROM reporters WHERE key = ?), first_seen_at)) WHERE key = ?').run(from, into);
    this.stmt('DELETE FROM reporters WHERE key = ?').run(from);
  }

  /**
   * A reporter row that changes hands starts clean (#1284). When a report comes for a key whose row belongs to another account (a different person's id, or a row with no id that a person now
   * claims, as when a newcomer takes a deleted person's name and reports from the same machine), the row's links, rights, requests and session links are cleared before the new owner is written, so
   * the newcomer inherits none of what the earlier holder had. The messages stay with the earlier owner's id, which no one now holds.
   */
  private takeover(key: string, s: ReporterSeen): void {
    const had = this.stmt('SELECT owner, owner_id FROM reporters WHERE key = ?').get(key) as { owner: string | null; owner_id: number | null } | undefined;
    if (!had || sameAccount(had, s)) return;
    this.stmt('DELETE FROM peer_rights WHERE from_key = ? OR to_key = ?').run(key, key);
    this.stmt('DELETE FROM peer_requests WHERE from_key = ? OR to_key = ?').run(key, key);
    this.stmt('DELETE FROM reporter_sessions WHERE reporter_key = ?').run(key);
  }

  /** Keeps a short, memory-only list of refused reports by source address, for the detail view. The reason is one of the server's own fixed phrases. */
  rejected(source: string | null, reason: string, now: number): void {
    if (!source) return;
    this.rejections.push({ source, t: now, reason: reason.slice(0, 200) });
    if (this.rejections.length > MAX_REJECTED) this.rejections.splice(0, this.rejections.length - MAX_REJECTED);
  }

  /** Remembers a token reporter refused over HTTP, by person and source address (#684). */
  noteRefusedToken(r: { personId: number; source: string; reason: string }, now: number): void {
    checkTime(now, 'A refusal time');
    const source = r.source.slice(0, SOURCE_MAX);
    this.stmt('DELETE FROM reporter_refusals WHERE last_at < ?').run(now - REFUSED_TOKEN_RETAIN_MS);
    const machine = this.stmt('SELECT machine_name FROM reporters WHERE owner_id = ? AND source_address = ? AND machine_name IS NOT NULL ORDER BY last_seen_at DESC, key LIMIT 1').get(r.personId, source) as { machine_name: string } | undefined;
    this.stmt(
      `INSERT INTO reporter_refusals (person_id, source_address, machine_name, reason, first_at, last_at, refusals) VALUES (?, ?, ?, ?, ?, ?, 1)
       ON CONFLICT(person_id, source_address) DO UPDATE SET machine_name = COALESCE(excluded.machine_name, reporter_refusals.machine_name), reason = excluded.reason, last_at = excluded.last_at, refusals = reporter_refusals.refusals + 1`,
    ).run(r.personId, source, machine?.machine_name ?? null, r.reason.slice(0, 200), now, now);
  }

  /** The person's refused token reporters, newest refusal first (#684). */
  refusedTokenReporters(personId: number, now: number): RefusedTokenReporter[] {
    const rows = this.stmt('SELECT source_address AS source, machine_name, reason, first_at, last_at, refusals FROM reporter_refusals WHERE person_id = ? AND last_at > ? ORDER BY last_at DESC, source_address').all(personId, now - REFUSED_TOKEN_RETAIN_MS) as {
      source: string; machine_name: string | null; reason: string; first_at: number; last_at: number; refusals: number;
    }[];
    return rows.map((x) => ({ source: x.source, machineName: x.machine_name, reason: x.reason, firstAt: x.first_at, lastAt: x.last_at, count: Number(x.refusals) }));
  }

  private toRow(r: DbReporter): ReporterRow {
    return {
      key: r.key,
      state: r.state,
      name: r.machine_name ?? (r.kind === 'hooks' ? 'Hooks only' : (r.project ?? r.source_address ?? 'Unnamed reporter')),
      named: r.machine_name !== null,
      who: r.owner ?? 'Unassigned',
      whoId: r.owner_id ?? null,
      credential: r.credential,
      adminSecret: r.credential === ADMIN_SECRET,
      credentialKind: r.credential_kind,
      version: r.reporter_version,
      build: r.reporter_build,
      nightly: r.reporter_nightly,
      reporterName: canonicalReporterName(r.reporter_name),
      compat: checkReporter(r.reporter_version, canonicalReporterName(r.reporter_name)),
      firstSeenAt: r.first_seen_at,
      lastSeenAt: r.last_seen_at,
      sessions: r.sessions,
      live: r.live,
      os: r.os,
      peers: r.peers === null ? null : r.peers === 1,
    };
  }

  /** The query behind `list` and `keys`: the filtered rows with their state, the parameters, and the state filter. */
  private view(opts: { q?: string; state?: string; admin?: boolean }, now: number) {
    const q = (opts.q ?? '').trim().slice(0, 100);
    const state = REPORTER_STATES.find((s) => s === opts.state);
    const base = { now, ...this.stateParams };
    const where: string[] = [];
    const params: Record<string, string | number> = { ...base };
    if (opts.admin) {
      where.push('r.credential = :adminSecret');
      params.adminSecret = ADMIN_SECRET;
    }
    if (q) {
      where.push(`(lower(${NAME_SQL}) LIKE :like ESCAPE '\\' OR lower(COALESCE(r.owner, 'unassigned')) LIKE :like ESCAPE '\\'
        OR lower(COALESCE(r.source_address, '')) LIKE :like ESCAPE '\\' OR lower(COALESCE(r.machine_id, '')) LIKE :like ESCAPE '\\'
        OR lower(r.reporter_version) LIKE :like ESCAPE '\\')`);
      params.like = likeTerm(q);
    }
    const sub = `SELECT r.*, ${STATE_SQL} AS state, (${SESSIONS_SQL}) AS sessions, (${LIVE_SQL}) AS live, (${PROJECT_SQL}) AS project FROM reporters r${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    const filter = state ? ' WHERE q.state = :state' : '';
    if (state) params.state = state;
    return { sub, params, filter, base };
  }

  list(opts: { page?: number; pageSize?: number; q?: string; state?: string; sort?: string; dir?: number; admin?: boolean }, now: number): ReporterList {
    const { page, pageSize } = clampPage(opts);
    const sort = SORTS.find((s) => s === opts.sort) ?? 'last';
    const dir = opts.dir !== undefined ? (opts.dir > 0 ? 'ASC' : 'DESC') : sort === 'last' ? 'DESC' : 'ASC';
    const { sub, params, filter, base } = this.view(opts, now);

    const counts: ReporterList['counts'] = { all: 0, reporting: 0, idle: 0, silent: 0, restart: 0 };
    // order-insensitive: the rows are counted per state into an object.
    for (const c of this.stmt(`SELECT ${STATE_SQL} AS state, COUNT(*) AS n FROM reporters r GROUP BY state`).all(base) as unknown as { state: ReporterState; n: number }[]) {
      counts[c.state] = c.n;
      counts.all += c.n;
    }

    const total = (this.stmt(`SELECT COUNT(*) AS n FROM (${sub}) q${filter}`).get(params) as { n: number }).n;
    const rows = this.stmt(`SELECT q.* FROM (${sub}) q${filter} ORDER BY ${ORDER[sort]} ${dir}, q.key LIMIT :limit OFFSET :offset`).all({
      ...params,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }) as unknown as DbReporter[];
    return { total, page, pageSize, rows: rows.map((r) => this.toRow(r)), counts, serverStartedAt: this.startedAt, adminSecret: (this.stmt('SELECT COUNT(*) AS n FROM reporters WHERE credential = ?').get(ADMIN_SECRET) as { n: number }).n };
  }

  /** Every key a filtered view holds, not one page of it: what "select all in this filter" removes. */
  keys(opts: { q?: string; state?: string; admin?: boolean }, now: number): string[] {
    const { sub, params, filter } = this.view(opts, now);
    return (this.stmt(`SELECT q.key FROM (${sub}) q${filter} ORDER BY q.key`).all(params) as unknown as { key: string }[]).map((r) => r.key);
  }

  get(key: string, now: number, opts: { page?: number; pageSize?: number } = {}): ReporterDetail | undefined {
    const r = this.stmt(
      `SELECT r.*, ${STATE_SQL} AS state, (${SESSIONS_SQL}) AS sessions, (${LIVE_SQL}) AS live, (${PROJECT_SQL}) AS project FROM reporters r WHERE r.key = :key`,
    ).get({ key, now, ...this.stateParams }) as unknown as DbReporter | undefined;
    if (!r) return undefined;
    const { page, pageSize } = clampPage(opts);
    const recentTotal = (
      this.stmt('SELECT COUNT(*) AS n FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id WHERE x.reporter_key = ?').get(key) as { n: number }
    ).n;
    const recent = this.stmt(
      `SELECT s.id, s.name, s.status, s.last_seen_at, s.cost_usd FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
       WHERE x.reporter_key = ? ORDER BY s.last_seen_at DESC, s.id LIMIT ? OFFSET ?`,
    ).all(key, pageSize, (page - 1) * pageSize) as unknown as { id: string; name: string; status: string; last_seen_at: number; cost_usd: number | null }[];
    const rejected = r.source_address
      ? this.rejections
          .filter((x) => x.source === r.source_address)
          .slice(-SHOWN_REJECTED)
          .reverse()
          .map((x) => ({ t: x.t, reason: x.reason }))
      : [];
    return {
      ...this.toRow(r),
      serverStartedAt: this.startedAt,
      kind: r.kind,
      machineId: r.machine_id,
      source: r.source_address,
      credential: r.credential,
      engineVersion: r.engine_version,
      recent: recent.map((s) => ({ id: s.id, name: s.name, status: s.status, lastSeenAt: s.last_seen_at, costUsd: s.cost_usd })),
      recentTotal,
      recentPage: page,
      recentPageSize: pageSize,
      rejected,
    };
  }

  /** Takes a reporter off the list; it comes back if it reports again. Its sessions are not touched. */
  remove(key: string): boolean {
    return Number(this.stmt('DELETE FROM reporters WHERE key = ?').run(key).changes) > 0;
  }

  /** Removes these reporters in one step; unknown keys are skipped. Returns how many went. Sessions are not touched. */
  removeMany(keys: string[]): number {
    let n = 0;
    // Called inside a storage transaction (the Admin adds an ignore rule and counts what went in one), it joins that one.
    const own = !this.db.isTransaction;
    if (own) this.db.exec('BEGIN');
    try {
      for (const k of keys) n += Number(this.stmt('DELETE FROM reporters WHERE key = ?').run(k).changes);
      if (own) this.db.exec('COMMIT');
    } catch (err) {
      if (own) this.db.exec('ROLLBACK');
      throw err;
    }
    return n;
  }

  versionCounts(since: number): ReporterVersionCount[] {
    const rows = this.stmt(
      `SELECT reporter_name AS name, reporter_version AS version, reporter_build AS build, reporter_nightly AS nightly, COUNT(DISTINCT COALESCE(machine_id, key)) AS machines
       FROM reporters WHERE kind = 'mod' AND last_seen_at >= :since GROUP BY reporter_name, reporter_version, reporter_build, reporter_nightly
       ORDER BY reporter_name, reporter_version, COALESCE('a' || reporter_build, ''), COALESCE('a' || reporter_nightly, '')`,
    ).all({ since }) as { name: string; version: string; build: string | null; nightly: string | null; machines: number }[];
    return rows.map((r) => ({ reporterName: r.name, version: r.version, build: r.build, nightly: r.nightly, machines: Number(r.machines) }));
  }

  platformCounts(since: number): ReporterPlatformCount[] {
    const rows = this.stmt(
      `SELECT reporter_name AS name, reporter_version AS version, os, COUNT(DISTINCT COALESCE(machine_id, key)) AS machines
       FROM reporters WHERE kind = 'mod' AND last_seen_at >= :since GROUP BY reporter_name, reporter_version, os ORDER BY reporter_name, reporter_version, COALESCE('a' || os, '')`,
    ).all({ since }) as { name: string; version: string; os: string | null; machines: number }[];
    return rows.map((r) => ({ reporterName: r.name, version: r.version, os: r.os, machines: Number(r.machines) }));
  }

  /** Removes every reporter in one state ("Not since restart", say). Returns how many went. */
  removeState(state: ReporterState, now: number): number {
    return Number(
      this.stmt(`DELETE FROM reporters WHERE key IN (SELECT r.key FROM reporters r WHERE ${STATE_SQL} = :state)`).run({ now, ...this.stateParams, state }).changes,
    );
  }

  // ---- ignore rules (issue #167) --------------------------------------------------------------

  /** A pattern is exact text, compared without regard to case, with * for "anything". Never a regular expression. */
  private static matches(pattern: string, value: string): boolean {
    // Two-pointer wildcard match: * takes any run of characters, and the work stays proportional to the two lengths.
    const p = pattern.toLowerCase();
    const v = value.toLowerCase();
    let pi = 0;
    let vi = 0;
    let star = -1;
    let mark = 0;
    while (vi < v.length) {
      if (pi < p.length && p[pi] === '*') {
        star = pi++;
        mark = vi;
      } else if (pi < p.length && p[pi] === v[vi]) {
        pi++;
        vi++;
      } else if (star >= 0) {
        pi = star + 1;
        vi = ++mark;
      } else {
        return false;
      }
    }
    while (pi < p.length && p[pi] === '*') pi++;
    return pi === p.length;
  }

  private static ruleOf(r: { id: number; kind: string; pattern: string; created_at: number }): IgnoreRule {
    return { id: r.id, kind: r.kind as IgnoreKind, pattern: r.pattern, createdAt: r.created_at };
  }

  listIgnores(): IgnoreRule[] {
    return (this.stmt('SELECT id, kind, pattern, created_at FROM reporter_ignores ORDER BY id').all() as unknown as Parameters<typeof ReporterStore.ruleOf>[0][]).map(ReporterStore.ruleOf);
  }

  /** The first rule a reporter matches, or undefined. */
  ignoredBy(t: IgnoreTarget): IgnoreRule | undefined {
    return this.listIgnores().find((r) => {
      if (r.kind === 'key') return [t.key, ...(t.otherKeys ?? [])].some((k) => ReporterStore.matches(r.pattern, k));
      const v = r.kind === 'address' ? t.source : t.version;
      return v !== null && ReporterStore.matches(r.pattern, v);
    });
  }

  /** Adds a rule (an identical one is kept once) and takes the reporters it matches off the list. Throws on a bad rule. */
  addIgnore(kind: IgnoreKind, pattern: string, now: number): IgnoreRule {
    const p = pattern.trim();
    if (!IGNORE_KINDS.includes(kind)) throw new Error('kind must be key, address or version');
    if (/^\*+$/.test(p)) throw new Error('pattern must name something besides *');
    if (p.length < 1 || p.length > MAX_PATTERN) throw new Error(`pattern must be 1 to ${MAX_PATTERN} characters`);
    checkTime(now, 'A rule time');
    this.stmt('INSERT OR IGNORE INTO reporter_ignores (kind, pattern, created_at) VALUES (?, ?, ?)').run(kind, p, now);
    const rule = ReporterStore.ruleOf(this.stmt('SELECT id, kind, pattern, created_at FROM reporter_ignores WHERE kind = ? AND pattern = ?').get(kind, p) as never);
    // order-insensitive: every row is tested against the rule, in whatever order.
    const all = this.stmt('SELECT key, machine_id, source_address, reporter_version FROM reporters').all() as unknown as { key: string; machine_id: string | null; source_address: string | null; reporter_version: string }[];
    this.removeMany(
      all
        .filter((r) => {
          // A rule on a machine id covers every account on that machine, so a key rule also tries the row's machine id (#221).
          if (kind === 'key') return ReporterStore.matches(p, r.key) || (r.machine_id !== null && ReporterStore.matches(p, r.machine_id));
          const v = kind === 'address' ? r.source_address : r.reporter_version;
          return v !== null && ReporterStore.matches(p, v);
        })
        .map((r) => r.key),
    );
    return rule;
  }

  removeIgnore(id: number): boolean {
    return Number(this.stmt('DELETE FROM reporter_ignores WHERE id = ?').run(id).changes) > 0;
  }

  // ---- forgetting by age (issue #167) ---------------------------------------------------------

  private setting(key: string): string | undefined {
    return (this.stmt('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
  }

  private putSetting(key: string, value: string): void {
    this.stmt('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  /** Off until the Admin turns it on; the days are kept while it is off. */
  forgetSetting(): ForgetSetting {
    const days = Number(this.setting('forget_reporters_days'));
    return { enabled: this.setting('forget_reporters_enabled') === '1', days: Number.isInteger(days) && days >= 1 ? days : DEFAULT_FORGET_DAYS };
  }

  /** Throws when `days` is not a whole number from 1 to 3650. */
  setForgetSetting(s: Partial<ForgetSetting>): void {
    if (s.days !== undefined && (!Number.isInteger(s.days) || s.days < 1 || s.days > MAX_FORGET_DAYS)) throw new Error(`days must be a whole number from 1 to ${MAX_FORGET_DAYS}`);
    if (s.days !== undefined) this.putSetting('forget_reporters_days', String(s.days));
    if (s.enabled !== undefined) this.putSetting('forget_reporters_enabled', s.enabled ? '1' : '0');
  }

  /** Removes reporters not heard from for the set number of days, when the setting is on and the server has been up for an hour. Returns how many went. */
  forgetStale(now: number): number {
    const f = this.forgetSetting();
    if (!f.enabled) return 0;
    // A server that was down for longer than the setting has heard from nobody yet: give every reporter time to report first.
    if (now - this.startedAt < FORGET_GRACE_MS) return 0;
    return Number(this.stmt('DELETE FROM reporters WHERE last_seen_at < ?').run(now - f.days * DAY_MS).changes);
  }
}
