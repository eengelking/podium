// The permanent delete of an archived group channel on SQLite (#1496, DECISIONS 88): a request, the Admins' answers, the lapse and the delete itself. Every function runs inside the caller's step (`PeopleStore.atomic`),
// so a request, an answer or the delete is one transaction. What is decided is in `channelDeleteRows.ts`, which every adapter shares; this file reads and writes the rows.
import type { DatabaseSync } from 'node:sqlite';
import { CHANNEL_LINE_ACTIONS, NO_PERSON, groupChannelThread } from '../groupChannelRows.js';
import { DELETE_LAPSE_MS, allApproved, channelNameOf, deleteDetail, deletedGroupName, nameBeforeArchive, resultOf, tallyOf, toDeleteRequest, type DbDeleteAnswer, type DbDeleteRequest } from '../channelDeleteRows.js';
import { PeopleError, checkTime, type ChannelDeleteRequest, type ChannelDeleteResult } from '../rows.js';
import { recordTold } from './groupNotices.js';

const LINES = CHANNEL_LINE_ACTIONS.map((a) => `'${a}'`).join(', ');
/** Whether the person is a named Admin now: a person whose token is not revoked and who is in the built-in Administrators group. */
const adminNow = (id: string): string => `EXISTS (SELECT 1 FROM people p JOIN person_groups pg ON pg.person_id = p.id JOIN groups g ON g.id = pg.group_id WHERE p.id = ${id} AND p.revoked_at IS NULL AND g.built_in = 1)`;
const SERVER = { id: null, name: 'Podium' } as const;

export interface Group {
  id: number;
  name: string;
  archived_at: number | null;
  deleted_at: number | null;
}
interface Actor {
  id: number | null;
  name: string;
}

const one = <T>(db: DatabaseSync, sql: string, ...args: (string | number | null)[]): T | undefined => db.prepare(sql).get(...args) as unknown as T | undefined;
const run = (db: DatabaseSync, sql: string, ...args: (string | number | null)[]): number => Number(db.prepare(sql).run(...args).changes);

const answersOf = (db: DatabaseSync, groupId: number): DbDeleteAnswer[] =>
  db.prepare(
    `SELECT a.person_id AS person_id, a.person_name AS person_name, a.answer AS answer, CASE WHEN ${adminNow('a.person_id')} THEN 1 ELSE 0 END AS counts
     FROM channel_delete_answers a WHERE a.group_id = ? ORDER BY a.person_id`,
  ).all(groupId) as unknown as DbDeleteAnswer[];

const requestOf = (db: DatabaseSync, groupId: number): DbDeleteRequest | undefined =>
  one<DbDeleteRequest>(db, 'SELECT group_id, requested_at, requested_by_id, requested_by_name, expires_at, state, ended_at, ended_by_id, ended_by_name, admins_at_start FROM channel_delete_requests WHERE group_id = ?', groupId);

/** The group, refused when it is unknown, deleted or live: a permanent delete acts on an archived group only. */
function archivedGroup(db: DatabaseSync, groupId: number): Group {
  const g = one<Group>(db, 'SELECT id, name, archived_at, deleted_at FROM groups WHERE id = ?', groupId);
  if (!g) throw new PeopleError('not_found', 'That group does not exist');
  if (g.deleted_at !== null) throw new PeopleError('deleted', 'That group has been deleted');
  if (g.archived_at === null) throw new PeopleError('not_archived', 'Only an archived group can be deleted for good');
  return g;
}

