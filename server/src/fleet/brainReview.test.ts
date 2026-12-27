// The reviewer a project member runs by hand, over HTTP (#1407, SPEC 13.6, 13.7, 13.9 and 13.11, DECISIONS 82): the Reviewer switch, a run bound to one session, the queue and the proposals an agent makes, and what the starter's
// approval does. Nothing a run proposes changes anything until it is approved, and a person reads and decides only the proposals of their own runs.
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
import { BRAIN } from '../storage/features.js';
import { RELEASE_LINES } from './releaseLines.js';
import { createLogger } from '../logging/logger.js';
import type { BrainContentIn } from '../storage/brainRows.js';
import { REVIEW_KEEP_DAYS, REVIEW_RUN_MS, ReviewError } from '../storage/brainReviewRows.js';
import { sweepBrainMemory } from './sweeper.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const H = { 'X-Podium-Respond': '1' };
const WEB = '/api/fleet/respond/brain';
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'project', name, description: `about ${name}`, body: `the body of ${name}`, tags: [], resources: [], ...over });
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;

/**
 * Crew has the project `shop`: Ed is its maintainer, Dana and Mara are members. Rita is an Admin and a member, Root an Admin in no group and Eve is in none. Dana's session s2 and Mara's s4 are in `shop`, Dana's s5 is in no
 * project, each of a reporter set to Read and write; Ed's s1 is too. Dana's Reviewer switch is off until a test turns it on.
 */
async function setup() {
  let now = NOW;
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => now, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), logger: createLogger({ format: 'json', level: 'debug', write: () => {} }), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id]);
  const mara = await people.createPerson('Mara', [crew.id]);
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const root = await people.createPerson('Root', [admins.id]);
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
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), mara: await signIn('Mara', mara.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), eve: await signIn('Eve', eve.token) };
  const report = async (sid: string, repo: string | null, who: { name: string; token: string; machine: string }) => {
    const r = fixtureReport();
    r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: 'memory' };
    if (repo) r.session.originRepo = repo;
    else delete r.session.originRepo;
    r.userName = who.name;
    r.reporter = { ...r.reporter, version: CURRENT };
    r.machine = { name: who.machine, id: `${who.machine}-0000001`, os: 'macOS 27.0.1' };
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', who.token).send(r)).status).toBe(200);
  };
  const at = { ed: { name: 'Ed', token: ed.token, machine: 'ed-mbp' }, dana: { name: 'Dana', token: dana.token, machine: 'dana-mbp' }, mara: { name: 'Mara', token: mara.token, machine: 'mara-mbp' } };
  await report('s1', 'shop', at.ed);
  await report('s2', 'shop', at.dana);
  await report('s4', 'shop', at.mara);
  await report('s5', null, at.dana);
  const keyOf = async (personId: number) => (await fleet.peers.reporters.ofOwner(personId))[0]!.key;
  for (const [who, p] of [['ed', ed], ['dana', dana], ['mara', mara]] as const) {
    expect((await as[who].put(`${WEB}/access/${encodeURIComponent(await keyOf(p.person.id))}`).set(H).send({ mode: 'memory', access: 'readwrite' })).status).toBe(200);
  }
  await fleet.brainSearch.start();

  const url = (sid: string, path: string) => `/api/fleet/sessions/${sid}/brain/${path}`;
  const agent = (token: string, sid: string) => ({
    get: (path: string) => request(app).get(url(sid, path)).set('X-Podium-Token', token),
    post: (path: string, body: unknown = {}) => request(app).post(url(sid, path)).set('X-Podium-Token', token).send(body as object),
    delete: (path: string) => request(app).delete(url(sid, path)).set('X-Podium-Token', token),
  });
  const agents = { dana: agent(dana.token, 's2'), mara: agent(mara.token, 's4'), ed: agent(ed.token, 's1'), danaElsewhere: agent(dana.token, 's5') };
  const shared = (name: string, over: Partial<BrainContentIn> = {}, t = now) => storage.brain.createMemory({ kind: 'project', projectId: shop.id, content: text(name, over), author: AGENT }, t);
  const mine = (personId: number, name: string, t = now) => storage.brain.createMemory({ kind: 'personal', ownerId: personId, projectId: shop.id, content: text(name, { type: 'feedback' }), author: AGENT }, t);
  const settings = (who: keyof typeof as, reviewer: unknown) => as[who].put(`${WEB}/settings`).set(H).send({ reviewer });
  const start = (who: keyof typeof as, sessionId = 's2', projectId = shop.id) => as[who].post(`${WEB}/review/runs`).set(H).send({ projectId, sessionId });
  const propose = (a: ReturnType<typeof agent>, body: unknown) => a.post('review/proposals', body);
  const decide = (who: keyof typeof as, id: string, body: unknown) => as[who].post(`${WEB}/review/proposals/${id}`).set(H).send(body as object);
  /** Dana's Reviewer on and a run for her session s2: the usual start. */
  const running = async () => {
    expect((await settings('dana', true)).status).toBe(200);
    const out = await start('dana');
    expect(out.status).toBe(201);
    return out.body.run as { id: string };
  };
  return { app, storage, fleet, people, crew, as, ed, dana, mara, rita, root, eve, shop, agents, keyOf, shared, mine, settings, start, propose, decide, running, tick: (ms: number) => (now += ms), now: () => now };
}
type W = Awaited<ReturnType<typeof setup>>;

/** A memory's text as the store holds it now. */
const bodyOf = async (w: W, id: string): Promise<string | undefined> => (await w.storage.brain.memoryView(id))?.current?.content.body;

describe('the Reviewer switch', () => {
  it('is off until a person turns it on, is their own, and is refused to the admin secret', async () => {
    const w = await setup();
    const was = await w.as.dana.get(`${WEB}/settings`);
    expect(was.status).toBe(200);
    expect(was.headers['cache-control']).toBe('no-store');
    expect(was.body).toEqual({ ok: true, reviewer: false, brainOn: true });
    expect((await w.settings('dana', true)).body).toMatchObject({ ok: true, reviewer: true, ended: 0, brainOn: true });
    expect((await w.as.dana.get(`${WEB}/settings`)).body.reviewer).toBe(true);
    expect((await w.as.mara.get(`${WEB}/settings`)).body.reviewer).toBe(false);
    expect((await w.settings('dana', 'yes')).status).toBe(400);
    const secret = await request(w.app).get(`${WEB}/settings`).set('X-Podium-Token', SECRET);
    expect(secret.status).toBe(401);
    expect((await request(w.app).get(`${WEB}/settings`)).status).toBe(401);
  });

  it('is refused for a run while it is off, and turning it off ends the open runs at once', async () => {
    const w = await setup();
    expect(await w.start('dana')).toMatchObject({ status: 403, body: { ok: false, code: 'reviewer-off' } });
    const run = await w.running();
    expect((await w.settings('dana', false)).body).toMatchObject({ reviewer: false, ended: 1 });
    const runs = (await w.as.dana.get(`${WEB}/review/runs`)).body.runs as { id: string; open: boolean; endedHow: string | null }[];
    expect(runs.map((r) => [r.id, r.open, r.endedHow])).toEqual([[run.id, false, 'off']]);
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'no-run' } });
  });

  it('ends a run at the next call when it is turned off behind the run, and says why', async () => {
    const w = await setup();
    await w.running();
    // The person turns it off in the store (another door), so the run is still open until the agent's next call.
    await w.storage.brainReview.setReviewer(w.dana.person.id, false, w.now());
    const out = await w.agents.dana.get('review/queue');
    expect(out).toMatchObject({ status: 403, body: { code: 'no-run' } });
    expect(out.body.error).toContain('This run ended: the Reviewer was switched off. Turn it on in the console');
    expect((await w.storage.brainReview.runOfSession('s2', w.now()))).toBeUndefined();
  });
});

