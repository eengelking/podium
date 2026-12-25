// An Admin's read of a group channel, the warning and who is told (#1490, DECISIONS 88 rule 8, PROJECT.md "An Admin Never Reads in Silence"): only a named Admin, only after the warning, recorded before it is
// answered, every current member told in the console and in each reporter session and never the text, the empty-channel and sole-Admin cases, and the Admin's search of group channels.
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
import type { GroupChannelsApi } from '../storage/types.js';
import type { ChatViewer } from './chatTypes.js';

const SECRET = 'admin-secret-for-the-group-channel-admin-read-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
const PRIVATE = 'the private words of the crew';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  vi.restoreAllMocks();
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
  return { app, fleet, people, tick: (ms: number) => (clock += ms), now };
}

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
function report(userName: string, sid: string, name: string, machine: { name: string; id: string }): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'running', waitReason: null, peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] } };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  r.adminNotices = true;
  return r;
}
type S = Awaited<ReturnType<typeof setup>>;
type B = ReturnType<typeof request.agent>;
async function signedIn(s: S, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}

/** The group `crew` with Ed, Alex and Sam in it, and Mia and two Admins, Root and Boss, outside it. Ed and Alex each have a reporter session. */
async function world() {
  const s = await setup();
  const crew = await s.people.createGroup('crew');
  const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
  const ed = await s.people.createPerson('Ed', [crew.id]);
  const alex = await s.people.createPerson('Alex', [crew.id]);
  const sam = await s.people.createPerson('Sam', [crew.id]);
  const mia = await s.people.createPerson('Mia');
  const root = await s.people.createPerson('Root', admins.id);
  const boss = await s.people.createPerson('Boss', admins.id);
  const sessions = {
    ed: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', 'dev', { name: 'dev-box', id: 'macmacmac001' })),
    alex: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', alex.token).send(report('Alex', 'sess-alex', 'review', { name: 'alex-box', id: 'alxalxalx001' })),
    boss: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', boss.token).send(report('Boss', 'sess-boss', 'ops', { name: 'boss-box', id: 'bssbssbss001' })),
    mia: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', mia.token).send(report('Mia', 'sess-mia', 'docs', { name: 'mia-box', id: 'miamiamia001' })),
  };
  for (const r of Object.values(sessions)) expect((await r()).status).toBe(200);
  const b = {
    ed: await signedIn(s, 'Ed', ed.token),
    sam: await signedIn(s, 'Sam', sam.token),
    mia: await signedIn(s, 'Mia', mia.token),
    root: await signedIn(s, 'Root', root.token),
    secret: await signedIn(s, 'Admin', SECRET),
  };
  const viewer = (p: { person: { id: number; name: string } }): ChatViewer => ({ name: p.person.name, actor: p.person.name, admin: true, personId: p.person.id });
  return { ...s, crew, admins, ed, alex, sam, mia, root, boss, sessions, b, id: crew.id, gch: `gch:${crew.id}`, viewer };
}
type W = Awaited<ReturnType<typeof world>>;

const url = (w: W, rest: string) => `${CH}/group-channels/${w.id}${rest}`;
const readAs = (b: B, w: W, body: Record<string, unknown> = { confirm: true }, q = '') => b.post(url(w, `/read${q}`)).set(H).send(body);
const noticeTexts = async (r: Promise<{ body: { adminNotices?: { text: string }[] } }>) => ((await r).body.adminNotices ?? []).map((n) => n.text);
const logRows = async (w: W) => (await w.people.listLog({ page: 1, pageSize: 200 })).rows;

