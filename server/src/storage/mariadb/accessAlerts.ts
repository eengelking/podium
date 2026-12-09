// The queries of the join, read and leave alert store (#1433) on MariaDB: the same statements as SQLite's `accessAlerts.ts`, over `MariaDbConn`. The logic is `accessAlertStoreOver` in `../accessAlertStore.ts`.
import type { AccessAlertDb, DbAlertOwed } from '../accessAlertStore.js';
import { ACCESS_READ_ACTS, type DbAccessAlert, type DbAccessWindow } from '../accessAlertRows.js';
import type { MariaDbConn } from './conn.js';

const COLUMNS = 'a.seq AS seq, a.t AS t, a.person_id AS person_id, a.person_name AS person_name, a.project_id AS project_id, a.project_name AS project_name, a.via AS via, a.group_id AS group_id, a.group_name AS group_name, a.by_id AS by_id, a.by_name AS by_name, a.gained_at AS gained_at, a.read_count AS read_count, a.memory_count AS memory_count';
const READ_ACTS = ACCESS_READ_ACTS.map((a) => `'${a}'`).join(', ');

export function mariaAccessAlertDb(db: MariaDbConn): AccessAlertDb {
  const run = (sql: string, params: (string | number | null)[]): Promise<number> => db.run(sql, params);
  const idsOf = (rows: { id: number }[]): number[] => rows.map((r) => Number(r.id));
  return {
    tx: (fn) => db.tx(fn),
    window: (personId, projectId) => db.get<DbAccessWindow>('SELECT person_id, project_id, via, group_id, group_name, by_id, by_name, gained_at FROM access_windows WHERE person_id = ? AND project_id = ?', [personId, projectId]),
    insertWindow: async (w) =>
      void (await run('INSERT INTO access_windows (person_id, project_id, via, group_id, group_name, by_id, by_name, gained_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [w.person_id, w.project_id, w.via, w.group_id, w.group_name, w.by_id, w.by_name, w.gained_at])),
    deleteWindow: async (personId, projectId) => void (await run('DELETE FROM access_windows WHERE person_id = ? AND project_id = ?', [personId, projectId])),
    readCounts: async (personId, projectId, from, to) => {
      const r = await db.get<{ n_reads: number; n_memories: number }>(
        `SELECT COUNT(*) AS n_reads, COUNT(DISTINCT CASE WHEN act = 'open' THEN memory_id END) AS n_memories FROM brain_log WHERE person_id = ? AND project_id = ? AND t >= ? AND t <= ? AND act IN (${READ_ACTS})`,
        [personId, projectId, from, to],
      );
      return { reads: Number(r?.n_reads ?? 0), memories: Number(r?.n_memories ?? 0) };
    },
    personName: async (personId) => (await db.get<{ name: string }>('SELECT name FROM people WHERE id = ?', [personId]))?.name,
    projectName: async (projectId) => (await db.get<{ name: string }>('SELECT name FROM projects WHERE id = ?', [projectId]))?.name,
    adminIds: () => db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM person_groups pg JOIN "groups" g ON g.id = pg.group_id JOIN people p ON p.id = pg.person_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY pg.person_id').then(idsOf),
    maintainerIds: (projectId) => db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN "groups" lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL AND ((SELECT COUNT(*) FROM project_maintainers a WHERE a.project_id = pr.project_id AND a.person_id = pg.person_id) > 0 OR (SELECT COUNT(*) FROM person_groups ag JOIN "groups" ag2 ON ag2.id = ag.group_id WHERE ag.person_id = pg.person_id AND ag2.built_in = 1) > 0) ORDER BY pg.person_id', [projectId]).then(idsOf),
    memberIds: (projectId) =>
      db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN "groups" lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id', [projectId]).then(idsOf),
    insertAlert: async (a) =>
      Number(
        (await db.get<{ seq: number }>(
          'INSERT INTO access_alerts (t, person_id, person_name, project_id, project_name, via, group_id, group_name, by_id, by_name, gained_at, read_count, memory_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq',
          [a.t, a.person_id, a.person_name, a.project_id, a.project_name, a.via, a.group_id, a.group_name, a.by_id, a.by_name, a.gained_at, a.read_count, a.memory_count],
        ))!.seq,
      ),
    insertTold: async (alertSeq, personId, kind) => void (await run('INSERT INTO access_alert_told (alert_seq, person_id, kind) VALUES (?, ?, ?)', [alertSeq, personId, kind])),
    toldSince: (personId, since, limit) =>
      db.all<DbAlertOwed>(`SELECT ${COLUMNS}, w.kind AS kind FROM access_alert_told w JOIN access_alerts a ON a.seq = w.alert_seq WHERE w.person_id = ? AND a.t > ? ORDER BY a.t DESC, a.seq DESC LIMIT ?`, [personId, since, limit]),
    page: (projectId, limit, offset) =>
      projectId === null
        ? db.all<DbAccessAlert>(`SELECT ${COLUMNS} FROM access_alerts a ORDER BY a.t DESC, a.seq DESC LIMIT ? OFFSET ?`, [limit, offset])
        : db.all<DbAccessAlert>(`SELECT ${COLUMNS} FROM access_alerts a WHERE a.project_id = ? ORDER BY a.t DESC, a.seq DESC LIMIT ? OFFSET ?`, [projectId, limit, offset]),
    count: async (projectId) =>
      Number((projectId === null ? await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM access_alerts') : await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM access_alerts WHERE project_id = ?', [projectId]))?.n ?? 0),
    deleteWindowsBefore: (t) => run('DELETE FROM access_windows WHERE gained_at < ?', [t]),
    deleteToldBefore: (t) => run('DELETE FROM access_alert_told WHERE alert_seq IN (SELECT seq FROM access_alerts WHERE t < ?)', [t]),
  };
}
