// Votes and flags (#1400, SPEC 13.4 and 13.11): the reporter's routes for an agent and the console's routes for a person, and what each refuses.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { fixtureReport } from './testing.js';
import { BRAIN } from '../storage/features.js';
import { RELEASE_LINES } from './releaseLines.js';
import type { BrainContentIn } from '../storage/brainRows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const WEB = '/api/fleet/respond/brain/memories';
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const text = (name: string, type: BrainContentIn['type'] = 'project'): BrainContentIn => ({ type, name, description: 'd', body: 'body', tags: [], resources: [] });

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id]);
  const eve = await people.createPerson('Eve');
  await fleet.features.setFeature(BRAIN, true);
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, ed.person.id, NOW);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), eve: await signIn('Eve', eve.token), secret: await signIn('Admin', SECRET) };
  const edBrain = fleet.brainFor({ personId: ed.person.id, agent: { id: '7', name: 'worker' }, sessionId: 'sess-1' });
  const shared = await edBrain.createMemory({ kind: 'project', projectId: shop.id, content: text('shared'), author: AGENT }, NOW);
  const mine = await edBrain.createMemory({ kind: 'personal', ownerId: ed.person.id, projectId: null, content: text('mine', 'feedback'), author: AGENT }, NOW + 1);
  return { app, storage, fleet, as, ed, dana, eve, shop, shared, mine };
}
type W = Awaited<ReturnType<typeof setup>>;

const REASON = 'It is fine to read again.';
const weight = async (w: W, id: string) => (await w.storage.brain.weightsOf([id]))[0]!.weight!;
const total = async (w: W, id: string) => {
  const x = await weight(w, id);
  return x.use + x.vote;
};

