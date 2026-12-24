// Group channels in Chat (#1489, DECISIONS 88): the browser routes and the agent routes of the private channel of an Admin group of two or more. A current member reads, sends, edits and deletes
// their own; a stranger, a revoked person, a person who left, an archived channel and an Admin who is not a member are all answered "no such conversation"; an agent is addressed by `gch:<id>`.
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
import type { Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { ACTIVITY_FEED, PEER_MESSAGING, RESPOND } from '../storage/features.js';
import { GroupChannelChat } from './chatGroupChannels.js';

const SECRET = 'admin-secret-for-the-group-channel-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
const NO_SUCH = 'There is no such conversation.';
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
  return { app, fleet, people, storage, tick: (ms: number) => (clock += ms), now };
}

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
const MAC = { name: 'dev-box', id: 'macmacmac001' };
const LINUX = { name: 'ci-runner-01', id: 'lnxlnxlnx001' };
const BOX = { name: 'alex-box', id: 'alxalxalx001' };

function report(userName: string, sid: string, name: string, machine: { name: string; id: string }, over: Partial<Report['session']> = {}): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'waiting', waitReason: 'input', peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] }, ...over };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  r.adminNotices = true;
  return r;
}
type S = Awaited<ReturnType<typeof setup>>;
const post = (s: S, token: string, r: Report) => request(s.app).post('/api/fleet/report').set('X-Podium-Token', token).send(r);

async function signedIn(s: S, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}
type B = ReturnType<typeof request.agent>;

/** The group `crew` with Ed, Alex and Sam in it, and Mia and Root (an Admin) outside it. Ed has two agents, Alex one. */
async function world() {
  const s = await setup();
  const crew = await s.people.createGroup('crew');
  const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
  const ed = await s.people.createPerson('Ed', [crew.id]);
  const alex = await s.people.createPerson('Alex', [crew.id]);
  const sam = await s.people.createPerson('Sam', [crew.id]);
  const mia = await s.people.createPerson('Mia');
  const root = await s.people.createPerson('Root', admins.id);
  const reports = {
    dev: () => post(s, ed.token, report('Ed', 'sess-dev', 'dev', MAC, { status: 'running', waitReason: null })),
    tester: () => post(s, ed.token, report('Ed', 'sess-tester', 'Tester', LINUX)),
    alex: () => post(s, alex.token, report('Alex', 'sess-alex', 'review', BOX)),
  };
  for (const r of Object.values(reports)) expect((await r()).status).toBe(200);
  const b = {
    ed: await signedIn(s, 'Ed', ed.token),
    alex: await signedIn(s, 'Alex', alex.token),
    sam: await signedIn(s, 'Sam', sam.token),
    mia: await signedIn(s, 'Mia', mia.token),
    root: await signedIn(s, 'Root', root.token),
    secret: await signedIn(s, 'Admin', SECRET),
  };
  const id = crew.id;
  return { ...s, crew, id, ed, alex, sam, mia, root, reports, b, gch: `gch:${id}` };
}
type W = Awaited<ReturnType<typeof world>>;

const path = (w: W, rest = '') => `${CH}/group-channels/${w.id}${rest}`;
const say = (b: B, w: W, text: string, extra: Record<string, unknown> = {}) => b.post(path(w, '/messages')).set(H).send({ text, ...extra });
const read = (b: B, w: W, q = '') => b.get(path(w, `/messages${q}`));
const join = (b: B, w: W, sessionId: string) => b.post(path(w, '/agents')).set(H).send({ sessionId });
const texts = (res: { body: { items: { kind: string; message?: { text: string } }[] } }) => res.body.items.filter((i) => i.kind === 'message').map((i) => i.message!.text);
const agentUrl = (w: W, sid: string, channel = w.gch) => `/api/fleet/sessions/${sid}/chat/channels/${channel}/messages`;
const agentRead = (w: W, sid: string, token: string, channel?: string, q = '') => request(w.app).get(`${agentUrl(w, sid, channel)}${q}`).set('X-Podium-Token', token);
const agentSay = (w: W, sid: string, token: string, text: string, channel?: string) => request(w.app).post(agentUrl(w, sid, channel)).set('X-Podium-Token', token).send({ text });
const deliveriesOf = async (r: Promise<{ body: { deliveries?: { id: string; text?: string; channel?: string }[] } }>) => (await r).body.deliveries ?? [];
const logRows = async (w: W) => (await w.people.listLog({ page: 1, pageSize: 200 })).rows;
const requestsOf = async (b: B) => ((await b.get('/api/fleet/respond/peers')).body.requests ?? []) as { id: string }[];

