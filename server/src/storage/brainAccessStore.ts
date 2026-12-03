// What a person decides about the brain for each of their own reporters (#1395, SPEC 13.1 and 13.3): the mode, and which projects the reporter's agents may act as a maintainer in.
// The logic is once, here, for every adapter. An adapter writes `BrainAccessDb`, one plain query for each method below, and `brainAccessStoreOver` builds the store from it.
// Nothing here names a database. Both settings are off until the person turns them on, and an absent row is `off`: turning a mode off deletes its row, which keeps nothing else the
// person set (the mirror state of #1400 is kept in its own table).
import { BRAIN_MODES, brainModeOf } from '../../../plugin/core/protocol.js';
import type { BrainAccessApi } from './types.js';

/** The longest reporter key a table holds on every database (`reporters.key`). */
export const REPORTER_KEY_MAX = 383;

export interface DbBrainMode { reporter_key: string; person_id: number; mode: string; updated_at: number }
export interface DbBrainAgent { reporter_key: string; person_id: number; project_id: number; granted_at: number }

/** The queries the brain access store needs. The order of rows is the one named. */
export interface BrainAccessDb {
  /** The row of one reporter, whoever owns it. */
  mode(reporterKey: string): Promise<DbBrainMode | undefined>;
  /** Every mode a person has set: by reporter key. */
  modes(personId: number): Promise<DbBrainMode[]>;
  /** Sets the mode of a reporter: a new row, or the mode, the person and the time of the one it has. */
  upsertMode(personId: number, reporterKey: string, mode: string, now: number): Promise<void>;
  /** Deletes a reporter's row. True when there was one. */
  deleteMode(reporterKey: string): Promise<boolean>;
  /** Every permission of a person for an agent to act as maintainer: by reporter key, then project id. */
  agents(personId: number): Promise<DbBrainAgent[]>;
  /** The permission a reporter's agents have in one project, with the person who gave it. */
  agent(reporterKey: string, projectId: number): Promise<DbBrainAgent | undefined>;
  /** Gives the permission: a new row, or the person and the time of the one it has. */
  insertAgent(personId: number, reporterKey: string, projectId: number, now: number): Promise<void>;
  /** Takes the permission back. True when it was there. */
  deleteAgent(reporterKey: string, projectId: number): Promise<boolean>;
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};

const checkKey = (key: string): void => {
  if (typeof key !== 'string' || key.length < 1 || key.length > REPORTER_KEY_MAX) throw new RangeError('A reporter key is 1 to 383 characters');
};

export function brainAccessStoreOver(db: BrainAccessDb): BrainAccessApi {
  return {
    async modeOf(reporterKey) {
      checkKey(reporterKey);
      const r = await db.mode(reporterKey);
      return r ? { personId: r.person_id, mode: brainModeOf(r.mode) } : { personId: null, mode: 'off' };
    },
    async modesOf(personId) {
      return (await db.modes(personId)).map((r) => ({ reporterKey: r.reporter_key, mode: brainModeOf(r.mode), updatedAt: r.updated_at }));
    },
    async setMode(personId, reporterKey, mode, now) {
      checkKey(reporterKey);
      checkTime(now);
      if (!(BRAIN_MODES as readonly string[]).includes(mode)) throw new RangeError('A brain mode is off, sync or memory');
      if (mode === 'off') await db.deleteMode(reporterKey);
      else await db.upsertMode(personId, reporterKey, mode, now);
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
      const had = await db.agent(reporterKey, projectId);
      await db.insertAgent(personId, reporterKey, projectId, now);
      return had?.person_id !== personId;
    },
  };
}
