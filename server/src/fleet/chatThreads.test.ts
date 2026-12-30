// Threads in Chat (#1608): the replies to one message on every audience (General and the public channels, My group, a group channel, a conversation of people and agents, a Direct Message).
// A reply names its root with `threadOf`, stays out of the main chat, is counted on its root, is read through a thread route that is exactly as visible as the messages route of its place, and
// when an Admin reads a person's content there the person is told in the console and in the reporter. These cases hold each of those on each audience.
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standIn } from './testCertificates.js';
import { createLogger } from '../logging/logger.js';
import { createAdminRouter } from '../admin/adminRouter.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import type { Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { ACTIVITY_FEED, PEER_MESSAGING, RESPOND } from '../storage/features.js';
import { chatFrame, excerptOf, groupsThatFit, rootOf, threadedText, withReplies } from './chatThreads.js';
import type { ChannelMessage } from '../storage/types.js';

const SECRET = 'admin-secret-for-the-thread-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
const HOUR = 3_600_000;
const PRIVATE = 'the private words of the thread';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup() {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  const people = storage.people;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const logger = createLogger({ format: 'json', level: 'debug', write: () => {} });
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters: storage.reporters, peers: fleet.peers, chat: fleet.chat.settings, features: fleet.features, lockout, respondBridge, now, log: () => {} }));
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  await fleet.features.setFeature(RESPOND, true);
  await fleet.features.setFeature(ACTIVITY_FEED, true);
  return { app, fleet, storage, people, tick: (ms: number) => (clock += ms), now };
}
type S = Awaited<ReturnType<typeof setup>>;
type B = ReturnType<typeof request.agent>;

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
function report(userName: string, sid: string, name: string, machine: { name: string; id: string }): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'running', waitReason: null, peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] } };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  r.adminNotices = true;
  return r;
}
async function signedIn(s: S, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}

/** The group `crew` with Ed, Alex and Sam in it, and Mia and the Admin Root outside it. Ed has two agents, `dev` and `tester`, and Alex one; each person with a session is signed in. */
async function world() {
  const s = await setup();
  const crew = await s.people.createGroup('crew');
  const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
  const ed = await s.people.createPerson('Ed', [crew.id]);
  const alex = await s.people.createPerson('Alex', [crew.id]);
  const sam = await s.people.createPerson('Sam', [crew.id]);
  const mia = await s.people.createPerson('Mia');
  const root = await s.people.createPerson('Root', admins.id);
  const send = (token: string, r: Report) => request(s.app).post('/api/fleet/report').set('X-Podium-Token', token).send(r);
  const sessions = {
    dev: () => send(ed.token, report('Ed', 'sess-dev', 'dev', { name: 'ed-mbp', id: 'macmacmac001' })),
    tester: () => send(ed.token, report('Ed', 'sess-tester', 'Tester', { name: 'ci-runner-01', id: 'lnxlnxlnx001' })),
    alex: () => send(alex.token, report('Alex', 'sess-alex', 'review', { name: 'alex-box', id: 'alxalxalx001' })),
  };
  for (const r of Object.values(sessions)) expect((await r()).status).toBe(200);
  const b = {
    ed: await signedIn(s, 'Ed', ed.token),
    alex: await signedIn(s, 'Alex', alex.token),
    sam: await signedIn(s, 'Sam', sam.token),
    mia: await signedIn(s, 'Mia', mia.token),
    root: await signedIn(s, 'Root', root.token),
    secret: await signedIn(s, 'Admin', SECRET),
  };
  return { ...s, crew, ed, alex, sam, mia, root, sessions, b, gch: `${CH}/group-channels/${crew.id}` };
}
type W = Awaited<ReturnType<typeof world>>;

const say = (b: B, channel: string, text: string, extra: Record<string, unknown> = {}) => b.post(`${CH}/channels/${channel}/messages`).set(H).send({ text, ...extra });
const readChannel = (b: B, channel: string, q = '') => b.get(`${CH}/channels/${channel}/messages${q}`);
const threadOfChannel = (b: B, channel: string, root: string, q = '') => b.get(`${CH}/channels/${channel}/messages/${root}/thread${q}`);
const notices = async (r: Promise<{ body: { adminNotices?: { text: string }[] } }>) => ((await r).body.adminNotices ?? []).map((n) => n.text);
const deliveries = async (r: Promise<{ body: { deliveries?: { text?: string }[] } }>) => ((await r).body.deliveries ?? []).map((d) => d.text ?? '');
const logRows = async (w: W) => (await w.people.listLog({ page: 1, pageSize: 200 })).rows;
const agentRead = (w: W, q = '') => request(w.app).get(`/api/fleet/sessions/sess-dev/chat/channels/general/messages${q}`).set('X-Podium-Token', w.ed.token);

describe('the words a reply is handed with', () => {
  it('names the thread and quotes the root cut to a sensible length, and leaves a main message as it was', () => {
    expect(chatFrame('General', 'Alex', 'hi', null)).toBe('From Podium Chat, General, Alex wrote:\nhi');
    const root = { authorName: 'Ed', text: 'x'.repeat(500), deletedAt: null };
    const framed = chatFrame('General', 'Alex', 'hi', root);
    expect(framed).toContain("in a thread on Ed's message");
    expect(framed.length).toBeLessThan(450);
    expect(framed).toContain('(cut)');
    expect(excerptOf({ authorName: 'Ed', text: 'gone', deletedAt: 1 })).toBe('(deleted)');
    expect(threadedText('hello', null)).toBe('hello');
    expect(threadedText('hello', root).endsWith(':\nhello')).toBe(true);
  });

  it('reads a thread id that is a short string, or none, and refuses anything else with a stable code', () => {
    expect(rootOf({})).toEqual({ root: null });
    expect(rootOf({ threadOf: 'abc' })).toEqual({ root: 'abc' });
    expect(rootOf({ threadOf: 7 })).toMatchObject({ ok: false, status: 400, code: 'invalid-thread' });
    expect(rootOf({ threadOf: 'x'.repeat(65) })).toMatchObject({ code: 'invalid-thread' });
  });

  it('puts the replies after each root and counts a root with them as one when it cuts a read', async () => {
    const m = (id: string, text: string, threadOf: string | null = null) => ({ id, text, threadOf }) as unknown as ChannelMessage;
    const roots = [m('a', 'x'.repeat(100)), m('b', 'y'.repeat(100))];
    const groups = await withReplies(roots, { counts: async () => ({ b: { count: 1, lastAt: 1 } }), replies: async (r) => [m('r1', 'z'.repeat(100), r)] });
    expect(groups.map((g) => g.map((x) => x.id))).toEqual([['a'], ['b', 'r1']]);
    expect(groupsThatFit(groups, 350)).toBe(2);
    expect(groupsThatFit(groups, 250)).toBe(1);
    expect(groupsThatFit(groups, 150)).toBe(1);
    expect(groupsThatFit(groups, 1)).toBe(1);
  });
});

