// Contract cases for Chat's pins and the notices of a pin removed (#1036): `chat_pins`, `chat_pin_notices` and `chat_pin_notice_acks`, and what a pin changes in every audience's store. A pinned message
// cannot be deleted by its author (an edit stays allowed), is kept by every retention sweep and by Remove all messages, and goes with its pin when its conversation, channel or person goes. The store API runs as one scenario over every
// adapter (`sameOnAll`) and states the values it expects; the audiences run on each adapter on its own (`onEachAdapter`) with the expected values written out.
import { expect, it } from 'vitest';
import { onEachAdapter, sameOnAll, type Openers } from './contractSame.js';
import { setUp } from './contractPeers.js';
import { counted } from './statementCount.js';
import { personKeyOf, type MessageRow } from '../fleet/peerTypes.js';
import { groupChannelThread } from './groupChannelRows.js';
import type { ChannelPostInput, ChatPin, ChatPinNotice, ConversationMemberInput } from './types.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const ED = { id: 11, name: 'Ed' };
const EVE = { id: 12, name: 'Eve' };
const ROOT = { id: 13, name: 'Root' };

const input = (text: string, authorId: number = ED.id): ChannelPostInput => ({ authorKind: 'person', authorRef: 'ed', authorName: 'Ed', authorId, text });
const ids = (pins: readonly ChatPin[]): string[] => pins.map((p) => p.messageId);
const noticeIds = (n: readonly ChatPinNotice[]): number[] => n.map((x) => x.id);

