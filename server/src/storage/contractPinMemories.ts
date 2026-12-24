// Contract cases for a pin that makes a memory (#1515, SPEC 13.2 and 13.3): a pin holds the memory it made or the request it waits on, a person's pins move to another, a notice names its person whatever they
// read, an unpin gives the message a fresh retention period in every audience, a pin whose chat goes is kept as a release, and in the memory store a memory a pin holds is not trashed or purged with its person, is
// read by the members of the Direct Message it is shared in (in the console only), and keeps where it came from. The store API runs as one scenario over every adapter (`sameOnAll`); the rest runs on each adapter on
// its own (`onEachAdapter`) with the expected values written out.
import { expect, it } from 'vitest';
import { onEachAdapter, sameOnAll, type Openers } from './contractSame.js';
import { groupChannelThread } from './groupChannelRows.js';
import type { BrainActor, BrainContentIn, BrainReader, MemoryView } from './brainRows.js';
import type { ChannelPostInput, ChatPin, ConversationMemberInput, Storage } from './types.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const ED = { id: 11, name: 'Ed' };
const EVE = { id: 12, name: 'Eve' };
const ROOT = { id: 13, name: 'Root' };
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };
const MEM_A = '00000000-0000-4000-8000-00000000000a';
const MEM_B = '00000000-0000-4000-8000-00000000000b';
const REQ = '00000000-0000-4000-8000-0000000000c1';

const input = (text: string, authorId: number = ED.id): ChannelPostInput => ({ authorKind: 'person', authorRef: 'ed', authorName: 'Ed', authorId, text });
const ids = (pins: readonly ChatPin[]): string[] => pins.map((p) => p.messageId);
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'reference', name: 'The fix', description: 'From chat', body: 'Restart the worker.', tags: [], resources: [], ...over });
const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const fromPin = (s: Storage, ownerId: number, messageId: string, shareThread: string | null = null, projectId: number | null = null): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId, content: text({ type: projectId === null ? 'user' : 'reference' }), author: AGENT, chat: { messageId, thread: 'convo:cnv_1', at: T0, shareThread } }, T0);

