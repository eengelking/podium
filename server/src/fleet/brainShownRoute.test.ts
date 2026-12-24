// What the reporter's offline copy served is sent to the server when Podium is back (#1406, #1432): `POST /sessions/:id/brain/shown` writes it into the record of what a session was shown. It takes only the person's own
// sessions, a project they are a member of now, a memory that is the project's (or one that is gone), and a note not older than the record is kept for; it says which notes to keep for a session the server does not hold yet.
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
import { DAY_MS, type BrainContentIn } from '../storage/brainRows.js';
import type { BrainMode } from '../../../plugin/core/protocol.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const GONE = '11111111-1111-1111-1111-111111111111';
const content = (name: string, type: BrainContentIn['type']): BrainContentIn => ({ type, name, description: `about ${name}`, body: `BODY of ${name}`, tags: [], resources: [] });

/** Ed in Crew, which has the project `alpha`; Ed's s1 is in `alpha`; Dana's d1 is hers; Root has nothing. */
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
  await fleet.features.setFeature(BRAIN, true);
  const alpha = await storage.projects.create('alpha', NOW);
  const beta = await storage.projects.create('beta', NOW);
  await storage.projects.assignGroup(alpha.id, crew.id, NOW);
  const report = async (sid: string, who: { name: string; token: string; machine: string }) => {
    const r = fixtureReport();
    r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: 'memory' as BrainMode, originRepo: 'alpha' };
    r.userName = who.name;
    r.reporter = { ...r.reporter, version: CURRENT };
    r.machine = { name: who.machine, id: `${who.machine}-0000001`, os: 'macOS 27.0.1' };
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', who.token).send(r)).status).toBe(200);
  };
  await report('s1', { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await report('d1', { name: 'Dana', token: dana.token, machine: 'dana-mbp' });
  const a = request.agent(app);
  expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: ed.token })).status).toBe(200);
  const key = (await fleet.peers.reporters.ofOwner(ed.person.id))[0]!.key;
  expect((await a.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode: 'memory', access: 'readwrite' })).status).toBe(200);
  const shared = (name: string) => storage.brain.createMemory({ kind: 'project', projectId: alpha.id, content: content(name, 'project'), author: AGENT }, NOW);
  const mine = (name: string) => storage.brain.createMemory({ kind: 'personal', ownerId: ed.person.id, projectId: alpha.id, content: content(name, 'feedback'), author: AGENT }, NOW);
  const post = (sid: string, token: string, notes: unknown) => request(app).post(`/api/fleet/sessions/${sid}/brain/shown`).set('X-Podium-Token', token).send({ notes });
  const note = (id: string, session: string, projectId: number, ids: string[], at = NOW - 5) => ({ id, session, at, projectId, ids });
  return { app, storage, fleet, ed, dana, alpha, beta, shared, mine, post, note };
}

describe('POST /sessions/:id/brain/shown (#1406, #1432)', () => {
  it('takes what the offline copy served from the person\'s own sessions in a project they are in, and leaves a memory that is gone as shown', async () => {
    const w = await setup();
    const one = await w.shared('shared one');
    const out = await w.post('s1', w.ed.token, [w.note('n1', 's1', w.alpha.id, [one.id, GONE])]);
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ ok: true, taken: 2, kept: [] });
    await w.fleet.flush();
    expect(await w.storage.brain.projectsShown('s1')).toEqual([{ projectId: w.alpha.id, memories: 2 }]);
    expect(JSON.stringify(out.body)).not.toContain('BODY of');
  });

  it('drops the person\'s own memory, another person\'s session and a project the person is not in, and says to keep none of them', async () => {
    const w = await setup();
    const one = await w.shared('shared one');
    const own = await w.mine('own');
    const out = await w.post('s1', w.ed.token, [
      w.note('n1', 's1', w.alpha.id, [own.id]),
      w.note('n2', 'd1', w.alpha.id, [one.id]),
      w.note('n3', 's1', w.beta.id, [one.id]),
    ]);
    expect(out.body).toEqual({ ok: true, taken: 0, kept: [] });
    await w.fleet.flush();
    for (const s of ['s1', 'd1']) expect(await w.storage.brain.projectsShown(s)).toEqual([]);
  });

  it('drops a memory that is the project\'s no longer: one with a header must still belong to the project the note names', async () => {
    const w = await setup();
    const one = await w.shared('shared one');
    const other = await w.storage.brain.createMemory({ kind: 'project', projectId: w.beta.id, content: content('beta one', 'project'), author: AGENT }, NOW);
    const out = await w.post('s1', w.ed.token, [w.note('n1', 's1', w.alpha.id, [one.id, other.id])]);
    expect(out.body).toEqual({ ok: true, taken: 1, kept: [] });
    await w.fleet.flush();
    expect(await w.storage.brain.projectsShown('s1')).toEqual([{ projectId: w.alpha.id, memories: 1 }]);
  });

  it('asks the reporter to keep a note for a session the server does not hold yet, and ignores one older than the record is kept for', async () => {
    const w = await setup();
    const one = await w.shared('shared one');
    const out = await w.post('s1', w.ed.token, [
      w.note('new', 'not-yet', w.alpha.id, [one.id]),
      w.note('old', 'not-yet', w.alpha.id, [one.id], NOW - DAY_MS - 1),
      w.note('here', 's1', w.alpha.id, [one.id]),
    ]);
    expect(out.body).toEqual({ ok: true, taken: 1, kept: ['new'] });
    await w.fleet.flush();
    expect(await w.storage.brain.projectsShown('not-yet')).toEqual([]);
    expect(await w.storage.brain.projectsShown('s1')).toEqual([{ projectId: w.alpha.id, memories: 1 }]);
  });

  it('refuses a body that is not a list of notes, a list over 500 and a note that is not one, and the admin secret, no sign-in and another person\'s session', async () => {
    const w = await setup();
    expect((await w.post('s1', w.ed.token, 'x')).status).toBe(400);
    expect((await w.post('s1', w.ed.token, [w.note('n', 's1', 0, [])])).body.code).toBe('invalid');
    expect((await w.post('s1', w.ed.token, [w.note('n', 's1', w.alpha.id, ['not an id'])])).status).toBe(400);
    expect((await w.post('s1', w.ed.token, [{ session: 's1', at: NOW, projectId: w.alpha.id, ids: [] }])).status).toBe(400);
    expect((await w.post('s1', w.ed.token, Array.from({ length: 501 }, (_, i) => w.note(`n${i}`, 's1', w.alpha.id, [])))).status).toBe(400);
    expect((await w.post('s1', SECRET, [])).status).toBeGreaterThanOrEqual(401);
    expect((await request(w.app).post('/api/fleet/sessions/s1/brain/shown').send({ notes: [] })).status).toBeGreaterThanOrEqual(401);
    expect((await w.post('d1', w.ed.token, [])).status).toBe(404);
    expect((await w.post('s1', w.ed.token, [])).body).toEqual({ ok: true, taken: 0, kept: [] });
  });
});
