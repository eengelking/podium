// The brain's switches (#1395, SPEC 13.1): a session has the brain only when a person is behind it and the Admin's flag, the reporter's own option and the person's mode all allow it, and it does the lowest of the
// last two. Each switch is tested off on its own, and a call refused for one of them says `brain-off` or `no-person`.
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
import type { Report } from './protocol.js';
import type { BrainMode } from '../../../plugin/core/protocol.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const MAC = { name: 'ed-mbp', id: 'macmacmac001' };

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
  const dana = await people.createPerson('Dana');
  await fleet.features.setFeature(BRAIN, true);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  return { app, storage, fleet, ed, dana, crew, edA: await signIn('Ed', ed.token), signIn };
}
type W = Awaited<ReturnType<typeof setup>>;

/** One session's report from Ed's laptop, stating the machine's brain option (none when `option` is undefined, as a reporter older than the brain sends). */
function report(sid: string, option: BrainMode | undefined, machine = MAC): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null };
  // The fixture states an option of its own; a reporter older than the brain states none.
  if (option === undefined) delete r.session.brain;
  else r.session.brain = option;
  r.userName = 'Ed';
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  return r;
}
const post = (w: W, token: string, r: Report) => request(w.app).post('/api/fleet/report').set('X-Podium-Token', token).send(r);
const status = (w: W, sid: string, token: string = w.ed.token) => request(w.app).get(`/api/fleet/sessions/${sid}/brain/status`).set('X-Podium-Token', token);
/** The key of Ed's laptop, as My reporters has it. */
const keyOf = async (w: W) => (await w.fleet.peers.reporters.ofOwner(w.ed.person.id))[0]!.key;
const setMode = async (w: W, mode: BrainMode) => w.edA.put(`/api/fleet/respond/brain/access/${encodeURIComponent(await keyOf(w))}`).set(H).send({ mode });

describe('a session has the brain only when every switch allows it', () => {
  it('is refused brain-off by default: the Admin flag, the machine and the person are all off until turned on', async () => {
    const w = await setup();
    await w.fleet.features.setFeature(BRAIN, false);
    expect((await post(w, w.ed.token, report('s1', undefined))).status).toBe(200);
    const out = await status(w, 's1');
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ ok: false, code: 'brain-off' });
    expect(typeof out.body.error).toBe('string');
  });

  it('is refused brain-off when only the Admin flag is off, whatever the machine and the person say, and on again when it is turned on', async () => {
    const w = await setup();
    expect((await post(w, w.ed.token, report('s1', 'memory'))).status).toBe(200);
    expect((await setMode(w, 'memory')).status).toBe(200);
    expect(await status(w, 's1')).toMatchObject({ status: 200, body: { ok: true, mode: 'memory' } });
    await w.fleet.features.setFeature(BRAIN, false);
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off', error: expect.stringContaining('Admin') });
    // Nothing is deleted: the person's mode is kept.
    expect((await w.storage.brainAccess.modesOf(w.ed.person.id)).map((m) => m.mode)).toEqual(['memory']);
    await w.fleet.features.setFeature(BRAIN, true);
    expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: 'memory' });
  });

  it('is refused brain-off when only the machine\'s option is off or absent', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'off'));
    await setMode(w, 'memory');
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off', error: expect.stringContaining('this machine') });
    // A reporter older than the brain states no option, and the server does not guess one.
    await post(w, w.ed.token, report('s1', undefined));
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off' });
  });

  it('is refused brain-off when only the person\'s mode is off, and the machine and the Admin allow memory', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    const out = await status(w, 's1');
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ ok: false, code: 'brain-off', error: expect.stringContaining('My reporters') });
    await setMode(w, 'sync');
    await setMode(w, 'off');
    expect((await status(w, 's1')).body.code).toBe('brain-off');
  });

  it('does the lower of the machine\'s option and the person\'s mode: off, then sync, then memory', async () => {
    const w = await setup();
    const cases: [BrainMode, BrainMode, BrainMode | 'off'][] = [['sync', 'memory', 'sync'], ['memory', 'sync', 'sync'], ['memory', 'memory', 'memory'], ['sync', 'sync', 'sync']];
    for (const [option, mode, want] of cases) {
      await post(w, w.ed.token, report('s1', option));
      await setMode(w, mode);
      expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: want });
    }
  });

  it('is refused no-person for a session with no person behind it, whatever the switches say', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    await setMode(w, 'memory');
    expect((await status(w, 's1')).status).toBe(200);
    // The session belongs to no one now (its person was deleted, or it predates sign-in): every switch is on and it is still refused.
    const row = (await w.storage.fleet.getSession('s1'))!;
    await w.storage.fleet.upsertSession({ ...row, owner: null, owner_id: null });
    const out = await status(w, 's1');
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ ok: false, code: 'no-person' });
    // The switches refuse no-person first, whatever else is off.
    await w.fleet.features.setFeature(BRAIN, false);
    expect((await status(w, 's1')).body.code).toBe('no-person');
    expect(await w.fleet.brain.decide('anything', null)).toMatchObject({ ok: false, status: 403, code: 'no-person' });
  });

  it('is refused no-person on a server with no sign-in, which has no people at all', async () => {
    const storage = openSqliteStorage(':memory:', NOW);
    const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW);
    await fleet.init();
    closers.push(() => fleet.close());
    await fleet.features.setFeature(BRAIN, true);
    const app = express();
    app.use('/api/fleet', createFleetRouter(fleet, { token: null, people: storage.people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
    expect((await request(app).post('/api/fleet/report').send(report('s1', 'memory'))).status).toBe(200);
    const out = await request(app).get('/api/fleet/sessions/s1/brain/status');
    expect(out.status).toBe(403);
    expect(out.body).toMatchObject({ ok: false, code: 'no-person' });
  });

  it('answers 404 for a session that does not exist and for one that is another person\'s', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    expect((await status(w, 'nope')).status).toBe(404);
    expect((await status(w, 's1', w.dana.token)).status).toBe(404);
  });

  it('forgets nothing it was not told: a server that has not heard the session since it started refuses until it reports', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    await setMode(w, 'memory');
    expect((await status(w, 's1')).status).toBe(200);
    w.fleet.brain.forget('s1');
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off' });
    await post(w, w.ed.token, report('s1', 'memory'));
    expect((await status(w, 's1')).status).toBe(200);
  });
});

