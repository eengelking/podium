// The queries of the project store (#1396) on MariaDB: the same statements as SQLite's `projects.ts`, over `MariaDbConn`. The logic is `projectStoreOver` in `../projectStore.ts`.
import type { DbAsk, DbAppointment, DbAssigned, DbChange, DbMaintainer, DbMember, DbName, DbProject, DbRule, DbSession, DbTouch, ProjectDb } from '../projectStore.js';
import type { DbAccessAlert } from '../accessAlertRows.js';
import type { DbAccessNotice } from '../accessNoticeRows.js';
import type { MariaDbConn } from './conn.js';

/** What makes a person an Administrator: they are in the built-in group. */
const IS_ADMIN = `(SELECT COUNT(*) FROM person_groups ag JOIN "groups" g ON g.id = ag.group_id WHERE ag.person_id = ID AND g.built_in = 1)`;

/** A person is a member of the project of an ask: in a live group the project is given, with a token that is not revoked. */
const ASK_MEMBER = 'EXISTS (SELECT 1 FROM person_groups mg JOIN groups ml ON ml.id = mg.group_id AND ml.archived_at IS NULL JOIN project_groups mp ON mp.group_id = mg.group_id JOIN people mpe ON mpe.id = mg.person_id AND mpe.revoked_at IS NULL WHERE mp.project_id = brain_maintainer_asks.project_id AND mg.person_id = brain_maintainer_asks.person_id)';
/**
 * The statements that keep the open asks to maintain true to who is a member and who is a maintainer, each given the time once (#1404). They are the one place that says it: the project store and the people store (which ends a membership) both run them,
 * in the transaction of the change, so an ask ends at the moment its person leaves, and a member who becomes an Admin (a maintainer with no appointment) has their ask end `appointed`.
 */
export const SETTLE_ASKS: readonly string[] = [
  `UPDATE brain_maintainer_asks SET ended_at = ?, how_ended = 'withdrawn' WHERE ended_at IS NULL AND NOT ${ASK_MEMBER}`,
  `UPDATE brain_maintainer_asks SET ended_at = ?, how_ended = 'appointed' WHERE ended_at IS NULL AND ${ASK_MEMBER} AND EXISTS (SELECT 1 FROM person_groups ag JOIN groups ad ON ad.id = ag.group_id WHERE ag.person_id = brain_maintainer_asks.person_id AND ad.built_in = 1)`,
];