describe('a group channel: two members and a third (#1489)', () => {
  it('lets members chat, shows a third member the messages with the membership lines merged by time, and counts unread by the new thread key', async () => {
    const w = await world();
    const sent = await say(w.b.ed, w, 'hello crew');
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ ok: true, message: { text: 'hello crew', mine: true, canChange: true }, warnings: [] });
    expect((await say(w.b.alex, w, 'hi Ed')).status).toBe(201);
    const first = await read(w.b.sam, w);
    expect(first.status).toBe(200);
    expect(first.body.channel).toBe(w.gch);
    expect(first.body.items.map((i: { kind: string; line?: { action: string; person: string } }) => (i.kind === 'line' ? `${i.line!.action}:${i.line!.person}` : 'message'))).toEqual(['added:Ed', 'added:Alex', 'added:Sam', 'message', 'message']);
    expect(texts(first)).toEqual(['hello crew', 'hi Ed']);
    // Unread and mentions are counted under `gch:<id>`, for the others and never for the author.
    const listed = (await w.b.sam.get(`${CH}/group-channels`)).body.channels;
    expect(listed).toEqual([expect.objectContaining({ id: w.gch, groupId: w.id, name: 'crew', thread: w.gch, unread: 2, mentions: 0, paused: false, disconnected: false, agents: [] })]);
    expect((await w.b.ed.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ unread: 1 });
    const marked = await w.b.sam.post(`${CH}/read`).set(H).send({ thread: w.gch, upTo: null });
    expect(marked.body).toMatchObject({ ok: true, unread: 0 });
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ unread: 0 });
    // A page at a time, newest first, and a cursor that is not ours is refused for a member.
    const newest = await read(w.b.sam, w, '?limit=2');
    expect(texts(newest)).toEqual(['hello crew', 'hi Ed']);
    expect(newest.body.older).not.toBeNull();
    expect(texts(await read(w.b.sam, w, `?limit=2&before=${newest.body.older}`))).toEqual([]);
    expect((await read(w.b.sam, w, '?before=junk')).status).toBe(400);
    expect((await read(w.b.sam, w, '?limit=0')).status).toBe(400);
  });

  it('lists the current members of the group as people, the viewer marked, so the members panel is drawn from the list read (#1492)', async () => {
    const w = await world();
    const people = (b: B) => b.get(`${CH}/group-channels`).then((r) => r.body.channels[0].people);
    expect(await people(w.b.sam)).toEqual([{ name: 'Alex', you: false }, { name: 'Ed', you: false }, { name: 'Sam', you: true }]);
    // A revoked person is not a current member, so is not listed.
    await w.people.revoke(w.alex.person.id);
    expect(await people(w.b.sam)).toEqual([{ name: 'Ed', you: false }, { name: 'Sam', you: true }]);
  });

  it('refuses an empty text, a text over the limit and a reply to a message that is not here, and takes a reply that is', async () => {
    const w = await world();
    expect((await say(w.b.ed, w, '   ')).status).toBe(400);
    expect((await say(w.b.ed, w, 'x'.repeat((await w.fleet.chat.core.limits()).maxChars + 1))).status).toBe(422);
    expect((await say(w.b.ed, w, 'a reply', { replyTo: 'gch_missing' })).status).toBe(404);
    expect((await say(w.b.ed, w, 'a reply', { replyTo: 'x'.repeat(100) })).status).toBe(404);
    const first = await say(w.b.ed, w, 'the first');
    const reply = await say(w.b.alex, w, 'the answer', { replyTo: first.body.message.id, issue: '#1489' });
    expect(reply.body.message).toMatchObject({ replyTo: first.body.message.id, issue: '#1489' });
  });

  it('answers an Admin who is not a member, the admin secret and a stranger with no such conversation, on a page and on a send', async () => {
    const w = await world();
    await say(w.b.ed, w, 'private to the crew');
    for (const b of [w.b.mia, w.b.root, w.b.secret]) {
      for (const res of [await read(b, w), await say(b, w, 'let me in'), await join(b, w, 'sess-dev'), await b.patch(path(w, '/messages/gch_x')).set(H).send({ text: 'x' }), await b.delete(path(w, '/messages/gch_x')).set(H), await b.delete(path(w, '/agents/sess-dev')).set(H)]) {
        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NO_SUCH);
      }
      // A channel that has no agents cannot be stopped by an Admin who is not in it either, and not at all by anyone else.
      expect((await b.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true })).status).toBe(404);
      expect((await b.put(path(w, '/disconnect')).set(H).send({ disconnected: true })).status).toBe(404);
      // Root is in Administrators, so its channel is listed for Root (#1493), and the crew's is not.
      expect((await b.get(`${CH}/group-channels`)).body.channels.map((c: { name: string }) => c.name)).toEqual(b === w.b.root ? ['administrators'] : []);
      expect((await b.post(`${CH}/read`).set(H).send({ thread: w.gch, upTo: null })).status).toBe(403);
    }
    // An address that is not an id, an id that is not there, and a request with no sign-in are the same answer or a sign-in.
    for (const where of ['crew', 'gch', '0', '99999', 'gch:abc']) expect((await w.b.ed.get(`${CH}/group-channels/${where}/messages`)).status, where).toBe(404);
    expect((await request(w.app).get(`${CH}/group-channels`)).status).toBe(403);
    expect(JSON.stringify((await logRows(w)))).not.toContain('private to the crew');
  });

  it('gives every Admin the Administrators channel as a member, with no warning, and refuses the admin secret, a person who is not an Admin and every way to stop it being there (#1493)', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    const adminPath = `${CH}/group-channels/${admins.id}`;
    // Root is an Admin, so a member: it is listed, read and written to as any member does, and nothing in the page is an Admin read.
    const listed = (await w.b.root.get(`${CH}/group-channels`)).body.channels;
    expect(listed).toEqual([expect.objectContaining({ id: `gch:${admins.id}`, groupId: admins.id, name: 'administrators', people: [{ name: 'Root', you: true }] })]);
    expect((await w.b.root.post(`${adminPath}/messages`).set(H).send({ text: 'admins only' })).status).toBe(201);
    const page = await w.b.root.get(`${adminPath}/messages`);
    expect(page.status).toBe(200);
    expect(texts(page)).toEqual(['admins only']);
    expect(page.body.adminReads ?? []).toEqual([]);
    // A second Admin sees the same channel and its messages.
    const second = await w.people.createPerson('Dana', admins.id);
    const dana = await signedIn(w, 'Dana', second.token);
    expect(texts(await dana.get(`${adminPath}/messages`))).toEqual(['admins only']);
    // The admin secret has no person, so it is no member of any channel, this one too; a person who is not an Admin and a crew member are refused as well.
    for (const b of [w.b.secret, w.b.mia, w.b.ed]) {
      for (const res of [await b.get(`${adminPath}/messages`), await b.post(`${adminPath}/messages`).set(H).send({ text: 'let me in' })]) {
        expect(res.status).toBe(404);
        expect(res.body.error).toBe(NO_SUCH);
      }
      expect((await b.get(`${CH}/group-channels`)).body.channels.map((c: { name: string }) => c.name)).not.toContain('administrators');
    }
    // The store refuses to archive, delete or rename it (the group routes say so: administrators.test.ts and groupRename.test.ts), and the channel is still there.
    await expect(w.people.deleteGroup(admins.id)).rejects.toMatchObject({ code: 'invalid' });
    await expect(w.people.renameGroup(admins.id, 'bosses')).rejects.toMatchObject({ code: 'invalid' });
    expect(texts(await w.b.root.get(`${adminPath}/messages`))).toEqual(['admins only']);
  });

  it('holds the author to their own message: edit and delete, another member refused, a tombstone left, and the admin secret has none', async () => {
    const w = await world();
    const mid = (await say(w.b.ed, w, 'first')).body.message.id as string;
    expect((await w.b.alex.patch(path(w, `/messages/${mid}`)).set(H).send({ text: 'mine' })).status).toBe(403);
    expect((await w.b.alex.delete(path(w, `/messages/${mid}`)).set(H)).status).toBe(403);
    expect((await w.b.ed.patch(path(w, '/messages/gch_nothing')).set(H).send({ text: 'x' })).status).toBe(404);
    expect((await w.b.ed.patch(path(w, `/messages/${'a'.repeat(80)}`)).set(H).send({ text: 'x' })).status).toBe(404);
    expect((await w.b.ed.patch(path(w, `/messages/${mid}`)).set(H).send({ text: '' })).status).toBe(400);
    const edited = await w.b.ed.patch(path(w, `/messages/${mid}`)).set(H).send({ text: 'first, changed' });
    expect(edited.body).toMatchObject({ ok: true, message: { text: 'first, changed', canChange: true } });
    expect(edited.body.message.editedAt).not.toBeNull();
    expect(texts(await read(w.b.alex, w))).toEqual(['first, changed']);
    const gone = await w.b.ed.delete(path(w, `/messages/${mid}`)).set(H);
    expect(gone.body.message).toMatchObject({ text: '', canChange: false });
    expect((await w.b.ed.delete(path(w, `/messages/${mid}`)).set(H)).status).toBe(409);
    expect((await w.b.ed.patch(path(w, `/messages/${mid}`)).set(H).send({ text: 'back' })).status).toBe(409);
    const log = JSON.stringify(await logRows(w));
    expect(log).toContain('gch_edited');
    expect(log).toContain('gch_deleted');
    expect(log).not.toContain('first, changed');
  });
});

describe('access follows membership at every call (#1489)', () => {
  it('loses access when a person is revoked, leaves or the group is archived, keeps the past, and gets it all back on return', async () => {
    const w = await world();
    await say(w.b.ed, w, 'before');
    await w.people.revoke(w.alex.person.id);
    // A revoked person's console is refused at the door, and the store says no even to a call that got past it: not a current member, so no such conversation.
    expect((await read(w.b.alex, w)).status).toBe(403);
    const viewer = { name: 'Alex', actor: 'Alex', admin: false, personId: w.alex.person.id };
    expect(await w.fleet.chat.groupChannels.page(viewer, w.id, { before: null, limit: 10 })).toMatchObject({ ok: false, status: 404, error: NO_SUCH });
    expect(await w.fleet.chat.groupChannels.send(viewer, w.id, { text: 'still here?' })).toMatchObject({ ok: false, status: 404 });
    expect(await w.fleet.chat.groupChannels.owns(viewer, w.gch)).toBe(false);
    await w.people.restore(w.alex.person.id);
    expect(texts(await read(await signedIn(w, 'Alex', w.alex.token), w))).toEqual(['before']);
    await w.people.removeFromGroup(w.sam.person.id, w.id);
    expect((await read(w.b.sam, w)).status).toBe(404);
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels).toEqual([]);
    await say(w.b.ed, w, 'after sam left');
    await w.people.addToGroup(w.sam.person.id, w.id);
    expect(texts(await read(w.b.sam, w))).toEqual(['before', 'after sam left']);
    // The archive of the group is the archive of its channel: nobody finds it, an Admin included, until it is unarchived under the same id.
    await w.people.deleteGroup(w.id, w.now());
    for (const b of [w.b.ed, w.b.root]) expect((await read(b, w)).status).toBe(404);
    expect((await w.b.ed.get(`${CH}/group-channels`)).body.channels).toEqual([]);
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true })).status).toBe(404);
    w.tick(1000);
    await w.people.unarchiveGroup(w.id, w.now());
    const back = await read(w.b.ed, w);
    expect(texts(back)).toEqual(['before', 'after sam left']);
    expect(back.body.items.filter((i: { kind: string }) => i.kind === 'line').map((i: { line: { action: string } }) => i.line.action).slice(-2)).toEqual(['archived', 'unarchived']);
    // A rename is one more permanent line, with who made it and the two names (#1487); the other lines carry none.
    w.tick(1000);
    await w.people.renameGroup(w.id, 'renamed-crew', w.now(), { name: 'Root', id: null });
    const renamed = (await read(w.b.ed, w)).body.items.filter((i: { kind: string }) => i.kind === 'line').map((i: { line: Record<string, unknown> }) => i.line);
    expect(renamed.at(-1)).toMatchObject({ action: 'renamed', by: 'Root', person: null, to: 'renamed-crew' });
    expect(typeof renamed.at(-1)!.from).toBe('string');
    expect(renamed[0]).not.toHaveProperty('from');
  });
});

