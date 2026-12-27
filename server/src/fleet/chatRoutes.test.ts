// The Chat page's server (#1034): the browser's routes under /api/fleet/respond/chat, the reporter-token route shapes for agents, mentions and
// their delivery, pausing and disconnecting a channel, the direct messages a person adds to, how a conversation hides and returns, retention,
// the content-free stream signal and the audit rows. The privacy rule (a direct message's text is never returned with a channel's) is held here
// with two people, and by `chatSeparation.test.ts` against the route table.
import { describe, it, expect, afterEach, vi } from 'vitest';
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
import { ENDED_NOTICE_MARK, type Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { ACTIVITY_FEED, PEER_MESSAGING, RESPOND } from '../storage/features.js';
import { AdminNotices } from './chatAdminNotices.js';

const SECRET = 'admin-secret-for-the-chat-tests';
const H = { 'X-Podium-Respond': '1' };
const HA = { 'X-Podium-Admin': '1' };
const CH = '/api/fleet/respond/chat';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup(opts: { flag?: boolean } = {}) {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  const people = storage.people;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const lines: string[] = [];
  const logger = createLogger({ format: 'json', level: 'debug', write: (l) => lines.push(l) });
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters: storage.reporters, peers: fleet.peers, chat: fleet.chat.settings, features: fleet.features, lockout, respondBridge, now, log: () => {} }));
  await fleet.init();
  closers.push(() => fleet.close());
  if (opts.flag !== false) {
    await fleet.features.setFeature(PEER_MESSAGING, true);
    await fleet.features.setFeature(RESPOND, true);
    await fleet.features.setFeature(ACTIVITY_FEED, true);
  }
  const ed = await people.createPerson('Ed');
  const alex = await people.createPerson('Alex');
  return { app, fleet, people, ed, alex, lines, tick: (ms: number) => (clock += ms), now };
}
type S = Awaited<ReturnType<typeof setup>>;

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
const MAC = { name: 'ed-mbp', id: 'macmacmac001' };
const LINUX = { name: 'ci-runner-01', id: 'lnxlnxlnx001' };
const BOX = { name: 'alex-box', id: 'alxalxalx001' };
const PI = { name: 'build-pi', id: 'pipipipipi01' };

function report(userName: string, sid: string, name: string, machine: { name: string; id: string }, over: Partial<Report['session']> = {}): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'waiting', waitReason: 'input', peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] }, ...over };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  // A reporter that shows the Admin callout declares it; one that does not is refused as a person's target (#1051).
  r.adminNotices = true;
  return r;
}
const post = (s: S, token: string, r: Report) => request(s.app).post('/api/fleet/report').set('X-Podium-Token', token).send(r);
const dev = (s: S, over: Partial<Report['session']> = {}) => post(s, s.ed.token, report('Ed', 'sess-dev', 'dev', MAC, over));
const tester = (s: S, over: Partial<Report['session']> = {}) => post(s, s.ed.token, report('Ed', 'sess-tester', 'Tester', LINUX, over));
const alexOne = (s: S, over: Partial<Report['session']> = {}) => post(s, s.alex.token, report('Alex', 'sess-alex', 'review', BOX, over));

async function signedIn(s: S, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}
async function adminAgent(s: S) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/admin/unlock').set(HA).send({ name: 'Admin', token: SECRET })).status).toBe(200);
  return agent;
}

/** Ed's two orchestrators and Alex's, all reporting, with Ed and Alex signed in. */
async function world() {
  const s = await setup();
  expect((await dev(s, { status: 'running', waitReason: null })).status).toBe(200);
  expect((await tester(s)).status).toBe(200);
  expect((await alexOne(s)).status).toBe(200);
  const ed = await signedIn(s, 'Ed', s.ed.token);
  const alex = await signedIn(s, 'Alex', s.alex.token);
  return { ...s, edB: ed, alexB: alex };
}
type W = Awaited<ReturnType<typeof world>>;

const say = (b: ReturnType<typeof request.agent>, channel: string, text: string, extra: Record<string, unknown> = {}) => b.post(`${CH}/channels/${channel}/messages`).set(H).send({ text, ...extra });
const read = (b: ReturnType<typeof request.agent>, channel: string, q = '') => b.get(`${CH}/channels/${channel}/messages${q}`);
const texts = (res: { body: { messages: { text: string }[] } }) => res.body.messages.map((m) => m.text);
/** Lets the Admin log's writes, which the events start without waiting, finish. */
const settle = () => new Promise((r) => setTimeout(r, 20));
const logRows = async (s: S) => (await s.people.listLog({ page: 1, pageSize: 200 })).rows;
const logKinds = async (s: S) => (await logRows(s)).map((r) => r.kind);
/** The deliveries a session's next report is answered with. */
const deliveriesFor = async (s: S, who: 'tester' | 'dev') => {
  const r = who === 'tester' ? await tester(s) : await dev(s);
  return (r.body.deliveries ?? []) as { id: string; kind: string; text?: string }[];
};
/** Long enough that a session that stopped reporting is stale and then dropped, whichever stale limit it has (a hook-only one waits longest). */
const LOST_HEARTBEAT_MS = DEFAULT_CONFIG.hookStaleAfterMs + DEFAULT_CONFIG.dropAfterMs + 1000;
/**
 * Every session that has not reported lately loses its heartbeat and is dropped. A lost heartbeat may be undone by a report, so a conversation is only hidden by it and
 * can return; a session that finished is concluded for good instead (#1283).
 */
async function loseHeartbeat(s: S) {
  s.tick(LOST_HEARTBEAT_MS);
  await s.fleet.sweep();
}
/** Both agents linked by a right, so there is a conversation to add to. */
async function linkedConversation(w: W) {
  const set = await w.edB.put('/api/fleet/respond/peers/rights').set(H).send({ from: MAC.id, to: LINUX.id, level: 'send' });
  expect(set.status).toBe(200);
  const sent = await request(w.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', w.ed.token).send({ to: 'Tester@ci-runner-01', text: 'agent hello' });
  expect(sent.status).toBe(202);
}

describe('the gate and the overview', () => {
  it('is refused while orchestrator messaging is off, and without a sign-in', async () => {
    const off = await setup({ flag: false });
    await dev(off);
    expect((await request(off.app).get(CH)).status).toBe(403);
    const s = await world();
    expect((await request(s.app).get(CH)).status).toBe(403);
    expect((await s.edB.get(CH)).status).toBe(200);
  });

  it('lists General and My group, the agents and the settings, with zero counts', async () => {
    const s = await world();
    const res = await s.edB.get(CH);
    expect(res.body).toMatchObject({ enabled: true, me: { id: 1, name: 'Ed', admin: false }, settings: { maxChars: 4000, perMinute: 6, retainDays: 90, graceHours: 24, everyone: false } });
    expect(res.body.channels.map((c: { id: string }) => c.id)).toEqual(['general', 'group']);
    expect(res.body.channels[0]).toMatchObject({ name: 'General', thread: 'public', unread: 0, mentions: 0, paused: false, disconnected: false, can: { pause: true, pauseEveryone: false, disconnect: true, removeAll: false } });
    expect(res.body.channels[1]).toMatchObject({ name: 'My group', thread: `group:${s.ed.person.id}`, can: { pause: true, disconnect: true, removeAll: true } });
    expect(res.body.agents.map((a: { address: string }) => a.address).sort()).toEqual(['Tester@ci-runner-01', 'dev@ed-mbp']);
    expect(res.body.agents.some((a: { name: string }) => a.name === 'review')).toBe(false);
    expect(res.body.people.map((p: { name: string }) => p.name).sort()).toEqual(['Alex', 'Ed']);
    expect(res.body.directs).toEqual([]);
  });

  it('gives an Admin who signed in with the secret General and no group of their own', async () => {
    const s = await world();
    const a = await signedIn(s, 'Admin', SECRET);
    const res = await a.get(CH);
    expect(res.body.me).toMatchObject({ id: null, name: 'Admin', admin: true });
    expect(res.body.channels.map((c: { id: string }) => c.id)).toEqual(['general']);
    expect(res.body.channels[0].can).toMatchObject({ pauseEveryone: true, removeAll: true });
  });
});

describe('posting to a channel', () => {
  it('stores a message in My group and pages back with a cursor', async () => {
    const s = await world();
    for (const t of ['one', 'two', 'three']) expect((await say(s.edB, 'group', t)).status).toBe(201);
    const p1 = await read(s.edB, 'group', '?limit=2');
    expect(texts(p1)).toEqual(['two', 'three']);
    expect(p1.body.older).toEqual(expect.any(String));
    expect(p1.body.total).toBe(3);
    const p2 = await read(s.edB, 'group', `?limit=2&before=${encodeURIComponent(p1.body.older)}`);
    expect(texts(p2)).toEqual(['one']);
    expect(p2.body.older).toBeNull();
    expect(p1.body.messages[1]).toMatchObject({ authorKind: 'person', authorName: 'Ed', mine: true, mentions: [] });
    expect((await read(s.edB, 'group', '?before=junk')).status).toBe(400);
    expect((await read(s.edB, 'nowhere')).status).toBe(404);
  });

  it('keeps My group to its person: another person has their own, and cannot read or clear Ed\'s', async () => {
    const s = await world();
    await say(s.edB, 'group', 'ED-GROUP-ONLY');
    expect(texts(await read(s.alexB, 'group'))).toEqual([]);
    expect((await read(s.alexB, 'group', '?owner=Ed')).status).toBe(403);
    expect((await s.alexB.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' })).status).toBe(403);
    expect((await s.alexB.put(`${CH}/channels/group/pause`).set(H).send({ owner: 'Ed', paused: true })).status).toBe(403);
    expect(JSON.stringify((await s.alexB.get(CH)).body)).not.toContain('ED-GROUP-ONLY');
    expect(texts(await read(s.edB, 'group'))).toEqual(['ED-GROUP-ONLY']);
  });

  it('lets an Admin read and clear another person\'s group by naming the owner', async () => {
    const s = await world();
    await say(s.edB, 'group', 'for the admin');
    const a = await signedIn(s, 'Admin', SECRET);
    expect((await read(a, 'group')).status).toBe(400);
    expect(texts(await read(a, 'group', '?owner=Ed'))).toEqual(['for the admin']);
    const cleared = await a.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' });
    expect(cleared.body).toMatchObject({ ok: true, removed: 1 });
  });

  it('lets an Admin read and stop another person\'s group but never write in it', async () => {
    const s = await world();
    await say(s.edB, 'group', 'for the admin');
    const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
    const rootB = await signedIn(s, 'Root', (await s.people.createPerson('Root', admins.id)).token);
    const secretB = await signedIn(s, 'Admin', SECRET);
    for (const b of [rootB, secretB]) {
      const sent = await say(b, 'group', '@dev@ed-mbp admin writes', { owner: 'Ed' });
      expect(sent.status).toBe(403);
      expect(sent.body.error).toBe('An Admin can read and stop a person\'s group but cannot write in it.');
      expect((await say(b, 'group', 'a reply', { owner: 'Ed', replyTo: 'x' })).status).toBe(403);
    }
    await s.fleet.flush();
    await settle();
    expect(texts(await read(s.edB, 'group'))).toEqual(['for the admin']);
    expect((await logRows(s)).filter((r) => r.kind === 'group_sent')).toHaveLength(1);
    expect(texts(await read(rootB, 'group', '?owner=Ed'))).toEqual(['for the admin']);
    // An Administrator still writes in their own group and in General.
    expect((await say(rootB, 'group', 'my own')).status).toBe(201);
    expect((await say(rootB, 'general', 'hello all')).status).toBe(201);
    expect((await rootB.put(`${CH}/channels/group/pause`).set(H).send({ owner: 'Ed', paused: true })).status).toBe(200);
  });

  it('shows General to every signed-in person and to no one else', async () => {
    const s = await world();
    expect((await say(s.alexB, 'general', 'hello everyone')).status).toBe(201);
    expect(texts(await read(s.edB, 'general'))).toEqual(['hello everyone']);
    expect((await request(s.app).get(`${CH}/channels/general/messages`)).status).toBe(403);
  });

  it('replaces secrets in the person\'s text before storing it', async () => {
    const s = await world();
    const res = await say(s.edB, 'general', 'use sk-abcdefghijklmnopqrstuvwxyz123456 and token=hunter2hunter2 now');
    expect(res.status).toBe(201);
    expect(res.body.message.text).not.toContain('sk-abcdef');
    expect(res.body.message.text).toContain('[redacted]');
    expect(JSON.stringify((await read(s.alexB, 'general')).body)).not.toContain('hunter2');
    expect(JSON.stringify((await read(s.alexB, 'general')).body)).not.toContain(s.ed.token);
  });

  it('cuts, cleans and redacts the issue, project and milestone of a post, and refuses a reply to a message that is not there (#1051)', async () => {
    const s = await world();
    const long = await say(s.edB, 'general', 'tagged', { issue: `#${'9'.repeat(1000)}`, project: 'sk-abcdefghijklmnopqrstuvwxyz123456 podium', milestone: 'v1\u202E.0\u200B\nline two' });
    expect(long.status).toBe(201);
    expect(long.body.message.issue).toHaveLength(200);
    expect(long.body.message.project).toBe('[redacted] podium');
    expect(long.body.message.milestone).toBe('v1.0 line two');
    expect((await say(s.edB, 'general', 'plain', { issue: '   ', project: 42 })).body.message).toMatchObject({ issue: null, project: null, milestone: null });
    const dangling = await say(s.edB, 'general', 'a reply to nothing', { replyTo: 'no-such-message' });
    expect(dangling.status).toBe(404);
    expect((await say(s.edB, 'general', 'a reply to nothing', { replyTo: 'x'.repeat(5000) })).status).toBe(404);
    expect(texts(await read(s.edB, 'general'))).toEqual(['tagged', 'plain']);
    const reply = await say(s.edB, 'general', 'a real reply', { replyTo: long.body.message.id });
    expect(reply.status).toBe(201);
    expect(reply.body.message.replyTo).toBe(long.body.message.id);
  });

  it('refuses an empty message, a message over the Admin\'s length, and a post over the rate', async () => {
    const s = await world();
    expect((await say(s.edB, 'group', '   ')).status).toBe(400);
    const a = await adminAgent(s);
    expect((await a.put('/api/admin/settings').set(HA).send({ chat: { maxChars: 20, perMinute: 2 } })).status).toBe(200);
    const long = await say(s.edB, 'group', 'x'.repeat(21));
    expect(long.status).toBe(422);
    expect(long.body.error).toMatch(/21 characters.*20/);
    expect((await say(s.edB, 'group', 'a')).status).toBe(201);
    expect((await say(s.edB, 'group', 'b')).status).toBe(201);
    const third = await say(s.edB, 'group', 'c');
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/2 messages a minute/);
    expect((await say(s.alexB, 'group', 'hi')).status).toBe(201);
    s.tick(61_000);
    expect((await say(s.edB, 'group', 'd')).status).toBe(201);
  });
});

describe('addressing with @', () => {
  it('delivers a name@location mention to the live agent, as a message with Podium\'s frame, and says Waiting', async () => {
    const s = await world();
    const res = await say(s.edB, 'group', '@Tester@ci-runner-01 run the Debian tests');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions).toEqual([expect.objectContaining({ typed: 'Tester@ci-runner-01', sessionId: 'sess-tester', state: 'waiting', why: null })]);
    const got = await deliveriesFor(s, 'tester');
    expect(got).toHaveLength(1);
    // The channel's name tells the reporter to add where to read what was said around it (podium_chat_read).
    expect(got[0]).toMatchObject({ kind: 'message', channel: 'My group' });
    expect(got[0]!.text).toContain('run the Debian tests');
    expect(got[0]!.text).toMatch(/Podium Chat.*My group.*Ed/);
    // The other agent heard nothing.
    expect(await deliveriesFor(s, 'dev')).toEqual([]);
  });

  it('delivers a mention of an agent whose name has spaces in it, typed whole as the @ list gives it, in My group and in General (#1157)', async () => {
    const s = await world();
    const spaced = () => post(s, s.ed.token, report('Ed', 'sess-spaced', 'Say ready one word', MAC));
    expect((await spaced()).status).toBe(200);
    const offered = (await s.edB.get(`${CH}/addresses?channel=group&q=Say`)).body.addresses.map((a: { typed: string }) => a.typed);
    expect(offered).toEqual(['Say ready one word@ed-mbp']);
    for (const channel of ['group', 'general']) {
      const res = await say(s.edB, channel, `@${offered[0]} reply with one word`);
      expect(res.status, channel).toBe(201);
      expect(res.body.message.mentions, channel).toEqual([expect.objectContaining({ typed: 'Say ready one word@ed-mbp', sessionId: 'sess-spaced', state: 'waiting' })]);
    }
    expect((await spaced()).body.deliveries ?? []).toHaveLength(2);
    // The agent is called into the channel by it, so it may read there.
    const agentRead = await request(s.app).get('/api/fleet/sessions/sess-spaced/chat/channels/group/messages').set('X-Podium-Token', s.ed.token);
    expect(agentRead.status).toBe(200);
  });

  it('reaches the second of two agents of one name by the numbered name Podium gave it, which has a space (#1157, #1284)', async () => {
    const s = await world();
    await post(s, s.ed.token, report('Ed', 'sess-tester-2', 'Tester', PI));
    const offered = (await s.edB.get(`${CH}/addresses?channel=group&q=Tester`)).body.addresses.map((a: { typed: string }) => a.typed);
    expect(offered).toContain('Tester 2@build-pi');
    const res = await say(s.edB, 'group', 'hey @Tester 2@build-pi please');
    expect(res.body.message.mentions).toEqual([expect.objectContaining({ typed: 'Tester 2@build-pi', sessionId: 'sess-tester-2', state: 'waiting' })]);
  });

  // #1761: each mistyped address is shown as not delivered, or delivered as typed, and never reaches an agent nobody named.
  const typedAs = (typed: string, sessionId: string | null = null, state = 'not-delivered') => expect.objectContaining({ typed, sessionId, state });
  const mentionsOf = async (w: W, text: string) => {
    const res = await say(w.edB, 'general', text);
    expect(res.status, text).toBe(201);
    return res.body.message.mentions as unknown[];
  };
  const join = (w: W, sid: string, name: string, machine: { name: string; id: string }) => post(w, w.ed.token, report('Ed', sid, name, machine));

  it('does not deliver a mistyped spaced name or an address run into another, and does not fall back to the first word (#1761)', async () => {
    const s = await world();
    await s.people.createPerson('Maya Kim');
    await join(s, 'sess-one', 'One', MAC);
    expect(await mentionsOf(s, '@Maya Kim@console@Tester@ci-runner-01 go')).toEqual([typedAs('Maya Kim@console@Tester@ci-runner-01')]);
    expect(await mentionsOf(s, '@Tester 2@ci-runner-01 go')).toEqual([typedAs('Tester 2@ci-runner-01')]);
    expect(await mentionsOf(s, '@One word n1@ go')).toEqual([typedAs('One word n1@')]);
    // An agent that has exited, on a machine no live agent is on, and a person there is no account for.
    expect(await mentionsOf(s, '@Tester 9@old-box go')).toEqual([typedAs('Tester 9@old-box')]);
    expect(await mentionsOf(s, '@Alex Doe@console go')).toEqual([typedAs('Alex Doe@console')]);
  });

  it('does not deliver an address with no space in it that is run into another, and shows it as not delivered (#1761)', async () => {
    const s = await world();
    for (const typed of ['Maya@console@Tester@ci-runner-01', 'Tester@ci-runner-01@c', 'Tester@box@c']) {
      expect(await mentionsOf(s, `@${typed} go`), typed).toEqual([typedAs(typed)]);
    }
    expect(await deliveriesFor(s, 'tester')).toEqual([]);
  });

  it('shows an address with no machine after the second @ as not delivered (#1761)', async () => {
    const s = await world();
    for (const text of ['@Tester@ go', '@Tester@-- ok']) expect(await mentionsOf(s, text), text).toEqual([typedAs('Tester@')]);
    expect(await mentionsOf(s, '@Tester@ go')).toEqual([expect.objectContaining({ why: 'Tester@ names no machine' })]);
    expect(await deliveriesFor(s, 'tester')).toEqual([]);
  });

  it('keeps both mentions where a name ending in a bracket runs into the next one (#1761)', async () => {
    const s = await world();
    await join(s, 'sess-fix', 'Fix (a)', MAC);
    const fix = typedAs('Fix (a)', 'sess-fix', 'waiting');
    expect(await mentionsOf(s, '@Fix (a)@Tester@ci-runner-01 go')).toEqual([fix, typedAs('Tester@ci-runner-01', 'sess-tester', 'waiting')]);
    // The @group is read too: with @group off, the whole message is refused for it.
    const group = await say(s.edB, 'general', '@Fix (a)@group go');
    expect(group.status).toBe(422);
    expect(group.body.error).toMatch(/@group and @everyone are off/);
  });

  it('does not read a shorter machine where more is typed, with or without a space in it (#1761)', async () => {
    const s = await world();
    await join(s, 'sess-mac', 'Scribe', { name: 'mac', id: 'mac000000001' });
    for (const machine of ['macé', 'mac:2', 'mac\u20112']) expect(await mentionsOf(s, `@Scribe@${machine} go`), machine).toEqual([typedAs(`Scribe@${machine}`)]);
    await join(s, 'sess-far', 'Helper', { name: 'my mac', id: 'mymac0000001' });
    await join(s, 'sess-near', 'Helper', { name: 'my', id: 'my0000000001' });
    expect(await mentionsOf(s, '@Helper@my mac-2 go')).toEqual([typedAs('Helper@my mac-2')]);
    expect(await mentionsOf(s, '@Helper@my mac go')).toEqual([typedAs('Helper@my mac', 'sess-far', 'waiting')]);
  });

  it('moves a mention to working when the agent takes it, and to done when the agent replies in the thread', async () => {
    const s = await world();
    const res = await say(s.edB, 'group', '@Tester@ci-runner-01 go');
    const [d] = await deliveriesFor(s, 'tester');
    const took = await request(s.app).post(`/api/fleet/sessions/sess-tester/deliveries/${d!.id}/result`).set('X-Podium-Token', s.ed.token).send({ result: 'took' });
    expect(took.status).toBe(200);
    let page = await read(s.edB, 'group');
    expect(page.body.messages[0].mentions[0].state).toBe('working');
    const reply = await request(s.app).post('/api/fleet/sessions/sess-tester/chat/channels/group/messages').set('X-Podium-Token', s.ed.token).send({ text: 'Done, 14 of 14 pass.', replyTo: res.body.message.id });
    expect(reply.status).toBe(201);
    page = await read(s.edB, 'group');
    expect(page.body.messages[0].mentions[0].state).toBe('done');
    expect(page.body.messages[1]).toMatchObject({ authorKind: 'orchestrator', authorName: 'Tester', replyTo: res.body.message.id, mine: false });
  });

  it('marks a mention not delivered when the agent did not take it, with the reason', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 go');
    const [d] = await deliveriesFor(s, 'tester');
    await request(s.app).post(`/api/fleet/sessions/sess-tester/deliveries/${d!.id}/result`).set('X-Podium-Token', s.ed.token).send({ result: 'refused' });
    const m = (await read(s.edB, 'group')).body.messages[0].mentions[0];
    expect(m.state).toBe('not-delivered');
    expect(m.why).toMatch(/refused/);
  });

  it('gives the second of two agents of one name a number, so a plain @Name reaches the first and the second is not called by the name (#1284)', async () => {
    const s = await world();
    await post(s, s.ed.token, report('Ed', 'sess-tester-2', 'Tester', PI));
    const res = await say(s.edB, 'group', 'hey @Tester please');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions[0]).toMatchObject({ typed: 'Tester', sessionId: 'sess-tester' });
    // The second holds "Tester 2" while the first is live, so the location of the first picks the first and the second's old name is nobody's.
    expect((await say(s.edB, 'group', 'hey @Tester@ci-runner-01 please')).body.message.mentions[0]).toMatchObject({ sessionId: 'sess-tester' });
    expect((await say(s.edB, 'group', 'hey @Tester@build-pi please')).body.message.mentions[0]).toMatchObject({ sessionId: null, state: 'not-delivered' });
  });

  it('takes a plain @Name when one agent has it, and tells the id of same-named agents on one machine apart', async () => {
    const s = await world();
    const one = await say(s.edB, 'group', '@dev look at this');
    expect(one.body.message.mentions[0]).toMatchObject({ typed: 'dev', sessionId: 'sess-dev' });
    // A same-named agent on the same machine is "dev 2" (#1284), so the name still picks one agent, and the id of the first picks it too.
    await post(s, s.ed.token, report('Ed', 'xyz98765-dev', 'dev', MAC));
    const twin = await say(s.edB, 'group', '@dev@ed-mbp hello');
    expect(twin.status).toBe(201);
    expect(twin.body.message.mentions[0]).toMatchObject({ sessionId: 'sess-dev' });
    const id = (await s.fleet.peers.messages.live('sess-dev'))!.agentId;
    const picked = await say(s.edB, 'group', `@dev@ed-mbp#${id} hello`);
    expect(picked.status).toBe(201);
    expect(picked.body.message.mentions[0]).toMatchObject({ sessionId: 'sess-dev' });
  });

  it('marks a mention of an agent that is not there not-delivered, and still posts the message', async () => {
    const s = await world();
    const res = await say(s.edB, 'group', '@ghost@box-x are you there');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions[0]).toMatchObject({ typed: 'ghost@box-x', sessionId: null, state: 'not-delivered' });
    expect(res.body.message.mentions[0].why).toMatch(/no live agent called ghost on box-x/);
  });

  it('delivers a held mention to the one live session with the same name and peer key when the typed session has been replaced', async () => {
    const s = await world();
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    await say(s.edB, 'group', '@Tester@ci-runner-01 hi');
    // The orchestrator restarted: a new session of the same name on the same reporter, and the old one ended.
    await post(s, s.ed.token, report('Ed', 'sess-tester-new', 'Tester', LINUX));
    await tester(s, { status: 'done', waitReason: null });
    // It reports again, and with the first one ended it holds the name (#1284).
    await post(s, s.ed.token, report('Ed', 'sess-tester-new', 'Tester', LINUX));
    s.tick(10_000);
    await s.fleet.sweep();
    expect((await read(s.edB, 'group')).body.messages[0].mentions[0]).toMatchObject({ state: 'held', sessionId: 'sess-tester' });
    expect((await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false })).body.delivered).toBe(1);
    const fresh = await post(s, s.ed.token, report('Ed', 'sess-tester-new', 'Tester', LINUX));
    expect(fresh.body.deliveries).toEqual([expect.objectContaining({ text: expect.stringContaining('hi') })]);
  });

  it('refuses @group and @everyone with a clear message until an Admin turns them on', async () => {
    const s = await world();
    const off = await say(s.edB, 'group', '@everyone stop');
    expect(off.status).toBe(422);
    expect(off.body.error).toMatch(/@group and @everyone are off/);
    expect(off.body.error).toMatch(/Admin > Settings/);
    expect(texts(await read(s.edB, 'group'))).toEqual([]);
    const a = await adminAgent(s);
    expect((await a.put('/api/admin/settings').set(HA).send({ features: { 'chat-everyone': true } })).status).toBe(200);
    expect((await s.edB.get(CH)).body.settings.everyone).toBe(true);
    const on = await say(s.edB, 'group', '@group status please');
    expect(on.status).toBe(201);
    // @group reaches each of the person's own orchestrators.
    expect(on.body.message.mentions.map((m: { sessionId: string }) => m.sessionId).sort()).toEqual(['sess-dev', 'sess-tester']);
  });

  it('does not deliver an @everyone that an Admin turned off while it was held', async () => {
    const s = await world();
    const a = await adminAgent(s);
    await a.put('/api/admin/settings').set(HA).send({ features: { 'chat-everyone': true } });
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    await say(s.edB, 'group', '@everyone stand by');
    await a.put('/api/admin/settings').set(HA).send({ features: { 'chat-everyone': false } });
    const resumed = await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false });
    expect(resumed.body.delivered).toBe(0);
    const m = (await read(s.edB, 'group')).body.messages[0].mentions[0];
    expect(m.state).toBe('not-delivered');
    expect(m.why).toMatch(/turned off by an Admin/);
    expect(await deliveriesFor(s, 'tester')).toEqual([]);
  });

  it('lists the Admin flag in Admin > Settings, off by default', async () => {
    const s = await world();
    const a = await adminAgent(s);
    const got = (await a.get('/api/admin/settings')).body;
    expect(got.features.find((f: { id: string }) => f.id === 'chat-everyone')).toMatchObject({ on: false });
    expect(got.chat).toEqual({ retainDays: 90, graceHours: 24, maxChars: 4000, perMinute: 6 });
    expect((await a.put('/api/admin/settings').set(HA).send({ chat: { retainDays: 0 } })).status).toBe(400);
    expect((await a.put('/api/admin/settings').set(HA).send({ chat: { retainDays: 7, graceHours: 2 } })).body.chat).toMatchObject({ retainDays: 7, graceHours: 2 });
    expect(await logKinds(s)).toContain('chat_settings_changed');
  });

  it('tells open consoles when the Admin changes the Chat settings, so the retention Chat shows is live (#1495)', async () => {
    const s = await world();
    const a = await adminAgent(s);
    const sse: string[] = [];
    s.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const events = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length;
    const before = events();
    expect((await a.put('/api/admin/settings').set(HA).send({ chat: { retainDays: 0 } })).status).toBe(400);
    await s.fleet.flush();
    expect(events()).toBe(before);
    expect((await s.edB.get(CH)).body.settings.retainDays).toBe(90);
    await a.put('/api/admin/settings').set(HA).send({ chat: { retainDays: 14 } });
    await s.fleet.flush();
    expect(events()).toBe(before + 1);
    expect((await s.edB.get(CH)).body.settings.retainDays).toBe(14);
  });

  it('forwards the flags and a refused change through the settings it signals from, with no signal for the refusal (#1495)', async () => {
    const s = await world();
    const settings = s.fleet.chat.settings;
    expect(await settings.flags('public:global')).toEqual({ paused: false, disconnected: false });
    expect(await settings.setFlags('public:global', { paused: true })).toMatchObject({ paused: true });
    expect(await settings.allFlags()).toMatchObject({ 'public:global': { paused: true } });
    const sse: string[] = [];
    s.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const before = sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length;
    expect(await settings.set({ retainDays: 0 })).toMatchObject({ ok: false });
    expect(await settings.set({ nope: 1 })).toMatchObject({ ok: false });
    await s.fleet.flush();
    expect(sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length).toBe(before);
    expect(await settings.get()).toMatchObject({ retainDays: 90 });
  });

  it('holds a mention of another person\'s agent for that person to approve; the agent hears nothing yet (#1034)', async () => {
    const s = await world();
    const res = await say(s.edB, 'general', '@review@alex-box can you check');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions[0]).toMatchObject({ sessionId: 'sess-alex', state: 'approval', why: 'Waiting for Alex to approve' });
    const alexReply = await alexOne(s);
    expect(alexReply.body.deliveries ?? []).toEqual([]);
    expect(alexReply.body.peerDeliveries ?? []).toEqual([]);
  });

  it('gives the person a mention badge, counts unread for others, and clears both on mark read', async () => {
    const s = await world();
    await say(s.alexB, 'general', 'hello @Ed@console, a question');
    await say(s.alexB, 'general', 'another one');
    const ch = (await s.edB.get(CH)).body.channels[0];
    expect(ch).toMatchObject({ unread: 2, mentions: 1 });
    const alexSees = (await s.alexB.get(CH)).body.channels[0];
    expect(alexSees).toMatchObject({ unread: 0, mentions: 0 });
    const marked = await s.edB.post(`${CH}/read`).set(H).send({ thread: 'public', upTo: null });
    expect(marked.body).toMatchObject({ ok: true, unread: 0, mentions: 0 });
    expect((await s.edB.get(CH)).body.channels[0]).toMatchObject({ unread: 0, mentions: 0 });
    expect((await s.edB.post(`${CH}/read`).set(H).send({ thread: 'group:alex', upTo: null })).status).toBe(403);
  });

  it('takes only a cursor or an id for what was read up to, and nothing else (#1051)', async () => {
    const s = await world();
    const mark = (upTo: unknown) => s.edB.post(`${CH}/read`).set(H).send({ thread: 'public', upTo });
    expect((await mark(null)).status).toBe(200);
    expect((await mark('1800000000005.7')).status).toBe(200);
    expect((await mark('3f0c2a9e-1b7d-4c55-9d2e-0a1b2c3d4e5f')).status).toBe(200);
    for (const bad of ['x'.repeat(65), 'x'.repeat(5000), 'a b', '<script>', 'a\nb', 7]) expect([String(bad).slice(0, 12), (await mark(bad)).status]).toEqual([String(bad).slice(0, 12), 400]);
    // What was read up to is checked and not kept (#1296): the counts are all the server holds.
    expect(await s.fleet.chat.core.store.readState.get(s.ed.person.id, 'public')).toEqual({ personId: s.ed.person.id, thread: 'public', unread: 0, mentions: 0 });
  });

  it('lists what @ can address, with @group and @everyone disabled and the reason while off', async () => {
    const s = await world();
    const res = await s.edB.get(`${CH}/addresses?channel=group&q=t`);
    expect(res.body.addresses.map((a: { typed: string }) => a.typed)).toEqual(['Tester@ci-runner-01']);
    const all = await s.edB.get(`${CH}/addresses?channel=general`);
    const typed = all.body.addresses.map((a: { typed: string }) => a.typed);
    expect(typed).toEqual(expect.arrayContaining(['dev@ed-mbp', 'review@alex-box', 'Alex@console', 'group', 'everyone']));
    expect(all.body.addresses.find((a: { typed: string }) => a.typed === 'everyone')).toMatchObject({ disabled: true });
    expect(all.body.addresses.find((a: { typed: string }) => a.typed === 'everyone').why).toMatch(/Admin > Settings/);
  });
});

