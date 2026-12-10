// The queries of the access notices (#1433) on SQLite: the same statements on every adapter. The logic is `accessNoticesOver` in `../accessNoticeCore.ts`.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { AccessNoticeDb } from '../accessNoticeCore.js';
import type { DbAccessNoticeOwed } from '../accessNoticeRows.js';

export function sqliteAccessNoticeDb(db: DatabaseSync, lock: AsyncLock): AccessNoticeDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  const idsOf = (rows: { id: number }[]): number[] => rows.map((r) => Number(r.id));
  return {
    projectsOfGroup: async (groupId) => (await lock.run(() => db.prepare('SELECT p.id AS id, p.name AS name FROM project_groups pg JOIN projects p ON p.id = pg.project_id WHERE pg.group_id = ? ORDER BY p.id').all(groupId) as unknown as { id: number; name: string }[])).map((r) => ({ id: Number(r.id), name: r.name })),
    projectsOfPerson: async (personId) => (await lock.run(() => db.prepare('SELECT DISTINCT p.id AS id, p.name AS name FROM person_groups pg JOIN project_groups pr ON pr.group_id = pg.group_id JOIN projects p ON p.id = pr.project_id JOIN groups g ON g.id = pg.group_id AND g.archived_at IS NULL WHERE pg.person_id = ? ORDER BY p.id').all(personId) as unknown as { id: number; name: string }[])).map((r) => ({ id: Number(r.id), name: r.name })),
    projectName: async (id) => (await get<{ name: string }>('SELECT name FROM projects WHERE id = ?', id))?.name,
    groupName: async (id) => (await get<{ name: string }>('SELECT name FROM groups WHERE id = ?', id))?.name,
    personName: async (id) => (await get<{ name: string }>('SELECT name FROM people WHERE id = ?', id))?.name,
    maintainerIds: (projectId) => lock.run(() => idsOf(db.prepare('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL AND ((SELECT COUNT(*) FROM project_maintainers a WHERE a.project_id = pr.project_id AND a.person_id = pg.person_id) > 0 OR (SELECT COUNT(*) FROM person_groups ag JOIN groups ag2 ON ag2.id = ag.group_id WHERE ag.person_id = pg.person_id AND ag2.built_in = 1) > 0) ORDER BY pg.person_id').all(projectId) as unknown as { id: number }[])),
    memberIds: (projectId) => lock.run(() => idsOf(db.prepare('SELECT DISTINCT pg.person_id AS id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pr.project_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id').all(projectId) as unknown as { id: number }[])),
    adminIds: () => lock.run(() => idsOf(db.prepare('SELECT DISTINCT pg.person_id AS id FROM person_groups pg JOIN groups g ON g.id = pg.group_id JOIN people p ON p.id = pg.person_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY pg.person_id').all() as unknown as { id: number }[])),
    groupMemberIds: (groupId) => lock.run(() => idsOf(db.prepare('SELECT pg.person_id AS id FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id').all(groupId) as unknown as { id: number }[])),
    accessVia: async (personId, projectId) => (await lock.run(() => db.prepare('SELECT g.name AS name FROM person_groups pg JOIN project_groups pr ON pr.group_id = pg.group_id JOIN groups g ON g.id = pg.group_id AND g.archived_at IS NULL JOIN people p ON p.id = pg.person_id WHERE pg.person_id = ? AND pr.project_id = ? AND p.revoked_at IS NULL ORDER BY g.name_lower, g.id LIMIT 1').get(personId, projectId) as unknown as { name: string } | undefined))?.name,
    lastGroupChange: async (groupId, personId, action) => {
      const r = await get<{ id: number | null }>('SELECT MAX(id) AS id FROM group_changes WHERE group_id = ? AND person_id = ? AND action = ?', groupId, personId, action);
      return r?.id == null ? undefined : Number(r.id);
    },
    insertNotice: (n) => lock.run(() => Number(db.prepare('INSERT INTO access_notices (t, action, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name, affected, kept, keeps_name, change_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(n.t, n.action, n.project_id, n.project_name, n.group_id, n.group_name, n.person_id, n.person_name, n.by_id, n.by_name, n.affected, n.kept, n.keeps_name, n.change_id).lastInsertRowid)),
    insertTold: async (seq, personId, kind, keeps) => void (await run('INSERT INTO access_notice_told (notice_seq, person_id, kind, keeps_name) VALUES (?, ?, ?, ?)', seq, personId, kind, keeps)),
    toldSince: (personId, since, limit) => lock.run(() => db.prepare('SELECT n.seq AS seq, n.t AS t, n.action AS action, n.project_id AS project_id, n.project_name AS project_name, n.group_id AS group_id, n.group_name AS group_name, n.person_id AS person_id, n.person_name AS person_name, n.by_id AS by_id, n.by_name AS by_name, n.affected AS affected, n.kept AS kept, n.keeps_name AS keeps_name, n.change_id AS change_id, w.kind AS kind, w.keeps_name AS told_keeps_name FROM access_notice_told w JOIN access_notices n ON n.seq = w.notice_seq WHERE w.person_id = ? AND n.t > ? ORDER BY n.t DESC, n.seq DESC LIMIT ?').all(personId, since, limit) as unknown as DbAccessNoticeOwed[]),
    deleteToldBefore: (t) => run('DELETE FROM access_notice_told WHERE notice_seq IN (SELECT seq FROM access_notices WHERE t < ?)', t),
  };
}