describe('My reporters: the person sets the mode of their own reporters', () => {
  it('reads the reporters with the machine\'s option, the mode and what sessions do, and sets a mode only on one\'s own reporter', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const key = await keyOf(w);
    const read = await w.edA.get('/api/fleet/respond/brain/access');
    expect(read.body).toMatchObject({ on: true, reporters: [{ key, machine: 'ed-mbp', option: 'sync', mode: 'sync', on: false, effective: 'off' }], projects: [], agents: [] });
    expect(read.headers['cache-control']).toBe('no-store');
    expect((await setMode(w, 'memory')).body).toEqual({ ok: true, mode: 'memory', on: true });
    expect((await w.edA.get('/api/fleet/respond/brain/access')).body.reporters[0]).toMatchObject({ mode: 'memory', on: true, option: 'sync', effective: 'sync' });
    // The admin flag off: what sessions do is off, and the choice is kept.
    await w.fleet.features.setFeature(BRAIN, false);
    expect((await w.edA.get('/api/fleet/respond/brain/access')).body).toMatchObject({ on: false, reporters: [{ mode: 'memory', on: true, effective: 'off' }] });
    // Another person's reporter is not theirs to set, and is not found rather than refused.
    const danaA = await w.signIn('Dana', w.dana.token);
    expect((await danaA.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode: 'sync' })).status).toBe(404);
    expect((await danaA.get('/api/fleet/respond/brain/access')).body.reporters).toEqual([]);
    expect((await w.storage.brainAccess.modeOf(key)).mode).toBe('memory');
  });

  it('refuses a bad mode, a missing header, no sign-in and the admin secret', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(await keyOf(w))}`;
    expect((await w.edA.put(url).set(H).send({ mode: 'all' })).status).toBe(400);
    expect((await w.edA.put(url).set(H).send({})).status).toBe(400);
    expect((await w.edA.put(url).send({ mode: 'sync' })).status).toBe(403);
    expect((await request(w.app).put(url).set(H).send({ mode: 'sync' })).status).toBe(401);
    expect((await request(w.app).get('/api/fleet/respond/brain/access')).status).toBe(401);
    const adminA = request.agent(w.app);
    expect((await adminA.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Admin', token: SECRET })).status).toBe(200);
    expect((await adminA.get('/api/fleet/respond/brain/access')).status).toBe(403);
    expect((await adminA.put(url).set(H).send({ mode: 'sync' })).status).toBe(403);
  });
});

describe('a maintainer\'s permission for their agent to act', () => {
  it('is off until a maintainer gives it, per reporter and project, and ends when they stop being a maintainer', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const key = await keyOf(w);
    const shop = await w.storage.projects.create('shop', NOW);
    await w.storage.projects.assignGroup(shop.id, w.crew.id, NOW);
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(key)}/agents/${shop.id}`;
    const isMaintainer = (p: number, who: number) => w.storage.projects.maintainerOf(p, who);
    // A member who is not a maintainer cannot give it.
    expect((await w.edA.put(url).set(H).send({ allow: true })).body).toMatchObject({ code: 'not-a-maintainer' });
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(false);
    await w.storage.projects.appoint(shop.id, w.ed.person.id, NOW);
    expect((await w.edA.get('/api/fleet/respond/brain/access')).body).toMatchObject({ projects: [{ id: shop.id, name: 'shop' }], agents: [] });
    expect((await w.edA.put(url).set(H).send({ allow: true })).body).toEqual({ ok: true, allow: true });
    expect((await w.edA.get('/api/fleet/respond/brain/access')).body.agents).toEqual([{ reporterKey: key, projectId: shop.id }]);
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(true);
    // Another reporter has no permission, and neither has another project.
    expect(await w.fleet.brain.agentMayMaintain('other', w.ed.person.id, shop.id, isMaintainer)).toBe(false);
    // Leaving the role ends the permission, and the page no longer lists it.
    await w.storage.projects.unappoint(shop.id, w.ed.person.id, NOW);
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(false);
    expect((await w.edA.get('/api/fleet/respond/brain/access')).body).toMatchObject({ projects: [], agents: [] });
    expect((await w.edA.put(url).set(H).send({ allow: 'yes' })).status).toBe(400);
    expect((await w.edA.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}/agents/x`).set(H).send({ allow: true })).status).toBe(400);
  });
});

describe('a permission that outlives the role or the owner', () => {
  async function granted() {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const key = await keyOf(w);
    const shop = await w.storage.projects.create('shop', NOW);
    await w.storage.projects.assignGroup(shop.id, w.crew.id, NOW);
    await w.storage.projects.appoint(shop.id, w.ed.person.id, NOW);
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(key)}/agents/${shop.id}`;
    const isMaintainer = (p: number, who: number) => w.storage.projects.maintainerOf(p, who);
    expect((await w.edA.put(url).set(H).send({ allow: true })).status).toBe(200);
    return { w, key, shop, url, isMaintainer };
  }

  it('lets a person who left the project take back what they gave, and a later return as maintainer does not bring it back', async () => {
    const { w, key, shop, url, isMaintainer } = await granted();
    await w.storage.projects.unappoint(shop.id, w.ed.person.id, NOW);
    // Granting needs the role, taking back does not.
    expect((await w.edA.put(url).set(H).send({ allow: true })).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.edA.put(url).set(H).send({ allow: false })).body).toEqual({ ok: true, allow: false });
    expect(await w.storage.brainAccess.agentMayAct(key, shop.id, w.ed.person.id)).toBe(false);
    await w.storage.projects.appoint(shop.id, w.ed.person.id, NOW);
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(false);
  });

  it('does not let the next owner of a reporter inherit what the first owner allowed, until they allow it themselves', async () => {
    const { w, key, shop, isMaintainer } = await granted();
    // The reporter now belongs to Dora, who maintains the project too.
    const dora = (await w.storage.people.createPerson('Dora', [w.crew.id], NOW)).person;
    await w.storage.projects.appoint(shop.id, dora.id, NOW);
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(true);
    expect(await w.fleet.brain.agentMayMaintain(key, dora.id, shop.id, isMaintainer)).toBe(false);
    await w.storage.brainAccess.setAgentMayAct(dora.id, key, shop.id, true, NOW + 1);
    expect(await w.fleet.brain.agentMayMaintain(key, dora.id, shop.id, isMaintainer)).toBe(true);
    // The permission is Dora's now, not Ed's.
    expect(await w.fleet.brain.agentMayMaintain(key, w.ed.person.id, shop.id, isMaintainer)).toBe(false);
  });
});