describe('the refusal after a run ended (#1686)', () => {
  const words = async (w: W): Promise<string> => {
    const out = await w.agents.dana.get('review/queue');
    expect(out).toMatchObject({ status: 403, body: { ok: false, code: 'no-run' } });
    return out.body.error as string;
  };

  it('says the Reviewer was switched off, on every later call', async () => {
    const w = await setup();
    await w.running();
    await w.settings('dana', false);
    expect(await words(w)).toMatch(/^This run ended: the Reviewer was switched off\./);
    expect(await words(w)).toMatch(/^This run ended: the Reviewer was switched off\./);
  });

  it('says so too when the switch went off behind the run', async () => {
    const w = await setup();
    await w.running();
    await w.storage.brainReview.setReviewer(w.dana.person.id, false, w.now());
    expect(await words(w)).toMatch(/^This run ended: the Reviewer was switched off\./);
  });

  it('says the person ended it', async () => {
    const w = await setup();
    const run = await w.running();
    expect((await w.as.dana.delete(`${WEB}/review/runs/${run.id}`).set(H)).status).toBe(200);
    expect(await words(w)).toBe('This run ended: the person who started it ended it.');
  });

  it('says it timed out', async () => {
    const w = await setup();
    await w.running();
    w.tick(REVIEW_RUN_MS);
    expect(await words(w)).toBe('This run ended: it timed out after 2 hours.');
  });

  it('says it made its 200 proposals', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const run = await w.running();
    for (let i = 0; i < 200; i++) await w.storage.brainReview.propose({ runId: run.id, memoryId: m.id, memoryKind: 'project', memoryName: 'deploys', baseVersion: m.versionId!, change: 'delete', reason: `r${i}` }, w.now());
    expect(await words(w)).toBe('This run ended: it made its 200 proposals.');
  }, 60_000);

  it('says the reviewer ended it', async () => {
    const w = await setup();
    await w.running();
    await w.agents.dana.delete('review/run');
    expect(await words(w)).toBe('This run ended: the reviewer said it was done.');
  });

  it('says brain access was switched off when the reporter was set to Read, not the Reviewer switch', async () => {
    const w = await setup();
    await w.running();
    const key = await w.keyOf(w.dana.person.id);
    w.tick(1);
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'read' });
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'read-only' } });
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'readwrite' });
    expect(await words(w)).toBe('This run ended: the brain, or this reporter’s access to it, was switched off.');
  });

  it('says the person who started it left the project', async () => {
    const w = await setup();
    await w.running();
    await w.storage.people.removeFromGroup(w.dana.person.id, w.crew.id);
    await words(w);
    expect(await words(w)).toBe('This run ended: the person who started it is no longer a member of its project.');
  });

  it('keeps its own words for a session that never had a run', async () => {
    const w = await setup();
    expect(await words(w)).toMatch(/^There is no review run for this session\./);
    await w.running();
    expect(await w.agents.danaElsewhere.get('review/queue')).toMatchObject({ body: { error: expect.stringMatching(/^There is no review run for this session\./) } });
  });
});

