// The differential and visibility cases of Chat's search (#1036, board D8 to D17, P1, Q7). The same fixtures are written through every adapter, the index is read from each store, and the same searches must
// find the same messages in the same order, with the same totals; no adapter is the reference for another (`sameOnAll`). The search is one engine over the stores' own reads, so a difference is a store that answered
// differently. What a search must find is also stated in itself: who may read what (a person who left a group channel, an archived and an unarchived channel, an Admin who is not a member with and without picking
// the channel, a deleted Direct Message, a revoked person), and that nothing a reader cannot read moves a figure they are shown (P1).
// It runs from `storage/contract.ts`, over every registered adapter.
import { expect, it } from 'vitest';
import { sameOnAll, type Openers, type Scenario } from '../storage/contractSame.js';
import { setUp } from '../storage/contractPeers.js';
import { personKeyOf, type MessageRow } from '../fleet/peerTypes.js';
import type { ChannelPostInput, ConversationMemberInput, Storage } from '../storage/types.js';
import { ChatSearch, watchChatStore, watchPeerStore, type ChatSearchOutcome, type ChatSearchReader, type ChatSearchRequest } from './chatSearch.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;

/** What a result says, the same on every adapter: the texts in order (a pinned one marked `*`) and the total, or the refusal's code. */
const brief = (o: ChatSearchOutcome): { total: number; texts: string[] } | { refused: string } =>
  o.ok ? { total: o.page.total, texts: o.page.items.map((i) => `${i.pinned ? '*' : ''}${i.text}`) } : { refused: o.code };