describe('@ in a group channel (#1489)', () => {
  it('hands an @ of a member\'s own joined agent to it, framed, and names the channel by its id', async () => {
    const w = await world();
    expect((await join(w.b.ed, w, 'sess-dev')).status).toBe(201);
    const sent = await say(w.b.ed, w, '@dev@dev-box run the suite');
    expect(sent.body.message.mentions).toEqual([expect.objectContaining({ typed: 'dev@dev-box', sessionId: 'sess-dev', state: 'waiting' })]);
    const got = await deliveriesOf(w.reports.dev());
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ channel: w.gch });
    expect(got[0]!.text).toMatch(/Podium Chat, the group channel crew, Ed wrote/);
    expect(got[0]!.text).toContain('run the suite');
    // The message is now with the agent, so its author can no longer change it.
    expect((await w.b.ed.delete(path(w, `/messages/${sent.body.message.id}`)).set(H)).status).toBe(409);
  });

  it('delivers nothing for an @ of an agent that was not joined, of a person who is not in the channel, or of @group and @everyone, and counts nothing', async () => {
    const w = await world();
    const sent = await say(w.b.ed, w, '@Tester@ci-runner-01 hi, @Mia@console hi, @mia hi, @group @everyone @nobody@nowhere');
    expect(sent.status).toBe(201);
    expect(sent.body.message.mentions.map((m: { typed: string; state: string }) => [m.typed, m.state])).toEqual([['Tester@ci-runner-01', 'not-delivered'], ['Mia@console', 'not-delivered'], ['nobody@nowhere', 'not-delivered']]);
    expect(await deliveriesOf(w.reports.tester())).toEqual([]);
    const counts = await w.fleet.chat.core.store.readState.list(w.mia.person.id);
    expect(counts.filter((c) => c.thread === w.gch)).toEqual([]);
    expect((await w.b.alex.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ unread: 1, mentions: 0 });
  });

  it('gives a member a mention badge, by plain name or by name@console', async () => {
    const w = await world();
    await say(w.b.ed, w, '@Alex@console and @sam look');
    expect((await w.b.alex.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ unread: 1, mentions: 1 });
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ unread: 1, mentions: 1 });
  });

  it('delivers a mention of a joined agent whose name has spaces in it, typed whole (#1157)', async () => {
    const w = await world();
    expect((await post(w, w.ed.token, report('Ed', 'sess-spaced', 'Say ready one word', MAC))).status).toBe(200);
    expect((await join(w.b.ed, w, 'sess-spaced')).status).toBe(201);
    const sent = await say(w.b.ed, w, '@Say ready one word@dev-box reply with one word');
    expect(sent.status).toBe(201);
    expect(sent.body.message.mentions).toEqual([expect.objectContaining({ typed: 'Say ready one word@dev-box', sessionId: 'sess-spaced', state: 'waiting' })]);
  });

  it('does not deliver a mention of a spaced name to its agent when the machine typed only starts with the machine of that agent (#1157)', async () => {
    const w = await world();
    expect((await post(w, w.ed.token, report('Ed', 'sess-spaced', 'Say ready one word', MAC))).status).toBe(200);
    expect((await join(w.b.ed, w, 'sess-spaced')).status).toBe(201);
    expect((await post(w, w.ed.token, report('Ed', 'sess-say', 'Say', MAC))).status).toBe(200);
    expect((await join(w.b.ed, w, 'sess-say')).status).toBe(201);
    // It is shown as not delivered, and never reaches the agent on the shorter machine or the one called by its first word.
    for (const machine of ['dev-box-2', 'dev-box.local']) {
      const sent = await say(w.b.ed, w, `@Say ready one word@${machine} reply with one word`);
      expect(sent.status).toBe(201);
      expect(sent.body.message.mentions).toEqual([expect.objectContaining({ typed: `Say ready one word@${machine}`, sessionId: null, state: 'not-delivered' })]);
    }
  });

  it('refuses a name that a member and a joined agent share, and asks which', async () => {
    const w = await world();
    await post(w, w.ed.token, report('Ed', 'sess-sam', 'Sam', LINUX));
    expect((await join(w.b.ed, w, 'sess-sam')).status).toBe(201);
    const res = await say(w.b.ed, w, '@Sam look');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/More than one agent or person in this channel is called Sam/);
    expect((await say(w.b.ed, w, '@Sam@ci-runner-01 look')).body.message.mentions[0]).toMatchObject({ sessionId: 'sess-sam', state: 'waiting' });
    expect((await say(w.b.ed, w, '@Sam@console look')).body.message.mentions[0]).toMatchObject({ typed: 'Sam@console', state: 'done' });
  });

  it('holds a message for another member\'s agent until its owner allows it, tells the owner, and then calls the agent in', async () => {
    const w = await world();
    expect((await join(w.b.alex, w, 'sess-alex')).status).toBe(201);
    const sent = await say(w.b.ed, w, '@review@alex-box please read the channel');
    expect(sent.body.message.mentions[0]).toMatchObject({ sessionId: 'sess-alex', state: 'approval', why: 'Waiting for Alex to approve' });
    // Held: the owner is told and the agent is handed nothing yet, and cannot read the channel.
    const reqs = await requestsOf(w.b.alex);
    expect(reqs).toHaveLength(1);
    expect(await deliveriesOf(w.reports.alex())).toEqual([]);
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
    // The author can still change a message that waits for the owner, and the copy with the owner changes with it (#1525), as in a public channel.
    const edited = await w.b.ed.patch(path(w, `/messages/${sent.body.message.id}`)).set(H).send({ text: '@review@alex-box please read the channel, then answer' });
    expect(edited.status).toBe(200);
    expect(edited.body.message).toMatchObject({ canChange: true, mentions: [expect.objectContaining({ state: 'approval' })] });
    expect((await w.b.alex.post(`/api/fleet/respond/peers/requests/${reqs[0]!.id}`).set(H).send({ answer: 'deliver' })).status).toBe(200);
    // Allowed: the edited text goes to the agent over the link, as a person's message, the mention moves on, and the agent is called into the channel.
    const handed = ((await w.reports.alex()).body.peerDeliveries ?? []) as { text: string }[];
    expect(handed).toHaveLength(1);
    expect(handed[0]!.text).toContain('then answer');
    expect((await read(w.b.ed, w)).body.items.at(-1).message.mentions[0]).toMatchObject({ state: 'waiting', why: null });
    const read1 = await agentRead(w, 'sess-alex', w.alex.token);
    expect(read1.status).toBe(200);
    expect(read1.body).toMatchObject({ ok: true, channel: w.gch, older: null });
    expect(read1.body.messages.map((m: { text: string }) => m.text)).toEqual(['@review@alex-box please read the channel, then answer']);
    const answered = await agentSay(w, 'sess-alex', w.alex.token, 'Read it. Password=hunter2 is fine.');
    expect(answered.status).toBe(201);
    expect(texts(await read(w.b.ed, w))).toEqual(['@review@alex-box please read the channel, then answer', 'Read it. Password=[redacted] is fine.']);
    // The call-in lasts an hour.
    w.tick(61 * 60_000);
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
  });

  it('puts an @ of another member\'s agent on the not-delivered list when its owner cannot be asked', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    await post(w, w.alex.token, report('Alex', 'sess-alex', 'review', BOX, { respond: { level: 'off', accepts: [], limits: [] } }));
    const sent = await say(w.b.ed, w, '@review@alex-box hi');
    expect(sent.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(sent.body.warnings).toHaveLength(1);
    const noAsk = vi.spyOn(w.fleet.chat.core, 'across', 'get').mockReturnValue(null);
    await post(w, w.alex.token, report('Alex', 'sess-alex', 'review', BOX));
    expect((await say(w.b.ed, w, '@review@alex-box hi')).body.message.mentions[0].why).toBe('Podium cannot hand this agent a message from another person');
    noAsk.mockRestore();
  });

  it('hands an @ of a session whose reporter does not take messages back as not-delivered, with the reason', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await post(w, w.ed.token, report('Ed', 'sess-dev', 'dev', MAC, { respond: { level: 'off', accepts: [], limits: [] } }));
    const sent = await say(w.b.ed, w, '@dev@dev-box hi');
    expect(sent.body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    expect(sent.body.warnings).toHaveLength(1);
  });
});

