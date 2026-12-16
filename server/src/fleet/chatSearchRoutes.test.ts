// Chat's search routes (#1036, board D8 to D17, Q6): one POST route for each audience with the query in the body, each answering only what the person may read now, pinned first and then the newest,
// with its filters and pages; the admin secret refused; a group channel left or archived found by nobody and one unarchived found again; a Direct Message deleted gone from it; the query in no log line;
// and an Admin's search of the group channels they picked, recorded before it runs, told to every member in the console and in podium-reporter, logged with no text, kept live by a ping and cleared after.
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
import { PICKED_MAX } from '../brain/chatSearch.js';

const SECRET = 'admin-secret-for-the-chat-search-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
/** The word searched for: it is in every audience's message, and must never reach a log line. */
const WORD = 'quokkaflare';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
  vi.restoreAllMocks();
});

async function setup() {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const lines: string[] = [];
  const logger = createLogger({ format: 'json', level: 'debug', write: (line: string) => void lines.push(line) });
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now, logger);
  const people = storage.people;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters: storage.reporters, peers: fleet.peers, chat: fleet.chat.settings, features: fleet.features, lockout, respondBridge, now, log: () => {} }));
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  await fleet.features.setFeature(RESPOND, true);
  await fleet.features.setFeature(ACTIVITY_FEED, true);
  return { app, fleet, people, lines, tick: (ms: number) => (clock += ms), now };
}

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
function report(userName: string, sid: string, name: string, machine: { name: string; id: string }): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'waiting', waitReason: 'input', peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] } };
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

/** The group `crew` with Ed, Alex and Sam in it, the group `ops` with Boss and Mia in it, and Root, an Admin, in neither. Ed, Alex and Boss each have a reporter session. */
async function world() {
  const s = await setup();
  const crew = await s.people.createGroup('crew');
  const ops = await s.people.createGroup('ops');
  const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
  const ed = await s.people.createPerson('Ed', [crew.id]);
  const alex = await s.people.createPerson('Alex', [crew.id]);
  const sam = await s.people.createPerson('Sam', [crew.id]);
  const mia = await s.people.createPerson('Mia', [ops.id]);
  const boss = await s.people.createPerson('Boss', [ops.id]);
  const root = await s.people.createPerson('Root', admins.id);
  await s.people.addToGroup(boss.person.id, admins.id);
  const sessions = {
    ed: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', 'dev', { name: 'dev-box', id: 'macmacmac001' })),
    alex: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', alex.token).send(report('Alex', 'sess-alex', 'review', { name: 'alex-box', id: 'alxalxalx001' })),
    boss: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', boss.token).send(report('Boss', 'sess-boss', 'ops', { name: 'boss-box', id: 'bssbssbss001' })),
  };
  for (const r of Object.values(sessions)) expect((await r()).status).toBe(200);
  const b = {
    ed: await signedIn(s, 'Ed', ed.token),
    alex: await signedIn(s, 'Alex', alex.token),
    sam: await signedIn(s, 'Sam', sam.token),
    mia: await signedIn(s, 'Mia', mia.token),
    boss: await signedIn(s, 'Boss', boss.token),
    root: await signedIn(s, 'Root', root.token),
    secret: await signedIn(s, 'Admin', SECRET),
  };
  return { ...s, crew, ops, ed, alex, sam, mia, boss, root, sessions, b, gc: `${CH}/group-channels/${crew.id}`, opsGc: `${CH}/group-channels/${ops.id}`, general: `${CH}/channels/general`, group: `${CH}/channels/group` };
}
type W = Awaited<ReturnType<typeof world>>;

type Item = { id: string; audience: string; thread: string; at: number; pinned: boolean; authorKind: string; author: string | null; authorName: string; text: string; editedAt: number | null };
const AUDIENCES = ['public', 'my-group', 'group-channels', 'conversations', 'dm'] as const;
const find = (b: B, audience: (typeof AUDIENCES)[number], body: Record<string, unknown>) => b.post(`${CH}/search/${audience}`).set(H).send(body);
const items = async (b: B, audience: (typeof AUDIENCES)[number], body: Record<string, unknown>): Promise<Item[]> => {
  const res = await find(b, audience, body);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.items as Item[];
};
const texts = async (b: B, audience: (typeof AUDIENCES)[number], body: Record<string, unknown> = { query: WORD }): Promise<string[]> => (await items(b, audience, body)).map((i) => i.text);
const say = async (b: B, base: string, text: string): Promise<string> => {
  const res = await b.post(`${base}/messages`).set(H).send({ text });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body.message.id as string;
};
const noticeTexts = async (r: Promise<{ body: { adminNotices?: { text: string }[] } }>) => ((await r).body.adminNotices ?? []).map((n) => n.text);
const logRows = async (w: W) => (await w.people.listLog({ page: 1, pageSize: 200 })).rows;
const adminReadRows = async (w: W) => (await logRows(w)).filter((r) => r.kind === 'chat_admin_read');

