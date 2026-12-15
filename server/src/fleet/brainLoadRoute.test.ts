// The session-start load of `memory` mode (#1430, SPEC 13.12): what a session loads, in what order, under which access rules, the one `session-load` entry it leaves and who is refused.
import { readFileSync } from 'node:fs';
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
import { QUERY_KEEP_DAYS, type BrainContentIn } from '../storage/brainRows.js';
import { MEMORY_MODE_LIMITS, type BrainMode } from '../../../plugin/core/protocol.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const content = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: `about ${name}`, body: `BODY of ${name}`, tags: [], resources: [], ...over });

/** Ed and Dana in Crew, which has the project `alpha`; Ed's session s1 is in `alpha` and his s3 in no project; Root is in no group. */
async function setup(mode: BrainMode = 'memory') {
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
  const root = await people.createPerson('Root');
  await fleet.features.setFeature(BRAIN, true);
  const alpha = await storage.projects.create('alpha', NOW);
  await storage.projects.assignGroup(alpha.id, crew.id, NOW);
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
  await report('s1', 'alpha', { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await storage.projects.create('beta', NOW);
  await report('s2', 'beta', { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await report('s3', null, { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await report('r1', 'alpha', { name: 'Root', token: root.token, machine: 'root-mbp' });
  const a = request.agent(app);
  expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token })).status).toBe(200);
  const key = (await fleet.peers.reporters.ofOwner(ed.person.id))[0]!.key;
  expect((await a.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode, access: 'readwrite' })).status).toBe(200);
  await fleet.brainSearch.start();
  const load = (sid: string, token: string) => request(app).get(`/api/fleet/sessions/${sid}/brain/load`).set('X-Podium-Token', token);
  const mine = (projectId: number | null, name: string, over: Partial<BrainContentIn> = {}, ownerId = ed.person.id) => storage.brain.createMemory({ kind: 'personal', ownerId, projectId, content: content(name, over), author: AGENT }, NOW);
  const shared = (name: string) => storage.brain.createMemory({ kind: 'project', projectId: alpha.id, content: content(name, { type: 'project' }), author: AGENT }, NOW);
  return { app, storage, fleet, ed, dana, root, alpha, load, mine, shared };
}

describe('GET /sessions/:id/brain/load', () => {
  it('loads the summaries of the person\'s own memories of the project, their Global ones and the project\'s, pinned first and then by weight, with no body', async () => {
    const w = await setup();
    const own = await w.mine(w.alpha.id, 'own of alpha');
    const pinned = await w.mine(null, 'pinned global', { type: 'user' });
    const glob = await w.mine(null, 'global', { type: 'user' });
    const shared = await w.shared('shared of alpha');
    await w.mine(w.alpha.id, 'danas', {}, w.dana.person.id);
    await w.storage.brain.pinMemory(pinned.id, true, NOW);
    const out = await w.load('s1', w.ed.token);
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body).toMatchObject({ ok: true, mode: 'memory', project: { id: w.alpha.id, name: 'alpha' }, total: 4 });
    const items = out.body.items as { id: string; name: string; pinned: boolean; kind: string; projectId: number | null }[];
    expect(items[0]).toMatchObject({ id: pinned.id, pinned: true });
    expect(items.map((i) => i.id).sort()).toEqual([own.id, pinned.id, glob.id, shared.id].sort());
    expect(items.find((i) => i.id === shared.id)).toMatchObject({ kind: 'project', projectId: w.alpha.id });
    expect(JSON.stringify(out.body)).not.toContain('BODY of');
    expect(JSON.stringify(out.body)).not.toContain('danas');
  });

  it('loads only the Global memories for a session in no project, and holds back a project memory the session\'s person is no member of', async () => {
    const w = await setup();
    await w.mine(w.alpha.id, 'own of alpha');
    const glob = await w.mine(null, 'global', { type: 'user' });
    await w.shared('shared of alpha');
    const out = await w.load('s3', w.ed.token);
    expect(out.body).toMatchObject({ ok: true, mode: 'memory', project: null, total: 1 });
    expect((out.body.items as { id: string }[]).map((i) => i.id)).toEqual([glob.id]);
  });

  it('leaves one session-load entry with the ids and no text', async () => {
    const w = await setup();
    const own = await w.mine(w.alpha.id, 'own of alpha');
    const shared = await w.shared('shared of alpha');
    expect((await w.load('s1', w.ed.token)).status).toBe(200);
    await w.fleet.flush();
    const rows = (await w.storage.brain.personLog(w.ed.person.id)).rows.filter((r) => r.act === 'session-load');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sessionId).toBe('s1');
    expect([...rows[0]!.loaded!].sort()).toEqual([own.id, shared.id].sort());
    expect(JSON.stringify(rows)).not.toContain('BODY of');
  });

  it('records the project the load was made for, and none for a session in a project its person is not a member of', async () => {
    const w = await setup();
    await w.mine(null, 'global', { type: 'user' });
    expect((await w.load('s1', w.ed.token)).status).toBe(200);
    expect((await w.load('s2', w.ed.token)).body).toMatchObject({ ok: true, project: null });
    await w.fleet.flush();
    const rows = (await w.storage.brain.personLog(w.ed.person.id)).rows.filter((r) => r.act === 'session-load');
    expect(Object.fromEntries(rows.map((r) => [r.sessionId, r.projectId]))).toEqual({ s1: w.alpha.id, s2: null });
  });

  it('loads nothing in sync mode and says which mode the session has', async () => {
    const w = await setup('sync');
    await w.mine(null, 'global', { type: 'user' });
    const out = await w.load('s1', w.ed.token);
    expect(out.body).toEqual({ ok: true, mode: 'sync', project: null, items: [], total: 0 });
  });

  it('leaves out a project memory that enough people flagged', async () => {
    const w = await setup();
    const shared = await w.shared('shared of alpha');
    const crowd = [w.ed.person.id, w.dana.person.id, w.root.person.id];
    for (const p of crowd) await w.storage.brain.flag(shared.id, p, NOW);
    const out = await w.load('s1', w.ed.token);
    expect((out.body.items as { id: string }[]).map((i) => i.id)).not.toContain(shared.id);
  });

  it('refuses the admin secret, no sign-in and a session that is not the caller\'s', async () => {
    const w = await setup();
    const own = await w.mine(null, 'eds own', { type: 'user' });
    const secret = await w.load('s1', SECRET);
    expect(secret.status).toBeGreaterThanOrEqual(401);
    expect(JSON.stringify(secret.body)).not.toContain(own.id);
    expect((await request(w.app).get('/api/fleet/sessions/s1/brain/load')).status).toBeGreaterThanOrEqual(401);
    // Root is an Admin of no group; Ed's session is not found for them, whoever asks.
    expect((await w.load('s1', w.root.token)).status).toBe(404);
    expect((await w.load('r1', w.ed.token)).status).toBe(404);
  });
});