describe('agents in a group channel (#1489)', () => {
  it('joins only its own person\'s agent, once, and lists a channel only to an agent that is in it, by id', async () => {
    const w = await world();
    expect((await join(w.b.ed, w, 'sess-alex')).status).toBe(404);
    expect((await join(w.b.ed, w, 'sess-nothing')).status).toBe(404);
    expect((await w.b.ed.post(path(w, '/agents')).set(H).send({})).status).toBe(404);
    expect((await join(w.b.mia, w, 'sess-dev')).status).toBe(404);
    expect((await join(w.b.ed, w, 'sess-dev')).body).toEqual({ ok: true, joined: true });
    const again = await join(w.b.ed, w, 'sess-dev');
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ ok: true, joined: false });
    const spy = vi.spyOn(w.fleet.chat.core.store.groupChannels, 'joinAgent').mockResolvedValueOnce('refused');
    expect((await join(w.b.ed, w, 'sess-tester')).status).toBe(409);
    spy.mockRestore();
    const info = (await w.b.alex.get(`${CH}/group-channels`)).body.channels[0];
    expect(info.agents).toEqual([expect.objectContaining({ sessionId: 'sess-dev', name: 'dev', owner: 'Ed', mine: false, active: true, live: true })]);
    const catalogue = await request(w.app).get('/api/fleet/sessions/sess-dev/chat/channels').set('X-Podium-Token', w.ed.token);
    expect(catalogue.body.groupChannels).toEqual([{ id: w.gch, name: 'crew' }]);
    expect((await request(w.app).get('/api/fleet/sessions/sess-tester/chat/channels').set('X-Podium-Token', w.ed.token)).body.groupChannels).toBeUndefined();
    // Only its person takes it out.
    expect((await w.b.alex.delete(path(w, '/agents/sess-dev')).set(H)).status).toBe(404);
    expect((await w.b.ed.delete(path(w, '/agents/sess-dev')).set(H)).body).toEqual({ ok: true });
    expect((await request(w.app).get('/api/fleet/sessions/sess-dev/chat/channels').set('X-Podium-Token', w.ed.token)).body.groupChannels).toBeUndefined();
  });

  it('refuses an agent that was not joined, one whose person left, and another person\'s agent, as no such conversation', async () => {
    const w = await world();
    await say(w.b.ed, w, '@dev@dev-box hello');
    for (const res of [await agentRead(w, 'sess-dev', w.ed.token), await agentSay(w, 'sess-dev', w.ed.token, 'hi')]) {
      expect(res.status).toBe(404);
      expect(res.body.error).toBe(NO_SUCH);
    }
    await join(w.b.ed, w, 'sess-dev');
    // Joined but never called in: refused in words. An @ calls it in.
    expect((await agentRead(w, 'sess-dev', w.ed.token)).body.error).toBe('You were not called into this channel in the last hour.');
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'hi')).status).toBe(403);
    await say(w.b.ed, w, '@dev@dev-box hello again');
    const got = await agentRead(w, 'sess-dev', w.ed.token);
    expect(got.status).toBe(200);
    expect(got.body.messages.map((m: { text: string; authorKind: string }) => m.text)).toEqual(['@dev@dev-box hello', '@dev@dev-box hello again']);
    expect(got.body.messages[0]).not.toHaveProperty('sessionId');
    // The reporter writes the id with its colon escaped (the TLS helper's route gate refuses a bare one); the server reads it as the same channel.
    const escaped = await agentRead(w, 'sess-dev', w.ed.token, w.gch.replace(':', '%3A'));
    expect(escaped.status).toBe(200);
    expect(escaped.body.messages).toEqual(got.body.messages);
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'escaped hi', w.gch.replace(':', '%3A'))).status).toBe(201);
    // Another person's token on Ed's session is refused by the session gate, and Alex's agent is not in the channel.
    expect((await agentRead(w, 'sess-dev', w.alex.token)).status).not.toBe(200);
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(404);
    // A reply to a message and the cursor of an older page.
    const mid = got.body.messages[1].id as string;
    const reply = await request(w.app).post(agentUrl(w, 'sess-dev')).set('X-Podium-Token', w.ed.token).send({ text: 'answering', replyTo: mid });
    expect(reply.status).toBe(201);
    expect((await request(w.app).post(agentUrl(w, 'sess-dev')).set('X-Podium-Token', w.ed.token).send({ text: 'x', replyTo: 'gch_missing' })).status).toBe(404);
    expect((await request(w.app).post(agentUrl(w, 'sess-dev')).set('X-Podium-Token', w.ed.token).send({ text: 'x', replyTo: 'y'.repeat(100) })).status).toBe(404);
    expect((await request(w.app).post(agentUrl(w, 'sess-dev')).set('X-Podium-Token', w.ed.token).send({ text: '' })).status).toBe(400);
    expect((await agentRead(w, 'sess-dev', w.ed.token, undefined, '?before=junk')).status).toBe(400);
    // The owner leaves the group: the agent loses access at once, for a read, a post and the next call.
    await w.people.removeFromGroup(w.ed.person.id, w.id);
    for (const res of [await agentRead(w, 'sess-dev', w.ed.token), await agentSay(w, 'sess-dev', w.ed.token, 'still here')]) expect(res.status).toBe(404);
    await w.people.addToGroup(w.ed.person.id, w.id);
    expect((await agentRead(w, 'sess-dev', w.ed.token)).status).toBe(200);
  });

  it('drops a message already queued for an agent when its owner leaves, or the channel is stopped, before it is handed over', async () => {
    const w = await world();
    for (const sid of ['sess-dev', 'sess-tester']) await join(w.b.ed, w, sid);
    await say(w.b.ed, w, '@dev@dev-box one');
    await say(w.b.ed, w, '@Tester@ci-runner-01 two');
    // Stopped after queueing: nothing is handed over to that agent; the other, not stopped, would have been handed its own.
    expect((await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: true })).status).toBe(200);
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: false });
    await say(w.b.ed, w, '@dev@dev-box three');
    await w.people.removeFromGroup(w.ed.person.id, w.id);
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    expect(await deliveriesOf(w.reports.tester())).toEqual([]);
    // A delivery that was taken is no longer tracked: a later report finds nothing to check.
    await w.people.addToGroup(w.ed.person.id, w.id);
    await say(w.b.ed, w, '@dev@dev-box four');
    const [d] = await deliveriesOf(w.reports.dev());
    expect(d!.text).toContain('four');
    await request(w.app).post(`/api/fleet/sessions/sess-dev/deliveries/${d!.id}/result`).set('X-Podium-Token', w.ed.token).send({ result: 'took' });
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
  });
});

describe('stopping a group channel (#1489)', () => {
  it('lets a member pause and disconnect it for their own agents, and a stopped channel delivers nothing to them and refuses their posts', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box hello');
    // A flag that is not true or false is refused with a code (PATTERNS: a refusal carries a lowercase, hyphenated code).
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: 'yes' })).body).toEqual({ ok: false, error: 'paused must be true or false', code: 'invalid' });
    expect((await w.b.ed.put(path(w, '/disconnect')).set(H).send({})).body).toEqual({ ok: false, error: 'disconnected must be true or false', code: 'invalid' });
    const paused = await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true });
    expect(paused.body).toMatchObject({ ok: true, paused: true, pausedByAdmin: null, pausedForEveryone: false });
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'hi')).status).toBe(409);
    expect((await w.b.ed.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ paused: true });
    // Held while paused, and handed over on the resume (#1525).
    expect((await say(w.b.ed, w, '@dev@dev-box again')).body.message.mentions[0]).toMatchObject({ state: 'held', why: 'crew is paused' });
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false })).body).toMatchObject({ paused: false, delivered: 1 });
    const gone = await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: true });
    expect(gone.body).toMatchObject({ disconnected: true, disconnectedForEveryone: false });
    expect((await agentRead(w, 'sess-dev', w.ed.token)).body.error).toMatch(/disconnected for your agents. Your person reconnects it/);
    expect((await say(w.b.ed, w, '@dev@dev-box once more')).body.message.mentions[0].why).toMatch(/is disconnected for dev's person/);
    // Another member's agents are not stopped by it.
    await join(w.b.alex, w, 'sess-alex');
    expect((await w.b.alex.get(`${CH}/group-channels`)).body.channels[0]).toMatchObject({ disconnected: false });
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: 'yes' })).status).toBe(400);
    expect((await w.b.ed.put(path(w, '/disconnect')).set(H).send({})).status).toBe(400);
    expect((await w.b.alex.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true })).status).toBe(403);
  });

  it('lets an Admin stop a channel that has agents for everyone, tells the members in the console and in podium-reporter, logs it, and lets no member undo it', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await join(w.b.alex, w, 'sess-alex');
    await say(w.b.ed, w, '@dev@dev-box hello');
    const paused = await w.b.root.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true });
    expect(paused.status).toBe(200);
    expect(paused.body).toMatchObject({ paused: true, pausedByAdmin: 'Root', pausedForEveryone: true });
    // In the console: a record on the channel, owed to each member, shown with a page of it and marked seen by it.
    const page = await read(w.b.sam, w);
    expect(page.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'paused' })]);
    // In the reporter: a callout in each member's live session, without any text of the channel.
    const notices = ((await w.reports.dev()).body.adminNotices ?? []) as { text: string }[];
    expect(notices.map((n) => n.text)).toContain('Root (an Admin) paused the group channel crew.');
    expect(JSON.stringify(notices)).not.toContain('hello');
    const rows = await logRows(w);
    expect(rows.some((r) => r.kind === 'gch_paused' && r.detail.includes(`gch:${w.id}`) && r.detail.includes('for everyone'))).toBe(true);
    // Everyone's agents are stopped, and a member cannot lift an Admin's pause.
    for (const [token, sid] of [[w.ed.token, 'sess-dev'], [w.alex.token, 'sess-alex']] as const) expect((await agentSay(w, sid, token, 'hi')).status).toBe(409);
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'hi')).body.error).toBe(`crew is paused for everyone, so nothing can be posted until it is resumed.`);
    const stay = await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false, everyone: true });
    expect(stay.status).toBe(403);
    const own = await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false });
    expect(own.body).toMatchObject({ paused: true, pausedByAdmin: 'Root' });
    expect((await w.b.root.put(path(w, '/pause')).set(H).send({ paused: false, everyone: true })).body).toMatchObject({ paused: false, pausedByAdmin: null });
    expect(((await read(w.b.sam, w)).body.adminReads as { kind: string }[]).map((r) => r.kind)).toEqual(['paused', 'resumed']);
    // The Admin secret may disconnect it too, and is named so.
    const cut = await w.b.secret.put(path(w, '/disconnect')).set(H).send({ disconnected: true, everyone: true });
    expect(cut.body).toMatchObject({ disconnected: true, disconnectedForEveryone: true });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).body.error).toBe('crew is disconnected for your agents. An Admin reconnects it.');
    expect((await w.b.secret.put(path(w, '/disconnect')).set(H).send({ disconnected: false, everyone: true })).body.disconnected).toBe(false);
    const kinds = (await logRows(w)).map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(['gch_paused', 'gch_resumed', 'gch_disconnected', 'gch_reconnected']));
    // There is no clear.
    expect((await w.b.root.delete(path(w, '/messages')).set(H)).status).toBe(404);
    expect((await w.b.ed.delete(path(w, '/messages')).set(H)).status).toBe(404);
  });

  it('lets an Admin who is a member stop it for everyone without being told of their own act, and an Admin act once per change', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    await w.people.addToGroup(w.ed.person.id, admins.id);
    await w.people.addToGroup(w.ed.person.id, admins.id);
    const own = await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ paused: true, pausedForEveryone: true });
    // The second stop of the same state changes nothing and is not told again.
    await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true });
    expect(((await read(w.b.alex, w)).body.adminReads as { kind: string }[]).map((r) => r.kind)).toEqual(['paused']);
    expect(((await read(w.b.ed, w)).body.adminReads as { kind: string }[]).map((r) => r.kind)).toEqual(['paused']);
  });
});