describe('starting a run', () => {
  it('shows the live sessions of the person in the project that can do it, what a run may read, and how much there is', async () => {
    const w = await setup();
    await w.shared('deploys');
    await w.mine(w.dana.person.id, 'mine one');
    await w.mine(w.mara.person.id, "Mara's own");
    await w.settings('dana', true);
    const out = await w.as.dana.get(`${WEB}/projects/${w.shop.id}/review`);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({
      ok: true, project: { id: w.shop.id, name: 'shop' }, reviewer: true, brainOn: true, run: null, sessions: [{ id: 's2', name: 's2', eligible: true, why: null }],
      estimate: { project: 1, own: 1, total: 2, reads: 2, tokens: 0 }, limits: { memories: 500, proposals: 200, minutes: 120 },
    });
    // A person who is not a member reads none of it, and an Admin who is not a member is no exception.
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}/review`)).body).toMatchObject({ ok: false, code: 'not-a-member' });
    expect((await w.as.root.get(`${WEB}/projects/${w.shop.id}/review`)).body).toMatchObject({ ok: false, code: 'not-a-member' });
  });

  it('estimates the input tokens from the bodies the person may read, to the nearest thousand, never from another person\'s own (#1727)', async () => {
    const w = await setup();
    const tokens = async (who: 'dana' | 'ed') => (await w.as[who].get(`${WEB}/projects/${w.shop.id}/review`)).body.estimate.tokens;
    expect(await tokens('dana')).toBe(0);
    await w.shared('long', { body: 'é'.repeat(5_000) });
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.dana.person.id, projectId: w.shop.id, content: text('own', { type: 'feedback', body: 'x'.repeat(1_100) }), author: AGENT }, w.now());
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.mara.person.id, projectId: w.shop.id, content: text('theirs', { type: 'feedback', body: 'x'.repeat(9_000) }), author: AGENT }, w.now());
    const hidden = await w.shared('hidden', { body: 'x'.repeat(8_000) });
    for (const p of [w.mara.person.id, w.rita.person.id, w.dana.person.id]) await w.storage.brain.flag(hidden.id, p, w.now());
    // 6,100 characters are 1,525 tokens, so 2,000; the maintainer also reads the hidden one, and not Dana's or Mara's own: 13,000 characters.
    expect(await tokens('dana')).toBe(2_000);
    expect(await tokens('ed')).toBe(3_000);
  });

  it('scales the estimate to the 500 memories a run reads (#1727)', async () => {
    const w = await setup();
    for (let i = 0; i < 501; i++) await w.shared(`m${i}`, { body: 'x'.repeat(4_000) });
    const out = await w.as.dana.get(`${WEB}/projects/${w.shop.id}/review`);
    expect(out.body.estimate).toMatchObject({ total: 501, reads: 500, tokens: 500_000 });
  }, 60_000);

  it('makes a run bound to one live session of the starter and says how it was made, and one session has one run', async () => {
    const w = await setup();
    await w.settings('dana', true);
    const out = await w.start('dana');
    expect(out.status).toBe(201);
    expect(out.body.run).toMatchObject({ projectId: w.shop.id, project: 'shop', sessionId: 's2', session: 's2', live: true, open: true, startedAt: w.now(), expiresAt: w.now() + REVIEW_RUN_MS, endedAt: null, agent: null, reads: 0, proposals: 0, limits: { memories: 500, proposals: 200, minutes: 120 } });
    expect((await w.start('dana'))).toMatchObject({ status: 409, body: { code: 'already-running' } });
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}/review`)).body.run).toMatchObject({ id: out.body.run.id });
  });

  it('refuses a person who is not a member, a session that is not theirs or not live or not in the project, a reporter at Read, the brain off and an Admin who is not a member', async () => {
    const w = await setup();
    await w.settings('dana', true);
    await w.settings('eve', true);
    await w.settings('root', true);
    expect(await w.start('eve')).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    expect(await w.start('root')).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    // Mara's session is not Dana's, and neither is one that is not there.
    expect(await w.start('dana', 's4')).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect(await w.start('dana', 'nope')).toMatchObject({ status: 404, body: { code: 'not-found' } });
    // Dana's s5 is in no project.
    expect(await w.start('dana', 's5')).toMatchObject({ status: 422, body: { code: 'no-project' } });
    expect((await w.as.dana.post(`${WEB}/review/runs`).set(H).send({ projectId: 'x', sessionId: 's2' })).status).toBe(400);
    expect((await w.as.dana.post(`${WEB}/review/runs`).set(H).send({ projectId: w.shop.id })).status).toBe(400);
    expect((await w.as.dana.post(`${WEB}/review/runs`).set(H).send('x')).status).toBe(400);
    // The reporter at Read.
    const key = await w.keyOf(w.dana.person.id);
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'read' });
    expect(await w.start('dana')).toMatchObject({ status: 403, body: { code: 'read-only' } });
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}/review`)).body.sessions).toMatchObject([{ id: 's2', eligible: false }]);
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'readwrite' });
    // The brain off, by the reporter's mode and by the Admin's flag.
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ on: false });
    expect(await w.start('dana')).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ on: true });
    await w.fleet.features.setFeature(BRAIN, false);
    expect(await w.start('dana')).toMatchObject({ status: 403, body: { code: 'brain-off' } });
  });

  it('is ended by its starter and by no one else, and only an open run needs ending', async () => {
    const w = await setup();
    const run = await w.running();
    expect((await w.as.mara.delete(`${WEB}/review/runs/${run.id}`).set(H)).status).toBe(404);
    expect((await w.as.root.delete(`${WEB}/review/runs/${run.id}`).set(H)).status).toBe(404);
    const ended = await w.as.dana.delete(`${WEB}/review/runs/${run.id}`).set(H);
    expect(ended.body.run).toMatchObject({ id: run.id, open: false, endedHow: 'starter', endedAt: w.now() });
    expect((await w.as.dana.delete(`${WEB}/review/runs/${run.id}`).set(H)).body.run).toMatchObject({ endedHow: 'starter' });
    expect((await w.as.dana.get(`${WEB}/review/runs?projectId=${w.shop.id}`)).body.runs).toHaveLength(1);
    expect((await w.as.dana.get(`${WEB}/review/runs?projectId=0`)).status).toBe(400);
    expect((await w.as.mara.get(`${WEB}/review/runs`)).body.runs).toEqual([]);
  });
});

describe('the review calls of an agent', () => {
  it('answer no-run to every session but the one the run is bound to, and until a run is started', async () => {
    const w = await setup();
    await w.shared('deploys');
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { ok: false, code: 'no-run' } });
    await w.running();
    expect((await w.agents.dana.get('review/queue')).status).toBe(200);
    // Another session of the same person (in no project), another person's, and the maintainer's.
    for (const other of [w.agents.danaElsewhere, w.agents.mara, w.agents.ed]) {
      expect(await other.get('review/queue')).toMatchObject({ status: 403, body: { code: 'no-run' } });
      expect(await propose(other, { memoryId: 'x', version: 'y', change: 'delete', reason: 'z' })).toMatchObject({ status: 403, body: { code: 'no-run' } });
      expect(await other.delete('review/run')).toMatchObject({ status: 403, body: { code: 'no-run' } });
    }
  });

  it('end the run when the reporter goes to Read or the brain goes off, at the next call, and when the session ends', async () => {
    const w = await setup();
    const key = await w.keyOf(w.dana.person.id);
    await w.running();
    w.tick(1);
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'read' });
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'read-only' } });
    expect((await w.as.dana.get(`${WEB}/review/runs`)).body.runs[0]).toMatchObject({ open: false, endedHow: 'off' });
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'readwrite' });
    // A new run, then the Admin turns the brain off.
    w.tick(1);
    expect((await w.start('dana')).status).toBe(201);
    await w.fleet.features.setFeature(BRAIN, false);
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    expect((await w.as.dana.get(`${WEB}/review/runs`)).body.runs.map((r: { endedHow: string }) => r.endedHow)).toEqual(['off', 'off']);
    await w.fleet.features.setFeature(BRAIN, true);
    // A run ends with its session.
    w.tick(1);
    expect((await w.start('dana')).status).toBe(201);
    await w.fleet.deleteSession('s2');
    expect((await w.storage.brainReview.runsOf(w.dana.person.id, w.now())).map((r) => r.endedHow)).toEqual(['session', 'off', 'off']);
  });

  it('end the run after two hours, and an expired run answers no-run', async () => {
    const w = await setup();
    await w.running();
    w.tick(REVIEW_RUN_MS - 1);
    expect((await w.agents.dana.get('review/queue')).status).toBe(200);
    w.tick(1);
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'no-run' } });
    expect((await w.as.dana.get(`${WEB}/review/runs`)).body.runs[0]).toMatchObject({ open: false, endedHow: 'time' });
    // Another run may be started in its place.
    expect((await w.start('dana')).status).toBe(201);
  });

  it('end the run when its starter has left the project, and the reviewer ends it with DELETE', async () => {
    const w = await setup();
    await w.running();
    await w.storage.people.removeFromGroup(w.dana.person.id, w.crew.id);
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'no-run' } });
    expect((await w.as.dana.get(`${WEB}/review/runs`)).body.runs[0]).toMatchObject({ open: false, endedHow: 'left' });
    await w.storage.people.addToGroup(w.dana.person.id, w.crew.id);
    await w.start('dana');
    const end = await w.agents.dana.delete('review/run');
    expect(end.status).toBe(200);
    expect(end.body.run).toMatchObject({ open: false, endedHow: 'reviewer', agent: { name: 's2' } });
    expect(await w.agents.dana.get('review/queue')).toMatchObject({ status: 403, body: { code: 'no-run' } });
  });
});

/** A proposal, one millisecond after the last, so that the order of a list is the order they were made in. */
let clock: (() => void) | null = null;
const propose = (a: { post: (p: string, b?: unknown) => request.Test }, body: unknown) => {
  clock?.();
  return a.post('review/proposals', body);
};

describe('podium_brain_review_queue', () => {
  it('lists the project\'s memories and the starter\'s own of the project, never another person\'s, with the reason each is queued, oldest first', async () => {
    const w = await setup();
    const old = w.now() - 200 * DAY;
    const unchecked = await w.shared('long ago', {}, old);
    const flagged = await w.shared('doubtful', {}, old + 1);
    await w.storage.brain.flag(flagged.id, w.mara.person.id, old + 2);
    const down = await w.shared('wrong now', {}, old + 3);
    await w.storage.brain.castVote({ memoryId: down.id, personId: w.mara.person.id, agent: null, reason: 'wrong' }, w.now());
    const fresh = await w.shared('young');
    const own = await w.mine(w.dana.person.id, 'my note', old + 4);
    await w.mine(w.mara.person.id, "Mara's note", old + 5);
    // Not a reason: used enough that nothing is wrong with it, and checked yesterday.
    const fine = await w.shared('fine', {}, old + 6);
    await w.storage.brain.markChecked(fine.id, { kind: 'person', id: '1', name: 'x' }, w.now() - DAY);
    await w.running();
    const out = await w.agents.dana.get('review/queue');
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body.items.map((i: { name: string; reasons: string[] }) => [i.name, i.reasons])).toEqual([
      ['long ago', ['not-checked']], ['doubtful', ['flagged', 'not-checked']], ['wrong now', ['downvoted', 'not-checked']], ['my note', ['not-checked']], ['young', ['new']],
    ]);
    expect(out.body.items[0]).toMatchObject({ memoryId: unchecked.id, kind: 'project', type: 'project', description: 'about long ago', version: unchecked.versionId, flagged: false, lastReviewed: null });
    expect(out.body.items.find((i: { memoryId: string }) => i.memoryId === flagged.id)).toMatchObject({ flagged: true });
    expect(out.body.items.find((i: { memoryId: string }) => i.memoryId === own.id)).toMatchObject({ kind: 'personal' });
    expect(JSON.stringify(out.body)).not.toContain("Mara's");
    expect(JSON.stringify(out.body)).not.toContain('the body of');
    expect(out.body).toMatchObject({ done: false, left: { memories: 495, proposals: 200 }, expiresAt: w.now() + REVIEW_RUN_MS });
    expect(fresh.id).toBeDefined();
    // Each memory is shown once to a run, and counted.
    const again = await w.agents.dana.get('review/queue');
    expect(again.body).toMatchObject({ items: [], done: true, left: { memories: 495 } });
    expect((await w.storage.brainReview.getRun((await w.storage.brainReview.runOfSession('s2', w.now()))!.id, w.now()))?.reads).toBe(5);
  });

  it('queues duplicates and a memory a heavier one supersedes, puts what no run has seen first, and pages by limit', async () => {
    const w = await setup();
    const t = w.now() - 30 * DAY;
    const a = await w.shared('same name', {}, t);
    const b = await w.shared('Same Name ', {}, t + 1);
    const old = await w.shared('old way', {}, t + 2);
    const heavy = await w.shared('new way', {}, t + 3);
    await w.storage.brain.addEdge({ kind: 'supersedes', fromId: heavy.id, toId: old.id, by: AGENT }, t + 4);
    await w.storage.brain.castVote({ memoryId: heavy.id, personId: w.mara.person.id, agent: null, reason: 'up' }, w.now());
    await w.running();
    // A first run is shown the two duplicates and the superseded one; "new way" has no reason (it is older than a week and has no flag).
    const first = await w.agents.dana.get('review/queue?limit=2');
    expect(first.body.items.map((i: { name: string }) => i.name)).toEqual(['same name', 'Same Name']);
    expect(first.body.items[0].reasons).toEqual(['duplicate']);
    const rest = await w.agents.dana.get('review/queue?limit=50');
    expect(rest.body.items.map((i: { name: string; reasons: string[] }) => [i.name, i.reasons])).toEqual([['old way', ['superseded']]]);
    expect(a.id).not.toBe(b.id);
    // A second run is shown what the first was not first (nothing: all were read), then in the order of when each was last shown.
    await w.agents.dana.delete('review/run');
    w.tick(1000);
    await w.start('dana');
    const second = await w.agents.dana.get('review/queue');
    expect(second.body.items.map((i: { name: string; lastReviewed: number | null }) => [i.name, i.lastReviewed !== null])).toEqual([['same name', true], ['Same Name', true], ['old way', true]]);
    expect(await w.agents.dana.get('review/queue?limit=0')).toMatchObject({ status: 200 });
  });

  it('shows a run at most 500 memories, and then says it is done', async () => {
    const w = await setup();
    for (let i = 0; i < 503; i++) await w.shared(`m${i}`);
    await w.running();
    let seen = 0;
    for (let page = 0; page < 12; page++) {
      const out = await w.agents.dana.get('review/queue?limit=50');
      seen += out.body.items.length;
      if (out.body.done) {
        expect(out.body.left.memories).toBe(0);
        break;
      }
    }
    expect(seen).toBe(500);
    expect((await w.agents.dana.get('review/queue')).body).toMatchObject({ items: [], done: true });
  }, 60_000);
});

describe('podium_brain_review_propose', () => {
  afterEach(() => {
    clock = null;
  });

  it('records a proposal about a personal memory that changes nothing, in every kind, and shows it to its starter only', async () => {
    const w = await setup();
    clock = () => w.tick(1);
    const m = await w.shared('deploys');
    const mine = await w.mine(w.dana.person.id, 'my note');
    const old = await w.mine(w.dana.person.id, 'old way');
    const newer = await w.mine(w.dana.person.id, 'new way');
    const doomed = await w.mine(w.dana.person.id, 'wrong');
    const run = await w.running();
    const ok = await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'flag', reason: 'looks wrong', note: 'the build uses spaces' });
    expect(ok.status).toBe(201);
    expect(ok.body.proposal).toMatchObject({ runId: run.id, projectId: w.shop.id, memoryId: m.id, name: 'deploys', kind: 'project', starter: { id: w.dana.person.id, name: 'Dana' }, change: 'flag', reason: 'looks wrong', note: 'the build uses spaces', state: 'open', stale: false, requestId: null, agent: { name: 's2' } });
    expect(ok.body.run).toEqual({ open: true, endedHow: null, left: { proposals: 199 } });
    const edit = await propose(w.agents.dana, { memoryId: mine.id, version: mine.versionId, change: 'edit', reason: 'clearer', body: 'the NEW body' });
    const merge = await propose(w.agents.dana, { memoryId: old.id, version: old.versionId, change: 'merge', reason: 'the same', target: newer.id });
    const del = await propose(w.agents.dana, { memoryId: doomed.id, version: doomed.versionId, change: 'delete', reason: 'not true any more' });
    for (const out of [edit, merge, del]) expect(out).toMatchObject({ status: 201, body: { proposal: { kind: 'personal', state: 'open', requestId: null } } });
    // Nothing changed: the memories are as they were, and the log holds the four proposals.
    expect(await bodyOf(w, mine.id)).toBe('the body of my note');
    expect((await w.storage.brain.memoryView(doomed.id))!.state).toBe('active');
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
    expect(await w.storage.brain.edgesOf(old.id)).toEqual([]);
    const listed = await w.as.dana.get(`${WEB}/review/proposals`);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ ok: true, total: 4, page: 1, pageSize: 25, counts: { open: 4, decided: 0 } });
    expect(listed.body.rows.map((r: { change: string }) => r.change)).toEqual(['delete', 'merge', 'edit', 'flag']);
    expect(JSON.stringify(listed.body)).not.toContain('the NEW body');
    // The detail has the proposed text and the memory as it is now. Anyone else, an Admin and a maintainer included, finds none of a personal memory's.
    const detail = await w.as.dana.get(`${WEB}/review/proposals/${edit.body.proposal.id}`);
    expect(detail.body).toMatchObject({ ok: true, proposal: { change: 'edit' }, proposed: { body: 'the NEW body', name: 'my note' }, current: { version: mine.versionId, content: { body: 'the body of my note' } }, target: null });
    expect((await w.as.dana.get(`${WEB}/review/proposals/${merge.body.proposal.id}`)).body.target).toEqual({ id: newer.id, name: 'new way' });
    for (const who of ['mara', 'ed', 'root', 'rita', 'eve'] as const) {
      expect((await w.as[who].get(`${WEB}/review/proposals/${edit.body.proposal.id}`)).status).toBe(404);
      expect((await w.as[who].get(`${WEB}/review/proposals`)).body.rows ?? []).toEqual([]);
      expect((await decideAs(w, who, edit.body.proposal.id, { outcome: 'approve' })).status).toBe(404);
    }
    const secret = await request(w.app).get(`${WEB}/review/proposals`).set('X-Podium-Token', SECRET);
    expect(secret.status).toBe(401);
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=nope`)).status).toBe(400);
    expect((await w.as.dana.get(`${WEB}/review/proposals?runId=no`)).status).toBe(400);
    expect((await w.as.dana.get(`${WEB}/review/proposals?projectId=0`)).status).toBe(400);
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=decided`)).body.total).toBe(0);
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=all&runId=${run.id}&projectId=${w.shop.id}&pageSize=50`)).body.total).toBe(4);
    expect((await w.as.dana.get(`${WEB}/review/proposals/not-an-id`)).status).toBe(404);
  });

  it('makes an edit, a delete and a merge of a project memory a request to its maintainers at once, which the maintainers decide', async () => {
    const w = await setup();
    clock = () => w.tick(1);
    const m = await w.shared('deploys');
    const old = await w.shared('old way');
    const gone = await w.shared('doomed');
    const newer = await w.shared('new way');
    const run = await w.running();
    const make = async (mem: { id: string; versionId: string | null }, body: Record<string, unknown>) => (await propose(w.agents.dana, { memoryId: mem.id, version: mem.versionId, reason: 'because it is stale', ...body })).body;
    const edit = await make(m, { change: 'edit', body: 'the NEW body' });
    const del = await make(gone, { change: 'delete' });
    const merge = await make(old, { change: 'merge', target: newer.id });
    for (const out of [edit, del, merge]) expect(out).toMatchObject({ ok: true, proposal: { kind: 'project', state: 'requested', requestId: expect.any(String), stale: false }, run: { open: true } });
    // The memories are unchanged; each request waits for the maintainers, with where it came from, from the starter.
    expect(await bodyOf(w, m.id)).toBe('the body of deploys');
    const request1 = (await w.storage.brain.getRequest(edit.proposal.requestId, { withContent: true }))!;
    expect(request1).toMatchObject({ action: 'update', memoryId: m.id, projectId: w.shop.id, requesterName: 'Dana', state: 'open', baseVersion: m.versionId, requestReason: `From review run ${run.id.slice(0, 8)}: because it is stale` });
    expect(request1.content?.body).toBe('the NEW body');
    expect(await w.storage.brain.getRequest(del.proposal.requestId)).toMatchObject({ action: 'remove', memoryId: gone.id });
    expect(await w.storage.brain.getRequest(merge.proposal.requestId)).toMatchObject({ action: 'link', memoryId: newer.id, targetMemory: old.id, linkKind: 'supersedes' });
    // The starter has nothing to approve: it is in their list as decided, and a second decision is refused.
    expect((await w.as.dana.get(`${WEB}/review/proposals`)).body).toMatchObject({ total: 0, counts: { open: 0, decided: 3 } });
    expect(await w.decide('dana', edit.proposal.id, { outcome: 'approve' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await w.decide('ed', edit.proposal.id, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    // A maintainer decides the request as any request.
    expect((await w.as.ed.post(`${WEB}/requests/${edit.proposal.requestId}/decide`).set(H).send({ outcome: 'approve' })).status).toBe(200);
    expect(await bodyOf(w, m.id)).toBe('the NEW body');
    expect((await w.as.ed.post(`${WEB}/requests/${merge.proposal.requestId}/decide`).set(H).send({ outcome: 'approve' })).status).toBe(200);
    expect((await w.storage.brain.edgesOf(old.id)).map((e) => [e.kind, e.fromId, e.toId])).toEqual([['supersedes', newer.id, old.id]]);
    // A request whose memory moved before it was decided is stale in the request's own way.
    await w.storage.brain.saveMemory(gone.id, { version: gone.versionId!, content: text('doomed', { body: 'moved on' }), author: AGENT }, w.now());
    expect(await w.as.ed.post(`${WEB}/requests/${del.proposal.requestId}/decide`).set(H).send({ outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'stale-request' } });
    expect((await w.storage.brain.memoryView(gone.id))!.state).toBe('active');
    // A memory that moved before the proposal was made is refused at once.
    expect(await propose(w.agents.dana, { memoryId: gone.id, version: gone.versionId, change: 'delete', reason: 'late' })).toMatchObject({ status: 409, body: { code: 'version-mismatch' } });
    expect((await w.storage.brain.requestsFor(gone.id)).length).toBe(1);
  });

  it('ends the proposal as stale when its request cannot be made, and says why', async () => {
    const w = await setup();
    const one = await w.shared('one');
    const two = await w.shared('two');
    await w.storage.brain.setBrainLimits({ openRequestsPerPerson: 1 }, w.now());
    await w.running();
    expect((await propose(w.agents.dana, { memoryId: one.id, version: one.versionId, change: 'delete', reason: 'x' })).status).toBe(201);
    const out = await propose(w.agents.dana, { memoryId: two.id, version: two.versionId, change: 'delete', reason: 'y' });
    expect(out).toMatchObject({ status: 422, body: { ok: false, code: 'over-limit' } });
    const rows = (await w.as.dana.get(`${WEB}/review/proposals?state=all`)).body.rows as { memoryId: string; state: string }[];
    expect(rows.map((r) => [r.memoryId === two.id, r.state]).sort()).toEqual([[false, 'requested'], [true, 'stale']]);
    expect((await w.storage.brain.requestsFor(two.id))).toEqual([]);
  });

  it('refuses a memory the run may not read, another person\'s personal one included, and one that is not there', async () => {
    const w = await setup();
    const maras = await w.mine(w.mara.person.id, "Mara's note");
    const m = await w.shared('deploys');
    const gone = await w.shared('gone');
    await w.storage.brain.trashMemory(gone.id, { kind: 'person', id: '1', name: 'x' }, w.now());
    const elsewhere = await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.dana.person.id, projectId: null, content: text('global', { type: 'user' }), author: AGENT }, w.now());
    await w.running();
    for (const bad of [maras, gone, elsewhere]) expect(await propose(w.agents.dana, { memoryId: bad.id, version: bad.versionId, change: 'delete', reason: 'x' })).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect(await propose(w.agents.dana, { memoryId: '00000000-0000-4000-8000-000000000000', version: 'v', change: 'delete', reason: 'x' })).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect(await propose(w.agents.dana, { memoryId: 'nope', version: 'v', change: 'delete', reason: 'x' })).toMatchObject({ status: 404 });
    // A merge into another person's memory is no merge.
    expect(await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'merge', reason: 'x', target: maras.id })).toMatchObject({ status: 404 });
    // Flags that hide a project memory from the members hide it from the run too.
    const hidden = await w.shared('hidden one');
    for (const p of [w.mara.person.id, w.rita.person.id, w.ed.person.id]) await w.storage.brain.flag(hidden.id, p, w.now());
    expect(await propose(w.agents.dana, { memoryId: hidden.id, version: hidden.versionId, change: 'delete', reason: 'x' })).toMatchObject({ status: 404 });
    // And the queue shows the run none of the four: not another person's personal memory, not a trashed one, not one hidden by flags.
    const queued = await w.agents.dana.get('review/queue');
    const names = (queued.body.items as { name: string }[]).map((i) => i.name);
    for (const bad of [maras, gone, hidden]) expect(queued.body.items.some((i: { memoryId: string }) => i.memoryId === bad.id)).toBe(false);
    expect(names).not.toContain('hidden one');
  });

  it('checks the words and the text of a proposal, as a save is checked, and the version it names', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const other = await w.shared('releases');
    await w.running();
    const base = { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'out of date' };
    const bad = async (over: Record<string, unknown>, status: number, code: string) => expect(await propose(w.agents.dana, { ...base, ...over })).toMatchObject({ status, body: { ok: false, code } });
    await bad({ change: 'rewrite' }, 400, 'invalid');
    await bad({ version: undefined }, 400, 'invalid');
    await bad({ reason: '' }, 400, 'invalid');
    await bad({ reason: 'x'.repeat(201) }, 400, 'invalid');
    await bad({ note: 'a note' }, 400, 'invalid');
    await bad({ change: 'flag', note: 'x'.repeat(1001) }, 400, 'invalid');
    await bad({ reason: `the key is ${KEY}` }, 422, 'secret-found');
    await bad({ change: 'flag', note: `the key is ${KEY}` }, 422, 'secret-found');
    await bad({ change: 'edit', body: `the key is ${KEY}` }, 422, 'secret-found');
    await bad({ change: 'edit', type: 'nope' }, 400, 'invalid');
    await bad({ change: 'merge' }, 400, 'invalid');
    await bad({ change: 'merge', target: m.id }, 400, 'invalid');
    await bad({ change: 'merge', target: 5 }, 400, 'invalid');
    await bad({ version: 'an-older-one' }, 409, 'version-mismatch');
    expect((await w.as.dana.get(`${WEB}/review/proposals`)).body.total).toBe(0);
    expect((await propose(w.agents.dana, [1])).status).toBe(400);
    expect(other.id).toBeDefined();
  });

  it('ends the run with the 200th proposal, and the next call answers no-run', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const run = await w.running();
    for (let i = 0; i < 199; i++) await w.storage.brainReview.propose({ runId: run.id, memoryId: m.id, memoryKind: 'project', memoryName: 'deploys', baseVersion: m.versionId!, change: 'delete', reason: `r${i}` }, w.now());
    const last = await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'the last' });
    expect(last.status).toBe(201);
    expect(last.body.run).toEqual({ open: false, endedHow: 'proposals', left: { proposals: 0 } });
    expect(await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'one more' })).toMatchObject({ status: 403, body: { code: 'no-run' } });
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=all&pageSize=100&page=2`)).body.rows).toHaveLength(100);
  }, 60_000);
});

const decideAs = (w: W, who: keyof W['as'], id: string, body: unknown) => w.decide(who, id, body);

describe("approving a proposal about the starter's own memory", () => {
  it('makes a new version that names the run and the approver, once', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    const run = await w.running();
    const p = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'edit', reason: 'clearer', body: 'the NEW body' })).body.proposal;
    const out = await w.decide('dana', p.id, { outcome: 'approve' });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, proposal: { id: p.id, state: 'approved', decidedAt: w.now() }, requestId: null, applied: { memoryId: m.id } });
    const now = (await w.storage.brain.memoryView(m.id))!;
    expect(now.current).toMatchObject({ parentId: m.versionId, authorKind: 'review', authorId: run.id, authorName: 's2', approvedBy: `person:${w.dana.person.id}`, content: { body: 'the NEW body', name: 'my note' } });
    expect(out.body.applied.version).toBe(now.versionId);
    // The memory's History names the review and its approver, as the board does (#1157).
    const versions = (await w.as.dana.get(`${WEB}/memories/${m.id}`)).body.versions as { id: string; label: string }[];
    expect(versions.find((v) => v.id === now.versionId)?.label).toBe('Edited by the review, approved by you');
    // The text the proposal held is gone with the decision, and it cannot be decided again.
    expect((await w.storage.brainReview.getProposal(p.id, { withContent: true }))?.content).toBeNull();
    expect(await w.decide('dana', p.id, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    expect(await w.decide('dana', p.id, { outcome: 'reject', reason: 'late' })).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=decided`)).body).toMatchObject({ total: 1, counts: { open: 0, decided: 1 } });
  });

  it('trashes the memory for a delete, links it for a merge and flags it for a flag', async () => {
    const w = await setup();
    const a = await w.mine(w.dana.person.id, 'old way');
    const b = await w.mine(w.dana.person.id, 'new way');
    const c = await w.mine(w.dana.person.id, 'doubtful');
    const d = await w.mine(w.dana.person.id, 'wrong');
    await w.running();
    const make = async (m: { id: string; versionId: string | null }, body: Record<string, unknown>) => (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, reason: 'because', ...body })).body.proposal.id as string;
    const del = await make(d, { change: 'delete' });
    const merge = await make(a, { change: 'merge', target: b.id });
    const flag = await make(c, { change: 'flag', note: 'the build uses spaces' });
    expect((await w.decide('dana', del, { outcome: 'approve' })).status).toBe(200);
    // Recently deleted says who: the review, with the reason it gave (#1679).
    expect(await w.storage.brain.memoryView(d.id)).toMatchObject({ state: 'trashed', trashedBy: expect.stringMatching(/^review:/), trashedByName: 's2', trashReason: 'because' });
    expect((await w.decide('dana', merge, { outcome: 'approve' })).status).toBe(200);
    expect((await w.storage.brain.edgesOf(a.id)).map((e) => [e.kind, e.fromId, e.toId])).toEqual([['supersedes', b.id, a.id]]);
    expect((await w.decide('dana', flag, { outcome: 'approve' })).status).toBe(200);
    expect((await w.storage.brain.memoryView(c.id))!.state).toBe('flagged');
    expect((await w.storage.brain.flaggers(c.id)).map((f) => [f.personName, f.reason])).toEqual([['Dana', 'because']]);
  });

  it('refuses an approval of a proposal against a version that changed, as stale, and the proposal is out of date', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const p = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'edit', reason: 'clearer', body: 'the NEW body' })).body.proposal;
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('my note', { type: 'feedback', body: 'moved on' }), author: AGENT }, w.now());
    const listed = (await w.as.dana.get(`${WEB}/review/proposals`)).body.rows[0];
    expect(listed).toMatchObject({ id: p.id, state: 'open', stale: true });
    const out = await w.decide('dana', p.id, { outcome: 'approve' });
    expect(out).toMatchObject({ status: 409, body: { ok: false, code: 'stale-proposal' } });
    expect(await bodyOf(w, m.id)).toBe('moved on');
    expect((await w.storage.brainReview.getProposal(p.id))!.state).toBe('stale');
    expect(await w.decide('dana', p.id, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'stale-proposal' } });
    // Rejecting needs words; with them, it ends.
    expect((await w.decide('dana', p.id, { outcome: 'reject' })).status).toBe(400);
    expect((await w.decide('dana', p.id, { outcome: 'reject', reason: `the key ${KEY}` })).status).toBe(422);
    expect(await w.decide('dana', p.id, { outcome: 'reject', reason: 'it moved' })).toMatchObject({ status: 200, body: { proposal: { state: 'rejected', decisionReason: 'it moved' } } });
    expect((await w.decide('dana', p.id, { outcome: 'maybe' })).status).toBe(400);
    expect((await w.decide('dana', p.id, 'x')).status).toBe(400);
    expect((await w.decide('dana', p.id, { outcome: 'approve', reason: 'why' })).status).toBe(400);
  });

  it('is stale as well when a memory it names is gone or in the trash, or the merge target is', async () => {
    const w = await setup();
    const a = await w.mine(w.dana.person.id, 'one');
    const b = await w.mine(w.dana.person.id, 'two');
    const c = await w.mine(w.dana.person.id, 'three');
    await w.running();
    const toTrash = (await propose(w.agents.dana, { memoryId: a.id, version: a.versionId, change: 'delete', reason: 'x' })).body.proposal.id;
    const merge = (await propose(w.agents.dana, { memoryId: b.id, version: b.versionId, change: 'merge', reason: 'x', target: c.id })).body.proposal.id;
    await w.storage.brain.trashMemory(a.id, { kind: 'person', id: '1', name: 'x' }, w.now());
    await w.storage.brain.trashMemory(c.id, { kind: 'person', id: '1', name: 'x' }, w.now());
    expect((await w.decide('dana', toTrash, { outcome: 'approve' })).body.code).toBe('stale-proposal');
    expect((await w.decide('dana', merge, { outcome: 'approve' })).body.code).toBe('stale-proposal');
  });

  it('is decided by its starter, who is no longer able to when they leave the project', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const p = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'x' })).body.proposal;
    await w.storage.people.removeFromGroup(w.dana.person.id, w.crew.id);
    expect((await w.as.dana.get(`${WEB}/review/proposals`)).body.rows ?? []).toEqual([]);
    expect(await w.decide('dana', p.id, { outcome: 'approve' })).toMatchObject({ status: 404 });
  });
});