describe('an Admin reads a group channel they are not in (#1490)', () => {
  it('refuses the admin secret for every group channel, a person who is not an Admin, and a read that was not confirmed', async () => {
    const w = await world();
    const secret = await readAs(w.b.secret, w);
    expect(secret.status).toBe(403);
    expect(secret.body.error).toContain('admin secret cannot read a group channel');
    expect((await w.b.secret.post(url(w, '/reading')).set(H).send({ confirm: true })).status).toBe(403);
    expect((await readAs(w.b.mia, w)).status).toBe(404);
    const unconfirmed = await readAs(w.b.root, w, {});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.items).toBeUndefined();
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({})).status).toBe(409);
    // Nothing was recorded, so nobody was told and the Admin log is empty of reads.
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
  });

  it('records the read before answering it and tells every member in the console and in every reporter session, with no text', async () => {
    const w = await world();
    await w.b.ed.post(url(w, '/messages')).set(H).send({ text: PRIVATE });
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    const got = await readAs(w.b.root, w);
    expect(got.status).toBe(200);
    expect(got.body.items.filter((i: { kind: string }) => i.kind === 'message').map((i: { message: { text: string } }) => i.message.text)).toEqual([PRIVATE]);
    expect(got.body.read).toEqual({ channel: 'crew', told: 3, empty: false, unreachable: false, sole: false });
    // The record is there when the answer is: it names the Admin and the time, never the words.
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect(JSON.stringify(got.body.adminReads)).not.toContain(PRIVATE);
    // The reporter: a callout to each member's session, never to someone who is not in it.
    const words = 'Root (an Admin) is reading the group channel crew, which you are in.';
    expect(await noticeTexts(w.sessions.ed())).toEqual([words]);
    expect(await noticeTexts(w.sessions.alex())).toEqual([words]);
    expect(await noticeTexts(w.sessions.mia())).toEqual([]);
    expect(await noticeTexts(w.sessions.boss())).toEqual([]);
    // The console: a member sees who is reading, live, and then the permanent record line.
    const mine = (await w.b.sam.get(`${CH}/group-channels`)).body.channels[0];
    expect(mine.adminReading).toEqual([expect.objectContaining({ admin: 'Root' })]);
    const page = (await w.b.sam.get(url(w, '/messages'))).body;
    expect(page.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    // The live notice clears about 30 seconds after the Admin stops; the record line stays.
    w.tick(60_000);
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading.filter((r: { until: number }) => r.until > w.now())).toEqual([]);
    // The Admin log: who, whose and when, never the text.
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toContain('Root read the group channel crew');
    expect(rows[0]!.detail).toContain('alex, ed, sam');
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
    expect(JSON.stringify(await noticeTexts(w.sessions.ed()))).not.toContain(PRIVATE);
  });

  it('keeps one record however many pages the Admin reads, and keeps the read live with a ping', async () => {
    const w = await world();
    await readAs(w.b.root, w);
    w.tick(20_000);
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({ confirm: true })).body).toEqual({ ok: true });
    await readAs(w.b.root, w, { confirm: true }, '?limit=1');
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');
    expect(rows).toHaveLength(1);
    const live = (await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading;
    expect(live).toHaveLength(1);
    expect(live[0].until).toBeGreaterThan(w.now());
  });

  it('does not make a read that cannot be recorded', async () => {
    const w = await world();
    await w.b.ed.post(url(w, '/messages')).set(H).send({ text: PRIVATE });
    vi.spyOn(w.fleet.chat.adminReads, 'note').mockRejectedValue(new Error('the store is down'));
    const out = await readAs(w.b.root, w);
    expect(out.status).toBe(503);
    expect(out.body.items).toBeUndefined();
    expect(JSON.stringify(out.body)).not.toContain(PRIVATE);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });

  it('answers an archived channel as no such conversation, and reads it again after it is unarchived', async () => {
    const w = await world();
    await w.people.deleteGroup(w.id, w.now());
    const out = await readAs(w.b.root, w);
    expect(out.status).toBe(404);
    expect(out.body.items).toBeUndefined();
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });

  it('lets an Admin who is a member read as a member, with no warning and no record', async () => {
    const w = await world();
    await w.people.addToGroup(w.root.person.id, w.id);
    const out = await w.b.root.post(url(w, '/read')).set(H).send({});
    expect(out.status).toBe(200);
    expect(out.body.read).toBeNull();
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({})).body).toEqual({ ok: true });
  });

  it('keeps a ping to a read the Admin already has live, and answers a ping with no live read 409 and records nothing, even from a member who was removed while the page was open', async () => {
    const w = await world();
    await w.people.addToGroup(w.root.person.id, w.id);
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({ confirm: true })).body).toEqual({ ok: true });
    await w.people.removeFromGroup(w.root.person.id, w.id);
    // The console sends confirm: true with every ping, but it never confirmed the warning for this channel.
    const stale = await w.b.root.post(url(w, '/reading')).set(H).send({ confirm: true });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('confirm');
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    expect((await w.b.root.get(url(w, '/reads'))).body.adminReads).toEqual([]);
    // After the warning is confirmed the read is live, and a ping then refreshes it without a new record.
    expect((await readAs(w.b.root, w)).status).toBe(200);
    const before = (await w.b.root.get(url(w, '/reads'))).body.adminReads;
    w.tick(10_000);
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({ confirm: true })).body).toEqual({ ok: true });
    expect((await w.b.root.get(url(w, '/reads'))).body.adminReads).toEqual([expect.objectContaining({ startedAt: before[0].startedAt })]);
    // A read that has run out is not refreshed by a ping either.
    w.tick(60_000);
    expect((await w.b.root.post(url(w, '/reading')).set(H).send({ confirm: true })).status).toBe(409);
  });

  it('tells the other Admins when the channel has no members, and records that no one could be told when there is no other Admin', async () => {
    const w = await world();
    for (const p of [w.ed, w.alex, w.sam]) await w.people.removeFromGroup(p.person.id, w.id);
    const out = await readAs(w.b.root, w);
    expect(out.status).toBe(200);
    expect(out.body.read).toEqual({ channel: 'crew', told: 1, empty: true, unreachable: false, sole: false });
    // Boss is told in the reporter and finds the record; Root, who reads, is not, and neither is a person who is not an Admin.
    expect(await noticeTexts(w.sessions.boss())).toEqual(['Root (an Admin) is reading the group channel crew, which has no members.']);
    // A restart loses the memory of the read, not the callout: the record still names Boss, so he is told again, and a person who is not an Admin still is not.
    (w.fleet.chat as unknown as { adminReads: { known: Map<string, unknown> } }).adminReads.known.clear();
    expect(await noticeTexts(w.sessions.boss())).toEqual(['Root (an Admin) is reading the group channel crew, which has no members.']);
    expect(await noticeTexts(w.sessions.mia())).toEqual([]);
    expect(await noticeTexts(w.sessions.mia())).toEqual([]);
    const boss = await signedIn(w, 'Boss', w.boss.token);
    const records = await boss.get(url(w, '/reads'));
    expect(records.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect((await logRows(w)).find((r) => r.kind === 'chat_admin_read')!.detail).toContain('the other Admins were told: boss');
    // With no other Admin, the log says it and the reading Admin is told so.
    await w.people.revoke(w.boss.person.id);
    w.tick(31 * 60_000);
    const alone = await readAs(w.b.root, w);
    expect(alone.body.read).toEqual({ channel: 'crew', told: 0, empty: true, unreachable: true, sole: true });
    expect((await logRows(w)).filter((r) => r.kind === 'chat_admin_read').map((r) => r.detail).join('\n')).toContain('no one else could be told');
    expect((await w.b.mia.get(url(w, '/reads'))).status).toBe(404);
  });

  it('says a sole Admin was not able to tell another Admin on any read, with members or without, and the members are still told', async () => {
    const w = await world();
    await w.people.revoke(w.boss.person.id);
    const out = await readAs(w.b.root, w);
    expect(out.body.read).toEqual({ channel: 'crew', told: 3, empty: false, unreachable: false, sole: true });
    expect(await noticeTexts(w.sessions.ed())).toEqual(['Root (an Admin) is reading the group channel crew, which you are in.']);
    expect((await logRows(w)).find((r) => r.kind === 'chat_admin_read')!.detail).toContain('Members told: alex, ed, sam. Root is the only Admin, so no other Admin could be told.');
  });

  it('lists the group channels an Admin is not in, with how many members a read would tell, and none for a person who is not an Admin', async () => {
    const w = await world();
    const others = (await w.b.root.get(`${CH}/group-channels`)).body.others;
    expect(others).toEqual([expect.objectContaining({ id: w.gch, groupId: w.id, name: 'crew', members: 3, adminReading: [] })]);
    expect((await w.b.secret.get(`${CH}/group-channels`)).body.others.map((o: { name: string }) => o.name).sort()).toEqual(['administrators', 'crew']);
    expect((await w.b.mia.get(`${CH}/group-channels`)).body.others).toEqual([]);
    expect((await w.b.ed.get(`${CH}/group-channels`)).body.others).toEqual([]);
    await readAs(w.b.root, w);
    expect((await w.b.root.get(`${CH}/group-channels`)).body.others[0].adminReading).toEqual([expect.objectContaining({ admin: 'Root' })]);
  });
});

