// An Admin who is not a member of a project reads its log, the log of one of its memories, or a session that was shown its memories (#1433, SPEC 13.13, DECISIONS 82): the read is recorded first and the maintainers are
// told (with none, the members and the other Admins), in the console's feed and in their reporter sessions; an Admin who is a member is a maintainer and is only logged. The clock is a number the test moves. Nothing here
// holds a memory's text.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { fixtureReport } from './testing.js';
import { LIVE_MS, readSubject } from './chatAdminReads.js';
import { parseProjectThread, projectPhrase, projectThread, readerWho } from './projectReadWords.js';
import type { BrainContentIn, NewLogEntry } from '../storage/brainRows.js';
import type { ChatViewer } from './chatTypes.js';
import { ProjectReads } from './projectReads.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
  vi.restoreAllMocks();
});

const SECRET = 'admin-secret';
const T0 = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const R = '/api/fleet/respond';
const BRAIN = `${R}/brain`;
const content = (name: string): BrainContentIn => ({ type: 'project', name, description: 'd', body: 'the secret body', tags: [], resources: [] });
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;

async function setup(readLiveMs?: number) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const storage = openSqliteStorage(':memory:', T0);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:', readLiveMs }, now, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('crew', T0);
  const solo = await people.createGroup('solo', T0);
  const admins = (await people.administratorsGroupId())!;
  const ed = await people.createPerson('Ed', [crew.id], T0);
  const dana = await people.createPerson('Dana', [solo.id], T0);
  const eve = await people.createPerson('Eve', [], T0);
  const rita = await people.createPerson('Rita', [admins, crew.id], T0);
  const root = await people.createPerson('Root', [admins], T0);
  const shop = await storage.projects.create('shop', T0);
  const quiet = await storage.projects.create('quiet', T0);
  await storage.projects.assignGroup(shop.id, crew.id, T0);
  await storage.projects.assignGroup(quiet.id, solo.id, T0);
  await storage.projects.appoint(shop.id, ed.person.id, T0);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), eve: await signIn('Eve', eve.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), secret: await signIn('Admin', SECRET) };
  const edBrain = fleet.brainFor({ personId: ed.person.id, agent: { id: '7', name: 'worker' }, sessionId: 'sess-1' });
  const shared = await edBrain.createMemory({ kind: 'project', projectId: shop.id, content: content('shared'), author: AGENT }, T0);
  const mine = await edBrain.createMemory({ kind: 'personal', ownerId: ed.person.id, projectId: shop.id, content: { ...content('mine'), type: 'feedback' }, author: AGENT }, T0);
  const viewer = (p: { person: { id: number; name: string } }): ChatViewer => ({ name: p.person.name, actor: p.person.name, admin: true, personId: p.person.id });
  const feed = async (a: typeof as.ed) => (await a.get(`${R}/access-notices`).set(H)).body.projectReads as { live: { text: string; severity: string; until: number; thread: string; admin: string; startedAt: number }[]; ended: { text: string; severity: string; endedAt: number; thread: string; admin: string; startedAt: number }[] };
  const log = async () => (await people.listLog({ pageSize: 200 })).rows.filter((r) => r.kind === 'project_memory_read').map((r) => r.detail);
  return { app, storage, fleet, people, clock, as, ed, dana, eve, rita, root, shop, quiet, shared, mine, viewer, feed, log, crew, solo };
}
type W = Awaited<ReturnType<typeof setup>>;