describe('an out-of-date proposal is dismissed or asked again (#1727)', () => {
  type M = { id: string; versionId: string | null };
  const make = async (w: W, m: M, change = 'delete') => (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change, reason: 'because' })).body.proposal.id as string;
  /** The memory moves on, so the proposals made against it are out of date. */
  const move = (w: W, m: M, name: string, type: BrainContentIn['type'] = 'feedback', body = 'moved on') => w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text(name, { type, body }), author: AGENT }, w.now());
  const queued = async (w: W, who: 'dana' | 'ed' | 'mara' = 'dana', query = '') => ((await w.agents[who].get(`review/queue${query}`)).body.items as { name: string; reasons: string[] }[]).map((i) => [i.name, i.reasons]);
  const stateOf = async (w: W, id: string) => (await w.storage.brainReview.getProposal(id))!.state;

  it('takes neither for a proposal that is not out of date, no reason, and only once', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const id = await make(w, m);
    for (const outcome of ['dismiss', 'again']) expect(await w.decide('dana', id, { outcome })).toMatchObject({ status: 409, body: { ok: false, code: 'not-stale' } });
    await move(w, m, 'my note');
    for (const outcome of ['dismiss', 'again']) for (const reason of ['why', '']) expect((await w.decide('dana', id, { outcome, reason })).status).toBe(400);
    // Another person's personal memory is not theirs to decide.
    expect((await w.decide('mara', id, { outcome: 'dismiss' })).status).toBe(404);
    const out = await w.decide('dana', id, { outcome: 'dismiss' });
    expect(out).toMatchObject({ status: 200, body: { ok: true, applied: null, requestId: null, proposal: { id, state: 'dismissed', stale: false, decisionReason: null } } });
    for (const outcome of ['dismiss', 'again', 'approve']) expect(await w.decide('dana', id, { outcome })).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    for (const state of ['open', 'decided', 'all']) expect((await w.as.dana.get(`${WEB}/review/proposals?state=${state}`)).body).toMatchObject({ total: 0, rows: [], counts: { open: 0, decided: 0 } });
  });

  it('takes one already stored as stale, and leaves a project memory\'s to its maintainers', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    await w.running();
    const id = await make(w, m, 'flag');
    await move(w, m, 'deploys', 'project');
    expect((await w.decide('ed', id, { outcome: 'approve' })).body.code).toBe('stale-proposal');
    expect(await stateOf(w, id)).toBe('stale');
    expect(await w.decide('dana', id, { outcome: 'again' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await w.decide('ed', id, { outcome: 'again' })).toMatchObject({ status: 200, body: { proposal: { state: 'again' } } });
    expect((await w.as.dana.get(`${WEB}/review/proposals?state=all`)).body.total).toBe(0);
  });

  it('shows a memory asked again first, once, even to a run that was shown it and though nothing else queues it', async () => {
    const w = await setup();
    const t = w.now() - 30 * DAY;
    const m = await w.shared('deploys', {}, t);
    await w.shared('long ago', {}, w.now() - 200 * DAY);
    await w.running();
    await w.storage.brain.markChecked(m.id, { kind: 'person', id: '1', name: 'x' }, w.now());
    const id = await make(w, m, 'flag');
    expect(await queued(w)).toEqual([['long ago', ['not-checked']]]);
    await move(w, m, 'deploys', 'project');
    expect((await w.decide('ed', id, { outcome: 'again' })).status).toBe(200);
    // No run has been shown it and it changed just now, so it is new as well.
    expect(await queued(w)).toEqual([['deploys', ['asked-again', 'new']]]);
    expect(await stateOf(w, id)).toBe('dismissed');
    expect(await queued(w)).toEqual([]);
    // Ahead of what no run has seen, for another member's run too; the one already shown to this run does not count again.
    const second = await make(w, (await w.storage.brain.memoryView(m.id))!, 'flag');
    await move(w, (await w.storage.brain.memoryView(m.id))!, 'deploys', 'project', 'moved again');
    expect((await w.decide('ed', second, { outcome: 'again' })).status).toBe(200);
    await w.shared('young');
    const before = (await w.storage.brainReview.runOfSession('s2', w.now()))!.reads;
    expect(await queued(w, 'dana', '?limit=1')).toEqual([['deploys', ['asked-again']]]);
    expect((await w.storage.brainReview.runOfSession('s2', w.now()))!.reads).toBe(before);
  });

  it('still shows it when another run used it up meanwhile, and reports any other failure of using it up', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const id = await make(w, m);
    await move(w, m, 'my note');
    await w.decide('dana', id, { outcome: 'again' });
    const spy = vi.spyOn(w.storage.brainReview, 'decideProposal');
    spy.mockRejectedValueOnce(new ReviewError('already-decided', 'used up'));
    expect((await queued(w))[0]![0]).toBe('my note');
    spy.mockRejectedValueOnce(new Error('the database is gone'));
    expect((await w.agents.dana.get('review/queue')).status).toBe(500);
    spy.mockRestore();
  });

  it('shows a personal memory asked again to its owner\'s runs alone', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const id = await make(w, m);
    await move(w, m, 'my note');
    await w.decide('dana', id, { outcome: 'again' });
    await w.settings('mara', true);
    expect((await w.start('mara', 's4')).status).toBe(201);
    expect(await queued(w, 'mara')).toEqual([]);
    expect(await stateOf(w, id)).toBe('again');
    expect(await queued(w)).toEqual([['my note', ['asked-again', 'new']]]);
    expect(await stateOf(w, id)).toBe('dismissed');
  });

  it('keeps a memory asked while the run may not read it: in the trash, or hidden from a member', async () => {
    const w = await setup();
    const gone = await w.shared('gone');
    const hidden = await w.shared('hidden');
    await w.running();
    const ids = [await make(w, gone, 'flag'), await make(w, hidden, 'flag')];
    await move(w, gone, 'gone', 'project');
    await move(w, hidden, 'hidden', 'project');
    for (const id of ids) expect((await w.decide('ed', id, { outcome: 'again' })).status).toBe(200);
    await w.storage.brain.trashMemory(gone.id, { kind: 'person', id: '1', name: 'x' }, w.now());
    for (const p of [w.mara.person.id, w.rita.person.id, w.dana.person.id]) await w.storage.brain.flag(hidden.id, p, w.now());
    expect(await queued(w)).toEqual([]);
    expect(await Promise.all(ids.map((id) => stateOf(w, id)))).toEqual(['again', 'again']);
    // The maintainer's run reads the hidden one, and the trashed one stays.
    await w.settings('ed', true);
    expect((await w.start('ed', 's1')).status).toBe(201);
    expect((await queued(w, 'ed'))[0]).toEqual(['hidden', ['asked-again', 'flagged']]);
    expect(await Promise.all(ids.map((id) => stateOf(w, id)))).toEqual(['again', 'dismissed']);
  });

  it('leaves a memory asked when the 500 of a run leave no room for it', async () => {
    const w = await setup();
    const all: M[] = [];
    for (let i = 0; i < 501; i++) all.push(await w.shared(`m${i}`));
    const run = await w.running();
    const [first, last] = [all[0]!, all[500]!];
    const ids = [await make(w, first, 'flag'), await make(w, last, 'flag')];
    await w.storage.brainReview.noteReads(run.id, all.slice(0, 500).map((m) => m.id), w.now());
    await move(w, first, 'm0', 'project');
    await move(w, last, 'm500', 'project');
    for (const id of ids) await w.decide('ed', id, { outcome: 'again' });
    expect(await queued(w)).toEqual([['m0', ['asked-again']]]);
    expect(await Promise.all(ids.map((id) => stateOf(w, id)))).toEqual(['dismissed', 'again']);
  }, 60_000);

  it('finds a memory asked again that the scan of the oldest 1,000 does not reach', async () => {
    const w = await setup();
    for (let i = 0; i < 1_000; i++) await w.shared(`m${i}`, {}, w.now() - DAY);
    const newest = await w.shared('the newest');
    await w.running();
    const id = await make(w, newest, 'flag');
    await move(w, newest, 'the newest', 'project');
    await w.decide('ed', id, { outcome: 'again' });
    expect((await queued(w, 'dana', '?limit=1'))[0]![0]).toBe('the newest');
    expect(await stateOf(w, id)).toBe('dismissed');
  }, 120_000);
});