describe('a reply in General and in a public channel', () => {
  it('stays out of the main chat, is counted on its root, and is read through the thread route, newest page first (#1608)', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'build is red')).body.message;
    expect(root).toMatchObject({ threadOf: null, replyCount: 0, lastReplyAt: null });
    const r1 = await say(w.b.alex, 'general', 'looking', { threadOf: root.id });
    expect(r1.status).toBe(201);
    expect(r1.body.message).toMatchObject({ threadOf: root.id, replyCount: 0 });
    w.tick(1000);
    const r2 = (await say(w.b.ed, 'general', 'thanks', { threadOf: root.id })).body.message;
    const main = (await readChannel(w.b.ed, 'general')).body;
    expect(main.messages.map((m: { text: string }) => m.text)).toEqual(['build is red']);
    expect(main.total).toBe(1);
    expect(main.messages[0]).toMatchObject({ replyCount: 2, lastReplyAt: r2.createdAt, threadOf: null });
    const thread = (await threadOfChannel(w.b.sam, 'general', root.id)).body;
    expect(thread).toMatchObject({ ok: true, channel: 'general', older: null, total: 2 });
    expect(thread.root).toMatchObject({ id: root.id, text: 'build is red', replyCount: 2, threadOf: null });
    expect(thread.messages.map((m: { text: string }) => m.text)).toEqual(['looking', 'thanks']);
    // The newest page first, with the cursor of the page before it.
    const page = (await threadOfChannel(w.b.sam, 'general', root.id, '?limit=1')).body;
    expect(page.messages.map((m: { text: string }) => m.text)).toEqual(['thanks']);
    expect(page.older).not.toBeNull();
    const back = (await threadOfChannel(w.b.sam, 'general', root.id, `?limit=1&before=${encodeURIComponent(page.older)}`)).body;
    expect(back.messages.map((m: { text: string }) => m.text)).toEqual(['looking']);
    expect(back.older).toBeNull();
    expect((await threadOfChannel(w.b.sam, 'general', root.id, '?limit=0')).status).toBe(400);
    expect((await threadOfChannel(w.b.sam, 'general', root.id, '?before=nonsense')).status).toBe(400);
  });

  it('refuses a reply whose root is in another place, is itself a reply, or is not there, and a thread of a channel the reader cannot read', async () => {
    const w = await world();
    expect((await request(w.app).post(`${CH}/channels`).set(H)).status).toBe(403);
    expect((await w.b.ed.post(`${CH}/channels`).set(H).send({ name: 'ops' })).status).toBe(201);
    const general = (await say(w.b.ed, 'general', 'in general')).body.message;
    const ops = (await say(w.b.ed, 'ops', 'in ops')).body.message;
    const mine = (await say(w.b.ed, 'group', 'in my group')).body.message;
    const reply = (await say(w.b.alex, 'general', 'a reply', { threadOf: general.id })).body.message;
    const code = async (r: Promise<{ status: number; body: { code?: string } }>) => { const x = await r; return [x.status, x.body.code]; };
    // Another channel's message, My group's, a reply, an id nothing holds, and a thread id that is not an id.
    expect(await code(say(w.b.alex, 'general', 'x', { threadOf: ops.id }))).toEqual([404, 'thread-not-found']);
    expect(await code(say(w.b.alex, 'ops', 'x', { threadOf: general.id }))).toEqual([404, 'thread-not-found']);
    expect(await code(say(w.b.ed, 'general', 'x', { threadOf: mine.id }))).toEqual([404, 'thread-not-found']);
    expect(await code(say(w.b.ed, 'group', 'x', { threadOf: general.id }))).toEqual([404, 'thread-not-found']);
    expect(await code(say(w.b.alex, 'general', 'x', { threadOf: reply.id }))).toEqual([400, 'thread-of-reply']);
    expect(await code(say(w.b.alex, 'general', 'x', { threadOf: 'nothing-here' }))).toEqual([404, 'thread-not-found']);
    expect(await code(say(w.b.alex, 'general', 'x', { threadOf: 5 }))).toEqual([400, 'invalid-thread']);
    // Nothing was stored by any of them.
    expect((await threadOfChannel(w.b.sam, 'general', general.id)).body.total).toBe(1);
    // The thread of a message that is a reply, of another channel's message and of My group by another person, are refused as the channel itself would be.
    expect(await code(threadOfChannel(w.b.sam, 'general', reply.id))).toEqual([400, 'thread-of-reply']);
    expect(await code(threadOfChannel(w.b.sam, 'general', ops.id))).toEqual([404, 'thread-not-found']);
    expect((await threadOfChannel(w.b.alex, 'group', mine.id, '?owner=Ed')).status).toBe(403);
    expect((await threadOfChannel(w.b.sam, 'nosuchchannel', general.id)).status).toBe(404);
    expect((await request(w.app).get(`${CH}/channels/general/messages/${general.id}/thread`)).status).toBe(403);
  });

  it('screens a reply and counts its rate as a main message', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'root')).body.message;
    expect((await say(w.b.alex, 'general', '   ', { threadOf: root.id })).status).toBe(400);
    expect((await say(w.b.alex, 'general', 'x'.repeat((await w.fleet.chat.core.limits()).maxChars + 1), { threadOf: root.id })).status).toBe(422);
    const per = (await w.fleet.chat.core.limits()).perMinute;
    let last = 201;
    for (let i = 0; i <= per; i++) last = (await say(w.b.sam, 'general', `r${i}`, { threadOf: root.id })).status;
    expect(last).toBe(429);
  });

  it('makes the place unread for the others, and a mention only when the reply names someone', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'root')).body.message;
    const state = async (b: B) => (await b.get(CH)).body.channels[0];
    expect(await state(w.b.alex)).toMatchObject({ unread: 1, mentions: 0 });
    await w.b.alex.post(`${CH}/read`).set(H).send({ thread: 'public', upTo: null });
    await say(w.b.sam, 'general', 'no names here', { threadOf: root.id });
    expect(await state(w.b.alex)).toMatchObject({ unread: 1, mentions: 0 });
    expect(await state(w.b.ed)).toMatchObject({ unread: 1, mentions: 0 });
    await say(w.b.sam, 'general', 'over to you @Alex@console', { threadOf: root.id });
    expect(await state(w.b.alex)).toMatchObject({ unread: 2, mentions: 1 });
    expect(await state(w.b.ed)).toMatchObject({ unread: 2, mentions: 0 });
    // The writer's own reply counts for no one against them, and reading the place clears it as it does for the main chat.
    expect(await state(w.b.sam)).toMatchObject({ unread: 1, mentions: 0 });
    await w.b.alex.post(`${CH}/read`).set(H).send({ thread: 'public', upTo: null });
    expect(await state(w.b.alex)).toMatchObject({ unread: 0, mentions: 0 });
  });

  it('signals the reply on the same chat event as a main message, with no text and no new event', async () => {
    const w = await world();
    const seen: unknown[] = [];
    w.fleet.chat.core.host.signal = ((e: unknown) => void seen.push(e)) as typeof w.fleet.chat.core.host.signal;
    const root = (await say(w.b.ed, 'general', PRIVATE)).body.message;
    seen.length = 0;
    await say(w.b.alex, 'general', PRIVATE, { threadOf: root.id });
    expect(seen).toEqual([{ scope: 'public', rev: expect.any(Number) }]);
    expect(JSON.stringify(seen)).not.toContain(PRIVATE);
  });

  it('lets the author edit and delete a reply by its id through the message routes, and refuses to pin a reply on its own', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'root')).body.message;
    const reply = (await say(w.b.alex, 'general', 'first', { threadOf: root.id })).body.message;
    const edited = await w.b.alex.patch(`${CH}/channels/general/messages/${reply.id}`).set(H).send({ text: 'second' });
    expect(edited.status).toBe(200);
    expect(edited.body.message).toMatchObject({ text: 'second', threadOf: root.id });
    expect((await threadOfChannel(w.b.sam, 'general', root.id)).body.messages.map((m: { text: string }) => m.text)).toEqual(['second']);
    // A reply is not pinned on its own: its thread is pinned by its root.
    const refused = await w.b.alex.put(`${CH}/channels/general/messages/${reply.id}/pin`).set(H).send({ memory: 'me' });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('reply-not-pinnable');
    expect((await w.b.alex.get(`${CH}/channels/general/pins`)).body.total).toBe(0);
    const gone = await w.b.alex.delete(`${CH}/channels/general/messages/${reply.id}`).set(H).send({});
    expect(gone.body.message).toMatchObject({ text: '', threadOf: root.id, deletedAt: expect.any(Number) });
    expect((await readChannel(w.b.ed, 'general')).body.messages[0].replyCount).toBe(1);
  });

  it('carries the reply count on the root a pin holds, in the Pinned list and the strip', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'pin me')).body.message;
    await say(w.b.alex, 'general', 'a reply', { threadOf: root.id });
    const pinned = await w.b.ed.put(`${CH}/channels/general/messages/${root.id}/pin`).set(H).send({ memory: 'me' });
    expect(pinned.status).toBe(201);
    const list = (await w.b.sam.get(`${CH}/channels/general/pins`)).body;
    expect(list.items[0].message).toMatchObject({ id: root.id, replyCount: 1, threadOf: null });
    const strip = (await w.b.sam.get(`${CH}/channels/general/pins/strip`)).body;
    expect(strip.items[0].message).toMatchObject({ id: root.id, replyCount: 1 });
    expect((await readChannel(w.b.sam, 'general')).body.messages[0].pinned).not.toBeNull();
  });
});