describe('a group channel is on its own path (#1489)', () => {
  it('is never returned by a public, My group, overview, address or agent route, and a name or a number never reaches it', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box SECRET-OF-THE-CREW');
    const seen: string[] = [];
    for (const b of [w.b.ed, w.b.alex, w.b.root, w.b.secret]) {
      for (const url of [CH, `${CH}/channels/general/messages`, `${CH}/channels/group/messages`, `${CH}/channels/crew/messages`, `${CH}/channels/gch:${w.id}/messages`, `${CH}/channels/${w.id}/messages`, `${CH}/addresses`, `${CH}/addresses?channel=crew`, `${CH}/people`]) {
        const res = await b.get(url);
        seen.push(JSON.stringify(res.body));
        if (url.includes('crew/messages') || url.includes(`${w.id}/messages`)) expect(res.status, url).toBe(404);
      }
    }
    expect((await w.b.ed.get(`${CH}?owner=Alex`)).status).toBe(403);
    expect((await w.b.root.get(`${CH}?owner=Ed`)).status).toBe(200);
    seen.push(JSON.stringify((await w.b.root.get(`${CH}?owner=Ed`)).body));
    // An agent: a name, a bare number and a wrong address are all "no such channel", and its list holds ids and names of channels it is in, no text.
    for (const channel of ['crew', `${w.id}`, 'gch', 'gch:abc', 'gch:0', 'GCH:1']) {
      const res = await agentRead(w, 'sess-dev', w.ed.token, channel);
      expect(res.status, channel).toBe(404);
      seen.push(JSON.stringify(res.body));
    }
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'x', 'gch:abc')).status).toBe(404);
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'x', 'crew')).status).toBe(404);
    seen.push(JSON.stringify((await request(w.app).get('/api/fleet/sessions/sess-dev/chat/channels').set('X-Podium-Token', w.ed.token)).body));
    for (const body of seen) expect(body).not.toContain('SECRET-OF-THE-CREW');
    // Its own messages are never another channel's: nothing was written to General or My group.
    expect((await w.b.ed.get(`${CH}/channels/general/messages`)).body.messages).toEqual([]);
    expect((await w.b.ed.get(`${CH}/channels/group/messages`)).body.messages).toEqual([]);
  });

  it('keeps a post to My group, General and a public channel out of a group channel, and reads each in its own place', async () => {
    const w = await world();
    await w.b.ed.post(`${CH}/channels/general/messages`).set(H).send({ text: 'for everyone' });
    await w.b.ed.post(`${CH}/channels/group/messages`).set(H).send({ text: 'for my group' });
    await say(w.b.ed, w, 'for the crew');
    expect(texts(await read(w.b.ed, w))).toEqual(['for the crew']);
    expect((await w.b.ed.get(`${CH}/channels/general/messages`)).body.messages.map((m: { text: string }) => m.text)).toEqual(['for everyone']);
    expect((await w.b.ed.get(`${CH}/channels/group/messages`)).body.messages.map((m: { text: string }) => m.text)).toEqual(['for my group']);
    expect((await w.b.ed.post(`${CH}/read`).set(H).send({ thread: `gch:${w.id + 1}`, upTo: null })).status).toBe(403);
  });
});