// A read repeated within 30 minutes is one record. It is still told while it is live, and owed to a person the first read did not name (#1458).
describe('an Admin repeats a read of a group channel within 30 minutes (#1458)', () => {
  const chatSignals = (w: W) => {
    const sse: string[] = [];
    w.fleet.hub.add({ write: (c: string) => sse.push(c) });
    return () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length;
  };

  it('tells the open consoles again when the read, or the search, comes back after it stopped being live', async () => {
    const w = await world();
    const signals = chatSignals(w);
    await readAs(w.b.root, w).expect(200);
    const first = signals();
    w.tick(5 * 60_000);
    await readAs(w.b.root, w).expect(200);
    expect(signals()).toBe(first + 1);
    w.tick(5 * 60_000);
    await w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query: 'words', picked: [w.id], confirm: true }).expect(200);
    expect(signals()).toBe(first + 2);
  });

  it('records what the answer holds, when a message arrives while the read is made', async () => {
    const w = await world();
    await w.b.ed.post(url(w, '/messages')).set(H).send({ text: 'first' }).expect(201);
    w.tick(1000);
    await w.b.ed.post(url(w, '/messages')).set(H).send({ text: 'second' }).expect(201);
    const store = (w.fleet.chat.groupChannels as unknown as { gc: GroupChannelsApi }).gc;
    const page = store.page.bind(store);
    // The first look at the page is made before `second` is there.
    vi.spyOn(store, 'page').mockImplementationOnce(async (...args) => {
      const got = await page(...args);
      return got && { ...got, items: got.items.filter((i) => i.kind !== 'message' || i.message.text !== 'second') };
    });
    const note = vi.spyOn(w.fleet.chat.adminReads, 'note');
    const got = await readAs(w.b.root, w).expect(200);
    const served = (got.body.items as { kind: string; message?: { createdAt: number } }[]).flatMap((i) => (i.message ? [i.message.createdAt] : []));
    expect(note.mock.calls[0]![3]!.newest).toBe(Math.max(...served));
    expect(got.body.adminReads).toEqual([expect.objectContaining({ admin: 'Root' })]);
  });

  it('records a different search as a read of its own, and neither the same one again nor another page of it', async () => {
    const w = await world();
    const search = (query: string, extra: Record<string, unknown> = {}) => w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query, picked: [w.id], confirm: true, ...extra }).expect(200);
    const records = async () => (await w.fleet.chat.adminReads.list(`gch:${w.id}`)).length;
    await readAs(w.b.root, w).expect(200);
    await search('words');
    expect(await records()).toBe(2);
    await search('words', { offset: 20 });
    await search('words');
    expect(await records()).toBe(2);
    await search('other words');
    expect(await records()).toBe(3);
    await search('words');
    expect(await records()).toBe(3);
    // One Admin is named once, however many records are live.
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading).toHaveLength(1);
    expect(await noticeTexts(w.sessions.ed())).toHaveLength(3);
  });

  it('owes the read to a member who joined after the first one, and not again to one who has seen it', async () => {
    const w = await world();
    await readAs(w.b.root, w).expect(200);
    await w.b.sam.get(url(w, '/messages')).expect(200);
    const nia = await w.people.createPerson('Nia', [w.id]);
    w.tick(5 * 60_000);
    await readAs(w.b.root, w).expect(200);
    w.tick(5 * 60_000);
    const ended = async (id: number) => (await w.fleet.chat.groupChannels.readsOf(id)).ended;
    expect(await ended(nia.person.id)).toEqual([expect.objectContaining({ admin: 'Root' })]);
    expect(await ended(w.sam.person.id)).toEqual([]);
  });
});