describe('a reply in My group', () => {
  it('belongs to its person, and an Admin who is not them is refused a reply and answered the thread only with the group read (#1608)', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'group', 'my own root')).body.message;
    expect((await say(w.b.ed, 'group', 'my own reply', { threadOf: root.id })).status).toBe(201);
    expect((await say(w.b.secret, 'group', 'x', { owner: 'Ed', threadOf: root.id })).status).toBe(403);
    expect((await threadOfChannel(w.b.ed, 'group', root.id)).body.messages.map((m: { text: string }) => m.text)).toEqual(['my own reply']);
    // Another person is refused the thread of a group that is not theirs.
    expect((await threadOfChannel(w.b.alex, 'group', root.id, '?owner=Ed')).status).toBe(403);
    expect((await threadOfChannel(w.b.alex, 'group', root.id)).status).toBe(404);
  });

  it('tells every reporter session of the person when an Admin reads a thread of their group, once, and records it before answering', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'group', 'root of mine')).body.message;
    await say(w.b.ed, 'group', PRIVATE, { threadOf: root.id });
    expect(await notices(w.sessions.dev())).toEqual([]);
    const got = await threadOfChannel(w.b.secret, 'group', root.id, '?owner=Ed');
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string }) => m.text)).toEqual([PRIVATE]);
    // The record is there when the answer is, and never holds the words.
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Admin secret', kind: 'read' })]);
    expect(JSON.stringify(got.body.adminReads)).not.toContain(PRIVATE);
    expect(await notices(w.sessions.dev())).toEqual(['Admin secret (an Admin) is reading your Podium group.']);
    expect(await notices(w.sessions.tester())).toHaveLength(1);
    expect(await notices(w.sessions.alex())).toEqual([]);
    // A second read, and the person's own console, add no second record.
    await threadOfChannel(w.b.secret, 'group', root.id, '?owner=Ed');
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read')).toHaveLength(1);
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
    // The person reading their own thread tells no one and records nothing new.
    expect((await threadOfChannel(w.b.ed, 'group', root.id)).status).toBe(200);
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read')).toHaveLength(1);
  });

  it('refuses a thread read that is refused, and records nothing for it', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'group', 'root of mine')).body.message;
    expect((await threadOfChannel(w.b.secret, 'group', 'nothing-here', '?owner=Ed')).status).toBe(404);
    expect((await threadOfChannel(w.b.secret, 'group', root.id, '?owner=Ed&limit=0')).status).toBe(400);
    expect(await notices(w.sessions.dev())).toEqual([]);
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
  });

  it('tells an Admin\'s read of General\'s thread to no one, because General is public', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'public root')).body.message;
    await say(w.b.alex, 'general', 'public reply', { threadOf: root.id });
    expect((await threadOfChannel(w.b.secret, 'general', root.id)).status).toBe(200);
    expect(await notices(w.sessions.dev())).toEqual([]);
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
  });
});

