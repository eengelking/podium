// The permanent delete of an archived group channel on MariaDB (#1496, DECISIONS 88): the SQLite adapter's logic over `MariaDbConn`. Every function runs inside the caller's transaction (`MariaDbConn.tx`, which the gate serializes, as it
// does for the archive and the unarchive), so a request, an answer or the delete is one transaction. What is decided is in `channelDeleteRows.ts`, which every adapter shares; this file reads and writes the rows.
import { CHANNEL_LINE_ACTIONS, NO_PERSON, groupChannelThread } from '../groupChannelRows.js';
import { DELETE_LAPSE_MS, allApproved, channelNameOf, deleteDetail, deletedGroupName, nameBeforeArchive, resultOf, tallyOf, toDeleteRequest, type DbDeleteAnswer, type DbDeleteRequest } from '../channelDeleteRows.js';
import { PeopleError, checkTime, type ChannelDeleteRequest, type ChannelDeleteResult } from '../rows.js';
import { recordTold } from './groupNotices.js';
import type { MariaDbConn, Param } from './conn.js';

const LINES = CHANNEL_LINE_ACTIONS.map((a) => `'${a}'`).join(', ');
/** Whether the person is a named Admin now: a person whose token is not revoked and who is in the built-in Administrators group. */
const adminNow = (id: string): string => `EXISTS (SELECT 1 FROM people p JOIN person_groups pg ON pg.person_id = p.id JOIN "groups" g ON g.id = pg.group_id WHERE p.id = ${id} AND p.revoked_at IS NULL AND g.built_in = 1)`;
const SERVER = { id: null, name: 'Podium' } as const;

interface Group {
  id: number;
  name: string;
  archived_at: number | null;
  deleted_at: number | null;
}
interface Actor {
  id: number | null;
  name: string;
}

const answersOf = (db: MariaDbConn, groupId: number): Promise<DbDeleteAnswer[]> =>
  db.all<DbDeleteAnswer>(
    `SELECT a.person_id AS person_id, a.person_name AS person_name, a.answer AS answer, CASE WHEN ${adminNow('a.person_id')} THEN 1 ELSE 0 END AS counts
     FROM channel_delete_answers a WHERE a.group_id = ? ORDER BY a.person_id`,
    [groupId],
  );

const requestOf = (db: MariaDbConn, groupId: number): Promise<DbDeleteRequest | undefined> =>
  db.get<DbDeleteRequest>('SELECT group_id, requested_at, requested_by_id, requested_by_name, expires_at, state, ended_at, ended_by_id, ended_by_name, admins_at_start FROM channel_delete_requests WHERE group_id = ?', [groupId]);

const groupRow = (db: MariaDbConn, groupId: number): Promise<Group | undefined> => db.get<Group>('SELECT id, name, archived_at, deleted_at FROM "groups" WHERE id = ?', [groupId]);

/** The group, refused when it is unknown, deleted or live: a permanent delete acts on an archived group only. */
async function archivedGroup(db: MariaDbConn, groupId: number): Promise<Group> {
  const g = await groupRow(db, groupId);
  if (!g) throw new PeopleError('not_found', 'That group does not exist');
  if (g.deleted_at !== null) throw new PeopleError('deleted', 'That group has been deleted');
  if (g.archived_at === null) throw new PeopleError('not_archived', 'Only an archived group can be deleted for good');
  return g;
}

/** One event of a permanent delete, written in the transaction that makes it, with who is told of it (every named Admin but the one acting). The group is named as it was before it was archived. */
async function event(db: MariaDbConn, g: Group, action: 'delete_requested' | 'delete_approved' | 'delete_refused' | 'delete_expired' | 'deleted', now: number, by: Actor, r: DbDeleteRequest, answers: readonly DbDeleteAnswer[]): Promise<void> {
  const t = tallyOf(answers);
  const detail = deleteDetail({ approved: t.approved, of: t.of, admins: Number(r.admins_at_start), expiresAt: Number(r.expires_at) });
  const row = await db.get<{ id: number }>(
    'INSERT INTO group_changes (t, person_id, group_id, group_name, action, by_id, by_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id',
    [now, NO_PERSON, g.id, nameBeforeArchive(g.name, Number(g.archived_at)), action, by.id, by.name.slice(0, 80), detail],
  );
  await recordTold(db, { changeId: Number(row!.id), groupId: g.id, action, subject: null, by: by.id });
}

/** An open request past its time is ended as `expired`, and every Admin is told. True when it lapsed. */
async function lapse(db: MariaDbConn, g: Group, now: number): Promise<boolean> {
  const r = await requestOf(db, g.id);
  if (!r || r.state !== 'open' || Number(r.expires_at) > now) return false;
  await db.run("UPDATE channel_delete_requests SET state = 'expired', ended_at = ?, ended_by_id = NULL, ended_by_name = NULL WHERE group_id = ?", [now, g.id]);
  await event(db, g, 'delete_expired', now, SERVER, { ...r, state: 'expired' }, await answersOf(db, g.id));
  return true;
}