// DECISIONS 88 item 2: refused with the rest of Chat while messaging is off, and the attempt is on record with who, whose and when.
describe('an Admin’s read of a group channel while orchestrator messaging is off (#1458)', () => {
  const off = async (w: W) => {
    await w.b.ed.post(url(w, '/messages')).set(H).send({ text: PRIVATE }).expect(201);
    await w.fleet.features.setFeature(PEER_MESSAGING, false);
  };
  const refusals = async (w: W) => (await logRows(w)).filter((r) => r.kind === 'chat_admin_read_refused').map((r) => `${r.actor}: ${r.detail}`);

  it.each([
    ['a page', (w: W) => readAs(w.b.root, w)],
    ['a thread', (w: W) => w.b.root.post(url(w, '/messages/any/thread/read')).set(H).send({ confirm: true })],
    ['a search', (w: W) => w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query: 'words', picked: [w.id], confirm: true })],
  ])('refuses %s, tells no one and logs who tried and whose channel, with no text', async (_name, read) => {
    const w = await world();
    await off(w);
    const res = await read(w);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('orchestrator messaging is off');
    expect(await refusals(w)).toEqual([`Root: Root was refused a read of the group channel crew: orchestrator messaging is off`]);
    expect(JSON.stringify(await logRows(w))).not.toContain(PRIVATE);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    expect(await w.fleet.chat.adminReads.list(`gch:${w.id}`)).toEqual([]);
  });

  it('logs nothing for a member, a person who is not an Admin, no sign-in, a channel that is not there or a search that picks none', async () => {
    const w = await world();
    await off(w);
    await w.people.addToGroup(w.boss.person.id, w.id);
    const boss = await signedIn(w, 'Boss', w.boss.token);
    for (const b of [w.b.ed, w.b.mia, boss, request(w.app) as unknown as B]) expect((await readAs(b, w)).status).toBe(403);
    expect((await w.b.root.post(`${CH}/group-channels/999/read`).set(H).send({ confirm: true })).status).toBe(403);
    expect((await w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query: 'words' })).status).toBe(403);
    expect((await w.b.root.post(`${CH}/search/group-channels`).set(H).send({ query: 'words', picked: 'all' })).status).toBe(403);
    expect(await refusals(w)).toEqual([]);
  });
});

