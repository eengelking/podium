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
import { RELEASE_LINES } from './releaseLines.js';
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
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;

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
  // Inside the brain's three-version window (SPEC 13.7); the shared fixture's version is older than the brain.
  r.reporter = { ...r.reporter, version: CURRENT };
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
    expect((await setMode(w, 'memory')).body).toEqual({ ok: true, mode: 'memory', on: true, access: 'read', syncDirection: 'off' });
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

  it('reads and sets what the agents of a reporter may do, read until chosen, apart from the mode, and tells the Maintainer tab whether the reporter can write (#1401)', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    const key = await keyOf(w);
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(key)}`;
    const row = async () => (await w.edA.get('/api/fleet/respond/brain/access')).body.reporters[0];
    expect(await row()).toMatchObject({ access: 'read', on: false, canWrite: false });
    // The access alone is a choice that turns nothing on, and it keeps the mode.
    expect((await w.edA.put(url).set(H).send({ access: 'readwrite' })).body).toEqual({ ok: true, mode: 'sync', on: false, access: 'readwrite', syncDirection: 'off' });
    expect(await row()).toMatchObject({ access: 'readwrite', on: false, effective: 'off', canWrite: false });
    expect((await setMode(w, 'memory')).body).toEqual({ ok: true, mode: 'memory', on: true, access: 'readwrite', syncDirection: 'off' });
    expect(await row()).toMatchObject({ access: 'readwrite', mode: 'memory', on: true, effective: 'memory', canWrite: true });
    // Mode and access together, and Read takes the writing away at once.
    expect((await w.edA.put(url).set(H).send({ mode: 'sync', access: 'read' })).body).toEqual({ ok: true, mode: 'sync', on: true, access: 'read', syncDirection: 'off' });
    expect(await row()).toMatchObject({ access: 'read', canWrite: false });
    // The grant a session gets carries it, and Off keeps the choice.
    await w.fleet.brain.noteReport('s1', { reporterKey: key, personId: w.ed.person.id, option: 'memory' });
    expect(await w.fleet.brain.decide('s1', w.ed.person.id)).toMatchObject({ ok: true, access: 'read' });
    await w.edA.put(url).set(H).send({ access: 'readwrite', on: false });
    expect((await w.storage.brainAccess.modeOf(key))).toMatchObject({ on: false, access: 'readwrite' });
    // A value that is neither, and another person's reporter.
    expect((await w.edA.put(url).set(H).send({ access: 'write' })).status).toBe(400);
    expect((await w.edA.put(url).set(H).send({ access: 7 })).body).toMatchObject({ path: '$.access' });
    const danaA = await w.signIn('Dana', w.dana.token);
    expect((await danaA.put(url).set(H).send({ access: 'readwrite' })).status).toBe(404);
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
    // The permission is for a reporter that its person set to Read and write: its agents cannot use a maintainer's tools at Read, so it is refused there (#1404).
    expect((await w.edA.put(url).set(H).send({ allow: true })).body).toMatchObject({ code: 'read-only' });
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'readwrite', NOW);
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
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'readwrite', NOW);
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

describe('turning the brain off resets the mode and the folder sync (#1689)', () => {
  it('goes back to Sync with folder sync off, keeps the access, and turning it on again brings back neither', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(await keyOf(w))}`;
    const row = async () => (await w.edA.get('/api/fleet/respond/brain/access')).body.reporters[0];
    // Nothing chosen yet: Sync, off.
    expect(await row()).toMatchObject({ mode: 'sync', on: false, effective: 'off' });
    expect((await w.edA.put(url).set(H).send({ on: true })).body).toMatchObject({ ok: true, on: true, mode: 'sync' });
    expect((await w.edA.put(url).set(H).send({ mode: 'memory' })).body).toMatchObject({ mode: 'memory', on: true });
    expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: 'memory' });
    await w.edA.put(url).set(H).send({ access: 'readwrite', syncDirection: 'both' });
    expect((await w.edA.put(url).set(H).send({ on: false })).body).toMatchObject({ ok: true, on: false, mode: 'sync', access: 'readwrite', syncDirection: 'off' });
    expect(await row()).toMatchObject({ mode: 'sync', on: false, effective: 'off', syncDirection: 'off', access: 'readwrite' });
    expect((await status(w, 's1')).body).toMatchObject({ code: 'brain-off' });
    expect((await w.edA.put(url).set(H).send({ on: true })).body).toMatchObject({ on: true, mode: 'sync', syncDirection: 'off', access: 'readwrite' });
    expect((await status(w, 's1')).body).toMatchObject({ ok: true, mode: 'sync' });
    // A folder sync sent for a machine whose brain is off is refused and nothing of the request is kept, so turning it on syncs nothing (#1689).
    await w.edA.put(url).set(H).send({ on: false });
    for (const body of [{ syncDirection: 'both' }, { syncDirection: 'pull', access: 'read' }, { on: false, syncDirection: 'pull' }, { mode: 'off', syncDirection: 'both' }]) {
      const res = await w.edA.put(url).set(H).send(body);
      expect([res.status, res.body.path]).toEqual([400, '$.syncDirection']);
    }
    expect(await row()).toMatchObject({ on: false, syncDirection: 'off', access: 'readwrite' });
    expect((await w.edA.put(url).set(H).send({ syncDirection: 'off' })).status).toBe(200);
    // Turning it on in the same request is a real choice.
    expect((await w.edA.put(url).set(H).send({ on: true, syncDirection: 'pull' })).body).toMatchObject({ on: true, syncDirection: 'pull' });
    // A mode set as off by the older form resets the same way, and a bad body is refused.
    await w.edA.put(url).set(H).send({ mode: 'memory', syncDirection: 'pull' });
    expect((await w.edA.put(url).set(H).send({ mode: 'off' })).body).toMatchObject({ on: false, mode: 'sync', syncDirection: 'off' });
    expect((await w.edA.put(url).set(H).send({ on: 'yes' })).status).toBe(400);
  });

  it('starts a brain turned on from off in Sync with no folder sync, whatever a row turned off before that rule still holds', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    const key = await keyOf(w);
    const url = `/api/fleet/respond/brain/access/${encodeURIComponent(key)}`;
    // What such a row reads as: off, with Memory chosen and a folder sync.
    await w.storage.brainAccess.setSyncDirection(w.ed.person.id, key, 'both', NOW);
    vi.spyOn(w.storage.brainAccess, 'modeOf').mockResolvedValueOnce({ personId: w.ed.person.id, mode: 'off', chosen: 'memory', on: false, access: 'read' });
    expect((await w.edA.put(url).set(H).send({ on: true })).body).toMatchObject({ on: true, mode: 'sync', syncDirection: 'off' });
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
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'readwrite', NOW);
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

