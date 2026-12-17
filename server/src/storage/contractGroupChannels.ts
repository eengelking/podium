// Contract cases for the group channels (#1486, DECISIONS 88): the private channel of a group of two or more, with the id of its group, its messages, its agents, and the archive that deleting a group
// is now. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { groupChannelThread } from './groupChannelRows.js';
import type { PersonRow } from './rows.js';
import type { ChannelMessage, ChannelPostInput, GroupChannelPage, Storage } from './types.js';

const DAY = 86_400_000;

const T0 = 1_800_000_000_000;
const ROOT = { name: 'Root', id: 77 };
const NOT_GIVEN_OUT = 'The cursor is not one this server gave out.';

const person = async (s: Storage, name: string, groups: number[] = [], at = T0): Promise<PersonRow> => (await s.people.createPerson(name, groups, at)).person;
const said = (p: PersonRow, text: string, over: Partial<ChannelPostInput> = {}): ChannelPostInput => ({ authorKind: 'person', authorRef: p.name, authorName: p.name, authorId: p.id, text, ...over });
const agentSays = (session: string, text: string): ChannelPostInput => ({ authorKind: 'orchestrator', authorRef: session, authorName: session, text });

/** A storage's chat with a clock the case moves. */
function chatOf(s: Storage, start = T0 + 1000) {
  const clock = { at: start };
  return { clock, chat: s.chat({ now: () => clock.at }) };
}

/** What a page holds, in order: `m:<text>` for a message and `l:<action>:<person>:<by>` for a line. */
const brief = (p: GroupChannelPage | null): string[] | null =>
  p === null ? null : p.items.map((i) => (i.kind === 'message' ? `m:${i.message.text}` : `l:${i.line.action}:${i.line.personName ?? '-'}:${i.line.byName}`));

/** A group of two people, `crew`, with its channel. */
async function crew(s: Storage) {
  const g = await s.people.createGroup('crew', T0);
  const ann = await person(s, 'ann', [g.id], T0 + 1);
  const bob = await person(s, 'bob', [g.id], T0 + 2);
  return { g, ann, bob };
}