export function mariaProjectDb(db: MariaDbConn): ProjectDb {
  const run = (sql: string, params: (string | number | null)[]): Promise<number> => db.run(sql, params);
  return {
    tx: (fn) => db.tx(fn),
    projects: () => db.all<DbProject>('SELECT id, name, created_at FROM projects ORDER BY id'),
    project: (id) => db.get<DbProject>('SELECT id, name, created_at FROM projects WHERE id = ?', [id]),
    insertProject: async (name, now) => (await db.get<{ id: number }>('INSERT INTO projects (name, created_at) VALUES (?, ?) RETURNING id', [name, now]))!.id,
    renameProject: async (id, name) => void (await run('UPDATE projects SET name = ? WHERE id = ?', [name, id])),
    deleteProject: async (id) => void (await run('DELETE FROM projects WHERE id = ?', [id])),
    names: (projectId) =>
      projectId === null
        ? db.all<DbName>('SELECT name_key, name, project_id, added_at FROM project_names ORDER BY project_id, added_at, name_key')
        : db.all<DbName>('SELECT name_key, name, project_id, added_at FROM project_names WHERE project_id = ? ORDER BY added_at, name_key', [projectId]),
    nameOwner: async (key) => (await db.get<{ project_id: number }>('SELECT project_id FROM project_names WHERE name_key = ?', [key]))?.project_id,
    insertName: async (key, name, projectId, now) => void (await run('INSERT INTO project_names (name_key, name, project_id, added_at) VALUES (?, ?, ?, ?)', [key, name, projectId, now])),
    deleteName: async (key) => void (await run('DELETE FROM project_names WHERE name_key = ?', [key])),
    moveName: async (key, projectId) => void (await run('UPDATE project_names SET project_id = ? WHERE name_key = ?', [projectId, key])),
    assigned: (projectId) => {
      const sql = `SELECT pg.project_id AS project_id, g.id AS id, g.name AS name, pg.assigned_at AS assigned_at, (SELECT COUNT(*) FROM person_groups c WHERE c.group_id = g.id) AS people
        FROM project_groups pg JOIN "groups" g ON g.id = pg.group_id AND g.archived_at IS NULL`;
      return projectId === null ? db.all<DbAssigned>(`${sql} ORDER BY pg.project_id, g.id`) : db.all<DbAssigned>(`${sql} WHERE pg.project_id = ? ORDER BY pg.project_id, g.id`, [projectId]);
    },
    assignedAt: async (projectId, groupId) => (await db.get<{ assigned_at: number }>('SELECT assigned_at FROM project_groups WHERE project_id = ? AND group_id = ?', [projectId, groupId]))?.assigned_at,
    insertAssignment: async (projectId, groupId, now) => void (await run('INSERT INTO project_groups (project_id, group_id, assigned_at) VALUES (?, ?, ?)', [projectId, groupId, now])),
    deleteAssignment: async (projectId, groupId) => void (await run('DELETE FROM project_groups WHERE project_id = ? AND group_id = ?', [projectId, groupId])),
    memberCounts: () =>
      db.all<{ project_id: number; n: number }>(
        `SELECT pr.project_id AS project_id, COUNT(DISTINCT pg.person_id) AS n FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL GROUP BY pr.project_id ORDER BY pr.project_id`,
      ),
    members: (projectId) =>
      db.all<DbMember>(
        `SELECT p.id AS id, p.name AS name FROM people p WHERE p.revoked_at IS NULL
           AND p.id IN (SELECT pg.person_id FROM person_groups pg JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN project_groups pr ON pr.group_id = pg.group_id WHERE pr.project_id = ?) ORDER BY p.id`,
        [projectId],
      ),
    memberOf: async (projectId, personId) =>
      ((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM person_groups pg JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL JOIN project_groups pr ON pr.group_id = pg.group_id WHERE pr.project_id = ? AND pg.person_id = ?', [projectId, personId]))?.n ?? 0) > 0,
    projectIdsOf: async (personId) =>
      (await db.all<{ project_id: number }>('SELECT DISTINCT pr.project_id AS project_id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL WHERE pg.person_id = ? ORDER BY pr.project_id', [personId])).map((r) => r.project_id),
    maintainers: (projectId) => {
      const base = `SELECT DISTINCT pr.project_id AS project_id, pg.person_id AS person_id FROM project_groups pr JOIN person_groups pg ON pg.group_id = pr.group_id JOIN groups lg ON lg.id = pg.group_id AND lg.archived_at IS NULL${projectId === null ? '' : ' WHERE pr.project_id = ?'}`;
      const sql = `SELECT m.project_id AS project_id, m.person_id AS person_id, p.name AS name, m.appointed AS appointed, m.admin AS admin, m.appointed_at AS appointed_at, m.by_name AS by_name FROM (
          SELECT x.project_id AS project_id, x.person_id AS person_id,
            (SELECT COUNT(*) FROM project_maintainers a WHERE a.project_id = x.project_id AND a.person_id = x.person_id) AS appointed,
            ${IS_ADMIN.replace('ID', 'x.person_id')} AS admin,
            (SELECT MAX(a.appointed_at) FROM project_maintainers a WHERE a.project_id = x.project_id AND a.person_id = x.person_id) AS appointed_at,
            (SELECT MAX(a.by_name) FROM project_maintainers a WHERE a.project_id = x.project_id AND a.person_id = x.person_id) AS by_name
          FROM (${base}) x
        ) m JOIN people p ON p.id = m.person_id WHERE p.revoked_at IS NULL AND (m.appointed > 0 OR m.admin > 0) ORDER BY m.project_id, m.person_id`;
      return projectId === null ? db.all<DbMaintainer>(sql) : db.all<DbMaintainer>(sql, [projectId]);
    },
    appointments: (projectId) =>
      db.all<DbAppointment>('SELECT m.person_id AS person_id, p.name AS name FROM project_maintainers m LEFT JOIN people p ON p.id = m.person_id WHERE m.project_id = ? ORDER BY m.person_id', [projectId]),
    appointedAt: async (projectId, personId) => (await db.get<{ appointed_at: number }>('SELECT appointed_at FROM project_maintainers WHERE project_id = ? AND person_id = ?', [projectId, personId]))?.appointed_at,
    insertAppointment: async (projectId, personId, now, byId, byName) =>
      void (await run('INSERT INTO project_maintainers (project_id, person_id, appointed_at, by_id, by_name) VALUES (?, ?, ?, ?, ?)', [projectId, personId, now, byId, byName])),
    deleteAppointment: async (projectId, personId) => void (await run('DELETE FROM project_maintainers WHERE project_id = ? AND person_id = ?', [projectId, personId])),
    insertAsk: async (a) => void (await run('INSERT INTO brain_maintainer_asks (id, project_id, person_id, created_at, made_when_no_maintainer) VALUES (?, ?, ?, ?, ?)', [a.id, a.project_id, a.person_id, a.created_at, a.made_when_no_maintainer])),
    openAskRows: (projectId) => db.all<DbAsk>('SELECT a.id AS id, a.project_id AS project_id, a.person_id AS person_id, p.name AS person_name, a.created_at AS created_at, a.ended_at AS ended_at, a.how_ended AS how_ended, a.made_when_no_maintainer AS made_when_no_maintainer FROM brain_maintainer_asks a JOIN people p ON p.id = a.person_id WHERE a.project_id = ? AND a.ended_at IS NULL ORDER BY a.created_at, a.person_id', [projectId]),
    latestAskRow: (projectId, personId) =>
      db.get<DbAsk>('SELECT a.id AS id, a.project_id AS project_id, a.person_id AS person_id, p.name AS person_name, a.created_at AS created_at, a.ended_at AS ended_at, a.how_ended AS how_ended, a.made_when_no_maintainer AS made_when_no_maintainer FROM brain_maintainer_asks a JOIN people p ON p.id = a.person_id WHERE a.project_id = ? AND a.person_id = ? ORDER BY a.created_at DESC, COALESCE(a.ended_at, 9007199254740991) DESC, a.id DESC LIMIT 1', [projectId, personId]),
    askRows: (projectId, limit, offset) =>
      db.all<DbAsk>('SELECT a.id AS id, a.project_id AS project_id, a.person_id AS person_id, p.name AS person_name, a.created_at AS created_at, a.ended_at AS ended_at, a.how_ended AS how_ended, a.made_when_no_maintainer AS made_when_no_maintainer FROM brain_maintainer_asks a JOIN people p ON p.id = a.person_id WHERE a.project_id = ? ORDER BY a.created_at DESC, a.person_id DESC, COALESCE(a.ended_at, 9007199254740991) DESC, a.id DESC LIMIT ? OFFSET ?', [projectId, limit, offset]),
    countAsks: async (projectId) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_maintainer_asks a JOIN people p ON p.id = a.person_id WHERE a.project_id = ?', [projectId]))?.n ?? 0),
    settleAsks: async (now) => {
      for (const sql of SETTLE_ASKS) await run(sql, [now]);
    },
    endAskRow: async (id, now, how) => void (await run('UPDATE brain_maintainer_asks SET ended_at = ?, how_ended = ? WHERE id = ? AND ended_at IS NULL', [now, how, id])),
    groupName: async (groupId) => (await db.get<{ name: string }>('SELECT name FROM "groups" WHERE id = ?', [groupId]))?.name,
    person: async (personId) => {
      const r = await db.get<{ name: string; revoked_at: number | null; admin: number }>(`SELECT p.name AS name, p.revoked_at AS revoked_at, ${IS_ADMIN.replace('ID', 'p.id')} AS admin FROM people p WHERE p.id = ?`, [personId]);
      return r && { name: r.name, admin: r.admin > 0, revoked: r.revoked_at !== null };
    },
    insertChange: async (c) =>
      void (await run(
        'INSERT INTO project_changes (t, kind, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [c.t, c.kind, c.project_id, c.project_name, c.group_id, c.group_name, c.person_id, c.person_name, c.by_id, c.by_name],
      )),
    changes: (limit, offset) =>
      db.all<DbChange>('SELECT id, t, kind, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name FROM project_changes ORDER BY id DESC LIMIT ? OFFSET ?', [limit, offset]),
    changeCount: async () => (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM project_changes'))!.n,
    recordAccess: (projectId, limit) => db.all<DbChange>('SELECT id, t, kind, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name FROM project_changes WHERE project_id = ? ORDER BY t DESC, id DESC LIMIT ?', [projectId, limit]),
    recordMembership: (projectId, limit) => db.all<DbAccessNotice>("SELECT seq, t, action, project_id, project_name, group_id, group_name, person_id, person_name, by_id, by_name, affected, kept, keeps_name, change_id FROM access_notices WHERE project_id = ? AND action IN ('person-added', 'person-removed', 'person-created', 'person-revoked', 'person-restored', 'person-deleted', 'group-archived', 'group-unarchived') ORDER BY t DESC, seq DESC LIMIT ?", [projectId, limit]),
    recordTouches: (projectId, limit) => db.all<DbTouch>("SELECT l.seq AS seq, l.t AS t, l.act AS act, CASE WHEN l.owner_id IS NULL THEN l.memory_id END AS memory_id, l.person_id AS person_id, p.name AS person_name, l.agent_name AS agent_name, CASE WHEN l.owner_id IS NULL THEN l.memory_name END AS memory_name, l.request_id AS request_id, l.detail_json AS detail_json FROM brain_log l LEFT JOIN people p ON p.id = l.person_id WHERE l.project_id = ? AND l.act <> 'search' AND (l.owner_id IS NULL OR l.act = 'session-load') ORDER BY l.t DESC, l.seq DESC LIMIT ?", [projectId, limit]),
    recordAlerts: (projectId, limit) => db.all<DbAccessAlert>('SELECT a.seq AS seq, a.t AS t, a.person_id AS person_id, a.person_name AS person_name, a.project_id AS project_id, a.project_name AS project_name, a.via AS via, a.group_id AS group_id, a.group_name AS group_name, a.by_id AS by_id, a.by_name AS by_name, a.gained_at AS gained_at, a.read_count AS read_count, a.memory_count AS memory_count FROM access_alerts a WHERE a.project_id = ? ORDER BY a.t DESC, a.seq DESC LIMIT ?', [projectId, limit]),
    recordCount: async (projectId) => Number((await db.get<{ n: number }>("SELECT (SELECT COUNT(*) FROM project_changes WHERE project_id = ?) + (SELECT COUNT(*) FROM brain_log WHERE project_id = ? AND act <> 'search' AND (owner_id IS NULL OR act = 'session-load')) + (SELECT COUNT(*) FROM access_alerts WHERE project_id = ?) + (SELECT COUNT(*) FROM access_notices WHERE project_id = ? AND action IN ('person-added', 'person-removed', 'person-created', 'person-revoked', 'person-restored', 'person-deleted', 'group-archived', 'group-unarchived')) AS n", [projectId, projectId, projectId, projectId]))?.n ?? 0),
    sessionProject: (sessionId) =>
      db.get<DbSession>('SELECT sp.project_id AS project_id, p.name AS name FROM session_projects sp LEFT JOIN projects p ON p.id = sp.project_id WHERE sp.session_id = ?', [sessionId]),
    insertSessionProject: async (s) =>
      void (await run(
        'INSERT INTO session_projects (session_id, project_id, owner_id, machine_id, root, origin, started_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE session_id = session_id',
        [s.sessionId, s.projectId, s.ownerId, s.machineId, s.root, s.origin, s.now],
      )),
    seenRoots: async (personId, machineId) =>
      (await db.all<{ root: string }>('SELECT DISTINCT s.root FROM session_projects s WHERE s.owner_id = ? AND s.machine_id = ? AND s.origin IS NULL AND NOT EXISTS (SELECT 1 FROM session_projects o WHERE o.owner_id = s.owner_id AND o.machine_id = s.machine_id AND o.root = s.root AND o.origin IS NOT NULL AND o.project_id IS NOT NULL) ORDER BY s.root', [personId, machineId])).map((r) => r.root),
    rules: (personId, machineId) => db.all<DbRule>('SELECT directory, project_name, created_at FROM directory_rules WHERE person_id = ? AND machine_id = ? ORDER BY directory', [personId, machineId]),
    rule: (personId, machineId, directory) => db.get<DbRule>('SELECT directory, project_name, created_at FROM directory_rules WHERE person_id = ? AND machine_id = ? AND directory = ?', [personId, machineId, directory]),
    upsertRule: async (personId, machineId, directory, project, now) =>
      void (await run(
        'INSERT INTO directory_rules (person_id, machine_id, directory, project_name, created_at) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE project_name = VALUES(project_name)',
        [personId, machineId, directory, project, now],
      )),
    deleteRule: async (personId, machineId, directory) => (await run('DELETE FROM directory_rules WHERE person_id = ? AND machine_id = ? AND directory = ?', [personId, machineId, directory])) > 0,
  };
}
