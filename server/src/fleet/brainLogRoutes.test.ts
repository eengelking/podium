// The memory log's read routes (#1427, SPEC 13.11 and 13.13): a project's maintainers read its log, a person reads the log of their own memories, an Admin who is a member is a maintainer, and an Admin who is not
// is a told read (#1433): it is recorded and the maintainers are told. The admin secret is refused. No entry holds text, and no route removes one.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import type { BrainContentIn } from '../storage/brainRows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const LOG = '/api/fleet/respond/brain';
const text = (name: string, type: BrainContentIn['type'] = 'project'): BrainContentIn => ({ type, name, description: 'd', body: 'the secret body', tags: [], resources: [] });

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id]);
  const eve = await people.createPerson('Eve');
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const root = await people.createPerson('Root', [admins.id]);
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, ed.person.id, NOW);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = {
    ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), eve: await signIn('Eve', eve.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), secret: await signIn('Admin', SECRET),
  };
  const edBrain = fleet.brainFor({ personId: ed.person.id, agent: { id: '7', name: 'worker' }, sessionId: 'sess-1' });
  const shared = await edBrain.createMemory({ kind: 'project', projectId: shop.id, content: text('shared'), author: { kind: 'agent', id: '7', name: 'worker' } }, NOW);
  const mine = await edBrain.createMemory({ kind: 'personal', ownerId: ed.person.id, projectId: shop.id, content: text('mine', 'feedback'), author: { kind: 'agent', id: '7', name: 'worker' } }, NOW + 1);
  await edBrain.memoryView(mine.id);
  edBrain.sessionLoaded({ sessionId: 'sess-1', ownerId: ed.person.id, projectId: shop.id, loaded: [shared.id, mine.id], shown: [{ id: shared.id, projectId: shop.id }], now: NOW + 2 });
  return { app, storage, fleet, as, ed, dana, shop, shared, mine };
}