const scenario: Scenario = async (s: Storage, rec) => {
  const clock = { now: T0 };
  const raw = s.chat({ now: () => clock.now });
  const ed = (await s.people.createPerson('ed', [], T0)).person;
  const eve = (await s.people.createPerson('eve', [], T0)).person;
  const ann = (await s.people.createPerson('ann', [], T0)).person;
  const crew = await s.people.createGroup('crew', T0);
  const ops = await s.people.createGroup('ops', T0);
  for (const [p, g] of [[ed, crew], [eve, crew], [ann, ops], [eve, ops]] as const) await s.people.addToGroup(p.id, g.id, T0);
  const { peers } = await setUp(s, clock, { ed: ed.id, eve: eve.id });
  const search = new ChatSearch({ chat: raw, direct: peers.messages, people: s.people });
  const chat = watchChatStore(raw, search);
  const direct = watchPeerStore(peers, search).messages;

  const said = (p: { id: number; name: string }, text: string, over: Partial<ChannelPostInput> = {}): ChannelPostInput => ({ authorKind: 'person', authorRef: p.name, authorName: p.name, authorId: p.id, text, ...over });
  const tick = (): number => (clock.now += 1000);
  const asEd: ChatSearchReader = { personId: ed.id, admin: false };
  const asEve: ChatSearchReader = { personId: eve.id, admin: false };
  const asAnn: ChatSearchReader = { personId: ann.id, admin: false };
  const edAdmin: ChatSearchReader = { personId: ed.id, admin: true };
  const secret: ChatSearchReader = { personId: null, admin: true };
  const q = (query: string, over: Partial<ChatSearchRequest> = {}): ChatSearchRequest => ({ query, ...over });
  const run = async (label: string, o: Promise<ChatSearchOutcome>): Promise<unknown> => rec(label, o.then(brief));

  // General and a public channel.
  await chat.channels.create({ name: 'release', createdBy: 'ed', createdById: ed.id }, T0);
  // Every message is written at a time of its own (T0 + 1s, + 2s, ...), so the order is the same on every adapter without a tie on a generated id.
  tick();
  const incident = await chat.public.post('general', said(ed, 'Incident at 03:00, see #1521'));
  tick();
  await chat.public.post('general', said(eve, 'the incident is over'));
  tick();
  await chat.public.post('general', said(eve, 'Incident review on Friday'));
  tick();
  await chat.public.post('release', said(ed, 'release notes for the incident', { milestone: 'v1.8' }));
  tick();
  await chat.public.post('release', { authorKind: 'orchestrator', authorRef: 'sa', authorName: 'alpha', text: 'built v1.8.2 for the incident fix' });
  // A group channel Ed is in, and one he is not.
  tick();
  await chat.groupChannels.post(crew.id, said(eve, 'crew incident: the database'));
  tick();
  await chat.groupChannels.post(ops.id, said(ann, 'ops incident: the disks'));
  // Conversations, My group and a Direct Message.
  const member = (p: { id: number; name: string }): ConversationMemberInput => ({ kind: 'person', ref: String(p.id), name: p.name });
  const edEve = (await chat.conversations.open({ members: [member(ed), member(eve)], createdBy: ed.id }, tick())).conversation;
  await chat.conversations.post(edEve.id, { authorKind: 'person', authorRef: String(ed.id), authorName: 'ed', authorId: ed.id, text: 'between us: the incident budget' }, tick());
  tick();
  await chat.group.post({ ownerId: ed.id }, said(ed, 'my group: incident notes for alpha'));
  tick();
  const dm = (await direct.sendFromPerson({ ownerId: ed.id, person: 'ed', toSession: 'sb', text: 'direct: incident handover', authorId: ed.id })) as MessageRow;
  await rec('the Direct Message was sent', typeof dm.id);

  search.start();
  // D8: each audience finds its own, and nothing of another.
  await run('Ed searches the public channels', search.searchPublic(asEd, q('incident')));
  await run('Ed searches his group channels', search.searchGroupChannels(asEd, q('incident')));
  await run('Ed searches his conversations', search.searchConversations(asEd, q('incident')));
  await run('Ed searches his Direct Messages', search.searchDirect(asEd, q('incident')));
  await run('Ed searches My group', search.searchMyGroup(asEd, q('incident')));
  await run('Eve searches her Direct Messages', search.searchDirect(asEve, q('incident')));
  await run('Eve searches My group', search.searchMyGroup(asEve, q('incident')));
  // Pinned first, then the newest (the pin is looked up at query time).
  await raw.pins.pin('public', incident.id, { id: ed.id, name: 'ed' }, tick());
  await run('a pinned message comes first', search.searchPublic(asEd, q('incident')));
  // Paged, with the total over every page.
  await run('page 1 of 2', search.searchPublic(asEd, q('incident', { limit: 3 })));
  await run('page 2 of 2', search.searchPublic(asEd, q('incident', { offset: 3, limit: 3 })));
  // Filters: one conversation by thread, an author by id, dates, an issue and a milestone.
  await run('one public channel', search.searchPublic(asEd, q('incident', { conversation: 'public:release' })));
  await run('one group channel by id', search.searchGroupChannels(asEve, q('incident', { conversation: `gch:${ops.id}` })));
  await run('a group channel the reader is not in, by id', search.searchGroupChannels(asEd, q('incident', { conversation: `gch:${ops.id}` })));
  await run('a person by id', search.searchPublic(asEd, q('', { author: { kind: 'person', id: eve.id } })));
  await run('an agent by session id', search.searchPublic(asEd, q('', { author: { kind: 'agent', sessionId: 'sa' } })));
  await run('From and To', search.searchPublic(asEd, q('incident', { from: T0 + 2000, to: T0 + 3000 })));
  await run('an issue from the text', search.searchPublic(asEd, q('', { issue: '#1521' })));
  await run('a milestone from the field and from a patch release', search.searchPublic(asEd, q('', { milestone: 'v1.8' })));
  await run('nothing asked', search.searchPublic(asEd, q('  ')));
  await run('a conversation of another audience', search.searchPublic(asEd, q('incident', { conversation: `gch:${crew.id}` })));
  await run('the admin secret', search.searchPublic(secret, q('incident')));

  // A write is found as soon as it is done; an edit replaces the old words, and a delete takes it out.
  const late = await chat.public.post('general', said(ed, 'a zebra crossed the incident'));
  await run('a new post is found', search.searchPublic(asEd, q('zebra')));
  await chat.public.editMessage('general', late.id, { author: ed.id, text: 'a giraffe crossed', now: tick() });
  await run('an edit drops the old words', search.searchPublic(asEd, q('zebra')));
  await run('an edit is found by its new words', search.searchPublic(asEd, q('giraffe')));
  await chat.public.deleteMessage('general', late.id, { author: ed.id, now: tick() });
  await run('a deleted message is not found', search.searchPublic(asEd, q('giraffe')));

  // P1: a conversation Ed cannot read changes nothing Ed is told.
  const edParts = ['public', 'public:release'];
  const before = { total: brief(await search.searchPublic(asEd, q('incident'))), stats: search.index.stats(edParts), convo: brief(await search.searchConversations(asEd, q('incident'))) };
  const eveAnn = (await chat.conversations.open({ members: [member(eve), member(ann)], createdBy: eve.id }, tick())).conversation;
  for (let i = 0; i < 20; i++) await chat.conversations.post(eveAnn.id, { authorKind: 'person', authorRef: String(eve.id), authorName: 'eve', authorId: eve.id, text: `incident ${i} between eve and ann` }, tick());
  await run('Eve finds her conversation with Ann', search.searchConversations(asEve, q('incident')));
  const after = { total: brief(await search.searchPublic(asEd, q('incident'))), stats: search.index.stats(edParts), convo: brief(await search.searchConversations(asEd, q('incident'))) };
  await rec('Ed\'s figures before and after a conversation he cannot read', [before, after]);

  // D9: a person who left a group channel finds nothing of it, at once.
  await run('Eve searches crew while a member', search.searchGroupChannels(asEve, q('database')));
  await s.people.removeFromGroup(eve.id, crew.id, tick());
  await run('Eve searches crew after she left', search.searchGroupChannels(asEve, q('database')));
  await run('Eve names crew after she left', search.searchGroupChannels(asEve, q('database', { conversation: `gch:${crew.id}` })));
  // D10, D17: an archived channel is not searched, and an unarchived one comes back.
  await s.people.addToGroup(eve.id, crew.id, tick());
  await s.people.deleteGroup(crew.id, tick());
  await run('Ed searches an archived channel', search.searchGroupChannels(asEd, q('database')));
  await s.people.unarchiveGroup(crew.id, tick());
  await run('Ed searches the unarchived channel', search.searchGroupChannels(asEd, q('database')));
  // D14, D16: an Admin who is not a member searches only the channels they picked; the admin secret and a person who is not an Admin are refused.
  await run('an Admin who picked nothing', search.searchGroupChannels(edAdmin, q('disks')));
  await run('an Admin who picked ops', search.searchGroupChannels(edAdmin, q('disks'), { pickedByAdmin: [ops.id] }));
  await run('an Admin who picked crew only', search.searchGroupChannels(edAdmin, q('disks'), { pickedByAdmin: [crew.id] }));
  await run('a person who is not an Admin picks ops', search.searchGroupChannels(asEd, q('disks'), { pickedByAdmin: [ops.id] }));
  await run('the admin secret picks ops', search.searchGroupChannels(secret, q('disks'), { pickedByAdmin: [ops.id] }));
  await s.people.deleteGroup(ops.id, tick());
  await run('an Admin who picked an archived channel', search.searchGroupChannels(edAdmin, q('disks'), { pickedByAdmin: [ops.id] }));
  await run('Ann searches her archived channel', search.searchGroupChannels(asAnn, q('disks')));

  // D12: a deleted Direct Message leaves the search.
  await direct.deleteConversation(ed.id, personKeyOf(ed.id), 'sb');
  await run('Ed searches a deleted Direct Message', search.searchDirect(asEd, q('handover')));
  // Remove all messages, a removed channel and the retention sweep.
  await chat.group.clear({ ownerId: ed.id });
  await run('My group after Remove all messages', search.searchMyGroup(asEd, q('incident')));
  await chat.channels.remove('release');
  await run('a removed channel', search.searchPublic(asEd, q('notes')));
  clock.now += 200 * DAY;
  await chat.public.purge(clock.now - 90 * DAY);
  await run('after the retention sweep, the pinned message stays', search.searchPublic(asEd, q('incident')));
  // A write the search was not told of is found by the check, and the page's own check never shows a message that is gone.
  await raw.public.post('general', said(ed, 'quietly written incident'));
  await run('a write the search was not told of', search.searchPublic(asEd, q('quietly')));
  // The check finds the quiet write, the deleted Direct Message still held (its part was marked stale and never searched again) and the archived channel `ops`.
  await rec('the check puts it right', search.check().then((c) => ({ mismatched: c.mismatched, extra: c.extra, removed: c.removed })));
  await run('found after the check', search.searchPublic(asEd, q('quietly')));
  // D13: a hit the index holds wrongly (a message no store has) is never answered, and leaves the index.
  search.index.put({ id: 'pub_00000000_000000000000000000000000', part: 'public', rev: 1, at: clock.now, author: null, text: 'phantom incident', issues: [], milestones: [] });
  await run('a hit no store has', search.searchPublic(asEd, q('phantom')));
  await rec('the phantom left the index', search.index.revOf('pub_00000000_000000000000000000000000') === undefined);
  // D9: a revoked person is refused.
  await s.people.revoke(eve.id, tick());
  await run('a revoked person', search.searchPublic(asEve, q('incident')));
  search.stop();
};

