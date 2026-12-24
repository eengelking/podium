// The reporter lookup the peer service reads, on MariaDB (#823): the SQLite `ReporterStore.peerLookup()` over `MariaDbConn`. A hooks-only reporter
// has no orchestrator to message, so every read here is of mod reporters; owners compare without regard to (ASCII) case.
import { checkReporter } from '../../fleet/compat.js';
import { chunksOf } from '../batches.js';
import type { ReporterRef } from '../../fleet/peerTypes.js';
import { ADMIN_SECRET, canonicalReporterName, IDLE_MS, REPORTING_MS, type CredentialKind, type ReporterState } from '../rows.js';
import type { AsyncPeerReporterLookup } from '../types.js';
import { asciiLower, type MariaDbConn } from './conn.js';

/** The state, in SQL, from the last report, the time the server started, now and the store's reporting threshold. Needs `:started`, `:now` and `:reportingMs` (#1623). */
export const STATE_SQL = `CASE WHEN r.last_seen_at < :started THEN 'restart'
  WHEN :now - r.last_seen_at < :reportingMs THEN 'reporting'
  WHEN :now - r.last_seen_at < ${IDLE_MS} THEN 'idle' ELSE 'silent' END`;

interface DbPeerRef {
  key: string;
  machine_name: string | null;
  owner: string | null;
  owner_id: number | null;
  credential: string | null;
  credential_kind: CredentialKind | null;
  os: string | null;
  peers: number | null;
  reporter_version: string;
  reporter_build: string | null;
  reporter_nightly: string | null;
  reporter_name: string;
}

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

const COLS = 'key, machine_name, owner, owner_id, credential, credential_kind, os, peers, reporter_version, reporter_build, reporter_nightly, reporter_name';
// A person's reporters are the rows that carry the person's id (#1284): a row with none (the admin secret's, or one whose person was deleted) is nobody's.
const MINE = `owner_id = :ownerId AND kind = 'mod' ORDER BY ${asciiLower('COALESCE(machine_name, key)')}, key`;

/** `startedAt` is when the server started: a reporter last heard before it is "Not since restart". `reportingMs` is the storage's reporting threshold (#1623). */
export function mariaPeerLookup(db: MariaDbConn, startedAt: number = Date.now(), reportingMs: number = REPORTING_MS): AsyncPeerReporterLookup {
  return {
    startedAt,
    ofOwnerSeen: async (ownerId, now) => {
      if (ownerId === null) return [];
      const rows = await db.all<DbPeerRef & { last_seen_at: number; state: ReporterState }>(
        `SELECT ${COLS}, last_seen_at, ${STATE_SQL} AS state FROM reporters r WHERE ${MINE}`,
        { ownerId, now, started: startedAt, reportingMs },
      );
      return rows.map((r) => ({ ...ref(r), state: r.state, lastSeenAt: r.last_seen_at, compat: checkReporter(r.reporter_version, canonicalReporterName(r.reporter_name)) }));
    },
    get: async (key) => {
      const r = await db.get<DbPeerRef>(`SELECT ${COLS} FROM reporters WHERE key = ? AND kind = 'mod'`, [key]);
      return r ? ref(r) : null;
    },
    getMany: async (keys) => {
      const found: ReporterRef[] = [];
      // order-insensitive: the reporters are put into a map by key.
      for (const part of chunksOf([...new Set(keys)])) found.push(...(await db.all<DbPeerRef>(`SELECT ${COLS} FROM reporters WHERE kind = 'mod' AND key IN (${part.map(() => '?').join(', ')})`, part)).map(ref));
      return found;
    },
    ofOwner: async (ownerId) => (ownerId === null ? [] : (await db.all<DbPeerRef>(`SELECT ${COLS} FROM reporters WHERE ${MINE}`, { ownerId })).map(ref)),
  };
}