describe('an @agent in a reply', () => {
  it('is delivered as a main-chat mention is, with the root named and quoted, and moves to working when taken', async () => {
    const w = await world();
    const root = (await say(w.b.alex, 'general', 'the nightly build is red on the debian runner')).body.message;
    const res = await say(w.b.ed, 'general', '@dev@ed-mbp can you look', { threadOf: root.id });
    expect(res.status).toBe(201);
    expect(res.body.message.mentions).toEqual([expect.objectContaining({ typed: 'dev@ed-mbp', sessionId: 'sess-dev', state: 'waiting' })]);
    const got = await deliveries(w.sessions.dev());
    expect(got).toHaveLength(1);
    expect(got[0]).toContain("in a thread on Alex's message \"the nightly build is red on the debian runner\"");
    expect(got[0]).toContain('can you look');
    expect(got[0]).toMatch(/Podium Chat.*General.*Ed/);
    // A main message to the same agent has no thread words, as before.
    await say(w.b.ed, 'general', '@dev@ed-mbp a plain one');
    const plain = await deliveries(w.sessions.dev());
    expect(plain.find((t) => t.includes('a plain one'))).not.toContain('in a thread');
  });

  it('is held while the channel is paused and handed over, with its thread, when it resumes', async () => {
    const w = await world();
    const root = (await say(w.b.alex, 'general', 'root words')).body.message;
    await w.b.ed.put(`${CH}/channels/general/pause`).set(H).send({ paused: true });
    const held = await say(w.b.ed, 'general', '@dev@ed-mbp held reply', { threadOf: root.id });
    expect(held.body.message.mentions[0]).toMatchObject({ state: 'held' });
    expect(await deliveries(w.sessions.dev())).toEqual([]);
    await w.b.ed.put(`${CH}/channels/general/pause`).set(H).send({ paused: false });
    const got = await deliveries(w.sessions.dev());
    expect(got[0]).toContain("in a thread on Alex's message \"root words\"");
    expect(got[0]).toContain('held reply');
  });
});

describe('an agent reads a channel with its replies', () => {
  it('returns each root with its replies right after it, oldest first, each marked with its root, inside the same limits', async () => {
    const w = await world();
    const first = (await say(w.b.alex, 'general', 'first root')).body.message;
    w.tick(1000);
    await say(w.b.alex, 'general', 'reply one', { threadOf: first.id });
    w.tick(1000);
    const second = (await say(w.b.alex, 'general', 'second root')).body.message;
    w.tick(1000);
    await say(w.b.sam, 'general', 'reply two', { threadOf: first.id });
    // Not called in yet: a read is refused as before.
    expect((await agentRead(w)).status).toBe(403);
    w.tick(1000);
    await say(w.b.ed, 'general', '@dev@ed-mbp you there');
    const got = await agentRead(w);
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string; threadOf: string | null }) => [m.text, m.threadOf])).toEqual([
      ['first root', null], ['reply one', first.id], ['reply two', first.id], ['second root', null], ['@dev@ed-mbp you there', null],
    ]);
    expect(second.id).toBeDefined();
    // The hour's window is the same for a reply: one older than an hour is not read, and neither is a root older than the page.
    w.tick(HOUR + 1000);
    expect((await agentRead(w)).status).toBe(403);
  });

  it('is called in by a mention in a reply, as by one in the main chat, and cuts a long read by the root with its replies', async () => {
    const w = await world();
    const root = (await say(w.b.alex, 'general', 'a root nobody mentioned')).body.message;
    expect((await agentRead(w)).status).toBe(403);
    await say(w.b.ed, 'general', '@dev@ed-mbp in the thread', { threadOf: root.id });
    const called = await agentRead(w);
    expect(called.status).toBe(200);
    expect(called.body.messages.map((m: { threadOf: string | null }) => m.threadOf)).toEqual([null, root.id]);
    // A long thread: the read keeps the newest roots that fit in the cap, with all their replies, and gives the cursor for the rest.
    const big = 'w'.repeat(1900);
    for (let i = 0; i < 6; i++) {
      w.tick(2000);
      const r = (await say(w.b.alex, 'general', `${i} ${big}`)).body.message;
      for (let j = 0; j < 3; j++) await say(w.b.sam, 'general', `${i}.${j} ${big}`, { threadOf: r.id });
      w.tick(70_000);
    }
    const capped = await agentRead(w);
    const length = capped.body.messages.reduce((n: number, m: { text: string }) => n + m.text.length, 0);
    expect(length).toBeLessThanOrEqual(30_000 + 4 * 1910);
    expect(capped.body.messages.length).toBeLessThan(25);
    expect(capped.body.older).not.toBeNull();
    // Each reply follows its own root in what is kept.
    const kept = capped.body.messages as { text: string; threadOf: string | null; id: string }[];
    for (const [i, m] of kept.entries()) if (m.threadOf !== null) expect(kept.slice(0, i).some((x) => x.id === m.threadOf)).toBe(true);
    // The page before it, by its cursor, is another set of roots with theirs.
    const before = await agentRead(w, `?before=${encodeURIComponent(capped.body.older)}`);
    expect(before.status).toBe(200);
    expect(before.body.messages[0].id).not.toBe(kept[0]!.id);
  });
});

