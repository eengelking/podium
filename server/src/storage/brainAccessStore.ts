// What a person decides about the brain for each of their own reporters (#1395, SPEC 13.1 and 13.3): the mode, and which projects the reporter's agents may act as a maintainer in.
// The logic is once, here, for every adapter. An adapter writes `BrainAccessDb`, one plain query for each method below, and `brainAccessStoreOver` builds the store from it.
// Nothing here names a database. Both settings are off until the person turns them on, and an absent row is `off`: turning a mode off keeps the row and the access, and resets the mode to `sync` and the sync
// direction to `off` (#1689), so that turning it on again brings back neither.
import { BRAIN_MODES, brainModeOf } from '../../../plugin/core/protocol.js';
import type { BrainReporterStatus } from './brainStatus.js';
import { BRAIN_ACCESS, SYNC_DIRECTIONS, type BrainAccess, type BrainAccessApi, type BrainSetting, type Storage, type SyncDirection } from './types.js';

/** The longest reporter key a table holds on every database (`reporters.key`). */
const REPORTER_KEY_MAX = 383;

export interface DbBrainMode { reporter_key: string; person_id: number; mode: string; enabled: number; access: string; sync_direction: string; updated_at: number }
export interface DbBrainStatus { reporter_key: string; person_id: number; status: string; reported_at: number }
export interface DbBrainAgent { reporter_key: string; person_id: number; project_id: number; granted_at: number }

/** The queries the brain access store needs. The order of rows is the one named. */
export interface BrainAccessDb {
  /** The row of one reporter, whoever owns it. */
  mode(reporterKey: string): Promise<DbBrainMode | undefined>;
  /** Every mode a person has set: by reporter key. */
  modes(personId: number): Promise<DbBrainMode[]>;
  /** Sets the mode of a reporter and turns it on: a new row, or the mode, the person and the time of the one it has. */
  upsertMode(personId: number, reporterKey: string, mode: string, now: number): Promise<void>;
  /** Turns a reporter off and puts its mode back to `sync` and its sync direction to `off`, keeping the access; nothing for a reporter with no row. */
  disableMode(reporterKey: string, now: number): Promise<void>;
  /** Sets what a reporter's agents may do and keeps the rest of its row; a reporter with no row gets one that is off, with mode `sync`. */
  setAccess(personId: number, reporterKey: string, access: string, now: number): Promise<void>;
  /** Sets how a reporter syncs its memory folders (#1408) and keeps the rest of its row; a reporter with no row gets one that is off, with mode `sync`. */
  setSyncDirection(personId: number, reporterKey: string, direction: string, now: number): Promise<void>;
  /** Every permission of a person for an agent to act as maintainer: by reporter key, then project id. */
  agents(personId: number): Promise<DbBrainAgent[]>;
  /** What one reporter last said of its brain, whoever owns it. */
  status(reporterKey: string): Promise<DbBrainStatus | undefined>;
  /** What a person's reporters last said: by reporter key. */
  statuses(personId: number): Promise<DbBrainStatus[]>;
  /** Keeps what a reporter said: a new row, or the person, the value and the time of the one it has. */
  upsertStatus(personId: number, reporterKey: string, status: string, now: number): Promise<void>;
  /** Drops what a reporter said, if anything. */
  deleteStatus(reporterKey: string): Promise<void>;
  /** The permission a reporter's agents have in one project, with the person who gave it. */
  agent(reporterKey: string, projectId: number): Promise<DbBrainAgent | undefined>;
  /** Gives the permission: a new row, or the person and the time of the one it has. */
  insertAgent(personId: number, reporterKey: string, projectId: number, now: number): Promise<void>;
  /** Takes the permission back. True when it was there. */
  deleteAgent(reporterKey: string, projectId: number): Promise<boolean>;
}

/** A stored row as the setting it comes to: what was chosen, whether it is on, and the mode that makes. A mode that is not sync or memory reads as sync. */
function settingOf(r: DbBrainMode | undefined): BrainSetting {
  const chosen = brainModeOf(r?.mode) === 'memory' ? 'memory' : 'sync';
  const on = !!r && r.enabled === 1;
  const access: BrainAccess = r?.access === 'readwrite' ? 'readwrite' : 'read'; // anything else reads as the safe side
  return { mode: on ? chosen : 'off', chosen, on, access };
}

/** The sync direction a stored row comes to: `off` for no row, and for anything that is not `pull` or `both`, so a value this server does not know never syncs. */
function directionOf(r: DbBrainMode | undefined): SyncDirection {
  return r?.sync_direction === 'pull' || r?.sync_direction === 'both' ? r.sync_direction : 'off';
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};

