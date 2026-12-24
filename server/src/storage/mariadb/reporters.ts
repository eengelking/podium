// Every podium-reporter the server has heard from, on MariaDB (#823): the SQLite `ReporterStore` over `MariaDbConn`, as on PostgreSQL. One row per machine and reporter (#849), keyed on the
// machine id the reporter sends, or on its source address when it sends none. A method that reads and then writes is one transaction,
// which is what the SQLite lock gave it. All statements are parameterized.
import { checkReporter } from '../../fleet/compat.js';
import { checkTime, keyOf, REFUSED_TOKEN_RETAIN_MS, type CredentialKind, type RefusedTokenReporter, apartKeyOf, SOURCE_MAX, canonicalReporterName, storedReporterNames, REPORTER_STATES, REPORTING_MS, ADMIN_SECRET, sameAccount, IGNORE_KINDS, type ReporterSeen, type ReporterState, type ReporterSort, type ReporterRow, type ReporterList, type ReporterDetail, type ReporterVersionCount, type ReporterPlatformCount, type IgnoreKind, type IgnoreRule, type IgnoreTarget, type ForgetSetting } from '../rows.js';
import type { ReporterStoreApi } from '../types.js';
import { asciiLower, LIKE_ESCAPE, type MariaDbConn } from './conn.js';
import { mariaPeerLookup, STATE_SQL } from './peerLookup.js';
import { clampPage, likeTerm } from './people.js';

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

/** The project of the newest session a reporter reported: what an unnamed reporter is called. */
const PROJECT_SQL = `SELECT COALESCE(s.repo_name, s.name) FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
  WHERE x.reporter_key = r.key ORDER BY s.last_seen_at DESC, s.id DESC LIMIT 1`;
const NAME_SQL = `COALESCE(r.machine_name, CASE r.kind WHEN 'hooks' THEN 'Hooks only' ELSE COALESCE((${PROJECT_SQL}), r.source_address, 'Unnamed reporter') END)`;
const SESSIONS_SQL = 'SELECT COUNT(*) FROM reporter_sessions x WHERE x.reporter_key = r.key';
const LIVE_SQL = `SELECT COUNT(*) FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
  WHERE x.reporter_key = r.key AND s.ended_at IS NULL AND s.dropped_at IS NULL`;
const ORDER: Record<ReporterSort, string> = {
  state: `CASE state WHEN 'reporting' THEN 0 WHEN 'idle' THEN 1 WHEN 'silent' THEN 2 ELSE 3 END`,
  name: asciiLower(NAME_SQL.replace(/r\./g, 'q.')),
  who: asciiLower("COALESCE(q.owner, 'Unassigned')"),
  token: `CASE WHEN q.credential = '${ADMIN_SECRET}' THEN 0 ELSE 1 END, q.credential`,
  ver: 'q.reporter_version',
  last: 'q.last_seen_at',
  sessions: 'q.sessions',
};

const ruleOf = (r: { id: number; kind: string; pattern: string; created_at: number }): IgnoreRule => ({ id: r.id, kind: r.kind as IgnoreKind, pattern: r.pattern, createdAt: r.created_at });