export function pinMemoryCases(o: Openers): void {
  it('agrees on every adapter for the links of a pin: its memory, its request and its sharing, by request, a person\'s pins oldest first, moving them, the notices that name a person, the unpins and the releases (#1515)', async () => {
    const t = await sameOnAll(o, async (s, rec) => {
      const p = s.chat({ now: () => T0 }).pins;
      const made = await rec('pin with a memory', p.pin('convo:cnv_1', 'cnv_m1', ED, T0 + 2, { memoryId: MEM_A, requestId: null, shared: true }));
      expect(made.pin).toEqual({ messageId: 'cnv_m1', thread: 'convo:cnv_1', pinnedById: ED.id, pinnedByName: 'Ed', pinnedAt: T0 + 2, memoryId: MEM_A, requestId: null, shared: true });
      await rec('pin with a request', p.pin('public:ops', 'pub_m2', ED, T0 + 1, { memoryId: null, requestId: REQ, shared: false }));
      await rec('pin by Eve', p.pin('public', 'pub_m3', EVE, T0));
      await rec('pin with a memory id too long', p.pin('public', 'pub_m4', ED, T0, { memoryId: 'x'.repeat(300), requestId: null, shared: false }));
      expect(await rec('by request', p.byRequest(REQ))).toMatchObject({ messageId: 'pub_m2', requestId: REQ });
      expect(await rec('by an unknown request', p.byRequest('nope'))).toBeNull();
      expect(await rec('by no request', p.byRequest(''))).toBeNull();
      // The request is approved: the pin now holds the memory it made.
      expect(await rec('link', p.link('pub_m2', { memoryId: MEM_B, requestId: null }))).toBe(true);
      expect(await rec('link a message not pinned', p.link('pub_none', { memoryId: MEM_B, requestId: null }))).toBe(false);
      expect(await rec('after the link', p.get('pub_m2'))).toMatchObject({ memoryId: MEM_B, requestId: null });
      expect(await rec('request is gone', p.byRequest(REQ))).toBeNull();
      // Ed's pins, oldest first; then they move to Eve.
      expect(ids(await rec('Ed\'s pins', p.heldBy(ED.id)))).toEqual(['pub_m2', 'cnv_m1']);
      expect(await rec('who holds pins', p.pinners())).toEqual([{ personId: ED.id, name: 'Ed', pins: 2 }, { personId: EVE.id, name: 'Eve', pins: 1 }]);
      expect(await rec('move Ed\'s pins', p.reassign(['cnv_m1', 'pub_m2', 'cnv_m1'], EVE))).toBe(2);
      expect(await rec('move none', p.reassign([], EVE))).toBe(0);
      expect(await rec('Ed holds none', p.heldBy(ED.id))).toEqual([]);
      expect(ids(await rec('Eve\'s pins', p.heldBy(EVE.id)))).toEqual(['pub_m3', 'pub_m2', 'cnv_m1']);
      // A moved pin is no longer shared: the share was the first pinner's, and the person given it decides again.
      expect(await rec('a moved pin is not shared', p.get('cnv_m1'))).toMatchObject({ pinnedById: EVE.id, pinnedByName: 'Eve', memoryId: MEM_A, shared: false });
      expect(await rec('who holds pins, after', p.pinners())).toEqual([{ personId: EVE.id, name: 'Eve', pins: 3 }]);
      // A notice that names its people: each is told whatever they read, and a reader of the thread who is not named is not.
      expect(await rec('tell two', p.tell({ kind: 'assigned', thread: 'public:ops', messageId: 'pub_m2', by: ROOT, byAdmin: true, personIds: [EVE.id, ED.id, EVE.id], at: T0 + 10 }))).toEqual([1, 2]);
      expect(await rec('tell none', p.tell({ kind: 'released', thread: 'public:ops', messageId: 'pub_m2', by: ROOT, byAdmin: false, personIds: [], at: T0 + 10 }))).toEqual([]);
      await rec('tell of an unknown kind', p.tell({ kind: 'other' as 'released', thread: 'public:ops', messageId: 'pub_m2', by: ROOT, byAdmin: false, personIds: [ED.id], at: T0 }));
      const owed = await rec('Eve is owed hers', p.noticesOwed(EVE.id, [], T0));
      expect(owed).toEqual([{ id: 1, kind: 'assigned', thread: 'public:ops', messageId: 'pub_m2', byId: ROOT.id, byName: 'Root', byAdmin: true, personId: EVE.id, createdAt: T0 + 10 }]);
      expect((await rec('a reader of the thread not named', p.noticesOwed(99, ['public:ops'], T0))).length).toBe(0);
      // An unpin at a time records it; a second unpin moves it on; an unpin with no time records nothing.
      await rec('unpin at a time', p.unpin('pub_m3', undefined, T0 + 20));
      await rec('pin again', p.pin('public', 'pub_m3', EVE, T0 + 21));
      await rec('unpin later', p.unpin('pub_m3', { by: ROOT, byAdmin: true, personId: EVE.id, at: T0 + 30 }));
      await rec('unpin with no time', p.unpin('cnv_m1'));
      expect(await rec('purge unpins (none older)', p.purgeUnpins(T0 + 30))).toBe(0);
      expect(await rec('purge unpins', p.purgeUnpins(T0 + 31))).toBe(1);
      expect(await rec('no releases', p.releases(10))).toEqual([]);
      expect(await rec('clear no releases', p.clearReleases(['pub_m3']))).toBe(0);
    });
    expect(t.get('pin with a memory id too long')).toEqual({ threw: "A pin's memory id is at most 255 characters" });
    expect(t.get('tell of an unknown kind')).toEqual({ threw: 'A notice of a pin is of a known kind' });
  });

  onEachAdapter(o, 'gives an unpinned message a fresh retention period from the unpin in every audience, and the next sweep after it takes it (#1515)', async (s) => {
    const chat = s.chat({ now: () => T0 });
    const pins = chat.pins;
    // General: a message a year old, pinned, then unpinned today, stays for the period from today.
    const general = await chat.public.post('general', input('old news'));
    await pins.pin('public', general.id, ED, T0);
    await pins.unpin(general.id, undefined, T0 + 100 * DAY);
    expect(await chat.public.purge(T0 + 50 * DAY)).toBe(0);
    expect(await chat.public.purge(T0 + 100 * DAY + 1)).toBe(1);
    // My group, the same.
    const mine = await chat.group.post({ ownerId: ED.id }, input('mine'));
    await pins.pin(`group:${ED.id}`, mine.id, ED, T0);
    await pins.unpin(mine.id, { by: ROOT, byAdmin: true, personId: ED.id, at: T0 + 100 * DAY });
    expect(await chat.group.purge(T0 + 50 * DAY)).toBe(0);
    expect(await chat.group.purge(T0 + 100 * DAY + 1)).toBe(1);
    // A group channel.
    const g = await s.people.createGroup('crew', T0);
    const ann = (await s.people.createPerson('ann', [g.id], T0 + 1)).person;
    await s.people.createPerson('bob', [g.id], T0 + 2);
    const channels = s.chat({ now: () => T0 + 1000 }).groupChannels;
    const posted = (await channels.post(g.id, { authorKind: 'person', authorRef: 'ann', authorName: 'ann', authorId: ann.id, text: 'keep a while' }))!;
    await pins.pin(groupChannelThread(g.id), posted.id, { id: ann.id, name: 'ann' }, T0 + 1000);
    await pins.unpin(posted.id, undefined, T0 + 100 * DAY);
    expect(await channels.purge(T0 + 50 * DAY)).toBe(0);
    expect(await channels.purge(T0 + 100 * DAY + 1)).toBe(1);
    // A conversation.
    const c = chat.conversations;
    const ed: ConversationMemberInput = { kind: 'person', ref: String(ED.id), name: 'Ed' };
    const eve: ConversationMemberInput = { kind: 'person', ref: String(EVE.id), name: 'Eve' };
    const { conversation } = await c.open({ members: [ed, eve], createdBy: ED.id }, T0);
    const said = (await c.post(conversation.id, { authorKind: 'person', authorRef: String(ED.id), authorName: 'Ed', authorId: ED.id, text: 'keep' }, T0))!;
    await pins.pin(`convo:${conversation.id}`, said.id, ED, T0);
    await pins.unpin(said.id, undefined, T0 + 100 * DAY);
    expect(await c.purge(T0 + 50 * DAY)).toBe(0);
    expect(await c.purge(T0 + 100 * DAY + 1)).toBe(1);
  });

  onEachAdapter(o, 'keeps a release of a pin that held a memory or a request when its chat goes, and none for a plain pin; the notices that name a person stay (#1515)', async (s) => {
    const chat = s.chat({ now: () => T0 });
    const pins = chat.pins;
    await chat.channels.create({ name: 'ops', createdBy: 'Ed', createdById: ED.id }, T0);
    const held = await chat.public.post('ops', input('held'));
    const asked = await chat.public.post('ops', input('asked'));
    const plain = await chat.public.post('ops', input('plain'));
    await pins.pin('public:ops', held.id, ED, T0, { memoryId: MEM_A, requestId: null, shared: false });
    await pins.pin('public:ops', asked.id, EVE, T0, { memoryId: null, requestId: REQ, shared: false });
    await pins.pin('public:ops', plain.id, ED, T0);
    await pins.tell({ kind: 'request-ended', thread: 'public:ops', messageId: asked.id, by: ROOT, byAdmin: false, personIds: [EVE.id], at: T0 + 1 });
    expect(await chat.channels.remove('ops')).toEqual({ removed: true, messages: 3 });
    expect(await pins.get(held.id)).toBeNull();
    const releases = await pins.releases(10);
    expect(releases).toEqual(
      [
        { messageId: held.id, thread: 'public:ops', memoryId: MEM_A, requestId: null, pinnedById: ED.id, pinnedByName: 'Ed' },
        { messageId: asked.id, thread: 'public:ops', memoryId: null, requestId: REQ, pinnedById: EVE.id, pinnedByName: 'Eve' },
      ].sort((a, b) => (a.messageId < b.messageId ? -1 : 1)),
    );
    expect((await pins.noticesOwed(EVE.id, [], T0)).map((n) => n.kind)).toEqual(['request-ended']);
    expect(await pins.clearReleases(releases.map((r) => r.messageId))).toBe(2);
    expect(await pins.releases(10)).toEqual([]);
    // A conversation removed, the same.
    const c = chat.conversations;
    const { conversation } = await c.open({ members: [{ kind: 'person', ref: String(ED.id), name: 'Ed' }, { kind: 'person', ref: String(EVE.id), name: 'Eve' }], createdBy: ED.id }, T0);
    const said = (await c.post(conversation.id, { authorKind: 'person', authorRef: String(ED.id), authorName: 'Ed', authorId: ED.id, text: 'pinned' }, T0))!;
    await pins.pin(`convo:${conversation.id}`, said.id, ED, T0, { memoryId: MEM_B, requestId: null, shared: true });
    await c.remove(conversation.id);
    expect((await pins.releases(10)).map((r) => [r.messageId, r.memoryId])).toEqual([[said.id, MEM_B]]);
  });

  onEachAdapter(o, 'a memory made from a pin keeps where it came from, is not trashed while the pin holds it, and is free again once unpinned or released (#1515)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await fromPin(s, ed.id, 'cnv_m1');
    expect(m).toMatchObject({ sourceMessage: 'cnv_m1', sourceThread: 'convo:cnv_1', sourceAt: T0, sourceRemovedAt: null, pinMessage: 'cnv_m1', shareThread: null, type: 'user' });
    // What it holds besides its text, as counts: nothing yet, then a version, a resource, a reference and a link.
    expect(await s.brain.relatedCounts(m.id)).toEqual({ versions: 1, resources: 0, links: 0, references: 0 });
    const body = 'See server/src/x.ts and #12.';
    const saved = await s.brain.saveMemory(m.id, { version: m.versionId!, content: text({ type: 'user', body, resources: [{ name: 'r1', description: 'd', content: 'c' }] }), author: AGENT }, T0 + 1);
    const other = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: null, content: text({ type: 'user', name: 'other' }), author: AGENT }, T0);
    await s.brain.addEdge({ kind: 'related', fromId: m.id, toId: other.id, by: AGENT }, T0 + 1);
    expect(await s.brain.relatedCounts(m.id)).toEqual({ versions: 2, resources: 1, links: 1, references: 2 });
    expect(saved.memory.pinMessage).toBe('cnv_m1');
    expect(await s.brain.relatedCounts('00000000-0000-4000-8000-000000000999')).toBeUndefined();
    await expect(s.brain.trashMemory(m.id, ADMIN, T0 + 1)).rejects.toMatchObject({ code: 'pinned' });
    // An unpin of another message changes nothing; the pin's own frees it, and where it came from stays.
    expect(await s.brain.unpinMemory(m.id, 'cnv_other', T0 + 2)).toMatchObject({ pinMessage: 'cnv_m1' });
    const freed = await s.brain.unpinMemory(m.id, 'cnv_m1', T0 + 3);
    expect(freed).toMatchObject({ pinMessage: null, shareThread: null, sourceMessage: 'cnv_m1', rev: saved.memory.rev, updatedAt: saved.memory.updatedAt });
    expect(await s.brain.trashMemory(m.id, ADMIN, T0 + 4)).toMatchObject({ state: 'trashed' });
    // A memory a request made is held by the pin once it is attached; another message's pin is refused; the same one again changes nothing.
    const p = await s.projects.create('alpha', T0);
    const pm = await s.brain.createMemory({ kind: 'project', projectId: p.id, content: text({ type: 'project' }), author: AGENT }, T0);
    const attached = await s.brain.attachPin(pm.id, { messageId: 'pub_m2', thread: 'public:ops', at: T0 + 5 }, T0 + 6);
    expect(attached).toMatchObject({ pinMessage: 'pub_m2', sourceMessage: 'pub_m2', sourceThread: 'public:ops', sourceAt: T0 + 5 });
    expect(await s.brain.attachPin(pm.id, { messageId: 'pub_m2', thread: 'public:ops', at: T0 + 5 }, T0 + 7)).toMatchObject({ pinMessage: 'pub_m2' });
    await expect(s.brain.attachPin(pm.id, { messageId: 'pub_m9', thread: 'public:ops', at: T0 }, T0 + 7)).rejects.toMatchObject({ code: 'pinned' });
    await expect(s.brain.actProject({ action: 'remove', memoryId: pm.id }, ADMIN, T0 + 8)).rejects.toMatchObject({ code: 'pinned' });
    await expect(s.brain.attachPin(pm.id, { messageId: '', thread: 'public:ops', at: T0 }, T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.attachPin(pm.id, { messageId: 'pub_m2', thread: 'public:ops', at: T0, shareThread: 'convo:cnv_1' }, T0)).rejects.toMatchObject({ code: 'invalid' });
    // Its chat is removed: the pin no longer holds it and the source is marked; marking it again keeps the first time.
    const released = await s.brain.releaseChatSource(pm.id, T0 + 9);
    expect(released).toMatchObject({ state: 'active', pinMessage: null, sourceRemovedAt: T0 + 9, sourceMessage: 'pub_m2' });
    expect(await s.brain.releaseChatSource(pm.id, T0 + 10)).toMatchObject({ sourceRemovedAt: T0 + 9 });
    expect(await s.brain.trashMemory(pm.id, ADMIN, T0 + 11)).toMatchObject({ state: 'trashed' });
    await expect(s.brain.unpinMemory('00000000-0000-4000-8000-000000000999', 'x', T0)).rejects.toMatchObject({ code: 'not-found' });
  });

  onEachAdapter(o, 'a pinned personal memory waits through its person\'s purge until an Admin gives it to another person or it is unpinned (#1515)', async (s) => {
    const ed = await person(s, 'ed');
    const eve = await person(s, 'eve');
    const pinned = await fromPin(s, ed.id, 'cnv_m1');
    const plain = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: null, content: text({ type: 'user' }), author: AGENT }, T0);
    await s.people.deleteMany([ed.id], T0 + 1);
    expect(await s.brain.purgePerson(ed.id, T0 + 2)).toBe(1);
    expect(await s.brain.memoryView(plain.id)).toMatchObject({ state: 'deleted' });
    expect(await s.brain.memoryView(pinned.id)).toMatchObject({ state: 'active', ownerId: ed.id });
    // The sweep of memories whose person is gone leaves it too.
    await s.brain.sweepBrain(T0 + 3);
    expect(await s.brain.memoryView(pinned.id)).toMatchObject({ state: 'active' });
    // An Admin gives it to Eve.
    expect(await s.brain.assignMemory(pinned.id, eve.id, T0 + 4)).toMatchObject({ ownerId: eve.id, pinMessage: 'cnv_m1' });
    expect(await s.brain.assignMemory(pinned.id, eve.id, T0 + 5)).toMatchObject({ ownerId: eve.id });
    await expect(s.brain.assignMemory(plain.id, eve.id, T0 + 5)).rejects.toMatchObject({ code: 'not-found' });
    await expect(s.brain.assignMemory(pinned.id, 0, T0 + 5)).rejects.toMatchObject({ code: 'invalid' });
    const p = await s.projects.create('alpha', T0);
    const pm = await s.brain.createMemory({ kind: 'project', projectId: p.id, content: text({ type: 'project' }), author: AGENT }, T0);
    await expect(s.brain.assignMemory(pm.id, eve.id, T0 + 5)).rejects.toMatchObject({ code: 'invalid' });
    // One of Eve's own waits through her purge too, and goes with the next one once it is unpinned.
    const second = await fromPin(s, eve.id, 'cnv_m2');
    await s.people.deleteMany([eve.id], T0 + 6);
    expect(await s.brain.purgePerson(eve.id, T0 + 7)).toBe(0);
    await s.brain.unpinMemory(second.id, 'cnv_m2', T0 + 8);
    expect(await s.brain.purgePerson(eve.id, T0 + 9)).toBe(1);
    expect(await s.brain.memoryView(second.id)).toMatchObject({ state: 'deleted' });
    expect(await s.brain.memoryView(pinned.id)).toMatchObject({ state: 'active', ownerId: eve.id });
  });

  onEachAdapter(o, 'a memory pinned in a Direct Message is read by its members in the console only, and the sharing ends with the pin (#1515)', async (s) => {
    const ed = await person(s, 'ed');
    const eve = await person(s, 'eve');
    const shared = await fromPin(s, ed.id, 'cnv_m1', 'convo:cnv_1');
    await fromPin(s, ed.id, 'cnv_m2');
    const eveConsole: BrainReader = { personId: eve.id, projectId: null, memberOf: [], console: true, sharedThreads: ['convo:cnv_1'] };
    const eveAgent: BrainReader = { personId: eve.id, projectId: null, memberOf: [], sharedThreads: ['convo:cnv_1'] };
    const listed = async (r: BrainReader) => (await s.brain.listReadable(r, { sort: 'changed' })).rows.map((m) => m.id);
    expect(await listed(eveConsole)).toEqual([shared.id]);
    expect(await listed({ ...eveConsole, sharedThreads: [] })).toEqual([]);
    expect(await listed(eveAgent)).toEqual([]);
    expect((await s.brain.readableSummaries(eveConsole, [shared.id])).map((m) => m.id)).toEqual([shared.id]);
    expect(await s.brain.readableSummaries(eveAgent, [shared.id])).toEqual([]);
    // Ed unpins it: it is his alone again.
    await s.brain.unpinMemory(shared.id, 'cnv_m1', T0 + 1);
    expect(await listed(eveConsole)).toEqual([]);
    expect((await listed({ personId: ed.id, projectId: null, memberOf: [], console: true })).length).toBe(2);
  });
}
