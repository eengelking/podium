// A person in several groups is under each of them on the wall (#1491): the session view carries every group that is not archived, by
// id, a change of membership or an archive reaches an open console as a fresh snapshot, and no figure counts the person twice.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { createAdminRouter } from '../admin/adminRouter.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standIn } from './testCertificates.js';
import { fixtureReport } from './testing.js';
import type { SessionView, StateBody } from './protocol.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup() {
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/srv/podium-test', dbPath: ':memory:' });
  await fleet.init();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: 'admin-secret', people: storage.people, log: () => undefined }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people: storage.people, onGroupsChanged: () => void fleet.groupsChanged(), now: () => 5000, log: () => undefined }));
  closers.push(async () => {
    fleet.close();
    await fleet.flush();
    await storage.close();
  });
  const admin = request.agent(app);
  await admin.post('/api/admin/unlock').set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  return { app, fleet, people: storage.people, admin };
}

function report(userName: string, id: string) {
  const r = fixtureReport() as unknown as Record<string, unknown> & { session: { id: string } };
  r.session = { ...r.session, id };
  r.userName = userName;
  return r;
}

const stateOf = async (app: express.Express) => (await request(app).get('/api/fleet/state')).body as StateBody;
const groupsOf = (s: SessionView | undefined) => s?.ownerGroups.map((g) => g.name);

describe('the groups a session view carries', () => {
  it('lists every group of the owner that is not archived, by id, and keeps the main group in ownerGroup', async () => {
    const { app, people } = await setup();
    const zed = await people.createGroup('zed', 1);
    const alpha = await people.createGroup('alpha', 1);
    const ann = await people.createPerson('Ann', null, 1);
    await people.addToGroup(ann.person.id, zed.id, 10);
    await people.addToGroup(ann.person.id, alpha.id, 20);
    const dee = await people.createPerson('Dee');
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ann.token).send(report('Ann', 'a1'));
    await request(app).post('/api/fleet/report').set('X-Podium-Token', dee.token).send(report('Dee', 'd1'));
    const byId = Object.fromEntries((await stateOf(app)).sessions.map((s) => [s.id, s]));
    expect(byId.a1).toMatchObject({ ownerGroup: 'zed', ownerGroups: [{ id: zed.id, name: 'zed' }, { id: alpha.id, name: 'alpha' }] });
    expect(byId.d1).toMatchObject({ ownerGroup: null, ownerGroups: [] });
    // One session read on its own carries the same groups.
    const one = (await request(app).get('/api/fleet/sessions/a1')).body as SessionView;
    expect(one.ownerGroups).toEqual(byId.a1!.ownerGroups);
  });

  it('counts a person in two groups once in every total, and the main group skips an archived one', async () => {
    const { app, people } = await setup();
    const web = await people.createGroup('web', 1);
    const data = await people.createGroup('data', 1);
    const ann = await people.createPerson('Ann', [web.id, data.id], 1);
    await people.createPerson('Bo', [data.id], 1);
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ann.token).send(report('Ann', 'a1'));
    const body = await stateOf(app);
    expect(body.sessions).toHaveLength(1);
    expect(body.kpis.costTodayByOwner).toHaveLength(1);
    expect(body.kpis.costTodayByOwner[0]).toMatchObject({ owner: 'Ann', group: 'web' });
    expect(body.kpis.costTodayByOwner.reduce((n, r) => n + r.costUsd, 0)).toBeCloseTo(body.kpis.costToday);
    await people.deleteGroup(web.id, 50, { name: 'Root', id: 1 });
    const after = (await stateOf(app)).sessions[0]!;
    expect([after.ownerGroup, groupsOf(after)]).toEqual(['data', ['data']]);
  });
});

describe('a change of group reaches an open console', () => {
  it('sends a snapshot after a person is added to or taken out of a group, and after a group is deleted', async () => {
    const { app, fleet, people, admin } = await setup();
    const web = await people.createGroup('web', 1);
    const data = await people.createGroup('data', 1);
    const ann = await people.createPerson('Ann', [web.id, data.id], 1);
    const bo = await people.createPerson('Bo', [data.id], 1);
    await request(app).post('/api/fleet/report').set('X-Podium-Token', ann.token).send(report('Ann', 'a1'));
    const chunks: string[] = [];
    await fleet.attach({ write: (c: string) => void chunks.push(c) });
    const last = (): string[] | undefined => {
      const bodies = chunks.join('').split('\n\n').filter((b) => b.includes('event: snapshot\n'));
      const s = JSON.parse(/data: (.*)/.exec(bodies.at(-1)!)![1]!) as StateBody;
      return groupsOf(s.sessions[0]);
    };
    expect(last()).toEqual(['web', 'data']);
    await admin.delete(`/api/admin/people/${ann.person.id}/groups/${web.id}`).set(H).expect(200);
    await fleet.flush();
    expect(last()).toEqual(['data']);
    await admin.put(`/api/admin/people/${ann.person.id}/groups/${web.id}`).set(H).expect(200);
    await fleet.flush();
    expect(last()).toEqual(['data', 'web']);
    // A change that changes nothing sends nothing: Bo is already in Data.
    const before = chunks.length;
    await admin.put(`/api/admin/people/${bo.person.id}/groups/${data.id}`).set(H).expect(200);
    await fleet.flush();
    expect(chunks.length).toBe(before);
    await admin.delete(`/api/admin/groups/${data.id}`).set(H).expect(200);
    await fleet.flush();
    expect(last()).toEqual(['web']);
  });
});