describe('the proposals a maintainer reads and decides', () => {
  it('shows a maintainer the proposals about the project\'s memories and no others, and an Admin who is a member reads them as a maintainer, logged, and one who is not reads none', async () => {
    const w = await setup();
    clock = () => w.tick(1);
    const m = await w.shared('deploys');
    const gone = await w.shared('doomed');
    const mine = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const flag = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'flag', reason: 'looks wrong' })).body.proposal;
    const del = (await propose(w.agents.dana, { memoryId: gone.id, version: gone.versionId, change: 'delete', reason: 'doomed' })).body.proposal;
    const personal = (await propose(w.agents.dana, { memoryId: mine.id, version: mine.versionId, change: 'delete', reason: 'mine' })).body.proposal;
    const maintain = (who: keyof W['as'], q = '') => w.as[who].get(`${WEB}/review/proposals?scope=maintain&projectId=${w.shop.id}${q}`);
    // The maintainer reads the project memories' proposals of every starter: the flag that waits, then with the request, never the personal memory's.
    const open = await maintain('ed');
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ total: 1, counts: { open: 1, decided: 1 } });
    expect(open.body.rows[0]).toMatchObject({ id: flag.id, kind: 'project', starter: { name: 'Dana' }, change: 'flag', state: 'open' });
    expect((await maintain('ed', '&state=all')).body.rows.map((r: { id: string }) => r.id)).toEqual([del.id, flag.id]);
    expect(JSON.stringify((await maintain('ed', '&state=all')).body)).not.toContain('my note');
    expect((await w.as.ed.get(`${WEB}/review/proposals/${flag.id}`)).body).toMatchObject({ ok: true, proposal: { id: flag.id }, current: { content: { body: 'the body of deploys' } } });
    expect((await w.as.ed.get(`${WEB}/review/proposals/${personal.id}`)).status).toBe(404);
    // A member who is not a maintainer, a person who is not a member and an Admin who is not a member read none, with no question asked; the starter's own list is their own.
    expect(await maintain('dana')).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await maintain('mara')).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await maintain('eve')).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    expect(await maintain('root')).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    expect((await w.as.root.get(`${WEB}/review/proposals/${flag.id}`)).status).toBe(404);
    expect((await w.as.mara.get(`${WEB}/review/proposals/${flag.id}`)).status).toBe(404);
    expect((await w.as.ed.get(`${WEB}/review/proposals?scope=maintain`)).status).toBe(400);
    expect((await w.as.ed.get(`${WEB}/review/proposals?scope=all`)).status).toBe(400);
    // An Admin who is a member of the project acts as its maintainer: no one is told, and the Admin log has the read.
    const before = (await w.people.listLog({ page: 1, pageSize: 100 })).total;
    const rita = await maintain('rita');
    expect(rita.status).toBe(200);
    expect(rita.body.total).toBe(1);
    expect((await w.as.rita.get(`${WEB}/review/proposals/${flag.id}`)).status).toBe(200);
    expect((await w.people.listLog({ page: 1, pageSize: 100 })).total).toBeGreaterThan(before);
  });

  it('lets a maintainer approve a flag as their own flag, or reject it, and no one else', async () => {
    const w = await setup();
    clock = () => w.tick(1);
    const a = await w.shared('one');
    const b = await w.shared('two');
    const c = await w.shared('three');
    await w.running();
    const make = async (mem: { id: string; versionId: string | null }) => (await propose(w.agents.dana, { memoryId: mem.id, version: mem.versionId, change: 'flag', reason: 'looks wrong' })).body.proposal.id as string;
    const [f1, f2, f3] = [await make(a), await make(b), await make(c)] as [string, string, string];
    // The starter, who is not a maintainer, and another member decide nothing.
    for (const who of ['dana', 'mara'] as const) {
      expect(await w.decide(who, f1, { outcome: 'approve' })).toMatchObject({ status: who === 'dana' ? 403 : 404, body: { code: who === 'dana' ? 'not-a-maintainer' : 'not-found' } });
    }
    expect(await w.decide('dana', f1, { outcome: 'reject', reason: 'no' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await w.decide('root', f1, { outcome: 'approve' })).toMatchObject({ status: 404 });
    // The maintainer's approval is their own flag, with the reason; a rejection needs words and flags nothing.
    const out = await w.decide('ed', f1, { outcome: 'approve' });
    expect(out.body).toMatchObject({ ok: true, proposal: { id: f1, state: 'approved' }, applied: { memoryId: a.id }, requestId: null });
    expect((await w.storage.brain.memoryView(a.id))!.state).toBe('flagged');
    expect((await w.storage.brain.flaggers(a.id)).map((f) => [f.personName, f.reason])).toEqual([['Ed', 'looks wrong']]);
    expect((await w.decide('ed', f2, { outcome: 'reject' })).status).toBe(400);
    expect(await w.decide('ed', f2, { outcome: 'reject', reason: 'it is fine' })).toMatchObject({ status: 200, body: { proposal: { state: 'rejected', decisionReason: 'it is fine' } } });
    expect((await w.storage.brain.memoryView(b.id))!.state).toBe('active');
    expect(await w.decide('ed', f1, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    // Against a version that moved, it is stale.
    await w.storage.brain.saveMemory(c.id, { version: c.versionId!, content: text('three', { body: 'moved on' }), author: AGENT }, w.now());
    expect(await w.decide('ed', f3, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'stale-proposal' } });
    expect((await w.storage.brain.memoryView(c.id))!.state).toBe('active');
  });

  it('is decided by the starter too when they maintain the project, and the queue then shows them the memories flags hid from the members', async () => {
    const w = await setup();
    const hidden = await w.shared('hidden one');
    for (const p of [w.mara.person.id, w.rita.person.id, w.dana.person.id]) await w.storage.brain.flag(hidden.id, p, w.now());
    expect(await w.settings('ed', true)).toMatchObject({ status: 200 });
    expect((await w.start('ed', 's1')).status).toBe(201);
    const queued = await w.agents.ed.get('review/queue');
    expect(queued.body.items.map((i: { name: string; reasons: string[] }) => [i.name, i.reasons])).toEqual([['hidden one', ['flagged']]]);
    const out = await propose(w.agents.ed, { memoryId: hidden.id, version: hidden.versionId, change: 'flag', reason: 'looks unsafe' });
    expect(out).toMatchObject({ status: 201, body: { proposal: { state: 'open' } } });
    expect(await w.decide('ed', out.body.proposal.id, { outcome: 'approve' })).toMatchObject({ status: 200, body: { proposal: { state: 'approved' } } });
    // A member who is not a maintainer is not shown it, whoever started the run.
    await w.settings('dana', true);
    expect((await w.start('dana')).status).toBe(201);
    expect((await w.agents.dana.get('review/queue')).body.items).toEqual([]);
  });
});

describe('a purge for an exposed secret', () => {
  it('leaves no proposal holding the memory\'s text, and the proposal that waited is out of date', async () => {
    const w = await setup();
    clock = () => w.tick(1);
    const m = await w.shared('deploys', { body: `the key is ${KEY}` });
    await w.running();
    const edit = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'edit', reason: 'older key', body: 'rewritten' })).body.proposal;
    const p = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'flag', reason: 'the key is old' })).body.proposal;
    await w.storage.brain.purgeExposedSecret(m.id, { kind: 'person', id: '1', name: 'Root' }, w.now());
    // The edit became a request, which keeps no text either; the flag that waited ends as stale.
    expect(await w.storage.brainReview.getProposal(edit.id, { withContent: true })).toMatchObject({ state: 'requested', reason: null, content: null, memoryName: null });
    const stored = await w.storage.brainReview.getProposal(p.id, { withContent: true });
    expect(stored).toMatchObject({ state: 'stale', reason: null, note: null, content: null, memoryName: null });
    const listed = (await w.as.dana.get(`${WEB}/review/proposals?state=all`)).body.rows.find((r: { id: string }) => r.id === p.id);
    expect(listed).toMatchObject({ id: p.id, name: null, reason: null, stale: true, kind: 'project' });
    expect(await w.decide('ed', p.id, { outcome: 'approve' })).toMatchObject({ status: 409, body: { code: 'stale-proposal' } });
    expect((await w.decide('ed', p.id, { outcome: 'reject', reason: 'purged' })).status).toBe(200);
    // Its page has no text of the memory to show, and no memory.
    const detail = await w.as.dana.get(`${WEB}/review/proposals/${p.id}`);
    expect(detail.body).toMatchObject({ ok: true, proposed: null, current: null, target: null });
    expect(JSON.stringify(detail.body)).not.toContain(KEY);
  });
});