/** One event of a permanent delete, written in the step that makes it, with who is told of it (every named Admin but the one acting). The group is named as it was before it was archived. */
function event(db: DatabaseSync, g: Group, action: 'delete_requested' | 'delete_approved' | 'delete_refused' | 'delete_expired' | 'deleted', now: number, by: Actor, r: DbDeleteRequest, answers: readonly DbDeleteAnswer[]): void {
  const t = tallyOf(answers);
  const detail = deleteDetail({ approved: t.approved, of: t.of, admins: Number(r.admins_at_start), expiresAt: Number(r.expires_at) });
  const changeId = Number(
    db.prepare('INSERT INTO group_changes (t, person_id, group_id, group_name, action, by_id, by_name, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(now, NO_PERSON, g.id, nameBeforeArchive(g.name, Number(g.archived_at)), action, by.id, by.name.slice(0, 80), detail).lastInsertRowid,
  );
  recordTold(db, { changeId, groupId: g.id, action, subject: null, by: by.id });
}

/** An open request past its time is ended as `expired`, and every Admin is told. True when it lapsed. */
function lapse(db: DatabaseSync, g: Group, now: number): boolean {
  const r = requestOf(db, g.id);
  if (!r || r.state !== 'open' || Number(r.expires_at) > now) return false;
  run(db, "UPDATE channel_delete_requests SET state = 'expired', ended_at = ?, ended_by_id = NULL, ended_by_name = NULL WHERE group_id = ?", now, g.id);
  event(db, g, 'delete_expired', now, SERVER, { ...r, state: 'expired' }, answersOf(db, g.id));
  return true;
}

/**
 * Removes a group's channel and everything kept under its id, and renames the group row so it is no group's (see `PeopleStoreApi.requestChannelDelete`). What stays: the group row (id, built-in flag, the time it was archived), the spend
 * rows (by id, with the name rewritten), the Admin log and the events of the delete. `by` is the Admin whose act ran it.
 */
function purge(db: DatabaseSync, g: Group, now: number, by: Actor, r: DbDeleteRequest, answers: readonly DbDeleteAnswer[]): void {
  const id = g.id;
  const thread = groupChannelThread(id);
  const name = deletedGroupName(id);
  // The event is written first, while the group still has its name and the Admins are still read, and it stays.
  event(db, g, 'deleted', now, by, r, answers);
  // The pins of its messages, and the notices of its pins removed with who acknowledged them (#1036).
  run(db, 'DELETE FROM chat_pins WHERE message_id IN (SELECT id FROM gchannel_messages WHERE channel_id = ?)', id);
  run(db, 'DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE thread = ?)', thread);
  run(db, 'DELETE FROM chat_pin_notices WHERE thread = ?', thread);
  run(db, 'DELETE FROM gchannel_messages WHERE channel_id = ?', id);
  run(db, 'DELETE FROM gchannel_agents WHERE channel_id = ?', id);
  for (const table of ['chat_read_state', 'chat_admin_owed', 'chat_admin_reads']) run(db, `DELETE FROM ${table} WHERE thread = ?`, thread);
  run(db, 'DELETE FROM settings WHERE key = ? OR key LIKE ?', `chat.flag.${thread}:global`, `chat.flag.${thread}:person:%`);
  run(db, `DELETE FROM group_change_told WHERE change_id IN (SELECT id FROM group_changes WHERE group_id = ? AND action IN (${LINES}))`, id);
  run(db, `DELETE FROM group_changes WHERE group_id = ? AND action IN (${LINES})`, id);
  run(db, 'DELETE FROM person_groups WHERE group_id = ?', id);
  run(db, 'DELETE FROM project_groups WHERE group_id = ?', id);
  run(db, 'DELETE FROM gchannels WHERE id = ?', id);
  run(db, 'DELETE FROM group_renames WHERE group_id = ?', id);
  run(db, 'UPDATE project_changes SET group_name = ? WHERE group_id = ?', name, id);
  for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) run(db, `UPDATE ${table} SET group_name = ? WHERE group_id = ?`, name, id);
  run(db, 'UPDATE groups SET name = ?, name_lower = ?, deleted_at = ? WHERE id = ?', name, name, now, id);
  run(db, 'DELETE FROM channel_delete_answers WHERE group_id = ?', id);
  run(db, 'DELETE FROM channel_delete_requests WHERE group_id = ?', id);
}

export function requestChannelDelete(db: DatabaseSync, groupId: number, personId: number, now: number): ChannelDeleteResult {
  checkTime(now, 'A request time');
  const g = archivedGroup(db, groupId);
  const who = one<{ name: string }>(db, `SELECT name FROM people WHERE id = ? AND ${adminNow('?')}`, personId, personId);
  if (!who) throw new PeopleError('no_named_admin', 'Only a named Admin can ask for a group to be deleted for good');
  lapse(db, g, now);
  if (requestOf(db, groupId)?.state === 'open') throw new PeopleError('already_open', 'A request to delete this group is already open');
  const admins = db.prepare('SELECT p.id AS id, p.name AS name FROM people p JOIN person_groups pg ON pg.person_id = p.id JOIN groups g ON g.id = pg.group_id WHERE g.built_in = 1 AND p.revoked_at IS NULL ORDER BY p.id').all() as unknown as { id: number; name: string }[];
  // A new request replaces an ended one and its answers.
  run(db, 'DELETE FROM channel_delete_answers WHERE group_id = ?', groupId);
  run(db, 'DELETE FROM channel_delete_requests WHERE group_id = ?', groupId);
  run(db, "INSERT INTO channel_delete_requests (group_id, requested_at, requested_by_id, requested_by_name, expires_at, state, admins_at_start) VALUES (?, ?, ?, ?, ?, 'open', ?)", groupId, now, personId, who.name, now + DELETE_LAPSE_MS, admins.length);
  // Starting is the asker's own approval.
  for (const a of admins) run(db, 'INSERT INTO channel_delete_answers (group_id, person_id, person_name, answer, answered_at) VALUES (?, ?, ?, ?, ?)', groupId, a.id, a.name, a.id === personId ? 'approved' : 'pending', a.id === personId ? now : null);
  const r = requestOf(db, groupId)!;
  const answers = answersOf(db, groupId);
  const by = { id: personId, name: who.name };
  if (allApproved(tallyOf(answers))) {
    // The only Admin: their own approval is enough, and the delete happens at once.
    purge(db, g, now, by, r, answers);
    return resultOf('deleted', tallyOf(answers), g);
  }
  event(db, g, 'delete_requested', now, by, r, answers);
  return resultOf('open', tallyOf(answers), g);
}

