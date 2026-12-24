// Who is told of a change to a group's channel, and who has acknowledged it, on MariaDB (#1488, DECISIONS 88 rule 9): the SQLite store's logic over `MariaDbConn`. The rows are written in the transaction that
// writes the `group_changes` line, by the group's and the person's id and never a name. Which person is told is worked out by `toldFor`, which every adapter shares.
import { isDeleteAction, toGroupNotice, toldFor, type DbNotice, type NoticeAction } from '../groupChannelRows.js';
import type { GroupNotice } from '../rows.js';
import type { MariaDbConn } from './conn.js';

/** What a change is, for who is told of it. `subject` is the person added, removed, revoked or restored (null for an archive and an unarchive), `by` the person who acted (null for the server and the admin secret). */
export interface ToldOf {
  changeId: number;
  groupId: number;
  action: NoticeAction;
  subject: number | null;
  by: number | null;
  /** The subject is being deleted: they are told nothing and not counted. */
  gone?: boolean;
}

/** Stores who is told of one change (the same rules as the SQLite adapter's `recordTold`). Must run in the transaction that wrote the line. */
export async function recordTold(db: MariaDbConn, x: ToldOf): Promise<void> {
  // An archive and an unarchive tell the Admins too, and so does every event of a permanent delete (#1496), which is about an archived group and is told to no member.
  const deleting = isDeleteAction(x.action);
  const archiving = x.action === 'archived' || x.action === 'unarchived' || deleting;
  // An archive or an unarchive takes the project from the group's people and gives it back, channel or not, so it tells them as well as the maintainers and the Admins (#1433). Any other change to a group with no channel tells only the person taken out of it.
  const channel = await db.get('SELECT archived_at AS archived_at FROM gchannels WHERE id = ?', [x.groupId]) as { archived_at: number | null } | undefined;
  const hasMembers = x.action === 'archived' || x.action === 'unarchived' || (channel !== undefined && (archiving || channel.archived_at === null));
  const ids = (rows: { id: number }[]): number[] => rows.map((r) => Number(r.id));
  const members = !hasMembers ? [] : ids(await db.all<{ id: number }>('SELECT pg.person_id AS id FROM person_groups pg JOIN people p ON p.id = pg.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL ORDER BY pg.person_id', [x.groupId]));
  const admins = archiving ? ids(await db.all<{ id: number }>('SELECT pg.person_id AS id FROM person_groups pg JOIN "groups" g ON g.id = pg.group_id JOIN people p ON p.id = pg.person_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY pg.person_id')) : [];
  // The people appointed maintainers of a project the group is assigned to (#1433). A group's archive takes its project away from its members, so the maintainers are told as well.
  const maintainers = x.action === 'archived' || x.action === 'unarchived'
    ? ids(await db.all<{ id: number }>('SELECT DISTINCT pm.person_id AS id FROM project_maintainers pm JOIN project_groups pg ON pg.project_id = pm.project_id JOIN people p ON p.id = pm.person_id WHERE pg.group_id = ? AND p.revoked_at IS NULL ORDER BY pm.person_id', [x.groupId]))
    : [];
  const told = toldFor({ action: x.action, subject: x.subject, by: x.by, gone: x.gone === true, members, admins, maintainers });
  for (const t of told) await db.run('INSERT INTO group_change_told (change_id, group_id, person_id, kind) VALUES (?, ?, ?, ?)', [x.changeId, x.groupId, t.personId, t.kind]);
}

/** The notices a person is owed, oldest first, by time and then by the change's id. */
export async function noticesOwed(db: MariaDbConn, personId: number): Promise<GroupNotice[]> {
  const rows = await db.all<DbNotice>(
    `SELECT t.change_id AS change_id, t.group_id AS group_id, c.group_name AS group_name, c.action AS action, c.person_id AS person_id, (SELECT p.name FROM people p WHERE p.id = c.person_id) AS person_name,
       c.by_id AS by_id, c.by_name AS by_name, c.t AS t, t.kind AS kind, c.detail AS detail, (SELECT COUNT(*) FROM gchannels g WHERE g.id = t.group_id) AS has_channel
     FROM group_change_told t JOIN group_changes c ON c.id = t.change_id WHERE t.person_id = ? AND t.acked_at IS NULL ORDER BY c.t, c.id`,
    [personId],
  );
  return rows.map(toGroupNotice);
}

/** Acknowledges one notice. True when it was owed. */
export async function acknowledgeNotice(db: MariaDbConn, changeId: number, personId: number, now: number): Promise<boolean> {
  return (await db.run('UPDATE group_change_told SET acked_at = ? WHERE change_id = ? AND person_id = ? AND acked_at IS NULL', [now, changeId, personId])) > 0;
}

/** A deleted person is owed nothing, and none can be acknowledged for them. */
export async function forgetNotices(db: MariaDbConn, personId: number): Promise<void> {
  await db.run('DELETE FROM group_change_told WHERE person_id = ?', [personId]);
}