describe("a person's vote and flag in the console", () => {
  it('votes once, changes a vote, withdraws it and leaves the memory the same except for its weight', async () => {
    const w = await setup();
    const up = await w.as.ed.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'up' });
    expect(up.status).toBe(200);
    expect(up.headers['cache-control']).toBe('no-store');
    expect(up.body).toMatchObject({ ok: true, event: 'cast', weight: 3 });
    expect((await w.as.ed.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'wrong' })).body).toMatchObject({ event: 'changed', weight: -4 });
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/vote`).set(H)).body).toMatchObject({ ok: true, withdrawn: true, weight: 0 });
    expect(await total(w, w.shared.id)).toBe(0);
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/vote`).set(H)).body).toMatchObject({ withdrawn: false });
  });

  it('refuses a reason it does not take, an id that is no memory, and a memory the person may not read, as not found', async () => {
    const w = await setup();
    expect((await w.as.ed.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'nope' })).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.post(`${WEB}/${w.shared.id}/vote`).set(H).send({})).status).toBe(400);
    expect((await w.as.ed.post(`${WEB}/not-an-id!/vote`).set(H).send({ reason: 'up' })).status).toBe(404);
    for (const who of [w.as.eve, w.as.dana]) {
      const out = await who.post(`${WEB}/${w.mine.id}/vote`).set(H).send({ reason: 'up' });
      expect(out.status).toBe(404);
      expect(out.body).toMatchObject({ code: 'not-found' });
      expect((await who.post(`${WEB}/${w.mine.id}/flag`).set(H)).status).toBe(404);
    }
    expect(await total(w, w.mine.id)).toBe(0);
  });

  it('is refused to the admin secret, which has no memories of its own, and without a sign-in', async () => {
    const w = await setup();
    expect((await w.as.secret.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'up' })).status).toBe(403);
    expect((await request(w.app).post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'up' })).status).toBe(401);
  });

  it('flags a memory, which any member may do, and clears the flag only as its maintainer, with the votes and flags in the memory log', async () => {
    const w = await setup();
    expect((await w.as.dana.post(`${WEB}/${w.shared.id}/flag`).set(H)).body).toMatchObject({ ok: true, state: 'flagged' });
    const refused = await w.as.dana.delete(`${WEB}/${w.shared.id}/flag`).set(H).send({ reason: REASON });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/flag`).set(H).send({ reason: REASON })).body).toMatchObject({ ok: true, state: 'active' });
    // A person's own memory is cleared by its owner, and a vote of "unsafe" flags it in the same step.
    expect((await w.as.ed.post(`${WEB}/${w.mine.id}/vote`).set(H).send({ reason: 'unsafe' })).body).toMatchObject({ flagged: true });
    expect((await w.as.ed.delete(`${WEB}/${w.mine.id}/flag`).set(H).send({ reason: REASON })).body).toMatchObject({ state: 'active' });
    await w.fleet.flush();
    const acts = (await w.storage.brain.projectLog(w.shop.id, { page: 1, pageSize: 50 })).rows.map((e) => e.act);
    expect(acts).toContain('flag');
  });
});

describe('clearing a flag, "not relevant" and the count of votes in the console (#1675)', () => {
  it('takes "not relevant" as a down vote that counts for less than wrong and flags nothing', async () => {
    const w = await setup();
    const out = await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'not-relevant' });
    expect(out.body).toMatchObject({ ok: true, event: 'cast', flagged: false, flagAdded: false, weight: -1 });
    expect((await w.as.dana.get(`${WEB}/${w.shared.id}`)).body.memory.state).toBe('active');
    expect((await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'wrong' })).body).toMatchObject({ event: 'changed', weight: -4 });
  });

  it('counts the votes that stand, never the events: a change or a withdrawal does not raise the count', async () => {
    const w = await setup();
    const page = async (who: typeof w.as.ed) => (await who.get(`${WEB}/${w.shared.id}`)).body.votes;
    expect(await page(w.as.dana)).toMatchObject({ mine: null, up: 0, down: 0 });
    await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'up' });
    await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'wrong' });
    await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'not-relevant' });
    await w.as.ed.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'up' });
    expect(await page(w.as.dana)).toMatchObject({ mine: { reason: 'not-relevant' }, up: 1, down: 1, count: 2 });
    await w.as.dana.delete(`${WEB}/${w.shared.id}/vote`).set(H);
    expect(await page(w.as.dana)).toMatchObject({ mine: null, up: 1, down: 0, count: 1 });
  });

  it('withdraws the flag an unsafe vote made when the vote is withdrawn, and says so on the page', async () => {
    const w = await setup();
    await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'unsafe' });
    expect((await w.as.dana.get(`${WEB}/${w.shared.id}`)).body).toMatchObject({ flags: 1, canClearMyFlag: true, memory: { state: 'flagged' } });
    expect((await w.as.dana.delete(`${WEB}/${w.shared.id}/vote`).set(H)).body).toMatchObject({ ok: true, withdrawn: true, flagWithdrawn: true });
    expect((await w.as.dana.get(`${WEB}/${w.shared.id}`)).body).toMatchObject({ flags: 0, canClearMyFlag: false, memory: { state: 'active' } });
  });

  it('lets a flagger clear their own flag with a reason, tells the maintainers, and keeps the reason in the memory log and nowhere else (DECISIONS 95)', async () => {
    const w = await setup();
    await w.as.dana.post(`${WEB}/${w.shared.id}/flag`).set(H).send({ reason: 'It names a server that is gone.' });
    const page = (await w.as.dana.get(`${WEB}/${w.shared.id}`)).body;
    expect(page).toMatchObject({ flags: 1, canClearMyFlag: true, canClearFlags: false });
    expect((await w.as.ed.get(`${WEB}/${w.shared.id}`)).body).toMatchObject({ canClearMyFlag: false, canClearFlags: true });
    // The reason is 10 to 500 characters.
    for (const reason of [undefined, '', 'too short', 'x'.repeat(501), 7]) {
      const bad = await w.as.dana.delete(`${WEB}/${w.shared.id}/flag/mine`).set(H).send(reason === undefined ? {} : { reason });
      expect(bad.status, String(reason)).toBe(400);
      expect(bad.body).toMatchObject({ code: 'invalid', path: '$.reason' });
    }
    // A person with no flag clears nothing.
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/flag/mine`).set(H).send({ reason: REASON })).body).toMatchObject({ ok: true, removed: false });
    // A reason that looks like a secret clears nothing, with the words the flag's refusal has.
    const secret = await w.as.dana.delete(`${WEB}/${w.shared.id}/flag/mine`).set(H).send({ reason: `the key is AKIA${'Q3EGWXLZ7P2NRTVB'} now` });
    expect(secret.status).toBe(422);
    expect(secret.body).toMatchObject({ code: 'secret-found', error: expect.stringContaining('Nothing was cleared: the reason looks like it holds a secret') });
    expect((await w.as.dana.get(`${WEB}/${w.shared.id}`)).body).toMatchObject({ flags: 1 });
    const out = await w.as.dana.delete(`${WEB}/${w.shared.id}/flag/mine`).set(H).send({ reason: `  ${REASON}  ` });
    expect(out.body).toMatchObject({ ok: true, removed: true, state: 'active', voteWithdrawn: false });
    expect((await w.as.ed.get(`${WEB}/${w.shared.id}`)).body).toMatchObject({ flags: 0, memory: { state: 'active' } });
    // A memory the person may not read is not found.
    expect((await w.as.eve.delete(`${WEB}/${w.mine.id}/flag/mine`).set(H).send({ reason: REASON })).status).toBe(404);
    await w.fleet.flush();
    const log = await w.storage.brain.projectLog(w.shop.id, { page: 1, pageSize: 50 });
    expect(log.rows.find((e) => e.act === 'unflag')).toMatchObject({ clearReason: REASON });
    const logs = `${WEB.replace(/\/memories$/, '')}`;
    // The memory's log gives it; the project's log and record do not, and neither does a notice.
    const ofMemory = (await w.as.ed.get(`${logs}/memories/${w.shared.id}/log`)).body.entries as { act: string; clearReason: string | null }[];
    expect(ofMemory.find((e) => e.act === 'unflag')!.clearReason).toBe(REASON);
    expect(ofMemory.filter((e) => e.act !== 'unflag').every((e) => e.clearReason === null)).toBe(true);
    for (const path of ['log', 'record']) {
      const res = await w.as.ed.get(`${logs}/projects/${w.shop.id}/${path}`);
      expect(res.status, path).toBe(200);
      expect(JSON.stringify(res.body), path).not.toContain(REASON);
    }
    expect(JSON.stringify(await w.storage.brain.projectNoticesOwed(w.ed.person.id, NOW))).not.toContain(REASON);
    const told = await w.storage.brain.projectNoticesOwed(w.ed.person.id, NOW);
    expect(told.map((n) => n.head)).toContain('Dana took back their flag on shared in shop.');
    expect(told.map((n) => n.head)).not.toContain('Dana flagged a memory in shop.');
  });

  it("takes back the maintainers' notices of a flag when the unsafe vote that made it is withdrawn or changed, and tells them, but tells no one when no flag went (#1675)", async () => {
    const w = await setup();
    const heads = async () => (await w.storage.brain.projectNoticesOwed(w.ed.person.id, NOW)).map((n) => n.head);
    const vote = (who: typeof w.as.ed, reason: string) => who.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason });
    // Withdrawn: the notice of the flag goes and the maintainer is told it was taken back.
    await vote(w.as.dana, 'unsafe');
    expect(await heads()).toContain('Dana flagged a memory in shop.');
    expect((await w.as.dana.delete(`${WEB}/${w.shared.id}/vote`).set(H)).body).toMatchObject({ withdrawn: true, flagWithdrawn: true, flaggers: 0 });
    expect(await heads()).not.toContain('Dana flagged a memory in shop.');
    expect(await heads()).toContain('Dana took back their flag on shared in shop.');
    // Changed to another reason: the same.
    await vote(w.as.dana, 'unsafe');
    expect(await heads()).toContain('Dana flagged a memory in shop.');
    expect((await vote(w.as.dana, 'wrong')).body).toMatchObject({ event: 'changed', flagWithdrawn: true });
    expect(await heads()).not.toContain('Dana flagged a memory in shop.');
    // A vote that made no flag, withdrawn or changed, tells no one.
    const before = (await heads()).length;
    await vote(w.as.dana, 'up');
    expect((await w.as.dana.delete(`${WEB}/${w.shared.id}/vote`).set(H)).body).toMatchObject({ withdrawn: true, flagWithdrawn: false });
    await vote(w.as.dana, 'wrong');
    await vote(w.as.dana, 'outdated');
    expect((await heads()).length).toBe(before);
  });

  it('asks a maintainer for a reason when clearing every flag, and clearing gives back what an unsafe vote took', async () => {
    const w = await setup();
    await w.as.dana.post(`${WEB}/${w.shared.id}/vote`).set(H).send({ reason: 'unsafe' });
    expect(await total(w, w.shared.id)).toBe(-4);
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/flag`).set(H)).status).toBe(400);
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/flag`).set(H).send({ reason: 'short' })).body).toMatchObject({ code: 'invalid', path: '$.reason' });
    expect((await w.as.ed.delete(`${WEB}/${w.shared.id}/flag`).set(H).send({ reason: REASON })).body).toMatchObject({ ok: true, state: 'active' });
    expect(await total(w, w.shared.id)).toBe(0);
    await w.fleet.flush();
    expect((await w.storage.brain.projectLog(w.shop.id, { page: 1, pageSize: 50 })).rows.find((e) => e.act === 'unflag')).toMatchObject({ clearReason: REASON });
  });
});