describe('a reply in a group channel', () => {
  const post = (b: B, w: W, text: string, extra: Record<string, unknown> = {}) => b.post(`${w.gch}/messages`).set(H).send({ text, ...extra });

  it('is a member\'s, stays out of the page, and is read through the thread route with its count on its root', async () => {
    const w = await world();
    const root = (await post(w.b.ed, w, 'crew root')).body.message;
    expect((await post(w.b.alex, w, 'crew reply', { threadOf: root.id })).status).toBe(201);
    const page = (await w.b.sam.get(`${w.gch}/messages`)).body;
    const messages = page.items.filter((i: { kind: string }) => i.kind === 'message').map((i: { message: { text: string; replyCount: number; threadOf: string | null } }) => i.message);
    expect(messages.map((m: { text: string }) => m.text)).toEqual(['crew root']);
    expect(messages[0]).toMatchObject({ replyCount: 1, threadOf: null });
    const thread = (await w.b.sam.get(`${w.gch}/messages/${root.id}/thread`)).body;
    expect(thread).toMatchObject({ ok: true, channel: `gch:${w.crew.id}`, total: 1, older: null });
    expect(thread.root).toMatchObject({ id: root.id, replyCount: 1 });
    expect(thread.messages.map((m: { text: string }) => m.text)).toEqual(['crew reply']);
    const reply = thread.messages[0];
    expect((await post(w.b.ed, w, 'x', { threadOf: reply.id })).body.code).toBe('thread-of-reply');
    expect((await post(w.b.ed, w, 'x', { threadOf: 'nothing' })).body.code).toBe('thread-not-found');
  });

  it('refuses a reply to a message of another channel and a thread of one, and a reader who is not a member', async () => {
    const w = await world();
    const root = (await post(w.b.ed, w, 'crew root')).body.message;
    const general = (await say(w.b.ed, 'general', 'general root')).body.message;
    expect((await post(w.b.ed, w, 'x', { threadOf: general.id })).body.code).toBe('thread-not-found');
    expect((await say(w.b.ed, 'general', 'x', { threadOf: root.id })).body.code).toBe('thread-not-found');
    expect((await w.b.ed.get(`${w.gch}/messages/${general.id}/thread`)).body.code).toBe('thread-not-found');
  });

  it("answers an Admin who is not a member, the admin secret and a stranger with no such conversation on a group channel's thread", async () => {
    const w = await world();
    const root = (await post(w.b.ed, w, 'crew root')).body.message;
    await post(w.b.ed, w, PRIVATE, { threadOf: root.id });
    const url = `${w.gch}/messages/${root.id}/thread`;
    for (const b of [w.b.root, w.b.secret, w.b.mia]) {
      const out = await b.get(url);
      expect(out.status).toBe(404);
      expect(JSON.stringify(out.body)).not.toContain(PRIVATE);
    }
    expect((await post(w.b.root, w, 'x', { threadOf: root.id })).status).toBe(404);
    // The read route refuses the admin secret and an unconfirmed read, and a person who is not an Admin.
    expect((await w.b.secret.post(`${url}/read`).set(H).send({ confirm: true })).status).toBe(403);
    expect((await w.b.mia.post(`${url}/read`).set(H).send({ confirm: true })).status).toBe(404);
    const unconfirmed = await w.b.root.post(`${url}/read`).set(H).send({});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.messages).toBeUndefined();
    expect(await notices(w.sessions.dev())).toEqual([]);
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
  });

  it("records an Admin's read of a group channel's thread before answering it, after the warning, and tells every member in the console and in every reporter session", async () => {
    const w = await world();
    const root = (await post(w.b.ed, w, 'crew root')).body.message;
    await post(w.b.alex, w, PRIVATE, { threadOf: root.id });
    expect(await notices(w.sessions.dev())).toEqual([]);
    const got = await w.b.root.post(`${w.gch}/messages/${root.id}/thread/read`).set(H).send({ confirm: true });
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string }) => m.text)).toEqual([PRIVATE]);
    expect(got.body.read).toEqual({ channel: 'crew', told: 3, empty: false, unreachable: false, sole: true });
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect(JSON.stringify(got.body.adminReads)).not.toContain(PRIVATE);
    const words = 'Root (an Admin) is reading the group channel crew, which you are in.';
    expect(await notices(w.sessions.dev())).toEqual([words]);
    expect(await notices(w.sessions.alex())).toEqual([words]);
    const mine = (await w.b.sam.get(`${CH}/group-channels`)).body.channels[0];
    expect(mine.adminReading).toEqual([expect.objectContaining({ admin: 'Root' })]);
    // The thread and the page are one read: one record however many of either the Admin opens, and the Admin log never holds the text.
    await w.b.root.post(`${w.gch}/read`).set(H).send({ confirm: true });
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
  });

  it('calls an agent in through a mention in a reply, and the agent reads the channel with its replies', async () => {
    const w = await world();
    expect((await w.b.ed.post(`${w.gch}/agents`).set(H).send({ sessionId: 'sess-dev' })).status).toBe(201);
    const root = (await post(w.b.ed, w, 'crew root')).body.message;
    const reply = await post(w.b.ed, w, '@dev@ed-mbp in the thread', { threadOf: root.id });
    expect(reply.body.message.mentions[0]).toMatchObject({ state: 'waiting' });
    expect((await deliveries(w.sessions.dev()))[0]).toContain("in a thread on Ed's message \"crew root\"");
    const read = await request(w.app).get(`/api/fleet/sessions/sess-dev/chat/channels/gch:${w.crew.id}/messages`).set('X-Podium-Token', w.ed.token);
    expect(read.status).toBe(200);
    expect(read.body.messages.map((m: { text: string; threadOf: string | null }) => [m.text, m.threadOf])).toEqual([['crew root', null], ['@dev@ed-mbp in the thread', root.id]]);
  });
});