/** A pattern is exact text, compared without regard to case, with * for "anything". Never a regular expression. */
function matches(pattern: string, value: string): boolean {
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

export class MariaReporterStore implements ReporterStoreApi {
  private rejections: { source: string; t: number; reason: string }[] = [];

  constructor(
    private readonly db: MariaDbConn,
    /** When the server started: a reporter last heard before this has not reported since the restart. */
    private readonly startedAt: number,
    /** How long a reporter heard from stays "reporting" (`REPORTING_MS` unless the store was opened with another, #1623). */
    private readonly reportingMs: number = REPORTING_MS,
  ) {}

  /** The values STATE_SQL reads besides `:now`. */
  private get stateParams() {
    return { started: this.startedAt, reportingMs: this.reportingMs };
  }

  /**
   * The key one account on a machine is filed under (#221). Two accounts on a machine report the same machine id, so
   * the first one keeps the machine id as its key (rows and ignore rules made before this stay valid) and each
   * other account gets `<machine id>#<owner>`. A reporter with no machine id is keyed by `keyOf` alone.
   */
  private async accountKey(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'owner' | 'ownerId' | 'reporterName'>): Promise<string> {
    const own = keyOf(s);
    if (!s.machineId) return own;
    const apart = apartKeyOf(s);
    const has = (key: string) => this.db.get<{ owner: string | null; owner_id: number | null }>('SELECT owner, owner_id FROM reporters WHERE key = ?', [key]);
    if (await has(apart)) return apart;
    const bare = await has(own);
    return !bare || sameAccount(bare, s) ? own : apart;
  }

  /**
   * The key an earlier report of the same session was filed under, for a reporter that sends no machine id. A session
   * belongs to one reporter, so a report from a new source address that carries a known session is the same reporter
   * on a new address (a container that restarted), not a new one (issue #166). The oldest row wins.
   */
  private async knownKey(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'sessionId' | 'reporterName'>): Promise<string | undefined> {
    if (s.machineId) return undefined;
    // A byte comparison, not LIKE: SQLite's LIKE folds ASCII case and the server databases' do not (#943).
    const prefix = s.kind === 'hooks' ? 'hooks:' : 'addr:';
    // A row made before the rename holds the legacy name (#967).
    const names = storedReporterNames(s.reporterName);
    const hit = await this.db.get<{ key: string }>(
      `SELECT r.key FROM reporter_sessions x JOIN reporters r ON r.key = x.reporter_key
       WHERE x.session_id = ? AND r.machine_id IS NULL AND r.kind = ? AND r.reporter_name IN (?, ?) AND substr(r.key, 1, ?) = ? ORDER BY r.first_seen_at, r.key LIMIT 1`,
      [s.sessionId, s.kind, ...names, prefix.length, prefix],
    );
    return hit?.key;
  }

  async keysFor(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'sessionId' | 'reporterName'> & { owner?: string | null; ownerId?: number | null }): Promise<string[]> {
    const own = keyOf(s);
    const known = await this.knownKey(s);
    const account = await this.accountKey({ ...s, owner: s.owner ?? null });
    // The machine id comes first, so a rule on it covers every account on the machine (#221).
    // The per-account form is always included, so a rule on `<machine id>#<owner>` still turns that account away when its row is keyed on the bare machine id.
    const apart = s.machineId ? [apartKeyOf(s)] : [];
    // A rule on the bare machine id also covers a reporter other than the Claude Code one on that machine (#849).
    const machine = s.machineId ? [s.machineId] : [];
    return [...new Set([own, account, ...machine, ...apart, ...(known ? [known] : [])])];
  }

  record(s: ReporterSeen, now: number): Promise<string> {
    return this.db.tx(async () => {
      const own = keyOf(s);
      const known = await this.knownKey(s);
      const key = known ?? (await this.accountKey(s));
      // A row made for this address before a known session turned up here is the same reporter: fold it in.
      if (known && known !== own) await this.merge(own, known);
      await this.takeover(key, s);
      const peers = s.peers === undefined || s.peers === null ? null : Number(s.peers);
      await this.db.run(
        `INSERT INTO reporters (key, kind, reporter_name, machine_id, machine_name, source_address, owner, owner_id, credential, credential_kind, reporter_version, engine_version, first_seen_at, last_seen_at, reporter_build, reporter_nightly, os, peers)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE kind = VALUES(kind), reporter_name = VALUES(reporter_name), machine_name = VALUES(machine_name), source_address = VALUES(source_address),
           owner = VALUES(owner), owner_id = VALUES(owner_id), credential = VALUES(credential), credential_kind = VALUES(credential_kind), reporter_version = VALUES(reporter_version),
           engine_version = VALUES(engine_version), last_seen_at = VALUES(last_seen_at),
           reporter_build = VALUES(reporter_build), reporter_nightly = VALUES(reporter_nightly),
           os = COALESCE(VALUES(os), reporters.os), peers = COALESCE(VALUES(peers), reporters.peers)`,
        [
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
        ],
      );
      await this.db.run(
        `INSERT INTO reporter_sessions (reporter_key, session_id, peers) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE peers = COALESCE(VALUES(peers), reporter_sessions.peers)`,
        [key, s.sessionId, peers],
      );
      // A person's reporter that now connects with a certificate is no longer a refused token reporter (#684): its record goes, by machine name when the record has one, and by source address only when it has none (two machines behind one address do not clear each other).
      if (s.credentialKind === 'certificate' && s.ownerId !== undefined && s.ownerId !== null) {
        await this.db.run('DELETE FROM reporter_refusals WHERE person_id = ? AND ((machine_name IS NOT NULL AND machine_name = ?) OR (machine_name IS NULL AND source_address = ?))', [s.ownerId, s.machineName?.slice(0, 64) ?? null, s.source?.slice(0, SOURCE_MAX) ?? null]);
      }
      // The reporter takes part while any live session does (#838): a session that reports false (a `claude -p` run) leaves it On.
      if (peers === 0) {
        await this.db.run(
          `UPDATE reporters SET peers = 1 WHERE key = ? AND EXISTS (
             SELECT 1 FROM reporter_sessions x WHERE x.reporter_key = reporters.key AND x.peers = 1 AND x.session_id != ?
               AND NOT EXISTS (SELECT 1 FROM sessions v WHERE v.id = x.session_id AND (v.ended_at IS NOT NULL OR v.dropped_at IS NOT NULL)))`,
          [key, s.sessionId],
        );
      }
      return key;
    });
  }

  peerLookup() {
    return mariaPeerLookup(this.db, this.startedAt, this.reportingMs);
  }

  async hasAny(): Promise<boolean> {
    return (await this.db.get('SELECT 1 FROM reporters LIMIT 1')) !== undefined;
  }

  /** Moves `from`'s session links to `into`, keeps the earlier first-seen time, and drops `from`. */
  private async merge(from: string, into: string): Promise<void> {
    await this.db.run('INSERT INTO reporter_sessions (reporter_key, session_id, peers) SELECT ?, src.session_id, src.peers FROM reporter_sessions src WHERE src.reporter_key = ? ON DUPLICATE KEY UPDATE peers = reporter_sessions.peers', [into, from]);
    // Read first: MariaDB does not take a subquery on the table an UPDATE changes.
    const was = await this.db.get<{ t: number }>('SELECT first_seen_at AS t FROM reporters WHERE key = ?', [from]);
    if (was) await this.db.run('UPDATE reporters SET first_seen_at = LEAST(first_seen_at, ?) WHERE key = ?', [was.t, into]);
    await this.db.run('DELETE FROM reporters WHERE key = ?', [from]);
  }

  /**
   * A reporter row that changes hands starts clean (#1284), as in the SQLite store: when a report comes for a key whose row belongs to another account (a different person's id, or a row with no id
   * that a person now claims), its links, rights, requests and session links are cleared before the new owner is written, so a newcomer who takes a deleted person's name inherits none of them.
   */
  private async takeover(key: string, s: ReporterSeen): Promise<void> {
    const had = await this.db.get<{ owner: string | null; owner_id: number | null }>('SELECT owner, owner_id FROM reporters WHERE key = ?', [key]);
    if (!had || sameAccount(had, s)) return;
    await this.db.run('DELETE FROM peer_rights WHERE from_key = ? OR to_key = ?', [key, key]);
    await this.db.run('DELETE FROM peer_requests WHERE from_key = ? OR to_key = ?', [key, key]);
    await this.db.run('DELETE FROM reporter_sessions WHERE reporter_key = ?', [key]);
  }

  /** Memory only, as in the SQLite store. The reason is one of the server's own fixed phrases. */
  async rejected(source: string | null, reason: string, now: number): Promise<void> {
    if (!source) return;
    this.rejections.push({ source, t: now, reason: reason.slice(0, 200) });
    if (this.rejections.length > MAX_REJECTED) this.rejections.splice(0, this.rejections.length - MAX_REJECTED);
  }

  /** Remembers a token reporter refused over HTTP, by person and source address (#684). One transaction: the cleanup of old rows, the machine name lookup and the upsert. */
  noteRefusedToken(r: { personId: number; source: string; reason: string }, now: number): Promise<void> {
    checkTime(now, 'A refusal time');
    const source = r.source.slice(0, SOURCE_MAX);
    return this.db.tx(async () => {
      await this.db.run('DELETE FROM reporter_refusals WHERE last_at < ?', [now - REFUSED_TOKEN_RETAIN_MS]);
      const machine = await this.db.get<{ machine_name: string }>('SELECT machine_name FROM reporters WHERE owner_id = ? AND source_address = ? AND machine_name IS NOT NULL ORDER BY last_seen_at DESC, key LIMIT 1', [r.personId, source]);
      await this.db.run(
        `INSERT INTO reporter_refusals (person_id, source_address, machine_name, reason, first_at, last_at, refusals) VALUES (?, ?, ?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE machine_name = COALESCE(VALUES(machine_name), reporter_refusals.machine_name), reason = VALUES(reason), last_at = VALUES(last_at), refusals = reporter_refusals.refusals + 1`,
        [r.personId, source, machine?.machine_name ?? null, r.reason.slice(0, 200), now, now],
      );
    });
  }

  /** The person's refused token reporters, newest refusal first (#684). */
  async refusedTokenReporters(personId: number, now: number): Promise<RefusedTokenReporter[]> {
    const rows = await this.db.all<{ source: string; machine_name: string | null; reason: string; first_at: number; last_at: number; refusals: number }>(
      'SELECT source_address AS source, machine_name, reason, first_at, last_at, refusals FROM reporter_refusals WHERE person_id = ? AND last_at > ? ORDER BY last_at DESC, source_address',
      [personId, now - REFUSED_TOKEN_RETAIN_MS],
    );
    return rows.map((x) => ({ source: x.source, machineName: x.machine_name, reason: x.reason, firstAt: Number(x.first_at), lastAt: Number(x.last_at), count: Number(x.refusals) }));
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
      where.push(`(${asciiLower(NAME_SQL)} LIKE :like ${LIKE_ESCAPE} OR ${asciiLower("COALESCE(r.owner, 'unassigned')")} LIKE :like ${LIKE_ESCAPE}
        OR ${asciiLower("COALESCE(r.source_address, '')")} LIKE :like ${LIKE_ESCAPE} OR ${asciiLower("COALESCE(r.machine_id, '')")} LIKE :like ${LIKE_ESCAPE}
        OR ${asciiLower('r.reporter_version')} LIKE :like ${LIKE_ESCAPE})`);
      params.like = likeTerm(q);
    }
    const sub = `SELECT r.*, ${STATE_SQL} AS state, (${SESSIONS_SQL}) AS sessions, (${LIVE_SQL}) AS live, (${PROJECT_SQL}) AS project FROM reporters r${where.length ? ` WHERE ${where.join(' AND ')}` : ''}`;
    const filter = state ? ' WHERE q.state = :state' : '';
    if (state) params.state = state;
    return { sub, params, filter, base };
  }

  async versionCounts(since: number): Promise<ReporterVersionCount[]> {
    const rows = await this.db.all<{ name: string; version: string; build: string | null; nightly: string | null; machines: number | string }>(
      `SELECT reporter_name AS name, reporter_version AS version, reporter_build AS build, reporter_nightly AS nightly, COUNT(DISTINCT COALESCE(machine_id, key)) AS machines
       FROM reporters WHERE kind = 'mod' AND last_seen_at >= :since GROUP BY reporter_name, reporter_version, reporter_build, reporter_nightly
       ORDER BY reporter_name, reporter_version, COALESCE('a' || reporter_build, ''), COALESCE('a' || reporter_nightly, '')`,
      { since },
    );
    return rows.map((r) => ({ reporterName: r.name, version: r.version, build: r.build, nightly: r.nightly, machines: Number(r.machines) }));
  }

  async platformCounts(since: number): Promise<ReporterPlatformCount[]> {
    const rows = await this.db.all<{ name: string; version: string; os: string | null; machines: number | string }>(
      `SELECT reporter_name AS name, reporter_version AS version, os, COUNT(DISTINCT COALESCE(machine_id, key)) AS machines
       FROM reporters WHERE kind = 'mod' AND last_seen_at >= :since GROUP BY reporter_name, reporter_version, os ORDER BY reporter_name, reporter_version, COALESCE('a' || os, '')`,
      { since },
    );
    return rows.map((r) => ({ reporterName: r.name, version: r.version, os: r.os, machines: Number(r.machines) }));
  }

  async list(opts: { page?: number; pageSize?: number; q?: string; state?: string; sort?: string; dir?: number; admin?: boolean }, now: number): Promise<ReporterList> {
    const { page, pageSize } = clampPage(opts);
    const sort = SORTS.find((s) => s === opts.sort) ?? 'last';
    const dir = opts.dir !== undefined ? (opts.dir > 0 ? 'ASC' : 'DESC') : sort === 'last' ? 'DESC' : 'ASC';
    // A missing value sorts first when ascending and last when descending, on MariaDB as on SQLite (MariaDB has no NULLS FIRST or LAST,
    // and needs none here).
    const { sub, params, filter, base } = this.view(opts, now);

    const counts: ReporterList['counts'] = { all: 0, reporting: 0, idle: 0, silent: 0, restart: 0 };
    // order-insensitive: the rows are counted per state into an object.
    for (const c of await this.db.all<{ state: ReporterState; n: number }>(`SELECT ${STATE_SQL} AS state, COUNT(*) AS n FROM reporters r GROUP BY state`, base)) {
      counts[c.state] = c.n;
      counts.all += c.n;
    }

    const total = (await this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM (${sub}) q${filter}`, params))!.n;
    const rows = await this.db.all<DbReporter>(`SELECT q.* FROM (${sub}) q${filter} ORDER BY ${ORDER[sort]} ${dir}, q.key LIMIT :limit OFFSET :offset`, {
      ...params,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    });
    const admin = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reporters WHERE credential = ?', [ADMIN_SECRET]))!.n;
    return { total, page, pageSize, rows: rows.map((r) => this.toRow(r)), counts, serverStartedAt: this.startedAt, adminSecret: admin };
  }

  async keys(opts: { q?: string; state?: string; admin?: boolean }, now: number): Promise<string[]> {
    const { sub, params, filter } = this.view(opts, now);
    return (await this.db.all<{ key: string }>(`SELECT q.key FROM (${sub}) q${filter} ORDER BY q.key`, params)).map((r) => r.key);
  }

  async get(key: string, now: number, opts: { page?: number; pageSize?: number } = {}): Promise<ReporterDetail | undefined> {
    const r = await this.db.get<DbReporter>(
      `SELECT r.*, ${STATE_SQL} AS state, (${SESSIONS_SQL}) AS sessions, (${LIVE_SQL}) AS live, (${PROJECT_SQL}) AS project FROM reporters r WHERE r.key = :key`,
      { key, now, ...this.stateParams },
    );
    if (!r) return undefined;
    const { page, pageSize } = clampPage(opts);
    const recentTotal = (await this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id WHERE x.reporter_key = ?', [key]))!.n;
    const recent = await this.db.all<{ id: string; name: string; status: string; last_seen_at: number; cost_usd: number | null }>(
      `SELECT s.id, s.name, s.status, s.last_seen_at, s.cost_usd FROM reporter_sessions x JOIN sessions s ON s.id = x.session_id
       WHERE x.reporter_key = ? ORDER BY s.last_seen_at DESC, s.id LIMIT ? OFFSET ?`,
      [key, pageSize, (page - 1) * pageSize],
    );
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

  async remove(key: string): Promise<boolean> {
    return (await this.db.run('DELETE FROM reporters WHERE key = ?', [key])) > 0;
  }

  /** In one transaction; called inside one (the Admin adds an ignore rule and counts what went in one), it joins that one. */
  removeMany(keys: string[]): Promise<number> {
    return this.db.tx(async () => {
      let n = 0;
      for (const k of keys) n += await this.db.run('DELETE FROM reporters WHERE key = ?', [k]);
      return n;
    });
  }

  removeState(state: ReporterState, now: number): Promise<number> {
    return this.db.run(`DELETE FROM reporters WHERE key IN (SELECT r.key FROM reporters r WHERE ${STATE_SQL} = :state)`, { now, ...this.stateParams, state });
  }

  // ---- ignore rules (issue #167) --------------------------------------------------------------

  async listIgnores(): Promise<IgnoreRule[]> {
    return (await this.db.all<{ id: number; kind: string; pattern: string; created_at: number }>('SELECT id, kind, pattern, created_at FROM reporter_ignores ORDER BY id')).map(ruleOf);
  }

  async ignoredBy(t: IgnoreTarget): Promise<IgnoreRule | undefined> {
    return (await this.listIgnores()).find((r) => {
      if (r.kind === 'key') return [t.key, ...(t.otherKeys ?? [])].some((k) => matches(r.pattern, k));
      const v = r.kind === 'address' ? t.source : t.version;
      return v !== null && matches(r.pattern, v);
    });
  }

  async addIgnore(kind: IgnoreKind, pattern: string, now: number): Promise<IgnoreRule> {
    const p = pattern.trim();
    if (!IGNORE_KINDS.includes(kind)) throw new Error('kind must be key, address or version');
    if (/^\*+$/.test(p)) throw new Error('pattern must name something besides *');
    if (p.length < 1 || p.length > MAX_PATTERN) throw new Error(`pattern must be 1 to ${MAX_PATTERN} characters`);
    checkTime(now, 'A rule time');
    return this.db.tx(async () => {
      await this.db.run('INSERT INTO reporter_ignores (kind, pattern, created_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE created_at = created_at', [kind, p, now]);
      const rule = ruleOf((await this.db.get<{ id: number; kind: string; pattern: string; created_at: number }>('SELECT id, kind, pattern, created_at FROM reporter_ignores WHERE kind = ? AND pattern = ?', [kind, p]))!);
      // order-insensitive: every row is tested against the rule, in whatever order.
      const all = await this.db.all<{ key: string; machine_id: string | null; source_address: string | null; reporter_version: string }>('SELECT key, machine_id, source_address, reporter_version FROM reporters');
      await this.removeMany(
        all
          .filter((r) => {
            // A rule on a machine id covers every account on that machine, so a key rule also tries the row's machine id (#221).
            if (kind === 'key') return matches(p, r.key) || (r.machine_id !== null && matches(p, r.machine_id));
            const v = kind === 'address' ? r.source_address : r.reporter_version;
            return v !== null && matches(p, v);
          })
          .map((r) => r.key),
      );
      return rule;
    });
  }

  async removeIgnore(id: number): Promise<boolean> {
    return (await this.db.run('DELETE FROM reporter_ignores WHERE id = ?', [id])) > 0;
  }

  // ---- forgetting by age (issue #167) ---------------------------------------------------------

  private async setting(key: string): Promise<string | undefined> {
    return (await this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', [key]))?.value;
  }

  private async putSetting(key: string, value: string): Promise<void> {
    await this.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [key, value]);
  }

  async forgetSetting(): Promise<ForgetSetting> {
    const days = Number(await this.setting('forget_reporters_days'));
    return { enabled: (await this.setting('forget_reporters_enabled')) === '1', days: Number.isInteger(days) && days >= 1 ? days : DEFAULT_FORGET_DAYS };
  }

  async setForgetSetting(s: Partial<ForgetSetting>): Promise<void> {
    if (s.days !== undefined && (!Number.isInteger(s.days) || s.days < 1 || s.days > MAX_FORGET_DAYS)) throw new Error(`days must be a whole number from 1 to ${MAX_FORGET_DAYS}`);
    await this.db.tx(async () => {
      if (s.days !== undefined) await this.putSetting('forget_reporters_days', String(s.days));
      if (s.enabled !== undefined) await this.putSetting('forget_reporters_enabled', s.enabled ? '1' : '0');
    });
  }

  forgetStale(now: number): Promise<number> {
    return this.db.tx(async () => {
      const f = await this.forgetSetting();
      if (!f.enabled) return 0;
      // A server that was down for longer than the setting has heard from nobody yet: give every reporter time to report first.
      if (now - this.startedAt < FORGET_GRACE_MS) return 0;
      return this.db.run('DELETE FROM reporters WHERE last_seen_at < ?', [now - f.days * DAY_MS]);
    });
  }
}

/** `startedAt` is when the server started; it defaults to now, as the SQLite store's `now` does. `reportingMs` is the storage's reporting threshold (#1623). */
export const mariaReporters = (db: MariaDbConn, startedAt: number = Date.now(), reportingMs: number = REPORTING_MS): ReporterStoreApi => new MariaReporterStore(db, startedAt, reportingMs);