export function groupChannelCases(o: Openers): void {
  groupChannelThreadCases(o);
  onEachAdapter(o, 'makes a group\'s channel when it reaches two members, under the group\'s id, and keeps it at one member and at none (#1486)', async (s) => {
    const { chat } = chatOf(s);
    const gc = chat.groupChannels;
    const g = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [g.id], T0 + 1);
    expect(await gc.get(g.id)).toBeNull();
    expect(await gc.isMember(g.id, ann.id)).toBe(false);
    const bob = await person(s, 'bob', [g.id], T0 + 2);
    // One id for the group and its channel, for life.
    expect(await gc.get(g.id)).toEqual({ id: g.id, name: 'crew', createdAt: T0 + 2, unarchivedAt: null });
    expect((await gc.listFor(ann.id)).map((c) => [c.id, c.name])).toEqual([[g.id, 'crew']]);
    expect(await gc.listFor(999_999)).toEqual([]);
    // Kept at one member, and at none, and not made again when someone is added back.
    await s.people.removeFromGroup(bob.id, g.id, T0 + 3);
    expect(await gc.get(g.id)).toMatchObject({ id: g.id, createdAt: T0 + 2 });
    await s.people.removeFromGroup(ann.id, g.id, T0 + 4);
    expect(await gc.get(g.id)).toMatchObject({ id: g.id, createdAt: T0 + 2 });
    expect(await gc.listFor(ann.id)).toEqual([]);
    await s.people.addToGroup(ann.id, g.id, T0 + 5);
    expect(await gc.get(g.id)).toMatchObject({ id: g.id, createdAt: T0 + 2 });
    expect(brief(await gc.page(g.id, 'admin', { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'l:removed:bob:Podium', 'l:removed:ann:Podium', 'l:added:ann:Podium']);
    // A group that never had two has no channel, and the one that has is another group's.
    const solo = await s.people.createGroup('solo', T0);
    await person(s, 'cy', [solo.id], T0 + 6);
    expect(await gc.get(solo.id)).toBeNull();
    expect(await gc.page(solo.id, 'admin', { limit: 50 })).toBeNull();
    // A person added to two groups at once makes the channel of the one that reaches two.
    const duo = await s.people.createGroup('duo', T0);
    await person(s, 'di', [duo.id, solo.id], T0 + 7);
    expect(await gc.get(duo.id)).toBeNull();
    expect(await gc.get(solo.id)).toMatchObject({ id: solo.id, name: 'solo', createdAt: T0 + 7 });
  });

  onEachAdapter(o, 'gives a leaver no access, keeps their messages, and lets a person added back see everything; a revoked person is not a member (#1486)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const cy = await person(s, 'cy', [g.id], T0 + 3);
    clock.at = T0 + 10;
    const first = (await gc.post(g.id, said(bob, 'bob first')))!;
    clock.at = T0 + 11;
    await gc.post(g.id, said(ann, 'ann first'));
    // bob leaves: he reads, writes and changes nothing, and his message stays.
    await s.people.removeFromGroup(bob.id, g.id, T0 + 20);
    expect(await gc.isMember(g.id, bob.id)).toBe(false);
    expect(await gc.page(g.id, bob.id, { limit: 50 })).toBeNull();
    expect(await gc.post(g.id, said(bob, 'bob after'))).toBeNull();
    expect(await gc.editMessage(g.id, first.id, { author: bob.id, text: 'edited', now: T0 + 21 })).toEqual({ ok: false, reason: 'not-found' });
    expect(await gc.deleteMessage(g.id, first.id, { author: bob.id, now: T0 + 21 })).toEqual({ ok: false, reason: 'not-found' });
    expect(await gc.listFor(bob.id)).toEqual([]);
    clock.at = T0 + 25;
    const meanwhile = (await gc.post(g.id, said(ann, 'ann meanwhile')))!;
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'l:added:cy:Podium', 'm:bob first', 'm:ann first', 'l:removed:bob:Podium', 'm:ann meanwhile']);
    // Added back, he sees all of it, the lines too, and can change his own message again.
    await s.people.addToGroup(bob.id, g.id, T0 + 30);
    const all = await gc.page(g.id, bob.id, { limit: 50 });
    expect(brief(all)).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'l:added:cy:Podium', 'm:bob first', 'm:ann first', 'l:removed:bob:Podium', 'm:ann meanwhile', 'l:added:bob:Podium']);
    const mine = all!.items.flatMap((i) => (i.kind === 'message' ? [i.message] : [])).find((m) => m.text === 'bob first')!;
    expect(mine).toMatchObject({ id: first.id, authorId: bob.id, authorKind: 'person', ownerId: null, channel: null, createdAt: T0 + 10 });
    expect(await gc.editMessage(g.id, first.id, { author: bob.id, text: 'bob edited', now: T0 + 31 })).toMatchObject({ ok: true, message: { text: 'bob edited', editedAt: T0 + 31 } });
    expect(await gc.editMessage(g.id, meanwhile.id, { author: bob.id, text: 'not mine', now: T0 + 31 })).toEqual({ ok: false, reason: 'not-yours' });
    // A revoked person is not a current member: no access, not listed, messages kept; restored, they are back.
    await s.people.revoke(cy.id, T0 + 40);
    expect(await gc.isMember(g.id, cy.id)).toBe(false);
    expect(await gc.page(g.id, cy.id, { limit: 50 })).toBeNull();
    expect(await gc.post(g.id, said(cy, 'cy while revoked'))).toBeNull();
    expect(await gc.listFor(cy.id)).toEqual([]);
    expect(await s.people.restore(cy.id)).toBe(true);
    expect(await gc.isMember(g.id, cy.id)).toBe(true);
    expect(await gc.post(g.id, said(cy, 'cy back'))).toMatchObject({ authorId: cy.id });
    // Nobody who is not in the group reads it, and a reporter's message is never stored there.
    const dee = await person(s, 'dee', [], T0 + 50);
    expect(await gc.page(g.id, dee.id, { limit: 50 })).toBeNull();
    expect(await gc.post(g.id, said(dee, 'dee'))).toBeNull();
    expect(await gc.post(g.id, { authorKind: 'reporter', authorRef: 'k', authorName: 'k', text: 'x' })).toBeNull();
    expect(await gc.post(g.id, { authorKind: 'person', authorRef: 'ann', authorName: 'ann', text: 'no id' })).toBeNull();
    await expect(gc.post(g.id, { authorKind: 'robot' as never, authorRef: 'k', authorName: 'k', text: 'x' })).rejects.toThrow('The author kind is not one of');
  });

  onEachAdapter(o, 'lets an owner join an agent, gives it access only while the owner is a current member, and gives it back when the owner is (#1486)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const dee = await person(s, 'dee', [], T0 + 3);
    expect(await gc.joinAgent(g.id, 'sess-a', ann.id, T0 + 10)).toBe('joined');
    expect(await gc.joinAgent(g.id, 'sess-a', ann.id, T0 + 11)).toBe('already');
    // Another person cannot take it, a person outside the group cannot join one, and no channel takes none.
    expect(await gc.joinAgent(g.id, 'sess-a', bob.id, T0 + 12)).toBe('refused');
    expect(await gc.joinAgent(g.id, 'sess-d', dee.id, T0 + 12)).toBe('refused');
    expect(await gc.joinAgent(999_999, 'sess-x', ann.id, T0 + 12)).toBe('refused');
    expect(await gc.joinAgent(g.id, 'sess-b', bob.id, T0 + 13)).toBe('joined');
    expect(await gc.agents(g.id)).toEqual([
      { sessionId: 'sess-a', ownerId: ann.id, addedAt: T0 + 10, active: true },
      { sessionId: 'sess-b', ownerId: bob.id, addedAt: T0 + 13, active: true },
    ]);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(true);
    expect(await gc.agentHasAccess(g.id, 'sess-nobody')).toBe(false);
    clock.at = T0 + 20;
    expect(await gc.post(g.id, agentSays('sess-a', 'agent speaks'))).toMatchObject({ authorKind: 'orchestrator', authorRef: 'sess-a', authorId: null, text: 'agent speaks' });
    expect(await gc.post(g.id, agentSays('sess-nobody', 'stranger'))).toBeNull();
    // The owner leaves the group: the agent loses access at once, its row stays, and it is back when the owner is.
    await s.people.removeFromGroup(ann.id, g.id, T0 + 30);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(false);
    expect(await gc.post(g.id, agentSays('sess-a', 'while out'))).toBeNull();
    expect((await gc.agents(g.id)).map((a) => [a.sessionId, a.active])).toEqual([['sess-a', false], ['sess-b', true]]);
    await s.people.addToGroup(ann.id, g.id, T0 + 40);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(true);
    // An owner who takes the agent out on purpose does not get it back by returning.
    expect(await gc.leaveAgent(g.id, 'sess-b', ann.id)).toBe(false);
    expect(await gc.leaveAgent(g.id, 'sess-b', bob.id)).toBe(true);
    expect(await gc.leaveAgent(g.id, 'sess-b', bob.id)).toBe(false);
    expect((await gc.agents(g.id)).map((a) => a.sessionId)).toEqual(['sess-a']);
    // A revoked owner's agent has no access either.
    await s.people.revoke(ann.id, T0 + 50);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(false);
    expect(await gc.agents(999_999)).toEqual([]);
  });

  onEachAdapter(o, 'lists, pages, sends, edits and deletes one\'s own messages, merged with the membership lines by time, and refuses a cursor it did not give out (#1486)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    for (let i = 1; i <= 5; i++) {
      clock.at = T0 + 100 + i * 10;
      await gc.post(g.id, said(i % 2 ? ann : bob, `m${i}`));
    }
    // A line and a message at the same time: the line first. A change made at T0 + 125 sits between m2 and m3, and so does the message at that time.
    await s.people.addToGroup((await person(s, 'cy', [], T0 + 5)).id, g.id, T0 + 125, ROOT);
    clock.at = T0 + 125;
    await gc.post(g.id, said(ann, 'same time'));
    const newest = (await gc.page(g.id, ann.id, { limit: 4 }))!;
    expect(brief(newest)).toEqual(['m:same time', 'm:m3', 'm:m4', 'm:m5']);
    expect(newest.older).not.toBeNull();
    const second = (await gc.page(g.id, 'admin', { limit: 4, before: newest.older }))!;
    expect(brief(second)).toEqual(['l:added:bob:Podium', 'm:m1', 'm:m2', 'l:added:cy:Root']);
    const last = (await gc.page(g.id, ann.id, { limit: 4, before: second.older }))!;
    expect(brief(last)).toEqual(['l:added:ann:Podium']);
    expect(last.older).toBeNull();
    expect(brief(await gc.page(g.id, ann.id, { limit: 500 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'm:m1', 'm:m2', 'l:added:cy:Root', 'm:same time', 'm:m3', 'm:m4', 'm:m5']);
    for (const bad of ['abc', '1', '1.2', '1.5.3', '-1.0.1', '1.0.1.']) await expect(gc.page(g.id, ann.id, { limit: 3, before: bad }), bad).rejects.toThrow(NOT_GIVEN_OUT);
    // A message holds what the store was given, with no owner and no public channel.
    const sent = (await gc.post(g.id, said(ann, 'with fields', { issue: '12', project: 'podium', milestone: 'v1.8', replyTo: 'x', mentions: [{ sessionId: 'sess-z', peerKey: null, typed: '@z', state: 'held' }] })))!;
    expect(sent).toMatchObject({ ownerId: null, channel: null, issue: '12', project: 'podium', milestone: 'v1.8', replyTo: 'x', editedAt: null, deletedAt: null, mentions: [{ sessionId: 'sess-z', state: 'held', stateAt: T0 + 125 }] });
    expect(sent.id).toMatch(/^gch_[0-9a-f]{8}_[0-9a-f]{24}$/);
    // Edit and delete one's own: the text changes, the place does not; a deleted message stays as a tombstone.
    expect(await gc.editMessage(g.id, sent.id, { author: ann.id, text: 'changed', now: T0 + 200 })).toMatchObject({ ok: true, message: { text: 'changed', editedAt: T0 + 200, createdAt: T0 + 125 } });
    expect(await gc.editMessage(g.id, sent.id, { author: bob.id, text: 'mine now', now: T0 + 201 })).toEqual({ ok: false, reason: 'not-yours' });
    expect(await gc.editMessage(g.id, 'gch_00000000_000000000000000000000000', { author: ann.id, text: 'x', now: T0 + 201 })).toEqual({ ok: false, reason: 'not-found' });
    expect(await gc.deleteMessage(g.id, sent.id, { author: ann.id, now: T0 + 210 })).toMatchObject({ ok: true, message: { text: '', mentions: [], deletedAt: T0 + 210, authorId: ann.id } });
    expect(await gc.deleteMessage(g.id, sent.id, { author: ann.id, now: T0 + 211 })).toEqual({ ok: false, reason: 'deleted' });
    expect(await gc.editMessage(g.id, sent.id, { author: ann.id, text: 'back', now: T0 + 211 })).toEqual({ ok: false, reason: 'deleted' });
    // One handed to an agent is locked.
    const handed = (await gc.post(g.id, said(bob, 'to the agent', { mentions: [{ sessionId: 'sess-a', peerKey: null, typed: '@a', state: 'waiting' }] })))!;
    expect(await gc.editMessage(g.id, handed.id, { author: bob.id, text: 'late', now: T0 + 220 })).toEqual({ ok: false, reason: 'locked' });
    expect(await gc.deleteMessage(g.id, handed.id, { author: bob.id, now: T0 + 220 })).toEqual({ ok: false, reason: 'locked' });
    // Another channel's message is not found here.
    const other = await s.people.createGroup('other', T0);
    await person(s, 'eve', [other.id], T0 + 6);
    await person(s, 'fay', [other.id], T0 + 7);
    expect(await gc.editMessage(other.id, handed.id, { author: bob.id, text: 'x', now: T0 + 221 })).toEqual({ ok: false, reason: 'not-found' });
  });

  onEachAdapter(o, 'archives the group and its channel under one id when the group is deleted, frees the name, writes "Archived", and hides both from every list and from every reader (#1486)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'before'));
    await gc.joinAgent(g.id, 'sess-a', ann.id, T0 + 11);
    const admins = (await s.people.administratorsGroupId())!;
    const boss = await person(s, 'boss', [admins], T0 + 12);
    expect(await s.people.deleteGroup(g.id, T0 + 100, ROOT)).toEqual([{ id: ann.id, name: 'ann' }, { id: bob.id, name: 'bob' }]);
    // To everyone it looks deleted.
    expect(await s.people.getGroup(g.id)).toBeUndefined();
    expect(await s.people.groupSummary(g.id)).toBeUndefined();
    expect((await s.people.listGroups({})).rows.map((x) => x.name)).toEqual(['administrators']);
    expect((await s.people.listGroups({})).total).toBe(1);
    expect((await s.people.allGroups()).map((x) => x.name)).toEqual(['administrators']);
    expect((await s.people.pickGroups({ q: 'cre' })).rows).toEqual([]);
    expect((await s.people.pickGroups({ q: '' })).total).toBe(1);
    expect((await s.people.groupsOfPerson(ann.id, {})).rows).toEqual([]);
    expect((await s.people.membershipOf(ann.id))!.groupCount).toBe(0);
    expect((await s.people.list({ q: 'crew' })).total).toBe(0);
    expect((await s.people.list({})).rows.find((p) => p.id === boss.id)!.groupCount).toBe(1);
    expect((await s.people.membersOfGroup(g.id, {})).rows).toEqual([]);
    expect(await s.fleet.groupOfOwner(ann.id)).toBeNull();
    expect((await s.fleet.groupsOfOwners([ann.id, boss.id])).get(ann.id)).toBeNull();
    // Its channel is found by no member and no Admin, and no one writes to it.
    expect(await gc.get(g.id)).toBeNull();
    expect(await gc.listFor(ann.id)).toEqual([]);
    expect(await gc.isMember(g.id, ann.id)).toBe(false);
    expect(await gc.page(g.id, ann.id, { limit: 50 })).toBeNull();
    expect(await gc.page(g.id, 'admin', { limit: 50 })).toBeNull();
    expect(await gc.post(g.id, said(ann, 'after'))).toBeNull();
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(false);
    expect(await gc.agents(g.id)).toEqual([]);
    expect(await gc.joinAgent(g.id, 'sess-c', ann.id, T0 + 101)).toBe('refused');
    // Nothing changes it while it is archived: no member is added or removed, it cannot be renamed, and it cannot be deleted twice.
    expect(await s.people.addToGroup(boss.id, g.id, T0 + 102)).toBeNull();
    expect(await s.people.removeFromGroup(ann.id, g.id, T0 + 102)).toBeNull();
    await expect(s.people.renameGroup(g.id, 'crew-two', T0 + 103)).rejects.toMatchObject({ code: 'archived', message: 'That group is archived (deleted) and cannot be renamed. Unarchive it first.' });
    expect(await s.people.deleteGroup(g.id, T0 + 104, ROOT)).toBeNull();
    // The name is free, and a new group of it is a new group with its own, empty channel.
    const again = await s.people.createGroup('crew', T0 + 105);
    expect(again.id).not.toBe(g.id);
    const cy = await person(s, 'cy', [again.id], T0 + 106);
    await person(s, 'di', [again.id], T0 + 107);
    expect(await gc.get(again.id)).toMatchObject({ id: again.id, name: 'crew' });
    expect(brief(await gc.page(again.id, cy.id, { limit: 50 }))).toEqual(['l:added:cy:Podium', 'l:added:di:Podium']);
    // The archive was one transaction with its group: the old group is still there for its spend history, and is not found by an id that is the new one's.
    expect(await gc.get(g.id)).toBeNull();
    // The memberships stayed, and the archive wrote one line, by whom: unarchiving brings it all back under the old id.
    await expect(s.people.unarchiveGroup(g.id, T0 + 200, ROOT)).rejects.toThrow('That group already exists');
    await s.people.renameGroup(again.id, 'crew-new', T0 + 201);
    expect(await gc.get(again.id)).toMatchObject({ id: again.id, name: 'crew-new' });
    expect(await s.people.unarchiveGroup(g.id, T0 + 202, { name: 'Root', id: 77 })).toEqual({ id: g.id, name: 'crew' });
    expect(await s.people.getGroup(g.id)).toEqual({ id: g.id, name: 'crew' });
    expect(await gc.get(g.id)).toEqual({ id: g.id, name: 'crew', createdAt: T0 + 2, unarchivedAt: T0 + 202 });
    expect((await s.people.membersOfGroup(g.id, {})).rows.map((m) => m.name)).toEqual(['ann', 'bob']);
    expect(await gc.isMember(g.id, ann.id)).toBe(true);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(true);
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'm:before', 'l:archived:-:Root', 'l:unarchived:-:Root']);
    expect(await s.people.unarchiveGroup(g.id, T0 + 203, ROOT)).toBeNull();
    expect(await s.people.unarchiveGroup(99_999, T0 + 203, ROOT)).toBeNull();
    // The membership changes of the Admin log are memberships and not the archive.
    expect((await s.people.membershipChanges({})).rows.map((c) => c.action)).toEqual(['added', 'added', 'added', 'added', 'added']);
  });

  onEachAdapter(o, 'archives a group of fewer than two members with no channel and no line, lists it in Archived channels, and unarchives it like any other; a name a public channel took blocks an unarchive (#1486, #1433)', async (s) => {
    const { chat } = chatOf(s);
    const solo = await s.people.createGroup('solo', T0);
    const cy = await person(s, 'cy', [solo.id], T0 + 1);
    expect(await s.people.deleteGroup(solo.id, T0 + 10, ROOT)).toEqual([{ id: cy.id, name: 'cy' }]);
    expect(await s.people.getGroup(solo.id)).toBeUndefined();
    expect((await s.people.allGroups()).map((g) => g.name)).toEqual(['administrators']);
    // It has no channel and still is an archived group: listed with its name before the archive, the one person it holds, no messages and no recorded archiver.
    expect(await chat.groupChannels.get(solo.id)).toBeNull();
    expect((await s.people.listArchivedChannels({})).rows).toEqual([
      { id: solo.id, name: `solo-${T0 + 10}`, group: 'solo', archivedAt: T0 + 10, archivedById: null, archivedByName: '', people: 1, messages: 0, request: null },
    ]);
    expect((await s.people.listArchivedChannels({ q: 'solo' })).total).toBe(1);
    expect((await s.people.listArchivedChannels({ q: 'nope' })).total).toBe(0);
    // Its name is free for a group and for a public channel, and while another group has it the unarchive is refused.
    const taken = await s.people.createGroup('solo', T0 + 12);
    expect(taken).toMatchObject({ name: 'solo' });
    await expect(s.people.unarchiveGroup(solo.id, T0 + 11, ROOT)).rejects.toMatchObject({ code: 'duplicate' });
    await s.people.deleteGroup(taken.id, T0 + 13, ROOT);
    // Unarchived: the group is back under its own name with its person, still with no channel and no line.
    expect(await s.people.unarchiveGroup(solo.id, T0 + 14, ROOT)).toEqual({ id: solo.id, name: 'solo' });
    expect(await s.people.getGroup(solo.id)).toEqual({ id: solo.id, name: 'solo' });
    expect(await chat.groupChannels.get(solo.id)).toBeNull();
    expect((await s.people.membershipChanges({})).rows.filter((c) => c.groupId === solo.id).map((c) => c.action)).toEqual(['added']);
    expect((await s.people.listArchivedChannels({})).rows.map((r) => r.id)).toEqual([taken.id]);
    expect(await s.people.unarchiveGroup(solo.id, T0 + 15, ROOT)).toBeNull();
    // An empty group is archived as well, and so is one with a channel and no member.
    const empty = await s.people.createGroup('empty', T0);
    expect(await s.people.deleteGroup(empty.id, T0 + 13, ROOT)).toEqual([]);
    const { g, ann, bob } = await crew(s);
    await s.people.removeFromGroup(ann.id, g.id, T0 + 20);
    await s.people.removeFromGroup(bob.id, g.id, T0 + 21);
    expect(await s.people.deleteGroup(g.id, T0 + 22, ROOT)).toEqual([]);
    expect(await chat.groupChannels.get(g.id)).toBeNull();
    // A public channel takes the name of the archived group; the unarchive is refused until it is gone.
    expect(await chat.channels.create({ name: 'crew', createdBy: 'Ed', createdById: null }, T0 + 30)).toMatchObject({ ok: true });
    await expect(s.people.unarchiveGroup(g.id, T0 + 31, ROOT)).rejects.toThrow('There is already a channel named crew.');
    expect(await chat.groupChannels.get(g.id)).toBeNull();
    expect(await chat.channels.remove('crew')).toEqual({ removed: true, messages: 0 });
    expect(await s.people.unarchiveGroup(g.id, T0 + 32, ROOT)).toEqual({ id: g.id, name: 'crew' });
    expect(await chat.groupChannels.get(g.id)).toMatchObject({ id: g.id, unarchivedAt: T0 + 32 });
    await expect(s.people.deleteGroup((await s.people.administratorsGroupId())!, T0 + 33)).rejects.toThrow('built in');
  });

  onEachAdapter(o, 'writes no line, notice or acknowledgement for a membership change while the group is archived, and works out who is a member from the group as it is after the unarchive (#1486)', async (s) => {
    const { chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const cy = await person(s, 'cy', [g.id], T0 + 3);
    await s.people.deleteGroup(g.id, T0 + 10, ROOT);
    const before = (await s.people.membershipChanges({})).total;
    // A person deleted while it is archived leaves no line; one revoked is still revoked after it.
    expect((await s.people.deleteMany([bob.id], T0 + 11, ROOT)).map((p) => p.name)).toEqual(['bob']);
    await s.people.revoke(cy.id, T0 + 12);
    expect((await s.people.membershipChanges({})).total).toBe(before);
    expect(await s.people.unarchiveGroup(g.id, T0 + 20, ROOT)).toEqual({ id: g.id, name: 'crew' });
    // bob was deleted, so his line names no one now.
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:-:Podium', 'l:added:cy:Podium', 'l:archived:-:Root', 'l:unarchived:-:Root']);
    expect(await gc.isMember(g.id, ann.id)).toBe(true);
    expect(await gc.isMember(g.id, bob.id)).toBe(false);
    expect(await gc.isMember(g.id, cy.id)).toBe(false);
    // A deletion of a person when the group is live does leave one.
    await s.people.deleteMany([ann.id], T0 + 30, ROOT);
    expect((await s.people.membershipChanges({})).rows[0]).toMatchObject({ action: 'removed', personId: ann.id, groupId: g.id, groupName: 'crew', byName: 'Root', t: T0 + 30 });
  });

  onEachAdapter(o, 'removes a deleted person\'s agent joins and read state and keeps their messages, with the author id kept (#1486)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'ann was here'));
    await gc.post(g.id, said(bob, 'bob here'));
    await gc.joinAgent(g.id, 'sess-a', ann.id, T0 + 11);
    await gc.joinAgent(g.id, 'sess-b', bob.id, T0 + 12);
    await chat.readState.bumpMany(groupChannelThread(g.id), [{ personId: ann.id, mention: false }, { personId: bob.id, mention: true }]);
    expect((await chat.readState.get(ann.id, groupChannelThread(g.id))).unread).toBe(1);
    await s.people.deleteMany([ann.id], T0 + 20, ROOT);
    expect(await chat.readState.list(ann.id)).toEqual([]);
    expect((await chat.readState.get(bob.id, groupChannelThread(g.id))).mentions).toBe(1);
    expect((await gc.agents(g.id)).map((a) => a.sessionId)).toEqual(['sess-b']);
    expect(await gc.agentHasAccess(g.id, 'sess-a')).toBe(false);
    const page = (await gc.page(g.id, bob.id, { limit: 50 }))!;
    const messages = page.items.flatMap((i) => (i.kind === 'message' ? [i.message] : []));
    // The messages stay, with the id of the person who is gone, and nobody matches it.
    expect(messages.map((m) => [m.text, m.authorId])).toEqual([['ann was here', ann.id], ['bob here', bob.id]]);
    expect(await gc.editMessage(g.id, messages[0]!.id, { author: bob.id, text: 'mine', now: T0 + 21 })).toEqual({ ok: false, reason: 'not-yours' });
    const removed = page.items.flatMap((i) => (i.kind === 'line' ? [i.line] : [])).find((l) => l.action === 'removed')!;
    expect(removed).toMatchObject({ personId: ann.id, personName: null, byName: 'Root', t: T0 + 20 });
  });

  onEachAdapter(o, 'counts only current members toward the two a channel needs: a revoked person does not count, and the channel is made when one is restored or a second current member joins (#1486)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    // A revoked person and a current one are one current member: no channel yet.
    const g = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [g.id], T0 + 1);
    await s.people.revoke(ann.id, T0 + 2);
    const bob = await person(s, 'bob', [g.id], T0 + 3);
    expect(await gc.get(g.id)).toBeNull();
    // Restoring the revoked person makes two current members, and the channel is made then, with the restore's time.
    expect(await s.people.restore(ann.id, T0 + 4)).toBe(true);
    expect(await gc.get(g.id)).toEqual({ id: g.id, name: 'crew', createdAt: T0 + 4, unarchivedAt: null });
    expect(await gc.isMember(g.id, ann.id)).toBe(true);
    // A new token restores too, and a person restored into a group that is still short of two makes no channel.
    const h = await s.people.createGroup('duo', T0);
    const cy = await person(s, 'cy', [h.id], T0 + 5);
    await s.people.revoke(cy.id, T0 + 6);
    await person(s, 'dee', [h.id], T0 + 7);
    expect(await gc.get(h.id)).toBeNull();
    expect(await s.people.rotate(cy.id, T0 + 8)).not.toBeNull();
    expect(await gc.get(h.id)).toEqual({ id: h.id, name: 'duo', createdAt: T0 + 8, unarchivedAt: null });
    // A restore that leaves a group short of two makes none, and one with no revocation does nothing.
    const k = await s.people.createGroup('lone', T0);
    const eve = await person(s, 'eve', [k.id], T0 + 9);
    await s.people.revoke(eve.id, T0 + 10);
    expect(await s.people.restore(eve.id, T0 + 11)).toBe(true);
    expect(await s.people.restore(eve.id, T0 + 12)).toBe(false);
    expect(await gc.get(k.id)).toBeNull();
    // A third who joins a group whose second member is revoked makes the channel at that join.
    const m = await s.people.createGroup('mix', T0);
    const fay = await person(s, 'fay', [m.id], T0 + 13);
    await s.people.revoke(fay.id, T0 + 14);
    const gus = await person(s, 'gus', [m.id], T0 + 15);
    expect(await gc.get(m.id)).toBeNull();
    await person(s, 'hal', [m.id], T0 + 16);
    expect(await gc.get(m.id)).toMatchObject({ id: m.id, createdAt: T0 + 16 });
    expect(await gc.isMember(m.id, fay.id)).toBe(false);
    expect(await gc.isMember(m.id, gus.id)).toBe(true);
    expect(bob.id).toBeGreaterThan(0);
  });

  onEachAdapter(o, 'archives a group whose second member is revoked with no channel and no line, and unarchives it with none (#1486, #1433)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    const g = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [g.id], T0 + 1);
    await person(s, 'bob', [g.id], T0 + 2);
    await s.people.revoke(ann.id, T0 + 3);
    const h = await s.people.createGroup('pair', T0);
    const cy = await person(s, 'cy', [h.id], T0 + 4);
    await s.people.revoke(cy.id, T0 + 5);
    await person(s, 'dee', [h.id], T0 + 6);
    expect(await gc.get(h.id)).toBeNull();
    expect((await s.people.deleteGroup(h.id, T0 + 10, ROOT))!.map((p) => p.name)).toEqual(['cy', 'dee']);
    expect(await s.people.unarchiveGroup(h.id, T0 + 11, ROOT)).toEqual({ id: h.id, name: 'pair' });
    expect(await gc.get(h.id)).toBeNull();
    expect((await s.people.membershipChanges({})).rows.filter((c) => c.groupId === h.id).map((c) => c.action)).toEqual(['added', 'added']);
  });

  onEachAdapter(o, 'does not count an archived group in what a person is in: the people of the other group are only in it, and their group lists and counts leave it out (#1486)', async (s) => {
    const a = await s.people.createGroup('alpha', T0);
    const b = await s.people.createGroup('beta', T0);
    const ann = await person(s, 'ann', [a.id, b.id], T0 + 1);
    const bob = await person(s, 'bob', [b.id], T0 + 2);
    expect((await s.people.groupSummary(a.id))!.onlyGroupCount).toBe(0);
    expect((await s.people.groupSummary(b.id))!.onlyGroupCount).toBe(1);
    await s.people.deleteGroup(b.id, T0 + 10, ROOT);
    // Ann's other group is archived, so she is only in alpha now; bob is in none.
    expect((await s.people.groupSummary(a.id))!.onlyGroupCount).toBe(1);
    expect((await s.people.groupsOfPerson(ann.id, {})).rows.map((g) => g.name)).toEqual(['alpha']);
    expect((await s.people.groupsOfPerson(bob.id, {})).rows).toEqual([]);
    expect((await s.people.membershipOf(ann.id))!.groupCount).toBe(1);
    expect((await s.people.membershipOf(bob.id))!.groupCount).toBe(0);
    expect((await s.people.list({})).rows.filter((p) => p.name === 'ann' || p.name === 'bob').map((p) => [p.name, p.groupCount])).toEqual([['ann', 1], ['bob', 0]]);
    // Brought back, the same people are in both again.
    await s.people.unarchiveGroup(b.id, T0 + 20, ROOT);
    expect((await s.people.groupSummary(a.id))!.onlyGroupCount).toBe(0);
    expect((await s.people.membershipOf(ann.id))!.groupCount).toBe(2);
  });

  onEachAdapter(o, 'checks access before the cursor: a reader with no access gets null whatever the cursor, and a bad cursor throws only for a reader who has access (#1486)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    const { g, ann } = await crew(s);
    const outsider = await person(s, 'zed', [], T0 + 3);
    const bad = 'abc';
    // No access: not a member, an unknown channel, and an archived one for a member and for 'admin'. All are not found, with no throw.
    expect(await gc.page(g.id, outsider.id, { limit: 5, before: bad })).toBeNull();
    expect(await gc.page(999_999, 'admin', { limit: 5, before: bad })).toBeNull();
    expect(await gc.page(999_999, ann.id, { limit: 5, before: bad })).toBeNull();
    // Access: a current member and 'admin' on a live channel are told the cursor is bad.
    await expect(gc.page(g.id, ann.id, { limit: 5, before: bad })).rejects.toThrow(NOT_GIVEN_OUT);
    await expect(gc.page(g.id, 'admin', { limit: 5, before: bad })).rejects.toThrow(NOT_GIVEN_OUT);
    await s.people.deleteGroup(g.id, T0 + 10, ROOT);
    expect(await gc.page(g.id, ann.id, { limit: 5, before: bad })).toBeNull();
    expect(await gc.page(g.id, 'admin', { limit: 5, before: bad })).toBeNull();
  });

  onEachAdapter(o, 'keeps a group\'s channel in step with its name when the group is renamed, under the same id (#1486)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    const { g, ann } = await crew(s);
    expect(await s.people.renameGroup(g.id, 'Crew-Two', T0 + 10)).toEqual({ id: g.id, name: 'crew-two' });
    expect(await gc.get(g.id)).toEqual({ id: g.id, name: 'crew-two', createdAt: T0 + 2, unarchivedAt: null });
    expect((await gc.listFor(ann.id)).map((c) => [c.id, c.name])).toEqual([[g.id, 'crew-two']]);
    // Archived and brought back, it has the name it had.
    await s.people.deleteGroup(g.id, T0 + 20, ROOT);
    expect(await s.people.unarchiveGroup(g.id, T0 + 21, ROOT)).toEqual({ id: g.id, name: 'crew-two' });
  });

  onEachAdapter(o, 'renames a group and its channel in one step: the id, members, history and thread key stay, the old name is free at once, and a rename back works (#1487)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'before the rename'));
    const before = brief(await gc.page(g.id, bob.id, { limit: 50 }));
    expect(await s.people.renameGroup(g.id, 'Squad', T0 + 11)).toEqual({ id: g.id, name: 'squad' });
    // The same id and the same history; only the name changed, on the group and on its channel.
    expect(await s.people.getGroup(g.id)).toEqual({ id: g.id, name: 'squad' });
    expect(await gc.get(g.id)).toEqual({ id: g.id, name: 'squad', createdAt: T0 + 2, unarchivedAt: null });
    expect(brief(await gc.page(g.id, bob.id, { limit: 50 }))).toEqual([...before!, 'l:renamed:-:Podium']);
    expect(groupChannelThread(g.id)).toBe(`gch:${g.id}`);
    expect((await s.people.membersOfGroup(g.id, {})).rows.map((m) => m.name)).toEqual(['ann', 'bob']);
    expect(await gc.isMember(g.id, ann.id)).toBe(true);
    // The old name is free at once: a new group takes it, and is a different group with a channel of its own.
    const taken = await s.people.createGroup('crew', T0 + 12);
    expect(taken.id).not.toBe(g.id);
    // Renaming to a name the new group holds is refused, and renaming it back is allowed once that group has gone.
    await expect(s.people.renameGroup(g.id, 'crew', T0 + 13)).rejects.toMatchObject({ code: 'duplicate' });
    await s.people.renameGroup(taken.id, 'crew-old', T0 + 14);
    expect(await s.people.renameGroup(g.id, 'crew', T0 + 15)).toEqual({ id: g.id, name: 'crew' });
    expect(await gc.get(g.id)).toMatchObject({ id: g.id, name: 'crew' });
  });

  onEachAdapter(o, 'writes a permanent line in the channel for each rename, who made it and from what to what, in the same step as the rename (#1487)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'hello'));
    await s.people.renameGroup(g.id, 'Squad', T0 + 11, ROOT);
    const renames = async (reader: number | 'admin') => {
      const page = await gc.page(g.id, reader, { limit: 50 });
      return page!.items.flatMap((i) => (i.kind === 'line' && i.line.action === 'renamed' ? [[i.line.from, i.line.to, i.line.byName, i.line.byId, i.line.personId, i.line.personName, i.line.t]] : []));
    };
    expect(await renames(bob.id)).toEqual([['crew', 'squad', 'Root', 77, null, null, T0 + 11]]);
    // The line sits in time order among the messages and the membership lines, and an Admin reading sees it as a member does.
    expect(brief(await gc.page(g.id, 'admin', { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'm:hello', 'l:renamed:-:Root']);
    // A second rename adds a second line, from the name the first gave; a rename back is a rename; a name it already has writes none, and a refusal writes none.
    await s.people.renameGroup(g.id, 'squad', T0 + 12, ROOT);
    await expect(s.people.renameGroup(g.id, 'administrators', T0 + 13, ROOT)).rejects.toMatchObject({ code: 'duplicate' });
    await s.people.renameGroup(g.id, 'crew', T0 + 14, { name: 'Ed', id: null });
    expect(await renames('admin')).toEqual([
      ['crew', 'squad', 'Root', 77, null, null, T0 + 11],
      ['squad', 'crew', 'Ed', null, null, null, T0 + 14],
    ]);
    // The lines are never swept: they stay through the archive and the unarchive, and a person who left still has them for the one who comes back.
    await s.people.removeFromGroup(bob.id, g.id, T0 + 15);
    await s.people.deleteGroup(g.id, T0 + 16, ROOT);
    await s.people.unarchiveGroup(g.id, T0 + 17, ROOT);
    await s.people.addToGroup(bob.id, g.id, T0 + 18);
    expect((await renames(bob.id)).map((r) => r.slice(0, 3))).toEqual([['crew', 'squad', 'Root'], ['squad', 'crew', 'Ed']]);
    // Without a name for who did it, the server is named.
    await s.people.renameGroup(g.id, 'crew-two', T0 + 19);
    expect((await renames('admin')).at(-1)!.slice(0, 3)).toEqual(['crew', 'crew-two', 'Podium']);
  });

  onEachAdapter(o, 'says in the group list and the group summary whether a group has a channel, kept down to one member or none, and Administrators with its own (#1487)', async (s) => {
    const has = async () => Object.fromEntries((await s.people.listGroups({ pageSize: 100 })).rows.map((r) => [r.name, r.hasChannel]));
    const g = await s.people.createGroup('crew', T0);
    const solo = await s.people.createGroup('solo', T0);
    await s.people.createGroup('empty', T0);
    await person(s, 'ann', [g.id, solo.id], T0 + 1);
    // No group has a channel before it has two people, but Administrators always has its own (#1493).
    expect(await has()).toEqual({ administrators: true, crew: false, solo: false, empty: false });
    const bob = await person(s, 'bob', [g.id], T0 + 2);
    expect(await has()).toEqual({ administrators: true, crew: true, solo: false, empty: false });
    expect((await s.people.groupSummary(g.id))!.hasChannel).toBe(true);
    expect((await s.people.groupSummary(solo.id))!.hasChannel).toBe(false);
    // Kept down to one member and to none.
    await s.people.removeFromGroup(bob.id, g.id, T0 + 3);
    expect((await has()).crew).toBe(true);
    await s.people.removeFromGroup((await s.people.findByName('ann'))!.id, g.id, T0 + 4);
    expect((await has()).crew).toBe(true);
    expect((await s.people.groupSummary(g.id))!).toMatchObject({ memberCount: 0, hasChannel: true });
    // The Administrators group's channel stays as people join it, and the flag is the stored channel's.
    const admins = (await s.people.administratorsGroupId())!;
    await person(s, 'boss', [admins], T0 + 5);
    await person(s, 'chief', [admins], T0 + 6);
    expect((await has()).administrators).toBe(true);
    expect((await s.people.groupSummary(admins))!.hasChannel).toBe(true);
    // A rename does not move it.
    await s.people.renameGroup(g.id, 'crew-two', T0 + 7);
    expect((await has())['crew-two']).toBe(true);
  });

  onEachAdapter(o, 'gives the Administrators group a channel from the start, whatever the number of Admins, that the Admins are members of, that cannot be archived, deleted or renamed (#1493)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    const admins = (await s.people.administratorsGroupId())!;
    // It exists with no Admin in the group, found by the group's id and named after it.
    expect(await gc.get(admins)).toMatchObject({ id: admins, name: 'administrators', unarchivedAt: null });
    expect(await gc.page(admins, 'admin', { limit: 50 })).toEqual({ items: [], older: null });
    // With one Admin and with two it is the same channel: made once, never again, and its members are the Admins.
    const boss = await person(s, 'boss', [admins], T0 + 1);
    const made = (await gc.get(admins))!.createdAt;
    expect(await gc.isMember(admins, boss.id)).toBe(true);
    const chief = await person(s, 'chief', [admins], T0 + 2);
    expect(await gc.get(admins)).toMatchObject({ createdAt: made });
    expect((await gc.listFor(chief.id)).map((c) => c.name)).toEqual(['administrators']);
    expect(await gc.post(admins, said(boss, 'hello admins'))).toMatchObject({ text: 'hello admins' });
    expect(brief(await gc.page(admins, chief.id, { limit: 50 }))).toEqual(['l:added:boss:Podium', 'l:added:chief:Podium', 'm:hello admins']);
    // A person who is not an Admin is not in it, and a revoked Admin is not a member.
    const other = await person(s, 'other', [], T0 + 3);
    expect(await gc.page(admins, other.id, { limit: 50 })).toBeNull();
    await s.people.revoke(chief.id, T0 + 4);
    expect(await gc.isMember(admins, chief.id)).toBe(false);
    expect(await gc.listFor(chief.id)).toEqual([]);
    // It cannot be archived (deleting a group is its archive) or renamed, so it is never an archived channel, and it is still there after each refusal.
    await expect(s.people.deleteGroup(admins, T0 + 5, ROOT)).rejects.toMatchObject({ code: 'invalid', message: 'administrators is built in and cannot be deleted' });
    await expect(s.people.renameGroup(admins, 'bosses', T0 + 6)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.people.unarchiveGroup(admins, T0 + 7, ROOT)).resolves.toBeNull();
    expect(await gc.get(admins)).toMatchObject({ id: admins, name: 'administrators', unarchivedAt: null });
    expect((await s.people.groupSummary(admins))!).toMatchObject({ builtIn: true, hasChannel: true, name: 'administrators' });
  });

  onEachAdapter(o, 'refuses to rename a group to a name a public channel or another group has, and to the built-in name, and leaves the group and channel as they were (#1487)', async (s) => {
    const gc = chatOf(s).chat.groupChannels;
    const { g } = await crew(s);
    await s.chat({ now: () => T0 }).channels.create({ name: 'release-notes', createdBy: 'Ed', createdById: null }, T0);
    await s.people.createGroup('ops', T0);
    await expect(s.people.renameGroup(g.id, 'release-notes', T0 + 5)).rejects.toMatchObject({ code: 'duplicate', message: 'There is already a channel named release-notes.' });
    await expect(s.people.renameGroup(g.id, 'ops', T0 + 5)).rejects.toMatchObject({ code: 'duplicate', message: 'That group already exists' });
    await expect(s.people.renameGroup(g.id, 'administrators', T0 + 5)).rejects.toMatchObject({ code: 'duplicate' });
    const admins = (await s.people.administratorsGroupId())!;
    await expect(s.people.renameGroup(admins, 'bosses', T0 + 5)).rejects.toMatchObject({ code: 'invalid', message: 'administrators is built in and cannot be renamed' });
    expect(await s.people.getGroup(g.id)).toEqual({ id: g.id, name: 'crew' });
    expect(await gc.get(g.id)).toMatchObject({ id: g.id, name: 'crew' });
    expect((await s.people.getGroup(admins))!.name).toBe('administrators');
  });

  onEachAdapter(o, 'refuses to rename an archived group, and lets another take its original name, which then holds the unarchive back (#1487)', async (s) => {
    const { g } = await crew(s);
    await s.people.deleteGroup(g.id, T0 + 10, ROOT);
    await expect(s.people.renameGroup(g.id, 'other', T0 + 11)).rejects.toMatchObject({ code: 'archived' });
    // The archived name is `<name>-<archiveEpoch>`, so the original name is not held: renaming another group to it is allowed.
    const other = await s.people.createGroup('other', T0 + 12);
    expect(await s.people.renameGroup(other.id, 'crew', T0 + 13)).toEqual({ id: other.id, name: 'crew' });
    await expect(s.people.unarchiveGroup(g.id, T0 + 14, ROOT)).rejects.toMatchObject({ code: 'duplicate' });
  });

  onEachAdapter(o, 'leaves an archived group out of the projects it is assigned to, so its people do not see them until it is unarchived (#1486)', async (s) => {
    const { g, ann } = await crew(s);
    const project = await s.projects.create('podium', T0);
    await s.projects.assignGroup(project.id, g.id, T0 + 5);
    expect((await s.projects.groupsOf(project.id, {})).rows.map((r) => r.name)).toEqual(['crew']);
    expect(await s.projects.assignedGroupIds(project.id)).toEqual([g.id]);
    expect((await s.projects.projectsOf(ann.id)).map((p) => p.name)).toEqual(['podium']);
    await s.people.deleteGroup(g.id, T0 + 10, ROOT);
    // The assignment is kept while the group is archived (it is by id, and hidden): assigning again finds it there, and nothing else was recorded.
    expect((await s.projects.assignGroup(project.id, g.id, T0 + 11)).changed).toBe(false);
    expect((await s.projects.groupsOf(project.id, {})).rows).toEqual([]);
    expect((await s.projects.projectsOf(ann.id)).map((p) => p.name)).toEqual([]);
    await s.people.unarchiveGroup(g.id, T0 + 20, ROOT);
    expect((await s.projects.groupsOf(project.id, {})).rows.map((r) => r.name)).toEqual(['crew']);
    expect((await s.projects.projectsOf(ann.id)).map((p) => p.name)).toEqual(['podium']);
  });

  onEachAdapter(o, 'reads one message, moves one mention\'s state, and lists the held ones oldest first, in a live channel and in no other (#1525)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const other = await s.people.createGroup('other', T0);
    const eve = await person(s, 'eve', [other.id], T0 + 3);
    await person(s, 'fay', [other.id], T0 + 4);
    const held = (session: string) => ({ sessionId: session, peerKey: null, typed: `@${session}`, state: 'held' as const });
    clock.at = T0 + 10;
    const one = (await gc.post(g.id, said(ann, 'one', { mentions: [held('sess-a'), held('sess-b')] })))!;
    // The same time as `one` and stored after it, then an earlier time stored last: time first, then the order of storing.
    const two = (await gc.post(g.id, said(bob, 'two', { mentions: [held('sess-a')] })))!;
    clock.at = T0 + 5;
    const zero = (await gc.post(g.id, said(ann, 'zero', { mentions: [held('sess-b')] })))!;
    await gc.post(g.id, said(ann, 'handed', { mentions: [{ sessionId: 'sess-a', peerKey: null, typed: '@sess-a', state: 'waiting' }] }));
    await gc.post(other.id, said(eve, 'elsewhere', { mentions: [held('sess-a')] }));
    const texts = (ms: { text: string }[]) => ms.map((m) => m.text);
    expect(texts(await gc.heldMentions(g.id, {}))).toEqual(['zero', 'one', 'two']);
    expect(texts(await gc.heldMentions(g.id, { sessionId: 'sess-a' }))).toEqual(['one', 'two']);
    expect(texts(await gc.heldMentions(g.id, { sessionId: "it's" }))).toEqual([]);
    expect(texts(await gc.heldMentions(other.id, {}))).toEqual(['elsewhere']);
    // One message by id, in its own channel only.
    expect(await gc.getMessage(g.id, one.id)).toEqual(one);
    expect(await gc.getMessage(other.id, one.id)).toBeNull();
    expect(await gc.getMessage(g.id, 'gch_00000000_000000000000000000000000')).toBeNull();
    // A mention moves, with its time; the others stay as they were.
    clock.at = T0 + 50;
    const moved = (await gc.setMention(g.id, one.id, 0, { state: 'waiting' }))!;
    expect(moved.mentions).toEqual([
      { sessionId: 'sess-a', peerKey: null, typed: '@sess-a', state: 'waiting', why: null, stateAt: T0 + 50 },
      { sessionId: 'sess-b', peerKey: null, typed: '@sess-b', state: 'held', why: null, stateAt: T0 + 10 },
    ]);
    expect(moved.updatedAt).toBe(T0 + 50);
    expect(texts(await gc.heldMentions(g.id, { sessionId: 'sess-a' }))).toEqual(['two']);
    // A copy id is kept across later changes, and a why is cleared when the patch has none.
    clock.at = T0 + 60;
    expect((await gc.setMention(g.id, two.id, 0, { state: 'approval', why: 'Waiting for fay to approve', copyId: 'pm_copy1' }))!.mentions[0]).toEqual({ sessionId: 'sess-a', peerKey: null, typed: '@sess-a', state: 'approval', why: 'Waiting for fay to approve', stateAt: T0 + 60, copyId: 'pm_copy1' });
    expect((await gc.setMention(g.id, two.id, 0, { state: 'waiting' }))!.mentions[0]).toEqual({ sessionId: 'sess-a', peerKey: null, typed: '@sess-a', state: 'waiting', why: null, stateAt: T0 + 60, copyId: 'pm_copy1' });
    // No such mention, another channel's message, no such message, and a state that is not one.
    expect(await gc.setMention(g.id, one.id, 5, { state: 'done' })).toBeNull();
    expect(await gc.setMention(other.id, one.id, 0, { state: 'done' })).toBeNull();
    expect(await gc.setMention(g.id, 'gch_00000000_000000000000000000000000', 0, { state: 'done' })).toBeNull();
    await expect(gc.setMention(g.id, one.id, 0, { state: 'lost' as never })).rejects.toThrow('The delivery state is not one of');
    // A tombstone has no mention to move, and is still read.
    await gc.deleteMessage(g.id, zero.id, { author: ann.id, now: T0 + 70 });
    expect(await gc.setMention(g.id, zero.id, 0, { state: 'waiting' })).toBeNull();
    expect(await gc.getMessage(g.id, zero.id)).toMatchObject({ id: zero.id, text: '', mentions: [], deletedAt: T0 + 70 });
    expect(texts(await gc.heldMentions(g.id, {}))).toEqual(['one']);
    // An archived channel answers nothing, and is back when unarchived.
    await s.people.deleteGroup(g.id, T0 + 80, ROOT);
    expect(await gc.getMessage(g.id, one.id)).toBeNull();
    expect(await gc.setMention(g.id, one.id, 1, { state: 'waiting' })).toBeNull();
    expect(await gc.heldMentions(g.id, {})).toEqual([]);
    await s.people.unarchiveGroup(g.id, T0 + 81, ROOT);
    expect(texts(await gc.heldMentions(g.id, { sessionId: 'sess-b' }))).toEqual(['one']);
  });

  onEachAdapter(o, 'finds the mentions of a session that moved since a time, and the message that keeps a copy, oldest first and only in live channels (#1525)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const other = await s.people.createGroup('other', T0);
    const eve = await person(s, 'eve', [other.id], T0 + 3);
    await person(s, 'fay', [other.id], T0 + 4);
    const at = (session: string, state: 'waiting' | 'working' | 'done' | 'not-delivered' | 'approval', copyId?: string) => ({ sessionId: session, peerKey: null, typed: `@${session}`, state, ...(copyId ? { copyId } : {}) });
    const CALLED = ['waiting', 'working', 'done'] as const;
    const texts = (ms: { text: string }[]) => ms.map((m) => m.text);
    clock.at = T0 + 100;
    await gc.post(g.id, said(ann, 'a', { mentions: [at('sess-a', 'waiting')] }));
    await gc.post(g.id, said(bob, 'b', { mentions: [at('sess-a', 'done'), at('sess-b', 'waiting')] }));
    await gc.post(other.id, said(eve, 'elsewhere', { mentions: [at('sess-a', 'waiting')] }));
    clock.at = T0 + 90;
    await gc.post(g.id, said(ann, 'c', { mentions: [at('sess-a', 'not-delivered')] }));
    clock.at = T0 + 80;
    const d = (await gc.post(g.id, said(ann, 'd', { mentions: [at('sess-a', 'working')] })))!;
    await gc.post(g.id, said(ann, 'e', { mentions: [at('sess-ab', 'waiting')] }));
    // Oldest first, by time and then the order of storing; a session whose id starts the same is another session.
    expect(texts(await gc.mentionsSince(g.id, { sessionId: 'sess-a', states: [...CALLED], since: T0 + 80 }))).toEqual(['d', 'a', 'b']);
    expect(texts(await gc.mentionsSince(g.id, { sessionId: 'sess-a', states: [...CALLED], since: T0 + 81 }))).toEqual(['a', 'b']);
    expect(texts(await gc.mentionsSince(g.id, { sessionId: 'sess-a', states: ['not-delivered'], since: 0 }))).toEqual(['c']);
    expect(texts(await gc.mentionsSince(g.id, { sessionId: 'sess-b', states: ['waiting'], since: 0 }))).toEqual(['b']);
    expect(texts(await gc.mentionsSince(g.id, { sessionId: "sess'%", states: [...CALLED], since: 0 }))).toEqual([]);
    expect(texts(await gc.mentionsSince(other.id, { sessionId: 'sess-a', states: [...CALLED], since: 0 }))).toEqual(['elsewhere']);
    // The time is the mention's own: one that moves again counts from its move, whenever the message was written.
    clock.at = T0 + 200;
    await gc.setMention(g.id, d.id, 0, { state: 'working' });
    expect(texts(await gc.mentionsSince(g.id, { sessionId: 'sess-a', states: [...CALLED], since: T0 + 150 }))).toEqual(['d']);
    // A copy is found in whichever channel holds it, the oldest first; a prefix of an id is not the id. The `_` of an id is escaped in the pattern, so finding `pm_1` at all shows each adapter reads
    // the escape; an id with a wildcard or a backslash of its own is no id that is stored.
    clock.at = T0 + 300;
    const copy = (await gc.post(g.id, said(ann, 'copy', { mentions: [at('sess-b', 'not-delivered'), at('sess-a', 'approval', 'pm_1')] })))!;
    await gc.post(other.id, said(eve, 'copy elsewhere', { mentions: [at('sess-a', 'approval', 'pm_2')] }));
    clock.at = T0 + 310;
    await gc.post(g.id, said(bob, 'same copy, later', { mentions: [at('sess-a', 'approval', 'pm_1')] }));
    expect(await gc.findCopy('pm_1')).toEqual({ groupId: g.id, message: copy });
    expect(await gc.findCopy('pm_2')).toMatchObject({ groupId: other.id, message: { text: 'copy elsewhere' } });
    for (const none of ['pm_', 'pm', 'pm_3', 'pmX1', 'pm%', 'pm\\_1', 'a"b', '']) expect(await gc.findCopy(none), none).toBeNull();
    // An archived channel holds none.
    await s.people.deleteGroup(other.id, T0 + 400, ROOT);
    expect(await gc.findCopy('pm_2')).toBeNull();
    expect(await gc.mentionsSince(other.id, { sessionId: 'sess-a', states: [...CALLED], since: 0 })).toEqual([]);
  });

  onEachAdapter(o, 'sweeps the messages created before the cutoff in every live channel, one with no members too, and never a membership line or an agent (#1494)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    expect(await gc.purge(T0 + 10_000)).toBe(0);
    await gc.joinAgent(g.id, 'sess-a', ann.id, T0 + 3);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'old', { mentions: [{ sessionId: 'sess-a', peerKey: null, typed: 'a', state: 'held' }] }));
    await gc.deleteMessage(g.id, (await gc.post(g.id, said(bob, 'gone')))!.id, { author: bob.id, now: T0 + 11 });
    clock.at = T0 + 20;
    await gc.post(g.id, said(bob, 'new'));
    // A message made at the cutoff is not older than it. A tombstone and a held mention go with their message.
    expect(await gc.purge(T0 + 20)).toBe(2);
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'm:new']);
    expect(await gc.heldMentions(g.id, {})).toEqual([]);
    expect((await gc.agents(g.id)).map((a) => a.sessionId)).toEqual(['sess-a']);
    await s.people.removeFromGroup(ann.id, g.id, T0 + 30);
    await s.people.removeFromGroup(bob.id, g.id, T0 + 31);
    expect(await gc.purge(T0 + 10_000)).toBe(1);
    expect(brief(await gc.page(g.id, 'admin', { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'l:removed:ann:Podium', 'l:removed:bob:Podium']);
  });

  onEachAdapter(o, 'never sweeps an archived channel, and after an unarchive sweeps it only once it has been unarchived for as long as the retention keeps a message (#1494)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const DAY = 86_400_000;
    const KEEP = 30 * DAY;
    const { g, ann } = await crew(s);
    const other = await s.people.createGroup('other', T0 + 3);
    const cy = await person(s, 'cy', [other.id], T0 + 4);
    await person(s, 'di', [other.id], T0 + 5);
    clock.at = T0 + 10;
    await gc.post(g.id, said(ann, 'kept'));
    await gc.post(other.id, said(cy, 'swept'));
    await s.people.deleteGroup(g.id, T0 + 20, ROOT);
    // Only the live channel's message goes, however far past the cutoff the archived one's is.
    expect(await gc.purge(T0 + 100 * DAY)).toBe(1);
    const unarchived = T0 + 100 * DAY;
    await s.people.unarchiveGroup(g.id, unarchived, ROOT);
    // One day after the unarchive the message is far older than the days kept, and stays; a millisecond short of them it stays too.
    expect(await gc.purge(unarchived + DAY - KEEP)).toBe(0);
    expect(await gc.purge(unarchived - 1)).toBe(0);
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toContain('m:kept');
    // Once the days kept have passed since the unarchive it goes, and the lines stay.
    expect(await gc.purge(unarchived)).toBe(1);
    expect(brief(await gc.page(g.id, ann.id, { limit: 50 }))).toEqual(['l:added:ann:Podium', 'l:added:bob:Podium', 'l:archived:-:Root', 'l:unarchived:-:Root']);
    // A second archive and unarchive starts the days again.
    clock.at = unarchived + 10;
    await gc.post(g.id, said(ann, 'again'));
    await s.people.deleteGroup(g.id, unarchived + 20, ROOT);
    await s.people.unarchiveGroup(g.id, unarchived + KEEP, ROOT);
    expect(await gc.purge(unarchived + 11)).toBe(0);
    expect(await gc.purge(unarchived + KEEP)).toBe(1);
  });

  onEachAdapter(o, 'lists the archived channels for the Admin page: searched, sorted and paged, with the counts and who archived each, and no text (#1511)', async (s) => {
    const { chat } = chatOf(s);
    const gc = chat.groupChannels;
    type Opts = Parameters<Storage['people']['listArchivedChannels']>[0];
    const list = (opts: Opts = {}) => s.people.listArchivedChannels(opts);
    const names = async (opts: Opts = {}) => (await list(opts)).rows.map((r) => r.group);
    // Nothing is archived yet, and a live channel is not listed.
    const { g, ann, bob } = await crew(s);
    expect(await list()).toEqual({ total: 0, page: 1, pageSize: expect.any(Number), rows: [] });
    const m1 = await gc.post(g.id, said(ann, 'secret one'));
    await gc.post(g.id, said(bob, 'secret two'));
    await gc.post(g.id, said(bob, 'secret three'));
    await gc.deleteMessage(g.id, m1!.id, { author: ann.id, now: T0 + 50 });
    const alpha = await s.people.createGroup('alpha', T0 + 3);
    for (const n of ['cy', 'di', 'ed']) await person(s, n, [alpha.id], T0 + 4);
    expect(await list()).toMatchObject({ total: 0, rows: [] });
    await s.people.deleteGroup(g.id, 1_800_000_000_100, ROOT);
    await s.people.deleteGroup(alpha.id, 1_800_000_000_200, { name: 'Dee', id: 5 });
    // The people counted are those whose token is not revoked; a message deleted by its author is not counted. No text is in a row.
    await s.people.revoke(bob.id, T0 + 400);
    const all = await list({ sort: 'at', dir: 'desc' });
    expect(all).toEqual({
      total: 2,
      page: 1,
      pageSize: expect.any(Number),
      rows: [
        { id: alpha.id, name: 'alpha-1800000000200', group: 'alpha', archivedAt: 1_800_000_000_200, archivedById: 5, archivedByName: 'Dee', people: 3, messages: 0, request: null },
        { id: g.id, name: 'crew-1800000000100', group: 'crew', archivedAt: 1_800_000_000_100, archivedById: 77, archivedByName: 'Root', people: 1, messages: 2, request: null },
      ],
    });
    expect(JSON.stringify(all)).not.toContain('secret');
    // Sorted each way, with the name as the tie-break.
    expect(await names({ sort: 'at', dir: 'asc' })).toEqual(['crew', 'alpha']);
    expect(await names({ sort: 'name' })).toEqual(['alpha', 'crew']);
    expect(await names({ sort: 'name', dir: 'desc' })).toEqual(['crew', 'alpha']);
    expect(await names({ sort: 'group' })).toEqual(['alpha', 'crew']);
    expect(await names({ sort: 'people', dir: 'desc' })).toEqual(['alpha', 'crew']);
    expect(await names({ sort: 'messages', dir: 'desc' })).toEqual(['crew', 'alpha']);
    expect(await names({ sort: 'messages' })).toEqual(['alpha', 'crew']);
    // Paged: the total is the whole list.
    expect(await list({ sort: 'at', dir: 'desc', pageSize: 1, page: 2 })).toMatchObject({ total: 2, page: 2, pageSize: 1, rows: [{ group: 'crew' }] });
    // Searched by the name it was archived under or its group's name, in part and in any case; a wildcard is a letter.
    expect(await names({ q: 'CRE' })).toEqual(['crew']);
    expect(await names({ q: 'alpha-18' })).toEqual(['alpha']);
    expect(await names({ q: '-18' })).toEqual(['crew', 'alpha']);
    expect(await names({ q: 'zzz' })).toEqual([]);
    expect(await names({ q: '%' })).toEqual([]);
    expect((await list({ q: 'crew' })).total).toBe(1);
    // An unarchive takes it out of the list.
    await s.people.unarchiveGroup(g.id, T0 + 500, ROOT);
    expect(await names()).toEqual(['alpha']);
  });
}