describe('a reply in a conversation of people and agents', () => {
  const open = (b: B, members: unknown[], text?: string) => b.post(`${CH}/conversations`).set(H).send({ members, ...(text ? { text } : {}) });
  const url = (id: string, rest = '') => `${CH}/conversations/${id}/messages${rest}`;
  const write = (b: B, id: string, text: string, extra: Record<string, unknown> = {}) => b.post(url(id)).set(H).send({ text, ...extra });

  it('is a member\'s, stays out of the page, is counted on its root and is read through the thread route', async () => {
    const w = await world();
    const c = (await open(w.b.ed, [{ kind: 'person', name: 'Alex' }], 'hello Alex')).body;
    const id = c.conversation.id as string;
    const root = c.message;
    expect((await write(w.b.alex, id, 'hello back', { threadOf: root.id })).status).toBe(201);
    const page = (await w.b.ed.get(url(id))).body;
    expect(page.messages.map((m: { text: string }) => m.text)).toEqual(['hello Alex']);
    expect(page.total).toBe(1);
    expect(page.messages[0]).toMatchObject({ replyCount: 1, threadOf: null });
    const thread = (await w.b.ed.get(url(id, `/${root.id}/thread`))).body;
    expect(thread).toMatchObject({ ok: true, total: 1, older: null });
    expect(thread.root).toMatchObject({ id: root.id, replyCount: 1 });
    expect(thread.messages[0]).toMatchObject({ text: 'hello back', threadOf: root.id });
    // Unread for the other person, as for a main message.
    expect((await w.b.ed.get(CH)).body.conversations[0]).toMatchObject({ unread: 1 });
    expect((await write(w.b.ed, id, 'x', { threadOf: thread.messages[0].id })).body.code).toBe('thread-of-reply');
    expect((await write(w.b.ed, id, 'x', { threadOf: 'nothing' })).body.code).toBe('thread-not-found');
    const other = (await open(w.b.ed, [{ kind: 'person', name: 'Sam' }], 'hello Sam')).body;
    expect((await write(w.b.ed, id, 'x', { threadOf: other.message.id })).body.code).toBe('thread-not-found');
    expect((await w.b.ed.get(url(id, `/${other.message.id}/thread`))).body.code).toBe('thread-not-found');
    expect((await w.b.mia.get(url(id, `/${root.id}/thread`))).status).toBe(404);
  });

  it('records an Admin reading a thread of a conversation with an agent in it, and answers a conversation of people alone as no such conversation', async () => {
    const w = await world();
    const withAgent = (await open(w.b.ed, [{ kind: 'agent', sessionId: 'sess-tester' }], 'run the suite')).body;
    const id = withAgent.conversation.id as string;
    await write(w.b.ed, id, PRIVATE, { threadOf: withAgent.message.id });
    expect(await notices(w.sessions.dev())).toEqual([]);
    const got = await w.b.root.get(url(id, `/${withAgent.message.id}/thread`));
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string }) => m.text)).toEqual([PRIVATE]);
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect(JSON.stringify(got.body.adminReads)).not.toContain(PRIVATE);
    expect(await notices(w.sessions.dev())).toHaveLength(1);
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read')).toHaveLength(1);
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
    // A conversation of people alone: an Admin is told it is not there, and nothing is recorded.
    const people = (await open(w.b.ed, [{ kind: 'person', name: 'Alex' }], 'between us')).body;
    await write(w.b.ed, people.conversation.id, 'a reply between us', { threadOf: people.message.id });
    const refused = await w.b.root.get(url(people.conversation.id, `/${people.message.id}/thread`));
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused.body)).not.toContain('between us');
    expect(await notices(w.sessions.alex())).toEqual([]);
    expect((await w.b.secret.get(url(people.conversation.id, `/${people.message.id}/thread`))).status).toBe(404);
  });

  it('hands an agent in the conversation a reply with its thread, and lets it answer one', async () => {
    const w = await world();
    const c = (await open(w.b.ed, [{ kind: 'agent', sessionId: 'sess-tester' }], 'first words')).body;
    const id = c.conversation.id as string;
    await deliveries(w.sessions.tester());
    await write(w.b.ed, id, 'second words', { threadOf: c.message.id });
    const got = await deliveries(w.sessions.tester());
    expect(got.join('\n')).toContain("in a thread on Ed's message \"first words\"");
    expect(got.join('\n')).toContain('second words');
    // The agent that was handed only a reply in a thread may answer in the conversation.
    const answer = await request(w.app).post(`/api/fleet/sessions/sess-tester/chat/conversations/${id}/messages`).set('X-Podium-Token', w.ed.token).send({ text: 'done' });
    expect(answer.status).toBe(201);
  });
});

describe('a reply in a Direct Message', () => {
  const dm = (a: string, b: string, rest = '') => `${CH}/dm/${a}/${b}/messages${rest}`;
  const send = (b: B, text: string, extra: Record<string, unknown> = {}) => b.post(dm('me', 'sess-dev')).set(H).send({ text, ...extra });

  it('is stored on the row of each agent it went to, stays out of the page, is counted on its root and read through the thread route', async () => {
    const w = await world();
    const root = (await send(w.b.ed, 'start here')).body.message;
    const reply = await send(w.b.ed, 'a reply', { threadOf: root.id });
    expect(reply.status).toBe(202);
    expect(reply.body.message).toMatchObject({ threadOf: root.id, text: 'a reply' });
    const page = (await w.b.ed.get(dm('me', 'sess-dev'))).body;
    expect(page.messages.map((m: { text: string }) => m.text)).toEqual(['start here']);
    expect(page.messages[0]).toMatchObject({ replyCount: 1, threadOf: null });
    const thread = (await w.b.ed.get(dm('me', 'sess-dev', `/${root.id}/thread`))).body;
    expect(thread).toMatchObject({ ok: true, total: 1, older: null });
    expect(thread.root).toMatchObject({ id: root.id, replyCount: 1 });
    expect(thread.messages[0]).toMatchObject({ text: 'a reply', threadOf: root.id });
    expect((await send(w.b.ed, 'x', { threadOf: thread.messages[0].id })).body.code).toBe('thread-of-reply');
    expect((await send(w.b.ed, 'x', { threadOf: 'nothing' })).body.code).toBe('thread-not-found');
    // The agent is handed the reply with its thread.
    expect((await deliveries(w.sessions.dev())).join('\n')).toContain("in a thread on Ed's message \"start here\"");
  });

  it('refuses a reply to a message of another conversation, and a first message that names a thread', async () => {
    const w = await world();
    const root = (await send(w.b.ed, 'start here')).body.message;
    const other = await w.b.ed.post(dm('me', 'sess-tester')).set(H).send({ text: 'x', threadOf: root.id });
    expect(other.status).toBe(404);
    expect(other.body.code).toBe('thread-not-found');
    expect((await w.b.ed.get(dm('me', 'sess-tester', `/${root.id}/thread`))).status).toBe(404);
    expect((await w.b.alex.get(dm('me', 'sess-dev', `/${root.id}/thread`))).status).toBe(404);
  });

  it('records an Admin reading a thread of a Direct Message, for its people, before answering', async () => {
    const w = await world();
    const root = (await send(w.b.ed, 'start here')).body.message;
    await send(w.b.ed, PRIVATE, { threadOf: root.id });
    const thread = (await w.b.ed.get(dm('me', 'sess-dev'))).body.thread as string;
    const [a, b] = thread.slice('dm:'.length).split('|') as [string, string];
    expect(await notices(w.sessions.dev())).toEqual([]);
    const got = await w.b.root.get(dm(a, b, `/${root.id}/thread`));
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string }) => m.text)).toEqual([PRIVATE]);
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect(JSON.stringify(got.body.adminReads)).not.toContain(PRIVATE);
    expect(await notices(w.sessions.dev())).toHaveLength(1);
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read')).toHaveLength(1);
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
    // A refused read records nothing more.
    expect((await w.b.root.get(dm(a, b, '/nothing-here/thread'))).status).toBe(404);
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read')).toHaveLength(1);
    // Another person is not told it exists.
    expect((await w.b.mia.get(dm(a, b, `/${root.id}/thread`))).status).toBe(404);
  });
});