describe('what a reporter says of its offline copy and outbox reaches its person alone (#1693)', () => {
  const NAME = 'Secret memory name 1693';
  const state = { line: 'brain offline copy, Nov 25', copy: { at: NOW - 1000, memories: 4 }, waiting: 1, outbox: [{ name: NAME, kind: 'save' as const, at: NOW - 500 }] };
  /** A report that says `brainState`. */
  const saying = (sid: string, brainState: unknown): Report => {
    const r = report(sid, 'memory');
    r.session = { ...r.session, ...(brainState === undefined ? {} : { brainState: brainState as Report['session']['brainState'] }) };
    return r;
  };
  const access = async (a: ReturnType<typeof request.agent>) => (await a.get('/api/fleet/respond/brain/access')).body;

  it('is answered to the owner, keeps the last value when a report says nothing, and wakes a console only when it changed', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    expect((await access(w.edA)).reporters[0]).toMatchObject({ status: null, outbox: 0, state: 'reporting', lastSeenAt: NOW });
    const sent: unknown[] = [];
    vi.spyOn((w.fleet as unknown as { hub: { broadcast: (e: string, d: unknown) => void } }).hub, 'broadcast').mockImplementation((e, d) => void sent.push([e, d]));
    const woke = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return sent.splice(0).filter((x) => (x as [string])[0] === 'brain-access').length;
    };
    expect((await post(w, w.ed.token, saying('s1', state))).status).toBe(200);
    expect(await woke()).toBe(1);
    await post(w, w.ed.token, saying('s1', state));
    await post(w, w.ed.token, report('s1', 'memory'));
    expect(await woke()).toBe(0);
    const body = await access(w.edA);
    expect(body).toMatchObject({ serverTime: NOW, indexing: true });
    expect(body.reporters[0]).toMatchObject({ outbox: 1, status: { ...state, reportedAt: NOW } });
    await post(w, w.ed.token, saying('s1', { copy: null, waiting: 0, outbox: [] }));
    expect(await woke()).toBe(1);
    expect((await access(w.edA)).reporters[0]).toMatchObject({ outbox: 0, status: { line: null, copy: null, waiting: 0, outbox: [] } });
    // The index building, and then built, each wake a console too.
    await w.fleet.brainSearch.rebuild();
    expect(await woke()).toBe(2);
    expect((await access(w.edA)).indexing).toBe(false);
  });

  it('is in no session record, no wall data, no stream event, no log and no other person\'s answer', async () => {
    const w = await setup();
    const sent: unknown[] = [];
    vi.spyOn((w.fleet as unknown as { hub: { broadcast: (e: string, d: unknown) => void } }).hub, 'broadcast').mockImplementation((e, d) => void sent.push([e, d]));
    await post(w, w.ed.token, saying('s1', state));
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toContain(NAME);
    expect(JSON.stringify(await w.fleet.db.getSession('s1'))).not.toContain(NAME);
    expect(JSON.stringify(await w.fleet.state())).not.toContain(NAME);
    expect(JSON.stringify(await access(await w.signIn('Dana', w.dana.token)))).not.toContain(NAME);
    // A reporter that is now another person's is not served what the first one left.
    const key = await keyOf(w);
    await w.storage.brainAccess.setStatus(w.dana.person.id, key, { line: null, ...{ copy: null, waiting: 1, outbox: state.outbox } }, NOW);
    expect(JSON.stringify(await access(w.edA))).not.toContain(NAME);
  });

  it('stores a copy whose time alone moved without waking a console (#1693)', async () => {
    const w = await setup();
    await post(w, w.ed.token, saying('s1', state));
    const woke = vi.spyOn(w.fleet, 'brainAccessChanged');
    await post(w, w.ed.token, saying('s1', { ...state, copy: { at: NOW - 10, memories: 4 } }));
    expect(woke).not.toHaveBeenCalled();
    expect((await access(w.edA)).reporters[0].status.copy).toEqual({ at: NOW - 10, memories: 4 });
    await post(w, w.ed.token, saying('s1', { ...state, copy: { at: NOW - 10, memories: 5 } }));
    expect(woke).toHaveBeenCalledTimes(1);
  });

  it('is deleted when the reporter states the brain off, on a change and on the first statement after a restart (#1693)', async () => {
    const w = await setup();
    await post(w, w.ed.token, saying('s1', state));
    const key = await keyOf(w);
    const woke = vi.spyOn(w.fleet, 'brainAccessChanged');
    const cleared = vi.spyOn(w.storage.brainAccess, 'clearStatus');
    await post(w, w.ed.token, report('s1', 'off'));
    expect((await access(w.edA)).reporters[0]).toMatchObject({ status: null, outbox: 0 });
    // Woken for the option, and again once the names are gone.
    expect(woke).toHaveBeenCalledTimes(2);
    await post(w, w.ed.token, report('s1', 'off'));
    expect(cleared).toHaveBeenCalledTimes(1);
    // A restarted server has heard no option: the first `off` deletes what was stored before it.
    await w.storage.brainAccess.setStatus(w.ed.person.id, key, { ...state }, NOW);
    (w.fleet.brain as unknown as { options: Map<string, string> }).options.clear();
    await post(w, w.ed.token, report('s1', 'off'));
    expect((await access(w.edA)).reporters[0].status).toBeNull();
  });

  it('is not kept from a hooks reporter, and the admin secret cannot report at all', async () => {
    const w = await setup();
    const wrote = vi.spyOn(w.storage.brainAccess, 'setStatus');
    expect((await post(w, SECRET, saying('s1', state))).status).toBe(401);
    const byHooks = saying('s2', state);
    byHooks.reporter = { ...byHooks.reporter, hostSurface: 'settings-hooks' };
    expect((await post(w, w.ed.token, byHooks)).status).toBe(200);
    expect(wrote).not.toHaveBeenCalled();
  });
});