describe("an agent's vote and flag for its person", () => {
  const report = () => {
    const r = fixtureReport();
    r.session = { ...r.session, id: 's1', name: 's1', status: 'running', waitReason: null, brain: 'memory' };
    r.userName = 'Ed';
    // Inside the brain's three-version window (SPEC 13.7), which refuses the fixture's own older version.
    r.reporter = { ...r.reporter, version: `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0` };
    r.machine = { name: 'ed-mbp', id: 'macmacmac001', os: 'macOS 27.0.1' };
    return r;
  };
  async function ready() {
    const w = await setup();
    expect((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.ed.token).send(report())).status).toBe(200);
    const key = (await w.fleet.peers.reporters.ofOwner(w.ed.person.id))[0]!.key;
    expect((await w.as.ed.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode: 'memory', access: 'readwrite' })).status).toBe(200);
    return w;
  }
  const vote = (w: W, id: string, body: unknown, token: string = w.ed.token) => request(w.app).post(`/api/fleet/sessions/s1/brain/memories/${id}/vote`).set('X-Podium-Token', token).send(body as object);
  const flag = (w: W, id: string) => request(w.app).post(`/api/fleet/sessions/s1/brain/memories/${id}/flag`).set('X-Podium-Token', w.ed.token);

  it('votes only after the session opened the memory, once for the person, and a downvote also keeps the memory out of that session\'s searches', async () => {
    const w = await ready();
    expect((await vote(w, w.mine.id, { reason: 'up' })).body).toMatchObject({ ok: false, code: 'invalid' });
    expect(await w.fleet.brainWeights.opened({ personId: w.ed.person.id, sessionId: 's1' }, 's1', w.mine.id)).toBe(true);
    const out = await vote(w, w.mine.id, { reason: 'wrong' });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, kind: 'voted', event: 'cast', weight: -3 });
    expect([...w.fleet.brainSessions.rejectedOf('s1')]).toEqual([w.mine.id]);
    await w.fleet.brainSearch.start();
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'mine' });
    expect(found.body.items).toEqual([]);
  });

  it('takes "not relevant" from a summary as a rejection only, and from an opened memory as a use of -1 once for the person and day', async () => {
    const w = await ready();
    expect((await vote(w, w.mine.id, { reason: 'not-relevant' })).body).toMatchObject({ kind: 'rejected', counted: false });
    expect(await total(w, w.mine.id)).toBe(0);
    await w.fleet.brainWeights.opened({ personId: w.ed.person.id }, 's1', w.mine.id);
    expect(await total(w, w.mine.id)).toBe(1);
    expect((await vote(w, w.mine.id, { reason: 'not-relevant' })).body).toMatchObject({ kind: 'rejected', counted: true });
    expect(await total(w, w.mine.id)).toBe(0);
    expect((await vote(w, w.mine.id, { reason: 'not-relevant' })).body).toMatchObject({ kind: 'rejected', counted: false });
  });

  it('refuses a reason it does not take, an id that is no memory and a memory the person may not read, and flags one that it may', async () => {
    const w = await ready();
    expect((await vote(w, w.mine.id, { reason: 'meh' })).body).toMatchObject({ code: 'invalid' });
    expect((await vote(w, 'nope!', { reason: 'up' })).status).toBe(404);
    const other = await w.fleet.brainFor({ personId: w.dana.person.id }).createMemory({ kind: 'personal', ownerId: w.dana.person.id, projectId: null, content: text('danas', 'user'), author: AGENT }, NOW);
    expect((await vote(w, other.id, { reason: 'up' })).status).toBe(404);
    expect((await flag(w, other.id)).status).toBe(404);
    expect((await flag(w, w.mine.id)).body).toEqual({ ok: true, state: 'flagged' });
  });
});
