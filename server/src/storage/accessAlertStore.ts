// The join, read and leave alert (#1433, SPEC 13.13), once for every adapter. An adapter writes `AccessAlertDb`, one plain query for each method below, and `accessAlertStoreOver` builds the store from it. Nothing here
// names a database. A window is opened for each person and project whose access an Admin's act gave, and closed when the access is given up; closing it inside 24 hours with a read between raises an alert, and the
// alert tells the project's maintainers and the Admins. Every time is an argument, so a test controls the clock.
import { pageIn } from './projectRows.js';
import type { Paged, PageIn } from './rows.js';
import {
  ACCESS_ALERT_SHOWN_MS, ACCESS_ALERT_WITHIN_MS, ACCESS_ALERTS_OWED_MAX, ACCESS_VIA, alertToldFor, toAccessAlert,
  type AccessAlertKind, type AccessGain, type AccessLoss, type DbAccessAlert, type DbAccessWindow,
} from './accessAlertRows.js';
import type { AccessAlertApi } from './types.js';

export type DbAlertOwed = DbAccessAlert & { kind: string };

/** The queries the alert store needs. The order of rows is the one named. */
export interface AccessAlertDb {
  /** One transaction; a call made inside one that is open joins it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  window(personId: number, projectId: number): Promise<DbAccessWindow | undefined>;
  insertWindow(w: DbAccessWindow): Promise<void>;
  deleteWindow(personId: number, projectId: number): Promise<void>;
  /** The reads of a person in a project from `from` to `to` (both inclusive) in the memory log, and the distinct memories the opens among them read. */
  readCounts(personId: number, projectId: number, from: number, to: number): Promise<{ reads: number; memories: number }>;
  personName(personId: number): Promise<string | undefined>;
  projectName(projectId: number): Promise<string | undefined>;
  /** The Admins whose token is not revoked, by id. */
  adminIds(): Promise<number[]>;
  /** The people appointed maintainers of the project whose token is not revoked, by id. */
  maintainerIds(projectId: number): Promise<number[]>;
  /** The people of the project (through a group that is not archived) whose token is not revoked, by id. */
  memberIds(projectId: number): Promise<number[]>;
  /** Writes an alert and returns its sequence number. */
  insertAlert(a: Omit<DbAccessAlert, 'seq'>): Promise<number>;
  insertTold(alertSeq: number, personId: number, kind: AccessAlertKind): Promise<void>;
  /** The alerts told to a person raised after `since`, newest first (by time, then the later insertion first). */
  toldSince(personId: number, since: number, limit: number): Promise<DbAlertOwed[]>;
  /** The alerts, newest first (by time, then the later insertion first), of one project or of every project when `projectId` is null. */
  page(projectId: number | null, limit: number, offset: number): Promise<DbAccessAlert[]>;
  count(projectId: number | null): Promise<number>;
  /** Removes the windows opened before `t`. Returns how many. */
  deleteWindowsBefore(t: number): Promise<number>;
  /** Removes who was told of the alerts raised before `t`; the alerts stay. Returns how many. */
  deleteToldBefore(t: number): Promise<number>;
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};
const checkId = (id: number, what: string): void => {
  if (!Number.isSafeInteger(id) || id < 1) throw new RangeError(`${what} must be a positive whole number`);
};

export function accessAlertStoreOver(db: AccessAlertDb): AccessAlertApi {
  return {
    async gained(entries: readonly AccessGain[], now) {
      checkTime(now);
      for (const e of entries) {
        checkId(e.personId, 'A person id');
        checkId(e.projectId, 'A project id');
        if (!(ACCESS_VIA as readonly string[]).includes(e.via)) throw new RangeError('A way to gain access is one of the known ones');
      }
      return db.tx(async () => {
        let opened = 0;
        for (const e of entries) {
          // A person who has an open window gained access earlier, and that is the time that counts.
          if (await db.window(e.personId, e.projectId)) continue;
          await db.insertWindow({
            person_id: e.personId, project_id: e.projectId, via: e.via, group_id: e.groupId, group_name: e.groupName?.slice(0, 80) ?? null, by_id: e.by.id, by_name: e.by.name.slice(0, 80), gained_at: now,
          });
          opened++;
        }
        return opened;
      });
    },

    async lost(entries: readonly AccessLoss[], now) {
      checkTime(now);
      for (const e of entries) {
        checkId(e.personId, 'A person id');
        checkId(e.projectId, 'A project id');
      }
      return db.tx(async () => {
        const raised = [];
        for (const e of entries) {
          const w = await db.window(e.personId, e.projectId);
          if (!w) continue;
          await db.deleteWindow(e.personId, e.projectId);
          const gainedAt = Number(w.gained_at);
          // Given up after more than 24 hours: the access notices were raised, and there is no alert.
          if (now < gainedAt || now - gainedAt > ACCESS_ALERT_WITHIN_MS) continue;
          const counts = await db.readCounts(e.personId, e.projectId, gainedAt, now);
          if (Number(counts.reads) < 1) continue;
          const [person, project] = await Promise.all([db.personName(e.personId), db.projectName(e.projectId)]);
          if (person === undefined || project === undefined) continue;
          const seq = await db.insertAlert({
            t: now, person_id: e.personId, person_name: person, project_id: e.projectId, project_name: project, via: w.via, group_id: w.group_id, group_name: w.group_name, by_id: w.by_id, by_name: w.by_name,
            gained_at: gainedAt, read_count: Number(counts.reads), memory_count: Number(counts.memories),
          });
          const told = alertToldFor({
            exclude: [e.personId, w.by_id === null ? null : Number(w.by_id)],
            maintainers: await db.maintainerIds(e.projectId), admins: await db.adminIds(), members: await db.memberIds(e.projectId),
          });
          for (const t of told) await db.insertTold(seq, t.personId, t.kind);
          raised.push(toAccessAlert({
            seq, t: now, person_id: e.personId, person_name: person, project_id: e.projectId, project_name: project, via: w.via, group_id: w.group_id, group_name: w.group_name, by_id: w.by_id, by_name: w.by_name,
            gained_at: gainedAt, read_count: Number(counts.reads), memory_count: Number(counts.memories),
          }));
        }
        return raised;
      });
    },

    async owedTo(personId, now) {
      checkTime(now);
      const rows = await db.toldSince(personId, now - ACCESS_ALERT_SHOWN_MS, ACCESS_ALERTS_OWED_MAX);
      return rows.map((r) => ({ ...toAccessAlert(r), kind: r.kind as AccessAlertKind }));
    },

    async list(projectId: number | null, page?: Partial<PageIn>): Promise<Paged<ReturnType<typeof toAccessAlert>>> {
      if (projectId !== null) checkId(projectId, 'A project id');
      const { page: n, pageSize } = pageIn(page ?? {});
      const total = await db.count(projectId);
      const rows = await db.page(projectId, pageSize, (n - 1) * pageSize);
      return { total, page: n, pageSize, rows: rows.map(toAccessAlert) };
    },

    async sweep(now) {
      checkTime(now);
      return db.tx(async () => ({ windows: await db.deleteWindowsBefore(now - ACCESS_ALERT_WITHIN_MS), told: await db.deleteToldBefore(now - ACCESS_ALERT_SHOWN_MS) }));
    },
  };
}