describe('the brain search and tags routes (#1399)', () => {
  const search = (w: W, sid: string, body: unknown, token: string = w.ed.token) => request(w.app).post(`/api/fleet/sessions/${sid}/brain/search`).set('X-Podium-Token', token).send(body as object);
  const tags = (w: W, sid: string, token: string = w.ed.token) => request(w.app).get(`/api/fleet/sessions/${sid}/brain/tags`).set('X-Podium-Token', token);
  const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;

  async function ready() {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    await setMode(w, 'memory');
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: { type: 'user', name: 'Prefers tabs', description: 'editing', body: 'Use tabs always. SECRETBODY', tags: ['style'], resources: [] }, author: AGENT }, NOW);
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.dana.person.id, projectId: null, content: { type: 'user', name: 'Danas tabs', description: 'x', body: 'tabs', tags: ['danas'], resources: [] }, author: AGENT }, NOW);
    return w;
  }

  it('says indexing with Retry-After until the index is built, then finds the person\'s own memory and no one else\'s, with a summary and no body', async () => {
    const w = await ready();
    const waiting = await search(w, 's1', { query: 'tabs' });
    expect(waiting.status).toBe(503);
    expect(waiting.headers['retry-after']).toBe('5');
    expect(waiting.body).toMatchObject({ ok: false, code: 'indexing' });
    await w.fleet.brainSearch.start();
    const out = await search(w, 's1', { query: 'tabs' });
    expect(out.status).toBe(200);
    expect(out.body.items.map((i: { name: string }) => i.name)).toEqual(['Prefers tabs']);
    expect(out.body).toMatchObject({ ok: true, more: false, cursor: null });
    expect(JSON.stringify(out.body)).not.toContain('SECRETBODY');
    expect((await tags(w, 's1')).body).toEqual({ ok: true, tags: [{ tag: 'style', count: 1 }] });
  });

  it('leaves one search entry in the memory log for each search, with the ids it returned and never the query, in the searcher\'s own log only, and none for a refused search (#1427)', async () => {
    const w = await ready();
    expect((await search(w, 's1', { query: 'tabs' })).status).toBe(503);
    await w.fleet.brainSearch.start();
    const hit = await search(w, 's1', { query: 'tabs SECRETQUERY' });
    expect(hit.status).toBe(200);
    expect((await search(w, 's1', { query: 'zzzz nothing' })).body.items).toEqual([]);
    expect((await search(w, 's1', { query: 'tabs', cursor: 'nonsense' })).status).toBe(400);
    await w.fleet.flush();
    const log = await w.storage.brain.personLog(w.ed.person.id);
    expect(log.rows.map((e) => [e.act, e.memoryId, e.sessionId, e.personId, e.loaded])).toEqual([
      ['search', null, 's1', w.ed.person.id, []],
      ['search', null, 's1', w.ed.person.id, [hit.body.items[0].id]],
    ]);
    expect(JSON.stringify(log)).not.toContain('SECRETQUERY');
    expect((await w.storage.brain.personLog(w.dana.person.id)).total).toBe(0);
  });

  it('is refused like status is: brain-off, no-person, not found, and for the admin secret', async () => {
    const w = await ready();
    await w.fleet.brainSearch.start();
    await setMode(w, 'off');
    expect(await search(w, 's1', { query: 'tabs' })).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    expect((await tags(w, 's1')).body.code).toBe('brain-off');
    await setMode(w, 'memory');
    expect((await search(w, 'nope', { query: 'tabs' })).status).toBe(404);
    expect((await search(w, 's1', { query: 'tabs' }, w.dana.token)).status).toBe(404);
    expect((await tags(w, 's1', w.dana.token)).status).toBe(404);
    // The admin secret has no person behind it, so it reads nothing of anyone's.
    expect((await search(w, 's1', { query: 'tabs' }, SECRET)).status).toBeGreaterThanOrEqual(401);
    expect((await tags(w, 's1', SECRET)).status).toBeGreaterThanOrEqual(401);
  });

  it('refuses input it does not take with invalid, and a cursor it did not give', async () => {
    const w = await ready();
    await w.fleet.brainSearch.start();
    for (const body of [{}, { query: 5 }, { query: 'x', type: 'bogus' }, { query: 'x', kind: 'both' }, { query: 'x', tags: 'a' }, { query: 'x', tags: [1] }, { query: 'x', exclude: [1] }, { query: 'x', limit: 'ten' }]) {
      expect(await search(w, 's1', body), JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    }
    expect(await search(w, 's1', { query: 'tabs', cursor: 'nonsense' })).toMatchObject({ status: 400, body: { code: 'invalid' } });
  });

  it('takes every filter and pages with the cursor it gave', async () => {
    const w = await ready();
    for (let i = 0; i < 3; i++) await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: { type: 'user', name: `Note ${i}`, description: '', body: 'pagetext', tags: ['p'], resources: [] }, author: AGENT }, NOW + i + 1);
    await w.fleet.brainSearch.start();
    const first = await search(w, 's1', { query: 'pagetext', limit: 2, type: 'user', kind: 'personal', globalOnly: true, tags: ['p'], exclude: ['x'] });
    expect(first.body.items).toHaveLength(2);
    expect(first.body.more).toBe(true);
    const second = await search(w, 's1', { query: 'pagetext', limit: 2, type: 'user', kind: 'personal', globalOnly: true, tags: ['p'], cursor: first.body.cursor });
    expect(second.body.items).toHaveLength(1);
    expect(second.body.more).toBe(false);
  });

  it('refuses the admin secret, with no read of anyone\'s memory to tell about', async () => {
    const w = await ready();
    await w.fleet.brainSearch.start();
    expect((await search(w, 's1', { query: 'tabs' }, SECRET)).status).toBe(401);
    expect((await search(w, 's1', { query: 'tabs', reference: 'server/src/x.ts' })).body.items).toEqual([]);
  });
});