/**
 * Removes a group's channel and everything kept under its id, and renames the group row so it is no group's (see `PeopleStoreApi.requestChannelDelete`). What stays: the group row (id, built-in flag, the time it was archived), the spend
 * rows (by id, with the name rewritten), the Admin log and the events of the delete. `by` is the Admin whose act ran it.
 */
async function purge(db: MariaDbConn, g: Group, now: number, by: Actor, r: DbDeleteRequest, answers: readonly DbDeleteAnswer[]): Promise<void> {
  const id = g.id;
  const thread = groupChannelThread(id);
  const name = deletedGroupName(id);
  // The event is written first, while the group still has its name and the Admins are still read, and it stays.
  await event(db, g, 'deleted', now, by, r, answers);
  // The pins of its messages, and the notices of its pins removed with who acknowledged them (#1036).
  await db.run('DELETE FROM chat_pins WHERE message_id IN (SELECT id FROM gchannel_messages WHERE channel_id = ?)', [id]);
  await db.run('DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE thread = ?)', [thread]);
  await db.run('DELETE FROM chat_pin_notices WHERE thread = ?', [thread]);
  await db.run('DELETE FROM gchannel_messages WHERE channel_id = ?', [id]);
  await db.run('DELETE FROM gchannel_agents WHERE channel_id = ?', [id]);
  for (const table of ['chat_read_state', 'chat_admin_owed', 'chat_admin_reads']) await db.run(`DELETE FROM ${table} WHERE thread = ?`, [thread]);
  await db.run('DELETE FROM settings WHERE key = ? OR key LIKE ?', [`chat.flag.${thread}:global`, `chat.flag.${thread}:person:%`]);
  await db.run(`DELETE FROM group_change_told WHERE change_id IN (SELECT id FROM group_changes WHERE group_id = ? AND action IN (${LINES}))`, [id]);
  await db.run(`DELETE FROM group_changes WHERE group_id = ? AND action IN (${LINES})`, [id]);
  await db.run('DELETE FROM person_groups WHERE group_id = ?', [id]);
  await db.run('DELETE FROM project_groups WHERE group_id = ?', [id]);
  await db.run('DELETE FROM gchannels WHERE id = ?', [id]);
  await db.run('DELETE FROM group_renames WHERE group_id = ?', [id]);
  await db.run('UPDATE project_changes SET group_name = ? WHERE group_id = ?', [name, id]);
  for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) await db.run(`UPDATE ${table} SET group_name = ? WHERE group_id = ?`, [name, id]);
  await db.run('UPDATE "groups" SET name = ?, name_lower = ?, deleted_at = ? WHERE id = ?', [name, name, now, id]);
  await db.run('DELETE FROM channel_delete_answers WHERE group_id = ?', [id]);
  await db.run('DELETE FROM channel_delete_requests WHERE group_id = ?', [id]);
}

export async function requestChannelDelete(db: MariaDbConn, groupId: number, personId: number, now: number): Promise<ChannelDeleteResult> {
  checkTime(now, 'A request time');
  const g = await archivedGroup(db, groupId);
  const who = await db.get<{ name: string }>(`SELECT name FROM people WHERE id = ? AND ${adminNow('?')}`, [personId, personId]);
  if (!who) throw new PeopleError('no_named_admin', 'Only a named Admin can ask for a group to be deleted for good');
  await lapse(db, g, now);
  if ((await requestOf(db, groupId))?.state === 'open') throw new PeopleError('already_open', 'A request to delete this group is already open');
  const admins = await db.all<{ id: number; name: string }>('SELECT p.id AS id, p.name AS name FROM people p JOIN person_groups pg ON pg.person_id = p.id JOIN "groups" g ON g.id = pg.group_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY p.id');
  // A new request replaces an ended one and its answers.
  await db.run('DELETE FROM channel_delete_answers WHERE group_id = ?', [groupId]);
  await db.run('DELETE FROM channel_delete_requests WHERE group_id = ?', [groupId]);
  await db.run("INSERT INTO channel_delete_requests (group_id, requested_at, requested_by_id, requested_by_name, expires_at, state, admins_at_start) VALUES (?, ?, ?, ?, ?, 'open', ?)", [groupId, now, personId, who.name, now + DELETE_LAPSE_MS, admins.length]);
  // Starting is the asker's own approval.
  for (const a of admins) {
    const mine = Number(a.id) === personId;
    await db.run('INSERT INTO channel_delete_answers (group_id, person_id, person_name, answer, answered_at) VALUES (?, ?, ?, ?, ?)', [groupId, a.id, a.name, mine ? 'approved' : 'pending', mine ? now : null] as Param[]);
  }
  const r = (await requestOf(db, groupId))!;
  const answers = await answersOf(db, groupId);
  const by = { id: personId, name: who.name };
  if (allApproved(tallyOf(answers))) {
    // The only Admin: their own approval is enough, and the delete happens at once.
    await purge(db, g, now, by, r, answers);
    return resultOf('deleted', tallyOf(answers), g);
  }
  await event(db, g, 'delete_requested', now, by, r, answers);
  return resultOf('open', tallyOf(answers), g);
}