describe('the edges of a group channel (#1489)', () => {
  const viewerOf = (w: W, p: { person: { id: number; name: string } }) => ({ name: p.person.name, actor: p.person.name, admin: false, personId: p.person.id });

  it('addresses an agent by its id or by the start of its session id, and refuses an edit that changes who is mentioned or leaves nothing', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    const agentId = w.fleet.peers.messages.live('sess-dev')!.agentId;
    expect((await say(w.b.ed, w, `@dev@dev-box#${agentId} one`)).body.message.mentions[0]).toMatchObject({ sessionId: 'sess-dev' });
    expect((await say(w.b.ed, w, '@dev@dev-box#sess-d two')).body.message.mentions[0]).toMatchObject({ sessionId: 'sess-dev' });
    expect((await say(w.b.ed, w, '@dev@dev-box#99999 three')).body.message.mentions[0]).toMatchObject({ state: 'not-delivered' });
    const plain = (await say(w.b.ed, w, 'hello')).body.message.id as string;
    w.tick(61_000);
    expect((await w.b.ed.patch(path(w, `/messages/${plain}`)).set(H).send({ text: 'hello @Alex@console' })).status).toBe(422);
    expect((await w.b.ed.patch(path(w, `/messages/${plain}`)).set(H).send({ text: '\u0000\u0001' })).status).toBe(400);
    expect((await w.b.ed.patch(path(w, `/messages/${plain}`)).set(H).send({ text: 'hello again' })).status).toBe(200);
  });

  it('keeps nothing delivered when the store refuses a post, or loses the channel between the check and the store', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await join(w.b.alex, w, 'sess-alex');
    const store = w.fleet.chat.core.store.groupChannels;
    const post = vi.spyOn(store, 'post').mockRejectedValueOnce(new Error('the store said no'));
    const refused = await say(w.b.ed, w, '@dev@dev-box @review@alex-box hi');
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('the store said no');
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    post.mockResolvedValueOnce(null);
    expect((await say(w.b.ed, w, '@dev@dev-box hi')).body.error).toBe(NO_SUCH);
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    post.mockRestore();
    // A page the store says is not there is no such conversation too.
    const page = vi.spyOn(store, 'page').mockResolvedValueOnce(null);
    expect((await read(w.b.ed, w)).body.error).toBe(NO_SUCH);
    page.mockRestore();
  });

  it('answers a post of an agent whose person left between the checks, and reads no page it cannot find', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box hi');
    const store = w.fleet.chat.core.store.groupChannels;
    const post = vi.spyOn(store, 'post').mockResolvedValueOnce(null);
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'hi')).status).toBe(404);
    post.mockRestore();
    // A call-in the store does not find is no call-in; one it finds, with the page of the read itself gone, is no such conversation.
    const since = vi.spyOn(store, 'mentionsSince').mockResolvedValueOnce([]);
    expect((await agentRead(w, 'sess-dev', w.ed.token)).status).toBe(403);
    since.mockRestore();
    const page = vi.spyOn(store, 'page').mockResolvedValueOnce(null);
    expect((await agentRead(w, 'sess-dev', w.ed.token)).status).toBe(404);
    page.mockRestore();
  });

  it('pages an agent\'s read by the hour and by about 30,000 characters, with a cursor for the rest', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    const store = w.fleet.chat.core.store.groupChannels;
    const as = (text: string) => store.post(w.id, { authorKind: 'person', authorRef: 'Alex', authorName: 'Alex', authorId: w.alex.person.id, text });
    await as('older than an hour');
    w.tick(61 * 60_000);
    // 50 fresh messages fill the first page, and the one before them is outside the hour, so there is no older page to ask for.
    for (let i = 0; i < 49; i++) await as(`fresh ${i}`);
    await say(w.b.ed, w, '@dev@dev-box read this');
    const first = await agentRead(w, 'sess-dev', w.ed.token);
    expect(first.body.messages).toHaveLength(50);
    expect(first.body.messages.at(-1).text).toBe('@dev@dev-box read this');
    expect(first.body.older).toBeNull();
    // Inside the hour, more than a page: the cursor leads to the rest.
    for (let i = 0; i < 20; i++) await as(`more ${i}`);
    const second = await agentRead(w, 'sess-dev', w.ed.token);
    expect(second.body.older).not.toBeNull();
    const rest = await agentRead(w, 'sess-dev', w.ed.token, undefined, `?before=${second.body.older}`);
    expect(rest.body.messages.length).toBeGreaterThan(0);
    // Long messages are cut by characters: a page is as many of the newest as fit, and the cursor gives the rest.
    const long = 'y'.repeat((await w.fleet.chat.core.limits()).maxChars);
    for (let i = 0; i < 10; i++) await as(long);
    const cut = await agentRead(w, 'sess-dev', w.ed.token);
    const chars = (cut.body.messages as { text: string }[]).reduce((n, m) => n + m.text.length, 0);
    expect(chars).toBeLessThanOrEqual(30_000 + long.length);
    expect(cut.body.messages.length).toBeLessThan(50);
    expect(cut.body.older).not.toBeNull();
  });

  it('is not told by an answer about an agent that asked nothing in a channel, and forgets what it was asked after the hour', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    await join(w.b.ed, w, 'sess-dev');
    w.fleet.chat.core.tellAcross({ personId: 99, sessionId: 'sess-nobody', from: ['approval'], state: 'waiting', why: null });
    // Two people ask Alex's agent, and a third asks Ed's an hour later: what the first two asked is forgotten.
    expect((await say(w.b.ed, w, '@review@alex-box one')).body.message.mentions[0]).toMatchObject({ state: 'approval' });
    expect((await say(w.b.sam, w, '@review@alex-box two')).body.message.mentions[0]).toMatchObject({ state: 'approval' });
    w.tick(61 * 60_000);
    expect((await say(w.b.alex, w, '@dev@dev-box three')).body.message.mentions[0]).toMatchObject({ state: 'approval' });
    // Declined: the agent is not called in, and the question is dropped.
    for (const r of await requestsOf(w.b.alex)) await w.b.alex.post(`/api/fleet/respond/peers/requests/${r.id}`).set(H).send({ answer: 'decline' });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
  });

  it('calls the agent in at once when its owner already allowed this person, and shows an agent with no person no channel', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    await say(w.b.ed, w, '@review@alex-box first');
    const [q] = await requestsOf(w.b.alex);
    await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' });
    w.tick(61 * 60_000);
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
    // The link is open now, so the next @ is handed over without asking and calls it in.
    const next = await say(w.b.ed, w, '@review@alex-box second');
    expect(next.body.message.mentions[0]).toMatchObject({ state: 'waiting' });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(200);
    // A session reported with the admin secret has no person, so no channel.
    expect(await w.fleet.chat.groupChannels.channelsOfAgent({ ...w.fleet.peers.messages.live('sess-alex')!, ownerId: null })).toEqual([]);
  });

  it('lists no member when the people directory cannot say who is in a group', async () => {
    const w = await world();
    const people = w.fleet.chat.core.people;
    w.fleet.chat.core.people = { list: people!.list.bind(people) };
    expect(await w.fleet.chat.groupChannels.members(w.id)).toEqual([]);
    w.fleet.chat.core.people = people;
    expect((await w.fleet.chat.groupChannels.members(w.id)).map((m) => m.name).sort()).toEqual(['Alex', 'Ed', 'Sam']);
    expect(viewerOf(w, w.ed).personId).toBe(w.ed.person.id);
  });
});

describe('the routes refuse before they look (#1489)', () => {
  it('answers a request with no sign-in, and an id that is not one, on every route, before any store is read', async () => {
    const w = await world();
    const calls: [string, string][] = [['get', '/messages'], ['post', '/messages'], ['patch', '/messages/gch_x'], ['delete', '/messages/gch_x'], ['post', '/agents'], ['delete', '/agents/sess-dev'], ['put', '/pause'], ['put', '/disconnect']];
    const store = vi.spyOn(w.fleet.chat.core.store.groupChannels, 'isMember');
    for (const [method, rest] of calls) {
      const unsigned = await (request(w.app) as unknown as Record<string, (u: string) => request.Test>)[method]!(`${CH}/group-channels/${w.id}${rest}`).set(H).send({ text: 'x', paused: true, disconnected: true });
      expect(unsigned.status, `${method} ${rest}`).toBe(403);
      const named = await (w.b.ed as unknown as Record<string, (u: string) => request.Test>)[method]!(`${CH}/group-channels/crew${rest}`).set(H).send({ text: 'x', paused: true, disconnected: true });
      expect(named.status, `${method} ${rest}`).toBe(404);
      expect(named.body.error).toBe(NO_SUCH);
    }
    expect(store).not.toHaveBeenCalled();
    store.mockRestore();
  });
});

describe('a group channel route called with no body (#1489)', () => {
  it('answers each route that reads a body as a refusal, never a crash', async () => {
    const w = await world();
    const mid = (await say(w.b.ed, w, 'hello')).body.message.id as string;
    expect((await w.b.ed.post(path(w, '/messages')).set(H)).status).toBe(400);
    expect((await w.b.ed.patch(path(w, `/messages/${mid}`)).set(H)).status).toBe(400);
    expect((await w.b.ed.post(path(w, '/agents')).set(H)).status).toBeGreaterThanOrEqual(400);
    for (const verb of ['pause', 'disconnect']) {
      const res = await w.b.ed.put(path(w, `/${verb}`)).set(H);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('invalid');
    }
  });
});

describe('the review findings of a group channel (#1489)', () => {
  const internals = (w: W) => w.fleet.chat.groupChannels as unknown as { pending: Map<string, unknown> };

  it('does not call an agent into a channel because of an answer about another message from the same person', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    expect((await say(w.b.ed, w, '@review@alex-box please read the channel')).body.message.mentions[0]).toMatchObject({ state: 'approval' });
    // What became of some other message of Ed's to the same agent (a direct message, or a public channel's) says nothing about this one.
    for (const state of ['waiting', 'working'] as const) w.fleet.chat.core.tellAcross({ personId: w.ed.person.id, sessionId: 'sess-alex', from: ['approval', 'waiting'], state, why: null, messageId: 'some-other-message' });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
    expect((await agentSay(w, 'sess-alex', w.alex.token, 'sneaking in')).status).toBe(403);
  });

  it('calls an agent in once its owner allows the channel message itself', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    await say(w.b.ed, w, '@review@alex-box please read the channel');
    const [q] = await requestsOf(w.b.alex);
    expect((await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' })).status).toBe(200);
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(200);
  });

  it('keeps a call-in through a restart, from the stored mention, for the hour after the owner allowed it and not after (#1525)', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    await say(w.b.ed, w, '@review@alex-box one');
    // The owner allows it 20 minutes later: the hour runs from the allow, not from the post.
    w.tick(20 * 60_000);
    const [q] = await requestsOf(w.b.alex);
    await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' });
    // A new service over the same store has nothing in memory, and still finds the call-in, 65 minutes after the post.
    const fresh = new GroupChannelChat(w.fleet.chat.core, w.fleet.chat.adminReads, w.fleet.chat.pins);
    const agent = w.fleet.peers.messages.live('sess-alex')!;
    w.tick(45 * 60_000);
    expect(await fresh.agentPost(agent, w.id, { text: 'on it' })).toMatchObject({ ok: true });
    // It reads the last hour only, which no longer holds the post that called it in.
    expect(await fresh.agentRead(agent, w.id, null)).toEqual({ messages: [expect.objectContaining({ text: 'on it' })], older: null });
    w.tick(16 * 60_000);
    expect(await fresh.agentRead(agent, w.id, null)).toMatchObject({ ok: false, status: 403 });
    expect(await fresh.agentPost(agent, w.id, { text: 'late' })).toMatchObject({ ok: false, status: 403 });
    expect(internals(w)).not.toHaveProperty('called');
  });

  it('is not left tracking a delivery that ended before the store answered', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    const store = w.fleet.chat.core.store.groupChannels;
    const real = store.post.bind(store);
    const post = vi.spyOn(store, 'post').mockImplementationOnce(async (...args) => {
      // The agent takes the delivery while the message is being stored.
      const [d] = await deliveriesOf(w.reports.dev());
      await request(w.app).post(`/api/fleet/sessions/sess-dev/deliveries/${d!.id}/result`).set('X-Podium-Token', w.ed.token).send({ result: 'took' });
      return real(...args);
    });
    expect((await say(w.b.ed, w, '@dev@dev-box quick')).status).toBe(201);
    post.mockRestore();
    expect(internals(w).pending.size).toBe(0);
  });

  it('answers an Admin who is not a member no such conversation for an archived channel that still has agents', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await w.people.deleteGroup(w.id, w.now());
    for (const [flag, route] of [['paused', '/pause'], ['disconnected', '/disconnect']] as const) {
      const out = await w.b.root.put(path(w, route)).set(H).send({ [flag]: true, everyone: true });
      expect(out.status).toBe(404);
      expect(out.body.error).toBe(NO_SUCH);
    }
    expect((await logRows(w)).some((r) => r.kind === 'gch_paused' || r.kind === 'gch_disconnected')).toBe(false);
  });

  it('reads gch: in any case as a group channel on an agent route, and never lets a name reach one', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box hi');
    expect((await agentRead(w, 'sess-dev', w.ed.token, `GCH:${w.id}`)).status).toBe(200);
    expect((await agentSay(w, 'sess-dev', w.ed.token, 'hello', `Gch:${w.id}`)).status).toBe(201);
    expect((await agentRead(w, 'sess-dev', w.ed.token, 'GCH:99')).status).toBe(404);
    expect((await agentRead(w, 'sess-dev', w.ed.token, 'crew')).status).toBe(404);
  });
});