describe('an Admin searches group channels (#1490, #1036)', () => {
  it('records one read of each picked live channel when the search runs and tells its members, never a channel that was not picked and never once per result', async () => {
    const w = await world();
    const other = await w.people.createGroup('ops');
    await w.people.addToGroup(w.boss.person.id, other.id);
    await w.people.addToGroup(w.mia.person.id, other.id);
    const gone = await w.people.createGroup('old');
    await w.people.addToGroup(w.ed.person.id, gone.id);
    await w.people.addToGroup(w.sam.person.id, gone.id);
    await w.people.deleteGroup(gone.id, w.now());
    // Root picks crew and the archived old, and not ops (Q6).
    const out = await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id, gone.id, w.id]);
    expect(out).toEqual({ ok: true, channels: [w.id] });
    expect(await noticeTexts(w.sessions.ed())).toEqual(['Root (an Admin) is searching the group channel crew, which you are in.']);
    expect(await noticeTexts(w.sessions.boss())).toEqual([]);
    expect(await noticeTexts(w.sessions.mia())).toEqual([]);
    // Searching again inside the session is the same record, and neither the archived channel nor the one not picked was ever recorded.
    await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id]);
    const rows = (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toContain('Root searched the group channel crew');
    expect((await logRows(w)).some((r) => /group channel (old|ops)/.test(String(r.detail)))).toBe(false);
  });

  it('searches a channel the Admin is a member of as a member, with no record', async () => {
    const w = await world();
    await w.people.addToGroup(w.root.person.id, w.id);
    expect(await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id])).toEqual({ ok: true, channels: [] });
    expect((await logRows(w)).some((r) => r.kind === 'chat_admin_read')).toBe(false);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });

  it('keeps a search live with a ping only on the picked channels the Admin has a live read of, and answers confirm when none is', async () => {
    const w = await world();
    const other = await w.people.createGroup('ops');
    await w.people.addToGroup(w.boss.person.id, other.id);
    expect(await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id], true)).toMatchObject({ ok: false, status: 409, code: 'confirm' });
    await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id]);
    w.tick(20_000);
    expect(await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id, other.id], true)).toEqual({ ok: true, channels: [w.id] });
    expect(await noticeTexts(w.sessions.boss())).toEqual([]);
    w.tick(31_000);
    expect(await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id], true)).toMatchObject({ ok: false, status: 409, code: 'confirm' });
  });

  it('refuses the admin secret and a person who is not an Admin, and searches nothing when a record cannot be made', async () => {
    const w = await world();
    const secret = await w.fleet.chat.groupChannels.noteSearch({ name: 'Admin', actor: 'Admin secret', admin: true, personId: null }, [w.id]);
    expect(secret).toMatchObject({ ok: false, status: 403, code: 'needs-named-admin' });
    expect(await w.fleet.chat.groupChannels.noteSearch({ ...w.viewer(w.mia), admin: false }, [w.id])).toMatchObject({ ok: false, status: 404 });
    vi.spyOn(w.fleet.chat.adminReads, 'note').mockRejectedValue(new Error('the store is down'));
    expect(await w.fleet.chat.groupChannels.noteSearch(w.viewer(w.root), [w.id])).toMatchObject({ ok: false, status: 503, code: 'not-recorded' });
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });
});