describe('the brain search routes fail as the server does (#1399)', () => {
  it('answers 500 for a failure that is not the index waiting or an input it refuses, and says indexing again after a build that failed', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'memory'));
    await setMode(w, 'memory');
    const call = () => request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'x' });
    const boom = vi.spyOn(w.fleet.brainSearch, 'search').mockRejectedValue(new Error('the index broke'));
    expect((await call()).status).toBe(500);
    boom.mockRestore();
    // A build that failed leaves the index waiting, and the route says so with Retry-After.
    vi.spyOn(w.storage.brain, 'indexBatch').mockRejectedValue(new Error('the store went away'));
    await expect(w.fleet.brainSearch.start()).rejects.toThrow('the store went away');
    const waiting = await call();
    expect(waiting.status).toBe(503);
    expect(waiting.headers['retry-after']).toBe('5');
    expect(waiting.body.code).toBe('indexing');
    w.fleet.brainSearch.stop();
  });
});

describe('an agent reads only the project its session is in (SPEC 13.3, #1399)', () => {
  it('gives a person who is a member of two projects, in a session of one of them, nothing of the other: search, tags and the store check', async () => {
    const w = await setup();
    const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
    const r = report('s1', 'memory');
    r.session.originRepo = 'alpha';
    await post(w, w.ed.token, r);
    await setMode(w, 'memory');
    const alpha = (await w.storage.projects.projectOfSession('s1'))!.projectId!;
    const beta = (await w.storage.projects.resolveName('beta', NOW)).project.id;
    const crew = w.crew.id;
    await w.storage.projects.assignGroup(alpha, crew, NOW);
    await w.storage.projects.assignGroup(beta, crew, NOW);
    const mem = (projectId: number, kind: 'project' | 'personal', name: string, tag: string) =>
      w.storage.brain.createMemory({ kind, ...(kind === 'personal' ? { ownerId: w.ed.person.id } : {}), projectId, content: { type: kind === 'project' ? 'project' : 'feedback', name, description: '', body: 'sharedword', tags: [tag], resources: [] }, author: AGENT } as never, NOW);
    const inAlpha = await mem(alpha, 'project', 'alpha fact', 'alphatag');
    const inBeta = await mem(beta, 'project', 'beta fact', 'betatag');
    const mineBeta = await mem(beta, 'personal', 'beta mine', 'betamine');
    await w.fleet.brainSearch.start();
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'sharedword', limit: 50 });
    expect(found.body.items.map((i: { name: string }) => i.name)).toEqual(['alpha fact']);
    const tags = await request(w.app).get('/api/fleet/sessions/s1/brain/tags').set('X-Podium-Token', w.ed.token);
    expect(tags.body.tags).toEqual([{ tag: 'alphatag', count: 1 }]);
    // The same reader at the store: nothing of the other project, even asked for by id.
    const reader = { personId: w.ed.person.id, projectId: alpha, memberOf: [alpha] };
    expect((await w.storage.brain.readableSummaries(reader, [inAlpha.id, inBeta.id, mineBeta.id])).map((s) => s.name)).toEqual(['alpha fact']);
    w.fleet.brainSearch.stop();
  });
});