describe('the retention of the review log', () => {
  it('is applied with the memory store\'s: an open proposal lapses after 90 days and a decided one goes 90 days after it was decided', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'my note');
    await w.running();
    const open = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'x' })).body.proposal;
    w.tick(1);
    const done = (await propose(w.agents.dana, { memoryId: m.id, version: m.versionId, change: 'delete', reason: 'y' })).body.proposal;
    await w.decide('dana', done.id, { outcome: 'reject', reason: 'no' });
    const lines: string[] = [];
    const logger = createLogger({ format: 'json', level: 'debug', write: (l) => lines.push(l) });
    await sweepBrainMemory(w.storage, logger, w.now());
    expect(lines).toEqual([]);
    await sweepBrainMemory(w.storage, logger, w.now() + REVIEW_KEEP_DAYS * DAY + 1);
    expect(lines.map((l) => JSON.parse(l) as { msg: string; reviewExpired: number; reviewProposals: number }).map((l) => [l.reviewExpired, l.reviewProposals])).toEqual([[1, 1]]);
    expect(await w.storage.brainReview.getProposal(open.id)).toMatchObject({ state: 'expired', reason: null });
    expect(await w.storage.brainReview.getProposal(done.id)).toBeUndefined();
  });
});

describe('the console is told, with a counter and nothing else, when the review changes', () => {
  /** The number of times open consoles were told that the brain changed. */
  const told = (w: W) => {
    const spy = vi.spyOn(w.fleet, 'brainChanged');
    return () => spy.mock.calls.length;
  };

  it('starts, ends and turns the Reviewer off', async () => {
    const w = await setup();
    const n = told(w);
    await w.settings('dana', true);
    expect(n()).toBe(0);
    const run = (await w.start('dana')).body.run;
    expect(n()).toBe(1);
    expect((await w.as.dana.delete(`${WEB}/review/runs/${run.id}`).set(H)).status).toBe(200);
    expect(n()).toBe(2);
    // Off with no open run says nothing; off with one ends it and says so.
    await w.settings('dana', false);
    expect(n()).toBe(2);
    await w.settings('dana', true);
    await w.start('dana');
    await w.settings('dana', false);
    expect(n()).toBe(4);
  });

  it('proposes, decides, and ends a proposal as stale', async () => {
    const w = await setup();
    const a = await w.mine(w.dana.person.id, 'one');
    const b = await w.mine(w.dana.person.id, 'two');
    const flagged = await w.shared('three');
    await w.running();
    const n = told(w);
    const p1 = (await propose(w.agents.dana, { memoryId: a.id, version: a.versionId, change: 'delete', reason: 'x' })).body.proposal;
    const afterPropose = n();
    expect(afterPropose).toBeGreaterThanOrEqual(1);
    await w.decide('dana', p1.id, { outcome: 'reject', reason: 'no' });
    expect(n()).toBeGreaterThan(afterPropose);
    // An approval, a project request made at once, and a stale end each say so.
    const p2 = (await propose(w.agents.dana, { memoryId: b.id, version: b.versionId, change: 'delete', reason: 'y' })).body.proposal;
    const before2 = n();
    await w.decide('dana', p2.id, { outcome: 'approve' });
    expect(n()).toBeGreaterThan(before2);
    const mine = await w.mine(w.dana.person.id, 'four');
    const p3 = (await propose(w.agents.dana, { memoryId: mine.id, version: mine.versionId, change: 'edit', reason: 'z', body: 'new' })).body.proposal;
    await w.storage.brain.saveMemory(mine.id, { version: mine.versionId!, content: text('four', { type: 'feedback', body: 'moved' }), author: AGENT }, w.now());
    const before3 = n();
    expect((await w.decide('dana', p3.id, { outcome: 'approve' })).status).toBe(409);
    expect(n()).toBeGreaterThan(before3);
    const before4 = n();
    await propose(w.agents.dana, { memoryId: flagged.id, version: flagged.versionId, change: 'delete', reason: 'q' });
    expect(n()).toBeGreaterThan(before4);
  });

  it('ends a run by the reviewer, by its session, by the switch behind it, by the reporter, by its starter leaving, and by the sweep', async () => {
    const w = await setup();
    const n = told(w);
    await w.running();
    const key = await w.keyOf(w.dana.person.id);
    let at = n();
    await w.agents.dana.delete('review/run');
    expect(n()).toBeGreaterThan(at);
    // The reporter at Read.
    await w.start('dana');
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'read' });
    at = n();
    await w.agents.dana.get('review/queue');
    expect(n()).toBeGreaterThan(at);
    await w.as.dana.put(`${WEB}/access/${encodeURIComponent(key)}`).set(H).send({ access: 'readwrite' });
    // The switch turned off behind the run.
    await w.start('dana');
    await w.storage.brainReview.setReviewer(w.dana.person.id, false, w.now());
    at = n();
    await w.agents.dana.get('review/queue');
    expect(n()).toBeGreaterThan(at);
    await w.settings('dana', true);
    // Its starter left the project.
    await w.start('dana');
    await w.storage.people.removeFromGroup(w.dana.person.id, w.crew.id);
    at = n();
    await w.agents.dana.get('review/queue');
    expect(n()).toBeGreaterThan(at);
    await w.storage.people.addToGroup(w.dana.person.id, w.crew.id);
    // Its session ended.
    await w.start('dana');
    at = n();
    await w.fleet.deleteSession('s2');
    expect(n()).toBeGreaterThan(at);
  });

  it('is told by the sweep that ends a run, lapses a proposal or removes one, and says nothing when it did none', async () => {
    const w = await setup();
    const mine = await w.mine(w.dana.person.id, 'one');
    await w.running();
    await propose(w.agents.dana, { memoryId: mine.id, version: mine.versionId, change: 'delete', reason: 'x' });
    const calls: number[] = [];
    const quiet = createLogger({ format: 'json', level: 'debug', write: () => {} });
    await sweepBrainMemory(w.storage, quiet, w.now(), () => calls.push(1));
    expect(calls).toEqual([]);
    await sweepBrainMemory(w.storage, quiet, w.now() + REVIEW_RUN_MS, () => calls.push(1));
    expect(calls).toEqual([1]);
    await sweepBrainMemory(w.storage, quiet, w.now() + REVIEW_KEEP_DAYS * DAY + 1, () => calls.push(1));
    expect(calls).toEqual([1, 1]);
  });
});

