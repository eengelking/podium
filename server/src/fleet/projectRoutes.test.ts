// The console's routes for the projects of the brain (#1396): a person's own projects, the rename a member may make, and the directory rules of their own reporters.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { session } from '../storage/contract.js';
import type { ReporterSeen } from '../storage/rows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const B = '/api/fleet/respond/brain/projects';

async function setup() {
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const ed = await people.createPerson('Edwina', [crew.id]);
  const out = await people.createPerson('Outsider');
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  const seen: ReporterSeen = { kind: 'mod', machineId: 'mach-1', machineName: 'laptop', source: '127.0.0.1', owner: 'Edwina', ownerId: ed.person.id, credential: 'person', version: '0.1.0', engineVersion: null, sessionId: 's-1', os: 'macOS', peers: true };
  const key = await storage.reporters.record(seen, NOW);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  return { app, storage, shop, ed, out, key, signIn, edA: await signIn('Edwina', ed.token) };
}

describe('a person\'s projects', () => {
  it('lists the projects of every group the person is in, and none for a person in none', async () => {
    const w = await setup();
    expect((await w.edA.get(B)).body.projects).toMatchObject([{ id: w.shop.id, name: 'shop', maintainer: false }]);
    expect((await (await w.signIn('Outsider', w.out.token)).get(B)).body).toEqual({ projects: [] });
    expect((await request(w.app).get(B)).status).toBe(401);
  });

  it('lets a member rename what is shown and nobody else, and never touches the repository names', async () => {
    const w = await setup();
    expect((await w.edA.put(`${B}/${w.shop.id}`).set(H).send({ name: 'Storefront' })).body).toMatchObject({ ok: true, name: 'Storefront' });
    expect((await w.storage.projects.get(w.shop.id))?.names).toEqual(['shop']);
    expect((await w.edA.put(`${B}/${w.shop.id}`).set(H).send({ name: 'two words' })).status).toBe(400);
    expect((await w.edA.put(`${B}/x`).set(H).send({ name: 'ok' })).status).toBe(400);
    const outA = await w.signIn('Outsider', w.out.token);
    expect((await outA.put(`${B}/${w.shop.id}`).set(H).send({ name: 'Mine' })).status).toBe(403);
    expect((await w.storage.projects.get(w.shop.id))?.name).toBe('Storefront');
  });
});

describe('directory rules', () => {
  it('lists, sets and removes the rules of the person\'s own reporter, offering the directories that have none', async () => {
    const w = await setup();
    await w.storage.fleet.upsertSession(session({ id: 'd1', owner: 'Edwina', owner_id: w.ed.person.id }));
    await w.storage.projects.startSession({ sessionId: 'd1', ownerId: w.ed.person.id, machineId: 'mach-1', root: '/notes', origin: null, now: NOW });
    const url = `${B}/access/${encodeURIComponent(w.key)}`;
    expect((await w.edA.get(url)).body).toMatchObject({ rules: { total: 0 }, unruled: { total: 1, rows: ['/notes'] } });
    expect((await w.edA.put(url).set(H).send({ directory: '/notes', name: 'notes' })).body).toMatchObject({ ok: true, directory: '/notes', project: 'notes' });
    expect((await w.edA.put(url).set(H).send({ directory: '/nowhere', name: 'notes' })).status).toBe(400);
    expect((await w.edA.get(`${url}?sort=bad`)).status).toBe(400);
    expect((await w.edA.get(`${url}?sort=project&dir=desc`)).body).toMatchObject({ rules: { total: 1, rows: [{ directory: '/notes', project: 'notes' }] }, unruled: { total: 0 } });
    expect((await w.edA.delete(`${url}?directory=%2Fnotes`).set(H)).body).toEqual({ ok: true, removed: true });
  });

  it('refuses a reporter that is not the person\'s own, an unknown key, and no sign-in', async () => {
    const w = await setup();
    const url = `${B}/access/${encodeURIComponent(w.key)}`;
    const outA = await w.signIn('Outsider', w.out.token);
    expect((await outA.get(url)).status).toBe(404);
    expect((await w.edA.get(`${B}/access/nope`)).status).toBe(404);
    expect((await request(w.app).get(url)).status).toBe(401);
  });
});
