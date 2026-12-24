// Contract cases for the permanent delete of an archived group channel (#1496, DECISIONS 88): a named Admin asks, every Admin named at that moment approves or refuses, a request lapses after seven days, and the last
// approval (or the only Admin's own) deletes the group's channel and everything kept under its id in one transaction. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { groupChannelThread, isDeleteAction } from './groupChannelRows.js';
import type { ContractAdapter } from './contractAdapter.js';
import type { PersonRow } from './rows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const LAPSE = 7 * DAY;

const person = async (s: Storage, name: string, groups: number[] = [], at = T0): Promise<PersonRow> => (await s.people.createPerson(name, groups, at)).person;
const said = (p: PersonRow, text: string) => ({ authorKind: 'person' as const, authorRef: p.name, authorName: p.name, authorId: p.id, text });
const rejects = async (p: Promise<unknown>, code: string): Promise<void> => {
  await expect(p).rejects.toMatchObject({ code });
};

/** `count` Admins (root1, root2, ...), and the group `crew` with ann and bob, which has its channel. */
async function world(s: Storage, count: number) {
  const adminsId = (await s.people.administratorsGroupId())!;
  const admins: PersonRow[] = [];
  for (let i = 1; i <= count; i++) admins.push(await person(s, `root${i}`, [adminsId], T0 + i));
  const g = await s.people.createGroup('crew', T0 + 10);
  const ann = await person(s, 'ann', [g.id], T0 + 11);
  const bob = await person(s, 'bob', [g.id], T0 + 12);
  return { adminsId, admins, g, ann, bob };
}
type World = Awaited<ReturnType<typeof world>>;

/** Archives `crew`, as the first Admin. */
const archive = (s: Storage, w: World, at = T0 + 100): Promise<unknown> => s.people.deleteGroup(w.g.id, at, { name: 'root1', id: w.admins[0]!.id });

/** What a person is owed of a permanent delete, in order: `<action>:<by>:<kind>:<severity>`. */
const eventsOf = async (s: Storage, p: PersonRow): Promise<string[]> =>
  (await s.people.groupNoticesOwed(p.id)).filter((n) => isDeleteAction(n.action)).map((n) => `${n.action}:${n.byName}:${n.kind}:${n.severity}`);