describe('the log of a project', () => {
  it("is read by its maintainers, newest first, with the person and agent of each touch and how many a session loaded, and never any memory's text or a personal memory's id", async () => {
    const w = await setup();
    const res = await w.as.ed.get(`${LOG}/projects/${w.shop.id}/log`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ ok: true, total: 2, page: 1 });
    expect(res.body.entries).toEqual([
      expect.objectContaining({ act: 'session-load', memoryId: null, personId: w.ed.person.id, sessionId: 'sess-1', loadedCount: 2, t: NOW + 2 }),
      expect.objectContaining({ act: 'create', memoryId: w.shared.id, personId: w.ed.person.id, agentId: '7', agentName: 'worker', projectId: w.shop.id }),
    ]);
    expect(res.body.entries[0]).not.toHaveProperty('loaded');
    expect(JSON.stringify(res.body)).not.toContain('the secret body');
    expect(JSON.stringify(res.body)).not.toContain(w.mine.id);
  });

  it('is refused to a member who is not a maintainer and to a person outside the project, and to the admin secret, which has no person', async () => {
    const w = await setup();
    const url = `${LOG}/projects/${w.shop.id}/log`;
    expect((await w.as.dana.get(url)).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.as.dana.get(url)).status).toBe(403);
    expect((await w.as.eve.get(url)).status).toBe(403);
    expect((await w.as.secret.get(url)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    expect((await w.as.ed.get(`${LOG}/projects/x/log`)).status).toBe(400);
    expect((await w.as.ed.get(`${LOG}/projects/0/log`)).status).toBe(400);
  });

  it('is read by an Admin who is a member, as a maintainer, and by an Admin who is not as a told read, which the maintainers are told of (#1433)', async () => {
    const w = await setup();
    const url = `${LOG}/projects/${w.shop.id}/log`;
    expect((await w.as.rita.get(url)).status).toBe(200);
    const root = await w.as.root.get(`${url}?confirm=1`);
    expect(root.status).toBe(200);
    expect(root.body.entries).toHaveLength(2);
    expect((await w.as.root.get(`${LOG}/projects/9999/log`)).status).toBe(404);
  });

  it('needs a sign-in, and is paged', async () => {
    const w = await setup();
    const url = `${LOG}/projects/${w.shop.id}/log`;
    expect((await request(w.app).get(url)).status).toBe(401);
    const page2 = await w.as.ed.get(`${url}?page=2&pageSize=1`);
    expect(page2.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(page2.body.entries.map((e: { act: string }) => e.act)).toEqual(['create']);
  });
});

describe('the log of a person\'s own memories', () => {
  it('is what was done to their own memories and their own sessions\' loads, with the ids loaded, and another person\'s is empty', async () => {
    const w = await setup();
    const res = await w.as.ed.get(`${LOG}/log`);
    expect(res.status).toBe(200);
    expect(res.body.entries.map((e: { act: string; memoryId: string | null }) => [e.act, e.memoryId])).toEqual([['session-load', null], ['create', w.mine.id], ['open', w.mine.id]]);
    expect(res.body.entries[0].loaded).toEqual([w.shared.id, w.mine.id]);
    expect((await w.as.dana.get(`${LOG}/log`)).body).toMatchObject({ ok: true, total: 0, entries: [] });
  });

  it('is refused to the admin secret, which has no memories', async () => {
    const w = await setup();
    expect((await w.as.secret.get(`${LOG}/log`)).status).toBe(403);
  });
});

describe('the log of one memory', () => {
  it("is read by the owner of a personal memory, and a person outside is told no such memory, so none learns it exists; an Admin is refused with the reason", async () => {
    const w = await setup();
    const url = `${LOG}/memories/${w.mine.id}/log`;
    const own = await w.as.ed.get(url);
    expect(own.body.entries.map((e: { act: string }) => e.act)).toEqual(['create', 'open']);
    expect(own.body.entries[0]).toHaveProperty('loaded');
    expect((await w.as.dana.get(url)).status).toBe(404);
    expect((await w.as.eve.get(url)).status).toBe(404);
    // Not even a maintainer of the project it applies to, and an Admin gets the answer anyone gets, so none learns whether a memory exists (no 403 oracle).
    const gone = await w.as.root.get(`${LOG}/memories/nope/log`);
    for (const who of [w.as.rita, w.as.root]) {
      const res = await who.get(url);
      expect(res.status).toBe(404);
      expect(res.body).toEqual(gone.body);
    }
    expect((await w.as.ed.get(`${LOG}/memories/nope/log`)).status).toBe(404);
    expect((await w.as.secret.get(url)).status).toBe(403);
  });

  it("is read by the maintainers of a project's memory and by no other member", async () => {
    const w = await setup();
    const url = `${LOG}/memories/${w.shared.id}/log`;
    expect((await w.as.ed.get(url)).body.entries.map((e: { act: string }) => e.act)).toEqual(['create']);
    expect((await w.as.rita.get(url)).status).toBe(200);
    expect((await w.as.dana.get(url)).status).toBe(404);
    // An Admin who is not a maintainer reads the log of a project memory as a told read.
    expect((await w.as.root.get(`${url}?confirm=1`)).status).toBe(200);
  });
});

describe('the log reaches the database', () => {
  it('flushes entries a moment later in a batch, and flush on the server writes the rest before it closes', async () => {
    const w = await setup();
    await w.fleet.flush();
    const before = (await w.storage.brain.projectLog(w.shop.id)).total;
    const brain = w.fleet.brainFor({ personId: w.ed.person.id });
    await brain.memoryView(w.shared.id);
    expect(w.fleet.memoryLog.pending()).toBeGreaterThan(0);
    await w.fleet.flush();
    expect(w.fleet.memoryLog.pending()).toBe(0);
    expect((await w.storage.brain.projectLog(w.shop.id)).total).toBe(before + 1);
  });
});