describe('the Brain column\'s facts and a refused reporter (#1693)', () => {
  const access = async (a: ReturnType<typeof request.agent>) => (await a.get('/api/fleet/respond/brain/access')).body;

  /** Ed's laptop, then refused from the address it reported from, as a token reporter is after the server is updated. */
  async function refused(kind: 'certificate' | null = null) {
    const w = await setup();
    await post(w, w.ed.token, report('s1', undefined));
    // The harness reports with a certificate. A reporter from before the update has none on record.
    const lookup = w.fleet.peers.reporters;
    const real = lookup.ofOwnerSeen.bind(lookup);
    if (kind === null) vi.spyOn(lookup, 'ofOwnerSeen').mockImplementation(async (id, at) => (await real(id, at)).map((r) => ({ ...r, credentialKind: null })));
    for (const source of ['::ffff:127.0.0.1', '127.0.0.1', '::1']) await w.storage.reporters.noteRefusedToken({ personId: w.ed.person.id, source, reason: 'refused over HTTP' }, NOW + 1000);
    const key = (await access(w.edA)).reporters[0].key as string;
    return { ...w, key };
  }

  it('says which reporter is refused, and refuses every change to it', async () => {
    const w = await refused();
    expect((await access(w.edA)).reporters[0]).toMatchObject({ refused: true, harness: 'claude-code', folders: { moved: [], first: [], noproject: [] } });
    const url = (path: string) => `/api/fleet/respond${path}`;
    const k = encodeURIComponent(w.key);
    const tries = [
      w.edA.put(url(`/brain/access/${k}`)).set(H).send({ on: true }),
      w.edA.put(url(`/brain/access/${k}/agents/1`)).set(H).send({ allow: true }),
      w.edA.put(url('/brain/sync/import-ask')).set(H).send({ reporterKey: w.key, ask: true }),
      w.edA.put(url('/brain/sync/folders')).set(H).send({ reporterKey: w.key, harness: 'claude-code', folderId: 'f1', pinnedOnly: true }),
      w.edA.post(url('/brain/sync/folders/relink')).set(H).send({ reporterKey: w.key, harness: 'claude-code', folderId: 'f1', to: 'f2' }),
      w.edA.put(url(`/brain/projects/access/${k}`)).set(H).send({ directory: 'd', name: 'n' }),
      w.edA.delete(url(`/brain/projects/access/${k}?directory=d`)).set(H),
    ];
    for (const res of await Promise.all(tries)) expect([res.status, res.body.code]).toEqual([403, 'reporter-refused']);
    expect((await access(w.edA)).reporters[0]).toMatchObject({ on: false, importAsked: false });
  });

  it('never calls a reporter that signs in with a certificate refused, whatever name its address was refused under (#1693)', async () => {
    const w = await refused('certificate');
    expect((await access(w.edA)).reporters[0]).toMatchObject({ refused: false });
    const res = await w.edA.put(`/api/fleet/respond/brain/access/${encodeURIComponent(w.key)}`).set(H).send({ on: true });
    expect(res.status).toBe(200);
  });

  it('names the folders that moved and those with no project, the person\'s own only', async () => {
    const w = await setup();
    await post(w, w.ed.token, report('s1', 'sync'));
    const key = (await access(w.edA)).reporters[0].key as string;
    const note = { label: 'The a memory folder', files: 1, present: true, projectId: null, missing: [] };
    await w.storage.brain.noteSyncFolder({ reporterKey: key, harness: 'claude-code', folderId: 'a' }, w.ed.person.id, note, NOW);
    await w.storage.brain.noteSyncFolder({ reporterKey: key, harness: 'claude-code', folderId: 'b' }, w.ed.person.id, { ...note, label: 'The b memory folder', present: false }, NOW);
    expect((await access(w.edA)).reporters[0]).toMatchObject({ refused: false, folders: { moved: ['b'], first: [], noproject: ['a'] } });
    expect((await access(await w.signIn('Dana', w.dana.token))).reporters).toEqual([]);
  });
});