describe('pausing, disconnecting and removing a channel', () => {
  it('holds a mention while the group is paused and delivers it, in order, on resume', async () => {
    const s = await world();
    expect((await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true })).body).toMatchObject({ ok: true, paused: true });
    expect((await s.edB.get(CH)).body.channels[1]).toMatchObject({ paused: true });
    await say(s.edB, 'group', '@Tester@ci-runner-01 first');
    await say(s.edB, 'group', '@Tester@ci-runner-01 second');
    expect((await read(s.edB, 'group')).body.messages.map((m: { mentions: { state: string }[] }) => m.mentions[0]!.state)).toEqual(['held', 'held']);
    expect(await deliveriesFor(s, 'tester')).toEqual([]);
    const resumed = await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false });
    expect(resumed.body).toMatchObject({ ok: true, paused: false, delivered: 2 });
    const got = await deliveriesFor(s, 'tester');
    expect(got.map((d) => d.text)).toEqual([expect.stringContaining('first'), expect.stringContaining('second')]);
    expect((await read(s.edB, 'group')).body.messages.map((m: { mentions: { state: string }[] }) => m.mentions[0]!.state)).toEqual(['waiting', 'waiting']);
  });

  it('hands a released mention to the agent as its author\'s, not as the Admin\'s who resumed the channel (#1051)', async () => {
    const s = await world();
    const admin = await signedIn(s, 'Admin', SECRET);
    expect((await admin.put(`${CH}/channels/general/pause`).set(H).send({ paused: true, everyone: true })).status).toBe(200);
    expect((await say(s.edB, 'general', '@dev@ed-mbp held text')).body.message.mentions[0].state).toBe('held');
    const resumed = await admin.put(`${CH}/channels/general/pause`).set(H).send({ paused: false, everyone: true });
    expect(resumed.body).toMatchObject({ ok: true, delivered: 1 });
    const got = (await dev(s, { status: 'waiting', waitReason: 'input' })).body.deliveries as { by: string; text: string }[];
    expect(got).toHaveLength(1);
    expect(got[0]!.text).toContain('held text');
    expect(got[0]!.by).toBe('Ed');
  });

  it('marks a held mention dropped, with the reason, when the agent ends before the resume', async () => {
    const s = await world();
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    await say(s.edB, 'group', '@Tester@ci-runner-01 first');
    await tester(s, { status: 'done', waitReason: null });
    s.tick(10_000);
    await s.fleet.sweep();
    const m = (await read(s.edB, 'group')).body.messages[0].mentions[0];
    expect(m).toMatchObject({ state: 'dropped' });
    expect(m.why).toMatch(/ended while the message was held/);
    const resumed = await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false });
    expect(resumed.body.delivered).toBe(0);
  });

  it('takes the person\'s agents out of a channel on Disconnect, and gives them back on Reconnect', async () => {
    const s = await world();
    expect((await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: true })).body).toMatchObject({ ok: true, disconnected: true });
    const res = await say(s.edB, 'group', '@Tester@ci-runner-01 hello');
    expect(res.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(res.body.message.mentions[0].why).toMatch(/disconnected/);
    const agentPost = await request(s.app).post('/api/fleet/sessions/sess-tester/chat/channels/group/messages').set('X-Podium-Token', s.ed.token).send({ text: 'can I?' });
    expect(agentPost.status).toBe(403);
    const agentRead = await request(s.app).get('/api/fleet/sessions/sess-tester/chat/channels/group/messages').set('X-Podium-Token', s.ed.token);
    expect(agentRead.status).toBe(403);
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: false });
    const again = await say(s.edB, 'group', '@Tester@ci-runner-01 hello again');
    expect(again.body.message.mentions[0].state).toBe('waiting');
    // Back in the channel, the agent answers the call it now has (#1065).
    expect((await request(s.app).post('/api/fleet/sessions/sess-tester/chat/channels/group/messages').set('X-Podium-Token', s.ed.token).send({ text: 'back' })).status).toBe(201);
  });

  it('refuses an agent\'s post while its channel is paused', async () => {
    const s = await world();
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    const res = await request(s.app).post('/api/fleet/sessions/sess-tester/chat/channels/group/messages').set('X-Podium-Token', s.ed.token).send({ text: 'x' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/paused/);
  });

  it('follows the ownership rules in General: anyone stops their own agents, only an Admin stops it for everyone or removes its messages', async () => {
    const s = await world();
    await say(s.alexB, 'general', 'kept unless an Admin removes it');
    const mine = await s.edB.put(`${CH}/channels/general/pause`).set(H).send({ paused: true });
    expect(mine.status).toBe(200);
    expect(mine.body).toMatchObject({ paused: true, pausedForEveryone: false });
    // Only Ed's agents are held: Alex's own channel is not paused.
    expect((await s.alexB.get(CH)).body.channels[0]).toMatchObject({ paused: false });
    expect((await s.edB.put(`${CH}/channels/general/pause`).set(H).send({ paused: true, everyone: true })).status).toBe(403);
    expect((await s.edB.delete(`${CH}/channels/general/messages`).set(H).send({})).status).toBe(403);
    expect((await s.edB.put(`${CH}/channels/general/disconnect`).set(H).send({ disconnected: true })).status).toBe(200);
    const a = await signedIn(s, 'Admin', SECRET);
    const all = await a.put(`${CH}/channels/general/pause`).set(H).send({ paused: true, everyone: true });
    expect(all.body).toMatchObject({ ok: true, paused: true, pausedForEveryone: true });
    expect((await s.alexB.get(CH)).body.channels[0]).toMatchObject({ paused: true, pausedForEveryone: true });
    expect((await a.put(`${CH}/channels/general/pause`).set(H).send({ paused: false, everyone: true })).body.pausedForEveryone).toBe(false);
    expect((await a.delete(`${CH}/channels/general/messages`).set(H).send({})).body).toMatchObject({ ok: true, removed: 1 });
    expect(texts(await read(s.alexB, 'general'))).toEqual([]);
  });

  it('writes the group_ and general_ audit rows with the ids and never the text', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 PRIVATE-WORDS-HERE');
    await deliveriesFor(s, 'tester');
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false });
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: true });
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: false });
    await s.edB.delete(`${CH}/channels/group/messages`).set(H).send({});
    await say(s.edB, 'general', 'PUBLIC-WORDS-HERE');
    await s.fleet.flush();
    await settle();
    const rows = await logRows(s);
    const kinds = rows.map((r) => r.kind);
    for (const k of ['group_sent', 'group_paused', 'group_resumed', 'group_disconnected', 'group_reconnected', 'group_cleared', 'general_sent']) expect(kinds, k).toContain(k);
    expect(JSON.stringify(rows)).not.toContain('PRIVATE-WORDS-HERE');
    expect(JSON.stringify(rows)).not.toContain('PUBLIC-WORDS-HERE');
    expect(s.lines.join('\n')).not.toContain('PRIVATE-WORDS-HERE');
  });

  it('shows a clear error when an agent already has 20 messages waiting, and still posts the message', async () => {
    const s = await world();
    const a = await adminAgent(s);
    await a.put('/api/admin/settings').set(HA).send({ chat: { perMinute: 600 } });
    for (let i = 0; i < 20; i++) expect((await say(s.edB, 'group', `@Tester@ci-runner-01 n${i}`)).body.message.mentions[0].state).toBe('waiting');
    const over = await say(s.edB, 'group', '@Tester@ci-runner-01 one too many');
    expect(over.status).toBe(201);
    expect(over.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(over.body.message.mentions[0].why).toMatch(/20 messages/);
    expect(over.body.warnings.join(' ')).toMatch(/Tester.*20 messages/);
  });
});