/** Ed writes the word in each audience: General, his My group, the crew channel, a conversation with Alex and a Direct Message to Alex's agent. */
async function everywhere(w: W) {
  await say(w.b.ed, w.general, `general ${WORD}`);
  await say(w.b.ed, w.group, `my group ${WORD}`);
  await say(w.b.ed, w.gc, `crew channel ${WORD}`);
  const opened = await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }] });
  expect(opened.status).toBeLessThan(300);
  const convo = `${CH}/conversations/${opened.body.conversation.id}`;
  await say(w.b.ed, convo, `conversation ${WORD}`);
  const dm = await w.b.ed.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: `direct ${WORD}` });
  expect(dm.status).toBe(202);
  return { convoId: opened.body.conversation.id as string };
}

describe('Chat search, one route for each audience (#1036)', () => {
  it('finds the word in each audience the person may read, each from its own route and never with the text of another', async () => {
    const w = await world();
    const { convoId } = await everywhere(w);
    const want: Record<(typeof AUDIENCES)[number], { text: string; audience: string; thread: string }> = {
      public: { text: `general ${WORD}`, audience: 'public', thread: 'public' },
      'my-group': { text: `my group ${WORD}`, audience: 'mygroup', thread: `group:${w.ed.person.id}` },
      'group-channels': { text: `crew channel ${WORD}`, audience: 'gchannel', thread: `gch:${w.crew.id}` },
      conversations: { text: `conversation ${WORD}`, audience: 'conversation', thread: `convo:${convoId}` },
      dm: { text: `direct ${WORD}`, audience: 'direct', thread: 'dm:me|sess-alex' },
    };
    for (const audience of AUDIENCES) {
      const res = await find(w.b.ed, audience, { query: WORD });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, total: 1, offset: 0, limit: 50 });
      const [hit] = res.body.items as Item[];
      expect(hit, audience).toMatchObject({ text: want[audience].text, audience: want[audience].audience, pinned: false, authorKind: 'person', author: `person:${w.ed.person.id}`, authorName: 'Ed', editedAt: null });
      if (audience !== 'dm') expect(hit!.thread).toBe(want[audience].thread);
      else expect(hit!.thread).toMatch(/^dm:/);
      // No route answers another audience's text.
      for (const other of AUDIENCES) if (other !== audience) expect(JSON.stringify(res.body), `${audience} holds ${other}`).not.toContain(want[other].text);
    }
    // Alex, in the conversation and in crew, finds those and his copy of the Direct Message; Mia is in none of them and finds General only.
    expect(await texts(w.b.alex, 'conversations')).toEqual([`conversation ${WORD}`]);
    expect(await texts(w.b.alex, 'group-channels')).toEqual([`crew channel ${WORD}`]);
    expect(await texts(w.b.alex, 'my-group')).toEqual([]);
    // Ed wrote to Alex's agent, so the conversation is Alex's and Ed writes in it: both find it, as both read it in Chat.
    expect(await texts(w.b.alex, 'dm')).toEqual([`direct ${WORD}`]);
    for (const audience of ['my-group', 'group-channels', 'conversations', 'dm'] as const) expect(await texts(w.b.mia, audience), audience).toEqual([]);
    expect(await texts(w.b.mia, 'public')).toEqual([`general ${WORD}`]);
  });

  it("answers each person only their own: an Admin finds nothing of another person's Direct Messages, My group or conversations, and the admin secret is refused", async () => {
    const w = await world();
    await everywhere(w);
    // Root is an Admin, in none of Ed's conversations; naming Ed (as "Read as" does) changes nothing, because a search is always the signed-in person's own.
    for (const audience of ['my-group', 'group-channels', 'conversations', 'dm'] as const) {
      expect(await texts(w.b.root, audience, { query: WORD, owner: 'Ed', person: 'Ed' }), audience).toEqual([]);
    }
    // General is public, so the Admin's search of it is a person's search: found, and not an Admin read.
    expect(await texts(w.b.root, 'public')).toEqual([`general ${WORD}`]);
    expect(await adminReadRows(w)).toEqual([]);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    // The admin secret has no Chat of its own to search, in every audience.
    for (const audience of AUDIENCES) {
      const res = await find(w.b.secret, audience, { query: WORD });
      expect(res.status, audience).toBe(403);
      expect(res.body).toMatchObject({ ok: false, reason: 'needs-person' });
      expect(res.body.items).toBeUndefined();
    }
  });

  it('keeps a group channel to its current members: one who left finds nothing, an archived channel nothing, and an unarchived one is found again', async () => {
    const w = await world();
    await say(w.b.ed, w.gc, `crew channel ${WORD}`);
    expect(await texts(w.b.sam, 'group-channels')).toEqual([`crew channel ${WORD}`]);
    await w.people.removeFromGroup(w.sam.person.id, w.crew.id);
    expect(await texts(w.b.sam, 'group-channels')).toEqual([]);
    // A conversation named that the person cannot read is no result either, not a refusal that says it exists.
    expect(await texts(w.b.sam, 'group-channels', { query: WORD, conversation: `gch:${w.crew.id}` })).toEqual([]);
    await w.people.deleteGroup(w.crew.id, w.now());
    expect(await texts(w.b.ed, 'group-channels')).toEqual([]);
    expect(await w.people.unarchiveGroup(w.crew.id, w.now())).not.toBeNull();
    expect(await texts(w.b.ed, 'group-channels')).toEqual([`crew channel ${WORD}`]);
  });

  it('drops a Direct Message that is deleted, and a conversation the person leaves', async () => {
    const w = await world();
    const { convoId } = await everywhere(w);
    expect(await texts(w.b.ed, 'dm')).toEqual([`direct ${WORD}`]);
    expect((await w.b.ed.delete(`${CH}/dm/me/sess-alex`).set(H)).status).toBeLessThan(300);
    expect(await texts(w.b.ed, 'dm')).toEqual([]);
    expect((await w.b.alex.delete(`${CH}/conversations/${convoId}/members/me`).set(H)).status).toBeLessThan(300);
    expect(await texts(w.b.alex, 'conversations')).toEqual([]);
    expect(await texts(w.b.ed, 'conversations')).toEqual([`conversation ${WORD}`]);
  });

  it('puts the pinned first and then the newest, and filters by conversation, author, date, issue and milestone, a page at a time', async () => {
    const w = await world();
    const t0 = w.now();
    const first = await say(w.b.ed, w.general, `deploy ${WORD} for #1521`);
    w.tick(60_000);
    const second = await say(w.b.alex, w.general, `deploy ${WORD} in v1.8`);
    w.tick(60_000);
    const third = await say(w.b.ed, w.general, `deploy ${WORD} done`);
    expect((await w.b.alex.put(`${w.general}/messages/${first}/pin`).set(H).send({ memory: 'me' })).status).toBe(201);
    const all = await items(w.b.mia, 'public', { query: WORD });
    expect(all.map((i) => i.id)).toEqual([first, third, second]);
    expect(all.map((i) => i.pinned)).toEqual([true, false, false]);
    const page = await find(w.b.mia, 'public', { query: WORD, offset: 1, limit: 1 });
    expect(page.body).toMatchObject({ total: 3, offset: 1, limit: 1 });
    expect(page.body.items.map((i: Item) => i.id)).toEqual([third]);
    expect((await items(w.b.mia, 'public', { query: WORD, conversation: 'public' })).length).toBe(3);
    expect((await items(w.b.mia, 'public', { query: WORD, author: { kind: 'person', id: w.alex.person.id } })).map((i) => i.id)).toEqual([second]);
    expect((await items(w.b.mia, 'public', { query: WORD, from: t0 + 30_000, to: t0 + 90_000 })).map((i) => i.id)).toEqual([second]);
    expect((await items(w.b.mia, 'public', { query: '', issue: '#1521' })).map((i) => i.id)).toEqual([first]);
    expect((await items(w.b.mia, 'public', { query: '', milestone: 'v1.8' })).map((i) => i.id)).toEqual([second]);
    // Nothing asked for is nothing found, never every message.
    expect(await find(w.b.mia, 'public', { query: ' ' })).toMatchObject({ status: 200, body: { items: [], total: 0 } });
    // A bad request is refused with its code, never an empty page that hides the mistake.
    for (const body of [{ query: WORD, limit: 101 }, { query: WORD, offset: -1 }, { query: 7 }, { query: WORD, conversation: 'crew' }, { query: WORD, author: { kind: 'person', name: 'Alex' } }, { query: WORD, from: 2, to: 1 }, { query: WORD, issue: 'soon' }]) {
      const res = await find(w.b.mia, 'public', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.reason).toBe('invalid');
    }
    // A group channel is named by its id, never its name.
    expect((await find(w.b.ed, 'group-channels', { query: WORD, conversation: 'crew' })).status).toBe(400);
  });

  it('never puts the query in a log line, a URL or the Admin log, on an answer or a refusal', async () => {
    const w = await world();
    await everywhere(w);
    w.lines.length = 0;
    for (const audience of AUDIENCES) {
      await find(w.b.ed, audience, { query: WORD });
      await find(w.b.secret, audience, { query: WORD });
      await find(w.b.ed, audience, { query: WORD, limit: 0 });
    }
    await find(w.b.mia, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    await find(w.b.root, 'group-channels', { query: WORD, picked: [w.crew.id] });
    await find(w.b.root, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    expect(w.lines.length).toBeGreaterThan(0); // the refusals were logged, so the check is not of nothing
    expect(w.lines.join('\n')).not.toContain(WORD);
    expect(JSON.stringify(await logRows(w))).not.toContain(WORD);
  });
});

