// The queries of the brain access store (#1395) on SQLite. The logic is `brainAccessStoreOver` in `../brainAccessStore.ts`; this is one statement for each of its queries, each run under the connection's lock.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { BrainAccessDb, DbBrainAgent, DbBrainMode, DbBrainStatus } from '../brainAccessStore.js';

export function sqliteBrainAccessDb(db: DatabaseSync, lock: AsyncLock): BrainAccessDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  return {
    mode: (key) => get<DbBrainMode>('SELECT reporter_key, person_id, mode, enabled, access, sync_direction, updated_at FROM brain_reporters WHERE reporter_key = ?', key),
    modes: (personId) => lock.run(() => db.prepare('SELECT reporter_key, person_id, mode, enabled, access, sync_direction, updated_at FROM brain_reporters WHERE person_id = ? ORDER BY reporter_key').all(personId) as unknown as DbBrainMode[]),
    upsertMode: async (personId, key, mode, now) =>
      void (await run(
        'INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, updated_at) VALUES (?, ?, ?, 1, ?) ON CONFLICT (reporter_key) DO UPDATE SET person_id = excluded.person_id, mode = excluded.mode, enabled = 1, updated_at = excluded.updated_at',
        key, personId, mode, now,
      )),
    disableMode: async (key, now) => void (await run('UPDATE brain_reporters SET enabled = 0, mode = \'sync\', sync_direction = \'off\', updated_at = ? WHERE reporter_key = ?', now, key)),
    setAccess: async (personId, key, access, now) =>
      void (await run(
        "INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, access, updated_at) VALUES (?, ?, 'sync', 0, ?, ?) ON CONFLICT (reporter_key) DO UPDATE SET person_id = excluded.person_id, access = excluded.access, updated_at = excluded.updated_at",
        key, personId, access, now,
      )),
    setSyncDirection: async (personId, key, direction, now) =>
      void (await run(
        "INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, sync_direction, updated_at) VALUES (?, ?, 'sync', 0, ?, ?) ON CONFLICT (reporter_key) DO UPDATE SET person_id = excluded.person_id, sync_direction = excluded.sync_direction, updated_at = excluded.updated_at",
        key, personId, direction, now,
      )),
    status: (key) => get<DbBrainStatus>('SELECT reporter_key, person_id, status, reported_at FROM brain_reporter_status WHERE reporter_key = ?', key),
    statuses: (personId) => lock.run(() => db.prepare('SELECT reporter_key, person_id, status, reported_at FROM brain_reporter_status WHERE person_id = ? ORDER BY reporter_key').all(personId) as unknown as DbBrainStatus[]),
    upsertStatus: async (personId, key, status, now) => void (await run('INSERT INTO brain_reporter_status (reporter_key, person_id, status, reported_at) VALUES (?, ?, ?, ?) ON CONFLICT (reporter_key) DO UPDATE SET person_id = excluded.person_id, status = excluded.status, reported_at = excluded.reported_at', key, personId, status, now)),
    deleteStatus: async (key) => void (await run('DELETE FROM brain_reporter_status WHERE reporter_key = ?', key)),
    agents: (personId) => lock.run(() => db.prepare('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE person_id = ? ORDER BY reporter_key, project_id').all(personId) as unknown as DbBrainAgent[]),
    agent: (key, projectId) => get<DbBrainAgent>('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', key, projectId),
    insertAgent: async (personId, key, projectId, now) => void (await run('INSERT INTO brain_agent_maintainers (reporter_key, project_id, person_id, granted_at) VALUES (?, ?, ?, ?) ON CONFLICT (reporter_key, project_id) DO UPDATE SET person_id = excluded.person_id, granted_at = excluded.granted_at', key, projectId, personId, now)),
    deleteAgent: async (key, projectId) => (await run('DELETE FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', key, projectId)) > 0,
  };
}