describe('what a session was shown is recorded (#1406)', () => {
  it('records the project memories a load shows, under their project, and not the person\'s own memories', async () => {
    const w = await setup();
    await w.mine(w.alpha.id, 'own of alpha');
    await w.shared('shared one');
    await w.shared('shared two');
    expect((await w.load('s1', w.ed.token)).status).toBe(200);
    await w.fleet.flush();
    expect(await w.storage.brain.projectsShown('s1')).toEqual([{ projectId: w.alpha.id, memories: 2 }]);
    expect(await w.storage.brain.projectsShown('s3')).toEqual([]);
  });
});

describe('POST /sessions/:id/brain/shown (#1406, #1432)', () => {
  const post = (w: Awaited<ReturnType<typeof setup>>, sid: string, token: string, notes: unknown) => request(w.app).post(`/api/fleet/sessions/${sid}/brain/shown`).set('X-Podium-Token', token).send({ notes });

  it('takes what the offline copy served from the person\'s own sessions in a project they are in, and drops the person\'s own memories, another person\'s session and a project they are not in', async () => {
    const w = await setup();
    const one = await w.shared('shared one');
    const own = await w.mine(w.alpha.id, 'own of alpha');
    const beta = await w.storage.projects.create('gamma', NOW);
    const out = await post(w, 's1', w.ed.token, [
      { session: 's1', at: NOW - 5, projectId: w.alpha.id, ids: [one.id, own.id, '11111111-1111-1111-1111-111111111111'] },
      { session: 'r1', at: NOW, projectId: w.alpha.id, ids: [one.id] },
      { session: 's2', at: NOW, projectId: beta.id, ids: [one.id] },
    ]);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true, taken: 2 });
    await w.fleet.flush();
    // The memory that is gone is kept as shown, the person's own is not, and no other session's gets anything.
    expect(await w.storage.brain.projectsShown('s1')).toEqual([{ projectId: w.alpha.id, memories: 2 }]);
    expect(await w.storage.brain.projectsShown('r1')).toEqual([]);
    expect(await w.storage.brain.projectsShown('s2')).toEqual([]);
    expect(JSON.stringify(out.body)).not.toContain('BODY of');
  });

  it('refuses a body that is not a list of notes, and the admin secret, no sign-in and another person\'s session', async () => {
    const w = await setup();
    expect((await post(w, 's1', w.ed.token, 'x')).status).toBe(400);
    expect((await post(w, 's1', w.ed.token, [{ session: 's1', at: NOW, projectId: 0, ids: [] }])).body.code).toBe('invalid');
    expect((await post(w, 's1', w.ed.token, [{ session: 's1', at: NOW, projectId: w.alpha.id, ids: ['not an id'] }])).status).toBe(400);
    expect((await post(w, 's1', w.ed.token, Array.from({ length: 501 }, () => ({ session: 's1', at: NOW, projectId: w.alpha.id, ids: [] })))).status).toBe(400);
    expect((await post(w, 's1', SECRET, [])).status).toBeGreaterThanOrEqual(401);
    expect((await request(w.app).post('/api/fleet/sessions/s1/brain/shown').send({ notes: [] })).status).toBeGreaterThanOrEqual(401);
    expect((await post(w, 'r1', w.ed.token, [])).status).toBe(404);
    expect((await post(w, 's1', w.ed.token, [])).body).toEqual({ ok: true, taken: 0 });
  });
});

describe('the cap of 200 summaries', () => {
  it('is the same where the route cuts the load, where the offline copy answers one and where a search leaves the loaded ids out', () => {
    const number = (file: string, name: string): number => {
      const m = new RegExp(`const ${name} = (\\d[\\d_]*);`).exec(readFileSync(new URL(file, import.meta.url), 'utf8'));
      expect(m, `${name} in ${file}`).not.toBeNull();
      return Number(m![1]!.replaceAll('_', ''));
    };
    const route = number('./brainLoadRoute.ts', 'LOAD_MAX');
    expect(route).toBe(200);
    expect(number('../../../plugin/core/brainOffline.ts', 'LOAD_MAX')).toBe(route);
    expect(number('../../../plugin/core/brainMemory.ts', 'EXCLUDE_MAX')).toBe(route);
  });
});

describe('the limits the console and the reporter say', () => {
  it('keep a search\'s text for the days the store keeps it, so a sentence of the console is never a number the code does not use', () => {
    expect(MEMORY_MODE_LIMITS.queryDays).toBe(QUERY_KEEP_DAYS);
  });
});