const reportOf = (sid: string, user: string) => {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null };
  r.userName = user;
  r.adminNotices = true;
  return r;
};
const callouts = async (w: W, token: string, user: string, sid: string): Promise<string[]> =>
  (((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', token).send(reportOf(sid, user))).body.adminNotices ?? []) as { text: string }[]).map((n) => n.text);

describe('an Admin who is not a member reads the log of a project', () => {
  it('tells the maintainers, Critical while it is live and Info after, in the feed and in their reporter, and logs it without any text', async () => {
    const w = await setup();
    const url = `${BRAIN}/projects/${w.shop.id}/log`;
    const res = await w.as.root.get(`${url}?confirm=1`);
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain('the secret body');
    const live = await w.feed(w.as.ed);
    expect(live.live).toEqual([expect.objectContaining({ text: 'Root (an Admin, not a member) is reading shop’s memory log.', severity: 'critical', until: T0 + LIVE_MS, admin: 'Root' })]);
    expect(live.ended).toEqual([]);
    // Rita is an Admin who is a member, so a maintainer, and is told. The Admin who reads, a person outside the project and one who is only a member are not.
    expect((await w.feed(w.as.rita)).live).toHaveLength(1);
    for (const a of [w.as.root, w.as.eve, w.as.dana]) expect((await w.feed(a)).live).toEqual([]);
    expect((await callouts(w, w.ed.token, 'Ed', 'se')).filter((t) => t.includes('Root'))).toEqual(['Root (an Admin, not a member) is reading shop’s memory log.']);
    expect(await w.log()).toEqual(['Root read shop’s memory log, not being a member']);
    // After 30 seconds without a read it is an ended notice, which the person closes.
    w.clock.t = T0 + LIVE_MS + 1;
    const ended = await w.feed(w.as.ed);
    expect(ended.live).toEqual([]);
    expect(ended.ended).toEqual([expect.objectContaining({ text: 'Root (an Admin, not a member) read shop’s memory log.', severity: 'info', endedAt: T0 })]);
    const body = { thread: ended.ended[0]!.thread, admin: 'Root', startedAt: ended.ended[0]!.startedAt };
    expect((await w.as.ed.post(`${R}/project-reads/seen`).set(H).send(body)).status).toBe(200);
    expect((await w.feed(w.as.ed)).ended).toEqual([]);
    expect((await w.as.ed.post(`${R}/project-reads/seen`).set(H).send(body)).status).toBe(404);
  });

  it('is live for the test window instead of 30 seconds when a test timing sets it (#1623)', async () => {
    const w = await setup(15_000);
    expect((await w.as.root.get(`${BRAIN}/projects/${w.shop.id}/log?confirm=1`)).status).toBe(200);
    expect((await w.feed(w.as.ed)).live).toEqual([expect.objectContaining({ severity: 'critical', until: T0 + 15_000, admin: 'Root' })]);
    w.clock.t = T0 + 15_001;
    const ended = await w.feed(w.as.ed);
    expect(ended.live).toEqual([]);
    expect(ended.ended).toEqual([expect.objectContaining({ severity: 'info', endedAt: T0, admin: 'Root' })]);
  });

  it('is read only after a confirmation by an Admin who is not a member, which nothing is recorded or told before (#1403)', async () => {
    const w = await setup();
    for (const url of [`${BRAIN}/projects/${w.shop.id}/log`, `${BRAIN}/memories/${w.shared.id}/log`]) {
      const ask = await w.as.root.get(url);
      expect([ask.status, ask.body.code]).toEqual([409, 'confirm']);
      expect(ask.body).not.toHaveProperty('entries');
    }
    expect((await w.feed(w.as.ed)).live).toEqual([]);
    expect(await w.log()).toEqual([]);
    // A member is a maintainer and is not asked.
    await w.as.rita.get(`${BRAIN}/projects/${w.shop.id}/log`).expect(200);
  });

  it('tells a maintainer appointed between two reads of one reading, in the console as in the reporter (#1458)', async () => {
    const w = await setup();
    const url = `${BRAIN}/projects/${w.shop.id}/log?confirm=1`;
    await w.as.root.get(url).expect(200);
    await w.people.addToGroup(w.eve.person.id, w.crew.id);
    await w.storage.projects.appoint(w.shop.id, w.eve.person.id, T0);
    w.clock.t = T0 + 5 * 60_000;
    await w.as.root.get(url).expect(200);
    expect((await w.feed(w.as.eve)).live).toEqual([expect.objectContaining({ admin: 'Root', severity: 'critical' })]);
  });

  it('keeps a read live while the Admin pings, and refuses a ping that is not an Admin\'s', async () => {
    const w = await setup();
    const url = `${BRAIN}/projects/${w.shop.id}/log`;
    await w.as.root.get(`${url}?confirm=1`).expect(200);
    w.clock.t = T0 + 20_000;
    await w.as.root.post(`${BRAIN}/projects/${w.shop.id}/reading`).set(H).expect(200);
    w.clock.t = T0 + 40_000;
    expect((await w.feed(w.as.ed)).live).toEqual([expect.objectContaining({ until: T0 + 20_000 + LIVE_MS })]);
    expect((await w.as.ed.post(`${BRAIN}/projects/${w.shop.id}/reading`).set(H)).status).toBe(403);
    expect((await w.as.secret.post(`${BRAIN}/projects/${w.shop.id}/reading`).set(H)).status).toBe(403);
    expect((await w.as.root.post(`${BRAIN}/projects/x/reading`).set(H)).status).toBe(400);
    expect((await request(w.app).post(`${BRAIN}/projects/${w.shop.id}/reading`).set(H)).status).toBe(401);
  });

  it('refuses the admin secret and an unknown project, and a read that cannot be recorded is not made', async () => {
    const w = await setup();
    expect((await w.as.secret.get(`${BRAIN}/projects/${w.shop.id}/log`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    expect((await w.as.root.get(`${BRAIN}/projects/9999/log`)).status).toBe(404);
    vi.spyOn(w.fleet.chat.adminReads, 'noteProject').mockRejectedValue(new Error('disk'));
    const res = await w.as.root.get(`${BRAIN}/projects/${w.shop.id}/log?confirm=1`);
    expect([res.status, res.body.code]).toEqual([503, 'not-recorded']);
    expect(res.body).not.toHaveProperty('entries');
  });

  it('tells the members and the other Admins when the project has no maintainer', async () => {
    const w = await setup();
    await w.as.root.get(`${BRAIN}/projects/${w.quiet.id}/log?confirm=1`).expect(200);
    expect((await w.feed(w.as.dana)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading quiet’s memory log.']);
    expect((await w.feed(w.as.rita)).live).toHaveLength(1);
    expect((await w.feed(w.as.ed)).live).toEqual([]);
    expect((await w.log())[0]).toContain('it has no maintainer, so its members and the other Admins are told');
  });

  it('is only logged for an Admin who is a member, with no notice, and once in half an hour for one read', async () => {
    const w = await setup();
    const url = `${BRAIN}/projects/${w.shop.id}/log`;
    await w.as.rita.get(url).expect(200);
    await w.as.rita.get(url).expect(200);
    expect(await w.log()).toEqual(['Rita read shop’s memory log, as a maintainer']);
    expect((await w.feed(w.as.ed)).live).toEqual([]);
    w.clock.t = T0 + 31 * 60_000;
    await w.as.rita.get(url).expect(200);
    expect(await w.log()).toHaveLength(2);
  });
});

describe('an Admin reads the log of one of a project\'s memories', () => {
  it('is a told read for a project memory and not found for a person\'s own memory', async () => {
    const w = await setup();
    await w.as.root.get(`${BRAIN}/memories/${w.shared.id}/log?confirm=1`).expect(200);
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading the log of one of shop’s memories.']);
    expect((await w.as.root.get(`${BRAIN}/memories/${w.mine.id}/log`)).status).toBe(404);
    expect((await w.as.eve.get(`${BRAIN}/memories/${w.shared.id}/log`)).status).toBe(404);
  });

  it('tells again for another memory\'s log in the same reading, and not for the same one (DECISIONS 98)', async () => {
    const w = await setup();
    const other = await w.fleet.brainFor({ personId: w.ed.person.id }).createMemory({ kind: 'project', projectId: w.shop.id, content: content('other'), author: AGENT }, T0);
    const read = (id: string) => w.as.root.get(`${BRAIN}/memories/${id}/log?confirm=1`).expect(200);
    const records = async () => (await w.fleet.chat.adminReads.list(projectThread(w.shop.id, { kind: 'memory-log' }))).length;
    await read(w.shared.id);
    await read(w.shared.id);
    expect(await records()).toBe(1);
    await read(other.id);
    expect(await records()).toBe(2);
  });
});

describe('an Admin reads a session that was shown the project\'s memories', () => {
  async function shownSession(w: W) {
    expect((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.dana.token).send(reportOf('sess-s', 'Dana'))).status).toBe(200);
    await w.storage.brain.recordShown([{ sessionId: 'sess-s', t: T0, items: [{ id: w.shared.id, projectId: w.shop.id }] }]);
    return { id: 'sess-s', name: 'sess-s', owner: 'Dana', owner_id: w.dana.person.id };
  }

  it('tells the project\'s maintainers, with how many memories it was shown, and the Admin who is a member tells no one', async () => {
    const w = await setup();
    const session = await shownSession(w);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'activity', session, 'main');
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading the stored Activity of Dana’s session sess-s, which was shown 1 memory of shop.']);
    expect((await callouts(w, w.ed.token, 'Ed', 'se')).filter((t) => t.includes('which was shown'))).toHaveLength(1);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.rita), 'activity', session, 'main');
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
    expect(await w.log()).toEqual(['Rita read the stored Activity of Dana’s session sess-s, which was shown 1 memory of shop, as a maintainer', 'Root read the stored Activity of Dana’s session sess-s, which was shown 1 memory of shop, not being a member']);
  });

  it('tells again for another loop\'s Activity and another conversation of the session, though neither holds anything newer (DECISIONS 98)', async () => {
    const w = await setup();
    const session = await shownSession(w);
    const reads = w.fleet.chat.adminReads;
    const records = async (read: 'activity' | 'messages') => (await reads.list(projectThread(w.shop.id, { kind: 'session', read, sessionId: session.id }))).length;
    const activity = (loop: string, newest: number) => reads.noteSession(w.viewer(w.root), 'activity', session, loop, true, { newest });
    await activity('main', 200);
    await activity('main', 200);
    expect(await records('activity')).toBe(1);
    await activity('a1', 100);
    expect(await records('activity')).toBe(2);
    const conversation = (other: string, newest: number) => reads.noteConversation(w.viewer(w.root), readSubject('dm', `dm:${other}|${session.id}`, 'read a conversation', { ids: [w.dana.person.id] }), [session.id], false, { newest });
    await conversation('sess-x', 200);
    await conversation('sess-x', 200);
    expect(await records('messages')).toBe(1);
    await conversation('sess-y', 100);
    expect(await records('messages')).toBe(2);
  });

  it('tells for a replay too, and for a session shown nothing of any project, tells no one', async () => {
    const w = await setup();
    const session = await shownSession(w);
    expect(await w.fleet.chat.adminReads.noteReplay(w.viewer(w.root), session)).toBe(true);
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is replaying a recording of Dana’s session sess-s, which was shown 1 memory of shop.']);
    const other = { id: 'sess-none', name: 'sess-none', owner: 'Dana', owner_id: w.dana.person.id };
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', other);
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
  });
});

describe('the record of what a session was shown is complete and lasts (#1406)', () => {
  const session = (w: W) => ({ id: 'sess-s', name: 'sess-s', owner: 'Dana', owner_id: w.dana.person.id });
  const seen = async (w: W) => {
    expect((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.dana.token).send(reportOf('sess-s', 'Dana'))).status).toBe(200);
    await w.storage.brain.recordShown([{ sessionId: 'sess-s', t: T0, items: [{ id: w.shared.id, projectId: w.shop.id }] }]);
  };
  const secret: ChatViewer = { name: 'Admin', actor: 'Admin', admin: true, personId: null };

  it('tells for a session with more than 5,000 memory log rows, which the log decided before the record did', async () => {
    const w = await setup();
    await seen(w);
    // The session's newest rows are all of another project; the old derivation read only the newest 5,000 and would have found shop nowhere.
    const rows: NewLogEntry[] = Array.from({ length: 5_100 }, (_, i) => ({ t: T0 + 1 + i, act: 'open', memoryId: `x${i}`, ownerId: null, projectId: w.quiet.id, personId: w.dana.person.id, agentId: null, agentName: null, sessionId: 'sess-s', loaded: null }));
    for (let i = 0; i < rows.length; i += 500) await w.storage.brain.appendLog(rows.slice(i, i + 500));
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', session(w));
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading a waiting question, plan or tool request of Dana’s session sess-s, which was shown 1 memory of shop.']);
    expect((await w.feed(w.as.dana)).live).toEqual([]);
  });

  it('tells after the memory log was swept, because the sweep leaves the record', async () => {
    const w = await setup();
    await seen(w);
    await w.storage.brain.sweepBrain(T0 + 800 * 86_400_000);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'text', session(w), 'main');
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
  });

  it('sees what was shown a moment ago and is not written yet', async () => {
    const w = await setup();
    expect((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.dana.token).send(reportOf('sess-s', 'Dana'))).status).toBe(200);
    // An agent of the session opens a project memory: noted at once, written a moment later.
    const agent = w.fleet.brainFor({ personId: w.dana.person.id, agent: { id: '9', name: 'worker' }, sessionId: 'sess-s' });
    await agent.memoryView(w.shared.id);
    expect(w.fleet.memoryLog.pendingShown('sess-s')).toBe(1);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'activity', session(w), 'main');
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
    expect(await w.storage.brain.projectsShown('sess-s')).toEqual([{ projectId: w.shop.id, memories: 1 }]);
  });

  it('refuses the read when the record cannot be read or what was shown cannot be written, and tells no one', async () => {
    const w = await setup();
    await seen(w);
    vi.spyOn(w.storage.brain, 'projectsShown').mockRejectedValue(new Error('disk'));
    await expect(w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', session(w))).rejects.toThrow('disk');
    expect((await w.feed(w.as.ed)).live).toEqual([]);
    vi.restoreAllMocks();
    const agent = w.fleet.brainFor({ personId: w.dana.person.id, sessionId: 'sess-s' });
    vi.spyOn(w.storage.brain, 'recordShown').mockRejectedValue(new Error('disk'));
    await agent.memoryView(w.shared.id);
    await expect(w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', session(w))).rejects.toThrow('could not be written');
    expect((await w.feed(w.as.ed)).live).toEqual([]);
  });

  it('refuses the read of a session whose shown entries were dropped, until the session is deleted, and tells no one', async () => {
    const w = await setup();
    await seen(w);
    const incomplete = vi.spyOn(w.fleet.memoryLog, 'shownIncomplete').mockImplementation((id) => id === 'sess-s');
    await expect(w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', session(w))).rejects.toThrow('could not be written');
    expect((await w.feed(w.as.ed)).live).toEqual([]);
    // Another session is read as ever.
    await w.storage.brain.recordShown([{ sessionId: 'sess-t', t: T0, items: [{ id: w.shared.id, projectId: w.shop.id }] }]);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', { ...session(w), id: 'sess-t' });
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
    // Deleting the session removes its record, and with it the reason to refuse.
    const forget = vi.spyOn(w.fleet.memoryLog, 'forgetShown');
    await w.fleet.deleteSession('sess-s');
    expect(forget).toHaveBeenCalledWith('sess-s');
    incomplete.mockRestore();
  });

  it('words a notice without the count when the record cannot be read now, and still refuses to record the read', async () => {
    const w = await setup();
    await seen(w);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', session(w));
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
    vi.spyOn(w.storage.brain, 'projectsShown').mockRejectedValue(new Error('disk'));
    // The notice already owed is still listed, its count left out, and nothing throws.
    const owed = await w.feed(w.as.ed);
    expect(owed.live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading a waiting question, plan or tool request of Dana’s session sess-s, which was shown memories of shop.']);
    // A new read is not made.
    await expect(w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'text', session(w), 'main')).rejects.toThrow('disk');
  });

  it('tells for the admin secret, naming it, and it is never a member', async () => {
    const w = await setup();
    await seen(w);
    await w.fleet.chat.adminReads.noteSession(secret, 'activity', session(w), 'main');
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Admin (not a member) is reading the stored Activity of Dana’s session sess-s, which was shown 1 memory of shop.']);
    expect(await w.log()).toEqual(['Admin read the stored Activity of Dana’s session sess-s, which was shown 1 memory of shop, not being a member']);
    expect(await w.fleet.chat.adminReads.noteReplay(secret, session(w))).toBe(true);
    expect((await w.feed(w.as.ed)).live).toHaveLength(2);
  });

  it('tells for a session whose owner was deleted and for one with no owner, and only the maintainers', async () => {
    const w = await setup();
    await seen(w);
    for (const owner of [{ owner: 'Gone', owner_id: null }, { owner: null, owner_id: null }]) {
      await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'live', { id: 'sess-s', name: 'sess-s', ...owner }, 'main');
    }
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is watching the live activity of an agent in Dana’s session sess-s, which was shown 1 memory of shop.']);
    expect(await w.fleet.chat.adminReads.noteReplay(w.viewer(w.root), { id: 'sess-s', name: 'sess-s', owner: null, owner_id: null })).toBe(false);
    expect((await w.feed(w.as.ed)).live).toHaveLength(2);
    // The Admin who is a member only logs it, and the owner who is the Admin reads their own.
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.rita), 'ask', { id: 'sess-s', name: 'sess-s', owner: null, owner_id: null });
    expect((await w.feed(w.as.ed)).live).toHaveLength(2);
    expect((await w.log()).filter((l) => l.startsWith('Rita'))).toHaveLength(1);
    await w.fleet.chat.adminReads.noteSession(w.viewer(w.root), 'ask', { id: 'sess-s', name: 'sess-s', owner: 'Root', owner_id: w.root.person.id });
    expect((await w.feed(w.as.ed)).live).toHaveLength(2);
  });

  it('tells for the messages of a session when an Admin reads a conversation it is in, and keeps that read live while it is pinged', async () => {
    const w = await setup();
    await seen(w);
    await w.fleet.chat.adminReads.onConversationRead?.(w.viewer(w.root), ['sess-s', 'person:1', 'sess-none'], false);
    expect((await w.feed(w.as.ed)).live.map((r) => r.text)).toEqual(['Root (an Admin, not a member) is reading the messages of an agent in Dana’s session sess-s, which was shown 1 memory of shop.']);
    w.clock.t = T0 + 20_000;
    await w.fleet.chat.adminReads.onConversationRead?.(w.viewer(w.root), ['sess-s'], true);
    expect((await w.feed(w.as.ed)).live).toEqual([expect.objectContaining({ until: T0 + 20_000 + LIVE_MS })]);
    // A person who is not an Admin tells no one.
    await w.fleet.chat.adminReads.onConversationRead?.({ ...w.viewer(w.root), admin: false }, ['sess-s'], false);
    expect((await w.feed(w.as.ed)).live).toHaveLength(1);
  });
});