describe('turning the brain off keeps the mode the person chose', () => {
  it('shows the chosen mode while off, and turning it on again returns to it, with the gate off in between', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(await keyOf(w))}`;
    const row = async () => (await w.edA.get('/api/fleet/respond/brain/access')).body.reporters[0];
    // Nothing chosen yet: Sync, off.
    expect(await row()).toMatchObject({ mode: 'sync', on: false, effective: 'off' });
    expect((await w.edA.put(url).set(H).send({ on: true })).body).toMatchObject({ ok: true, on: true, mode: 'sync' });
    expect((await w.edA.put(url).set(H).send({ mode: 'memory' })).body).toMatchObject({ mode: 'memory', on: true });
    expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: 'memory' });
    expect((await w.edA.put(url).set(H).send({ on: false })).body).toMatchObject({ ok: true, on: false, mode: 'memory' });
    // Off: the chosen mode is still shown, and the gate refuses brain-off.
    expect(await row()).toMatchObject({ mode: 'memory', on: false, effective: 'off' });
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off' });
    expect((await w.edA.put(url).set(H).send({ on: true })).body).toMatchObject({ on: true, mode: 'memory' });
    expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: 'memory' });
    // A mode set as off by the older form keeps the choice too, and a bad body is refused.
    expect((await w.edA.put(url).set(H).send({ mode: 'off' })).body).toMatchObject({ on: false, mode: 'memory' });
    expect((await w.edA.put(url).set(H).send({ on: 'yes' })).status).toBe(400);
  });
});

describe('the stream tells every console that the brain changed, with a counter and nothing else (#1395)', () => {
  /** What the stream's `brain` events carried since the call. */
  const watch = (w: W) => {
    const seen: unknown[] = [];
    vi.spyOn((w.fleet as unknown as { hub: { broadcast: (e: string, d: unknown) => void } }).hub, 'broadcast').mockImplementation((e, d) => {
      if (e === 'brain-access') seen.push(d);
    });
    return async () => {
      await new Promise((r) => setTimeout(r, 20));
      return seen.splice(0);
    };
  };

  it('sends a counter when a reporter states an option it had not, or a different one, and not when it states the same again', async () => {
    const w = await setup();
    const drain = watch(w);
    await post(w, w.ed.token, report('s1', 'memory'));
    expect(await drain()).toEqual([{ rev: 1 }]);
    await post(w, w.ed.token, report('s1', 'memory'));
    await post(w, w.ed.token, report('s2', 'memory'));
    expect(await drain()).toEqual([]);
    await post(w, w.ed.token, report('s1', 'sync'));
    expect(await drain()).toEqual([{ rev: 2 }]);
    // A reporter older than the brain states nothing, so nothing is known and nothing changed.
    await post(w, w.ed.token, report('s3', undefined));
    expect(await drain()).toEqual([]);
  });

  it('sends a counter after a mode is saved and after a maintainer gives or takes back the permission, and never what was set', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const key = await keyOf(w);
    const shop = await w.storage.projects.create('shop', NOW);
    await w.storage.projects.assignGroup(shop.id, w.crew.id, NOW);
    await w.storage.projects.appoint(shop.id, w.ed.person.id, NOW);
    const drain = watch(w);
    expect((await setMode(w, 'memory')).status).toBe(200);
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(key)}/agents/${shop.id}`;
    expect((await w.edA.put(url).set(H).send({ allow: true })).status).toBe(200);
    expect((await w.edA.put(url).set(H).send({ allow: false })).status).toBe(200);
    const out = (await drain()) as { rev: number }[];
    expect(out).toHaveLength(3);
    expect(out.every((x) => Object.keys(x).join() === 'rev')).toBe(true);
    expect(out[2]!.rev).toBeGreaterThan(out[0]!.rev);
    // A refused save changes nothing, so it tells nobody.
    expect((await w.edA.put(url).set(H).send({ allow: 'yes' })).status).toBe(400);
    expect(await drain()).toEqual([]);
  });
});