/** Replies (#1608) are not on the pages of the main chat, so the index reads them through their threads: a reply written before the first search, and one written after it, are found in every audience. */
const threadScenario: Scenario = async (s: Storage, rec) => {
  const clock = { now: T0 };
  const raw = s.chat({ now: () => clock.now });
  const ed = (await s.people.createPerson('ed', [], T0)).person;
  const eve = (await s.people.createPerson('eve', [], T0)).person;
  const crew = await s.people.createGroup('crew', T0);
  for (const p of [ed, eve]) await s.people.addToGroup(p.id, crew.id, T0);
  const { peers } = await setUp(s, clock, { ed: ed.id, eve: eve.id });
  const search = new ChatSearch({ chat: raw, direct: peers.messages, people: s.people });
  const chat = watchChatStore(raw, search);
  const direct = watchPeerStore(peers, search).messages;
  const said = (text: string, over: Partial<ChannelPostInput> = {}): ChannelPostInput => ({ authorKind: 'person', authorRef: 'ed', authorName: 'ed', authorId: ed.id, text, ...over });
  const asEd: ChatSearchReader = { personId: ed.id, admin: false };
  const tick = (): number => (clock.now += 1000);
  const run = async (label: string, o: Promise<ChatSearchOutcome>): Promise<unknown> => rec(label, o.then(brief));
  const member = (p: { id: number; name: string }): ConversationMemberInput => ({ kind: 'person', ref: String(p.id), name: p.name });

  tick();
  const general = await chat.public.post('general', said('planning the release'));
  await chat.public.post('general', said('zebra in the general thread', { threadOf: general.id }));
  const mine = await chat.group.post({ ownerId: ed.id }, said('my group planning'));
  await chat.group.post({ ownerId: ed.id }, said('zebra in my group thread', { threadOf: mine.id }));
  const gch = (await chat.groupChannels.post(crew.id, said('crew planning')))!;
  await chat.groupChannels.post(crew.id, said('zebra in the crew thread', { threadOf: gch.id }));
  const convo = (await chat.conversations.open({ members: [member(ed), member(eve)], createdBy: ed.id }, tick())).conversation;
  const root = (await chat.conversations.post(convo.id, { authorKind: 'person', authorRef: String(ed.id), authorName: 'ed', authorId: ed.id, text: 'conversation planning' }, tick()))!;
  await chat.conversations.post(convo.id, { authorKind: 'person', authorRef: String(ed.id), authorName: 'ed', authorId: ed.id, text: 'zebra in the conversation thread', threadOf: root.id }, tick());
  const dm = (await direct.sendFromPerson({ ownerId: ed.id, person: 'ed', toSession: 'sb', text: 'direct planning', authorId: ed.id })) as MessageRow;
  await direct.sendFromPerson({ ownerId: ed.id, person: 'ed', toSession: 'sb', text: 'zebra in the direct thread', authorId: ed.id, threadOf: dm.id });
  // The first search of each audience reads the index from the stores.
  await run('replies found in General', search.searchPublic(asEd, { query: 'zebra' }));
  await run('replies found in My group', search.searchMyGroup(asEd, { query: 'zebra' }));
  await run('replies found in a group channel', search.searchGroupChannels(asEd, { query: 'zebra' }));
  await run('replies found in a conversation', search.searchConversations(asEd, { query: 'zebra' }));
  await run('replies found in a Direct Message', search.searchDirect(asEd, { query: 'zebra' }));
  // A reply written once the index is held is found too, and one deleted leaves it.
  tick();
  const late = await chat.public.post('general', said('giraffe in the general thread', { threadOf: general.id }));
  await run('a new reply is found', search.searchPublic(asEd, { query: 'giraffe' }));
  await chat.public.deleteMessage('general', late.id, { author: ed.id, now: tick() });
  await run('a deleted reply is not found', search.searchPublic(asEd, { query: 'giraffe' }));
  await chat.public.purge(clock.now + DAY);
  await run('a swept thread is not found', search.searchPublic(asEd, { query: 'zebra' }));
  search.stop();
};