describe('direct messages', () => {
  it('does not let a report that arrives right after the message is stored hand it to the agent a second time', async () => {
    const s = await world();
    const messages = s.fleet.peers.messages;
    const real = messages.sendFromPerson.bind(messages);
    let during: { peerDeliveries?: unknown[] } | null = null;
    vi.spyOn(messages, 'sendFromPerson').mockImplementation(async (input) => {
      const out = await real(input);
      during = (await tester(s)).body;
      return out;
    });
    const res = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'once only' });
    expect(res.status).toBe(202);
    expect(during).not.toBeNull();
    expect(during!.peerDeliveries ?? []).toEqual([]);
  });

  it('sends the person\'s message to one agent as a message of the console, stores it, and follows it to Delivered', async () => {
    const s = await world();
    const res = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'please run the suite' });
    expect(res.status).toBe(202);
    expect(res.body.message).toMatchObject({ text: 'please run the suite', author: 'person', state: 'queued' });
    const got = await deliveriesFor(s, 'tester');
    expect(got).toEqual([expect.objectContaining({ kind: 'message', text: 'please run the suite' })]);
    // The peer path must not hand the same text a second time.
    const again = await tester(s);
    expect(again.body.peerDeliveries).toEqual([]);
    expect(again.body.deliveries).toEqual([expect.objectContaining({ text: 'please run the suite' })]);
    const took = await request(s.app).post(`/api/fleet/sessions/sess-tester/deliveries/${got[0]!.id}/result`).set('X-Podium-Token', s.ed.token).send({ result: 'took' });
    expect(took.status).toBe(200);
    const page = await s.edB.get(`${CH}/dm/me/sess-tester/messages`);
    expect(page.body.messages.map((m: { state: string; text: string }) => [m.text, m.state])).toEqual([['please run the suite', 'delivered']]);
    expect(page.body.messages[0].from).toMatchObject({ kind: 'person', personId: 1, name: 'Ed' });
    expect(page.body).toMatchObject({ a: expect.anything(), b: expect.anything(), older: null, total: 1 });
    const list = (await s.edB.get(CH)).body.directs;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ messages: 1, thread: expect.stringContaining('dm:') });
  });

  it('replaces secrets before storing and delivering, and refuses an empty text', async () => {
    const s = await world();
    expect((await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: '  ' })).status).toBe(400);
    await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'key sk-abcdefghijklmnopqrstuvwxyz123456 ok' });
    const got = await deliveriesFor(s, 'tester');
    expect(got[0]!.text).toContain('[redacted]');
    expect(got[0]!.text).not.toContain('sk-abcdef');
    const page = await s.edB.get(`${CH}/dm/me/sess-tester/messages`);
    expect(page.body.messages[0].text).toContain('[redacted]');
  });

  it('checks the length and the rate of a message before it scans it, on every path a person writes by (#1051)', async () => {
    const s = await world();
    const slow = 'a.'.repeat(30_000);
    const own = (text: string) => s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text });
    const across = (text: string) => s.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text });
    const channel = (text: string) => say(s.edB, 'general', text);
    const timed = async <T,>(go: () => Promise<T>): Promise<[T, number]> => {
      const t0 = performance.now();
      const out = await go();
      return [out, performance.now() - t0];
    };
    for (const [name, send] of [['own', own], ['across', across], ['channel', channel]] as const) {
      const [res, ms] = await timed(() => send(slow));
      expect([name, res.status]).toEqual([name, 422]);
      // Scanning this text took about 3.7 s before the checks moved ahead of it; a refusal by length takes a few ms. 500 ms tells them apart on a slow runner too.
      expect(ms).toBeLessThan(500);
    }
    // Chat's own limit applies to a message to ones own agent too.
    const long = await own('x'.repeat(5000));
    expect(long.status).toBe(422);
    expect(long.body.error).toMatch(/5,000 characters.*4,000/);
    expect((await s.edB.get(`${CH}/dm/me/sess-tester/messages`)).body.total ?? 0).toBe(0);
    // ... and so does the per-minute limit, shared with the person's other writes.
    const a = await adminAgent(s);
    expect((await a.put('/api/admin/settings').set(HA).send({ chat: { maxChars: 4000, perMinute: 2 } })).status).toBe(200);
    expect((await own('one')).status).toBe(202);
    expect((await own('two')).status).toBe(202);
    const third = await own('three');
    expect(third.status).toBe(429);
    expect(third.body.error).toMatch(/2 messages a minute/);
    s.tick(61_000);
    expect((await own('four')).status).toBe(202);
  });

  it('refuses a send to an agent that has ended, and queues nothing', async () => {
    const s = await world();
    await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'first' });
    await tester(s, { status: 'done', waitReason: null });
    s.tick(10_000);
    await s.fleet.sweep();
    const res = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'anyone?' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/ended/);
    expect((await s.edB.post(`${CH}/dm/me/nobody/messages`).set(H).send({ text: 'hi' })).status).toBe(404);
  });

  it('holds a send to another person\'s agent for that person to approve (#1034), and refuses one to an agent nobody has', async () => {
    const s = await world();
    const sent = await s.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'hi' });
    expect(sent.status).toBe(202);
    expect(sent.body.message).toMatchObject({ state: 'approval', waitingFor: 'Alex', text: 'hi' });
    expect((await s.edB.post(`${CH}/dm/me/nobody/messages`).set(H).send({ text: 'hi' })).status).toBe(404);
  });

  it('shows a clear error and stores nothing at 20 waiting messages', async () => {
    const s = await world();
    // A message to ones own agent counts against the person's per-minute limit (#1051), so the limit is raised to reach the cap on waiting messages.
    expect(((await (await adminAgent(s)).put('/api/admin/settings').set(HA).send({ chat: { maxChars: 4000, perMinute: 60 } }))).status).toBe(200);
    for (let i = 0; i < 20; i++) expect((await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: `m${i}` })).status).toBe(202);
    const over = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'm20' });
    expect(over.status).toBe(429);
    expect(over.body.error).toMatch(/Tester.*20 messages/);
    expect((await s.edB.get(`${CH}/dm/me/sess-tester/messages`)).body.total).toBe(20);
  });

  it('refuses a send when the reporter does not take messages from Podium', async () => {
    const s = await world();
    await tester(s, { respond: { level: 'questions', accepts: ['question'], limits: [] } });
    const res = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'hi' });
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/does not take messages from Podium/);
  });

  it('says a reporter does not take a command, and to send it in the terminal, when a message to the agent is /clear (#1051)', async () => {
    const s = await world();
    const send = (text: string, to = 'sess-tester') => s.edB.post(`${CH}/dm/me/${to}/messages`).set(H).send({ text });
    // The reporter takes commands but only /compact (OpenCode): /clear is refused in the words of the respond route, and /compact goes.
    const base = report('Ed', 'sess-oc', 'Opencoder', LINUX);
    const r: Report = { ...base, v: 2, reporter: { ...base.reporter, name: 'podium-reporter-opencode' }, harness: { id: 'opencode', name: 'OpenCode', version: '1', surface: 'tui' }, capabilities: { commands: ['compact'], adminNotices: true } };
    expect((await post(s, s.ed.token, r)).status).toBe(200);
    const clear = await send('/clear', 'sess-oc');
    expect(clear.status).toBe(422);
    expect(clear.body.error).toBe("This session's reporter does not take /clear from Podium. Send it in the terminal.");
    expect((await send('/compact', 'sess-oc')).status).toBe(202);
    // A reporter that takes no commands at all says the same.
    await tester(s, { respond: { level: 'questions', accepts: ['message'], limits: [] } });
    const none = await send('/clear');
    expect(none.status).toBe(422);
    expect(none.body.error).toBe("This session's reporter does not take /clear from Podium. Send it in the terminal.");
  });

  it('lets an owner delete their session by their id, and leaves a person: id alone, in any case (#1051, #1284)', async () => {
    const w = await world();
    await linkedConversation(w);
    const before = (await w.edB.get(CH)).body.directs.length;
    expect(before).toBeGreaterThan(0);
    // `person:<name>` is no session in any case, and deleting by it wipes no one's conversations.
    expect(await w.fleet.deleteSessionAs('PERSON:ed', w.ed.person.id)).toBe('unknown');
    expect(await w.fleet.deleteSessionAs('person:ed', undefined)).toBe('unknown');
    expect((await w.edB.get(CH)).body.directs).toHaveLength(before);
    // A session is its owner's by the owner's id, never by name (#1284).
    expect(await w.fleet.deleteSessionAs('sess-alex', w.ed.person.id)).toBe('forbidden');
    expect(await w.fleet.deleteSessionAs('sess-tester', w.ed.person.id)).toBe('deleted');
  });

  it('lets the person add to a conversation between two agents, reaching both, shown once; the round trips are unchanged', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    expect(key.roundTrips).toMatchObject({ used: 0, cap: 10 });
    const [x, y] = [key.a.sessionId, key.b.sessionId];
    const res = await s.edB.post(`${CH}/dm/${x}/${y}/messages`).set(H).send({ text: 'carry on, both of you' });
    expect(res.status).toBe(202);
    expect(res.body.skipped).toEqual([]);
    expect(res.body.message.to.map((t: { sessionId: string }) => t.sessionId).sort()).toEqual(['sess-dev', 'sess-tester']);
    expect((await deliveriesFor(s, 'tester')).map((d) => d.text)).toContain('carry on, both of you');
    expect((await deliveriesFor(s, 'dev')).map((d) => d.text)).toContain('carry on, both of you');
    const page = await s.edB.get(`${CH}/dm/${x}/${y}/messages`);
    expect(page.body.messages.filter((m: { text: string }) => m.text === 'carry on, both of you')).toHaveLength(1);
    expect((await s.edB.get(CH)).body.directs[0].roundTrips.used).toBe(0);
    // The two stored rows are one message in the thread, so the total and the sidebar count what the thread shows (#1034).
    expect(page.body.total).toBe(page.body.messages.length);
    expect((await s.edB.get(CH)).body.directs[0].messages).toBe(page.body.messages.length);
  });

  it('sends to the one agent that `to` names in a conversation between two agents, and refuses a name that is no agent of the conversation (#1296)', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const [x, y] = [key.a.sessionId, key.b.sessionId];
    const to = (list: unknown) => s.edB.post(`${CH}/dm/${x}/${y}/messages`).set(H).send({ text: 'only you, Tester', to: list });
    const one = await to(['sess-tester']);
    expect(one.status).toBe(202);
    expect(one.body.message.to.map((t: { sessionId: string }) => t.sessionId)).toEqual(['sess-tester']);
    expect((await deliveriesFor(s, 'tester')).map((d) => d.text)).toContain('only you, Tester');
    expect((await deliveriesFor(s, 'dev')).map((d) => d.text)).not.toContain('only you, Tester');
    // A session of another conversation, the person's own end and an empty list are no agent of this one: nothing is stored or handed over.
    const before = (await s.edB.get(`${CH}/dm/${x}/${y}/messages`)).body.total;
    for (const list of [['sess-alex'], ['person:1'], ['sess-tester', 'sess-alex'], []]) {
      const refused = await to(list);
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe('to must name an agent of this conversation.');
    }
    expect((await s.edB.get(`${CH}/dm/${x}/${y}/messages`)).body.total).toBe(before);
    // The conversation of a person and one agent has one agent to name.
    const own = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'hello', to: ['sess-dev'] });
    expect(own.status).toBe(400);
    expect(own.body.error).toBe('to must name an agent of this conversation.');
  });

  it('does not let the person\'s message count as a round trip, nor reset the cap the owner has to approve past', async () => {
    const s = await world();
    const a = await adminAgent(s);
    expect((await a.put('/api/admin/settings').set(HA).send({ peerMessaging: { roundTrips: 1 } })).status).toBe(200);
    await linkedConversation(s);
    await s.edB.put('/api/fleet/respond/peers/rights').set(H).send({ from: LINUX.id, to: MAC.id, level: 'send' });
    const toTester = (text: string) => request(s.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', s.ed.token).send({ to: 'Tester@ci-runner-01', text });
    const reply = await request(s.app).post('/api/fleet/sessions/sess-tester/peers/messages').set('X-Podium-Token', s.ed.token).send({ to: 'dev@ed-mbp', text: 'agent reply' });
    expect(reply.status).toBe(202);
    const key = (await s.edB.get(CH)).body.directs[0];
    expect(key.roundTrips).toMatchObject({ used: 1, cap: 1 });
    const [x, y] = [key.a.sessionId, key.b.sessionId];
    expect((await s.edB.post(`${CH}/dm/${x}/${y}/messages`).set(H).send({ text: 'a word from the person' })).status).toBe(202);
    expect((await s.edB.get(CH)).body.directs[0].roundTrips).toMatchObject({ used: 1, cap: 1 });
    // Still over the cap after the person spoke: the next agent message waits for the owner's approval.
    const next = await toTester('one more');
    expect(next.body).toMatchObject({ state: 'approval', approvalWhy: 'round-trips' });
  });

  it('keeps working when a conversation is deleted while a message in it is queued', async () => {
    const s = await world();
    await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'queued then deleted' });
    const [d] = await deliveriesFor(s, 'tester');
    const key = (await s.edB.get(CH)).body.directs[0];
    expect((await s.edB.delete(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}`).set(H)).body.removed).toBe(1);
    const took = await request(s.app).post(`/api/fleet/sessions/sess-tester/deliveries/${d!.id}/result`).set('X-Podium-Token', s.ed.token).send({ result: 'took' });
    expect(took.status).toBe(200);
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
  });

  it('says which agent ended and that it will not receive the message, and refuses when all have ended', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const [x, y] = [key.a.sessionId, key.b.sessionId];
    // Tester loses its heartbeat while dev keeps reporting: the conversation stays, hidden only when no agent is left, and names who is gone.
    s.tick(LOST_HEARTBEAT_MS);
    await dev(s);
    await s.fleet.sweep();
    const state = (await s.edB.get(CH)).body.directs[0];
    expect(state.ended).toEqual(['Tester']);
    const some = await s.edB.post(`${CH}/dm/${x}/${y}/messages`).set(H).send({ text: 'still there, dev?' });
    expect(some.status).toBe(202);
    expect(some.body.skipped).toEqual([expect.objectContaining({ sessionId: 'sess-tester', name: 'Tester', why: expect.stringMatching(/will not receive/) })]);
    await loseHeartbeat(s);
    expect((await s.edB.post(`${CH}/dm/${x}/${y}/messages`).set(H).send({ text: 'anyone?' })).status).toBe(409);
  });

  it('hides a conversation once every agent in it has left the live set, and shows it again when they are back', async () => {
    const s = await world();
    await linkedConversation(s);
    expect((await s.edB.get(CH)).body.directs).toHaveLength(1);
    await loseHeartbeat(s);
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    // The same session reports again: the conversation and its history return.
    await tester(s);
    const back = (await s.edB.get(CH)).body.directs;
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ messages: 1 });
  });

  it('deletes a hidden conversation\'s messages after the Admin\'s grace period, and not before', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    await loseHeartbeat(s);
    s.tick(23 * 3_600_000);
    await s.fleet.retain();
    // A sign-in ends after 12 idle hours, so the person signs in again.
    const again = await signedIn(s, 'Ed', s.ed.token);
    expect((await again.get(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}/messages`)).body.messages).toHaveLength(1);
    const readState = s.fleet.chat.core.store.readState;
    expect((await readState.list(s.ed.person.id)).map((r) => r.thread)).toEqual([key.thread]);
    s.tick(2 * 3_600_000);
    await s.fleet.retain();
    expect((await again.get(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}/messages`)).status).toBe(404);
    // The counts of a conversation that is gone go with it (#1051).
    expect(await readState.list(s.ed.person.id)).toEqual([]);
  });

  it('keeps a closed conversation for the days its harness lets a person resume the session, brings it back on resume, and purges it after (#1113)', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const url = `${CH}/dm/${key.a.sessionId}/${key.b.sessionId}/messages`;
    const close = async () => {
      // The reports carry the window; the heartbeat then goes (a finished session is concluded instead, #1283).
      await tester(s, { resumeWindowDays: 7 });
      await dev(s, { resumeWindowDays: 7 });
      await loseHeartbeat(s);
    };
    await close();
    // Two days on is past the Admin's 24 hour grace period, but inside the window.
    s.tick(2 * 24 * 3_600_000);
    await s.fleet.retain();
    const again = await signedIn(s, 'Ed', s.ed.token);
    expect((await again.get(url)).body.messages).toHaveLength(1);
    expect((await again.get(CH)).body.directs).toEqual([]);
    // Resumed within the window: it returns to the list with its content.
    await tester(s, { resumeWindowDays: 7 });
    expect((await again.get(CH)).body.directs[0]).toMatchObject({ messages: 1 });
    // Closed again and left past the window: the content is gone.
    await close();
    s.tick(8 * 24 * 3_600_000);
    await s.fleet.retain();
    const later = await signedIn(s, 'Ed', s.ed.token);
    expect((await later.get(url)).status).toBe(404);
    // A new session for the same agent shows none of the old session's content.
    await post(s, s.ed.token, report('Ed', 'sess-tester-new', 'Tester', LINUX, { resumeWindowDays: 7 }));
    expect((await later.get(CH)).body.directs).toEqual([]);
  });

  it('deletes a conversation on request, keeps the link, and writes chat_deleted without the text', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const gone = await s.edB.delete(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}`).set(H);
    expect(gone.body).toMatchObject({ ok: true, removed: 1 });
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    const rights = await s.edB.get('/api/fleet/respond/peers');
    expect(rights.body.rights.length).toBeGreaterThan(0);
    await s.fleet.flush();
    await settle();
    const rows = await logRows(s);
    expect(rows.map((r) => r.kind)).toContain('chat_deleted');
    expect(JSON.stringify(rows)).not.toContain('agent hello');
    expect((await s.alexB.delete(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}`).set(H)).status).toBe(404);
  });

  it('keeps a conversation from another person: 404 for a third person, 403 for an Admin\'s write, and no text anywhere else', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const url = `${CH}/dm/${key.a.sessionId}/${key.b.sessionId}`;
    expect((await s.alexB.get(`${url}/messages`)).status).toBe(404);
    expect((await s.alexB.post(`${url}/messages`).set(H).send({ text: 'let me in' })).status).toBe(404);
    expect((await s.alexB.get(CH)).body.directs).toEqual([]);
    expect(JSON.stringify((await s.alexB.get(CH)).body)).not.toContain('agent hello');
    const admin = await signedIn(s, 'Admin', SECRET);
    expect((await admin.get(`${url}/messages`)).status).toBe(200);
    expect((await admin.post(`${url}/messages`).set(H).send({ text: 'admin tries' })).status).toBe(403);
    expect((await s.edB.get(`${CH}/dm/sess-dev/sess-unknown/messages`)).status).toBe(404);
  });

  it('leaves a person\'s conversations out of Traffic\'s open read (#1051)', async () => {
    const s = await world();
    expect((await s.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'a person asks an agent' })).status).toBe(202);
    expect((await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'own agent' })).status).toBe(202);
    await linkedConversation(s);
    for (const range of ['live', '24h', '30d']) {
      const open = await request(s.app).get(`/api/fleet/peers/traffic?range=${range}`);
      expect(open.status).toBe(200);
      expect(JSON.stringify(open.body)).not.toContain('person:');
    }
    const all = (await request(s.app).get('/api/fleet/peers/traffic?range=30d')).body.conversations as { a: { sessionId: string }; b: { sessionId: string } }[];
    expect(all).toHaveLength(1);
    expect([all[0]!.a.sessionId, all[0]!.b.sessionId].sort()).toEqual(['sess-dev', 'sess-tester']);
  });

  it('does not let an Admin read a person\'s Chat through Traffic\'s two routes, which record nothing and tell no one (#1051)', async () => {
    const s = await world();
    const ASK = 'TRAFFIC-LEAK-ASK-TEXT';
    expect((await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: ASK })).status).toBe(202);
    await say(s.edB, 'general', `@review@alex-box ${ASK}-ACROSS`);
    const admin = await signedIn(s, 'Admin', SECRET);
    const unlocked = await adminAgent(s);
    for (const [a, b] of [['person:1', 'sess-tester'], ['person:1', 'sess-alex']]) {
      for (const res of [await admin.get(`/api/fleet/respond/peers/conversations/${a}/${b}`), await unlocked.get(`/api/admin/peers/conversations/${a}/${b}`)]) {
        expect(JSON.stringify(res.body)).not.toContain(ASK);
        expect(res.status).toBe(403);
      }
    }
    // The owner reads their own through Traffic, and Chat is where an Admin reads it, recorded.
    const own = await s.edB.get('/api/fleet/respond/peers/conversations/person:1/sess-tester');
    expect(own.status).toBe(200);
    expect(JSON.stringify(own.body)).toContain(ASK);
    expect((await admin.get(`${CH}/dm/person:1/sess-tester/messages`)).status).toBe(200);
    expect(await s.fleet.chat.core.store.adminReads.threads('dm:')).toHaveLength(1);
  });

  it('answers a person who is not in a conversation in the same words as for one that does not exist, on read, send, link and delete (#1051)', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    const real = `${CH}/dm/${key.a.sessionId}/${key.b.sessionId}`;
    const missing = `${CH}/dm/sess-dev/sess-unknown`;
    const calls = (b: typeof s.alexB, base: string) => [
      b.get(`${base}/messages`),
      b.post(`${base}/messages`).set(H).send({ text: 'hi' }),
      b.put(`${base}/link`).set(H).send({ op: 'pause' }),
      b.delete(base).set(H),
    ];
    const heard = async (base: string) => (await Promise.all(calls(s.alexB, base))).map((r) => [r.status, r.body.error]);
    const unknown = await heard(missing);
    expect(unknown.every(([status]) => status === 404)).toBe(true);
    expect(await heard(real)).toEqual(unknown);
  });

  it('never returns a direct message\'s text from a channel, address, overview, stream or agent route', async () => {
    const s = await world();
    await linkedConversation(s);
    await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'DM-ONLY-SECRET-TEXT' });
    // The agent is called into both channels, so its read is answered (a refusal would hold the rule for nothing).
    await say(s.edB, 'group', '@Tester@ci-runner-01 channel text');
    await say(s.edB, 'general', '@Tester@ci-runner-01 public text');
    const seen: string[] = [];
    for (const b of [s.edB, s.alexB]) {
      for (const path of ['', '/channels/group/messages', '/channels/general/messages', '/addresses?channel=general', '/addresses?channel=group']) seen.push(JSON.stringify((await b.get(`${CH}${path}`)).body));
    }
    for (const path of ['group', 'general']) {
      const agent = await request(s.app).get(`/api/fleet/sessions/sess-tester/chat/channels/${path}/messages`).set('X-Podium-Token', s.ed.token);
      expect(agent.status).toBe(200);
      seen.push(JSON.stringify(agent.body));
    }
    const sse: string[] = [];
    s.fleet.hub.add({ write: (c: string) => sse.push(c) });
    await say(s.edB, 'group', 'one more');
    await s.fleet.flush();
    seen.push(sse.join(''));
    for (const body of seen) expect(body).not.toContain('DM-ONLY-SECRET-TEXT');
    expect(seen.join('')).not.toContain('agent hello');
  });
});

describe('an agent reads the channel it was called into (#1034)', () => {
  const HOUR = 60 * 60 * 1000;
  const MIN = 60 * 1000;
  const NOT_CALLED = 'You were not called into this channel in the last hour.';
  const agentRead = (s: S, sid: string, token: string, channel: string, q = '') => request(s.app).get(`/api/fleet/sessions/${sid}/chat/channels/${channel}/messages${q}`).set('X-Podium-Token', token);
  const asTester = (s: S, channel = 'group', q = '') => agentRead(s, 'sess-tester', s.ed.token, channel, q);

  it('answers the messages of the last hour, oldest first, to an agent that was addressed in the channel', async () => {
    const s = await world();
    await say(s.edB, 'group', 'before the call');
    s.tick(MIN);
    await say(s.edB, 'group', '@Tester@ci-runner-01 look at the build');
    const res = await asTester(s);
    expect(res.status).toBe(200);
    expect(texts(res)).toEqual(['before the call', '@Tester@ci-runner-01 look at the build']);
    expect(res.body).toMatchObject({ ok: true, channel: 'group', older: null });
    expect(res.body.messages[0]).toMatchObject({ authorKind: 'person', authorName: 'Ed' });
    expect(typeof res.body.messages[0].createdAt).toBe('number');
  });

  it('refuses a channel the agent was not called into, in words that name nothing', async () => {
    const s = await world();
    await say(s.edB, 'group', 'a note with no @');
    await say(s.edB, 'general', '@dev@ed-mbp only the other agent');
    for (const channel of ['group', 'general']) {
      const res = await asTester(s, channel);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ ok: false, error: NOT_CALLED });
    }
  });

  it('allows General and My group each only where the agent was addressed in that channel', async () => {
    const s = await world();
    await say(s.edB, 'general', '@Tester@ci-runner-01 hello everyone');
    await say(s.edB, 'group', 'group chatter');
    expect(texts(await asTester(s, 'general'))).toEqual(['@Tester@ci-runner-01 hello everyone']);
    expect((await asTester(s, 'group')).status).toBe(403);
    await say(s.edB, 'group', '@Tester@ci-runner-01 now here');
    expect(texts(await asTester(s, 'group'))).toEqual(['group chatter', '@Tester@ci-runner-01 now here']);
  });

  it('does not count a call that was never delivered', async () => {
    const s = await world();
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: true });
    await say(s.edB, 'group', '@Tester@ci-runner-01 never delivered');
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: false });
    expect((await asTester(s)).body).toEqual({ ok: false, error: NOT_CALLED });
  });

  const postAsTester = (s: S, text: string, channel = 'group') => request(s.app).post(`/api/fleet/sessions/sess-tester/chat/channels/${channel}/messages`).set('X-Podium-Token', s.ed.token).send({ text });

  it('lets an agent answer only a channel that called it in the last hour, and shows the answer there for everyone who reads it (#1065)', async () => {
    const s = await world();
    await say(s.edB, 'group', 'a note with no @');
    const refused = await postAsTester(s, 'unasked');
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ ok: false, error: NOT_CALLED });
    await say(s.edB, 'group', '@Tester@ci-runner-01 can you respond to the group?');
    expect((await postAsTester(s, 'Done, 14 of 14 pass.')).status).toBe(201);
    // A second answer in the same call still works: the call is answered, and the channel has not left the hour.
    expect((await postAsTester(s, 'One more thing.')).status).toBe(201);
    expect(texts(await asTester(s))).toEqual(['a note with no @', '@Tester@ci-runner-01 can you respond to the group?', 'Done, 14 of 14 pass.', 'One more thing.']);
    const seen = await read(s.edB, 'group');
    expect(seen.body.messages.slice(-2).map((m: { authorKind: string; authorName: string }) => [m.authorKind, m.authorName])).toEqual([['orchestrator', 'Tester'], ['orchestrator', 'Tester']]);
  });

  it('refuses an answer to General when only My group called the agent, and the other way round (#1065)', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 here');
    expect((await postAsTester(s, 'in general?', 'general')).body).toEqual({ ok: false, error: NOT_CALLED });
    await say(s.edB, 'general', '@Tester@ci-runner-01 and here');
    expect((await postAsTester(s, 'in general', 'general')).status).toBe(201);
    expect(texts(await asTester(s, 'general'))).toEqual(['@Tester@ci-runner-01 and here', 'in general']);
  });

  it('refuses an answer once the call is older than an hour (#1065)', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 the call');
    s.tick(61 * MIN);
    await tester(s);
    expect((await postAsTester(s, 'late')).body).toEqual({ ok: false, error: NOT_CALLED });
  });

  it('shows the last hour only: a message at 59 minutes, never one at 61, and the call itself must be inside it', async () => {
    const s = await world();
    await say(s.edB, 'group', 'oldest');
    s.tick(30 * MIN);
    await say(s.edB, 'group', '@Tester@ci-runner-01 the call');
    s.tick(29 * MIN);
    await tester(s);
    expect(texts(await asTester(s))).toEqual(['oldest', '@Tester@ci-runner-01 the call']);
    s.tick(2 * MIN);
    await tester(s);
    const later = await asTester(s);
    expect(texts(later)).toEqual(['@Tester@ci-runner-01 the call']);
    expect(later.body.older).toBeNull();
    s.tick(30 * MIN);
    await tester(s);
    expect((await asTester(s)).body).toEqual({ ok: false, error: NOT_CALLED });
  });

  it('pages inside the hour by the cursor, never past it, and cuts a call at about 30,000 characters', async () => {
    const s = await world();
    await (await adminAgent(s)).put('/api/admin/settings').set(HA).send({ chat: { maxChars: 12_000, perMinute: 600 } });
    await say(s.edB, 'group', 'x'.repeat(100) + ' from two hours ago');
    s.tick(2 * HOUR);
    await tester(s);
    const chunk = (i: number) => `${String(i).padStart(2, '0')} ` + 'y'.repeat(3_000);
    expect((await say(s.edB, 'group', '@Tester@ci-runner-01 ' + chunk(0))).status).toBe(201);
    for (let i = 1; i < 14; i++) expect((await say(s.edB, 'group', chunk(i))).status).toBe(201);
    const first = await asTester(s);
    expect(first.status).toBe(200);
    const shown = texts(first);
    expect(shown.reduce((n, t) => n + t.length, 0)).toBeLessThanOrEqual(30_000);
    expect(shown.length).toBeLessThan(14);
    expect(shown.at(-1)!.startsWith('13 ')).toBe(true);
    expect(first.body.older).toEqual(expect.any(String));
    const second = await asTester(s, 'group', `?before=${encodeURIComponent(first.body.older)}`);
    expect(second.status).toBe(200);
    expect([...texts(second), ...shown].length).toBe(14);
    expect(texts(second)[0]!.startsWith('@Tester@ci-runner-01 00 ')).toBe(true);
    expect(second.body.older).toBeNull();
    expect(JSON.stringify([first.body, second.body])).not.toContain('two hours ago');
  });

  it('still reads a paused channel, and refuses a disconnected one', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 hello');
    await s.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    expect((await asTester(s)).status).toBe(200);
    await s.edB.put(`${CH}/channels/group/disconnect`).set(H).send({ disconnected: true });
    expect((await asTester(s)).status).toBe(403);
  });

  it('refuses an ended agent, another person\'s agent and the admin secret', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 hello');
    expect((await agentRead(s, 'sess-tester', s.alex.token, 'group')).status).toBe(403);
    expect((await agentRead(s, 'sess-tester', SECRET, 'group')).status).toBe(401); // the admin secret is no reporter credential at all (#683)
    await tester(s, { status: 'done', waitReason: null });
    s.tick(10_000);
    await s.fleet.sweep();
    expect((await asTester(s)).status).toBe(404);
  });

  it('reads only its own person\'s group: another person\'s group text is never returned', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 ED-GROUP-ONLY');
    await say(s.alexB, 'group', '@review@alex-box ALEX-GROUP-ONLY');
    const alexs = await agentRead(s, 'sess-alex', s.alex.token, 'group');
    expect(texts(alexs)).toEqual(['@review@alex-box ALEX-GROUP-ONLY']);
    expect(JSON.stringify(alexs.body)).not.toContain('ED-GROUP-ONLY');
    expect(JSON.stringify((await asTester(s)).body)).not.toContain('ALEX-GROUP-ONLY');
  });

  it('shows another agent\'s message with its kind, and returns no session id or direct message', async () => {
    const s = await world();
    await linkedConversation(s);
    await say(s.edB, 'group', '@Tester@ci-runner-01 @dev@ed-mbp report back');
    const posted = await request(s.app).post('/api/fleet/sessions/sess-dev/chat/channels/group/messages').set('X-Podium-Token', s.ed.token).send({ text: 'dev here' });
    expect(posted.status).toBe(201);
    const res = await asTester(s);
    expect(res.body.messages.map((m: { authorKind: string; authorName: string }) => [m.authorKind, m.authorName])).toEqual([['person', 'Ed'], ['orchestrator', 'dev']]);
    const wire = JSON.stringify(res.body);
    expect(wire).not.toContain('sess-');
    expect(wire).not.toContain('agent hello');
  });

  it('changes no mention\'s state by reading', async () => {
    const s = await world();
    await say(s.edB, 'group', '@Tester@ci-runner-01 hello');
    const before = JSON.stringify((await read(s.edB, 'group')).body.messages[0].mentions);
    await asTester(s);
    await asTester(s, 'general');
    expect(JSON.stringify((await read(s.edB, 'group')).body.messages[0].mentions)).toBe(before);
  });
});

describe('the stream', () => {
  it('sends a chat event with only a revision and a scope: no name, count, id or text', async () => {
    const s = await world();
    const sse: string[] = [];
    s.fleet.hub.add({ write: (c: string) => sse.push(c) });
    await say(s.alexB, 'general', 'SECRET-STREAM-TEXT for @Ed@console');
    await s.fleet.flush();
    const chats = sse.join('').split('\n\n').filter((c) => c.includes('event: chat'));
    expect(chats.length).toBeGreaterThan(0);
    const data = JSON.parse(chats.at(-1)!.split('data: ')[1]!);
    expect(data).toMatchObject({ scope: 'public', rev: expect.any(Number) });
    for (const c of chats) expect(Object.keys(JSON.parse(c.split('data: ')[1]!)).sort()).toEqual(['rev', 'scope']);
    expect(sse.join('')).not.toContain('SECRET-STREAM-TEXT');
    expect(chats.join('')).not.toMatch(/owner|unread|mentions|approvals|"ed"|"alex"/);
  });
});

describe('retention', () => {
  it('deletes channel messages older than the Admin\'s days when retention runs', async () => {
    const s = await world();
    await say(s.edB, 'group', 'old group');
    await say(s.edB, 'general', 'old public');
    s.tick(89 * 86_400_000);
    const ed = await signedIn(s, 'Ed', s.ed.token);
    await say(ed, 'group', 'newer group');
    await s.fleet.retain();
    expect(texts(await read(ed, 'group'))).toEqual(['old group', 'newer group']);
    s.tick(2 * 86_400_000);
    await s.fleet.retain();
    const later = await signedIn(s, 'Ed', s.ed.token);
    expect(texts(await read(later, 'group'))).toEqual(['newer group']);
    expect(texts(await read(later, 'general'))).toEqual([]);
    await settle();
    expect(await logKinds(s)).toContain('chat_purged');
  });
});

describe('the reporter-token routes for agents', () => {
  const agentPost = (s: S, sid: string, channel: string, body: Record<string, unknown>, token?: string) =>
    request(s.app).post(`/api/fleet/sessions/${sid}/chat/channels/${channel}/messages`).set('X-Podium-Token', token ?? s.ed.token).send(body);
  const agentRead = (s: S, sid: string, channel: string, q = '', token?: string) =>
    request(s.app).get(`/api/fleet/sessions/${sid}/chat/channels/${channel}/messages${q}`).set('X-Podium-Token', token ?? s.ed.token);

  it('lets an orchestrator post to its group and to General, and read both', async () => {
    const s = await world();
    // An agent reads only a channel it was called into (#1034), so dev is called into both first.
    const call = '@dev@ed-mbp @Tester@ci-runner-01 are you there';
    await say(s.edB, 'group', call);
    await say(s.edB, 'general', call);
    expect((await agentPost(s, 'sess-tester', 'group', { text: 'to my group' })).status).toBe(201);
    expect((await agentPost(s, 'sess-tester', 'general', { text: 'to everyone' })).status).toBe(201);
    expect(texts(await agentRead(s, 'sess-dev', 'group'))).toEqual([call, 'to my group']);
    expect(texts(await agentRead(s, 'sess-dev', 'general'))).toEqual([call, 'to everyone']);
    expect((await read(s.alexB, 'general')).body.messages.at(-1)).toMatchObject({ authorKind: 'orchestrator', authorName: 'Tester' });
    expect(texts(await read(s.alexB, 'group'))).toEqual([]);
  });

  it('refuses a token that does not own the session, an unknown session, an agent that is not taking part, and messaging while off', async () => {
    const s = await world();
    expect((await agentPost(s, 'sess-tester', 'group', { text: 'x' }, s.alex.token)).status).toBe(403);
    expect((await agentPost(s, 'sess-nope', 'group', { text: 'x' })).status).toBe(404);
    await tester(s, { peers: false });
    expect((await agentPost(s, 'sess-tester', 'group', { text: 'x' })).status).toBe(403);
    expect((await agentRead(s, 'sess-tester', 'group')).status).toBe(403);
    expect((await agentPost(s, 'sess-dev', 'nowhere', { text: 'x' })).status).toBe(404);
    expect((await agentPost(s, 'sess-dev', 'group', { text: '' })).status).toBe(400);
    await s.fleet.features.setFeature(PEER_MESSAGING, false);
    expect((await agentPost(s, 'sess-dev', 'group', { text: 'x' })).status).toBe(403);
  });

  it('does not deliver an agent\'s mention to another agent here; it is stored as not delivered, for #1035', async () => {
    const s = await world();
    await say(s.edB, 'group', '@dev@ed-mbp go ahead');
    const res = await agentPost(s, 'sess-dev', 'group', { text: '@Tester@ci-runner-01 please look' });
    expect(res.status).toBe(201);
    expect((await read(s.edB, 'group')).body.messages.at(-1).mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(await deliveriesFor(s, 'tester')).toEqual([]);
  });

  it('does not let an agent call itself into a channel: a mention in its own message never opens the read, and a reply does not make it count (#1051)', async () => {
    const s = await world();
    const NOT_CALLED = 'You were not called into this channel in the last hour.';
    expect((await say(s.edB, 'general', 'ED GENERAL LINE')).status).toBe(201);
    expect((await agentRead(s, 'sess-dev', 'general')).status).toBe(403);
    // Since #1065 an agent that was not called in cannot post at all, so it has no message to call itself in with.
    expect(await agentPost(s, 'sess-dev', 'general', { text: '@dev@ed-mbp note to self' })).toMatchObject({ status: 403, body: { error: NOT_CALLED } });
    expect(await agentRead(s, 'sess-dev', 'general')).toMatchObject({ status: 403, body: { error: NOT_CALLED } });
    // Called in by the person, it can post a mention of itself, and that mention calls no one in: it stays not-delivered (#1051).
    await say(s.edB, 'general', '@dev@ed-mbp go ahead');
    const mine = await agentPost(s, 'sess-dev', 'general', { text: '@dev@ed-mbp note to self' });
    expect(mine.status).toBe(201);
    expect((await agentPost(s, 'sess-dev', 'general', { text: 'done', replyTo: mine.body.id })).status).toBe(201);
    const shown = (await read(s.edB, 'general')).body.messages.find((m: { id: string }) => m.id === mine.body.id);
    expect(shown.mentions[0].state).toBe('not-delivered');
  });

  it('reads about 30,000 characters a call, newest first by page, with a cursor that gets the rest', async () => {
    const s = await world();
    const a = await adminAgent(s);
    await a.put('/api/admin/settings').set(HA).send({ chat: { maxChars: 12_000, perMinute: 600 } });
    for (let i = 0; i < 6; i++) expect((await say(s.edB, 'group', i === 0 ? `@dev@ed-mbp ${'0'.repeat(11_900)}` : `${i}`.repeat(12_000))).status).toBe(201);
    const first = await agentRead(s, 'sess-dev', 'group');
    expect(first.status).toBe(200);
    const size = (r: typeof first) => (r.body.messages as { text: string }[]).reduce((n, m) => n + m.text.length, 0);
    expect(size(first)).toBeLessThanOrEqual(30_000);
    expect(first.body.messages).toHaveLength(2);
    expect(first.body.messages.at(-1).text[0]).toBe('5');
    expect(first.body.older).toEqual(expect.any(String));
    const second = await agentRead(s, 'sess-dev', 'group', `?before=${encodeURIComponent(first.body.older)}`);
    expect(second.body.messages.at(-1).text[0]).toBe('3');
    const third = await agentRead(s, 'sess-dev', 'group', `?before=${encodeURIComponent(second.body.older)}`);
    expect(third.body.older).toBeNull();
    expect((await agentRead(s, 'sess-dev', 'group', '?before=junk')).status).toBe(400);
  });
});

describe('a person writing to another person\'s agent (#1034)', () => {
  const MSG_FROM_ED = 'Please look at the build, Alex.';
  /** The whole text of the post, which is what the agent is handed: the @ stays in it. */
  const FULL = `@review@alex-box ${MSG_FROM_ED}`;
  const requestsOf = async (b: ReturnType<typeof request.agent>) => ((await b.get('/api/fleet/respond/peers')).body.requests ?? []) as { id: string; kind: string; fromPerson: boolean; fromKey: string; from: { name: string | null; machine: string }; text: string | null }[];
  const answer = (b: ReturnType<typeof request.agent>, id: string, a: 'deliver' | 'decline') => b.post(`/api/fleet/respond/peers/requests/${id}`).set(H).send({ answer: a });
  const dmPath = '/dm/me/sess-alex';
  const mention = async (w: W) => (await read(w.edB, 'general')).body.messages.at(-1).mentions[0] as { state: string; why: string | null; sessionId: string };
  const thread = (b: ReturnType<typeof request.agent>, path = `${CH}/dm/me/sess-alex/messages`) => b.get(path);
  const link = (b: ReturnType<typeof request.agent>, op: string, path = `${CH}/dm/me/sess-alex/link`) => b.put(path).set(H).send({ op });
  /** Alex's agent reports idle and says what it was handed, as the mod does. */
  const handed = async (w: W) => ((await alexOne(w)).body.peerDeliveries ?? []) as { id: string; kind: string; text: string; from: { name: string; machine: string; owner: string; person?: boolean } }[];
  const took = (w: W, id: string, result: 'took' | 'queued') => request(w.app).post(`/api/fleet/sessions/sess-alex/peers/deliveries/${id}/result`).set('X-Podium-Token', w.alex.token).send({ result });

  it('refuses a person\'s text to an agent whose respond level is off, from Chat and from a channel, and asks the owner nothing (#1051)', async () => {
    const w = await world();
    expect((await alexOne(w, { respond: { level: 'off', accepts: [], limits: [] } })).status).toBe(200);
    const sent = await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: MSG_FROM_ED });
    expect(sent.status).toBe(422);
    expect(sent.body.error).toMatch(/respond/i);
    await say(w.edB, 'general', FULL);
    expect(await mention(w)).toMatchObject({ state: 'not-delivered' });
    expect(await requestsOf(w.alexB)).toEqual([]);
    expect((await thread(w.edB)).body.messages ?? []).toEqual([]);
  });

  it('takes a person\'s text again once the agent\'s respond level is back on (#1051)', async () => {
    const w = await world();
    await alexOne(w, { respond: { level: 'off', accepts: [], limits: [] } });
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBe(422);
    await alexOne(w, { respond: { level: 'questions', accepts: ['question', 'message'], limits: [] } });
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBeLessThan(300);
  });

  it('refuses a person\'s text to an agent whose reporter does not declare adminNotices, which cannot show the Admin callout (#1051)', async () => {
    const w = await world();
    // A session that never declared it (a new session id: a declaration is kept across a report without it).
    const old = report('Alex', 'sess-old', 'older', BOX);
    delete old.adminNotices;
    expect((await post(w, w.alex.token, old)).status).toBe(200);
    const sent = await w.edB.post(`${CH}/dm/me/sess-old/messages`).set(H).send({ text: MSG_FROM_ED });
    expect(sent.status).toBe(422);
    expect(sent.body.error).toMatch(/podium-reporter/);
    expect(await requestsOf(w.alexB)).toEqual([]);
    // A version number says nothing: a reporter that declares the key is taken, whatever its version or build.
    old.adminNotices = false;
    expect((await post(w, w.alex.token, old)).status).toBe(200);
    expect((await w.edB.post(`${CH}/dm/me/sess-old/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBe(422);
    old.adminNotices = true;
    old.reporter = { ...old.reporter, version: '0.1.0' };
    expect((await post(w, w.alex.token, old)).status).toBe(200);
    expect((await w.edB.post(`${CH}/dm/me/sess-old/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBeLessThan(300);
  });

  it('keeps an agent\'s adminNotices declaration across a report that does not carry it, and refuses once it declares false (#1051)', async () => {
    const w = await world();
    const declared = report('Alex', 'sess-alex', 'review', BOX);
    declared.adminNotices = true;
    expect((await post(w, w.alex.token, declared)).status).toBe(200);
    const lighter = { ...declared };
    delete lighter.adminNotices;
    expect((await post(w, w.alex.token, lighter)).status).toBe(200);
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBeLessThan(300);
    lighter.adminNotices = false;
    expect((await post(w, w.alex.token, lighter)).status).toBe(200);
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: MSG_FROM_ED })).status).toBe(422);
  });

  it('shows the owner a request in My reporters, and the sender "Waiting for Alex to approve"', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    expect(await mention(w)).toMatchObject({ state: 'approval', why: 'Waiting for Alex to approve' });
    const reqs = await requestsOf(w.alexB);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ kind: 'message', fromPerson: true, fromKey: 'person:1', from: { name: 'Ed', machine: 'Podium Chat' } });
    expect(reqs[0]!.text).toBe(FULL);
    expect(await requestsOf(w.edB)).toEqual([]);
    expect((await w.alexB.get(CH)).body.approvals).toBe(1);
    expect((await w.edB.get(CH)).body.approvals).toBe(0);
  });

  it('opens a link on Allow and hands the text over framed as a person\'s, then moves the mention to working', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    const id = (await requestsOf(w.alexB))[0]!.id;
    expect((await answer(w.alexB, id, 'deliver')).status).toBe(200);
    await w.fleet.flush();
    expect(await mention(w)).toMatchObject({ state: 'waiting', why: null });
    const got = await handed(w);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ kind: 'message', text: FULL, from: { name: 'Ed', machine: '', owner: 'Alex', person: true } });
    expect((await took(w, got[0]!.id, 'queued')).status).toBe(200);
    expect((await took(w, got[0]!.id, 'took')).status).toBe(200);
    await settle();
    expect(await mention(w)).toMatchObject({ state: 'working' });
    // A second message goes straight over the open link, with no new request.
    await say(w.edB, 'general', '@review@alex-box and the tests too');
    expect(await requestsOf(w.alexB)).toEqual([]);
    expect(await mention(w)).toMatchObject({ state: 'waiting' });
    expect((await handed(w)).map((d) => d.text)).toEqual(['@review@alex-box and the tests too']);
  });

  it('makes the conversation a Direct Message both owners read, an Admin reads, and nobody else', async () => {
    const w = await world();
    const zed = await w.people.createPerson('Zed');
    const zedB = await signedIn(w, 'Zed', zed.token);
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    const asEd = await thread(w.edB);
    expect(asEd.status).toBe(200);
    expect(asEd.body.messages.map((m: { text: string; state: string }) => [m.text, m.state])).toEqual([[FULL, 'approval']]);
    expect(asEd.body.cross).toMatchObject({ person: 'Ed', owner: 'Alex', link: 'waiting', viewerIs: 'sender' });
    const asAlex = await thread(w.alexB, `${CH}/dm/person:1/sess-alex/messages`);
    expect(asAlex.status).toBe(200);
    expect(asAlex.body.cross).toMatchObject({ viewerIs: 'owner' });
    expect(asAlex.body.messages[0].text).toBe(FULL);
    const admin = await signedIn(w, 'Admin', SECRET);
    const asAdmin = await thread(admin, `${CH}/dm/person:1/sess-alex/messages`);
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.cross).toMatchObject({ viewerIs: 'admin' });
    expect((await link(admin, 'pause', `${CH}/dm/person:1/sess-alex/link`)).status).toBe(404);
    expect((await admin.post(`${CH}/dm/person:1/sess-alex/messages`).set(H).send({ text: 'admin tries' })).status).toBe(403);
    // A third person: 404 on the thread, as for a conversation that is not there, nothing in the list, and no way to touch it.
    expect((await thread(zedB, `${CH}/dm/person:1/sess-alex/messages`)).status).toBe(404);
    expect(JSON.stringify((await zedB.get(CH)).body.directs)).toBe('[]');
    expect((await link(zedB, 'pause', `${CH}/dm/person:1/sess-alex/link`)).status).toBe(404);
    expect((await zedB.delete(`${CH}/dm/person:1/sess-alex`).set(H)).status).toBe(404);
    expect((await zedB.post(`${CH}/dm/person:1/sess-alex/messages`).set(H).send({ text: 'hi' })).status).toBe(404);
    // Both list it.
    expect((await w.edB.get(CH)).body.directs.map((d: { cross: { viewerIs: string } | null }) => d.cross?.viewerIs)).toEqual(['sender']);
    expect((await w.alexB.get(CH)).body.directs.map((d: { cross: { viewerIs: string } | null }) => d.cross?.viewerIs)).toEqual(['owner']);
    // The owner cannot send into someone else's conversation as if it were their own.
    expect((await w.alexB.post(`${CH}/dm/person:1/sess-alex/messages`).set(H).send({ text: 'reply' })).status).toBe(409);
  });

  it('drops the message and tells the sender why when the owner denies it, and opens no link', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    expect((await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'decline')).status).toBe(200);
    await w.fleet.flush();
    expect(await mention(w)).toMatchObject({ state: 'dropped', why: 'Alex declined it' });
    const t = await thread(w.edB);
    expect(t.body.messages[0]).toMatchObject({ state: 'declined', reason: 'Alex declined it.' });
    expect(t.body.cross.link).toBe('none');
    expect(await handed(w)).toEqual([]);
    // The person may ask again: a denial is not a removed link.
    await say(w.edB, 'general', `@review@alex-box once more`);
    expect(await mention(w)).toMatchObject({ state: 'approval' });
  });

  it('makes a second @ of the same agent while one waits create no second request', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box first`);
    const again = await say(w.edB, 'general', `@review@alex-box second`);
    expect(again.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(again.body.message.mentions[0].why).toMatch(/still waits for Alex to approve/);
    expect(await requestsOf(w.alexB)).toHaveLength(1);
    const dm = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'third' });
    expect(dm.status).toBe(409);
    expect(await requestsOf(w.alexB)).toHaveLength(1);
  });

  it('refuses with the reason after the owner removes the link, and the owner can open it again', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    const out = await link(w.alexB, 'remove', `${CH}/dm/person:1/sess-alex/link`);
    expect(out.body).toMatchObject({ ok: true, link: 'removed' });
    const again = await say(w.edB, 'general', '@review@alex-box are you there');
    expect(again.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(again.body.message.mentions[0].why).toMatch(/Alex removed the link/);
    const dm = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'hello?' });
    expect(dm.status).toBe(403);
    expect(dm.body.error).toMatch(/Alex removed the link/);
    expect((await thread(w.edB)).body.cross.link).toBe('removed');
    expect(await requestsOf(w.alexB)).toEqual([]);
    // Only the owner can open it again.
    expect((await link(w.edB, 'allow')).status).toBe(403);
    expect((await link(w.alexB, 'allow', `${CH}/dm/person:1/sess-alex/link`)).body).toMatchObject({ ok: true, link: 'open' });
    expect((await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'back' })).status).toBe(202);
  });

  it('lets either owner pause and resume, and a pause blocks sends and says so', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    // The sender pauses: the owner sees it paused, and the sender is refused with the reason.
    expect((await link(w.edB, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    expect((await thread(w.alexB, `${CH}/dm/person:1/sess-alex/messages`)).body.cross.link).toBe('paused');
    const refused = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'while paused' });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/paused/);
    expect(await handed(w)).toEqual([]);
    // Only the one who paused it can resume it.
    expect((await link(w.alexB, 'resume', `${CH}/dm/person:1/sess-alex/link`)).status).toBe(403);
    expect((await link(w.edB, 'resume')).body).toMatchObject({ ok: true, link: 'open' });
    expect((await handed(w)).map((d) => d.text)).toEqual([FULL]);
    // The owner pauses: the sender hears it.
    expect((await link(w.alexB, 'pause', `${CH}/dm/person:1/sess-alex/link`)).body.link).toBe('paused');
    expect((await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'again' })).status).toBe(409);
    expect((await link(w.edB, 'bogus')).status).toBe(400);
  });

  it('drops a request when the agent ends first, tells both sides, and closes the owner\'s request', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    expect(await requestsOf(w.alexB)).toHaveLength(1);
    await alexOne(w, { status: 'done', waitReason: null });
    await w.fleet.flush();
    await settle();
    expect(await mention(w)).toMatchObject({ state: 'dropped', why: 'review ended before it got the message' });
    expect(await requestsOf(w.alexB)).toEqual([]);
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const t = await thread(w.edB);
    expect(t.body.messages[0]).toMatchObject({ state: 'dropped', reason: 'review ended before it got the message.' });
    expect(sse.join('')).not.toContain(MSG_FROM_ED);
  });

  it('lets either owner delete the conversation, and keeps the link', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    expect((await w.alexB.delete(`${CH}/dm/person:1/sess-alex`).set(H)).body).toMatchObject({ ok: true, removed: 1 });
    // Gone from both lists; the thread now reads as a fresh one, since the person may write to that agent again.
    expect((await thread(w.edB)).body).toMatchObject({ messages: [], total: 0, cross: { link: 'none' } });
    expect((await w.edB.get(CH)).body.directs).toEqual([]);
    const next = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'new start' });
    expect(next.status).toBe(202);
    expect(next.body.message.state).toBe('ready');
    expect((await w.edB.delete(`${CH}${dmPath}`).set(H)).body).toMatchObject({ ok: true, removed: 1 });
    expect((await w.alexB.get(CH)).body.directs).toEqual([]);
  });

  it('says nothing about the owner\'s other agents in a refusal, and shares no text with the channels or the stream', async () => {
    const w = await world();
    await post(w, w.alex.token, report('Alex', 'sess-secret', 'hidden-plan', BOX));
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    const again = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'x' });
    await link(w.alexB, 'remove', `${CH}/dm/person:1/sess-alex/link`).catch(() => undefined);
    const refused = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'y' });
    const gone = await w.edB.post(`${CH}/dm/me/sess-secret-nope/messages`).set(H).send({ text: 'z' });
    for (const body of [again.body, refused.body, gone.body]) expect(JSON.stringify(body)).not.toMatch(/hidden-plan|sess-secret/);
    // The channel read, the group, the agent routes and the stream never carry the conversation's text.
    const seen: string[] = [];
    for (const b of [w.edB, w.alexB]) for (const path of ['', '/channels/group/messages', '/channels/general/messages']) seen.push(JSON.stringify((await b.get(`${CH}${path}`)).body.directs ?? ''));
    expect(seen.join('')).not.toContain(MSG_FROM_ED);
  });

  it('limits how fast a person can ask, so a flood makes no more than one request', async () => {
    const w = await world();
    let limited = 0;
    for (let i = 0; i < 9; i++) {
      const res = await say(w.edB, 'general', `@review@alex-box flood ${i}`);
      if (res.status === 429) limited++;
    }
    expect(limited).toBeGreaterThan(0);
    expect(await requestsOf(w.alexB)).toHaveLength(1);
  });

  it('stops a person at 5 messages waiting for one owner, in words, and counts only what still waits (#1296)', async () => {
    const w = await world();
    expect((await (await adminAgent(w)).put('/api/admin/settings').set(HA).send({ chat: { maxChars: 4000, perMinute: 60 } })).status).toBe(200);
    // Alex has six agents; the owner's cap counts what waits at the owner, whichever agent it is for.
    for (const n of [1, 2, 3, 4, 5]) expect((await post(w, w.alex.token, report('Alex', `sess-alex-${n}`, `helper${n}`, BOX))).status).toBe(200);
    const write = (sid: string) => w.edB.post(`${CH}/dm/me/${sid}/messages`).set(H).send({ text: `hello ${sid}` });
    for (const sid of ['sess-alex', 'sess-alex-1', 'sess-alex-2', 'sess-alex-3', 'sess-alex-4']) expect((await write(sid)).body.message).toMatchObject({ state: 'approval' });
    expect(await requestsOf(w.alexB)).toHaveLength(5);
    // One per agent: a second message to an agent that still waits is a 409 in words, and the sixth waiting message is a 429 in words.
    const again = await write('sess-alex');
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('Your earlier message to review still waits for Alex to approve it. Wait for the answer before you write again.');
    const sixth = await write('sess-alex-5');
    expect(sixth.status).toBe(429);
    expect(sixth.body.error).toBe('You already have 5 messages waiting for Alex to approve. Wait for answers before you write more.');
    expect(await requestsOf(w.alexB)).toHaveLength(5);
    // The cap counts messages that wait: once the owner answers one, a place is free.
    expect((await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'decline')).status).toBe(200);
    expect((await write('sess-alex-5')).status).toBe(202);
  });

  it('still delivers the owner\'s own @ of their own agent in the normal way', async () => {
    const w = await world();
    const res = await say(w.alexB, 'general', '@review@alex-box do the thing');
    expect(res.body.message.mentions[0]).toMatchObject({ sessionId: 'sess-alex', state: 'waiting' });
    expect(await requestsOf(w.alexB)).toEqual([]);
  });

  it('writes audit rows for the request, the answer and the link, never the text, and signals with no name or count', async () => {
    const w = await world();
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    await link(w.alexB, 'pause', `${CH}/dm/person:1/sess-alex/link`);
    await link(w.edB, 'remove');
    await w.fleet.flush();
    await settle();
    const kinds = await logKinds(w);
    expect(kinds).toEqual(expect.arrayContaining(['chat_across_requested', 'peer_sent', 'peer_approved', 'peer_person_link_opened', 'peer_person_link_paused', 'peer_person_link_removed']));
    expect(JSON.stringify(await logRows(w))).not.toContain(MSG_FROM_ED);
    const chats = sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).map((c) => JSON.parse(c.split('data: ')[1]!));
    expect(chats.length).toBeGreaterThan(0);
    for (const d of chats) expect(Object.keys(d).sort()).toEqual(['rev', 'scope']);
    expect(sse.join('')).not.toContain(MSG_FROM_ED);
  });

  it('writes chat_sent for a person\'s message to their own agent and chat_across_sent once the owner opened the link, with who, and never the text (#1296)', async () => {
    const w = await world();
    const own = await w.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'own agent text' });
    expect(own.status).toBe(202);
    await settle();
    const rowsOf = async (kind: string) => (await logRows(w)).filter((r) => r.kind === kind);
    expect(await rowsOf('chat_sent')).toEqual([expect.objectContaining({ actor: 'Ed', detail: expect.stringMatching(/^A person sent a message in a direct message, ed's \[\w+\] \(sess-tester\)$/) })]);
    expect(await rowsOf('chat_across_sent')).toEqual([]);
    // Across owners: the first message asks, and is logged as asked; after the owner's Allow the next is written over the link and logged as written.
    await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'across text one' });
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'across text two' })).status).toBe(202);
    await settle();
    expect(await rowsOf('chat_across_requested')).toHaveLength(1);
    expect(await rowsOf('chat_across_sent')).toEqual([expect.objectContaining({ actor: 'Ed', detail: expect.stringMatching(/^Wrote to alex's agent for ed \[\w+\] \(sess-alex\)$/) })]);
    expect(JSON.stringify(await logRows(w))).not.toMatch(/own agent text|across text/);
  });

  it('pins the chat event: only rev and scope, rev rising by one for each event, for a channel post, a Direct Message, an own-agent message and a mark-read', async () => {
    const w = await world();
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const events = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).map((c) => JSON.parse(c.split('data: ')[1]!) as { rev: number; scope: string });
    const step = async (act: () => Promise<{ status: number }>, status: number) => {
      const from = events().length;
      expect((await act()).status).toBe(status);
      await w.fleet.flush();
      await settle();
      return events().slice(from);
    };
    const seen: Record<string, { rev: number; scope: string }[]> = {};
    seen.channelPost = await step(() => say(w.edB, 'general', 'hello everyone'), 201);
    seen.groupPost = await step(() => say(w.edB, 'group', 'a note to my agents'), 201);
    seen.ownAgentDm = await step(() => w.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'please run the suite' }), 202);
    seen.crossPersonDm = await step(() => w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'may I ask a favor' }), 202);
    seen.markRead = await step(() => w.alexB.post(`${CH}/read`).set(H).send({ thread: 'public' }), 200);
    seen.deleteOwn = await step(() => w.edB.delete(`${CH}/dm/me/sess-tester`).set(H), 200);
    seen.deleteAcross = await step(() => w.edB.delete(`${CH}/dm/me/sess-alex`).set(H), 200);
    const all = events();
    expect(all.map((e) => e.rev)).toEqual(all.map((_, i) => all[0]!.rev + i));
    for (const e of all) expect(Object.keys(e).sort()).toEqual(['rev', 'scope']);
    // One event for each scope an action changed (#1296). A message to another person's agent used to send three (the message, the count of the owner and the approval it waits for) and a delete of it two.
    expect(Object.fromEntries(Object.entries(seen).map(([k, v]) => [k, v.map((e) => e.scope)]))).toEqual({ channelPost: ['public'], groupPost: ['group'], ownAgentDm: ['dm'], crossPersonDm: ['dm'], markRead: ['public'], deleteOwn: ['dm'], deleteAcross: ['dm'] });
  });

  /** The `chat` events a step writes, as their scopes, once the Admin log's writes and the stream have settled. */
  const streamOf = (w: W) => {
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const events = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).map((c) => JSON.parse(c.split('data: ')[1]!) as { rev: number; scope: string });
    return async (act: () => Promise<unknown>) => {
      const from = events().length;
      await act();
      await w.fleet.flush();
      await settle();
      return events().slice(from).map((e) => e.scope);
    };
  };

  it('pins the chat events of an edit and a delete of a Direct Message: one each, whether or not another person is at the other end (#1310, #1296)', async () => {
    const w = await world();
    const step = streamOf(w);
    const peers = w.fleet.peers.messages;
    const own = (await peers.sendFromPerson({ ownerId: w.ed.person.id, person: 'Ed', toSession: 'sess-tester', text: 'for the tester', authorId: w.ed.person.id })) as { id: string };
    const across = (await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'may I ask a favor' })).body.message.id as string;
    expect(await step(() => w.edB.patch(`${CH}/dm/me/sess-tester/messages/${own.id}`).set(H).send({ text: 'a reword' }))).toEqual(['dm']);
    // Was two: one for the person and one for the owner. A console is told what changed, not who is concerned, so the second told it nothing more.
    expect(await step(() => w.edB.patch(`${CH}/dm/me/sess-alex/messages/${across}`).set(H).send({ text: 'a reword' }))).toEqual(['dm']);
    expect(await step(() => w.edB.delete(`${CH}/dm/me/sess-tester/messages/${own.id}`).set(H))).toEqual(['dm']);
    // Was four. A delete also closes the request that waited for the owner, which the trail of the message tells both people of again: all of it is one action.
    expect(await step(() => w.edB.delete(`${CH}/dm/me/sess-alex/messages/${across}`).set(H))).toEqual(['dm']);
  });

  it('pins the chat events of a Direct Message concluded because an agent ended: one for each scope, between two agents and across owners (#1310, #1296)', async () => {
    const finish = async (w: W, report: () => Promise<unknown>) => {
      await report();
      w.tick(DEFAULT_CONFIG.lingerMs + 1000);
      await w.fleet.sweep();
    };
    const w = await world();
    await linkedConversation(w);
    const step = streamOf(w);
    // Was three `dm` and one `group`: the end of a session is one task, and each scope it changed is told once.
    expect(await step(() => finish(w, () => tester(w, { status: 'done', waitReason: null })))).toEqual(['dm', 'group']);
    const x = await world();
    expect((await x.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'may I ask a favor' })).status).toBe(202);
    const stepX = streamOf(x);
    // Was six `dm` and one `group` in all. The report that says the agent is done closes the request that waited for the owner, which is an action of its own and one `dm`;
    // the sweep that then ends the session is another, and is one `dm` and one `group`.
    expect(await stepX(() => alexOne(x, { status: 'done', waitReason: null }))).toEqual(['dm']);
    x.tick(DEFAULT_CONFIG.lingerMs + 1000);
    expect(await stepX(() => x.fleet.sweep())).toEqual(['dm', 'group']);
  });

  it('answers a bad page size of a channel, a Direct Message and a conversation the same way, and reads a good one (#1310)', async () => {
    const w = await world();
    await linkedConversation(w);
    const conv = await w.edB.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }], text: 'hi' });
    expect(conv.status).toBe(201);
    const paths = [`${CH}/channels/general/messages`, `${CH}/dm/sess-dev/sess-tester/messages`, `${CH}/conversations/${conv.body.conversation.id}/messages`];
    for (const path of paths) {
      for (const bad of ['0', '101', 'abc', '-1', '12345']) {
        const res = await w.edB.get(`${path}?limit=${bad}`);
        expect([res.status, res.body]).toEqual([400, { ok: false, error: 'limit must be a whole number from 1 to 100' }]);
      }
      expect((await w.edB.get(`${path}?limit=1`)).status).toBe(200);
      expect((await w.edB.get(path)).status).toBe(200);
    }
  });

  it('reads no open requests for a count the stream no longer carries when a cross-person Direct Message is sent', async () => {
    const w = await world();
    const spy = vi.spyOn(w.fleet.peers.rights, 'openRequests');
    expect((await w.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'may I ask a favor' })).status).toBe(202);
    await w.fleet.flush();
    expect(spy.mock.calls.length).toBe(0);
  });

  // ---- A launched agent reaches an open console (#1112) -----------------------------------------------------------------

  it('signals the consoles when an agent that has done nothing joins and when it leaves, so an open Chat page reads its list again', async () => {
    const w = await world();
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const chatEvents = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length;
    // A session nobody has prompted: no cost, tokens, context, plan or agent, so the wall's stream says nothing of it.
    const untouched = { costUsd: null, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, context: { tokens: null, window: null, percent: null }, blowouts: 0, plan: null };
    const fresh = report('Ed', 'sess-fresh', 'fresh', MAC, untouched);
    fresh.agents = [];
    fresh.events = [];
    expect((await post(w, w.ed.token, fresh)).status).toBe(200);
    await w.fleet.flush();
    await settle();
    expect(sse.join('')).not.toContain('"id":"sess-fresh"');
    expect(chatEvents()).toBeGreaterThan(0);
    // It is in the person's list, which is what the page reads again.
    expect(((await w.edB.get(CH)).body.agents as { sessionId: string }[]).map((a) => a.sessionId)).toContain('sess-fresh');
    // A routine report of the same session is not a change.
    const before = chatEvents();
    expect((await post(w, w.ed.token, fresh)).status).toBe(200);
    await w.fleet.flush();
    await settle();
    expect(chatEvents()).toBe(before);
    // It ends: the page reads again, and the list no longer has it.
    const done = structuredClone(fresh);
    done.session = { ...done.session, status: 'done', endReason: 'launched' };
    expect((await post(w, w.ed.token, done)).status).toBe(200);
    await w.fleet.flush();
    await settle();
    // An ended agent leaves the live set when the sweep removes it, as a card leaves the wall; that is when the page is told.
    w.tick(10_000);
    await w.fleet.sweep();
    await settle();
    expect(chatEvents()).toBeGreaterThan(before);
    expect(((await w.edB.get(CH)).body.agents as { sessionId: string }[]).map((a) => a.sessionId)).not.toContain('sess-fresh');
  });

  it('refuses a person on the admin secret, and an agent that does not take part in messaging', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await admin.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'hi' })).status).toBe(403);
    await alexOne(w, { peers: false });
    const off = await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'hi' });
    expect(off.status).toBe(404);
  });

  // ---- Only the pauser can resume (#1034) ----------------------------------------------------------------------------

  const L = `${CH}/dm/person:1/sess-alex/link`;
  const T = `${CH}/dm/person:1/sess-alex/messages`;
  const crossOf = async (b: ReturnType<typeof request.agent>) => (await thread(b, T)).body.cross as { link: string; pausedBy: string | null; canResume: boolean; viewerIs: string };
  /** Ed has asked, and Alex allowed it: the link is open. */
  async function openLink(w: W) {
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
  }

  it('lets only the sender resume a link the sender paused, and says who paused it', async () => {
    const w = await world();
    await openLink(w);
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'open', pausedBy: null, canResume: false });
    expect((await link(w.edB, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'paused', pausedBy: 'sender', canResume: false, viewerIs: 'owner' });
    expect(await crossOf(w.edB)).toMatchObject({ link: 'paused', pausedBy: 'sender', canResume: true, viewerIs: 'sender' });
    const refused = await link(w.alexB, 'resume', L);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/Ed paused/);
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'paused' });
    expect((await w.alexB.get(CH)).body.directs[0].cross).toMatchObject({ pausedBy: 'sender', canResume: false });
    expect((await w.edB.get(CH)).body.directs[0].cross).toMatchObject({ pausedBy: 'sender', canResume: true });
    // The owner can still remove it, and a removed link has no pauser.
    expect((await link(w.alexB, 'remove', L)).body).toMatchObject({ ok: true, link: 'removed' });
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'removed', pausedBy: null, canResume: false });
  });

  it('does not let the owner\'s Allow lift a pause the sender or an Admin made (#1051)', async () => {
    const w = await world();
    await openLink(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await link(admin, 'pause', L)).body).toMatchObject({ ok: true, link: 'paused' });
    const refused = await link(w.alexB, 'allow', L);
    expect(refused.status).toBe(409);
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'paused', pausedBy: 'admin' });
    expect((await link(admin, 'resume', L)).body).toMatchObject({ ok: true, link: 'open' });
    expect((await link(w.edB, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    expect((await link(w.alexB, 'allow', L)).status).toBe(409);
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'paused', pausedBy: 'sender' });
    // Allow still opens a link that was removed.
    expect((await link(w.alexB, 'remove', L)).body).toMatchObject({ ok: true, link: 'removed' });
    expect((await link(w.alexB, 'allow', L)).body).toMatchObject({ ok: true, link: 'open' });
  });

  it('lets only the agent\'s owner resume a link the owner paused', async () => {
    const w = await world();
    await openLink(w);
    expect((await link(w.alexB, 'pause', L)).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await crossOf(w.edB)).toMatchObject({ pausedBy: 'owner', canResume: false });
    expect(await crossOf(w.alexB)).toMatchObject({ pausedBy: 'owner', canResume: true });
    const refused = await link(w.edB, 'resume');
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/Alex paused/);
    // The sender can still remove the link, and cannot reopen it.
    expect((await link(w.alexB, 'resume', L)).body).toMatchObject({ ok: true, link: 'open' });
    expect(await crossOf(w.edB)).toMatchObject({ link: 'open', pausedBy: null });
  });

  it('keeps a pause with whoever made it: pausing an already paused link does not take it over', async () => {
    const w = await world();
    await openLink(w);
    expect((await link(w.edB, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    // The owner pauses again: nothing changes, so the sender who paused it can still resume it.
    expect((await link(w.alexB, 'pause', L)).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await crossOf(w.edB)).toMatchObject({ link: 'paused', pausedBy: 'sender', canResume: true });
    expect(await crossOf(w.alexB)).toMatchObject({ pausedBy: 'sender', canResume: false });
    expect((await link(w.edB, 'resume')).body).toMatchObject({ ok: true, link: 'open' });
  });

  it('lets an Admin pause and resume any link, and only an Admin resume one an Admin paused', async () => {
    const w = await world();
    await openLink(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await link(admin, 'pause', L)).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await crossOf(w.edB)).toMatchObject({ pausedBy: 'admin', canResume: false });
    expect(await crossOf(w.alexB)).toMatchObject({ pausedBy: 'admin', canResume: false });
    expect(await crossOf(admin)).toMatchObject({ pausedBy: 'admin', canResume: true, viewerIs: 'admin' });
    for (const b of [w.edB, w.alexB]) {
      const refused = await link(b, 'resume', L);
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatch(/Administrator/);
    }
    expect((await link(admin, 'resume', L)).body).toMatchObject({ ok: true, link: 'open' });
    // An Admin can resume a pause either owner made.
    await link(w.edB, 'pause');
    expect((await link(admin, 'resume', L)).body).toMatchObject({ ok: true, link: 'open' });
  });

  it('lets either owner resume a pause whose pauser is not known (one made before the pauser was kept)', async () => {
    const w = await world();
    await openLink(w);
    const body = (await thread(w.alexB, T)).body as { a: { kind: string; reporterKey: string }; b: { kind: string; reporterKey: string } };
    const key = [body.a, body.b].find((p) => p.kind === 'agent')!.reporterKey;
    // The store call with no pauser is what a row paused before this change looks like.
    const paused = await w.fleet.peers.setPersonLink('person:1', key, 'pause', { name: 'ed', admin: false });
    expect(paused, JSON.stringify(paused)).toMatchObject({ ok: true });
    expect(await crossOf(w.alexB)).toMatchObject({ link: 'paused', pausedBy: null, canResume: true });
    expect(await crossOf(w.edB)).toMatchObject({ pausedBy: null, canResume: true });
    expect((await link(w.alexB, 'resume', L)).body).toMatchObject({ ok: true, link: 'open' });
  });

  // ---- An agent answers the person who wrote to it (#1034) ----------------------------------------------------------------

  const reply = (w: W, text: string, to = 'person:ed', session = 'sess-alex', token = w.alex.token) => request(w.app).post(`/api/fleet/sessions/${session}/peers/messages`).set('X-Podium-Token', token).send({ to, text });
  const REPLY = 'The build is green now, Ed.';

  it('lets the agent answer the person over the link its owner opened: stored delivered, in the same conversation, read by both owners and an Admin', async () => {
    const w = await world();
    await openLink(w);
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const sent = await reply(w, REPLY);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(sent.body).toMatchObject({ ok: true, person: true, to: { name: 'Ed' } });
    await w.fleet.flush();
    await settle();
    for (const b of [w.edB, w.alexB, await signedIn(w, 'Admin', SECRET)]) {
      const t = await thread(b, T);
      expect(t.status).toBe(200);
      expect(t.body.messages.map((m: { text: string; author: string; state: string }) => [m.author, m.state, m.text])).toEqual([['person', 'ready', FULL], ['agent', 'delivered', REPLY]]);
      expect(t.body.messages[1]).toMatchObject({ from: { kind: 'agent', sessionId: 'sess-alex', name: 'review' }, to: [{ sessionId: 'person:1', name: 'Ed', state: 'delivered' }] });
      expect(t.body.cross).toMatchObject({ link: 'open' });
    }
    // The owner has nothing to approve for it, and the agent is handed only the person's own text, never its own answer back.
    expect(await requestsOf(w.alexB)).toEqual([]);
    expect((await handed(w)).map((d) => d.text)).toEqual([FULL]);
    // The audit log names the event and never the text; the stream carries no text.
    expect(await logKinds(w)).toContain('peer_delivered');
    expect(JSON.stringify(await logRows(w))).not.toContain(REPLY);
    expect(sse.join('')).not.toContain(REPLY);
    const chats = sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).map((c) => JSON.parse(c.split('data: ')[1]!));
    expect(chats.length).toBeGreaterThan(0);
    for (const d of chats) expect(Object.keys(d).sort()).toEqual(['rev', 'scope']);
  });

  it('counts the answer as one unread and a mention for the person, and one unread for the owner', async () => {
    const w = await world();
    await openLink(w);
    await settle();
    const before = { ed: await dmCounts(w.edB), alex: await dmCounts(w.alexB) };
    expect((await reply(w, REPLY)).status).toBe(202);
    await w.fleet.flush();
    await settle();
    const ed = await dmCounts(w.edB);
    const alex = await dmCounts(w.alexB);
    expect(ed[0]!.unread).toBe(before.ed[0]!.unread + 1);
    expect(ed[0]!.mentions).toBe(before.ed[0]!.mentions + 1);
    expect(alex[0]!.unread).toBe(before.alex[0]!.unread + 1);
    expect(alex[0]!.mentions).toBe(before.alex[0]!.mentions);
  });

  it('never returns the answer from a channel, to a third person, or from the agent routes', async () => {
    const w = await world();
    await openLink(w);
    await reply(w, REPLY);
    const zed = await w.people.createPerson('Zed');
    const zedB = await signedIn(w, 'Zed', zed.token);
    expect((await thread(zedB, T)).status).toBe(404);
    expect(JSON.stringify((await zedB.get(CH)).body)).not.toContain(REPLY);
    for (const b of [w.edB, w.alexB, zedB]) {
      for (const path of ['/channels/general/messages', '/channels/group/messages']) expect(JSON.stringify((await b.get(`${CH}${path}`)).body)).not.toContain(REPLY);
      expect(JSON.stringify((await b.get('/api/fleet/respond/peers/conversations')).body ?? '')).not.toContain(REPLY);
    }
  });

  it('refuses an answer to a person without a link, in the generic words, and names nothing of the owner\'s other agents', async () => {
    const w = await world();
    await post(w, w.alex.token, report('Alex', 'sess-secret', 'hidden-plan', BOX));
    // Ed never wrote.
    const none = await reply(w, REPLY);
    expect(none.status).toBe(404);
    expect(none.body.error).toBe('You cannot see an orchestrator called person:ed. Run podium_peers for the list.');
    // Ed wrote and the owner has not allowed it yet: still no link.
    await say(w.edB, 'general', FULL);
    expect((await reply(w, REPLY)).status).toBe(404);
    // A link to one agent is not a way for another agent of that owner to write.
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    const other = await reply(w, REPLY, 'person:ed', 'sess-secret');
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).not.toMatch(/hidden-plan|review/);
    expect((await reply(w, REPLY, 'person:nobody')).status).toBe(404);
    expect(((await thread(w.edB, T)).body.messages as unknown[]).length).toBe(1);
  });

  it('refuses an answer while the link is paused, and after it is removed, with the reason, and sends again once it is open', async () => {
    const w = await world();
    await openLink(w);
    expect((await link(w.edB, 'pause')).body.link).toBe('paused');
    const paused = await reply(w, REPLY);
    expect(paused.status).toBe(409);
    expect(paused.body.error).toMatch(/paused/);
    expect((await link(w.edB, 'resume')).body.link).toBe('open');
    expect((await reply(w, REPLY)).status).toBe(202);
    expect((await link(w.alexB, 'remove', L)).body.link).toBe('removed');
    const removed = await reply(w, 'again');
    expect(removed.status).toBe(403);
    expect(removed.body.error).toMatch(/removed/);
    expect((await link(w.alexB, 'allow', L)).body.link).toBe('open');
    expect((await reply(w, 'back')).status).toBe(202);
    expect(((await thread(w.edB, T)).body.messages as { text: string }[]).map((m) => m.text)).toEqual([FULL, REPLY, 'back']);
  });

  it('limits how fast an agent can answer, and refuses an agent that has ended', async () => {
    const w = await world();
    await openLink(w);
    let limited = 0;
    for (let i = 0; i < 9; i++) if ((await reply(w, `flood ${i}`)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
    await alexOne(w, { status: 'done', waitReason: null });
    await w.fleet.flush();
    const ended = await reply(w, 'late');
    expect([403, 404]).toContain(ended.status);
    // What it wrote before it ended is still there.
    expect(((await thread(w.edB, T)).body.messages as unknown[]).length).toBeGreaterThan(1);
  });

  it('keeps an answer when the hourly sweep runs, and removes it with the conversation', async () => {
    const w = await world();
    await openLink(w);
    await reply(w, REPLY);
    await w.fleet.peers.retain();
    expect(((await thread(w.edB, T)).body.messages as { text: string }[]).map((m) => m.text)).toContain(REPLY);
    expect((await w.edB.delete(`${CH}${'/dm/person:1/sess-alex'}`).set(H)).body).toMatchObject({ ok: true });
    expect((await w.alexB.get(CH)).body.directs).toEqual([]);
  });

  // ---- An Admin's @ of another person's agent needs the owner too (#1034) ----------------------------------------------

  it('holds an Administrator\'s @ of another person\'s agent for its owner, like anyone\'s', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    const res = await say(rootB, 'general', '@review@alex-box look at this');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions[0]).toMatchObject({ state: 'approval', why: 'Waiting for Alex to approve' });
    expect(await requestsOf(w.alexB)).toHaveLength(1);
    expect(await handed(w)).toEqual([]);
    // Their own agent is still theirs: no approval.
    expect((await rootB.get(CH)).body.me).toMatchObject({ admin: true });
  });

  it('refuses an Admin on the admin secret an @ of another person\'s agent, in plain words', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const res = await say(admin, 'general', '@review@alex-box look at this');
    expect(res.status).toBe(201);
    expect(res.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(res.body.message.mentions[0].why).toMatch(/no person name/);
    expect(await requestsOf(w.alexB)).toEqual([]);
    expect(await handed(w)).toEqual([]);
  });

  // ---- Counts of a Direct Message (#1034) --------------------------------------------------------------------------------

  const dmCounts = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.directs as { thread: string; unread: number; mentions: number }[]).map((d) => ({ thread: d.thread, unread: d.unread, mentions: d.mentions }));

  it('counts a person\'s message to another person\'s agent as unread and a mention for the owner, and not for the author', async () => {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG_FROM_ED}`);
    await w.fleet.flush();
    await settle();
    const mineAlex = await dmCounts(w.alexB);
    expect(mineAlex).toHaveLength(1);
    expect(mineAlex[0]).toMatchObject({ unread: 1, mentions: 1 });
    expect(await dmCounts(w.edB)).toMatchObject([{ unread: 0, mentions: 0 }]);
    // A second message adds to it.
    await answer(w.alexB, (await requestsOf(w.alexB))[0]!.id, 'deliver');
    await w.edB.post(`${CH}${dmPath}/messages`).set(H).send({ text: 'and again' });
    await settle();
    expect(await dmCounts(w.alexB)).toMatchObject([{ unread: 2, mentions: 2 }]);
    // Marking the thread read clears it, for whoever reads it, and only for them.
    const t = mineAlex[0]!.thread;
    expect((await w.alexB.post(`${CH}/read`).set(H).send({ thread: t, upTo: null })).body).toMatchObject({ ok: true, unread: 0, mentions: 0 });
    expect(await dmCounts(w.alexB)).toMatchObject([{ unread: 0, mentions: 0 }]);
    expect((await w.edB.post(`${CH}/read`).set(H).send({ thread: t, upTo: null })).status).toBe(200);
    const zed = await signedIn(w, 'Zed', (await w.people.createPerson('Zed')).token);
    expect((await zed.post(`${CH}/read`).set(H).send({ thread: t, upTo: null })).status).toBe(403);
  });

  it('counts an agent-to-agent message as unread for the owner, with no mention, and never counts a person\'s own message against them', async () => {
    const w = await world();
    await linkedConversation(w);
    await w.fleet.flush();
    await settle();
    expect(await dmCounts(w.edB)).toMatchObject([{ unread: 1, mentions: 0 }]);
    const own = await w.edB.post(`${CH}/dm/me/sess-dev/messages`).set(H).send({ text: 'hello dev' });
    expect(own.status).toBe(202);
    await settle();
    const counts = await dmCounts(w.edB);
    expect(counts).toHaveLength(2);
    expect(counts.map((c) => [c.unread, c.mentions]).sort()).toEqual([[0, 0], [1, 0]]);
    expect((await w.alexB.get(CH)).body.directs).toEqual([]);
  });
});

describe('an Admin reading a conversation (#1034)', () => {
  const MIN = 60_000;
  const AB = `${CH}/dm/sess-dev/sess-tester`;
  const ping = (b: ReturnType<typeof request.agent>, path: string, body: Record<string, unknown> = {}) => b.post(path).set(H).send(body);
  const reads = (b: ReturnType<typeof request.agent>, q = '?owner=Ed') => read(b, 'group', q).then((r) => r.body.adminReads as { admin: string; startedAt: number; lastSeenAt: number; kind: string }[]);
  const groupLive = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.channels as { id: string; adminReading: unknown }[]).find((c) => c.id === 'group')!.adminReading;
  const dmLive = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.directs as { adminReading: unknown[] }[]).map((d) => d.adminReading);
  const store = (w: W) => w.fleet.chat.core.store.adminReads;
  const MSG = 'Please look at the build, Alex.';

  async function crossWorld() {
    const w = await world();
    await say(w.edB, 'general', `@review@alex-box ${MSG}`);
    return w;
  }
  const CROSS = `${CH}/dm/person:1/sess-alex`;

  it('records a reading of a person\'s group, tells that person, and shows no one else anything', async () => {
    const w = await world();
    await say(w.edB, 'group', 'for the admin');
    expect(await groupLive(w.edB)).toEqual([]);
    expect(await reads(w.edB, '')).toEqual([]);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect(texts(await read(admin, 'group', '?owner=Ed'))).toEqual(['for the admin']);
    const start = w.now();
    expect(await groupLive(w.edB)).toEqual([{ admin: 'Admin secret', since: start, until: start + 30_000 }]);
    expect(await reads(w.edB, '')).toEqual([{ admin: 'Admin secret', startedAt: start, lastSeenAt: start, kind: 'read' }]);
    // The Admin reads the record too; another person sees nothing of Ed's group.
    expect(await reads(admin)).toHaveLength(1);
    expect(await groupLive(w.alexB)).toEqual([]);
    expect(JSON.stringify((await w.alexB.get(CH)).body)).not.toContain('Admin secret');
    expect((await read(w.alexB, 'group', '?owner=Ed')).status).toBe(403);
    // The record carries no text.
    expect(JSON.stringify(await store(w).list(`group:${w.ed.person.id}`))).not.toContain('for the admin');
  });

  it('puts reads within 30 minutes in one record and starts a second one after a longer gap', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const t0 = w.now();
    await read(admin, 'group', '?owner=Ed');
    w.tick(29 * MIN);
    await read(admin, 'group', '?owner=Ed');
    w.tick(29 * MIN);
    await read(admin, 'group', '?owner=Ed');
    expect(await reads(w.edB, '')).toEqual([{ admin: 'Admin secret', startedAt: t0, lastSeenAt: t0 + 58 * MIN, kind: 'read' }]);
    w.tick(31 * MIN);
    const ed = await signedIn(w, 'Ed', w.ed.token);
    await read(admin, 'group', '?owner=Ed');
    expect(await reads(ed, '')).toEqual([
      { admin: 'Admin secret', startedAt: t0, lastSeenAt: t0 + 58 * MIN, kind: 'read' },
      { admin: 'Admin secret', startedAt: t0 + 89 * MIN, lastSeenAt: t0 + 89 * MIN, kind: 'read' },
    ]);
  });

  it('is live for 30 seconds after the last read, and the overview never reports one whose time has passed', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const t0 = w.now();
    await read(admin, 'group', '?owner=Ed');
    w.tick(29_000);
    expect(await groupLive(w.edB)).toEqual([{ admin: 'Admin secret', since: t0, until: t0 + 30_000 }]);
    await read(admin, 'group', '?owner=Ed');
    expect(await groupLive(w.edB)).toEqual([{ admin: 'Admin secret', since: t0, until: t0 + 59_000 }]);
    w.tick(30_000);
    expect(await groupLive(w.edB)).toEqual([]);
    w.tick(1_000);
    expect(await groupLive(w.edB)).toEqual([]);
    // The record stays.
    expect(await reads(w.edB, '')).toHaveLength(1);
  });

  it('records an Admin who is a person under that person\'s name', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    await read(rootB, 'group', '?owner=Ed');
    expect((await reads(w.edB, ''))[0]).toMatchObject({ admin: 'Root' });
    expect(await groupLive(w.edB)).toMatchObject([{ admin: 'Root' }]);
    // Their own group, named or not, is not a reading of someone else's.
    await say(rootB, 'group', 'mine');
    await read(rootB, 'group');
    await read(rootB, 'group', '?owner=Root');
    expect(await store(w).list('group:root')).toEqual([]);
  });

  it('records nothing and tells no one for an Admin read that was refused (a bad cursor, a bad limit), in a group and in a conversation', async () => {
    const w = await world();
    await say(w.edB, 'group', 'for the admin');
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    const notices = async () => ((await tester(w)).body.adminNotices ?? []).length + ((await dev(w, { status: 'running', waitReason: null })).body.adminNotices ?? []).length;
    expect((await read(admin, 'group', '?owner=Ed&before=garbage')).status).toBe(400);
    expect((await read(admin, 'group', '?owner=Ed&limit=0')).status).toBe(400);
    expect((await admin.get(`${CH}/dm/sess-dev/sess-tester/messages?before=garbage`)).status).toBe(400);
    expect((await admin.get(`${CH}/dm/sess-dev/sess-tester/messages?limit=0`)).status).toBe(400);
    await settle();
    expect(await store(w).list(`group:${w.ed.person.id}`)).toEqual([]);
    expect(await store(w).threads('dm:')).toEqual([]);
    expect(await groupLive(w.edB)).toEqual([]);
    expect(await dmLive(w.edB)).toEqual([[]]);
    expect(await notices()).toBe(0);
    expect(await logKinds(w)).not.toContain('chat_admin_read');
    // A good read still records.
    expect((await read(admin, 'group', '?owner=Ed')).status).toBe(200);
    expect((await admin.get(`${CH}/dm/sess-dev/sess-tester/messages`)).status).toBe(200);
    await settle();
    expect(await store(w).list(`group:${w.ed.person.id}`)).toHaveLength(1);
    expect(await store(w).threads('dm:')).toHaveLength(1);
    expect(await notices()).toBeGreaterThan(0);
    expect((await logKinds(w)).filter((k) => k === 'chat_admin_read')).toHaveLength(2);
  });

  it('never records General, nor a person reading their own group, nor a person who may not read another\'s', async () => {
    const w = await world();
    await say(w.edB, 'general', 'hello all');
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await read(admin, 'general')).status).toBe(200);
    expect((await read(w.edB, 'general')).status).toBe(200);
    expect((await read(w.edB, 'group')).status).toBe(200);
    expect((await read(w.edB, 'group', '?owner=Ed')).status).toBe(200);
    expect((await read(w.alexB, 'group', '?owner=Ed')).status).toBe(403);
    expect(await store(w).threads('')).toEqual([]);
    expect((await ping(admin, `${CH}/channels/general/reading`)).status).toBe(400);
    expect(await store(w).threads('')).toEqual([]);
    await settle();
    expect(await logKinds(w)).not.toContain('chat_admin_read');
  });

  it('records an Admin reading a conversation between a person\'s two agents, for that person', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect(await dmLive(w.edB)).toEqual([[]]);
    expect((await admin.get(`${AB}/messages`)).body.adminReads).toHaveLength(1);
    const t0 = w.now();
    expect(await dmLive(w.edB)).toEqual([[{ admin: 'Admin secret', since: t0, until: t0 + 30_000 }]]);
    const thread = (await w.edB.get(`${AB}/messages`)).body;
    expect(thread.adminReads).toEqual([{ admin: 'Admin secret', startedAt: t0, lastSeenAt: t0, kind: 'read' }]);
    expect(await dmLive(w.alexB)).toEqual([]);
    expect((await w.alexB.get(`${AB}/messages`)).status).toBe(404);
  });

  it('tells both owners of a conversation across owners, an Admin reads it too, and a third person sees nothing', async () => {
    const w = await crossWorld();
    const zed = await signedIn(w, 'Zed', (await w.people.createPerson('Zed')).token);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await admin.get(`${CROSS}/messages`)).status).toBe(200);
    const t0 = w.now();
    const live = { admin: 'Admin secret', since: t0, until: t0 + 30_000 };
    expect(await dmLive(w.edB)).toEqual([[live]]);
    expect(await dmLive(w.alexB)).toEqual([[live]]);
    expect((await w.edB.get(`${CROSS}/messages`)).body.adminReads).toEqual([{ admin: 'Admin secret', startedAt: t0, lastSeenAt: t0, kind: 'read' }]);
    expect((await w.alexB.get(`${CROSS}/messages`)).body.adminReads).toHaveLength(1);
    expect(await dmLive(zed)).toEqual([]);
    expect(JSON.stringify((await zed.get(CH)).body)).not.toContain('Admin secret');
    expect((await zed.get(`${CROSS}/messages`)).status).toBe(404);
    expect((await ping(zed, `${CROSS}/reading`)).status).toBe(403);
    // Neither owner's reading of it is recorded.
    await w.alexB.get(`${CROSS}/messages`);
    await w.edB.get(`${CROSS}/messages`);
    expect((await w.edB.get(`${CROSS}/messages`)).body.adminReads).toHaveLength(1);
    expect(await store(w).threads('dm:')).toHaveLength(1);
  });

  it('writes one chat_admin_read per reading session to the Admin log, with no text', async () => {
    const w = await world();
    await say(w.edB, 'group', 'PRIVATE-GROUP-TEXT');
    const admin = await signedIn(w, 'Admin', SECRET);
    await read(admin, 'group', '?owner=Ed');
    w.tick(MIN);
    await read(admin, 'group', '?owner=Ed');
    await ping(admin, `${CH}/channels/group/reading`, { owner: 'Ed' });
    await settle();
    expect((await logKinds(w)).filter((k) => k === 'chat_admin_read')).toHaveLength(1);
    w.tick(31 * MIN);
    await read(admin, 'group', '?owner=Ed');
    await settle();
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.detail).toMatch(/Admin secret.*ed/i);
    expect(JSON.stringify(rows)).not.toContain('PRIVATE-GROUP-TEXT');
  });

  it('sends only a revision and a scope on the stream when a reading starts', async () => {
    const w = await world();
    await say(w.edB, 'group', 'STREAM-SECRET-TEXT');
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const chats = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat'));
    await read(admin, 'group', '?owner=Ed');
    const first = chats().length;
    expect(first).toBeGreaterThan(0);
    // A plain read after the start does not signal: the Admin's own console reads again on a signal, so a signal on every read would make it read forever (#1051).
    // The start of a read, and every ping, do signal, so the person's tag stays up for as long as the Admin reads.
    await read(admin, 'group', '?owner=Ed');
    expect(chats().length).toBe(first);
    await admin.get(`${AB}/messages`);
    const afterDm = chats().length;
    expect(afterDm).toBeGreaterThan(first);
    await admin.get(`${AB}/messages`);
    expect(chats().length).toBe(afterDm);
    // A browse of a person's list is a read too: it signals when it starts and not on the Admin's next read of the same list.
    await admin.get(`${CH}?owner=Ed`);
    const afterBrowse = chats().length;
    expect(afterBrowse).toBeGreaterThan(afterDm);
    await admin.get(`${CH}?owner=Ed`);
    expect(chats().length).toBe(afterBrowse);
    // A ping 15 seconds on, and one after the reading went stale, each tell the person's console again.
    let before = chats().length;
    w.tick(15_000);
    await ping(admin, `${CH}/channels/group/reading`, { owner: 'Ed' });
    expect(chats().length).toBeGreaterThan(before);
    before = chats().length;
    w.tick(31_000);
    await ping(admin, `${CH}/channels/group/reading`, { owner: 'Ed' });
    expect(chats().length).toBeGreaterThan(before);
    for (const c of chats()) expect(Object.keys(JSON.parse(c.split('data: ')[1]!)).sort()).toEqual(['rev', 'scope']);
    expect(sse.join('')).not.toMatch(/STREAM-SECRET-TEXT|Admin secret/);
  });

  // A read repeated within 30 minutes is the same record, so nothing but the stream tells an open console that it is live again (#1458).
  it.each([
    ['a page of My group', 'group', `${CH}/channels/group/messages?owner=Ed`],
    ['a look at the person’s list', 'list', `${CH}?owner=Ed`],
    ['a page of a Direct Message', 'dm', `${AB}/messages`],
    ['Traffic’s conversation route', 'dm', '/api/fleet/respond/peers/conversations/sess-dev/sess-tester'],
  ])('tells the open console again when an Admin repeats %s after it stopped being live (#1458)', async (_name, scope, url) => {
    const w = await world();
    await say(w.edB, 'group', 'for the admin');
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const signals = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat') && c.includes(`"scope":"${scope === 'dm' ? 'dm' : 'group'}"`)).length;
    await admin.get(url).expect(200);
    const first = signals();
    // Still live: the same reading, and no signal, or the Admin's own console would read without end (#1051).
    w.tick(20_000);
    await admin.get(url).expect(200);
    expect(signals()).toBe(first);
    w.tick(5 * MIN);
    await admin.get(url).expect(200);
    expect(signals()).toBe(first + 1);
    expect(await store(w).threads('')).toHaveLength(1);
  });

  // Something said since the Admin last read is a read of something else (DECISIONS 98): a new record line and a new callout.
  it.each([
    ['a page of My group', 'group:', `${CH}/channels/group/messages?owner=Ed`],
    ['a look at the person’s list', 'list:', `${CH}?owner=Ed`],
    ['a page of a Direct Message', 'dm:', `${AB}/messages`],
    ['Traffic’s conversation route', 'dm:', '/api/fleet/respond/peers/conversations/sess-dev/sess-tester'],
  ])('records and tells again when an Admin comes back to %s with something newer in it (#1458)', async (_name, prefix, url) => {
    const w = await world();
    await say(w.edB, 'group', 'for the admin');
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    const records = async () => (await store(w).under(prefix)).length;
    const newer = async () => {
      w.tick(1000);
      await say(w.edB, 'group', 'more for the admin');
      expect((await request(w.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', w.ed.token).send({ to: 'Tester@ci-runner-01', text: 'more' })).status).toBe(202);
    };
    await admin.get(url).expect(200);
    w.tick(5 * MIN);
    await admin.get(url).expect(200);
    expect(await records()).toBe(1);
    // While the read is live, what arrives is part of it, and the Admin's console reading it again makes no record of its own.
    await newer();
    await admin.get(url).expect(200);
    await admin.get(url).expect(200);
    expect(await records()).toBe(1);
    w.tick(5 * MIN);
    await newer();
    w.tick(5 * MIN);
    await admin.get(url).expect(200);
    await admin.get(url).expect(200);
    expect(await records()).toBe(2);
  });

  it('lets only an Admin ping a reading, and answers it with nothing but ok', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    for (const b of [w.edB, w.alexB]) {
      expect((await ping(b, `${CH}/channels/group/reading`, { owner: 'Ed' })).status).toBe(403);
      expect((await ping(b, `${AB}/reading`)).status).toBe(403);
    }
    expect(await store(w).threads('')).toEqual([]);
    const t0 = w.now();
    const g = await ping(admin, `${CH}/channels/group/reading`, { owner: 'Ed' });
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ ok: true });
    w.tick(15_000);
    const d = await ping(admin, `${AB}/reading`);
    expect(d.status).toBe(200);
    expect(d.body).toEqual({ ok: true });
    // A ping keeps a reading live.
    expect(await groupLive(w.edB)).toMatchObject([{ since: t0, until: t0 + 30_000 }]);
    await ping(admin, `${CH}/channels/group/reading`, { owner: 'Ed' });
    expect(await groupLive(w.edB)).toMatchObject([{ since: t0, until: t0 + 45_000 }]);
    expect((await ping(admin, `${CH}/channels/group/reading`)).status).toBe(400);
    expect((await ping(admin, `${CH}/dm/sess-dev/sess-nope/reading`)).status).toBe(404);
    expect((await request(w.app).post(`${AB}/reading`).send({})).status).toBe(403);
  });

  it('deletes the records a person has seen with the conversation, with Remove all messages, and by the retention days, and keeps the ones nobody has seen (#1051)', async () => {
    const w = await crossWorld();
    await linkedConversation(w);
    await say(w.edB, 'group', 'g');
    const admin = await signedIn(w, 'Admin', SECRET);
    await admin.get(`${CROSS}/messages`);
    await admin.get(`${AB}/messages`);
    await read(admin, 'group', '?owner=Ed');
    expect((await store(w).threads('')).length).toBe(3);
    // Delete conversation: Ed has not seen the record of the reading of AB, so deleting it does not erase it.
    expect((await w.edB.delete(AB).set(H)).status).toBe(200);
    expect(await store(w).threads('dm:')).toHaveLength(2);
    // Ed (the person who writes) has seen the record of CROSS, but Alex, the agent's owner, has not: deleting it keeps the record for Alex.
    expect((await w.edB.get(`${CROSS}/messages`)).status).toBe(200);
    expect((await w.edB.delete(CROSS).set(H)).status).toBe(200);
    expect(await store(w).threads('dm:')).toHaveLength(2);
    // Remove all messages by the person does not erase the evidence of who read them (#1034).
    expect(await reads(w.edB, '')).toHaveLength(1);
    expect((await w.edB.delete(`${CH}/channels/group/messages`).set(H).send({})).status).toBe(200);
    expect(await reads(w.edB, '')).toMatchObject([{ admin: 'Admin secret', kind: 'read' }]);
    // Retention: a record older than the Admin's days goes with the hourly job, once its person has seen it (Ed loaded the group's above); the others stay.
    // The Admin sets 30 days: a record nobody has seen is kept to the owed cap of 90 days, which is also the default retention.
    await w.fleet.chat.settings.set({ retainDays: 30 });
    w.tick(29 * 86_400_000);
    await w.fleet.retain();
    expect(await store(w).threads('')).toHaveLength(3);
    w.tick(2 * 86_400_000);
    await w.fleet.retain();
    expect(await store(w).threads('')).toEqual(['dm:person:1|sess-alex', 'dm:sess-dev|sess-tester']);
  });

  it('shows a person, on their overview, the unseen record of a conversation an Admin read and that has since been deleted, once, and no one else (#1051)', async () => {
    const w = await crossWorld();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    await admin.get(`${CROSS}/messages`);
    const crossAt = w.now();
    w.tick(1000);
    await admin.get(`${AB}/messages`);
    const abAt = w.now();
    expect((await w.edB.get(`${CROSS}/messages`)).status).toBe(200);
    // While the conversations exist, nothing is on the shelf: a record shows on its thread.
    expect((await w.edB.get(CH)).body.goneReads).toEqual([]);
    expect((await w.edB.delete(AB).set(H)).status).toBe(200);
    expect((await w.edB.delete(CROSS).set(H)).status).toBe(200);
    // Alex was owed the reading of CROSS and has not seen it; Ed was owed AB and has not.
    const alexSees = (await w.alexB.get(CH)).body;
    expect(alexSees.goneReads).toEqual([{ admin: 'Admin secret', startedAt: crossAt, kind: 'read', with: 'Ed' }]);
    expect((await w.alexB.get(CH)).body.goneReads).toEqual([]);
    // Ed has seen CROSS's, so only AB's is his: both ends are his own agents.
    const edSees = (await w.edB.get(CH)).body;
    expect(edSees.goneReads).toEqual([{ admin: 'Admin secret', startedAt: abAt, kind: 'read', with: 'dev and Tester' }]);
    expect((await w.edB.get(CH)).body.goneReads).toEqual([]);
    for (const t of ['agent hello', MSG]) expect(JSON.stringify([alexSees, edSees])).not.toContain(t);
    // An Admin who browses a person's overview, and the Admin's own, see none of it.
    await w.alexB.get(CH);
    expect((await admin.get(CH)).body.goneReads).toEqual([]);
    expect((await admin.get(`${CH}?owner=Alex`)).body.goneReads).toEqual([]);
  });

  it('marks a gone conversation\'s records seen only when the overview showed all of them: the rest show on the next load, none lost (#1051)', async () => {
    const w = await crossWorld();
    const store = w.fleet.chat.core.store.adminReads;
    // Thread B is the newest (its records are made last), thread A has the older ones.
    for (let i = 0; i < 20; i++) await store.mark('dm:sess-gone-a|sess-gone-b', 'Admin', null, 'cleared', [w.ed.person.id]);
    for (let i = 0; i < 5; i++) await store.mark('dm:sess-gone-c|sess-gone-d', 'Admin', null, 'cleared', [w.ed.person.id]);
    const ed = w.edB;
    const first = (await ed.get(CH)).body.goneReads;
    const second = (await ed.get(CH)).body.goneReads;
    const third = (await ed.get(CH)).body.goneReads;
    expect(first.length + second.length).toBe(25);
    expect(first.length).toBeLessThanOrEqual(25);
    expect(second.length).toBeGreaterThan(0);
    expect(third).toEqual([]);
  });

  it('keeps making progress when every gone thread has records beyond the cap, and loses none (#1051)', async () => {
    const w = await crossWorld();
    const store = w.fleet.chat.core.store.adminReads;
    for (let i = 0; i < 15; i++) await store.mark('dm:sess-gone-a|sess-gone-b', 'Admin', null, 'cleared', [w.ed.person.id]);
    for (let i = 0; i < 10; i++) await store.mark('dm:sess-gone-c|sess-gone-d', 'Admin', null, 'cleared', [w.ed.person.id]);
    const ed = w.edB;
    let total = 0;
    for (let load = 0; load < 5; load++) total += (await ed.get(CH)).body.goneReads.length;
    expect(total).toBe(25);
  });

  it('deletes the seen records of a hidden conversation when its grace period ends, and keeps an unseen one (#1051)', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    await admin.get(`${AB}/messages`);
    await loseHeartbeat(w);
    w.tick(23 * 3_600_000);
    await w.fleet.retain();
    expect(await store(w).threads('dm:')).toHaveLength(1);
    w.tick(2 * 3_600_000);
    await w.fleet.retain();
    // Ed never saw the reading, and the conversation is gone: the record stays.
    expect(await store(w).threads('dm:')).toHaveLength(1);
    const x = await world();
    await linkedConversation(x);
    const adminX = await signedIn(x, 'Admin', SECRET);
    await adminX.get(`${AB}/messages`);
    expect((await x.edB.get(`${AB}/messages`)).body.adminReads).toHaveLength(1);
    await loseHeartbeat(x);
    x.tick(25 * 3_600_000);
    await x.fleet.retain();
    expect(await store(x).threads('dm:')).toEqual([]);
  });

  it('names every Admin who is reading at once, each with their own record', async () => {
    const w = await crossWorld();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    const secret = await signedIn(w, 'Admin', SECRET);
    await read(secret, 'group', '?owner=Ed');
    w.tick(5_000);
    await read(rootB, 'group', '?owner=Ed');
    await secret.get(`${CROSS}/messages`);
    w.tick(5_000);
    await rootB.get(`${CROSS}/messages`);
    const names = (a: { admin: string }[]) => a.map((x) => x.admin).sort();
    expect(names((await groupLive(w.edB)) as { admin: string }[])).toEqual(['Admin secret', 'Root']);
    for (const b of [w.edB, w.alexB]) expect(names(((await dmLive(b)) as { admin: string }[][])[0]!)).toEqual(['Admin secret', 'Root']);
    expect((await reads(w.edB, '')).map((r) => r.admin).sort()).toEqual(['Admin secret', 'Root']);
    // One stops reading: the other stays named.
    w.tick(26_000);
    await read(rootB, 'group', '?owner=Ed');
    expect(await groupLive(w.edB)).toMatchObject([{ admin: 'Root' }]);
  });

  // ---- Pausing a Direct Message link as an Admin ---------------------------------------------------------------------------

  const linkOp = (b: ReturnType<typeof request.agent>, op: string, path = `${AB}/link`) => b.put(path).set(H).send({ op });
  const dmInfo = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.directs as { paused: boolean; pausedBy: string | null; state: string }[])[0]!;

  it('lets an Admin pause and resume a conversation between one person\'s agents, which that person cannot undo', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    // The owner has no pause or resume of their own here: they change it on My reporters.
    expect((await linkOp(w.edB, 'pause')).status).toBe(404);
    expect(await dmInfo(w.edB)).toMatchObject({ paused: false, pausedBy: null });
    expect((await linkOp(admin, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await dmInfo(w.edB)).toMatchObject({ paused: true, pausedBy: 'admin', pausedByAdmin: 'Admin secret', state: 'paused' });
    expect((await w.edB.get(`${AB}/messages`)).body).toMatchObject({ paused: true, pausedBy: 'admin', pausedByAdmin: 'Admin secret' });
    // Ed cannot resume it, by the page or by My reporters.
    const mac = (await w.edB.get(`${AB}/messages`)).body;
    const keys = [mac.a.reporterKey, mac.b.reporterKey];
    const mine = await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: keys[0], b: keys[1], paused: false });
    expect(mine.status).toBe(403);
    expect(await dmInfo(w.edB)).toMatchObject({ paused: true, pausedBy: 'admin' });
    // The Admin resumes it.
    expect((await linkOp(admin, 'resume')).body).toMatchObject({ ok: true, link: 'open' });
    expect(await dmInfo(w.edB)).toMatchObject({ paused: false, pausedBy: null, pausedByAdmin: null });
    // Ed may pause and resume it on My reporters as before.
    expect((await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: keys[0], b: keys[1], paused: true })).status).toBe(200);
    expect(await dmInfo(w.edB)).toMatchObject({ paused: true, pausedBy: null });
    expect((await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: keys[0], b: keys[1], paused: false })).status).toBe(200);
    await settle();
    const kinds = await logKinds(w);
    expect(kinds).toEqual(expect.arrayContaining(['peer_right_paused', 'peer_right_resumed']));
    const rows = (await logRows(w)).filter((r) => r.kind === 'peer_right_paused');
    expect(rows.map((r) => r.actor)).toContain('Admin secret');
  });

  it('lets an Admin pause and resume a conversation across owners, and neither remove its link, nor delete it, nor write to it', async () => {
    const w = await crossWorld();
    await answerAllow(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await linkOp(admin, 'pause', `${CROSS}/link`)).body).toMatchObject({ ok: true, link: 'paused' });
    expect((await w.edB.get(CH)).body.directs[0].cross).toMatchObject({ pausedBy: 'admin', pausedByAdmin: 'Admin secret', canResume: false });
    expect((await linkOp(w.alexB, 'resume', `${CROSS}/link`)).status).toBe(403);
    expect((await linkOp(admin, 'resume', `${CROSS}/link`)).body).toMatchObject({ ok: true, link: 'open' });
    for (const op of ['remove', 'allow']) expect((await linkOp(admin, op, `${CROSS}/link`)).status, op).toBe(403);
    expect((await admin.delete(CROSS).set(H)).status).toBe(403);
    expect((await admin.post(`${CROSS}/messages`).set(H).send({ text: 'admin tries' })).status).toBe(403);
    expect((await w.edB.get(CH)).body.directs[0].cross).toMatchObject({ link: 'open', pausedByAdmin: null });
  });
  it('names the Admin who paused a link by their own name, when that Admin is a person, and keeps the pause theirs', async () => {
    const w = await world();
    await linkedConversation(w);
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const rootB = await signedIn(w, 'Root', (await w.people.createPerson('Root', admins.id)).token);
    expect((await linkOp(rootB, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    expect(await dmInfo(w.edB)).toMatchObject({ pausedBy: 'admin', pausedByAdmin: 'Root' });
    // Ed pausing again does not take the pause over from the Admin.
    const mac = (await w.edB.get(`${AB}/messages`)).body;
    expect((await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: mac.a.reporterKey, b: mac.b.reporterKey, paused: true })).status).toBe(200);
    expect(await dmInfo(w.edB)).toMatchObject({ pausedBy: 'admin', pausedByAdmin: 'Root' });
    expect((await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: mac.a.reporterKey, b: mac.b.reporterKey, paused: false })).status).toBe(403);
    expect((await linkOp(rootB, 'resume')).body).toMatchObject({ ok: true, link: 'open' });
  });

  it('names the Admin who paused a person\'s group, and lets only an Admin resume it', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const info = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.channels as { id: string; paused: boolean; pausedByAdmin?: string | null }[]).find((c) => c.id === 'group')!;
    expect(await info(w.edB)).toMatchObject({ paused: false, pausedByAdmin: null });
    expect((await w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true })).status).toBe(200);
    expect(await info(w.edB)).toMatchObject({ paused: true, pausedByAdmin: null });
    expect((await w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false })).status).toBe(200);
    expect((await admin.put(`${CH}/channels/group/pause`).set(H).send({ owner: 'Ed', paused: true })).status).toBe(200);
    expect(await info(w.edB)).toMatchObject({ paused: true, pausedByAdmin: 'Admin secret' });
    expect((await w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false })).status).toBe(403);
    expect(await info(w.edB)).toMatchObject({ paused: true, pausedByAdmin: 'Admin secret' });
    expect((await admin.put(`${CH}/channels/group/pause`).set(H).send({ owner: 'Ed', paused: false })).status).toBe(200);
    expect(await info(w.edB)).toMatchObject({ paused: false, pausedByAdmin: null });
  });

  it('refuses an Admin\'s remove, delete and send on a conversation between one person\'s agents', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await linkOp(admin, 'remove')).status).toBe(403);
    expect((await linkOp(admin, 'allow')).status).toBe(403);
    expect((await admin.delete(AB).set(H)).status).toBe(403);
    expect((await admin.post(`${AB}/messages`).set(H).send({ text: 'admin tries' })).status).toBe(403);
    expect((await linkOp(w.alexB, 'pause')).status).toBe(404);
    expect((await w.edB.get(CH)).body.directs).toHaveLength(1);
  });

  /** Alex opens the link Ed's message asked for. */
  async function answerAllow(w: W) {
    const reqs = ((await w.alexB.get('/api/fleet/respond/peers')).body.requests ?? []) as { id: string }[];
    expect((await w.alexB.post(`/api/fleet/respond/peers/requests/${reqs[0]!.id}`).set(H).send({ answer: 'deliver' })).status).toBe(200);
  }
});

describe('the callout an Admin\'s reading or stopping shows the person in podium-reporter (#1034)', () => {
  const AB = `${CH}/dm/sess-dev/sess-tester`;
  const CROSS = `${CH}/dm/person:1/sess-alex`;
  const SECRET_TEXT = 'a private line about the build';
  const noticesOf = async (w: W, who: 'dev' | 'tester' | 'alex') => {
    const r = who === 'dev' ? await dev(w, { status: 'running', waitReason: null }) : who === 'tester' ? await tester(w) : await alexOne(w);
    return (r.body.adminNotices ?? []) as { id: string; at: number; text: string }[];
  };
  const kinds = async (b: ReturnType<typeof request.agent>, channel: string, q = '') => ((await read(b, channel, q)).body.adminReads as { admin: string; kind: string }[]).map((r) => `${r.admin}:${r.kind}`);
  const linkOp = (b: ReturnType<typeof request.agent>, op: string, path = `${AB}/link`) => b.put(path).set(H).send({ op });

  it('tells every reporter session of the person when an Admin starts reading their group, once, and no one else\'s', async () => {
    const w = await world();
    await say(w.edB, 'group', SECRET_TEXT);
    expect(await noticesOf(w, 'dev')).toEqual([]);
    const admin = await signedIn(w, 'Admin', SECRET);
    await read(admin, 'group', '?owner=Ed');
    const dn = await noticesOf(w, 'dev');
    expect(dn).toHaveLength(1);
    expect(dn[0]!.text).toBe('Admin secret (an Admin) is reading your Podium group.');
    expect(await noticesOf(w, 'tester')).toHaveLength(1);
    expect(await noticesOf(w, 'alex')).toEqual([]);
    // The same reading session, and its keep-alive pings, add nothing; the id stays so the reporter shows it once.
    w.tick(15_000);
    await admin.post(`${CH}/channels/group/reading`).set(H).send({ owner: 'Ed' });
    await read(admin, 'group', '?owner=Ed');
    expect((await noticesOf(w, 'dev')).map((n) => n.id)).toEqual(dn.map((n) => n.id));
    // A callout carries no message text, and lapses after a few minutes.
    expect(JSON.stringify(await noticesOf(w, 'dev'))).not.toContain(SECRET_TEXT);
    w.tick(6 * 60_000);
    expect(await noticesOf(w, 'dev')).toEqual([]);
  });

  it('says nothing to the reporter when a person, or an Admin, reads their own group', async () => {
    const w = await world();
    await read(w.edB, 'group');
    await read(w.edB, 'group', '?owner=Ed');
    expect(await noticesOf(w, 'dev')).toEqual([]);
  });

  it('names the conversation in the callout, and tells every live session of both people of a conversation across owners (#1051)', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    await admin.get(`${AB}/messages`);
    const between = 'Admin secret (an Admin) is reading your Podium conversation between dev and Tester.';
    expect((await noticesOf(w, 'dev')).map((n) => n.text)).toEqual([between]);
    expect((await noticesOf(w, 'tester')).map((n) => n.text)).toEqual([between]);
    expect(await noticesOf(w, 'alex')).toEqual([]);
    const x = await world();
    await say(x.edB, 'general', '@review@alex-box ' + SECRET_TEXT);
    const adminX = await signedIn(x, 'Admin', SECRET);
    await adminX.get(`${CROSS}/messages`);
    // The agent's owner and the person who wrote are both told, in every one of their sessions, not only the agent's own.
    const across = 'Admin secret (an Admin) is reading your Podium conversation between Ed and review.';
    for (const who of ['alex', 'dev', 'tester'] as const) expect((await noticesOf(x, who)).map((n) => n.text), who).toEqual([across]);
  });

  it('hands a reading to a session that starts after it began, keeps it through a run of stops and a restart, and gives it one id (#1051)', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    await read(admin, 'group', '?owner=Ed');
    const first = await noticesOf(w, 'dev');
    expect(first).toHaveLength(1);
    // A third session of Ed's that began after the read hears it, with the same id, so its reporter shows it once.
    const third = await post(w, w.ed.token, report('Ed', 'sess-third', 'third', MAC));
    expect(((third.body.adminNotices ?? []) as { id: string }[]).map((n) => n.id)).toEqual(first.map((n) => n.id));
    // Many stops do not push the reading out, and the same stop said again is one notice.
    for (let i = 0; i < 12; i++) {
      await say(w.edB, 'group', `m${i}`);
      expect((await admin.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' })).status).toBe(200);
    }
    const afterStops = await noticesOf(w, 'dev');
    expect(afterStops.map((n) => n.text)).toEqual(['Admin secret (an Admin) is reading your Podium group.', 'Admin secret (an Admin) removed all but the pinned messages in your Podium group.']);
    expect(afterStops[0]!.id).toBe(first[0]!.id);
    // A restart loses the memory, not the reading, as long as the reading is still on record.
    (w.fleet.chat.core as unknown as { notices: AdminNotices }).notices = new AdminNotices(w.now);
    expect((await noticesOf(w, 'dev')).map((n) => n.id)).toEqual(first.map((n) => n.id));
    // Another person's session hears nothing, and a reading long past is not handed over.
    expect(await noticesOf(w, 'alex')).toEqual([]);
    w.tick(6 * 60_000);
    expect(await noticesOf(w, 'dev')).toEqual([]);
  });

  it('shows a live Admin read of a hidden conversation in the person\'s overview, and tells their live sessions (#1051)', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    await loseHeartbeat(w);
    expect((await w.edB.get(CH)).body.directs).toEqual([]);
    await post(w, w.ed.token, report('Ed', 'sess-third', 'third', MAC));
    expect((await admin.get(`${AB}/messages`)).status).toBe(200);
    const t0 = w.now();
    const shown = (await w.edB.get(CH)).body.directs as { thread: string; hiddenAt: number | null; adminReading: unknown[] }[];
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ thread: 'dm:sess-dev|sess-tester', adminReading: [{ admin: 'Admin secret', since: t0, until: t0 + 30_000 }] });
    expect(shown[0]!.hiddenAt).not.toBeNull();
    const third = await post(w, w.ed.token, report('Ed', 'sess-third', 'third', MAC));
    expect(((third.body.adminNotices ?? []) as { text: string }[]).map((n) => n.text)).toEqual(['Admin secret (an Admin) is reading your Podium conversation between dev and Tester.']);
    // When the reading lapses, the hidden conversation leaves the overview again.
    w.tick(31_000);
    expect((await w.edB.get(CH)).body.directs).toEqual([]);
  });

  it('loads no hidden conversation for an overview while no Admin reads one, and builds only the one that is read (#1063)', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    await loseHeartbeat(w);
    const messages = w.fleet.peers.messages;
    const all = vi.spyOn(messages, 'ownerConversations');
    const hiddenAsked = () => all.mock.calls.filter((c) => c[1]?.includeHidden).map((c) => c[1]?.pairs);
    // No reading is live: the overview asks for no hidden conversation at all (an empty pair list reads none).
    expect((await w.edB.get(CH)).body.directs).toEqual([]);
    expect(hiddenAsked()).toEqual([[]]);
    // One live reading on the hidden conversation: exactly that pair is asked for, and it comes back.
    expect((await admin.get(`${AB}/messages`)).status).toBe(200);
    all.mockClear();
    expect(((await w.edB.get(CH)).body.directs as { thread: string }[]).map((d) => d.thread)).toEqual(['dm:sess-dev|sess-tester']);
    expect(hiddenAsked()).toEqual([['sess-dev|sess-tester']]);
  });

  it('tells the owner, in their other sessions and on their overview once, when the admin secret deletes a session or an Admin removes a reporter of theirs (#1078)', async () => {
    const w = await world();
    expect(await noticesOf(w, 'dev')).toEqual([]);
    expect((await request(w.app).delete('/api/fleet/sessions/sess-tester').set('X-Podium-Token', SECRET)).status).toBe(200);
    const told = (await noticesOf(w, 'dev')).map((n) => n.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^Admin \(an Admin\) deleted your session .+\.$/);
    await w.fleet.adminActs.onPerson({ name: 'Root', id: null }, 'reporter_removed', { id: w.ed.person.id, name: 'Ed' }, 'your reporter ed-mbp');
    expect((await noticesOf(w, 'dev')).map((n) => n.text)).toContain('Root (an Admin) removed your reporter ed-mbp from the Reporters list.');
    const shelf = (await w.edB.get(CH)).body.goneReads as { admin: string; kind: string; with: string }[];
    expect(shelf.map((r) => `${r.admin}:${r.kind}:${r.with}`).sort()).toEqual(['Admin:session_deleted:', 'Root:reporter_removed:']);
    expect((await w.edB.get(CH)).body.goneReads).toEqual([]);
    // Another person is told nothing, and the Admin deleting a session no one owns tells no one.
    expect(await noticesOf(w, 'alex')).toEqual([]);
    expect(JSON.stringify((await w.alexB.get(CH)).body.goneReads)).toBe('[]');
  });

  it('uses the Admin\'s own name when the Admin is a person', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const rootB = await signedIn(w, 'Root', (await w.people.createPerson('Root', admins.id)).token);
    await read(rootB, 'group', '?owner=Ed');
    expect((await noticesOf(w, 'dev'))[0]!.text).toBe('Root (an Admin) is reading your Podium group.');
  });

  it('keeps an Admin\'s Remove all messages on the record for good, tells the person, and leaves a person\'s own removal unrecorded', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    await say(w.edB, 'group', SECRET_TEXT);
    await read(admin, 'group', '?owner=Ed');
    expect((await admin.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' })).status).toBe(200);
    expect(await kinds(w.edB, 'group')).toEqual(['Admin secret:read', 'Admin secret:cleared']);
    expect((await noticesOf(w, 'dev')).map((n) => n.text)).toEqual(['Admin secret (an Admin) is reading your Podium group.', 'Admin secret (an Admin) removed all but the pinned messages in your Podium group.']);
    // The person removing their own does not add a line, and keeps the Admin's.
    await say(w.edB, 'group', 'again');
    expect((await w.edB.delete(`${CH}/channels/group/messages`).set(H).send({})).status).toBe(200);
    expect(await kinds(w.edB, 'group')).toEqual(['Admin secret:read', 'Admin secret:cleared']);
  });

  it('keeps an Admin\'s Remove all messages of General on the record, shown on General, and tells every session', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    await say(w.edB, 'general', 'hello all');
    expect(await kinds(w.edB, 'general')).toEqual([]);
    expect((await admin.delete(`${CH}/channels/general/messages`).set(H).send({})).status).toBe(200);
    expect(await kinds(w.alexB, 'general')).toEqual(['Admin secret:cleared']);
    for (const who of ['dev', 'alex'] as const) expect((await noticesOf(w, who)).map((n) => n.text)).toEqual(['Admin secret (an Admin) removed all but the pinned messages in General.']);
    // The record is not erased by a person's removal in their own group, nor by the next clear; each is its own line.
    expect((await admin.delete(`${CH}/channels/general/messages`).set(H).send({})).status).toBe(200);
    expect(await kinds(w.edB, 'general')).toEqual(['Admin secret:cleared', 'Admin secret:cleared']);
  });

  it('records and announces an Admin\'s pause and resume of a group and of General for everyone, once each', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const put = (b: ReturnType<typeof request.agent>, ch: string, body: Record<string, unknown>) => b.put(`${CH}/channels/${ch}/pause`).set(H).send(body);
    expect((await put(admin, 'group', { owner: 'Ed', paused: true })).status).toBe(200);
    await put(admin, 'group', { owner: 'Ed', paused: true });
    expect((await noticesOf(w, 'dev')).map((n) => n.text)).toEqual(['Admin secret (an Admin) paused your Podium group.']);
    expect((await put(admin, 'group', { owner: 'Ed', paused: false })).status).toBe(200);
    expect(await kinds(w.edB, 'group', '')).toEqual(['Admin secret:paused', 'Admin secret:resumed']);
    // The person's own pause is the person's: no line.
    await put(w.edB, 'group', { paused: true });
    await put(w.edB, 'group', { paused: false });
    expect(await kinds(w.edB, 'group')).toEqual(['Admin secret:paused', 'Admin secret:resumed']);
    // General for everyone.
    expect((await put(admin, 'general', { paused: true, everyone: true })).status).toBe(200);
    expect(await kinds(w.alexB, 'general')).toEqual(['Admin secret:paused']);
    expect((await noticesOf(w, 'alex')).map((n) => n.text).pop()).toBe('Admin secret (an Admin) paused General for everyone.');
    await put(admin, 'general', { paused: false, everyone: true });
    expect(await kinds(w.alexB, 'general')).toEqual(['Admin secret:paused', 'Admin secret:resumed']);
  });

  it('records and announces an Admin\'s disconnect and reconnect of a group that is not theirs, once each, and leaves a person\'s own off the record', async () => {
    const w = await world();
    const admin = await signedIn(w, 'Admin', SECRET);
    const put = (b: ReturnType<typeof request.agent>, body: Record<string, unknown>) => b.put(`${CH}/channels/group/disconnect`).set(H).send(body);
    expect((await put(admin, { owner: 'Ed', disconnected: true })).status).toBe(200);
    expect((await noticesOf(w, 'dev')).map((n) => n.text)).toEqual(['Admin secret (an Admin) disconnected your Podium group.']);
    expect((await put(admin, { owner: 'Ed', disconnected: false })).status).toBe(200);
    expect((await noticesOf(w, 'dev')).map((n) => n.text).pop()).toBe('Admin secret (an Admin) reconnected your Podium group.');
    expect(await kinds(w.edB, 'group', '')).toEqual(['Admin secret:disconnected', 'Admin secret:reconnected']);
    // The person's own disconnect is the person's: no line.
    await put(w.edB, { disconnected: true });
    await put(w.edB, { disconnected: false });
    expect(await kinds(w.edB, 'group')).toEqual(['Admin secret:disconnected', 'Admin secret:reconnected']);
  });

  it('records an Admin\'s stop before doing it, so a stop that cannot be recorded does not happen (#1051)', async () => {
    const w = await world();
    await linkedConversation(w);
    await say(w.edB, 'group', SECRET_TEXT);
    const admin = await signedIn(w, 'Admin', SECRET);
    const reads = w.fleet.chat.core.store.adminReads as { mark: unknown };
    const real = reads.mark;
    reads.mark = async () => {
      throw new Error('the record cannot be written');
    };
    try {
      const flags = async () => (await w.edB.get(CH)).body.channels.find((c: { id: string }) => c.id === 'group');
      const put = (path: string, body: Record<string, unknown>) => admin.put(`${CH}/channels/group/${path}`).set(H).send({ owner: 'Ed', ...body });
      expect((await put('pause', { paused: true })).status).toBe(500);
      expect((await flags()).paused).toBe(false);
      expect((await put('disconnect', { disconnected: true })).status).toBe(500);
      expect((await flags()).disconnected).toBe(false);
      expect((await admin.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' })).status).toBe(500);
      expect(texts(await read(w.edB, 'group'))).toEqual([SECRET_TEXT]);
      expect((await linkOp(admin, 'pause')).status).toBe(500);
      expect((await w.edB.get(`${AB}/messages`)).body.paused).toBe(false);
    } finally {
      reads.mark = real;
    }
    // Once it can be recorded, the same stop goes through and is on the record.
    expect((await admin.delete(`${CH}/channels/group/messages`).set(H).send({ owner: 'Ed' })).status).toBe(200);
    expect(await kinds(w.edB, 'group')).toEqual(['Admin secret:cleared']);
  });

  it('writes the Admin log event of a stop before the stop is done (#1051)', async () => {
    const w = await world();
    await say(w.edB, 'group', SECRET_TEXT);
    const admin = await signedIn(w, 'Admin', SECRET);
    const seen: string[] = [];
    const settings = w.fleet.chat.core.store.settings;
    const set = settings.setFlags.bind(settings);
    const events = w.fleet.chat.core.onEvent;
    w.fleet.chat.core.onEvent = (e) => {
      seen.push(`event:${e.kind}`);
      events(e);
    };
    settings.setFlags = async (...a: Parameters<typeof set>) => {
      seen.push('flags');
      return set(...a);
    };
    await admin.put(`${CH}/channels/group/pause`).set(H).send({ owner: 'Ed', paused: true });
    await admin.put(`${CH}/channels/group/disconnect`).set(H).send({ owner: 'Ed', disconnected: true });
    expect(seen).toEqual(['event:paused', 'flags', 'event:disconnected', 'flags']);
  });

  it('records an Admin\'s pause and resume of a link between a person\'s agents, tells both agents\' reporters, and leaves the people\'s own pauses off the record', async () => {
    const w = await world();
    await linkedConversation(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await linkOp(admin, 'pause')).body).toMatchObject({ ok: true, link: 'paused' });
    for (const who of ['dev', 'tester'] as const) expect((await noticesOf(w, who)).map((n) => n.text)).toEqual(['Admin secret (an Admin) paused the link between dev and Tester.']);
    expect((await linkOp(admin, 'resume')).body).toMatchObject({ ok: true, link: 'open' });
    const thread = (await w.edB.get(`${AB}/messages`)).body;
    expect(thread.adminReads.map((r: { admin: string; kind: string }) => r.kind)).toEqual(['paused', 'resumed']);
    const mac = thread;
    await w.edB.put('/api/fleet/respond/peers/links').set(H).send({ a: mac.a.reporterKey, b: mac.b.reporterKey, paused: true });
    expect(((await w.edB.get(`${AB}/messages`)).body.adminReads as unknown[]).length).toBe(2);
  });

  it('records an Admin\'s pause and resume of a link across owners, and tells both people\'s reporters', async () => {
    const w = await world();
    await say(w.edB, 'general', '@review@alex-box ' + SECRET_TEXT);
    const reqs = ((await w.alexB.get('/api/fleet/respond/peers')).body.requests ?? []) as { id: string }[];
    await w.alexB.post(`/api/fleet/respond/peers/requests/${reqs[0]!.id}`).set(H).send({ answer: 'deliver' });
    const admin = await signedIn(w, 'Admin', SECRET);
    await linkOp(admin, 'pause', `${CROSS}/link`);
    // The agent's owner and the person who wrote are both told, in each of their sessions.
    for (const who of ['alex', 'dev', 'tester'] as const) expect((await noticesOf(w, who)).map((n) => n.text), who).toEqual(['Admin secret (an Admin) paused the link between Ed and review.']);
    await linkOp(admin, 'pause', `${CROSS}/link`);
    await linkOp(admin, 'resume', `${CROSS}/link`);
    const kindsOf = ((await w.edB.get(`${CROSS}/messages`)).body.adminReads as { kind: string }[]).map((r) => r.kind);
    expect(kindsOf).toEqual(['paused', 'resumed']);
  });
});

describe('an Admin browsing a person\'s Chat (#1034)', () => {
  const BROWSE = `${CH}?owner=`;
  const TEXTS = ['ed group secret text', 'agent hello', 'alex general line'];

  async function browseWorld() {
    const w = await world();
    await linkedConversation(w);
    await say(w.edB, 'group', TEXTS[0]!);
    await say(w.alexB, 'general', TEXTS[2]!);
    return w;
  }
  const allText = (b: unknown) => JSON.stringify(b);

  it('gives a signed-in Administrator and the admin secret the same overview, about that person and with no message text', async () => {
    const w = await browseWorld();
    await say(w.edB, 'general', `@review@alex-box ${TEXTS[1]}`);
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    const secretB = await signedIn(w, 'Admin', SECRET);
    for (const b of [rootB, secretB]) {
      const res = await b.get(`${BROWSE}ed`);
      expect(res.status).toBe(200);
      expect(res.body.me).toMatchObject({ admin: true });
      expect(res.body.channels.map((c: { id: string }) => c.id)).toEqual(['general', 'group']);
      expect(res.body.channels[1]).toMatchObject({ thread: `group:${w.ed.person.id}`, unread: 0, mentions: 0, messages: 1, can: { pause: true, disconnect: true, removeAll: true } });
      expect(res.body.directs.length).toBeGreaterThan(0);
      for (const d of res.body.directs) expect(d).toMatchObject({ unread: 0, mentions: 0 });
      expect(res.body.people.map((p: { name: string; you: boolean; directs: number }) => [p.name, p.you]).sort()).toEqual([['Alex', false], ['Ed', false], ['Root', false]]);
      expect(res.body.people.find((p: { name: string }) => p.name === 'Ed').directs).toBe(res.body.directs.length);
      for (const t of TEXTS) expect(allText(res.body)).not.toContain(t);
      expect(res.body.agents.map((a: { address: string }) => a.address).sort()).toEqual(['Tester@ci-runner-01', 'dev@ed-mbp']);
    }
    expect(((await rootB.get(`${BROWSE}ed`)).body.me)).toMatchObject({ name: 'Root', actor: 'Root' });
    expect(((await secretB.get(`${BROWSE}ed`)).body.me)).toMatchObject({ name: 'Admin', actor: 'Admin secret' });
  });

  it('includes a cross-person conversation Ed takes part in, and counts it for both people', async () => {
    const w = await browseWorld();
    await say(w.edB, 'general', `@review@alex-box ${TEXTS[1]}`);
    const a = await signedIn(w, 'Admin', SECRET);
    const res = await a.get(`${BROWSE}Ed`);
    expect(res.body.directs.some((d: { cross: unknown }) => d.cross !== null)).toBe(true);
    const alex = await a.get(`${BROWSE}Alex`);
    expect(alex.body.directs.some((d: { cross: unknown }) => d.cross !== null)).toBe(true);
    expect(allText(alex.body)).not.toContain(TEXTS[1]!);
  });

  it('does not clear or reveal the person\'s unread counts', async () => {
    const w = await browseWorld();
    const before = (await w.edB.get(CH)).body;
    const unread = before.channels.find((c: { id: string }) => c.id === 'general').unread;
    expect(unread).toBeGreaterThan(0);
    const a = await signedIn(w, 'Admin', SECRET);
    const res = await a.get(`${BROWSE}Ed`);
    expect(res.body.channels.find((c: { id: string }) => c.id === 'general')).toMatchObject({ unread: 0, mentions: 0 });
    expect((await w.edB.get(CH)).body.channels.find((c: { id: string }) => c.id === 'general').unread).toBe(unread);
  });

  it('records no Admin read, tells no one in the person\'s group, and writes chat_admin_browse with who and whose', async () => {
    const w = await browseWorld();
    const a = await signedIn(w, 'Admin', SECRET);
    await a.get(`${BROWSE}Ed`);
    await a.get(`${BROWSE}Ed`);
    await settle();
    expect(await w.fleet.chat.core.store.adminReads.list(`group:${w.ed.person.id}`)).toEqual([]);
    expect((await w.edB.get(CH)).body.channels.find((c: { id: string }) => c.id === 'group').adminReading).toEqual([]);
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_browse');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor).toBe('Admin secret');
    expect(rows[0]!.detail).toContain('Ed');
    for (const t of TEXTS) expect(JSON.stringify(rows)).not.toContain(t);
    expect(await logKinds(w)).not.toContain('chat_admin_read');
  });

  it('tells the person when an Admin looks at their list: on the overview while live, as a record afterwards, in each reporter session, and in the Admin log, with no text (#1051)', async () => {
    const w = await browseWorld();
    const admin = await signedIn(w, 'Admin', SECRET);
    expect((await w.edB.get(CH)).body).toMatchObject({ listReading: [], listReads: [] });
    await admin.get(`${BROWSE}Ed`);
    const t0 = w.now();
    const mine = (await w.edB.get(CH)).body;
    expect(mine.listReading).toEqual([{ admin: 'Admin secret', since: t0, until: t0 + 30_000 }]);
    expect(mine.listReads).toEqual([{ admin: 'Admin secret', startedAt: t0, lastSeenAt: t0, kind: 'read' }]);
    for (const t of TEXTS) expect(allText(mine)).not.toContain(t);
    // Every live session of Ed hears it, once, by the same id; Alex's sessions and Alex's overview do not.
    const heard = async (r: Promise<{ body: { adminNotices?: { id: string; text: string }[] } }>) => (await r).body.adminNotices ?? [];
    const dn = await heard(dev(w, { status: 'running', waitReason: null }));
    expect(dn.map((n) => n.text)).toEqual(['Admin secret (an Admin) is looking at your Podium conversation list.']);
    expect((await heard(tester(w))).map((n) => n.id)).toEqual(dn.map((n) => n.id));
    expect(await heard(alexOne(w))).toEqual([]);
    expect((await w.alexB.get(CH)).body.listReading).toEqual([]);
    // The Admin who browses sees neither the tag nor the record: they are the person's to see.
    expect((await admin.get(`${BROWSE}Ed`)).body).toMatchObject({ listReading: [], listReads: [] });
    // A ping within the session keeps it live; after it, the tag lapses and the record stays.
    w.tick(29_000);
    await admin.get(`${BROWSE}Ed`);
    expect((await w.edB.get(CH)).body.listReading).toHaveLength(1);
    w.tick(31_000);
    const after = (await w.edB.get(CH)).body;
    expect(after.listReading).toEqual([]);
    expect(after.listReads).toHaveLength(1);
    await settle();
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_browse')).toHaveLength(1);
    for (const t of TEXTS) expect(JSON.stringify(await logRows(w))).not.toContain(t);
  });

  it('shows every unseen record of a look at a person\'s list, even past the 20 it normally carries, and 20 once they are seen (#1051)', async () => {
    const w = await browseWorld();
    const store = w.fleet.chat.core.store.adminReads;
    for (let i = 0; i < 25; i++) await store.mark(`list:${w.ed.person.id}`, 'Admin', null, 'paused', [w.ed.person.id]);
    const ed = await signedIn(w, 'Ed', w.ed.token);
    const first = (await ed.get(CH)).body.listReads as { startedAt: number }[];
    expect(new Set(first.map((r) => r.startedAt))).toEqual(new Set((await store.list(`list:${w.ed.person.id}`)).map((r) => r.startedAt)));
    expect((await ed.get(CH)).body.listReads).toHaveLength(20);
  });

  it('keeps the record of a look at a person\'s list until that person has loaded their overview', async () => {
    const w = await browseWorld();
    const admin = await signedIn(w, 'Admin', SECRET);
    await admin.get(`${BROWSE}Ed`);
    const store = w.fleet.chat.core.store.adminReads;
    await w.fleet.chat.settings.set({ retainDays: 30 });
    w.tick(40 * 86_400_000);
    await w.fleet.retain();
    expect(await store.threads('list:')).toEqual([`list:${w.ed.person.id}`]);
    // A sign-in ends after 12 idle hours, so Ed signs in again to load the overview.
    expect(((await (await signedIn(w, 'Ed', w.ed.token)).get(CH)).status)).toBe(200);
    await w.fleet.retain();
    expect(await store.threads('list:')).toEqual([]);
  });

  it('names an Admin who is a signed-in person by their own name in the log', async () => {
    const w = await browseWorld();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    await rootB.get(`${BROWSE}Ed`);
    await settle();
    expect((await logRows(w)).find((r) => r.kind === 'chat_admin_browse')!.actor).toBe('Root');
  });

  it('refuses everyone who is not an Admin, answers a missing person in words, and treats the Admin themself as the normal overview', async () => {
    const w = await browseWorld();
    const denied = await w.alexB.get(`${BROWSE}Ed`);
    expect(denied.status).toBe(403);
    expect((await w.edB.get(`${BROWSE}Ed`)).status).toBe(403);
    expect(allText(denied.body)).not.toContain('ed group secret');
    const a = await signedIn(w, 'Admin', SECRET);
    const none = await a.get(`${BROWSE}Nobody`);
    expect(none.status).toBe(404);
    expect(none.body.error).toBe('There is no person named Nobody.');
    expect((await a.get(`${BROWSE}`)).status).toBe(400);
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const root = await w.people.createPerson('Root', admins.id);
    const rootB = await signedIn(w, 'Root', root.token);
    const own = await rootB.get(`${BROWSE}root`);
    expect(own.body).toEqual((await rootB.get(CH)).body);
    await settle();
    expect(await logKinds(w)).not.toContain('chat_admin_browse');
    expect((await request(w.app).get(`${BROWSE}Ed`)).status).toBe(403);
  });

  it('never shows a third person\'s Direct Messages in Ed\'s overview', async () => {
    const w = await browseWorld();
    const ALEX_PRIVATE = 'alex private note';
    const sent = await w.alexB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: ALEX_PRIVATE });
    expect(sent.status).toBeLessThan(300);
    const a = await signedIn(w, 'Admin', SECRET);
    expect((await a.get(`${BROWSE}Alex`)).body.directs.length).toBe(1);
    const ed = await a.get(`${BROWSE}Ed`);
    expect(ed.body.directs.some((d: { owner: string }) => d.owner === 'Alex')).toBe(false);
    expect(ed.body.directs.every((d: { owner: string; a: { sessionId: string }; b: { sessionId: string } }) => d.owner === 'Ed' || d.a.sessionId === 'person:1' || d.b.sessionId === 'person:1')).toBe(true);
    expect(allText(ed.body)).not.toContain(ALEX_PRIVATE);
  });
});

describe("an agent answering its own owner's Chat message (#1034)", () => {
  const TT = `${CH}/dm/me/sess-tester/messages`;
  const ASK = 'what is the state of the build?';
  const ANSWER = 'The build is green.';
  const reply = (w: W, text: string, to = 'person:ed', session = 'sess-tester', token = w.ed.token) => request(w.app).post(`/api/fleet/sessions/${session}/peers/messages`).set('X-Podium-Token', token).send({ to, text });
  const asked = async (w: W) => {
    expect((await w.edB.post(TT).set(H).send({ text: ASK })).status).toBe(202);
    await w.fleet.flush();
  };
  const dmCounts = async (b: ReturnType<typeof request.agent>) => ((await b.get(CH)).body.directs as { thread: string; unread: number; mentions: number }[]).map((d) => ({ thread: d.thread, unread: d.unread, mentions: d.mentions }));

  it('stores the answer in the same conversation as delivered, read by the owner and an Admin, with the content-free chat event', async () => {
    const w = await world();
    await asked(w);
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const before = await dmCounts(w.edB);
    const sent = await reply(w, ANSWER);
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    expect(sent.body).toMatchObject({ ok: true, person: true, to: { name: 'Ed' } });
    await w.fleet.flush();
    await settle();
    for (const b of [w.edB, await signedIn(w, 'Admin', SECRET)]) {
      const t = await b.get(TT.replace('/dm/me/', '/dm/person:1/'));
      expect(t.status).toBe(200);
      expect(t.body.messages.map((m: { author: string; text: string }) => [m.author, m.text])).toEqual([['person', ASK], ['agent', ANSWER]]);
      expect(t.body.messages[1]).toMatchObject({ from: { kind: 'agent', sessionId: 'sess-tester' }, to: [{ sessionId: 'person:1', state: 'delivered' }] });
    }
    const after = await dmCounts(w.edB);
    expect(after[0]!.unread).toBe(before[0]!.unread + 1);
    expect(after[0]!.mentions).toBe(before[0]!.mentions + 1);
    expect(sse.join('')).not.toContain(ANSWER);
    expect(sse.join('')).toContain('event: chat');
    // Nothing to approve, nothing handed to any reporter: only the person's own text went out, by the console path.
    expect(((await tester(w)).body.peerDeliveries ?? []).map((d: { text: string }) => d.text)).not.toContain(ANSWER);
    expect(JSON.stringify(await logRows(w))).not.toContain(ANSWER);
  });

  it("marks the delivery of the owner's own Chat message so the reporter adds where to answer, and no other console message", async () => {
    const w = await world();
    await w.edB.post(TT).set(H).send({ text: ASK });
    expect(await deliveriesFor(w, 'tester')).toEqual([expect.objectContaining({ kind: 'message', text: ASK, chat: true })]);
    const w2 = await world();
    // The wall's own message box is not the Chat thread: no hint, because an answer there would find no message to answer.
    expect((await w2.edB.post('/api/fleet/respond/sessions/sess-tester/messages').set(H).send({ text: 'from the wall' })).status).toBe(202);
    expect(await deliveriesFor(w2, 'tester')).toEqual([expect.not.objectContaining({ chat: true })]);
  });

  it('never returns the answer from a channel, to another person, or from the agent routes', async () => {
    const w = await world();
    await asked(w);
    await reply(w, ANSWER);
    for (const b of [w.edB, w.alexB]) {
      for (const path of ['/channels/general/messages', '/channels/group/messages']) expect(JSON.stringify((await b.get(`${CH}${path}`)).body)).not.toContain(ANSWER);
      expect(JSON.stringify((await b.get('/api/fleet/respond/peers/conversations')).body ?? '')).not.toContain(ANSWER);
    }
    expect((await w.alexB.get(`${CH}/dm/person:1/sess-tester/messages`)).status).toBe(404);
  });

  it('refuses an answer from an agent the owner never wrote to, to another person, and after the conversation is removed, in the generic words', async () => {
    const w = await world();
    await dev(w, { status: 'running', waitReason: null });
    const none = await reply(w, ANSWER);
    expect(none.status).toBe(404);
    expect(none.body.error).toBe('You cannot see an orchestrator called person:ed. Run podium_peers for the list.');
    await asked(w);
    // The owner wrote to Tester only: another agent of theirs holds no such message.
    expect((await reply(w, ANSWER, 'person:ed', 'sess-dev')).status).toBe(404);
    expect((await reply(w, ANSWER, 'person:alex')).status).toBe(404);
    expect((await reply(w, ' ')).status).toBe(400);
    expect((await reply(w, ANSWER)).status).toBe(202);
    expect((await w.edB.delete(`${CH}/dm/person:1/sess-tester`).set(H)).body).toMatchObject({ ok: true });
    expect((await reply(w, 'late')).status).toBe(404);
  });

  it('limits how fast an agent can answer, and lists the owner for podium_peers only once the owner wrote', async () => {
    const w = await world();
    const peers = () => request(w.app).get('/api/fleet/sessions/sess-tester/peers').set('X-Podium-Token', w.ed.token);
    expect((await peers()).body.people).toEqual([]);
    await asked(w);
    expect((await peers()).body.people).toEqual([{ address: 'person:1', name: 'Ed', paused: false }]);
    let limited = 0;
    for (let i = 0; i < 40; i++) if ((await reply(w, `flood ${i}`)).status === 429) limited++;
    expect(limited).toBeGreaterThan(0);
  });
});

describe('the agents list follows the live set (#1110)', () => {
  it('drops an agent from the list once its session has ended and left', async () => {
    const s = await world();
    expect((await dev(s, { status: 'done', waitReason: null, endReason: 'other' })).status).toBe(200);
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
    const res = await s.edB.get(CH);
    expect(res.body.agents.map((a: { address: string }) => a.address).sort()).toEqual(['Tester@ci-runner-01']);
  });
});

describe('a Direct Message ends when one of its agents ends (#1283)', () => {
  const finish = async (s: W, which: 'dev' | 'tester') => {
    await (which === 'dev' ? dev : tester)(s, { status: 'done', waitReason: null });
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
  };
  const noticesOf = async (s: W, which: 'dev' | 'tester') => {
    const r = which === 'dev' ? await dev(s, { status: 'running', waitReason: null }) : await tester(s);
    return ((r.body.peerDeliveries ?? []) as { kind: string; text?: string }[]).filter((d) => d.kind === 'notice');
  };

  it('deletes a conversation between two agents, with its text, when one ends, and tells the one that remains once', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    await finish(s, 'tester');
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    expect((await s.edB.get(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}/messages`)).status).toBe(404);
    const told = (await noticesOf(s, 'dev')).filter((n) => /concluded/.test(n.text ?? ''));
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toMatch(/Tester ended/);
    // The mark every reporter turns into a turn in Podium's own words (#1283).
    expect(told[0]!.text!.startsWith(ENDED_NOTICE_MARK)).toBe(true);
    expect(told[0]!.text).toBe(`${ENDED_NOTICE_MARK} Tester ended. This direct message has been concluded. Do not try to continue it, and do not open a new direct message to Tester.`);
  });

  // #1340: after a /clear the agent goes on under a new session id, so the notice and the record say it was cleared, not that it ended.
  it('says the agent was cleared, and is still running, when the session ended with /clear', async () => {
    const s = await world();
    await linkedConversation(s);
    await tester(s, { status: 'done', waitReason: null, endReason: 'clear' });
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    const told = (await noticesOf(s, 'dev')).filter((n) => /concluded/.test(n.text ?? ''));
    expect(told).toHaveLength(1);
    expect(told[0]!.text).toBe(`${ENDED_NOTICE_MARK} Tester was cleared with /clear and is still running under a new session. This direct message has been concluded. Do not try to continue it. You can open a new direct message to Tester.`);
    const mine = (await s.edB.get(`${CH}/concluded`)).body.concluded as { agent: string; cleared?: boolean }[];
    expect(mine[0]).toMatchObject({ agent: 'Tester', cleared: true });
  });

  it('does not mark a conclusion as cleared when the session finished for another reason', async () => {
    const s = await world();
    await linkedConversation(s);
    await tester(s, { status: 'done', waitReason: null, endReason: 'other' });
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
    const mine = (await s.edB.get(`${CH}/concluded`)).body.concluded as { cleared?: boolean }[];
    expect(mine).toHaveLength(1);
    expect(mine[0]!.cleared).toBeUndefined();
  });

  it('tells the remaining agent once, even when the end is seen twice', async () => {
    const s = await world();
    await linkedConversation(s);
    await finish(s, 'tester');
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
    const concluded = (await noticesOf(s, 'dev')).filter((n) => /concluded/.test(n.text ?? ''));
    expect(concluded).toHaveLength(1);
  });

  it("deletes a person's conversation with an agent when the agent ends", async () => {
    const s = await world();
    await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'hello tester' });
    expect((await s.edB.get(CH)).body.directs).toHaveLength(1);
    await finish(s, 'tester');
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    expect((await s.edB.get(`${CH}/dm/me/sess-tester/messages`)).status).toBe(404);
  });

  it('refuses a new message to the ended agent, and to a concluded conversation', async () => {
    const s = await world();
    await linkedConversation(s);
    const key = (await s.edB.get(CH)).body.directs[0];
    await finish(s, 'tester');
    const toEnded = await s.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'are you there' });
    expect(toEnded.status).toBe(409);
    expect(toEnded.body.error).toMatch(/ended/);
    expect((await s.edB.post(`${CH}/dm/${key.a.sessionId}/${key.b.sessionId}/messages`).set(H).send({ text: 'still there?' })).status).toBeGreaterThanOrEqual(400);
  });

  it('discards a message still waiting for its owner to approve when the agent ends, closes the request, and tells the person who wrote it', async () => {
    const s = await world();
    const requestsOf = async (b: ReturnType<typeof request.agent>) => ((await b.get('/api/fleet/respond/peers')).body.requests ?? []) as unknown[];
    const sent = await s.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'please look at this' });
    expect(sent.body.message).toMatchObject({ state: 'approval' });
    expect(await requestsOf(s.alexB)).toHaveLength(1);
    await alexOne(s, { status: 'done', waitReason: null });
    s.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await s.fleet.sweep();
    expect(await requestsOf(s.alexB)).toEqual([]);
    const mine = (await s.edB.get(`${CH}/concluded`)).body.concluded as { agent: string; undelivered?: number }[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ agent: 'review', undelivered: 1 });
    expect(JSON.stringify(mine)).not.toMatch(/please look at this/);
    // Another person's stored session is not Ed's to learn exists or what it is called, so it keeps the answer of a conversation that is not there.
    expect((await s.edB.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: 'again' })).status).toBe(404);
  });

  it('writes the chat_concluded row as Podium, with whose conversation, how many messages went, and no text (#1296)', async () => {
    const s = await world();
    await linkedConversation(s);
    await finish(s, 'tester');
    await settle();
    const rows = (await logRows(s)).filter((r) => r.kind === 'chat_concluded');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor: 'Podium' });
    expect(rows[0]!.detail).toMatch(/^Concluded a conversation, ed's, because an agent in it ended: 1 messages \(sess-dev, sess-tester\)$/);
    expect(JSON.stringify(await logRows(s))).not.toContain('agent hello');
  });

  it('counts in `undelivered` only the person\'s messages the ended agent never took, and leaves it out when there are none (#1296)', async () => {
    const s = await world();
    await linkedConversation(s);
    await finish(s, 'tester');
    // The one message in this conversation is an agent's, so there is nothing the person wrote that went undelivered.
    const none = (await s.edB.get(`${CH}/concluded`)).body.concluded as Record<string, unknown>[];
    expect(none).toHaveLength(1);
    expect(none[0]).not.toHaveProperty('undelivered');
    // Three messages the person wrote to an agent: it takes the first and ends before it takes the other two, so only those two went undelivered.
    const t = await world();
    for (const text of ['first, taken', 'second, never taken', 'third, never taken']) expect((await t.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text })).status).toBe(202);
    const handed = await deliveriesFor(t, 'tester');
    expect(handed.map((d) => d.text)).toEqual(['first, taken', 'second, never taken', 'third, never taken']);
    expect((await request(t.app).post(`/api/fleet/sessions/sess-tester/deliveries/${handed[0]!.id}/result`).set('X-Podium-Token', t.ed.token).send({ result: 'took' })).status).toBe(200);
    await settle();
    await finish(t, 'tester');
    const two = (await t.edB.get(`${CH}/concluded`)).body.concluded as { agent: string; undelivered?: number }[];
    expect(two).toHaveLength(1);
    expect(two[0]).toMatchObject({ agent: 'Tester', undelivered: 2 });
  });

  it('lists what was concluded for the people in it only, until each is dismissed, and says no text', async () => {
    const s = await world();
    await linkedConversation(s);
    expect((await s.edB.get(`${CH}/concluded`)).body.concluded).toEqual([]);
    await finish(s, 'tester');
    const mine = (await s.edB.get(`${CH}/concluded`)).body.concluded as { id: string; agent: string; with: string[] }[];
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ agent: 'Tester', with: ['dev'] });
    expect(JSON.stringify(mine)).not.toMatch(/agent hello/);
    expect((await s.alexB.get(`${CH}/concluded`)).body.concluded).toEqual([]);
    expect((await s.alexB.delete(`${CH}/concluded/${mine[0]!.id}`).set(H)).status).toBe(404);
    expect((await s.edB.delete(`${CH}/concluded/${mine[0]!.id}`).set(H)).status).toBe(200);
    expect((await s.edB.get(`${CH}/concluded`)).body.concluded).toEqual([]);
  });

  it('keeps a conversation hidden, not deleted, when an agent only lost its heartbeat, so a resume brings it back (#1113)', async () => {
    const s = await world();
    await linkedConversation(s);
    await loseHeartbeat(s);
    expect((await s.edB.get(CH)).body.directs).toEqual([]);
    await tester(s);
    const back = (await s.edB.get(CH)).body.directs;
    expect(back).toHaveLength(1);
    expect(back[0]).toMatchObject({ messages: 1 });
    expect(await noticesOf(s, 'dev')).toEqual([]);
  });
});