const checkKey = (key: string): void => {
  if (typeof key !== 'string' || key.length < 1 || key.length > REPORTER_KEY_MAX) throw new RangeError('A reporter key is 1 to 383 characters');
};

/** `tx` is the storage's own: a change that answers whether anything changed reads and writes in one, so of two identical calls only one says so. */
export function brainAccessStoreOver(db: BrainAccessDb, tx: Storage['tx']): BrainAccessApi {
  return {
    async modeOf(reporterKey) {
      checkKey(reporterKey);
      const r = await db.mode(reporterKey);
      return r ? { personId: r.person_id, ...settingOf(r) } : { personId: null, ...settingOf(undefined) };
    },
    async modesOf(personId) {
      return (await db.modes(personId)).map((r) => ({ reporterKey: r.reporter_key, ...settingOf(r), updatedAt: r.updated_at }));
    },
    async setMode(personId, reporterKey, mode, now) {
      checkKey(reporterKey);
      checkTime(now);
      if (!(BRAIN_MODES as readonly string[]).includes(mode)) throw new RangeError('A brain mode is off, sync or memory');
      if (mode === 'off') await db.disableMode(reporterKey, now);
      else await db.upsertMode(personId, reporterKey, mode, now);
    },
    async setAccess(personId, reporterKey, access, now) {
      checkKey(reporterKey);
      checkTime(now);
      if (!BRAIN_ACCESS.includes(access)) throw new RangeError('A brain access is read or readwrite');
      await db.setAccess(personId, reporterKey, access, now);
    },
    async syncDirectionOf(reporterKey) {
      checkKey(reporterKey);
      const r = await db.mode(reporterKey);
      return { personId: r?.person_id ?? null, direction: directionOf(r) };
    },
    async syncDirectionsOf(personId) {
      return (await db.modes(personId)).map((r) => ({ reporterKey: r.reporter_key, direction: directionOf(r), updatedAt: r.updated_at }));
    },
    async setSyncDirection(personId, reporterKey, direction, now) {
      checkKey(reporterKey);
      checkTime(now);
      if (!SYNC_DIRECTIONS.includes(direction)) throw new RangeError('A sync direction is off, pull or both');
      await db.setSyncDirection(personId, reporterKey, direction, now);
    },
    async setStatus(personId, reporterKey, status, now) {
      checkKey(reporterKey);
      checkTime(now);
      // Built field by field in one order, so that the same value is the same text and an unchanged report writes nothing.
      const { line, copy, waiting, outbox } = status;
      const text = JSON.stringify({ line, copy: copy && { at: copy.at, memories: copy.memories }, waiting, outbox: outbox.map((e) => ({ name: e.name, kind: e.kind, at: e.at, project: e.project })) });
      const had = await tx(async () => {
        const row = await db.status(reporterKey);
        if (row?.person_id !== personId || row.status !== text) await db.upsertStatus(personId, reporterKey, text, now);
        return row;
      });
      if (had?.person_id === personId && had.status === text) return false;
      // A copy's time moves about once a minute on its own, so it is stored and is no news.
      const timeless = (s: string) => { const v = JSON.parse(s) as BrainReporterStatus; return JSON.stringify({ ...v, copy: v.copy && { ...v.copy, at: 0 } }); };
      return had?.person_id !== personId || timeless(had.status) !== timeless(text);
    },
    async clearStatus(reporterKey) {
      return tx(async () => {
        if (!(await db.status(reporterKey))) return false;
        await db.deleteStatus(reporterKey);
        return true;
      });
    },
    async statusesOf(personId) {
      return (await db.statuses(personId)).map((r) => ({ reporterKey: r.reporter_key, status: JSON.parse(r.status) as BrainReporterStatus, reportedAt: r.reported_at }));
    },
    async agentGrantsOf(personId) {
      return (await db.agents(personId)).map((r) => ({ reporterKey: r.reporter_key, projectId: r.project_id, grantedAt: r.granted_at }));
    },
    async agentMayAct(reporterKey, projectId, personId) {
      checkKey(reporterKey);
      // The permission is the person's who gave it: one given by an earlier owner of the reporter is not the present owner's.
      return (await db.agent(reporterKey, projectId))?.person_id === personId;
    },
    async setAgentMayAct(personId, reporterKey, projectId, allow, now) {
      checkKey(reporterKey);
      checkTime(now);
      if (!allow) return db.deleteAgent(reporterKey, projectId);
      return tx(async () => {
        const had = await db.agent(reporterKey, projectId);
        await db.insertAgent(personId, reporterKey, projectId, now);
        return had?.person_id !== personId;
      });
    },
  };
}