export function chatSearchCases(o: Openers): void {
  it('chat search: finds a reply of a thread in every audience, whether it was written before the first search or after it (#1608)', async () => {
    const t = await sameOnAll(o, threadScenario);
    expect(t.get('replies found in General')).toEqual({ total: 1, texts: ['zebra in the general thread'] });
    expect(t.get('replies found in My group')).toEqual({ total: 1, texts: ['zebra in my group thread'] });
    expect(t.get('replies found in a group channel')).toEqual({ total: 1, texts: ['zebra in the crew thread'] });
    expect(t.get('replies found in a conversation')).toEqual({ total: 1, texts: ['zebra in the conversation thread'] });
    expect(t.get('replies found in a Direct Message')).toEqual({ total: 1, texts: ['zebra in the direct thread'] });
    expect(t.get('a new reply is found')).toEqual({ total: 1, texts: ['giraffe in the general thread'] });
    expect(t.get('a deleted reply is not found')).toEqual({ total: 0, texts: [] });
    expect(t.get('a swept thread is not found')).toEqual({ total: 0, texts: [] });
  });
  it('chat search: finds the same messages, in the same order, with the same totals and refusals, on every adapter, and only what the reader may read (#1036)', async () => {
    const t = await sameOnAll(o, scenario);
    const got = (label: string): unknown => t.get(label);
    expect(got('Ed searches the public channels')).toEqual({ total: 5, texts: ['built v1.8.2 for the incident fix', 'release notes for the incident', 'Incident review on Friday', 'the incident is over', 'Incident at 03:00, see #1521'] });
    expect(got('Ed searches his group channels')).toEqual({ total: 1, texts: ['crew incident: the database'] });
    expect(got('Ed searches his conversations')).toEqual({ total: 1, texts: ['between us: the incident budget'] });
    expect(got('Ed searches his Direct Messages')).toEqual({ total: 1, texts: ['direct: incident handover'] });
    expect(got('Ed searches My group')).toEqual({ total: 1, texts: ['my group: incident notes for alpha'] });
    expect(got('Eve searches her Direct Messages')).toEqual({ total: 0, texts: [] });
    expect(got('Eve searches My group')).toEqual({ total: 0, texts: [] });
    expect(got('a pinned message comes first')).toEqual({ total: 5, texts: ['*Incident at 03:00, see #1521', 'built v1.8.2 for the incident fix', 'release notes for the incident', 'Incident review on Friday', 'the incident is over'] });
    expect(got('page 1 of 2')).toEqual({ total: 5, texts: ['*Incident at 03:00, see #1521', 'built v1.8.2 for the incident fix', 'release notes for the incident'] });
    expect(got('page 2 of 2')).toEqual({ total: 5, texts: ['Incident review on Friday', 'the incident is over'] });
    expect(got('one public channel')).toEqual({ total: 2, texts: ['built v1.8.2 for the incident fix', 'release notes for the incident'] });
    expect(got('one group channel by id')).toEqual({ total: 1, texts: ['ops incident: the disks'] });
    expect(got('a group channel the reader is not in, by id')).toEqual({ total: 0, texts: [] });
    expect(got('a person by id')).toEqual({ total: 2, texts: ['Incident review on Friday', 'the incident is over'] });
    expect(got('an agent by session id')).toEqual({ total: 1, texts: ['built v1.8.2 for the incident fix'] });
    expect(got('From and To')).toEqual({ total: 2, texts: ['Incident review on Friday', 'the incident is over'] });
    expect(got('an issue from the text')).toEqual({ total: 1, texts: ['*Incident at 03:00, see #1521'] });
    expect(got('a milestone from the field and from a patch release')).toEqual({ total: 2, texts: ['built v1.8.2 for the incident fix', 'release notes for the incident'] });
    expect(got('nothing asked')).toEqual({ total: 0, texts: [] });
    expect(got('a conversation of another audience')).toEqual({ refused: 'invalid' });
    expect(got('the admin secret')).toEqual({ refused: 'needs-person' });
    expect(got('a new post is found')).toEqual({ total: 1, texts: ['a zebra crossed the incident'] });
    expect(got('an edit drops the old words')).toEqual({ total: 0, texts: [] });
    expect(got('an edit is found by its new words')).toEqual({ total: 1, texts: ['a giraffe crossed'] });
    expect(got('a deleted message is not found')).toEqual({ total: 0, texts: [] });
    expect((got('Eve finds her conversation with Ann') as { total: number }).total).toBe(21);
    const [before, after] = got('Ed\'s figures before and after a conversation he cannot read') as unknown[];
    expect(after).toEqual(before);
    expect(got('Eve searches crew while a member')).toEqual({ total: 1, texts: ['crew incident: the database'] });
    expect(got('Eve searches crew after she left')).toEqual({ total: 0, texts: [] });
    expect(got('Eve names crew after she left')).toEqual({ total: 0, texts: [] });
    expect(got('Ed searches an archived channel')).toEqual({ total: 0, texts: [] });
    expect(got('Ed searches the unarchived channel')).toEqual({ total: 1, texts: ['crew incident: the database'] });
    expect(got('an Admin who picked nothing')).toEqual({ total: 0, texts: [] });
    expect(got('an Admin who picked ops')).toEqual({ total: 1, texts: ['ops incident: the disks'] });
    expect(got('an Admin who picked crew only')).toEqual({ total: 0, texts: [] });
    expect(got('a person who is not an Admin picks ops')).toEqual({ refused: 'not-admin' });
    expect(got('the admin secret picks ops')).toEqual({ refused: 'needs-named-admin' });
    expect(got('an Admin who picked an archived channel')).toEqual({ total: 0, texts: [] });
    expect(got('Ann searches her archived channel')).toEqual({ total: 0, texts: [] });
    expect(got('Ed searches a deleted Direct Message')).toEqual({ total: 0, texts: [] });
    expect(got('My group after Remove all messages')).toEqual({ total: 0, texts: [] });
    expect(got('a removed channel')).toEqual({ total: 0, texts: [] });
    expect(got('after the retention sweep, the pinned message stays')).toEqual({ total: 1, texts: ['*Incident at 03:00, see #1521'] });
    expect(got('a write the search was not told of')).toEqual({ total: 0, texts: [] });
    expect(got('the check puts it right')).toEqual({ mismatched: 1, extra: 1, removed: 1 });
    expect(got('found after the check')).toEqual({ total: 1, texts: ['quietly written incident'] });
    expect(got('a hit no store has')).toEqual({ total: 0, texts: [] });
    expect(got('the phantom left the index')).toBe(true);
    expect(got('a revoked person')).toEqual({ refused: 'not-allowed' });
  });
}