describe('a reply to a message sent to two agents', () => {
  it('writes the same thread on each row, shows one message with both agents, and counts its rows', async () => {
    const w = await world();
    expect((await w.b.ed.put('/api/fleet/respond/peers/rights').set(H).send({ from: 'macmacmac001', to: 'lnxlnxlnx001', level: 'send' })).status).toBe(200);
    const hello = await request(w.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', w.ed.token).send({ to: 'Tester@ci-runner-01', text: 'agent hello' });
    expect(hello.status).toBe(202);
    const thread = (await w.b.ed.get(CH)).body.directs[0].thread as string;
    const [a, b] = thread.slice('dm:'.length).split('|') as [string, string];
    const url = (rest = '') => `${CH}/dm/${a}/${b}/messages${rest}`;
    const root = await w.b.ed.post(url()).set(H).send({ text: 'to both', to: [a, b] });
    expect(root.status).toBe(202);
    const rootView = root.body.message;
    expect(rootView.to).toHaveLength(2);
    const reply = await w.b.ed.post(url()).set(H).send({ text: 'both again', to: [a, b], threadOf: rootView.id });
    expect(reply.status).toBe(202);
    expect(reply.body.message).toMatchObject({ threadOf: rootView.id });
    expect(reply.body.message.to).toHaveLength(2);
    const page = (await w.b.ed.get(url())).body;
    expect(page.messages.map((m: { text: string }) => m.text)).toEqual(['agent hello', 'to both']);
    expect(page.messages[1]).toMatchObject({ replyCount: 2, threadOf: null });
    const got = (await w.b.ed.get(url(`/${rootView.id}/thread`))).body;
    // One reply message of two agents is one message in the thread, and two stored rows in its total.
    expect(got.messages.map((m: { text: string; to: unknown[] }) => [m.text, m.to.length])).toEqual([['both again', 2]]);
    expect(got.total).toBe(2);
    expect(got.root.to).toHaveLength(2);
  });

  it('reads the same thread when its root is named by the other row of the message, as an agent that holds only that row names it', async () => {
    const w = await world();
    expect((await w.b.ed.put('/api/fleet/respond/peers/rights').set(H).send({ from: 'macmacmac001', to: 'lnxlnxlnx001', level: 'send' })).status).toBe(200);
    expect((await request(w.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', w.ed.token).send({ to: 'Tester@ci-runner-01', text: 'agent hello' })).status).toBe(202);
    const thread = (await w.b.ed.get(CH)).body.directs[0].thread as string;
    const [a, b] = thread.slice('dm:'.length).split('|') as [string, string];
    const url = (rest = '') => `${CH}/dm/${a}/${b}/messages${rest}`;
    const root = (await w.b.ed.post(url()).set(H).send({ text: 'to both', to: [a, b] })).body.message;
    expect((await w.b.ed.post(url()).set(H).send({ text: 'both again', to: [a, b], threadOf: root.id })).status).toBe(202);
    const rows = (await w.fleet.peers.messages.page(w.ed.person.id, a, b, { limit: 100 })).messages.filter((m) => m.text === 'to both');
    expect(rows).toHaveLength(2);
    const other = rows.find((m) => m.id !== root.id)!;
    const got = (await w.b.ed.get(url(`/${other.id}/thread`))).body;
    expect(got.messages.map((m: { text: string }) => m.text)).toEqual(['both again']);
    expect(got.total).toBe(2);
  });
});

// A thread read repeated within 30 minutes is the same record, so only the stream tells an open console that it is live again (#1458).
describe('an Admin repeats the read of a thread after it stopped being live (#1458)', () => {
  const signalsOf = (w: W) => {
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    return () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length;
  };
  const again = async (w: W, read: () => PromiseLike<{ status: number }>) => {
    const signals = signalsOf(w);
    expect((await read()).status).toBe(200);
    const first = signals();
    w.tick(5 * 60_000);
    expect((await read()).status).toBe(200);
    expect(signals()).toBe(first + 1);
  };

  it('records a new read when a reply or a message arrived since the last one, for a group channel and a conversation', async () => {
    const w = await world();
    const post = (text: string, extra: Record<string, unknown> = {}) => w.b.ed.post(`${w.gch}/messages`).set(H).send({ text, ...extra });
    const root = (await post('crew root')).body.message;
    const c = (await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'agent', sessionId: 'sess-tester' }], text: 'run the suite' })).body;
    const id = c.conversation.id as string;
    const page = () => w.b.root.post(`${w.gch}/read`).set(H).send({ confirm: true });
    const thread = () => w.b.root.post(`${w.gch}/messages/${root.id}/thread/read`).set(H).send({ confirm: true });
    const conv = () => w.b.root.get(`${CH}/conversations/${id}/messages`);
    const convThread = () => w.b.root.get(`${CH}/conversations/${id}/messages/${c.message.id}/thread`);
    const records = async (prefix: string) => (await w.fleet.chat.core.store.adminReads.under(prefix)).length;
    await page().expect(200);
    await conv().expect(200);
    w.tick(1000);
    await post(PRIVATE, { threadOf: root.id }).expect(201);
    await w.b.ed.post(`${CH}/conversations/${id}/messages`).set(H).send({ text: PRIVATE, threadOf: c.message.id });
    w.tick(5 * 60_000);
    await thread().expect(200);
    await convThread().expect(200);
    expect([await records('gch:'), await records('convo:')]).toEqual([2, 2]);
    w.tick(5 * 60_000);
    await thread().expect(200);
    await convThread().expect(200);
    await page().expect(200);
    await conv().expect(200);
    expect([await records('gch:'), await records('convo:')]).toEqual([2, 2]);
    w.tick(1000);
    await post('newer').expect(201);
    await w.b.ed.post(`${CH}/conversations/${id}/messages`).set(H).send({ text: 'newer' });
    w.tick(5 * 60_000);
    await page().expect(200);
    await conv().expect(200);
    expect([await records('gch:'), await records('convo:')]).toEqual([3, 3]);
  });

  it('counts an edit as newer content: the next read after the reading stopped is told, on every audience and in a search (#1458)', async () => {
    const w = await world();
    const records = async (prefix: string) => (await w.fleet.chat.core.store.adminReads.under(prefix)).length;
    const mine = (await say(w.b.ed, 'group', 'root of mine')).body.message;
    const crew = (await w.b.ed.post(`${w.gch}/messages`).set(H).send({ text: 'crew words' })).body.message;
    const c = (await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }, { kind: 'agent', sessionId: 'sess-tester' }] })).body;
    const convo = `${CH}/conversations/${c.conversation.id as string}/messages`;
    // It names a person, so no agent takes it and its author can still edit it.
    const named = (await w.b.ed.post(convo).set(H).send({ text: '@Alex look' })).body.message;
    // Another person's message to Ed's agent waits for Ed, so its author can still edit it.
    const dmMine = (await w.b.alex.post(`${CH}/dm/me/sess-dev/messages`).set(H).send({ text: 'can you help' }).expect(202)).body.message;
    const [a, b] = ((await w.b.alex.get(`${CH}/dm/me/sess-dev/messages`)).body.thread as string).slice('dm:'.length).split('|') as [string, string];

    const places: [string, () => PromiseLike<unknown>, () => PromiseLike<unknown>][] = [
      ['group:', () => readChannel(w.b.secret, 'group', '?owner=Ed').expect(200), () => w.b.ed.patch(`${CH}/channels/group/messages/${mine.id}`).set(H).send({ text: PRIVATE }).expect(200)],
      ['gch:', () => w.b.root.post(`${w.gch}/read`).set(H).send({ confirm: true }).expect(200), () => w.b.ed.patch(`${w.gch}/messages/${crew.id}`).set(H).send({ text: PRIVATE }).expect(200)],
      ['convo:', () => w.b.root.get(convo).expect(200), () => w.b.ed.patch(`${convo}/${named.id}`).set(H).send({ text: `@Alex ${PRIVATE}` }).expect(200)],
      ['dm:', () => w.b.root.get(`${CH}/dm/${a}/${b}/messages`).expect(200), () => w.b.alex.patch(`${CH}/dm/me/sess-dev/messages/${dmMine.id}`).set(H).send({ text: PRIVATE }).expect(200)],
    ];
    for (const [prefix, read, edit] of places) {
      await read();
      w.tick(1000);
      await edit();
      w.tick(5 * 60_000);
      await read();
      expect([prefix, await records(prefix)]).toEqual([prefix, 2]);
      w.tick(5 * 60_000);
      await read();
      expect([prefix, await records(prefix)]).toEqual([prefix, 2]);
    }

    w.tick(31 * 60_000);
    const search = () => w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query: 'words', picked: [w.crew.id], confirm: true }).expect(200);
    const before = await records('gch:');
    await search();
    const searched = await records('gch:');
    expect(searched).toBe(before + 1);
    w.tick(1000);
    await w.b.ed.patch(`${w.gch}/messages/${crew.id}`).set(H).send({ text: 'other words' }).expect(200);
    w.tick(5 * 60_000);
    await search();
    expect(await records('gch:')).toBe(searched + 1);
  });

  it('tells the open console for a thread of My group', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'group', 'root of mine')).body.message;
    await say(w.b.ed, 'group', PRIVATE, { threadOf: root.id });
    await again(w, () => threadOfChannel(w.b.secret, 'group', root.id, '?owner=Ed'));
  });

  it('tells the open console for a thread of a group channel', async () => {
    const w = await world();
    const root = (await w.b.ed.post(`${w.gch}/messages`).set(H).send({ text: 'crew root' })).body.message;
    await w.b.ed.post(`${w.gch}/messages`).set(H).send({ text: PRIVATE, threadOf: root.id });
    await again(w, () => w.b.root.post(`${w.gch}/messages/${root.id}/thread/read`).set(H).send({ confirm: true }));
  });

  it('tells the open console for a thread and a page of a conversation with an agent in it', async () => {
    const w = await world();
    const c = (await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'agent', sessionId: 'sess-tester' }], text: 'run the suite' })).body;
    const id = c.conversation.id as string;
    await w.b.ed.post(`${CH}/conversations/${id}/messages`).set(H).send({ text: PRIVATE, threadOf: c.message.id });
    await again(w, () => w.b.root.get(`${CH}/conversations/${id}/messages/${c.message.id}/thread`));
    w.tick(5 * 60_000);
    await again(w, () => w.b.root.get(`${CH}/conversations/${id}/messages`));
  });

  it('tells the open console for a thread of a Direct Message', async () => {
    const w = await world();
    const send = (text: string, extra: Record<string, unknown> = {}) => w.b.ed.post(`${CH}/dm/me/sess-dev/messages`).set(H).send({ text, ...extra });
    const root = (await send('start here')).body.message;
    await send(PRIVATE, { threadOf: root.id });
    const thread = (await w.b.ed.get(`${CH}/dm/me/sess-dev/messages`)).body.thread as string;
    const [a, b] = thread.slice('dm:'.length).split('|') as [string, string];
    await again(w, () => w.b.root.get(`${CH}/dm/${a}/${b}/messages/${root.id}/thread`));
  });
});