describe('the words of these reads', () => {
  it('say each read, live and after, and a thread is read back', () => {
    const n = { project: 'podium', session: 'search-move', owner: 'Sam', shown: 3 };
    expect(projectPhrase({ kind: 'memories' }, n, true)).toBe('is reading podium’s memories');
    expect(projectPhrase({ kind: 'memory-log' }, n, false)).toBe('read the log of one of podium’s memories');
    expect(projectPhrase({ kind: 'session', read: 'live', sessionId: 'x' }, n, true)).toBe('is watching the live activity of an agent in Sam’s session search-move, which was shown 3 memories of podium');
    expect(projectPhrase({ kind: 'session', read: 'text', sessionId: 'x' }, { project: 'podium' }, false)).toBe('read the whole prompt and answer of an agent in someone’s session, which was shown memories of podium');
    for (const w of [{ kind: 'log' }, { kind: 'memories' }, { kind: 'memory-log' }, { kind: 'session', read: 'replay', sessionId: 'a:b' }] as const) expect(parseProjectThread(projectThread(7, w))).toEqual({ projectId: 7, what: w });
    expect(parseProjectThread('pm:7:s:nope:x')).toBeNull();
    expect(parseProjectThread('pm:x:log')).toBeNull();
    expect(parseProjectThread('gch:7')).toBeNull();
  });

  it('names the Admin as every notice does, and the admin secret as Admin', () => {
    expect(readerWho('Dana')).toBe('Dana (an Admin, not a member)');
    expect(readerWho('Admin')).toBe('Admin (not a member)');
    expect(readerWho('x'.repeat(60))).toBe(`${'x'.repeat(39)}… (an Admin, not a member)`);
  });

  it('refuses a bad body to close a notice, and a thread that is not one of these reads', async () => {
    const w = await setup();
    for (const bad of [{}, { thread: 1, admin: 'a', startedAt: 1 }, { thread: 'pm:1:log', admin: '', startedAt: 1 }, { thread: 'pm:1:log', admin: 'a', startedAt: 'x' }]) {
      expect((await w.as.ed.post(`${R}/project-reads/seen`).set(H).send(bad)).body.code).toBe('bad-read');
    }
    expect((await w.as.ed.post(`${R}/project-reads/seen`).set(H).send({ thread: 'gch:1', admin: 'a', startedAt: 1 })).status).toBe(404);
    expect((await request(w.app).post(`${R}/project-reads/seen`).set(H).send({})).status).toBe(401);
  });
});

describe('the memory of member reads already logged', () => {
  it('holds a bounded number, so a long-running server does not grow it, and writes a dropped one again', async () => {
    const lines: string[] = [];
    const reads = {} as unknown as ConstructorParameters<typeof ProjectReads>[0]['reads'];
    const reader = new ProjectReads({
      storage: { projects: { get: async () => ({ id: 1, name: 'shop' }), memberOf: async () => true } } as unknown as ConstructorParameters<typeof ProjectReads>[0]['storage'],
      shown: async () => [],
      sessionOf: async () => undefined,
      reads,
      now: () => T0,
      changed: () => {},
      log: async (_kind, detail) => void lines.push(detail),
    });
    const as = (id: number): ChatViewer => ({ name: `P${id}`, actor: `P${id}`, admin: true, personId: id });
    for (let id = 1; id <= 1001; id++) await reader.note(as(id), 1, { kind: 'log' });
    expect(lines).toHaveLength(1001);
    // The newest is still remembered and the oldest was dropped.
    await reader.note(as(1001), 1, { kind: 'log' });
    expect(lines).toHaveLength(1001);
    await reader.note(as(1), 1, { kind: 'log' });
    expect(lines).toHaveLength(1002);
  });
});