export function answerChannelDelete(db: DatabaseSync, groupId: number, personId: number, answer: 'approve' | 'refuse', now: number): ChannelDeleteResult {
  checkTime(now, 'An answer time');
  const g = archivedGroup(db, groupId);
  // A request past its time is ended by this call and answers nothing.
  if (lapse(db, g, now)) return resultOf('expired', tallyOf(answersOf(db, groupId)), g);
  const r = requestOf(db, groupId);
  if (!r || r.state !== 'open') throw new PeopleError('not_open', 'There is no open request to delete this group');
  const who = one<{ name: string }>(db, `SELECT name FROM people WHERE id = ? AND ${adminNow('?')}`, personId, personId);
  const mine = one<{ answer: string }>(db, 'SELECT answer FROM channel_delete_answers WHERE group_id = ? AND person_id = ?', groupId, personId);
  if (!who || !mine) throw new PeopleError('no_named_admin', 'Only an Admin asked when the request was made can answer it');
  if (mine.answer === 'approved') throw new PeopleError('already_answered', 'That Admin has already approved this request');
  const by = { id: personId, name: who.name };
  if (answer === 'refuse') {
    run(db, "UPDATE channel_delete_requests SET state = 'refused', ended_at = ?, ended_by_id = ?, ended_by_name = ? WHERE group_id = ?", now, personId, who.name, groupId);
    event(db, g, 'delete_refused', now, by, { ...r, state: 'refused' }, answersOf(db, groupId));
    return resultOf('refused', tallyOf(answersOf(db, groupId)), g);
  }
  run(db, "UPDATE channel_delete_answers SET answer = 'approved', answered_at = ? WHERE group_id = ? AND person_id = ?", now, groupId, personId);
  const answers = answersOf(db, groupId);
  const tally = tallyOf(answers);
  // The last approval runs the delete in this step.
  if (allApproved(tally)) {
    purge(db, g, now, by, r, answers);
    return resultOf('deleted', tally, g);
  }
  event(db, g, 'delete_approved', now, by, r, answers);
  return resultOf('open', tally, g);
}

/** Resolves with the channel's name as it was before it was archived, for the Admin log. */
export function cancelChannelDelete(db: DatabaseSync, groupId: number, personId: number): { name: string } {
  const r = requestOf(db, groupId);
  if (!r || r.state !== 'open') throw new PeopleError('not_open', 'There is no open request to delete this group');
  if (Number(r.requested_by_id) !== personId) throw new PeopleError('not_requester', 'Only the Admin who asked can cancel the request');
  const g = one<Group>(db, 'SELECT id, name, archived_at, deleted_at FROM groups WHERE id = ?', groupId)!;
  // Cancelled, it leaves nothing: no row and no notice (the Admin log records it).
  run(db, 'DELETE FROM channel_delete_answers WHERE group_id = ?', groupId);
  run(db, 'DELETE FROM channel_delete_requests WHERE group_id = ?', groupId);
  return { name: channelNameOf(g) };
}

/** Ends every open request whose seven days have passed, telling every Admin of each. Resolves with the groups, in id order, each with the name it had before it was archived. */
export function expireChannelDeletes(db: DatabaseSync, now: number): { id: number; name: string }[] {
  checkTime(now, 'A sweep time');
  const out: { id: number; name: string }[] = [];
  for (const r of db.prepare("SELECT group_id FROM channel_delete_requests WHERE state = 'open' AND expires_at <= ? ORDER BY group_id").all(now) as unknown as { group_id: number }[]) {
    const g = one<Group>(db, 'SELECT id, name, archived_at, deleted_at FROM groups WHERE id = ?', r.group_id);
    if (g && g.archived_at !== null && lapse(db, g, now)) out.push({ id: Number(g.id), name: channelNameOf(g) });
  }
  return out;
}

export function getChannelDelete(db: DatabaseSync, groupId: number): ChannelDeleteRequest | null {
  const r = requestOf(db, groupId);
  return r ? toDeleteRequest(r, answersOf(db, groupId)) : null;
}

/** The request of each of these groups, for a page of Admin > Archived channels. */
export function requestsOf(db: DatabaseSync, groupIds: readonly number[]): Map<number, ChannelDeleteRequest> {
  const out = new Map<number, ChannelDeleteRequest>();
  for (const id of groupIds) {
    const r = getChannelDelete(db, id);
    if (r) out.set(id, r);
  }
  return out;
}

/** Called by an unarchive: an open request blocks it (a lapsed one is ended first), and an ended one is no longer about anything, so it goes. */
export function clearForUnarchive(db: DatabaseSync, g: Group, now: number): void {
  lapse(db, g, now);
  if (requestOf(db, g.id)?.state === 'open') throw new PeopleError('delete_pending', 'A request to delete this group for good is open. Answer it, wait for it to lapse, or cancel it first.');
  run(db, 'DELETE FROM channel_delete_answers WHERE group_id = ?', g.id);
  run(db, 'DELETE FROM channel_delete_requests WHERE group_id = ?', g.id);
}