export async function answerChannelDelete(db: MariaDbConn, groupId: number, personId: number, answer: 'approve' | 'refuse', now: number): Promise<ChannelDeleteResult> {
  checkTime(now, 'An answer time');
  const g = await archivedGroup(db, groupId);
  // A request past its time is ended by this call and answers nothing.
  if (await lapse(db, g, now)) return resultOf('expired', tallyOf(await answersOf(db, groupId)), g);
  const r = await requestOf(db, groupId);
  if (!r || r.state !== 'open') throw new PeopleError('not_open', 'There is no open request to delete this group');
  const who = await db.get<{ name: string }>(`SELECT name FROM people WHERE id = ? AND ${adminNow('?')}`, [personId, personId]);
  const mine = await db.get<{ answer: string }>('SELECT answer FROM channel_delete_answers WHERE group_id = ? AND person_id = ?', [groupId, personId]);
  if (!who || !mine) throw new PeopleError('no_named_admin', 'Only an Admin asked when the request was made can answer it');
  if (mine.answer === 'approved') throw new PeopleError('already_answered', 'That Admin has already approved this request');
  const by = { id: personId, name: who.name };
  if (answer === 'refuse') {
    await db.run("UPDATE channel_delete_requests SET state = 'refused', ended_at = ?, ended_by_id = ?, ended_by_name = ? WHERE group_id = ?", [now, personId, who.name, groupId]);
    const answers = await answersOf(db, groupId);
    await event(db, g, 'delete_refused', now, by, { ...r, state: 'refused' }, answers);
    return resultOf('refused', tallyOf(answers), g);
  }
  await db.run("UPDATE channel_delete_answers SET answer = 'approved', answered_at = ? WHERE group_id = ? AND person_id = ?", [now, groupId, personId]);
  const answers = await answersOf(db, groupId);
  const tally = tallyOf(answers);
  // The last approval runs the delete in this transaction.
  if (allApproved(tally)) {
    await purge(db, g, now, by, r, answers);
    return resultOf('deleted', tally, g);
  }
  await event(db, g, 'delete_approved', now, by, r, answers);
  return resultOf('open', tally, g);
}

export async function cancelChannelDelete(db: MariaDbConn, groupId: number, personId: number): Promise<{ name: string }> {
  const r = await requestOf(db, groupId);
  if (!r || r.state !== 'open') throw new PeopleError('not_open', 'There is no open request to delete this group');
  if (Number(r.requested_by_id) !== personId) throw new PeopleError('not_requester', 'Only the Admin who asked can cancel the request');
  const g = (await groupRow(db, groupId))!;
  // Cancelled, it leaves nothing: no row and no notice (the Admin log records it). Resolves with the channel's name as it was before it was archived, for the Admin log.
  await db.run('DELETE FROM channel_delete_answers WHERE group_id = ?', [groupId]);
  await db.run('DELETE FROM channel_delete_requests WHERE group_id = ?', [groupId]);
  return { name: channelNameOf(g) };
}

/** Ends every open request whose seven days have passed, telling every Admin of each. Resolves with the groups, in id order. */
export async function expireChannelDeletes(db: MariaDbConn, now: number): Promise<{ id: number; name: string }[]> {
  checkTime(now, 'A sweep time');
  const out: { id: number; name: string }[] = [];
  for (const r of await db.all<{ group_id: number }>("SELECT group_id FROM channel_delete_requests WHERE state = 'open' AND expires_at <= ? ORDER BY group_id", [now])) {
    const g = await groupRow(db, Number(r.group_id));
    if (g && g.archived_at !== null && (await lapse(db, g, now))) out.push({ id: Number(g.id), name: channelNameOf(g) });
  }
  return out;
}

export async function getChannelDelete(db: MariaDbConn, groupId: number): Promise<ChannelDeleteRequest | null> {
  const r = await requestOf(db, groupId);
  return r ? toDeleteRequest(r, await answersOf(db, groupId)) : null;
}

/** The request of each of these groups, for a page of Admin > Archived channels. */
export async function requestsOf(db: MariaDbConn, groupIds: readonly number[]): Promise<Map<number, ChannelDeleteRequest>> {
  const out = new Map<number, ChannelDeleteRequest>();
  for (const id of groupIds) {
    const r = await getChannelDelete(db, id);
    if (r) out.set(id, r);
  }
  return out;
}

/** Called by an unarchive: an open request blocks it (a lapsed one is ended first), and an ended one is no longer about anything, so it goes. */
export async function clearForUnarchive(db: MariaDbConn, groupId: number, now: number): Promise<void> {
  const g = await groupRow(db, groupId);
  if (!g) return;
  await lapse(db, g, now);
  if ((await requestOf(db, g.id))?.state === 'open') throw new PeopleError('delete_pending', 'A request to delete this group for good is open. Answer it, wait for it to lapse, or cancel it first.');
  await db.run('DELETE FROM channel_delete_answers WHERE group_id = ?', [g.id]);
  await db.run('DELETE FROM channel_delete_requests WHERE group_id = ?', [g.id]);
}
