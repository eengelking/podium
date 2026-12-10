// The queries of the access notices (#1433) on MariaDB: the same statements on every adapter. The logic is `accessNoticesOver` in `../accessNoticeCore.ts`.
import type { AccessNoticeDb } from '../accessNoticeCore.js';
import type { DbAccessNoticeOwed } from '../accessNoticeRows.js';
import type { MariaDbConn } from './conn.js';

export function mariaAccessNoticeDb(db: MariaDbConn): AccessNoticeDb {
  const idsOf = (rows: { id: number }[]): number[] => rows.map((r) => Number(r.id));
  return {
    projectsOfGroup: async (groupId) => (await db.all<{ id: number; name: string }>('SELECT p.id AS id, p.name AS name FROM project_groups pg JOIN projects p ON p.id = pg.project_id WHERE pg.group_id = ? ORDER BY p.id', [groupId])).map((r) => ({ id: Number(r.id), name: r.name })),
    projectsOfPerson: async (personId) => (await db.all<{ id: number; name: string }>('SELECT DISTINCT p.id AS id, p.name AS name FROM person_groups pg JOIN project_groups pr ON pr.group_id = pg.group_id JOIN projects p ON p.id = pr.project_id JOIN "groups" g ON g.id = pg.group_id AND g.archived_at IS NULL WHERE pg.person_id = ? ORDER BY p.id', [personId])).map((r) => ({ id: Number(r.id), name: r.name })),
    projectName: async (id) => (await db.get<{ name: string }>('SELECT name FROM projects WHERE id = ?', [id]))?.name,
    groupName: async (id) => (await db.get<{ name: string }>('SELECT name FROM "groups" WHERE id = ?', [id]))?.name,
    personName: async (id) => (await db.get<{ name: string }>('SELECT name FROM people WHERE id = ?', [id]))?.name,
    maintainerIds: (projectId) => db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN "groups" lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL AND ((SELECT COUNT(*) FROM project_maintainers a WHERE a.project_id = pr.project_id AND a.person_id = pg.person_id) > 0 OR (SELECT COUNT(*) FROM person_groups ag JOIN "groups" ag2 ON ag2.id = ag.group_id WHERE ag.person_id = pg.person_id AND ag2.built_in = 1) > 0) ORDER BY pg.person_id', [projectId]).then(idsOf),
    memberIds: (projectId) => db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN "groups" lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id', [projectId]).then(idsOf),
    adminIds: () => db.all<{ id: number }>('SELECT DISTINCT pg.person_id AS id FROM person_groups pg JOIN "groups" g ON g.id = pg.group_id JOIN people p ON p.id = pg.person_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY pg.person_id').then(idsOf),
    groupMemberIds: (groupId) => db.all<{ id: number }>('SELECT pg.person_id AS id FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id', [groupId]).then(idsOf),
    accessVia: async (personId, projectId) => (await db.get<{ name: string }>('SELECT g.name AS name FROM person_groups pg JOIN project_groups pr ON pr.group_id = pg.group_id JOIN "groups" g ON g.id = pg.group_id AND g.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pg.person_id = ? AND pr.project_id = ? AND p.revoked_at IS NULL ORDER BY g.name_lower, g.id LIMIT 1', [personId, projectId]))?.name,
    lastGroupChange: async (groupId, personId, action) => {
      const r = await db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM group_changes WHERE group_id = ? AND person_id = ? AND action = ?', [groupId, personId, action]);
      return r?.id == null ? undefined : Number(r.id);
    },
    insertNotice: async (n) =>
      Number(
        (await db.get<{ seq: number }>('INSERT INTO access_notices (t, action, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name, affected, kept, keeps_name, change_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq', [n.t, n.action, n.project_id, n.project_name, n.group_id, n.group_name, n.person_id, n.person_name, n.by_id, n.by_name, n.affected, n.kept, n.keeps_name, n.change_id]))!.seq,
      ),
    insertTold: async (seq, personId, kind, keeps) => void (await db.run('INSERT INTO access_notice_told (notice_seq, person_id, kind, keeps_name) VALUES (?, ?, ?, ?)', [seq, personId, kind, keeps])),
    toldSince: (personId, since, limit) => db.all<DbAccessNoticeOwed>('SELECT n.seq AS seq, n.t AS t, n.action AS action, n.project_id AS project_id, n.project_name AS project_name, n.group_id AS group_id, n.group_name AS group_name, n.person_id AS person_id, n.person_name AS person_name, n.by_id AS by_id, n.by_name AS by_name, n.affected AS affected, n.kept AS kept, n.keeps_name AS keeps_name, n.change_id AS change_id, w.kind AS kind, w.keeps_name AS told_keeps_name FROM access_notice_told w JOIN access_notices n ON n.seq = w.notice_seq WHERE w.person_id = ? AND n.t > ? ORDER BY n.t DESC, n.seq DESC LIMIT ?', [personId, since, limit]),
    deleteToldBefore: (t) => db.run('DELETE FROM access_notice_told WHERE notice_seq IN (SELECT seq FROM access_notices WHERE t < ?)', [t]),
  };
}