export function channelDeleteCases(o: Openers): void {
  const adapterOf = (name: string): ContractAdapter => o.adapters.find((a) => a.name === name)!;

  onEachAdapter(o, 'refuses a live group, an unknown one, a person who is not a named Admin and an answer or a cancel with no request, and writes nothing (#1496)', async (s) => {
    const w = await world(s, 2);
    const [a, b] = w.admins as [PersonRow, PersonRow];
    // A live group is never deleted for good: it is archived first.
    await rejects(s.people.requestChannelDelete(w.g.id, a.id, T0 + 50), 'not_archived');
    await rejects(s.people.requestChannelDelete(999_999, a.id, T0 + 50), 'not_found');
    await archive(s, w);
    // Only a named Admin: a member of the group, a person in no group and a revoked Admin are refused.
    await rejects(s.people.requestChannelDelete(w.g.id, w.ann.id, T0 + 101), 'no_named_admin');
    await rejects(s.people.requestChannelDelete(w.g.id, 999_999, T0 + 101), 'no_named_admin');
    await s.people.revoke(b.id, T0 + 102);
    await rejects(s.people.requestChannelDelete(w.g.id, b.id, T0 + 103), 'no_named_admin');
    // Nothing to answer and nothing to cancel.
    await rejects(s.people.answerChannelDelete(w.g.id, a.id, 'approve', T0 + 104), 'not_open');
    await rejects(s.people.cancelChannelDelete(w.g.id, a.id), 'not_open');
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
    expect((await s.people.listArchivedChannels({})).rows.map((r) => [r.id, r.request])).toEqual([[w.g.id, null]]);
    expect(await eventsOf(s, a)).toEqual([]);
    // A time that is not a whole number is refused before anything is written.
    await rejects(s.people.requestChannelDelete(w.g.id, a.id, 1.5), 'invalid');
  });

  onEachAdapter(o, 'asks every Admin named at the request, counts the asker\'s own approval, blocks an unarchive while it is open, and deletes with the last approval, telling every Admin and no member (#1496)', async (s) => {
    const w = await world(s, 3);
    const [a, b, c] = w.admins as [PersonRow, PersonRow, PersonRow];
    await archive(s, w);
    const at = T0 + 1000;
    expect(await s.people.requestChannelDelete(w.g.id, a.id, at)).toEqual({ state: 'open', approved: 1, of: 3, name: 'crew' });
    const open = {
      state: 'open', requestedAt: at, requestedById: a.id, requestedByName: 'root1', expiresAt: at + LAPSE, endedAt: null, endedById: null, endedByName: null, adminsAtStart: 3,
      approved: [{ id: a.id, name: 'root1' }], pending: [{ id: b.id, name: 'root2' }, { id: c.id, name: 'root3' }],
    };
    expect(await s.people.getChannelDelete(w.g.id)).toEqual(open);
    expect((await s.people.listArchivedChannels({})).rows.map((r) => r.request)).toEqual([open]);
    // The other Admins are told, with counts and the lapse date and no name; the asker, and the people of the group, are not.
    expect(await eventsOf(s, a)).toEqual([]);
    expect(await eventsOf(s, b)).toEqual(['delete_requested:root1:admin:warning']);
    expect(await eventsOf(s, c)).toEqual(['delete_requested:root1:admin:warning']);
    expect(await eventsOf(s, w.ann)).toEqual([]);
    expect(await eventsOf(s, w.bob)).toEqual([]);
    const told = (await s.people.groupNoticesOwed(b.id)).find((n) => n.action === 'delete_requested')!;
    expect(told).toMatchObject({ groupId: w.g.id, groupName: 'crew', personId: null, personName: null, byId: a.id, t: at, detail: { approved: 1, of: 3, admins: 3, expiresAt: at + LAPSE } });
    // One request at a time, and an open one blocks the unarchive, which leaves the group as it was.
    await rejects(s.people.requestChannelDelete(w.g.id, b.id, at + 1), 'already_open');
    await rejects(s.people.unarchiveGroup(w.g.id, at + 2), 'delete_pending');
    expect((await s.people.listArchivedChannels({})).total).toBe(1);
    // A member of the group, and an Admin who has answered, change nothing.
    await rejects(s.people.answerChannelDelete(w.g.id, w.ann.id, 'approve', at + 3), 'no_named_admin');
    expect(await s.people.answerChannelDelete(w.g.id, b.id, 'approve', at + 4)).toEqual({ state: 'open', approved: 2, of: 3, name: 'crew' });
    await rejects(s.people.answerChannelDelete(w.g.id, b.id, 'approve', at + 5), 'already_answered');
    await rejects(s.people.answerChannelDelete(w.g.id, b.id, 'refuse', at + 5), 'already_answered');
    expect((await s.people.getChannelDelete(w.g.id))!.approved.map((x) => x.name)).toEqual(['root1', 'root2']);
    expect(await eventsOf(s, a)).toEqual(['delete_approved:root2:admin:info']);
    expect(await eventsOf(s, c)).toEqual(['delete_requested:root1:admin:warning', 'delete_approved:root2:admin:info']);
    expect(await eventsOf(s, b)).toEqual(['delete_requested:root1:admin:warning']);
    // The last approval deletes at once, and the Admins but the one who approved are told, critically.
    expect(await s.people.answerChannelDelete(w.g.id, c.id, 'approve', at + 6)).toEqual({ state: 'deleted', approved: 3, of: 3, name: 'crew' });
    expect(await eventsOf(s, a)).toEqual(['delete_approved:root2:admin:info', 'deleted:root3:admin:critical']);
    expect(await eventsOf(s, b)).toEqual(['delete_requested:root1:admin:warning', 'deleted:root3:admin:critical']);
    expect(await eventsOf(s, c)).toEqual(['delete_requested:root1:admin:warning', 'delete_approved:root2:admin:info']);
    expect((await s.people.groupNoticesOwed(a.id)).find((n) => n.action === 'deleted')).toMatchObject({ groupId: w.g.id, groupName: 'crew', byId: c.id, t: at + 6, detail: { approved: 3, of: 3, admins: 3, expiresAt: at + LAPSE } });
    // The people who were in it are told nothing of it, and what they were owed of the channel went with it.
    expect(await s.people.groupNoticesOwed(w.ann.id)).toEqual([]);
    expect(await s.people.groupNoticesOwed(w.bob.id)).toEqual([]);
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
    expect((await s.people.listArchivedChannels({})).total).toBe(0);
    expect(await s.people.unarchiveGroup(w.g.id, at + 7)).toBeNull();
    await rejects(s.people.requestChannelDelete(w.g.id, a.id, at + 8), 'deleted');
    await rejects(s.people.answerChannelDelete(w.g.id, a.id, 'approve', at + 8), 'deleted');
  });

  onEachAdapter(o, 'ends a request with one refusal and tells every Admin, replaces an ended request with a new one, and lets a cancel by the asker alone clear it with no notice (#1496)', async (s) => {
    const w = await world(s, 3);
    const [a, b, c] = w.admins as [PersonRow, PersonRow, PersonRow];
    await archive(s, w);
    const at = T0 + 1000;
    await s.people.requestChannelDelete(w.g.id, a.id, at);
    expect(await s.people.answerChannelDelete(w.g.id, b.id, 'refuse', at + 1)).toEqual({ state: 'refused', approved: 1, of: 3, name: 'crew' });
    // The refusal stays on the group, with who ended it and who had approved, until a new request replaces it.
    expect(await s.people.getChannelDelete(w.g.id)).toEqual({
      state: 'refused', requestedAt: at, requestedById: a.id, requestedByName: 'root1', expiresAt: at + LAPSE, endedAt: at + 1, endedById: b.id, endedByName: 'root2', adminsAtStart: 3,
      approved: [{ id: a.id, name: 'root1' }], pending: [{ id: b.id, name: 'root2' }, { id: c.id, name: 'root3' }],
    });
    expect(await eventsOf(s, a)).toEqual(['delete_refused:root2:admin:warning']);
    expect(await eventsOf(s, c)).toEqual(['delete_requested:root1:admin:warning', 'delete_refused:root2:admin:warning']);
    expect(await eventsOf(s, b)).toEqual(['delete_requested:root1:admin:warning']);
    // No answer and no cancel changes an ended request, and it does not block the unarchive.
    await rejects(s.people.answerChannelDelete(w.g.id, c.id, 'approve', at + 2), 'not_open');
    await rejects(s.people.cancelChannelDelete(w.g.id, a.id), 'not_open');
    // A new request replaces it, and its answers.
    expect(await s.people.requestChannelDelete(w.g.id, b.id, at + 10)).toEqual({ state: 'open', approved: 1, of: 3, name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toMatchObject({ state: 'open', requestedById: b.id, endedAt: null, endedById: null, approved: [{ id: b.id, name: 'root2' }], pending: [{ id: a.id, name: 'root1' }, { id: c.id, name: 'root3' }] });
    // Only the asker cancels, and a cancel clears the request and its answers and tells no one.
    await rejects(s.people.cancelChannelDelete(w.g.id, a.id), 'not_requester');
    await rejects(s.people.cancelChannelDelete(w.g.id, w.ann.id), 'not_requester');
    const before = [(await eventsOf(s, a)).length, (await eventsOf(s, c)).length];
    expect(await s.people.cancelChannelDelete(w.g.id, b.id)).toEqual({ name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
    expect([(await eventsOf(s, a)).length, (await eventsOf(s, c)).length]).toEqual(before);
    await rejects(s.people.cancelChannelDelete(w.g.id, b.id), 'not_open');
    await rejects(s.people.answerChannelDelete(w.g.id, a.id, 'approve', at + 11), 'not_open');
    // Cleared, a request can be made again; it blocks the unarchive until the asker cancels, and then the group comes back with no request kept.
    await s.people.requestChannelDelete(w.g.id, c.id, at + 20);
    await rejects(s.people.unarchiveGroup(w.g.id, at + 21), 'delete_pending');
    await s.people.cancelChannelDelete(w.g.id, c.id);
    expect(await s.people.unarchiveGroup(w.g.id, at + 22)).toEqual({ id: w.g.id, name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
  });

  onEachAdapter(o, 'lapses a request after seven days with every Admin told, ends it when an answer or an unarchive finds it past its time, and lets a new one replace it (#1496)', async (s) => {
    const w = await world(s, 2);
    const [a, b] = w.admins as [PersonRow, PersonRow];
    await archive(s, w);
    const at = T0 + 1000;
    await s.people.requestChannelDelete(w.g.id, a.id, at);
    // The sweep ends a request at seven days and not before.
    expect(await s.people.expireChannelDeletes(at + LAPSE - 1)).toEqual([]);
    expect((await s.people.getChannelDelete(w.g.id))!.state).toBe('open');
    expect(await s.people.expireChannelDeletes(at + LAPSE)).toEqual([{ id: w.g.id, name: 'crew' }]);
    expect(await s.people.expireChannelDeletes(at + LAPSE + 1)).toEqual([]);
    expect(await s.people.getChannelDelete(w.g.id)).toMatchObject({ state: 'expired', endedAt: at + LAPSE, endedById: null, endedByName: null, approved: [{ id: a.id, name: 'root1' }], pending: [{ id: b.id, name: 'root2' }] });
    // The lapse is told to every Admin, the asker too: no Admin acted.
    expect(await eventsOf(s, a)).toEqual(['delete_expired:Podium:admin:info']);
    expect(await eventsOf(s, b)).toEqual(['delete_requested:root1:admin:warning', 'delete_expired:Podium:admin:info']);
    expect((await s.people.groupNoticesOwed(b.id)).find((n) => n.action === 'delete_expired')!.detail).toEqual({ approved: 1, of: 2, admins: 2, expiresAt: at + LAPSE });
    await rejects(s.people.answerChannelDelete(w.g.id, b.id, 'approve', at + LAPSE + 2), 'not_open');
    // A new request replaces the ended one. An answer that comes after its seven days, before any sweep, ends it and answers nothing.
    const again = at + 8 * DAY;
    expect(await s.people.requestChannelDelete(w.g.id, a.id, again)).toEqual({ state: 'open', approved: 1, of: 2, name: 'crew' });
    expect(await s.people.answerChannelDelete(w.g.id, b.id, 'approve', again + LAPSE + 5)).toEqual({ state: 'expired', approved: 1, of: 2, name: 'crew' });
    expect((await s.people.getChannelDelete(w.g.id))!.state).toBe('expired');
    expect((await eventsOf(s, a)).filter((e) => e.startsWith('delete_expired')).length).toBe(2);
    // So does a request on a group whose open request lapsed: it starts a new one, with the lapse told.
    const third = again + 9 * DAY;
    await s.people.requestChannelDelete(w.g.id, b.id, third);
    expect(await s.people.requestChannelDelete(w.g.id, a.id, third + LAPSE + 1)).toEqual({ state: 'open', approved: 1, of: 2, name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toMatchObject({ state: 'open', requestedById: a.id });
    // An unarchive past the seven days ends the request first and then brings the group back.
    expect(await s.people.unarchiveGroup(w.g.id, third + 2 * LAPSE + 2)).toEqual({ id: w.g.id, name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
  });

  onEachAdapter(o, 'drops an Admin who is revoked, deleted or out of Administrators from an open request, and does not ask one made an Admin after it (#1496)', async (s) => {
    const w = await world(s, 5);
    const [a, b, c, e, f] = w.admins as [PersonRow, PersonRow, PersonRow, PersonRow, PersonRow];
    await archive(s, w);
    const at = T0 + 1000;
    expect(await s.people.requestChannelDelete(w.g.id, a.id, at)).toEqual({ state: 'open', approved: 1, of: 5, name: 'crew' });
    await s.people.revoke(c.id, at + 1);
    await s.people.deleteMany([e.id], at + 2);
    await s.people.removeFromGroup(f.id, w.adminsId, at + 3);
    // One made an Admin later is not asked, and cannot answer.
    const d = await person(s, 'root6', [w.adminsId], at + 4);
    await rejects(s.people.answerChannelDelete(w.g.id, d.id, 'approve', at + 5), 'no_named_admin');
    await rejects(s.people.answerChannelDelete(w.g.id, c.id, 'approve', at + 5), 'no_named_admin');
    await rejects(s.people.answerChannelDelete(w.g.id, f.id, 'approve', at + 5), 'no_named_admin');
    // Of the five asked, two still count; the snapshot of how many were asked stays.
    expect(await s.people.getChannelDelete(w.g.id)).toMatchObject({ adminsAtStart: 5, approved: [{ id: a.id, name: 'root1' }], pending: [{ id: b.id, name: 'root2' }] });
    expect(await s.people.answerChannelDelete(w.g.id, b.id, 'approve', at + 6)).toEqual({ state: 'deleted', approved: 2, of: 2, name: 'crew' });
    // The Admin made later is told of the delete as every current Admin is, and the dropped ones are not told.
    expect(await eventsOf(s, d)).toEqual(['deleted:root2:admin:critical']);
    expect(await eventsOf(s, a)).toEqual(['deleted:root2:admin:critical']);
    expect(await eventsOf(s, f)).toEqual(['delete_requested:root1:admin:warning']);
  });

  onEachAdapter(o, 'deletes at once when the asker is the only Admin, and removes the channel and everything kept under its id, and nothing of another group (#1496)', async (s, name) => {
    const adapter = adapterOf(name);
    const w = await world(s, 1);
    const [a] = w.admins as [PersonRow];
    const clock = { at: T0 + 20 };
    const chat = s.chat({ now: () => clock.at });
    const gc = chat.groupChannels;
    const id = w.g.id;
    const thread = groupChannelThread(id);
    // A control group, which the delete must leave as it is.
    const ops = await s.people.createGroup('ops', T0 + 13);
    const cy = await person(s, 'cy', [ops.id], T0 + 14);
    const dee = await person(s, 'dee', [ops.id], T0 + 15);
    for (const [gid, by, other] of [[id, w.ann, w.bob], [ops.id, cy, dee]] as const) {
      clock.at += 10;
      const one = await gc.post(gid, said(by, 'one'));
      const two = await gc.post(gid, said(other, 'two'));
      // A pin, and the notice of another pin removed (#1036).
      await chat.pins.pin(groupChannelThread(gid), one!.id, { id: by.id, name: by.name }, clock.at);
      await chat.pins.pin(groupChannelThread(gid), two!.id, { id: other.id, name: other.name }, clock.at);
      await chat.pins.unpin(two!.id, { by: { id: other.id, name: other.name }, byAdmin: false, personId: null, at: clock.at });
      await gc.joinAgent(gid, `sess-${gid}`, by.id, clock.at + 1);
      await chat.readState.bumpMany(groupChannelThread(gid), [{ personId: by.id, mention: false }]);
      await chat.adminReads.mark(groupChannelThread(gid), 'root1', a.id, 'read', [by.id]);
      await chat.settings.setFlags(`gch:${gid}:global`, { paused: true });
      await chat.settings.setFlags(`gch:${gid}:person:${by.id}`, { disconnected: true });
    }
    // A project the group was assigned to, and the daily spend counted under the group, with its name kept with each row.
    const project = (await s.projects.resolveName('shop', T0)).project;
    await s.projects.assignGroup(project.id, id, T0 + 30, { name: 'root1', id: a.id });
    const day = '2026-10-02';
    const f = s.fleet;
    await f.insertUsage([{ day, ownerId: w.ann.id, owner: 'ann', groupId: id, group: 'crew', model: 'm', project: 'acme', sessions: 1, agents: 0, costUsd: 3, unpricedSessions: 0, tokIn: 1, tokOut: 1, tokCr: 1, tokCw: 1 }]);
    await f.insertPersonSessionsDaily([{ day, ownerId: w.ann.id, owner: 'ann', groupId: id, group: 'crew', harness: 'claude-code', sessions: 1 }]);
    await f.insertPlacesDaily([{ day, ownerId: w.ann.id, owner: 'ann', groupId: id, group: 'crew', harness: 'claude-code', project: 'acme', branch: 'main', sessions: 1 }]);
    await archive(s, w);
    const archivedName = `crew-${T0 + 100}`;
    const count = (table: string, column: string, value: string | number): Promise<number> => adapter.countWhere(s, table, column, value);
    // Before: what is kept under the id is there.
    expect([await count('gchannel_messages', 'channel_id', id), await count('gchannel_agents', 'channel_id', id), await count('chat_read_state', 'thread', thread), await count('person_groups', 'group_id', id)]).toEqual([2, 1, 1, 2]);
    const lines = await count('group_changes', 'group_id', id);
    expect(lines).toBeGreaterThan(2);
    // The only Admin's own approval is enough: it is deleted at once.
    expect(await s.people.requestChannelDelete(id, a.id, T0 + 200)).toEqual({ state: 'deleted', approved: 1, of: 1, name: 'crew' });
    // After: no row kept under the id is left, in any table.
    const gone: [string, string, string | number][] = [
      ['gchannel_messages', 'channel_id', id], ['gchannel_agents', 'channel_id', id], ['chat_read_state', 'thread', thread], ['chat_admin_reads', 'thread', thread], ['chat_admin_owed', 'thread', thread],
      ['settings', 'key', `chat.flag.${thread}:global`], ['settings', 'key', `chat.flag.${thread}:person:${w.ann.id}`], ['group_change_told', 'group_id', id], ['person_groups', 'group_id', id], ['project_groups', 'group_id', id],
      ['gchannels', 'id', id], ['group_renames', 'group_id', id], ['channel_delete_requests', 'group_id', id], ['channel_delete_answers', 'group_id', id], ['chat_pins', 'thread', thread], ['chat_pin_notices', 'thread', thread],
      ['usage_daily', 'group_name', 'crew'], ['person_sessions_daily', 'group_name', 'crew'], ['person_places_daily', 'group_name', 'crew'], ['project_changes', 'group_name', 'crew'], ['project_changes', 'group_name', archivedName],
    ];
    for (const [table, column, value] of gone) expect(await count(table, column, value), `${table}.${column} = ${value}`).toBe(0);
    // What stays: the group's row under a name that is no group's, the spend by the id with that name, the project history by id, and the one line of the delete itself.
    const placeholder = `(deleted group ${id})`;
    expect([await count('groups', 'id', id), await count('groups', 'name_lower', placeholder), await count('groups', 'name', placeholder), await count('groups', 'built_in', 0)]).toEqual([1, 1, 1, 2]);
    expect(await count('group_changes', 'group_id', id)).toBe(1);
    expect(await count('group_changes', 'action', 'deleted')).toBe(1);
    for (const table of ['usage_daily', 'person_sessions_daily', 'person_places_daily']) expect([await count(table, 'group_id', id), await count(table, 'group_name', placeholder)], table).toEqual([1, 1]);
    expect([await count('project_changes', 'group_id', id), await count('project_changes', 'group_name', placeholder)]).toEqual([1, 1]);
    expect((await f.groupNamesById()).find((g) => g.id === id)).toEqual({ id, name: placeholder });
    // Nothing of another group went.
    expect([await count('gchannel_messages', 'channel_id', ops.id), await count('gchannel_agents', 'channel_id', ops.id), await count('chat_read_state', 'thread', groupChannelThread(ops.id)), await count('chat_admin_reads', 'thread', groupChannelThread(ops.id))]).toEqual([2, 1, 1, 1]);
    expect([await count('settings', 'key', `chat.flag.gch:${ops.id}:global`), await count('person_groups', 'group_id', ops.id), await count('gchannels', 'id', ops.id)]).toEqual([1, 2, 1]);
    expect([await count('chat_pins', 'thread', groupChannelThread(ops.id)), await count('chat_pin_notices', 'thread', groupChannelThread(ops.id))]).toEqual([1, 1]);
    // It is in no list, cannot be found, unarchived or deleted again, and its name is free; the id is never given out again.
    expect((await s.people.allGroups()).map((g) => g.name)).toEqual(['administrators', 'ops']);
    expect(await s.people.getGroup(id)).toBeUndefined();
    expect(await s.people.groupSummary(id)).toBeUndefined();
    expect((await s.people.listArchivedChannels({})).total).toBe(0);
    expect(await s.people.unarchiveGroup(id, T0 + 201)).toBeNull();
    expect(await s.people.deleteGroup(id, T0 + 201)).toBeNull();
    await rejects(s.people.requestChannelDelete(id, a.id, T0 + 202), 'deleted');
    await rejects(s.people.renameGroup(id, 'back', T0 + 203), 'archived');
    expect(await gc.get(id)).toBeNull();
    expect(await gc.page(id, 'admin', { limit: 50 })).toBeNull();
    expect(await gc.listFor(w.ann.id)).toEqual([]);
    expect((await s.people.groupsOfPerson(w.ann.id, {})).rows).toEqual([]);
    expect(await s.people.groupNoticesOwed(w.ann.id)).toEqual([]);
    expect((await s.people.membershipChanges({ pageSize: 100 })).rows.filter((r) => r.groupId === id)).toEqual([]);
    expect(await chat.settings.flags(`gch:${id}:global`)).toEqual({ paused: false, disconnected: false });
    const reborn = await s.people.createGroup('crew', T0 + 210);
    expect(reborn.id).toBeGreaterThan(ops.id);
    // The only Admin was the one who asked, so there is nobody to tell; the record of the delete is the one line, with the counts and no name of a person.
    expect(await eventsOf(s, a)).toEqual([]);
  });

  onEachAdapter(o, 'deletes an archived group that never had a channel, keeping its id and its spend (#1496)', async (s, name) => {
    const adapter = adapterOf(name);
    const adminsId = (await s.people.administratorsGroupId())!;
    const a = await person(s, 'root1', [adminsId], T0);
    const solo = await s.people.createGroup('solo', T0 + 1);
    await person(s, 'cy', [solo.id], T0 + 2);
    await s.fleet.insertUsage([{ day: '2026-10-02', ownerId: 0, owner: 'cy', groupId: solo.id, group: 'solo', model: 'm', project: 'acme', sessions: 1, agents: 0, costUsd: 3, unpricedSessions: 0, tokIn: 1, tokOut: 1, tokCr: 1, tokCw: 1 }]);
    expect(await adapter.countWhere(s, 'gchannels', 'id', solo.id)).toBe(0);
    await s.people.deleteGroup(solo.id, T0 + 3);
    // It is listed as archived like any other, with no channel, and then it is deleted for good and is listed no more.
    expect((await s.people.listArchivedChannels({})).rows.map((r) => r.id)).toEqual([solo.id]);
    expect(await s.people.requestChannelDelete(solo.id, a.id, T0 + 4)).toEqual({ state: 'deleted', approved: 1, of: 1, name: 'solo' });
    expect([await adapter.countWhere(s, 'person_groups', 'group_id', solo.id), await adapter.countWhere(s, 'groups', 'name', `(deleted group ${solo.id})`), await adapter.countWhere(s, 'usage_daily', 'group_id', solo.id)]).toEqual([0, 1, 1]);
    expect((await s.people.listArchivedChannels({})).total).toBe(0);
    await rejects(s.people.requestChannelDelete(solo.id, a.id, T0 + 5), 'deleted');
    expect((await s.people.createGroup('solo', T0 + 6)).id).toBeGreaterThan(solo.id);
  });

  onEachAdapter(o, 'keeps a delete event out of a channel\'s lines, and clears an ended request when the group is unarchived (#1496)', async (s) => {
    const w = await world(s, 2);
    const [a, b] = w.admins as [PersonRow, PersonRow];
    const gc = s.chat({ now: () => T0 + 5000 }).groupChannels;
    await archive(s, w);
    await s.people.requestChannelDelete(w.g.id, a.id, T0 + 1000);
    await s.people.answerChannelDelete(w.g.id, b.id, 'refuse', T0 + 1001);
    expect((await s.people.listArchivedChannels({})).rows[0]!.request).toMatchObject({ state: 'refused', endedById: b.id });
    // An ended request does not block the unarchive, which clears it; the channel's lines are the membership and the archive, never a delete.
    expect(await s.people.unarchiveGroup(w.g.id, T0 + 1002)).toEqual({ id: w.g.id, name: 'crew' });
    expect(await s.people.getChannelDelete(w.g.id)).toBeNull();
    const page = (await gc.page(w.g.id, 'admin', { limit: 50 }))!;
    expect(page.items.flatMap((i) => (i.kind === 'line' ? [i.line.action] : []))).toEqual(['added', 'added', 'archived', 'unarchived']);
    // Archived again, it is a group with no request.
    await archive(s, w, T0 + 2000);
    expect((await s.people.listArchivedChannels({})).rows.map((r) => r.request)).toEqual([null]);
  });
}