describe('a mention\'s state is kept with the message (#1525)', () => {
  type Mention = { state: string; why: string | null };
  /** The mentions of the message with this text, as a member reads them. */
  const mentionsOf = async (w: W, text: string): Promise<Mention[]> =>
    ((await read(w.b.ed, w)).body.items as { kind: string; message?: { text: string; mentions: Mention[] } }[]).find((i) => i.kind === 'message' && i.message!.text === text)!.message!.mentions;
  /** Waits for the first mention of the message with this text to read `want`: a delivery's outcome is recorded after the request that caused it has answered. */
  const settles = (w: W, text: string, want: Partial<Mention>) => vi.waitFor(async () => expect((await mentionsOf(w, text))[0]).toMatchObject(want));
  const result = (w: W, sid: string, token: string, id: string, outcome: 'took' | 'refused') => request(w.app).post(`/api/fleet/sessions/${sid}/deliveries/${id}/result`).set('X-Podium-Token', token).send({ result: outcome });
  const copyOf = async (w: W, messageId: string) => (await w.fleet.chat.core.store.groupChannels.getMessage(w.id, messageId))!.mentions[0]!.copyId as string;

  it('follows a delivery: taken is working, refused is not delivered with the reason, and the Admin log has both without the text', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box take this');
    const [d] = await deliveriesOf(w.reports.dev());
    await result(w, 'sess-dev', w.ed.token, d!.id, 'took');
    await settles(w, '@dev@dev-box take this', { state: 'working', why: null });
    await say(w.b.ed, w, '@dev@dev-box refuse this');
    const [e] = await deliveriesOf(w.reports.dev());
    await result(w, 'sess-dev', w.ed.token, e!.id, 'refused');
    await settles(w, '@dev@dev-box refuse this', { state: 'not-delivered', why: 'the agent refused it' });
    // The agent takes it while the message is still being stored: the outcome is kept and recorded once the message is there.
    const store = w.fleet.chat.core.store.groupChannels;
    const realPost = store.post.bind(store);
    vi.spyOn(store, 'post').mockImplementationOnce(async (...args) => {
      const [early] = await deliveriesOf(w.reports.dev());
      await result(w, 'sess-dev', w.ed.token, early!.id, 'took');
      return realPost(...args);
    });
    await say(w.b.ed, w, '@dev@dev-box early');
    await settles(w, '@dev@dev-box early', { state: 'working' });
    const rows = await logRows(w);
    expect(rows.filter((r) => r.kind === 'gch_delivered' || r.kind === 'gch_dropped').map((r) => r.kind).sort()).toEqual(['gch_delivered', 'gch_delivered', 'gch_dropped']);
    expect(JSON.stringify(rows)).not.toContain('take this');
    // An outcome for a message the store no longer finds (the channel was archived) changes nothing and logs nothing; one the store fails to record is told to the server log.
    await say(w.b.ed, w, '@dev@dev-box archived');
    const [f] = await deliveriesOf(w.reports.dev());
    await w.people.deleteGroup(w.id, w.now());
    await result(w, 'sess-dev', w.ed.token, f!.id, 'took');
    await w.people.unarchiveGroup(w.id, w.now());
    await vi.waitFor(async () => expect((await mentionsOf(w, '@dev@dev-box archived'))[0]).toMatchObject({ state: 'waiting' }));
    const warn = vi.spyOn(w.fleet.chat.core.host, 'warn');
    await say(w.b.ed, w, '@dev@dev-box unrecorded');
    const [g] = await deliveriesOf(w.reports.dev());
    vi.spyOn(w.fleet.chat.core.store.groupChannels, 'setMention').mockRejectedValueOnce(new Error('the store said no'));
    await result(w, 'sess-dev', w.ed.token, g!.id, 'took');
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('a mention in a group channel could not be updated', expect.any(Error)));
    expect((await logRows(w)).filter((r) => r.kind === 'gch_delivered')).toHaveLength(2);
  });

  it('records why a queued delivery was discarded: disconnected or no longer in the channel is not delivered, paused is held and handed over on the resume', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await say(w.b.ed, w, '@dev@dev-box one');
    await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: true });
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    await settles(w, '@dev@dev-box one', { state: 'not-delivered', why: "crew is disconnected for dev's person" });
    await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: false });
    await say(w.b.ed, w, '@dev@dev-box two');
    await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true });
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    await settles(w, '@dev@dev-box two', { state: 'held', why: 'crew is paused' });
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false })).body.delivered).toBe(1);
    const released = await deliveriesOf(w.reports.dev());
    expect(released.map((x) => x.text)).toEqual([expect.stringContaining('Ed wrote:\n@dev@dev-box two')]);
    await settles(w, '@dev@dev-box two', { state: 'waiting' });
    await result(w, 'sess-dev', w.ed.token, released[0]!.id, 'took');
    await settles(w, '@dev@dev-box two', { state: 'working' });
    await say(w.b.ed, w, '@dev@dev-box three');
    await w.people.removeFromGroup(w.ed.person.id, w.id);
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    await w.people.addToGroup(w.ed.person.id, w.id);
    await settles(w, '@dev@dev-box three', { state: 'not-delivered', why: 'dev no longer has access to crew' });
  });

  it('holds a message while an Admin\'s pause is on, keeps it held when a member resumes only their own, and hands it over as its author\'s when the Admin resumes', async () => {
    const w = await world();
    await join(w.b.ed, w, 'sess-dev');
    await w.b.root.put(path(w, '/pause')).set(H).send({ paused: true, everyone: true });
    expect((await say(w.b.ed, w, '@dev@dev-box held')).body.message.mentions[0]).toMatchObject({ state: 'held', why: 'crew is paused' });
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
    // The agent is not called in while its message is held.
    expect((await agentRead(w, 'sess-dev', w.ed.token)).status).toBe(403);
    await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true });
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false })).body).toMatchObject({ delivered: 0, paused: true });
    // A resume of a disconnect hands nothing over.
    expect((await w.b.ed.put(path(w, '/disconnect')).set(H).send({ disconnected: false })).body).not.toHaveProperty('delivered');
    w.tick(2 * 60 * 60_000);
    expect((await w.b.root.put(path(w, '/pause')).set(H).send({ paused: false, everyone: true })).body).toMatchObject({ delivered: 1, paused: false });
    const [d] = await deliveriesOf(w.reports.dev());
    expect(d!.text).toBe('From Podium Chat, the group channel crew, Ed wrote:\n@dev@dev-box held');
    // The release is the call-in, so the hour runs from it, however old the message.
    expect((await agentRead(w, 'sess-dev', w.ed.token)).status).toBe(200);
  });

  it('drops a held message when its agent ends, and does not hand one over to an agent taken out of the channel', async () => {
    const w = await world();
    for (const sid of ['sess-dev', 'sess-tester']) await join(w.b.ed, w, sid);
    await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: true });
    await say(w.b.ed, w, '@dev@dev-box for dev');
    await say(w.b.ed, w, '@Tester@ci-runner-01 for tester');
    await post(w, w.ed.token, report('Ed', 'sess-tester', 'Tester', LINUX, { status: 'done', waitReason: null }));
    w.tick(10_000);
    await w.reports.dev();
    await w.fleet.sweep();
    expect((await mentionsOf(w, '@Tester@ci-runner-01 for tester'))[0]).toMatchObject({ state: 'dropped', why: 'the agent ended while the message was held' });
    expect((await mentionsOf(w, '@dev@dev-box for dev'))[0]).toMatchObject({ state: 'held' });
    await w.b.ed.delete(path(w, '/agents/sess-dev')).set(H);
    expect((await w.b.ed.put(path(w, '/pause')).set(H).send({ paused: false })).body.delivered).toBe(0);
    expect((await mentionsOf(w, '@dev@dev-box for dev'))[0]).toMatchObject({ state: 'not-delivered', why: 'dev no longer has access to crew' });
    expect(await deliveriesOf(w.reports.dev())).toEqual([]);
  });

  it('moves the mention of another member\'s agent with its owner\'s answer, and only an answer about that copy from its author moves it', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    const first = (await say(w.b.ed, w, '@review@alex-box first')).body.message.id as string;
    const copy = await copyOf(w, first);
    expect(copy).toEqual(expect.any(String));
    // Another person's answer, a state it cannot move from, and another agent's move nothing.
    const tell = (over: Partial<Parameters<typeof w.fleet.chat.core.tellAcross>[0]>) => w.fleet.chat.core.tellAcross({ personId: w.ed.person.id, sessionId: 'sess-alex', from: ['approval'], state: 'waiting', why: null, messageId: copy, ...over });
    tell({ personId: w.sam.person.id });
    tell({ from: ['waiting'] });
    tell({ sessionId: 'sess-dev' });
    await settles(w, '@review@alex-box first', { state: 'approval' });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(403);
    // Allowed: waiting; handed over: working.
    const [q] = await requestsOf(w.b.alex);
    await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' });
    await settles(w, '@review@alex-box first', { state: 'waiting', why: null });
    const [handed] = ((await w.reports.alex()).body.peerDeliveries ?? []) as { id: string }[];
    await request(w.app).post(`/api/fleet/sessions/sess-alex/peers/deliveries/${handed!.id}/result`).set('X-Podium-Token', w.alex.token).send({ result: 'took' });
    await settles(w, '@review@alex-box first', { state: 'working' });
    // With the link open the next is handed over at once, keeps its copy, and moves when it is taken.
    const second = (await say(w.b.ed, w, '@review@alex-box second')).body.message.id as string;
    expect(await copyOf(w, second)).toEqual(expect.any(String));
    await settles(w, '@review@alex-box second', { state: 'waiting' });
    // Declined: dropped, with who declined it.
    await say(w.b.sam, w, '@review@alex-box third');
    const [r] = await requestsOf(w.b.alex);
    await w.b.alex.post(`/api/fleet/respond/peers/requests/${r!.id}`).set(H).send({ answer: 'decline' });
    await settles(w, '@review@alex-box third', { state: 'dropped', why: 'Alex declined it' });
    // A failure to find the copy is told to the server log, not thrown at the one who answered.
    const warn = vi.spyOn(w.fleet.chat.core.host, 'warn');
    vi.spyOn(w.fleet.chat.core.store.groupChannels, 'findCopy').mockRejectedValueOnce(new Error('the store said no'));
    tell({});
    await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('a mention in a group channel could not be updated', expect.any(Error)));
  });

  it('keeps an owner\'s answer that comes while the message is still being stored, and records it once the message is there', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    const store = w.fleet.chat.core.store.groupChannels;
    const realPost = store.post.bind(store);
    // The owner allows the copy after it was asked for and before the channel row exists.
    vi.spyOn(store, 'post').mockImplementationOnce(async (...args) => {
      const [q] = await requestsOf(w.b.alex);
      expect((await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' })).status).toBe(200);
      return realPost(...args);
    });
    expect((await say(w.b.ed, w, '@review@alex-box quick')).status).toBe(201);
    await settles(w, '@review@alex-box quick', { state: 'waiting', why: null });
    expect((await agentRead(w, 'sess-alex', w.alex.token)).status).toBe(200);
    // A post that is not stored forgets what it was waiting for, so nothing is left behind.
    vi.spyOn(store, 'post').mockImplementationOnce(async () => {
      const [q] = await requestsOf(w.b.alex);
      await w.b.alex.post(`/api/fleet/respond/peers/requests/${q!.id}`).set(H).send({ answer: 'deliver' });
      return null;
    });
    expect((await say(w.b.sam, w, '@review@alex-box lost')).status).toBe(404);
    expect((w.fleet.chat.groupChannels as unknown as { unstored: Map<string, unknown> }).unstored.size).toBe(0);
  });

  it('lets the author delete a message that waits for another member\'s approval, which closes the request, and refuses one whose copy was never kept', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    const id = (await say(w.b.ed, w, '@review@alex-box first')).body.message.id as string;
    expect(await requestsOf(w.b.alex)).toHaveLength(1);
    const gone = await w.b.ed.delete(path(w, `/messages/${id}`)).set(H);
    expect(gone.status).toBe(200);
    expect(gone.body.message).toMatchObject({ text: '', deletedAt: expect.any(Number) });
    expect(await requestsOf(w.b.alex)).toEqual([]);
    // A message stored waiting for approval with no copy kept cannot be reached, so it cannot be changed.
    const old = await w.fleet.chat.core.store.groupChannels.post(w.id, { authorKind: 'person', authorRef: 'Ed', authorName: 'Ed', authorId: w.ed.person.id, text: '@review@alex-box old', mentions: [{ sessionId: 'sess-alex', peerKey: null, typed: 'review@alex-box', state: 'approval', why: 'Waiting for Alex to approve' }] });
    const refused = await w.b.ed.patch(path(w, `/messages/${old!.id}`)).set(H).send({ text: '@review@alex-box newer' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: 'This message is waiting for Alex to approve, so it cannot be changed now.', code: 'approval' });
  });

  it('changes nothing when the copy refuses an edit, and puts the copy back when the channel row refuses after it', async () => {
    const w = await world();
    await join(w.b.alex, w, 'sess-alex');
    const id = (await say(w.b.ed, w, '@review@alex-box first')).body.message.id as string;
    const core = w.fleet.chat.core;
    const real = core.changeAcross!;
    const calls: string[] = [];
    core.changeAcross = async (viewer, copyId, op) => {
      calls.push(op.kind === 'edit' ? op.text : 'delete');
      return calls.length === 1 ? { ok: false, status: 409, error: 'Alex already approved it.' } : real(viewer, copyId, op);
    };
    const first = await w.b.ed.patch(path(w, `/messages/${id}`)).set(H).send({ text: '@review@alex-box changed' });
    expect(first.status).toBe(409);
    expect(first.body.error).toBe('Alex already approved it.');
    expect(texts(await read(w.b.ed, w))).toEqual(['@review@alex-box first']);
    vi.spyOn(core.store.groupChannels, 'editMessage').mockResolvedValueOnce({ ok: false, reason: 'locked' });
    const second = await w.b.ed.patch(path(w, `/messages/${id}`)).set(H).send({ text: '@review@alex-box changed' });
    expect(second.status).toBe(409);
    expect(calls).toEqual(['@review@alex-box changed', '@review@alex-box changed', '@review@alex-box first']);
    core.changeAcross = real;
  });
});