describe('a reply in a Direct Message across owners', () => {
  it("checks its root as any reply does, before the owner's rule that one message waits for them", async () => {
    const w = await world();
    const url = (rest = '') => `${CH}/dm/me/sess-dev/messages${rest}`;
    // Alex has no conversation with Ed's agent yet, so there is no message to reply to.
    expect((await w.b.alex.post(url()).set(H).send({ text: 'x', threadOf: 'nothing' })).body.code).toBe('thread-not-found');
    const first = await w.b.alex.post(url()).set(H).send({ text: 'can you help' });
    expect(first.status).toBe(202);
    const root = first.body.message;
    // A message from Alex already waits for Ed, which is that rule's answer, not a thread's.
    const waiting = await w.b.alex.post(url()).set(H).send({ text: 'and with this', threadOf: root.id });
    expect(waiting.status).toBe(409);
    expect(waiting.body.code).toBeUndefined();
    expect((await w.b.alex.post(url()).set(H).send({ text: 'x', threadOf: 'nothing' })).body.code).toBe('thread-not-found');
    expect((await w.b.alex.get(url(`/${root.id}/thread`))).body.total).toBe(0);
    // Nobody else reads it.
    expect((await w.b.mia.get(url(`/${root.id}/thread`))).status).toBe(404);
  });
});

describe('a search result for a reply', () => {
  it('carries the id of its root, so a console can open its thread, and none for a message of the main chat', async () => {
    const w = await world();
    const root = (await say(w.b.ed, 'general', 'a zebra crossed')).body.message;
    await say(w.b.alex, 'general', 'zebra in the thread', { threadOf: root.id });
    let found: { text: string; threadOf: string | null }[] = [];
    for (let i = 0; i < 50 && found.length < 2; i++) {
      found = (await w.b.sam.post(`${CH}/search/public`).set(H).send({ query: 'zebra' })).body.items ?? [];
      if (found.length < 2) await new Promise((r) => setTimeout(r, 20));
    }
    expect(found.map((m) => [m.text, m.threadOf]).sort()).toEqual([['a zebra crossed', null], ['zebra in the thread', root.id]]);
  });
});
