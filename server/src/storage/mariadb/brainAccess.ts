// The queries of the brain access store (#1395) on MariaDB: the same statements as SQLite's `brainAccess.ts`, over `MariaDbConn`. The logic is `brainAccessStoreOver` in `../brainAccessStore.ts`.
import type { BrainAccessDb, DbBrainAgent, DbBrainMode, DbBrainStatus } from '../brainAccessStore.js';
import type { MariaDbConn } from './conn.js';

export function mariaBrainAccessDb(db: MariaDbConn): BrainAccessDb {
  const run = (sql: string, params: (string | number | null)[]): Promise<number> => db.run(sql, params);
  return {
    mode: (key) => db.get<DbBrainMode>('SELECT reporter_key, person_id, mode, enabled, access, sync_direction, updated_at FROM brain_reporters WHERE reporter_key = ?', [key]),
    modes: (personId) => db.all<DbBrainMode>('SELECT reporter_key, person_id, mode, enabled, access, sync_direction, updated_at FROM brain_reporters WHERE person_id = ? ORDER BY reporter_key', [personId]),
    upsertMode: async (personId, key, mode, now) =>
      void (await run(
        'INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, updated_at) VALUES (?, ?, ?, 1, ?) ON DUPLICATE KEY UPDATE person_id = VALUES(person_id), mode = VALUES(mode), enabled = 1, updated_at = VALUES(updated_at)',
        [key, personId, mode, now],
      )),
    disableMode: async (key, now) => void (await run('UPDATE brain_reporters SET enabled = 0, mode = \'sync\', sync_direction = \'off\', updated_at = ? WHERE reporter_key = ?', [now, key])),
    setAccess: async (personId, key, access, now) =>
      void (await run(
        "INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, access, updated_at) VALUES (?, ?, 'sync', 0, ?, ?) ON DUPLICATE KEY UPDATE person_id = VALUES(person_id), access = VALUES(access), updated_at = VALUES(updated_at)",
        [key, personId, access, now],
      )),
    setSyncDirection: async (personId, key, direction, now) =>
      void (await run(
        "INSERT INTO brain_reporters (reporter_key, person_id, mode, enabled, sync_direction, updated_at) VALUES (?, ?, 'sync', 0, ?, ?) ON DUPLICATE KEY UPDATE person_id = VALUES(person_id), sync_direction = VALUES(sync_direction), updated_at = VALUES(updated_at)",
        [key, personId, direction, now],
      )),
    status: (key) => db.get<DbBrainStatus>('SELECT reporter_key, person_id, status, reported_at FROM brain_reporter_status WHERE reporter_key = ?', [key]),
    statuses: (personId) => db.all<DbBrainStatus>('SELECT reporter_key, person_id, status, reported_at FROM brain_reporter_status WHERE person_id = ? ORDER BY reporter_key', [personId]),
    upsertStatus: async (personId, key, status, now) => void (await run('INSERT INTO brain_reporter_status (reporter_key, person_id, status, reported_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE person_id = VALUES(person_id), status = VALUES(status), reported_at = VALUES(reported_at)', [key, personId, status, now])),
    deleteStatus: async (key) => void (await run('DELETE FROM brain_reporter_status WHERE reporter_key = ?', [key])),
    agents: (personId) => db.all<DbBrainAgent>('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE person_id = ? ORDER BY reporter_key, project_id', [personId]),
    agent: (key, projectId) => db.get<DbBrainAgent>('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', [key, projectId]),
    // Whether it was new is the store's to say, since MariaDB counts a row it leaves as it was as matched.
    insertAgent: async (personId, key, projectId, now) => void (await run('INSERT INTO brain_agent_maintainers (reporter_key, project_id, person_id, granted_at) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE person_id = VALUES(person_id), granted_at = VALUES(granted_at)', [key, projectId, personId, now])),
    deleteAgent: async (key, projectId) => (await run('DELETE FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', [key, projectId])) > 0,
  };
}