describe('retention in a group channel (#1494)', () => {
  const DAY = 86_400_000;
  const stored = async (w: W) => ((await w.storage.chat({ now: w.now }).groupChannels.page(w.id, 'admin', { limit: 50 }))?.items ?? []).flatMap((i) => (i.kind === 'message' ? [i.message.text] : [i.line.action]));
  const purges = async (w: W) => (await logRows(w)).filter((r) => r.kind === 'chat_purged').map((r) => r.detail);

  it('removes an old message on the hourly run, counts it in the Admin log and keeps the lines', async () => {
    const w = await world();
    await say(w.b.ed, w, 'old');
    w.tick(91 * DAY);
    await w.fleet.retain();
    expect(await stored(w)).toEqual(['added', 'added', 'added']);
    await vi.waitFor(async () => expect(await purges(w)).toEqual(['Chat retention removed 0 channel messages, 1 group channel messages and 0 messages of hidden conversations']));
  });

  it('keeps an archived channel\'s messages, and after an unarchive keeps them until the days kept have passed again', async () => {
    const w = await world();
    await say(w.b.ed, w, 'kept');
    await w.people.deleteGroup(w.id, w.now());
    w.tick(60 * DAY);
    await w.fleet.retain();
    await w.people.unarchiveGroup(w.id, w.now());
    w.tick(DAY);
    await w.fleet.retain();
    expect(await stored(w)).toContain('kept');
    expect(await purges(w)).toEqual([]);
    w.tick(89 * DAY);
    await w.fleet.retain();
    expect(await stored(w)).not.toContain('kept');
  });
});