describe("an Admin searches the group channels they pick (#1036, D14 to D17, #1490)", () => {
  /** The crew channel and the ops channel each hold the word; an archived channel `old` holds it too. */
  async function channels(w: W) {
    await say(w.b.ed, w.gc, `crew channel ${WORD}`);
    await say(w.b.mia, w.opsGc, `ops channel ${WORD}`);
    const old = await w.people.createGroup('old');
    await w.people.addToGroup(w.ed.person.id, old.id);
    await w.people.addToGroup(w.sam.person.id, old.id);
    await say(w.b.ed, `${CH}/group-channels/${old.id}`, `old channel ${WORD}`);
    await w.people.deleteGroup(old.id, w.now());
    return { old };
  }

  it('records the read of each picked channel before searching, tells its members in the console and in every reporter session, and logs it with no text', async () => {
    const w = await world();
    const { old } = await channels(w);
    // Not confirmed: nothing is searched, recorded or told.
    const unconfirmed = await find(w.b.root, 'group-channels', { query: WORD, picked: [`gch:${w.crew.id}`] });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body).toMatchObject({ ok: false, reason: 'confirm' });
    expect(unconfirmed.body.items).toBeUndefined();
    expect(await adminReadRows(w)).toEqual([]);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    // Confirmed: crew (picked) is searched; ops (not picked) and old (archived) are not.
    const res = await find(w.b.root, 'group-channels', { query: WORD, picked: [`gch:${w.crew.id}`, old.id], confirm: true });
    expect(res.status).toBe(200);
    expect((res.body.items as Item[]).map((i) => [i.text, i.thread])).toEqual([[`crew channel ${WORD}`, `gch:${w.crew.id}`]]);
    expect(JSON.stringify(res.body)).not.toContain('ops channel');
    expect(JSON.stringify(res.body)).not.toContain('old channel');
    // podium-reporter: a callout to each member's session that names the Admin, never to anyone else, and never the text.
    const words = 'Root (an Admin) is searching the group channel crew, which you are in.';
    expect(await noticeTexts(w.sessions.ed())).toEqual([words]);
    expect(await noticeTexts(w.sessions.alex())).toEqual([words]);
    expect(await noticeTexts(w.sessions.boss())).toEqual([]);
    // The console: every member sees the named Admin live on the channel and the record line on its page; ops shows nobody.
    const sam = (await w.b.sam.get(`${CH}/group-channels`)).body.channels[0];
    expect(sam.adminReading).toEqual([expect.objectContaining({ admin: 'Root' })]);
    expect((await w.b.sam.get(`${w.gc}/messages`)).body.adminReads).toEqual([expect.objectContaining({ admin: 'Root', kind: 'read' })]);
    expect((await w.b.mia.get(`${CH}/group-channels`)).body.channels[0].adminReading).toEqual([]);
    // The Admin log: who, whose and when, and never the text or what was searched for.
    const rows = await adminReadRows(w);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toContain('Root searched the group channel crew');
    expect(rows[0]!.detail).toContain('alex, ed, sam');
    expect(JSON.stringify(await logRows(w))).not.toContain(WORD);
    // A ping keeps it live while the results are open, as one record; then the Admin stops and the live notice clears about 30 seconds later, and the record line stays.
    w.tick(20_000);
    const ping = await w.b.root.post(`${CH}/search/group-channels/reading`).set(H).send({ picked: [w.crew.id, w.ops.id] });
    expect(ping.status).toBe(200);
    expect(ping.body).toEqual({ ok: true, channels: [w.crew.id] });
    w.tick(20_000);
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading).toEqual([expect.objectContaining({ admin: 'Root', until: expect.any(Number) })]);
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading[0].until).toBeGreaterThan(w.now());
    w.tick(31_000);
    expect((await w.b.sam.get(`${CH}/group-channels`)).body.channels[0].adminReading).toEqual([]);
    expect(await adminReadRows(w)).toHaveLength(1);
    // The search ended: a ping no longer keeps anything, and asks for the warning again.
    const late = await w.b.root.post(`${CH}/search/group-channels/reading`).set(H).send({ picked: [w.crew.id] });
    expect(late.status).toBe(409);
    expect(late.body.reason).toBe('confirm');
  });

  it('searches a picked channel the Admin is a member of as a member, and leaves it out of the record', async () => {
    const w = await world();
    await channels(w);
    await w.people.addToGroup(w.root.person.id, w.crew.id);
    const res = await find(w.b.root, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    expect((res.body.items as Item[]).map((i) => i.text)).toEqual([`crew channel ${WORD}`]);
    expect(await adminReadRows(w)).toEqual([]);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });

  it('refuses the admin secret, a person who is not an Admin and a bad pick, and searches and records nothing when the request is bad, empty or cannot be recorded', async () => {
    const w = await world();
    await channels(w);
    const secret = await find(w.b.secret, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    expect(secret.status).toBe(403);
    expect(secret.body.reason).toBe('needs-named-admin');
    expect((await w.b.secret.post(`${CH}/search/group-channels/reading`).set(H).send({ picked: [w.crew.id] })).status).toBe(403);
    const mia = await find(w.b.mia, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    expect(mia.status).toBe(403);
    expect(mia.body.reason).toBe('not-admin');
    for (const picked of ['crew', ['crew'], [0], [1.5], Array.from({ length: PICKED_MAX + 1 }, (_, i) => i + 1)]) {
      const res = await find(w.b.root, 'group-channels', { query: WORD, picked, confirm: true });
      expect(res.status, JSON.stringify(picked).slice(0, 40)).toBe(400);
      expect(res.body.reason).toBe('invalid');
    }
    expect((await w.b.root.post(`${CH}/search/group-channels/reading`).set(H).send({ picked: 'crew' })).status).toBe(400);
    // A bad request and an empty one are answered before anything is recorded.
    expect((await find(w.b.root, 'group-channels', { query: WORD, limit: 500, picked: [w.crew.id], confirm: true })).status).toBe(400);
    expect(await find(w.b.root, 'group-channels', { query: '  ', picked: [w.crew.id], confirm: true })).toMatchObject({ status: 200, body: { items: [], total: 0 } });
    expect(await adminReadRows(w)).toEqual([]);
    // A read that cannot be recorded is not made.
    vi.spyOn(w.fleet.chat.adminReads, 'note').mockRejectedValue(new Error('the store is down'));
    const down = await find(w.b.root, 'group-channels', { query: WORD, picked: [w.crew.id], confirm: true });
    expect(down.status).toBe(503);
    expect(down.body.reason).toBe('not-recorded');
    expect(JSON.stringify(down.body)).not.toContain(WORD);
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
  });
});