function groupChannelThreadCases(o: Openers): void {
  onEachAdapter(o, 'keeps a reply out of the page, pages a thread with a cursor and a total, counts replies per root, and shows a thread only to a current member (#1608)', async (s) => {
    const { chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann, bob } = await crew(s);
    const outsider = await person(s, 'cy');
    const one = (await gc.post(g.id, said(ann, 'root one')))!;
    const two = (await gc.post(g.id, said(bob, 'root two')))!;
    const three = (await gc.post(g.id, said(ann, 'root three, no reply')))!;
    for (const text of ['a', 'b', 'c']) await gc.post(g.id, said(bob, text, { threadOf: one.id }));
    expect(await gc.joinAgent(g.id, 'sess-x', ann.id, T0 + 1500)).toBe('joined');
    const d = (await gc.post(g.id, { ...agentSays('sess-x', 'd, quoting root two'), threadOf: one.id, replyTo: two.id }))!;
    await gc.post(g.id, said(ann, 'e', { threadOf: two.id }));
    expect(d).toMatchObject({ threadOf: one.id, replyTo: two.id });
    expect((await gc.getMessage(g.id, d.id))?.threadOf).toBe(one.id);
    // The page holds the roots and the membership lines, never a reply.
    const page = await gc.page(g.id, ann.id, { limit: 50 });
    expect(brief(page)?.filter((x) => x.startsWith('m:'))).toEqual(['m:root one', 'm:root two', 'm:root three, no reply']);
    expect(page?.items.every((i) => i.kind === 'line' || i.message.threadOf === null)).toBe(true);
    // A thread pages newest first with the cursor of `page`, and says how many replies it has.
    const p1 = (await gc.threadPage(g.id, ann.id, one.id, { limit: 2 }))!;
    expect([p1.messages.map((m) => m.text), p1.total, p1.older !== null]).toEqual([['c', 'd, quoting root two'], 4, true]);
    const p2 = (await gc.threadPage(g.id, bob.id, one.id, { before: p1.older, limit: 2 }))!;
    expect([p2.messages.map((m) => m.text), p2.total, p2.older]).toEqual([['a', 'b'], 4, null]);
    expect((await gc.threadPage(g.id, 'admin', one.id, { limit: 50 }))?.messages.map((m) => m.text)).toEqual(['a', 'b', 'c', 'd, quoting root two']);
    expect(await gc.threadPage(g.id, ann.id, three.id, { limit: 50 })).toEqual({ messages: [], older: null, total: 0 });
    expect(await gc.threadPage(g.id, ann.id, 'gch_00000000_000000000000000000000000', { limit: 50 })).toEqual({ messages: [], older: null, total: 0 });
    await expect(gc.threadPage(g.id, ann.id, one.id, { before: 'not-a-cursor', limit: 2 })).rejects.toThrow(NOT_GIVEN_OUT);
    const counts = (await gc.replyCounts(g.id, ann.id, [one.id, two.id, three.id, one.id, 'gch_00000000_000000000000000000000000']))!;
    expect(counts[one.id]).toEqual({ count: 4, lastAt: d.createdAt });
    expect(counts[two.id]).toMatchObject({ count: 1 });
    expect(Object.keys(counts).sort((a, b) => a.localeCompare(b))).toEqual([one.id, two.id].sort((a, b) => a.localeCompare(b)));
    expect(await gc.replyCounts(g.id, ann.id, [])).toEqual({});
    // A person who is not a member, and a channel that is not live, are never shown a thread, whatever the root or the cursor.
    expect(await gc.threadPage(g.id, outsider.id, one.id, { limit: 50 })).toBeNull();
    expect(await gc.threadPage(g.id, outsider.id, one.id, { before: 'not-a-cursor', limit: 50 })).toBeNull();
    expect(await gc.replyCounts(g.id, outsider.id, [one.id])).toBeNull();
    expect(await gc.threadPage(999_999, ann.id, one.id, { limit: 50 })).toBeNull();
    expect(await gc.replyCounts(999_999, 'admin', [one.id])).toBeNull();
    // Another group's channel never answers for this one's root.
    const g2 = await s.people.createGroup('other', T0);
    await person(s, 'dee', [g2.id], T0 + 3);
    const eve = await person(s, 'eve', [g2.id], T0 + 4);
    expect(await gc.threadPage(g2.id, eve.id, one.id, { limit: 50 })).toEqual({ messages: [], older: null, total: 0 });
    expect(await gc.replyCounts(g2.id, eve.id, [one.id])).toEqual({});
    // Posting a reply is still a member's act: a person who left cannot write into a thread.
    expect(await gc.post(g.id, said(outsider, 'not a member', { threadOf: one.id }))).toBeNull();
  });

  onEachAdapter(o, 'keeps the replies of a pinned group channel root from retention, purges a reply whose root went, and keeps a deleted root\'s thread (#1608)', async (s) => {
    const { clock, chat } = chatOf(s);
    const gc = chat.groupChannels;
    const { g, ann } = await crew(s);
    const at = async (when: number, make: () => Promise<ChannelMessage | null>): Promise<ChannelMessage> => {
      clock.at = when;
      return (await make())!;
    };
    const pinned = await at(T0 + 1000, () => gc.post(g.id, said(ann, 'pinned root')));
    const oldReply = await at(T0 + 1001, () => gc.post(g.id, said(ann, 'old reply of the pinned root', { threadOf: pinned.id })));
    const gone = await at(T0 + 1000, () => gc.post(g.id, said(ann, 'unpinned root')));
    const orphan = await at(T0 + 1000 + 2 * DAY, () => gc.post(g.id, said(ann, 'a reply newer than the sweep', { threadOf: gone.id })));
    await chat.pins.pin(groupChannelThread(g.id), pinned.id, { id: ann.id, name: 'ann' }, T0 + 1000);
    expect(await gc.purge(T0 + DAY)).toBe(2);
    expect(await gc.getMessage(g.id, gone.id)).toBeNull();
    expect(await gc.getMessage(g.id, orphan.id)).toBeNull();
    expect((await gc.threadPage(g.id, ann.id, pinned.id, { limit: 10 }))?.messages.map((m) => m.id)).toEqual([oldReply.id]);
    // A deleted root stays as a tombstone, and its replies stay under it.
    const other = await at(T0 + 3 * DAY, () => gc.post(g.id, said(ann, 'root to delete')));
    const kept = await at(T0 + 3 * DAY, () => gc.post(g.id, said(ann, 'its reply', { threadOf: other.id })));
    expect(await gc.deleteMessage(g.id, other.id, { author: ann.id, now: T0 + 3 * DAY + 1 })).toMatchObject({ ok: true });
    expect(await gc.purge(T0 + 2 * DAY)).toBe(0);
    expect((await gc.threadPage(g.id, ann.id, other.id, { limit: 10 }))?.messages.map((m) => m.id)).toEqual([kept.id]);
    // Unpinned, the root and its reply are kept for a fresh period from the unpin.
    await chat.pins.unpin(pinned.id, undefined, T0 + 5 * DAY);
    expect(await gc.purge(T0 + 4 * DAY)).toBe(2);
    expect((await gc.threadPage(g.id, ann.id, pinned.id, { limit: 10 }))?.total).toBe(1);
    expect(await gc.purge(T0 + 6 * DAY)).toBe(2);
    expect(await gc.replyCounts(g.id, ann.id, [pinned.id, other.id])).toEqual({});
  });
}