describe('the linked names of a proposal (#1850)', () => {
  it('names the memories the current text links to that the person may read, and no other', async () => {
    const w = await setup();
    await w.running();
    const seen = await w.shared('deploys');
    const hidden = await w.mine(w.mara.person.id, 'maras own');
    const from = await w.mine(w.dana.person.id, 'danas note');
    await w.storage.brain.saveMemory(from.id, { version: from.versionId!, content: text('danas note', { type: 'feedback', body: `see [[id:${seen.id}]] and [[id:${hidden.id}]]` }), author: AGENT }, w.now(), await w.storage.brain.brainLimits());
    const now = (await w.storage.brain.memoryHeader(from.id))!;
    const made = await w.propose(w.agents.dana, { memoryId: from.id, version: now.versionId, change: 'delete', reason: 'old' });
    const detail = await w.as.dana.get(`${WEB}/review/proposals/${made.body.proposal.id}`);
    expect(detail.body.linkNames).toEqual({ [seen.id]: 'deploys' });
  });
});

describe('many linked names in a proposal (#1850)', () => {
  it('names every one of them, past one batch of the search', async () => {
    const w = await setup();
    await w.running();
    const linked = [];
    for (let i = 0; i < 55; i++) linked.push(await w.shared(`linked ${i}`));
    const from = await w.mine(w.dana.person.id, 'index');
    await w.storage.brain.saveMemory(from.id, { version: from.versionId!, content: text('index', { type: 'feedback', body: linked.map((m) => `[[id:${m.id}]]`).join(' ') }), author: AGENT }, w.now(), await w.storage.brain.brainLimits());
    const now = (await w.storage.brain.memoryHeader(from.id))!;
    const made = await w.propose(w.agents.dana, { memoryId: from.id, version: now.versionId, change: 'delete', reason: 'old' });
    const detail = await w.as.dana.get(`${WEB}/review/proposals/${made.body.proposal.id}`);
    expect(Object.keys(detail.body.linkNames)).toHaveLength(55);
  });
});