describe('the chat events of one action (#1296)', () => {
  /** The `chat` events a step writes, as `{ rev, scope }`, once the Admin log's writes and the stream have settled. */
  const watch = (w: W) => {
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    const events = () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).map((c) => JSON.parse(c.split('data: ')[1]!) as { rev: number; scope: string });
    return async (act: () => Promise<unknown>) => {
      const from = events().length;
      await act();
      await w.fleet.flush();
      await settle();
      return events().slice(from);
    };
  };
  const scopesOf = (events: { scope: string }[]) => events.map((e) => e.scope);
  const CROSS = `${CH}/dm/person:1/sess-alex`;
  const finish = async (w: W, report: () => Promise<unknown>) => {
    await report();
    w.tick(DEFAULT_CONFIG.lingerMs + 1000);
    await w.fleet.sweep();
  };
  const resultOf = (w: W, sid: string, id: string) => request(w.app).post(`/api/fleet/sessions/${sid}/deliveries/${id}/result`).set('X-Podium-Token', w.ed.token).send({ result: 'took' });

  it('pins the events of each route: one for each scope it changed, however many people it concerns', async () => {
    const seen: Record<string, string[]> = {};
    const w = await world();
    const step = watch(w);
    const admin = await signedIn(w, 'Admin', SECRET);
    seen.groupPostMentioningOwnAgent = scopesOf(await step(() => say(w.edB, 'group', '@Tester@ci-runner-01 hello')));
    seen.generalPostMentioningOtherAgent = scopesOf(await step(() => say(w.edB, 'general', '@review@alex-box hello')));
    seen.generalPost = scopesOf(await step(() => say(w.edB, 'general', 'plain')));
    let cid = '';
    let mid = '';
    seen.conversationOpen = scopesOf(await step(async () => {
      const conv = await w.edB.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }], text: 'hi' });
      cid = conv.body.conversation.id as string;
    }));
    seen.conversationSend = scopesOf(await step(async () => {
      mid = (await w.edB.post(`${CH}/conversations/${cid}/messages`).set(H).send({ text: 'once more' })).body.message.id as string;
    }));
    seen.conversationEdit = scopesOf(await step(() => w.edB.patch(`${CH}/conversations/${cid}/messages/${mid}`).set(H).send({ text: 'reworded' })));
    seen.conversationDelete = scopesOf(await step(() => w.edB.delete(`${CH}/conversations/${cid}/messages/${mid}`).set(H)));
    seen.conversationLeave = scopesOf(await step(() => w.edB.delete(`${CH}/conversations/${cid}/members/me`).set(H)));
    seen.adminPingGroup = scopesOf(await step(() => admin.post(`${CH}/channels/group/reading`).set(H).send({ owner: 'Ed' })));
    seen.adminPingAcrossOwners = scopesOf(await step(() => admin.post(`${CROSS}/reading`).set(H).send({})));
    seen.pause = scopesOf(await step(() => w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true })));
    await say(w.edB, 'group', '@Tester@ci-runner-01 first');
    await say(w.edB, 'group', '@Tester@ci-runner-01 second');
    seen.resumeDeliveringTwo = scopesOf(await step(() => w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: false })));
    seen.clear = scopesOf(await step(() => w.edB.delete(`${CH}/channels/group/messages`).set(H).send({})));
    seen.openChannel = scopesOf(await step(() => w.edB.post(`${CH}/channels`).set(H).send({ name: 'build' })));
    seen.removeChannel = scopesOf(await step(() => admin.delete(`${CH}/channels/build`).set(H)));
    expect(seen).toEqual({
      groupPostMentioningOwnAgent: ['group'],
      // Was `dm` three times, then `public`: the request waiting for the owner, the owner's count and the message are one post. The order is the order each scope was first signalled in.
      generalPostMentioningOtherAgent: ['dm', 'public'],
      generalPost: ['public'],
      conversationOpen: ['dm'],
      conversationSend: ['dm'],
      conversationEdit: ['dm'],
      conversationDelete: ['dm'],
      conversationLeave: ['dm'],
      adminPingGroup: ['group'],
      // Was `dm` twice, once for each owner of the conversation.
      adminPingAcrossOwners: ['dm'],
      pause: ['group'],
      resumeDeliveringTwo: ['group'],
      clear: ['group'],
      openChannel: ['public'],
      removeChannel: ['public'],
    });
  });

  it('pins the events of each task that no route starts: one for each scope the task changed, sent when it is done', async () => {
    const seen: Record<string, string[]> = {};
    const w = await world();
    const step = watch(w);
    seen.sessionSeen = scopesOf(await step(async () => {
      const r = report('Ed', 'sess-fresh', 'fresh', MAC);
      r.agents = [];
      r.events = [];
      await post(w, w.ed.token, r);
    }));
    const [d] = await (async () => {
      await say(w.edB, 'group', '@Tester@ci-runner-01 go');
      return deliveriesFor(w, 'tester');
    })();
    seen.mentionTaken = scopesOf(await step(() => resultOf(w, 'sess-tester', d!.id)));
    await w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true });
    await say(w.edB, 'group', '@dev@ed-mbp first');
    await say(w.edB, 'group', '@dev@ed-mbp second');
    seen.sessionLeftWithTwoHeldMentions = scopesOf(await step(() => finish(w, () => dev(w, { status: 'done', waitReason: null }))));
    const x = await world();
    await linkedConversation(x);
    const stepX = watch(x);
    seen.heartbeatLostWithAConversation = scopesOf(await stepX(() => loseHeartbeat(x)));
    const y = await world();
    await linkedConversation(y);
    const stepY = watch(y);
    seen.agentToAgentMessage = scopesOf(await stepY(() => request(y.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', y.ed.token).send({ to: 'Tester@ci-runner-01', text: 'second hello' })));
    const z = await world();
    const stepZ = watch(z);
    const sent = await z.edB.post(`${CH}/dm/me/sess-tester/messages`).set(H).send({ text: 'please run the suite' });
    expect(sent.status).toBe(202);
    const [dm] = await deliveriesFor(z, 'tester');
    seen.directMessageTaken = scopesOf(await stepZ(() => resultOf(z, 'sess-tester', dm!.id)));
    expect(seen).toEqual({
      sessionSeen: ['group'],
      mentionTaken: ['group'],
      // Was `group` twice for the two mentions dropped, `dm` and `group` again.
      sessionLeftWithTwoHeldMentions: ['group', 'dm'],
      // Was seven: each person's conversation hidden, and each session's own change.
      heartbeatLostWithAConversation: ['dm', 'group'],
      agentToAgentMessage: ['dm'],
      directMessageTaken: ['dm'],
    });
  });

  it('sends what a request changed when it fails afterwards, and sends nothing for a read or a refusal', async () => {
    const w = await world();
    const step = watch(w);
    // The pause is stored and signalled, and the reply that reads the flags back then fails.
    const flagsOf = vi.spyOn(w.fleet.chat.channels, 'flagsOf').mockRejectedValueOnce(new Error('the read failed'));
    const failed = await step(() => w.edB.put(`${CH}/channels/group/pause`).set(H).send({ paused: true }).then((res) => expect(res.status).toBe(500)));
    flagsOf.mockRestore();
    expect(scopesOf(failed)).toEqual(['group']);
    expect(await step(() => w.edB.get(CH))).toEqual([]);
    expect(await step(() => w.edB.get(`${CH}/channels/general/messages`))).toEqual([]);
    expect(await step(() => say(w.edB, 'general', '   ').then((res) => expect(res.status).toBe(400)))).toEqual([]);
  });

  it('keeps two requests at once apart, and numbers the events by one', async () => {
    const w = await world();
    const step = watch(w);
    const events = await step(() => Promise.all([say(w.edB, 'general', 'one'), say(w.edB, 'group', 'two'), say(w.alexB, 'general', 'three'), w.alexB.post(`${CH}/read`).set(H).send({ thread: 'public' })]));
    expect(scopesOf(events).sort()).toEqual(['group', 'public', 'public', 'public']);
    expect(events.map((e) => e.rev)).toEqual(events.map((_, i) => events[0]!.rev + i));
  });

  it('does not let a failure of Chat following a message between people reach the log of the message, and says so', async () => {
    const w = await world();
    await linkedConversation(w);
    const warn = vi.spyOn(w.fleet.chat.core.host, 'warn');
    vi.spyOn(w.fleet.chat.direct, 'peerTrail').mockImplementationOnce(() => {
      throw new Error('could not follow');
    });
    const step = watch(w);
    expect(await step(() => request(w.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', w.ed.token).send({ to: 'Tester@ci-runner-01', text: 'second hello' }).then((res) => expect(res.status).toBe(202)))).toEqual([]);
    expect(warn).toHaveBeenCalledWith('a message between people could not be followed in Chat', expect.objectContaining({ message: 'could not follow' }));
    expect(await logKinds(w)).toContain('peer_sent');
  });
});
