// The queries of the brain access store (#1395) on PostgreSQL: the same statements as SQLite's `brainAccess.ts`, over `PgDb`. The logic is `brainAccessStoreOver` in `../brainAccessStore.ts`.
import type { BrainAccessDb, DbBrainAgent, DbBrainMode } from '../brainAccessStore.js';
import type { PgDb } from './conn.js';

export function pgBrainAccessDb(db: PgDb): BrainAccessDb {
  const run = (sql: string, params: (string | number | null)[]): Promise<number> => db.run(sql, params);
  return {
    mode: (key) => db.get<DbBrainMode>('SELECT reporter_key, person_id, mode, updated_at FROM brain_reporters WHERE reporter_key = ?', [key]),
    modes: (personId) => db.all<DbBrainMode>('SELECT reporter_key, person_id, mode, updated_at FROM brain_reporters WHERE person_id = ? ORDER BY reporter_key', [personId]),
    upsertMode: async (personId, key, mode, now) =>
      void (await run(
        'INSERT INTO brain_reporters (reporter_key, person_id, mode, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (reporter_key) DO UPDATE SET person_id = excluded.person_id, mode = excluded.mode, updated_at = excluded.updated_at',
        [key, personId, mode, now],
      )),
    deleteMode: async (key) => (await run('DELETE FROM brain_reporters WHERE reporter_key = ?', [key])) > 0,
    agents: (personId) => db.all<DbBrainAgent>('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE person_id = ? ORDER BY reporter_key, project_id', [personId]),
    agent: (key, projectId) => db.get<DbBrainAgent>('SELECT reporter_key, person_id, project_id, granted_at FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', [key, projectId]),
    insertAgent: async (personId, key, projectId, now) => void (await run('INSERT INTO brain_agent_maintainers (reporter_key, project_id, person_id, granted_at) VALUES (?, ?, ?, ?) ON CONFLICT (reporter_key, project_id) DO UPDATE SET person_id = excluded.person_id, granted_at = excluded.granted_at', [key, projectId, personId, now])),
    deleteAgent: async (key, projectId) => (await run('DELETE FROM brain_agent_maintainers WHERE reporter_key = ? AND project_id = ?', [key, projectId])) > 0,
  };
}