export function chatPinCases(o: Openers): void {
  it('agrees on every adapter for pins: pin once, the strip and the pages newest first with a tie in time, unpin, and the notices of a removal with their acknowledgements (#1036)', async () => {
    const t = await sameOnAll(o, async (s, rec) => {
      const chat = s.chat({ now: () => T0 });
      const p = chat.pins;
      const first = await chat.public.post('general', input('incident at 03:00'));
      const second = await chat.public.post('general', input('the fix'));
      const third = await chat.public.post('general', input('the follow-up'));
      const pinned = await rec('pin', p.pin('public', first.id, ED, T0 + 10));
      expect(pinned).toEqual({ pinned: true, pin: { messageId: first.id, thread: 'public', pinnedById: ED.id, pinnedByName: 'Ed', pinnedAt: T0 + 10, memoryId: null, requestId: null, shared: false } });
      // A second pin of the same message changes nothing: the first pin stands.
      const again = await rec('pin again, by someone else', p.pin('public', first.id, EVE, T0 + 20));
      expect(again).toEqual({ pinned: false, pin: pinned.pin });
      await rec('pin the second at the same time as the first', p.pin('public', second.id, EVE, T0 + 10));
      await rec('pin the third earlier', p.pin('public', third.id, { id: null, name: 'admin' }, T0 + 5));
      await rec('pin with no thread', p.pin('', first.id, ED, T0));
      await rec('pin with no message', p.pin('public', '', ED, T0));
      await rec('pin at a time that is not whole', p.pin('public', first.id, ED, T0 + 0.5));
      expect(await rec('get', p.get(first.id))).toEqual(pinned.pin);
      expect(await rec('get (not pinned)', p.get('pub_00000000_000000000000000000000000'))).toBeNull();
      // Newest first; two at one time come back the later pin first, on every database.
      const strip = await rec('the strip of three', p.forThread('public', 3));
      expect(ids(strip)).toEqual([second.id, first.id, third.id]);
      expect(ids(await rec('the strip of one', p.forThread('public', 1)))).toEqual([second.id]);
      const one = await rec('page 1 of 2', p.pageFor('public', { offset: 0, limit: 2 }));
      expect([ids(one.rows), one.total]).toEqual([[second.id, first.id], 3]);
      const two = await rec('page 2 of 2', p.pageFor('public', { offset: 2, limit: 2 }));
      expect([ids(two.rows), two.total]).toEqual([[third.id], 3]);
      expect(await rec('a thread with no pin', p.pageFor('public:ops', { offset: 0, limit: 25 }))).toEqual({ rows: [], total: 0 });
      expect(await rec('which are pinned, in the order asked', p.isPinnedMany([third.id, 'pub_none', first.id, third.id]))).toEqual([third.id, first.id]);
      expect(await rec('which are pinned (none asked)', p.isPinnedMany([]))).toEqual([]);

      // The pinner removes their own pin, telling no one: no notice is written.
      expect(await rec('unpin, no notice', p.unpin(third.id))).toEqual({ pin: { messageId: third.id, thread: 'public', pinnedById: null, pinnedByName: 'admin', pinnedAt: T0 + 5, memoryId: null, requestId: null, shared: false }, notice: null });
      expect(await rec('unpin again', p.unpin(third.id))).toBeNull();
      // An Admin removes Ed's pin: one notice, which names Ed and the Admin. Eve removes her own channel pin: one notice for the channel.
      const byAdmin = await rec('an Admin unpins Ed\'s pin', p.unpin(first.id, { by: ROOT, byAdmin: true, personId: ED.id, at: T0 + 100 }));
      expect(byAdmin?.notice).toEqual({ id: 1, kind: 'removed', thread: 'public', messageId: first.id, byId: ROOT.id, byName: 'Root', byAdmin: true, personId: ED.id, createdAt: T0 + 100 });
      const byEve = await rec('Eve unpins her own channel pin', p.unpin(second.id, { by: EVE, byAdmin: false, personId: null, at: T0 + 100 }));
      expect(byEve?.notice).toMatchObject({ id: 2, byAdmin: false, personId: null });
      expect(await rec('unpin with a notice, not pinned', p.unpin(second.id, { by: EVE, byAdmin: false, personId: null, at: T0 + 100 }))).toBeNull();
      expect(await rec('no pins left', p.forThread('public', 10))).toEqual([]);

      // Who is owed what: a reader of the thread is told of both, newest first and the later one first; the one who removed a pin is never told of it; the person named is told whatever they read.
      expect(noticeIds(await rec('Ed is owed both', p.noticesOwed(ED.id, ['public'], T0)))).toEqual([2, 1]);
      expect(noticeIds(await rec('Eve is owed the Admin\'s', p.noticesOwed(EVE.id, ['public'], T0)))).toEqual([1]);
      expect(noticeIds(await rec('the Admin is owed Eve\'s', p.noticesOwed(ROOT.id, ['public'], T0)))).toEqual([2]);
      expect(noticeIds(await rec('Ed, reading nothing, is owed the one naming him', p.noticesOwed(ED.id, [], T0)))).toEqual([1]);
      expect(await rec('a stranger is owed none', p.noticesOwed(99, ['public:ops'], T0))).toEqual([]);
      expect(await rec('none since', p.noticesOwed(ED.id, ['public'], T0 + 101))).toEqual([]);
      expect(await rec('Ed acknowledges the Admin\'s', p.ack(1, ED.id, T0 + 200))).toBe(true);
      expect(await rec('acknowledged again', p.ack(1, ED.id, T0 + 201))).toBe(false);
      expect(await rec('no such notice', p.ack(99, ED.id, T0 + 201))).toBe(false);
      expect(noticeIds(await rec('Ed is owed the other', p.noticesOwed(ED.id, ['public'], T0)))).toEqual([2]);
      expect(noticeIds(await rec('Eve still owed hers', p.noticesOwed(EVE.id, ['public'], T0)))).toEqual([1]);
      expect(await rec('purge notices (none older)', p.purgeNotices(T0 + 100))).toBe(0);
      expect(await rec('purge notices', p.purgeNotices(T0 + 101))).toBe(2);
      expect(await rec('owed after the purge', p.noticesOwed(EVE.id, ['public'], T0))).toEqual([]);

      // A thread's pins go together, with no notice.
      await p.pin('group:11', 'grp_a', ED, T0);
      await p.pin('group:11', 'grp_b', ED, T0 + 1);
      await p.pin('group:12', 'grp_c', EVE, T0);
      expect(await rec('remove a thread\'s pins', p.removeThread('group:11'))).toBe(2);
      expect(ids(await rec('the other thread keeps its pin', p.forThread('group:12', 10)))).toEqual(['grp_c']);
    });
    expect(t.get('pin with no thread')).toEqual({ threw: 'A pin needs a thread' });
    expect(t.get('pin at a time that is not whole')).toEqual({ threw: 'A time must be a whole number' });
  });

  onEachAdapter(o, 'unpins with its notice in a bounded number of statements, and reads the notices of a thousand threads in one statement for each 500 (#1036)', async (s) => {
    const p = s.chat({ now: () => T0 }).pins;
    await p.pin('public', 'pub_x', ED, T0);
    const unpin = await counted(() => p.unpin('pub_x', { by: ROOT, byAdmin: true, personId: ED.id, at: T0 + 1 }));
    expect(unpin.value?.notice?.id).toBe(1);
    expect(unpin.statements).toBeLessThanOrEqual(5);
    const threads = Array.from({ length: 1200 }, (_, i) => `convo:cnv_${i}`).concat('public');
    const read = await counted(() => p.noticesOwed(EVE.id, threads, T0));
    expect(noticeIds(read.value)).toEqual([1]);
    expect(read.statements).toBe(3);
    const many = await counted(() => p.isPinnedMany(Array.from({ length: 1001 }, (_, i) => `pub_${i}`)));
    expect([many.value, many.statements]).toEqual([[], 3]);
  });

  onEachAdapter(o, 'keeps a pinned channel message from its author\'s delete, from retention and from Remove all messages, lets them edit it, and takes the pins with a removed channel (#1036)', async (s) => {
    const clock = { at: T0 };
    const chat = s.chat({ now: () => clock.at });
    const pinnedOne = await chat.public.post('general', input('keep me'));
    const plain = await chat.public.post('general', input('let me go'));
    await chat.pins.pin('public', pinnedOne.id, ED, T0);
    expect(await chat.public.deleteMessage('general', pinnedOne.id, { author: ED.id, now: T0 + 1 })).toEqual({ ok: false, reason: 'pinned' });
    // Someone else's pinned message is still not theirs: the author check comes first.
    expect(await chat.public.deleteMessage('general', pinnedOne.id, { author: EVE.id, now: T0 + 1 })).toEqual({ ok: false, reason: 'not-yours' });
    expect(await chat.public.editMessage('general', pinnedOne.id, { author: ED.id, text: 'keep me, edited', now: T0 + 2 })).toMatchObject({ ok: true, message: { text: 'keep me, edited' } });
    expect(await chat.public.purge(T0 + DAY)).toBe(1);
    expect(await chat.public.getMessage('general', plain.id)).toBeNull();
    expect((await chat.public.getMessage('general', pinnedOne.id))?.text).toBe('keep me, edited');
    // Unpinned, the normal clock applies from the message's own date: it goes at the next sweep, and its delete is allowed.
    await chat.pins.unpin(pinnedOne.id);
    expect(await chat.public.deleteMessage('general', pinnedOne.id, { author: ED.id, now: T0 + 3 })).toMatchObject({ ok: true });
    expect(await chat.public.purge(T0 + DAY)).toBe(1);

    // My group: Remove all messages removes every message but the pinned one, which stays with its pin (D4). Another person's group is not touched.
    const mine = await chat.group.post({ ownerId: ED.id }, input('in my group'));
    const minePin = (await chat.pins.pin(`group:${ED.id}`, mine.id, ED, T0)).pin;
    expect(await chat.group.deleteMessage({ ownerId: ED.id }, mine.id, { author: ED.id, now: T0 + 1 })).toEqual({ ok: false, reason: 'pinned' });
    expect(await chat.group.purge(T0 + DAY)).toBe(0);
    const mineToo = await chat.group.post({ ownerId: ED.id }, input('in my group, not pinned'));
    const eves = await chat.group.post({ ownerId: EVE.id }, input('in Eve\'s group', EVE.id));
    expect(await chat.group.clear({ ownerId: ED.id })).toBe(1);
    expect(await chat.group.getMessage({ ownerId: ED.id }, mineToo.id)).toBeNull();
    expect((await chat.group.getMessage({ ownerId: ED.id }, mine.id))?.text).toBe('in my group');
    expect(await chat.pins.get(mine.id)).toEqual(minePin);
    expect(await chat.group.count({ ownerId: ED.id })).toBe(1);
    expect((await chat.group.getMessage({ ownerId: EVE.id }, eves.id))?.text).toBe('in Eve\'s group');
    // Nothing left to remove but the pinned message: a second Remove all messages removes none. Unpinned, it goes with the next one.
    expect(await chat.group.clear({ ownerId: ED.id })).toBe(0);
    await chat.pins.unpin(mine.id);
    expect(await chat.group.clear({ ownerId: ED.id })).toBe(1);
    expect(await chat.group.count({ ownerId: ED.id })).toBe(0);

    // A public channel: the same, in General's table.
    const generalKept = await chat.public.post('general', input('general, pinned'));
    const generalGone = await chat.public.post('general', input('general, not pinned'));
    await chat.pins.pin('public', generalKept.id, ED, T0);
    expect(await chat.public.clear('general')).toBe(1);
    expect(await chat.public.getMessage('general', generalGone.id)).toBeNull();
    expect((await chat.public.getMessage('general', generalKept.id))?.text).toBe('general, pinned');
    expect(ids(await chat.pins.forThread('public', 10))).toEqual([generalKept.id]);
    await chat.pins.unpin(generalKept.id);
    expect(await chat.public.clear('general')).toBe(1);

    // A public channel removed takes its pins and the notices of its pins removed; General keeps its own.
    await chat.channels.create({ name: 'ops', createdBy: 'Ed', createdById: ED.id }, T0);
    const opsKept = await chat.public.post('ops', input('ops pinned'));
    const opsGone = await chat.public.post('ops', input('ops unpinned'));
    const general = await chat.public.post('general', input('general pinned'));
    await chat.pins.pin('public:ops', opsKept.id, ED, T0);
    await chat.pins.pin('public:ops', opsGone.id, ED, T0);
    await chat.pins.pin('public', general.id, ED, T0);
    await chat.pins.unpin(opsGone.id, { by: ED, byAdmin: false, personId: null, at: T0 + 1 });
    expect(noticeIds(await chat.pins.noticesOwed(EVE.id, ['public:ops'], T0))).toHaveLength(1);
    expect(await chat.channels.remove('ops')).toEqual({ removed: true, messages: 2 });
    expect(await chat.pins.get(opsKept.id)).toBeNull();
    expect(await chat.pins.noticesOwed(EVE.id, ['public:ops'], T0)).toEqual([]);
    expect(ids(await chat.pins.forThread('public', 10))).toEqual([general.id]);
  });

  onEachAdapter(o, 'keeps a pinned group channel message from its author\'s delete and from retention, and lets them edit it (#1036)', async (s) => {
    const chat = s.chat({ now: () => T0 + 1000 });
    const g = await s.people.createGroup('crew', T0);
    const ann = (await s.people.createPerson('ann', [g.id], T0 + 1)).person;
    await s.people.createPerson('bob', [g.id], T0 + 2);
    const by = { authorKind: 'person' as const, authorRef: 'ann', authorName: 'ann', authorId: ann.id };
    const kept = (await chat.groupChannels.post(g.id, { ...by, text: 'keep' }))!;
    const gone = (await chat.groupChannels.post(g.id, { ...by, text: 'go' }))!;
    await chat.pins.pin(groupChannelThread(g.id), kept.id, { id: ann.id, name: 'ann' }, T0 + 1000);
    expect(await chat.groupChannels.deleteMessage(g.id, kept.id, { author: ann.id, now: T0 + 1001 })).toEqual({ ok: false, reason: 'pinned' });
    expect(await chat.groupChannels.editMessage(g.id, kept.id, { author: ann.id, text: 'keep, edited', now: T0 + 1002 })).toMatchObject({ ok: true, message: { text: 'keep, edited' } });
    expect(await chat.groupChannels.purge(T0 + 100 * DAY)).toBe(1);
    expect(await chat.groupChannels.getMessage(g.id, gone.id)).toBeNull();
    expect((await chat.groupChannels.getMessage(g.id, kept.id))?.text).toBe('keep, edited');
  });

  onEachAdapter(o, 'keeps a pinned conversation message from its author\'s delete and from retention, and takes the pins with a removed conversation and with a deleted person (#1036)', async (s) => {
    const c = s.chat({ now: () => T0 }).conversations;
    const pins = s.chat({ now: () => T0 }).pins;
    const ed: ConversationMemberInput = { kind: 'person', ref: String(ED.id), name: 'Ed' };
    const eve: ConversationMemberInput = { kind: 'person', ref: String(EVE.id), name: 'Eve' };
    const agent: ConversationMemberInput = { kind: 'agent', ref: 'sess-x', name: 'x' };
    const say = (text: string) => ({ authorKind: 'person' as const, authorRef: String(ED.id), authorName: 'Ed', authorId: ED.id, text });
    const { conversation } = await c.open({ members: [ed, eve], createdBy: ED.id }, T0);
    const kept = (await c.post(conversation.id, say('keep'), T0 + 1))!;
    const gone = (await c.post(conversation.id, say('go'), T0 + 2))!;
    await pins.pin(`convo:${conversation.id}`, kept.id, ED, T0 + 3);
    expect(await c.deleteMessage(conversation.id, kept.id, { author: ED.id, now: T0 + 4 })).toEqual({ ok: false, reason: 'pinned' });
    expect(await c.editMessage(conversation.id, kept.id, { author: ED.id, text: 'keep, edited', now: T0 + 5 })).toMatchObject({ ok: true, message: { text: 'keep, edited' } });
    expect(await c.purge(T0 + DAY)).toBe(1);
    expect(await c.getMessage(conversation.id, gone.id)).toBeNull();
    expect((await c.getMessage(conversation.id, kept.id))?.text).toBe('keep, edited');
    expect(await c.remove(conversation.id)).toEqual({ removed: true, messages: 1 });
    expect(await pins.get(kept.id)).toBeNull();
    // A conversation left with no person when its person is deleted goes with its pins.
    const withAgent = (await c.open({ members: [ed, agent], createdBy: ED.id }, T0)).conversation;
    const lone = (await c.post(withAgent.id, say('with the agent'), T0 + 1))!;
    await pins.pin(`convo:${withAgent.id}`, lone.id, ED, T0 + 2);
    expect(await c.removePerson(ED.id)).toBe(1);
    expect(await pins.get(lone.id)).toBeNull();
  });

  onEachAdapter(o, 'keeps a pinned Direct Message from its author\'s delete and from the quiet-link sweep, and takes the pins with a deleted, a hidden or an ended conversation (#1036)', async (s) => {
    const clock = { now: T0 };
    const { peers } = await setUp(s, clock);
    const pins = s.chat({ now: () => clock.now }).pins;
    const m = peers.messages;
    const send = async (text: string, to = 'sb'): Promise<MessageRow> => (await m.sendFromPerson({ ownerId: ED.id, person: 'Ed', toSession: to, text, authorId: ED.id })) as MessageRow;
    const me = personKeyOf(ED.id);
    const kept = await send('keep');
    clock.now += 5;
    const gone = await send('go');
    await pins.pin(`dm:${me}|sb`, kept.id, ED, clock.now);
    expect(await m.deleteMessage(kept.id, { author: ED.id, now: clock.now })).toEqual({ ok: false, reason: 'pinned' });
    expect(await m.editMessage(kept.id, { author: ED.id, text: 'keep, edited', now: clock.now })).toMatchObject({ ok: true, message: { text: 'keep, edited' } });
    expect(await m.deleteMessage(gone.id, { author: ED.id, now: clock.now })).toMatchObject({ ok: true });
    // A year on, the quiet link is swept and the pinned message stays.
    clock.now += 400 * DAY;
    await peers.retain();
    expect((await m.conversation(me, 'sb')).map((r) => r.id)).toEqual([kept.id]);
    // Deleting the conversation takes the pin.
    expect(await m.deleteConversation(ED.id, me, 'sb')).toBe(1);
    expect(await pins.get(kept.id)).toBeNull();
    // A hidden conversation, once its grace period ends, takes its pins.
    const hidden = await send('hidden');
    await pins.pin(`dm:${me}|sb`, hidden.id, ED, clock.now);
    await m.hideConversation(ED.id, me, 'sb');
    await m.purgeHidden(clock.now + DAY, 0);
    expect(await pins.get(hidden.id)).toBeNull();
    // A session deleted takes the pins of its messages.
    const ended = await send('to gamma', 'sc');
    await pins.pin(`dm:${me}|sc`, ended.id, ED, clock.now);
    await peers.deleted(['sc']);
    expect(await pins.get(ended.id)).toBeNull();
  });

  onEachAdapter(o, 'takes the pins of a deleted person\'s messages and their acknowledgements of pin notices (#1036)', async (s) => {
    const chat = s.chat({ now: () => T0 });
    const ed = (await s.people.createPerson('Ed', null, T0)).person;
    const mine = await chat.group.post({ ownerId: ed.id }, input('mine', ed.id));
    const other = await chat.public.post('general', input('general', ed.id));
    await chat.pins.pin(`group:${ed.id}`, mine.id, { id: ed.id, name: 'Ed' }, T0);
    await chat.pins.pin('public', other.id, { id: ed.id, name: 'Ed' }, T0);
    const { notice } = (await chat.pins.unpin(other.id, { by: ROOT, byAdmin: true, personId: ed.id, at: T0 + 1 }))!;
    expect(await chat.pins.ack(notice!.id, ed.id, T0 + 2)).toBe(true);
    expect(await chat.pins.noticesOwed(ed.id, ['public'], T0)).toEqual([]);
    await s.people.deleteMany([ed.id]);
    expect(await chat.pins.get(mine.id)).toBeNull();
    // The acknowledgement was theirs alone, so it went with them; the notice itself stays for the channel's readers.
    expect(noticeIds(await chat.pins.noticesOwed(ed.id, ['public'], T0))).toEqual([notice!.id]);
    expect(noticeIds(await chat.pins.noticesOwed(EVE.id, ['public'], T0))).toEqual([notice!.id]);
  });
}
