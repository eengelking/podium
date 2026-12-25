// The requests to a project's maintainers, a maintainer's own acts, flags and the asks to maintain, over HTTP (#1404, SPEC 13.3, 13.7, 13.11 and 13.13, DECISIONS 82, the board of the project requests): who may send, read and
// decide, what a stale request does, who is told and in what words, and what an Admin who is not a member can and cannot do.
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
import { BrainError, type BrainContentIn } from '../storage/brainRows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const WEB = '/api/fleet/respond/brain';
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const GONE = '00000000-0000-4000-8000-000000000000';
const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'project', name, description: `about ${name}`, body: `the body of ${name}`, tags: [], resources: [], ...over });
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;

/**
 * Crew has the project `shop`: Ed is its maintainer, Dana and Mara are members, Rita is an Admin and a member, so a maintainer. Root is an Admin in no group, Eve is in none. Solo has Dana and Mara and the project `lab`, which has no
 * maintainer. Ed's session s1, Dana's s2 and Rita's s3 are in `shop`, each of a reporter set to Read and write.
 */
async function setup(lines: string[] = [], readLiveMs?: number) {
  const storage = openSqliteStorage(':memory:', NOW);
  let clock = NOW;
  const tick = (ms: number) => (clock += ms);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:', readLiveMs }, () => clock, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), logger: createLogger({ format: 'json', level: 'debug', write: (l) => void lines.push(l) }), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const solo = await people.createGroup('Solo');
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id, solo.id]);
  const mara = await people.createPerson('Mara', [crew.id, solo.id]);
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const root = await people.createPerson('Root', [admins.id]);
  const eve = await people.createPerson('Eve');
  await fleet.features.setFeature(BRAIN, true);
  const shop = await storage.projects.create('shop', NOW);
  const lab = await storage.projects.create('lab', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.assignGroup(lab.id, solo.id, NOW);
  await storage.projects.appoint(shop.id, ed.person.id, NOW);

  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), mara: await signIn('Mara', mara.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), eve: await signIn('Eve', eve.token), secret: await signIn('Admin', SECRET) };

  const report = async (sid: string, repo: string | null, who: { name: string; token: string; machine: string }) => {
    const r = fixtureReport();
    r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: 'memory' };
    if (repo) r.session.originRepo = repo;
    else delete r.session.originRepo;
    r.userName = who.name;
    r.reporter = { ...r.reporter, version: CURRENT };
    r.machine = { name: who.machine, id: `${who.machine}-0000001`, os: 'macOS 27.0.1' };
    const res = await request(app).post('/api/fleet/report').set('X-Podium-Token', who.token).send(r);
    expect(res.status).toBe(200);
    return res;
  };
  const sessions = { ed: { name: 'Ed', token: ed.token, machine: 'ed-mbp' }, dana: { name: 'Dana', token: dana.token, machine: 'dana-mbp' }, rita: { name: 'Rita', token: rita.token, machine: 'rita-mbp' } };
  await report('s1', 'shop', sessions.ed);
  await report('s2', 'shop', sessions.dana);
  await report('s3', 'shop', sessions.rita);
  const keyOf = async (personId: number) => (await fleet.peers.reporters.ofOwner(personId))[0]!.key;
  for (const [who, p] of [['ed', ed], ['dana', dana], ['rita', rita]] as const) {
    expect((await as[who].put(`${WEB}/access/${encodeURIComponent(await keyOf(p.person.id))}`).set(H).send({ mode: 'memory', access: 'readwrite' })).status).toBe(200);
  }
  await fleet.brainSearch.start();

  const url = (sid: string, path: string) => `/api/fleet/sessions/${sid}/brain/${path}`;
  const agent = (token: string, sid: string) => ({
    get: (path: string) => request(app).get(url(sid, path)).set('X-Podium-Token', token),
    post: (path: string, body: unknown = {}) => request(app).post(url(sid, path)).set('X-Podium-Token', token).send(body as object),
    put: (path: string, body: unknown = {}) => request(app).put(url(sid, path)).set('X-Podium-Token', token).send(body as object),
    delete: (path: string, body?: object) => request(app).delete(url(sid, path)).set('X-Podium-Token', token).send(body),
  });
  const agents = { ed: agent(ed.token, 's1'), dana: agent(dana.token, 's2'), rita: agent(rita.token, 's3') };
  /** Gives the agents of a person's reporter the maintainer's permission for a project, as My reporters does. */
  const permit = async (who: 'ed' | 'rita', personId: number, projectId: number, allow = true) => as[who].put(`${WEB}/access/${encodeURIComponent(await keyOf(personId))}/agents/${projectId}`).set(H).send({ allow });

  const shared = (name: string, over: Partial<BrainContentIn> = {}, projectId = shop.id) => storage.brain.createMemory({ kind: 'project', projectId, content: text(name, over), author: AGENT }, NOW);
  const mine = (personId: number, name: string) => storage.brain.createMemory({ kind: 'personal', ownerId: personId, projectId: shop.id, content: text(name, { type: 'feedback' }), author: AGENT }, NOW);
  const notices = async (who: keyof typeof as) => (await as[who].get(`${WEB}/project-notices`)).body.notices as { head: string; rest: string; text: string; kind: string; severity: string; link: { label: string; page: string } | null }[];
  const send = (who: keyof typeof as, projectId: number, body: unknown) => as[who].post(`${WEB}/projects/${projectId}/requests`).set(H).send(body as object);
  const decide = (who: keyof typeof as, id: string, body: unknown) => as[who].post(`${WEB}/requests/${id}/decide`).set(H).send(body as object);
  const logged = async () => (await people.listLog({ page: 1, pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail] as const).reverse();
  return { app, storage, fleet, people, as, ed, dana, mara, rita, root, eve, shop, lab, crew, solo, agents, permit, shared, mine, notices, send, decide, logged, report, sessions, keyOf, tick };
}
type W = Awaited<ReturnType<typeof setup>>;

const REASON = 'The old wording is wrong now.';

describe('sending a request', () => {
  it('is bound to the version it was made from, leaves the memory as it is, and tells the sender and the maintainers in words with no text', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body', reason: 'Support asked twice.' });
    expect(sent.status).toBe(201);
    expect(sent.headers['cache-control']).toBe('no-store');
    expect(sent.body.request).toMatchObject({ action: 'update', memoryId: m.id, baseVersion: m.versionId, state: 'open', name: 'deploys', mine: true, stale: false, requestReason: 'Support asked twice.', requester: { name: 'Dana' } });
    expect(JSON.stringify(sent.body.request)).not.toContain('the NEW body');
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('the body of deploys');
    expect((await w.notices('dana')).map((n) => n.head)).toEqual(['Request sent.']);
    expect((await w.notices('dana'))[0]).toMatchObject({ severity: 'info', rest: 'Ed and Rita decide it. deploys is unchanged.', link: { label: 'Open the request', page: 'request' } });
    // The maintainers, Ed and the Admin who is a member, are told; the sender, a member who is not one and an Admin who is not a member are not.
    expect((await w.notices('ed')).map((n) => n.head)).toEqual(['Dana sent a request to shop.']);
    expect((await w.notices('rita')).map((n) => n.head)).toEqual(['Dana sent a request to shop.']);
    expect(await w.notices('mara')).toEqual([]);
    expect(await w.notices('root')).toEqual([]);
    for (const n of [...(await w.notices('ed')), ...(await w.notices('dana'))]) expect(JSON.stringify(n)).not.toContain('the NEW body');
  });

  it('refuses a request made from a version that is no longer current as stale-request, and sends nothing', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('deploys', { body: 'moved on' }), author: AGENT }, NOW + 1);
    const out = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'late' });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ ok: false, code: 'stale-request' });
    expect((await w.storage.brain.listRequests({ projectId: w.shop.id })).total).toBe(0);
    expect((await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, body: 'no version' })).body).toMatchObject({ code: 'invalid' });
  });

  it('sends a copy of a personal memory, which stays with its owner, and an approval adds it to the project with no owner', async () => {
    const w = await setup();
    const own = await w.mine(w.dana.person.id, 'staging seed');
    const sent = await w.send('dana', w.shop.id, { action: 'add', sourceMemory: own.id, version: own.versionId });
    expect(sent.status).toBe(201);
    expect(sent.body.request).toMatchObject({ action: 'add', sourceMemory: own.id, name: 'staging seed', state: 'open' });
    expect((await w.send('dana', w.shop.id, { action: 'add', sourceMemory: own.id, version: 'old' })).body).toMatchObject({ code: 'stale-request' });
    expect((await w.send('mara', w.shop.id, { action: 'add', sourceMemory: own.id })).status).toBe(404);
    const done = await w.decide('ed', sent.body.request.id, { outcome: 'approve' });
    expect(done.status).toBe(200);
    const added = (await w.storage.brain.memoryView(done.body.applied.memoryId))!;
    expect(added).toMatchObject({ kind: 'project', ownerId: null, projectId: w.shop.id });
    expect((await w.storage.brain.memoryView(own.id))).toMatchObject({ kind: 'personal', ownerId: w.dana.person.id, state: 'active' });
  });

  it('warns of a network address and a home folder path before and after sending, blocks nothing, and says where each is', async () => {
    const w = await setup();
    const body = { action: 'add', type: 'reference', name: 'seed', description: 'how to seed', body: 'The seed lives at /home/sam/garden/seed.sql.\nLoad it against 192.0.2.17 port 5432.' };
    const preview = await w.as.dana.post(`${WEB}/projects/${w.shop.id}/requests/warnings`).set(H).send(body);
    expect(preview.body).toMatchObject({ ok: true, stale: false, warnings: [{ kind: 'path', value: '/home/sam/garden/seed.sql', line: 1, field: 'body' }, { kind: 'address', value: '192.0.2.17', line: 2, field: 'body' }] });
    expect((await w.storage.brain.listRequests({ projectId: w.shop.id })).total).toBe(0);
    const sent = await w.send('dana', w.shop.id, body);
    expect(sent.status).toBe(201);
    expect(sent.body.warnings).toHaveLength(2);
    expect(sent.body.request.warnings).toEqual({ address: 1, path: 1 });
    const one = await w.as.ed.get(`${WEB}/requests/${sent.body.request.id}`);
    expect(one.body.warnings.map((x: { kind: string }) => x.kind)).toEqual(['path', 'address']);
    expect(one.body.proposed.body).toContain('192.0.2.17');
    const plain = await w.send('dana', w.shop.id, { ...body, name: 'seed two', body: 'nothing to find here' });
    expect(plain.body.warnings).toEqual([]);
  });

  it('refuses a secret and a reason that is too long, and a memory it may not name, as one that is not there', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const other = await w.shared('elsewhere', {}, w.lab.id);
    const mark = { action: 'remove', memoryId: m.id, version: m.versionId };
    expect(await w.send('dana', w.shop.id, { ...mark, reason: `key ${KEY}` })).toMatchObject({ status: 422, body: { code: 'secret-found' } });
    expect((await w.send('dana', w.shop.id, { ...mark, reason: 'x'.repeat(301) })).body).toMatchObject({ code: 'invalid' });
    // The reason is scanned as it will be stored: a control character inside a key does not get it past (#1697).
    expect((await w.send('dana', w.shop.id, { ...mark, reason: `key ${KEY.slice(0, 8)}\u0001${KEY.slice(8)}` })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: `see ${KEY}` })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.send('dana', w.shop.id, { action: 'remove', memoryId: other.id, version: other.versionId })).status).toBe(404);
    expect((await w.send('dana', w.shop.id, { action: 'remove', memoryId: GONE, version: 'x' })).status).toBe(404);
    expect((await w.send('dana', w.shop.id, { action: 'nuke' })).body).toMatchObject({ code: 'invalid' });
    expect((await w.send('dana', w.shop.id, { action: 'link', memoryId: m.id, version: m.versionId, targetMemory: m.id, linkKind: 'related' })).status).toBe(400);
  });

  it('is for a member only: a person in no group and an Admin who is not a member are refused, and so are no sign-in and the admin secret', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const body = { action: 'remove', memoryId: m.id, version: m.versionId };
    for (const who of ['eve', 'root'] as const) expect(await w.send(who, w.shop.id, body)).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    expect((await w.send('dana', 99999, body)).status).toBe(403);
    expect((await w.as.secret.post(`${WEB}/projects/${w.shop.id}/requests`).set(H).send(body)).status).toBe(403);
    expect((await request(w.app).post(`${WEB}/projects/${w.shop.id}/requests`).set(H).send(body)).status).toBe(401);
  });

  it("takes a body up to the memory's own limit on the console door, and refuses one over it in the memory's own words, not as a 413 (#1404)", async () => {
    const w = await setup();
    // The Admin raised the limits to their tops: a memory may then be 100,000 characters long.
    await w.storage.brain.setBrainLimits({ body: 100_000, perPerson: 50_000, perProject: 200_000 }, NOW);
    const ok = { type: 'project', name: 'big', description: 'd', body: 'a'.repeat(100_000) };
    expect((await w.as.ed.post(`${WEB}/projects/${w.shop.id}/memories`).set(H).send(ok)).status).toBe(201);
    const over = await w.as.ed.post(`${WEB}/projects/${w.shop.id}/memories`).set(H).send({ ...ok, name: 'bigger', body: 'a'.repeat(100_001) });
    expect([over.status, over.body.code]).toEqual([422, 'over-limit']);
    const m = await w.shared('deploys');
    expect((await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'b'.repeat(100_000), reason: 'A long one.' })).status).toBe(201);
    expect((await w.as.dana.post(`${WEB}/projects/${w.shop.id}/requests/warnings`).set(H).send({ action: 'update', memoryId: m.id, version: m.versionId, body: 'b'.repeat(100_000) })).status).toBe(200);
    const now = (await w.storage.brain.memoryHeader(m.id))!.versionId!;
    expect((await w.as.ed.put(`${WEB}/memories/${m.id}`).set(H).send({ version: now, body: 'c'.repeat(100_000) })).status).toBe(200);
    // Any other console route keeps the 64 KB limit.
    expect((await w.as.ed.post(`${WEB}/requests/${GONE}/decide`).set(H).send({ x: 'a'.repeat(70_000) })).status).toBe(413);
  });
});

describe('deciding a request', () => {
  const asked = async (w: W) => {
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' });
    return { m, id: sent.body.request.id as string };
  };

  it('approves as a maintainer: the memory changes, the request is decided without its text, the sender is told, and the memory log names who', async () => {
    const w = await setup();
    const { m, id } = await asked(w);
    const out = await w.decide('ed', id, { outcome: 'approve', version: m.versionId });
    expect(out.status).toBe(200);
    expect(out.body.request).toMatchObject({ state: 'approved', decidedBy: `person:${w.ed.person.id}`, decidedByName: 'Ed' });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('the NEW body');
    expect((await w.notices('dana')).find((n) => n.kind === 'request-approved')).toMatchObject({ head: 'Your request was approved.', rest: 'Ed approved your update to deploys. It is version 2 now.', severity: 'info', link: { label: 'Open the memory', page: 'memory', memoryId: m.id } });
    expect((await w.storage.brain.getRequest(id, { withContent: true }))!.content).toBeNull();
    await w.fleet.flush();
    expect((await w.storage.brain.projectLog(w.shop.id)).rows.map((e) => e.act)).toContain('approval');
    // The sender opens the outcome: it is seen once, and the notice closes.
    expect((await w.as.dana.post(`${WEB}/requests/${id}/seen`).set(H)).status).toBe(200);
    expect((await w.notices('dana')).filter((n) => n.kind === 'request-approved')).toEqual([]);
    expect((await w.as.ed.post(`${WEB}/requests/${id}/seen`).set(H)).status).toBe(404);
  });

  it('needs a reason of 10 to 200 characters to reject, and only a rejection takes one, and tells the sender the reason', async () => {
    const w = await setup();
    const { id } = await asked(w);
    for (const reason of [undefined, '', 'too short', 'x'.repeat(201)]) expect(await w.decide('ed', id, { outcome: 'reject', ...(reason === undefined ? {} : { reason }) })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect((await w.decide('ed', id, { outcome: 'approve', reason: REASON })).body).toMatchObject({ code: 'invalid' });
    expect((await w.decide('ed', id, { outcome: 'reject', reason: `leaked ${KEY}` })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.decide('ed', id, { outcome: 'maybe' })).body).toMatchObject({ code: 'invalid' });
    const done = await w.decide('ed', id, { outcome: 'reject', reason: '  ten chars!  ' });
    expect(done.status).toBe(200);
    expect(done.body.request).toMatchObject({ state: 'rejected', decisionReason: 'ten chars!' });
    expect((await w.notices('dana')).find((n) => n.kind === 'request-rejected')).toMatchObject({ head: 'Your request was rejected.', rest: 'Ed rejected your request to update deploys. Reason: ten chars!', severity: 'info' });
    expect((await w.decide('ed', id, { outcome: 'reject', reason: REASON })).status).toBe(400);
  });

  it('cannot approve a request that is out of date: 409 stale-request, nothing is applied, and the sender is told it is out of date; a maintainer can still reject one that is open', async () => {
    const w = await setup();
    const { m, id } = await asked(w);
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('deploys', { body: 'moved on' }), author: AGENT }, NOW + 1);
    const list = await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests`);
    expect(list.body.rows[0]).toMatchObject({ id, stale: true, state: 'open' });
    const out = await w.decide('ed', id, { outcome: 'approve' });
    expect(out.status).toBe(409);
    expect(out.body).toMatchObject({ ok: false, code: 'stale-request', request: { state: 'stale' } });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('moved on');
    expect((await w.notices('dana')).find((n) => n.kind === 'request-stale')).toMatchObject({ head: 'Your request is out of date.', severity: 'warning', rest: 'deploys moved to version 2 after you sent it from version 1. A maintainer can only reject it.', link: { label: 'Send it again from version 2', page: 'memory', memoryId: m.id } });
    // One that has not been decided yet is rejected with a reason.
    const second = await w.send('mara', w.shop.id, { action: 'remove', memoryId: m.id, version: (await w.storage.brain.memoryHeader(m.id))!.versionId });
    // Who made the version the memory is at, which the out of date window names (#1680), and nothing of it in a tool's answer.
    expect((await w.as.ed.get(`${WEB}/requests/${second.body.request.id}`)).body.currentBy).toEqual({ name: AGENT.name, t: NOW + 1 });
    await w.storage.brain.saveMemory(m.id, { version: (await w.storage.brain.memoryHeader(m.id))!.versionId!, content: text('deploys', { body: 'moved again' }), author: AGENT }, NOW + 2);
    expect((await w.decide('ed', second.body.request.id, { outcome: 'reject', reason: REASON })).status).toBe(200);
    // A decision that names another version than the request's is out of date too.
    const third = await w.send('mara', w.shop.id, { action: 'remove', memoryId: m.id, version: (await w.storage.brain.memoryHeader(m.id))!.versionId });
    expect((await w.decide('ed', third.body.request.id, { outcome: 'approve', version: 'not-it' })).body).toMatchObject({ code: 'stale-request' });
  });

  it('names no version in the out of date notice for a memory that was removed (#1680)', async () => {
    const w = await setup();
    const { m, id } = await asked(w);
    await w.storage.brain.trashMemory(m.id, AGENT, NOW + 1);
    expect((await w.decide('ed', id, { outcome: 'approve' })).body).toMatchObject({ code: 'stale-request', request: { state: 'stale' } });
    expect((await w.notices('dana')).find((n) => n.kind === 'request-stale')).toMatchObject({ rest: 'deploys changed after you sent it. A maintainer can only reject it.', link: { label: 'Send it again', page: 'request' } });
  });

  it('is for a maintainer: a member who is not one cannot decide, and reads only what they sent', async () => {
    const w = await setup();
    const { id } = await asked(w);
    expect(await w.decide('mara', id, { outcome: 'approve' })).toMatchObject({ status: 404 });
    expect(await w.decide('dana', id, { outcome: 'approve' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect((await w.as.mara.get(`${WEB}/requests/${id}`)).status).toBe(404);
    expect((await w.as.dana.get(`${WEB}/requests/${id}`)).body).toMatchObject({ ok: true, canDecide: false, readOnly: false, reasons: { approve: 'not-a-maintainer' } });
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ role: 'member', total: 0 });
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ role: 'member', total: 1 });
    expect((await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ role: 'maintainer', total: 1 });
    expect((await w.decide('eve', id, { outcome: 'approve' })).status).toBe(404);
  });

  it('lets a person decide a request that came from their own agent, and the sender take their own back', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    // Ed's agent has no permission, so what it sends is a request, and Ed decides it in the console.
    const sent = await w.agents.ed.post('requests', { action: 'update', memoryId: m.id, version: m.versionId, body: 'by my agent' });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ ok: true, applied: false, request: { state: 'open', requester: { name: 'Ed' } } });
    expect((await w.decide('ed', sent.body.request.id, { outcome: 'approve' })).status).toBe(200);
    const mine = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: (await w.storage.brain.memoryHeader(m.id))!.versionId });
    expect((await w.as.mara.post(`${WEB}/requests/${mine.body.request.id}/withdraw`).set(H)).status).toBe(404);
    expect((await w.as.dana.post(`${WEB}/requests/${mine.body.request.id}/withdraw`).set(H)).body).toMatchObject({ ok: true, request: { state: 'withdrawn' } });
  });

  it("refuses an agent without the permission, and with it never a request of its own person; with it, it decides another's, named in the log with agent and person", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const fromDana = (await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'from dana' })).body.request.id as string;
    const fromEd = (await w.send('ed', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId })).body.request.id as string;
    const approve = (id: string) => w.agents.ed.post(`requests/${id}/decide`, { outcome: 'approve' });
    // No permission: refused, and the agent of a plain member is refused as well.
    expect(await approve(fromDana)).toMatchObject({ status: 403, body: { ok: false, code: 'not-a-maintainer' } });
    expect((await w.agents.dana.post(`requests/${fromDana}/decide`, { outcome: 'approve' })).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.agents.ed.get('requests')).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.permit('ed', w.ed.person.id, w.shop.id)).status).toBe(200);
    // With it: never its own person's request, in any session of theirs.
    expect(await approve(fromEd)).toMatchObject({ status: 403, body: { code: 'own-request' } });
    const listed = await w.agents.ed.get('requests');
    expect(listed.body).toMatchObject({ ok: true, project: { name: 'shop' }, total: 2 });
    const one = await w.agents.ed.get(`requests/${fromDana}`);
    expect(one.body).toMatchObject({ ok: true, canDecide: true, proposed: { body: 'from dana' }, request: { id: fromDana } });
    const done = await approve(fromDana);
    expect(done.status).toBe(200);
    // The decision is Ed's, and the agent that made it for him is kept beside it.
    expect(done.body.request).toMatchObject({ state: 'approved', decidedBy: `person:${w.ed.person.id}`, decidedByName: 'Ed', decidedByAgentName: 's1', requestedByAgentName: null });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('from dana');
    await w.fleet.flush();
    const entry = (await w.storage.brain.projectLog(w.shop.id)).rows.find((e) => e.act === 'approval')!;
    expect(entry).toMatchObject({ personId: w.ed.person.id, agentName: 's1', sessionId: 's1' });
    // The maintainer's person is told in their session what their agent did, as them, and the sender is told.
    expect((await w.notices('ed')).some((n) => n.head === 'Your agent s1 approved a request.')).toBe(true);
    expect((await w.notices('dana')).find((n) => n.kind === 'request-approved')!.rest).toBe("Ed's agent s1 approved your update to deploys. It is version 2 now.");
    // The permission is taken back: the agent is refused again.
    expect((await w.permit('ed', w.ed.person.id, w.shop.id, false)).status).toBe(200);
    expect(await approve(fromEd)).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
  });

  it('does not give the maintainer permission to a reporter set to Read, and an agent at Read cannot use it', async () => {
    const w = await setup();
    const key = await w.keyOf(w.ed.person.id);
    expect((await w.permit('ed', w.ed.person.id, w.shop.id)).status).toBe(200);
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'read', NOW);
    expect(await w.agents.ed.get('requests')).toMatchObject({ status: 403, body: { code: 'read-only' } });
    expect((await w.permit('ed', w.ed.person.id, w.shop.id, false)).status).toBe(200);
    const refused = await w.permit('ed', w.ed.person.id, w.shop.id);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'read-only' });
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'readwrite', NOW);
    expect((await w.permit('ed', w.ed.person.id, w.shop.id)).status).toBe(200);
  });
});

describe('an Admin and the requests of a project', () => {
  it("tells the maintainers while an Admin who is not a member reads a project's requests, after a confirmation, and records it before answering", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' });
    const id = sent.body.request.id as string;
    const asked = await w.as.root.get(`${WEB}/projects/${w.shop.id}/requests`);
    expect(asked.status).toBe(409);
    expect(asked.body).toMatchObject({ ok: false, code: 'confirm' });
    expect(asked.body.error).toContain('Its maintainers, Ed and Rita, are told while you read');
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    const read = await w.as.root.get(`${WEB}/projects/${w.shop.id}/requests?confirm=1`);
    expect(read.status).toBe(200);
    expect(read.headers['cache-control']).toBe('no-store');
    expect(read.body).toMatchObject({ role: 'reader', readOnly: true, total: 1, rows: [{ id, name: 'deploys' }] });
    const live = (await w.fleet.projectReads.readsOf(w.ed.person.id)).live;
    expect(live).toHaveLength(1);
    expect(live[0]!.text).toBe('Root (an Admin, not a member) is reading shop’s requests.');
    expect((await w.fleet.projectReads.readsOf(w.rita.person.id)).live).toHaveLength(1);
    // A request opened by id needs the confirmation too, shows the diff inputs, and decides nothing.
    expect((await w.as.root.get(`${WEB}/requests/${id}`)).status).toBe(409);
    const one = await w.as.root.get(`${WEB}/requests/${id}?confirm=1`);
    expect(one.body).toMatchObject({ ok: true, readOnly: true, canDecide: false, reasons: { approve: 'not-a-member' }, proposed: { body: 'the NEW body' }, current: { version: m.versionId } });
    expect(await w.decide('root', id, { outcome: 'approve' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect((await w.decide('root', id, { outcome: 'reject', reason: REASON })).status).toBe(403);
    expect((await w.storage.brain.getRequest(id))!.state).toBe('open');
    // The open read is kept live by its ping, and ends when it stops.
    expect((await w.as.root.post(`${WEB}/projects/${w.shop.id}/reading`).set(H).send({ what: 'requests' })).status).toBe(200);
    expect((await w.logged()).some(([kind, detail]) => kind === 'project_memory_read' && detail.includes('read shop’s requests, not being a member'))).toBe(true);
  });

  it('lets an Admin who is a member act as a maintainer: no confirmation, no notice to anyone, and each decision is a line in the Admin log', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' });
    const list = await w.as.rita.get(`${WEB}/projects/${w.shop.id}/requests`);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ role: 'maintainer', readOnly: false, total: 1 });
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    const done = await w.decide('rita', sent.body.request.id, { outcome: 'approve' });
    expect(done.status).toBe(200);
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    const log = await w.logged();
    expect(log.some(([kind, detail]) => kind === 'project_memory_read' && detail.includes('as a maintainer'))).toBe(true);
    expect(log.some(([kind, detail]) => kind === 'project_request_decided' && detail.includes('Rita approved a request in shop, as a maintainer'))).toBe(true);
    expect(JSON.stringify(log)).not.toContain('the NEW body');
  });

  it('tells the maintainers again when an Admin comes back to the list of requests and one has been sent since (#1458)', async () => {
    const w = await setup();
    const sendFor = async (m: Awaited<ReturnType<typeof w.shared>>) => w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' });
    await sendFor(await w.shared('deploys'));
    const list = () => w.as.root.get(`${WEB}/projects/${w.shop.id}/requests?confirm=1`).expect(200);
    const records = async () => (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:req`)).length;
    await list();
    w.tick(5 * 60_000);
    await list();
    expect(await records()).toBe(1);
    w.tick(1000);
    await sendFor(await w.shared('release train'));
    w.tick(5 * 60_000);
    await list();
    expect(await records()).toBe(2);
  });

  it('tells the maintainers again when the memory a request is about was edited since the Admin opened it (#1458)', async () => {
    const w = await setup();
    const memory = await w.shared('deploys');
    const id = (await w.send('dana', w.shop.id, { action: 'update', memoryId: memory.id, version: memory.versionId, body: 'the NEW body' })).body.request.id as string;
    const open = () => w.as.root.get(`${WEB}/requests/${id}?confirm=1`).expect(200);
    const records = async () => (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:req`)).length;
    await open();
    w.tick(1000);
    expect((await w.as.ed.put(`${WEB}/memories/${memory.id}`).set(H).send({ version: memory.versionId, body: 'edited words' })).status).toBe(200);
    w.tick(5 * 60_000);
    expect((await open()).body.current.content.body).toBe('edited words');
    expect(await records()).toBe(2);
    w.tick(5 * 60_000);
    await open();
    expect(await records()).toBe(2);
  });

  it('records the list of requests from the rows it serves, so one sent while the list is being read is not served unrecorded (#1458)', async () => {
    const w = await setup();
    const sendFor = async (name: string) => {
      const m = await w.shared(name);
      return (await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' })).body.request.id as string;
    };
    await sendFor('deploys');
    const list = () => w.as.root.get(`${WEB}/projects/${w.shop.id}/requests?confirm=1`).expect(200);
    const records = async () => (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:req`)).length;
    await list();
    w.tick(5 * 60_000);
    // A request arrives right after the first read of the database this list makes.
    const brainFor = w.fleet.brainFor.bind(w.fleet);
    let late: string | undefined;
    const spy = vi.spyOn(w.fleet, 'brainFor').mockImplementation((toucher) => {
      const brain = brainFor(toucher);
      return {
        ...brain,
        listRequests: async (...args: Parameters<typeof brain.listRequests>) => {
          const got = await brain.listRequests(...args);
          if (late === undefined) {
            late = '';
            w.tick(1000);
            late = await sendFor('release train');
            w.tick(1000);
          }
          return got;
        },
      };
    });
    const served = ((await list()).body.rows as { id: string }[]).map((r) => r.id);
    spy.mockRestore();
    // Whatever was served is in the record: a later list that serves the late request tells again only if it was not served before.
    w.tick(5 * 60_000);
    await list();
    expect(await records()).toBe(served.includes(late!) ? 1 : 2);
  });

  it('tells the maintainers and the sender again when an Admin opens another request in the same reading, and not the same one (#1458)', async () => {
    const w = await setup();
    const one = await w.shared('deploys');
    const two = await w.shared('release train');
    const sendFor = async (m: Awaited<ReturnType<typeof w.shared>>) => (await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' })).body.request.id as string;
    const first = await sendFor(one);
    const second = await sendFor(two);
    const open = (id: string) => w.as.root.get(`${WEB}/requests/${id}?confirm=1`).expect(200);
    const maintainers = async () => (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:req`)).length;
    const sender = async () => (await w.fleet.chat.adminReads.list(`pmr:${w.dana.person.id}`)).length;
    await open(first);
    await open(first);
    expect([await maintainers(), await sender()]).toEqual([1, 1]);
    await open(second);
    expect([await maintainers(), await sender()]).toEqual([2, 2]);
    await open(first);
    expect([await maintainers(), await sender()]).toEqual([2, 2]);
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toHaveLength(1);
    expect((await w.fleet.memoryReads.readsOf(w.dana.person.id)).live).toHaveLength(1);
  });

  it("tells the sender, in the console and in their reporter session, when an Admin who is not a member opens their request, and not for a list, a member Admin or the sender's own read", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body', reason: 'Support asked twice.' });
    const id = sent.body.request.id as string;
    const reply = async () => (((await w.report('s2', 'shop', w.sessions.dana)).body as { adminNotices?: { text: string }[] }).adminNotices ?? []).map((n) => n.text);
    const readsOfDana = async () => (await w.fleet.memoryReads.readsOf(w.dana.person.id)).live;
    // A list shows names, kinds, states and counts: the sender is not told, and the sender's own words are not in it.
    const list = await w.as.root.get(`${WEB}/projects/${w.shop.id}/requests?confirm=1`);
    expect(list.status).toBe(200);
    expect(list.body.rows[0].requestReason).toBeNull();
    expect(await readsOfDana()).toEqual([]);
    expect((await reply()).filter((t) => t.includes('reading your memories'))).toEqual([]);
    // A member Admin acts as a maintainer, and the sender is not told. The sender reading their own is not told either.
    expect((await w.as.rita.get(`${WEB}/requests/${id}`)).status).toBe(200);
    expect((await w.as.dana.get(`${WEB}/requests/${id}`)).status).toBe(200);
    expect(await readsOfDana()).toEqual([]);
    // An Admin who is not a member opens it after the confirmation: the sender is told, with the Admin's name and no text.
    expect((await w.as.root.get(`${WEB}/requests/${id}`)).status).toBe(409);
    expect(await readsOfDana()).toEqual([]);
    const one = await w.as.root.get(`${WEB}/requests/${id}?confirm=1`);
    expect(one.status).toBe(200);
    expect(one.body.request.requestReason).toBe('Support asked twice.');
    const live = await readsOfDana();
    expect(live).toEqual([expect.objectContaining({ admin: 'Root', severity: 'critical', text: 'Root (an Admin) is reading your memories.', thread: `pmr:${w.dana.person.id}` })]);
    expect(await reply()).toContain('Root (an Admin) is reading your memories.');
    expect(JSON.stringify(live)).not.toContain('the NEW body');
    expect(JSON.stringify(live)).not.toContain('Support asked twice.');
    // The Admin log has who, whose and when, never the text; the same read is one line however often it is opened or pinged.
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toEqual([['memory_read', 'Root opened a request of Dana’s']]);
    await w.as.root.get(`${WEB}/requests/${id}?confirm=1`);
    expect((await w.as.root.post(`${WEB}/projects/${w.shop.id}/reading`).set(H).send({ what: 'requests', requestId: id })).status).toBe(200);
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toHaveLength(1);
    // The maintainers are told too, as before.
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toHaveLength(1);
  });

  it('keeps the sender told for the test window instead of 30 seconds when a test timing sets it (#1623)', async () => {
    const w = await setup([], 15_000);
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body', reason: 'Support asked twice.' });
    expect((await w.as.root.get(`${WEB}/requests/${sent.body.request.id as string}?confirm=1`)).status).toBe(200);
    expect((await w.fleet.memoryReads.readsOf(w.dana.person.id)).live).toEqual([expect.objectContaining({ admin: 'Root', severity: 'critical', until: NOW + 15_000 })]);
  });

  it("hides a member's proposed name for an add request from an Admin who is not a member in the list, its search and its sort, and keeps it in the detail, which tells the sender", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const added = await w.send('dana', w.shop.id, { action: 'add', type: 'reference', name: 'zebra secret plan', description: 'd', body: 'b' });
    expect(added.status).toBe(201);
    const upd = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'the NEW body' });
    const rm = await w.send('mara', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const url = (q: string) => `${WEB}/projects/${w.shop.id}/requests?confirm=1${q}`;
    const names = (rows: { action: string; name: string | null }[]) => rows.map((r) => `${r.action}:${r.name}`).sort();
    // The reader gets a neutral label for the add, the project memory's own name for the others.
    const read = await w.as.root.get(url(''));
    expect(names(read.body.rows)).toEqual(['add:a new memory', 'remove:deploys', 'update:deploys']);
    expect(JSON.stringify(read.body)).not.toContain('zebra');
    // A search by the proposed name finds nothing for the reader (the label is all it can match); the project memory's name still does.
    expect((await w.as.root.get(url('&q=zebra'))).body.total).toBe(0);
    expect((await w.as.root.get(url('&q=a%20new%20memory'))).body.total).toBe(1);
    expect((await w.as.root.get(url('&q=deploys'))).body.total).toBe(2);
    // A sort by memory cannot order by the hidden name: the add sorts as the label does ("a new memory" before "deploys").
    const sorted = (await w.as.root.get(url('&sort=memory&dir=asc'))).body.rows as { action: string }[];
    expect(sorted[0]!.action).toBe('add');
    // A maintainer finds it by its real name and sees it.
    const mine = await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests?q=zebra`);
    expect(mine.body).toMatchObject({ total: 1, rows: [{ action: 'add', name: 'zebra secret plan' }] });
    // The detail keeps the real name, and tells the sender.
    const told = async () => (await w.fleet.memoryReads.readsOf(w.dana.person.id)).live;
    expect(await told()).toEqual([]);
    const one = await w.as.root.get(`${WEB}/requests/${added.body.request.id}?confirm=1`);
    expect(one.body.request.name).toBe('zebra secret plan');
    expect(await told()).toEqual([expect.objectContaining({ admin: 'Root', text: 'Root (an Admin) is reading your memories.' })]);
    expect(upd.status).toBe(201);
    expect(rm.status).toBe(201);
  });

  it('with no maintainer lets only an Admin who is a member decide, while members can still send', async () => {
    const w = await setup();
    const waiting = await w.shared('seed notes', {}, w.lab.id);
    const sent = await w.send('dana', w.lab.id, { action: 'remove', memoryId: waiting.id, version: waiting.versionId });
    expect(sent.status).toBe(201);
    expect((await w.as.dana.get(`${WEB}/projects/${w.lab.id}`)).body).toMatchObject({ noMaintainer: true, maintainers: { count: 0, names: [] }, requests: { pending: 1, mine: 1 } });
    expect((await w.decide('mara', sent.body.request.id, { outcome: 'approve' })).status).toBe(404);
    expect((await w.decide('dana', sent.body.request.id, { outcome: 'approve' })).body).toMatchObject({ code: 'not-a-maintainer' });
    // Nobody is told as a maintainer; the members who are not the sender and the Admins are told, as for a read of a project with none.
    expect((await w.notices('mara')).map((n) => n.head)).toEqual(['Dana sent a request to lab.']);
    expect((await w.notices('root')).map((n) => n.head)).toEqual(['Dana sent a request to lab.']);
    expect(await w.decide('root', sent.body.request.id, { outcome: 'approve' })).toMatchObject({ status: 403 });
  });

  it('answers a request the person may not read as one that is not there', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const id = sent.body.request.id as string;
    for (const bad of [GONE, 'not-an-id!']) {
      expect((await w.as.dana.get(`${WEB}/requests/${bad}`)).body).toMatchObject({ ok: false, code: 'not-found' });
      expect((await w.as.dana.post(`${WEB}/requests/${bad}/seen`).set(H)).status).toBe(404);
    }
    expect((await w.as.eve.get(`${WEB}/requests/${id}`)).status).toBe(404);
    expect((await w.as.mara.get(`${WEB}/requests/${id}`)).status).toBe(404);
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}/requests`)).status).toBe(403);
    expect((await w.as.eve.post(`${WEB}/requests/${id}/withdraw`).set(H)).status).toBe(404);
    // An agent of a maintainer reads a request of its own project only: another project's is not there for it.
    await w.permit('ed', w.ed.person.id, w.shop.id);
    const other = await w.shared('elsewhere', {}, w.lab.id);
    const there = await w.send('dana', w.lab.id, { action: 'remove', memoryId: other.id, version: other.versionId });
    expect((await w.agents.ed.get(`requests/${there.body.request.id}`)).status).toBe(404);
    expect((await w.as.secret.get(`${WEB}/requests/${id}`)).status).toBe(403);
    expect((await request(w.app).get(`${WEB}/requests/${id}`)).status).toBe(401);
  });
});

describe("a maintainer's own acts on a project's memories", () => {
  it("does not undo an Admin member's act when its Admin log line cannot be written, and logs the failure with named fields and no text (#1404)", async () => {
    const lines: string[] = [];
    const w = await setup(lines);
    const m = await w.shared('deploys');
    const real = w.people.log.bind(w.people);
    // Only the line of the act fails: the line that notes the Admin's read is its own, and a read that cannot be noted is not made.
    const spy = vi.spyOn(w.people, 'log').mockImplementation((kind, ...rest) => (kind === 'project_memory_changed' || kind === 'project_request_decided' ? Promise.reject(new Error('disk full')) : real(kind, ...rest)));
    const changed = await w.as.rita.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by rita, SECRET-BODY' });
    expect(changed.body).toMatchObject({ ok: true, changed: true });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('by rita, SECRET-BODY');
    const sent = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: (await w.storage.brain.memoryHeader(m.id))!.versionId });
    const decided = await w.decide('rita', sent.body.request.id, { outcome: 'approve' });
    expect(decided.status).toBe(200);
    spy.mockRestore();
    const failed = lines.map((l) => JSON.parse(l) as { event?: string; kind?: string }).filter((l) => l.event === 'brain.act_not_logged');
    expect(failed).toHaveLength(2);
    expect(failed.map((l) => l.kind)).toEqual(['project_memory_changed', 'project_request_decided']);
    expect(lines.join('\n')).not.toContain('SECRET-BODY');
  });

  it('lets the maintainer in the console change and remove a project memory, an Admin who is a member too, logged, and refuses a member and an Admin who is not one', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    expect((await w.as.dana.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by dana' })).body).toMatchObject({ ok: false, code: 'not-a-maintainer' });
    expect((await w.as.root.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by root' })).status).toBe(403);
    const changed = await w.as.ed.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by ed' });
    expect(changed.body).toMatchObject({ ok: true, id: m.id, changed: true });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('by ed');
    const stale = await w.as.ed.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'late' });
    expect(stale.body).toMatchObject({ ok: false, code: 'stale-request' });
    const now = (await w.storage.brain.memoryHeader(m.id))!.versionId!;
    expect((await w.as.rita.put(`${WEB}/memories/${m.id}`).set(H).send({ version: now, body: 'by rita' })).status).toBe(200);
    expect((await w.logged()).some(([kind, detail]) => kind === 'project_memory_changed' && detail === 'Rita updated a project memory in shop, as a maintainer')).toBe(true);
    const gone = (await w.storage.brain.memoryHeader(m.id))!.versionId!;
    expect((await w.as.dana.delete(`${WEB}/memories/${m.id}?version=${gone}`).set(H)).status).toBe(403);
    expect((await w.as.ed.delete(`${WEB}/memories/${m.id}?version=${gone}`).set(H)).status).toBe(200);
    expect((await w.storage.brain.memoryHeader(m.id))!.state).toBe('trashed');
    expect((await w.as.ed.post(`${WEB}/projects/${w.shop.id}/memories`).set(H).send({ type: 'project', name: 'fresh', description: 'd', body: 'b' })).status).toBe(201);
    expect((await w.as.dana.post(`${WEB}/projects/${w.shop.id}/memories`).set(H).send({ type: 'project', name: 'fresh2', description: 'd', body: 'b' })).status).toBe(403);
  });

  it('refuses links on a project memory with a plain refusal, on a request, a maintainer\'s change in the console and a maintainer\'s agent, and changes nothing (#1404)', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const other = await w.shared('other');
    const links = [{ kind: 'related', id: other.id }];
    const expected = { ok: false, code: 'links-by-link-request', error: expect.stringContaining('link request') };
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'x', links });
    expect([sent.status, sent.body]).toEqual([400, expect.objectContaining(expected)]);
    const added = await w.send('dana', w.shop.id, { action: 'add', type: 'reference', name: 'with links', description: 'd', body: 'b', links });
    expect([added.status, added.body]).toEqual([400, expect.objectContaining(expected)]);
    const console = await w.as.ed.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by ed', links });
    expect([console.status, console.body]).toEqual([400, expect.objectContaining(expected)]);
    await w.permit('ed', w.ed.person.id, w.shop.id);
    const agent = await w.agents.ed.put(`memories/${m.id}`, { version: m.versionId, body: 'by agent', links });
    expect([agent.status, agent.body]).toEqual([400, expect.objectContaining(expected)]);
    const agentAdd = await w.agents.ed.post('requests', { action: 'add', type: 'reference', name: 'with links', description: 'd', body: 'b', links });
    expect([agentAdd.status, agentAdd.body]).toEqual([400, expect.objectContaining(expected)]);
    // Nothing was written: the memory is as it was, and an empty list is no links.
    expect((await w.storage.brain.memoryHeader(m.id))!.versionId).toBe(m.versionId);
    expect((await w.as.ed.put(`${WEB}/memories/${m.id}`).set(H).send({ version: m.versionId, body: 'by ed', links: [] })).body).toMatchObject({ ok: true, changed: true });
  });

  it("lets a maintainer's agent with the permission make the change at once, logged with agent and person, and refuses it without", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const without = await w.agents.ed.put(`memories/${m.id}`, { version: m.versionId, body: 'by agent' });
    expect(without).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect((await w.agents.ed.delete(`memories/${m.id}?version=${m.versionId}`)).status).toBe(403);
    await w.permit('ed', w.ed.person.id, w.shop.id);
    const added = await w.agents.ed.post('requests', { action: 'add', type: 'reference', name: 'made by the agent', description: 'd', body: 'b' });
    expect(added).toMatchObject({ status: 201, body: { ok: true, applied: true, changed: true } });
    expect((await w.storage.brain.memoryView(added.body.memoryId))).toMatchObject({ kind: 'project', ownerId: null, projectId: w.shop.id });
    const changed = await w.agents.ed.put(`memories/${m.id}`, { version: m.versionId, body: 'by agent' });
    expect(changed.body).toMatchObject({ ok: true, changed: true });
    expect((await w.agents.ed.put(`memories/${m.id}`, { version: m.versionId, body: 'late' })).body).toMatchObject({ code: 'stale-request' });
    const link = await w.agents.ed.post('requests', { action: 'link', memoryId: m.id, version: (await w.storage.brain.memoryHeader(m.id))!.versionId, targetMemory: added.body.memoryId, linkKind: 'related' });
    expect(link.body).toMatchObject({ applied: true, changed: true, edgeId: expect.any(String) });
    const current = (await w.storage.brain.memoryHeader(m.id))!.versionId;
    // The delete tool needs a reason here as for a personal memory, and the project's record carries it (#1697).
    expect(await w.agents.ed.delete(`memories/${m.id}?version=${current}`)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    const removed = await w.agents.ed.delete(`memories/${m.id}?version=${current}`, { reason: 'Replaced by the new rule' });
    expect(removed.status).toBe(200);
    expect((await w.storage.brain.memoryHeader(m.id))!.trashReason).toBe('Replaced by the new rule');
    // A remove the maintainer's agent asks for with the request tool applies at once, and keeps its reason too.
    const viaRequest = await w.shared('by request');
    const unsaid = { action: 'remove', memoryId: viaRequest.id, version: viaRequest.versionId };
    expect(await w.agents.ed.post('requests', unsaid)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await w.agents.ed.post('requests', { ...unsaid, reason: ' \u0007 ' })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await w.agents.ed.post('requests', { ...unsaid, reason: `key ${KEY.slice(0, 8)}\u0001${KEY.slice(8)}` })).toMatchObject({ status: 422, body: { code: 'secret-found' } });
    expect((await w.storage.brain.memoryHeader(viaRequest.id))!.state).toBe('active');
    expect((await w.agents.ed.post('requests', { action: 'remove', memoryId: viaRequest.id, version: viaRequest.versionId, reason: 'Never applied here' })).body).toMatchObject({ applied: true });
    expect((await w.storage.brain.memoryHeader(viaRequest.id))!.trashReason).toBe('Never applied here');
    await w.fleet.flush();
    const rows = (await w.storage.brain.projectLog(w.shop.id)).rows.filter((e) => ['create', 'change', 'delete', 'link'].includes(e.act));
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const e of rows) expect(e).toMatchObject({ personId: w.ed.person.id, agentName: 's1', sessionId: 's1' });
    // A member's agent sends a request instead of changing anything.
    const other = await w.shared('other');
    const asked = await w.agents.dana.post('requests', { action: 'remove', memoryId: other.id, version: other.versionId });
    expect(asked.body).toMatchObject({ ok: true, applied: false, request: { state: 'open' } });
  });

  it('keeps a hidden memory from the agent of a member, and answers an agent in no project that there is none', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    for (const who of ['dana', 'mara', 'rita'] as const) await w.as[who].post(`${WEB}/memories/${m.id}/flag`).set(H);
    expect((await w.agents.dana.get(`memories/${m.id}`)).status).toBe(404);
    expect((await w.as.dana.get(`${WEB}/memories/${m.id}`)).status).toBe(404);
    await w.report('s9', null, w.sessions.dana);
    const nowhere = await request(w.app).get('/api/fleet/sessions/s9/brain/requests').set('X-Podium-Token', w.dana.token);
    expect(nowhere).toMatchObject({ status: 422, body: { code: 'no-project' } });
  });
});

describe('flags on a project memory', () => {
  it("logs an Admin who is a member and reads the flagged list as a maintainer, tells no one, and does not log a maintainer who is not an Admin (#1404)", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    await w.as.dana.post(`${WEB}/memories/${m.id}/flag`).set(H);
    const reads = async () => (await w.logged()).filter(([kind, detail]) => kind === 'project_memory_read' && detail.includes('as a maintainer'));
    expect((await w.as.ed.get(`${WEB}/projects/${w.shop.id}/flagged`)).status).toBe(200);
    expect(await reads()).toEqual([]);
    const got = await w.as.rita.get(`${WEB}/projects/${w.shop.id}/flagged`);
    expect(got.status).toBe(200);
    const log = await reads();
    expect(log).toHaveLength(1);
    expect(log[0][1]).toContain('Rita');
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    expect(JSON.stringify(log)).not.toContain('deploys');
  });

  it('hides it at three different people, once for each person, tells the maintainers of each flag and of the hiding, and keeps every flag in the log', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const flag = (who: keyof W['as']) => w.as[who].post(`${WEB}/memories/${m.id}/flag`).set(H);
    expect((await flag('dana')).body).toMatchObject({ ok: true, state: 'flagged' });
    // The same person again changes nothing and tells no one again.
    await flag('dana');
    expect((await w.notices('ed')).filter((n) => n.kind === 'flag')).toHaveLength(1);
    expect((await w.notices('ed'))[0]).toMatchObject({ head: 'Dana flagged a memory in shop.', rest: '1 of 3 flags. At 3 it is hidden from members and agents.', severity: 'warning', link: { label: 'Open the memory' } });
    await flag('mara');
    // Visible to members still, with two of the three.
    expect((await w.as.mara.get(`${WEB}/memories?kind=project`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['deploys']);
    expect((await w.as.mara.get(`${WEB}/memories?kind=project`)).body.rows[0]).not.toHaveProperty('flaggers');
    await flag('rita');
    const hidden = (await w.notices('ed')).find((n) => n.kind === 'hidden')!;
    expect(hidden).toMatchObject({ head: 'deploys in shop is hidden.', rest: '3 different people flagged it. Members and agents no longer get it until you clear the flags.', severity: 'warning', link: { label: 'Review it' } });
    // A member no longer finds it, and sees a count; the maintainer finds it with how many flagged it.
    expect((await w.as.dana.get(`${WEB}/memories?kind=project`)).body.rows).toEqual([]);
    expect((await w.as.dana.get(`${WEB}/memories/${m.id}`)).status).toBe(404);
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}`)).body).toMatchObject({ held: 1 });
    expect(JSON.stringify((await w.as.dana.get(`${WEB}/projects/${w.shop.id}`)).body)).not.toContain('deploys');
    expect((await w.as.ed.get(`${WEB}/memories?kind=project`)).body.rows[0]).toMatchObject({ name: 'deploys', flaggers: 3, hidden: true });
    expect((await w.as.ed.get(`${WEB}/projects/${w.shop.id}/flagged`)).body).toMatchObject({ total: 1, rows: [{ name: 'deploys', flaggers: 3, hidden: true }] });
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}/flagged`)).status).toBe(403);
    expect((await w.as.ed.get(`${WEB}/memories/${m.id}`)).status).toBe(200);
    // A member cannot clear; a maintainer does, which tells the other maintainers and keeps the flags in the log.
    expect((await w.as.dana.delete(`${WEB}/memories/${m.id}/flag`).set(H).send({ reason: "Reviewed, it is fine." })).status).toBe(404);
    expect((await w.as.mara.delete(`${WEB}/memories/${m.id}/flag`).set(H).send({ reason: "Reviewed, it is fine." })).status).toBe(404);
    const cleared = await w.as.ed.delete(`${WEB}/memories/${m.id}/flag`).set(H).send({ reason: "Reviewed, it is fine." });
    expect(cleared.body).toMatchObject({ ok: true, state: 'active' });
    expect((await w.as.dana.get(`${WEB}/memories?kind=project`)).body.rows).toHaveLength(1);
    expect((await w.notices('rita')).find((n) => n.kind === 'flags-cleared')).toMatchObject({ head: 'Ed cleared the flags on deploys in shop.' });
    // The notices of those flags and of the hiding are taken back: only the clearing is left to read.
    expect((await w.notices('ed')).filter((n) => n.kind === 'flag' || n.kind === 'hidden')).toEqual([]);
    expect((await w.notices('rita')).map((n) => n.kind)).toEqual(['flags-cleared']);
    await w.fleet.flush();
    expect((await w.storage.brain.projectLog(w.shop.id)).rows.filter((e) => e.act === 'flag')).toHaveLength(3);
  });

  it('counts an unsafe vote as a flag, and tells the maintainers of one from an agent too, and lets an agent with the permission clear it', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    expect((await w.as.dana.post(`${WEB}/memories/${m.id}/vote`).set(H).send({ reason: 'unsafe' })).body).toMatchObject({ ok: true, flagged: true, flaggers: 1 });
    expect((await w.notices('ed')).map((n) => n.head)).toContain('Dana flagged a memory in shop.');
    // A second person's unsafe vote on a memory that is flagged already (its state does not change) is a new flag all the same, so the maintainers are told of it too.
    expect((await w.as.mara.post(`${WEB}/memories/${m.id}/vote`).set(H).send({ reason: 'unsafe' })).body).toMatchObject({ ok: true, flagged: false, flaggers: 2 });
    expect((await w.notices('ed')).map((n) => n.head)).toContain('Mara flagged a memory in shop.');
    expect(await w.fleet.brainWeights.opened({ personId: w.dana.person.id, sessionId: 's2' }, 's2', m.id)).toBe(true);
    expect((await w.agents.dana.post(`memories/${m.id}/flag`)).body).toMatchObject({ ok: true, state: 'flagged' });
    // The agent's person is the same person: one flag, so one notice for Dana and one for Mara.
    expect((await w.notices('ed')).filter((n) => n.kind === 'flag')).toHaveLength(2);
    expect((await w.agents.ed.delete(`memories/${m.id}/flag`)).body).toMatchObject({ code: 'not-a-maintainer' });
    await w.permit('ed', w.ed.person.id, w.shop.id);
    expect((await w.agents.ed.delete(`memories/${m.id}/flag`)).body).toMatchObject({ ok: true, state: 'active' });
  });
});

describe('asking to maintain a project', () => {
  it('with no maintainer tells every Admin with an Appoint link and nobody else, shows the asker what they wait for, and takes the notices back when it is withdrawn', async () => {
    const w = await setup();
    const asked = await w.as.dana.post(`${WEB}/projects/${w.lab.id}/ask`).set(H);
    expect(asked.status).toBe(201);
    expect(asked.body.ask).toMatchObject({ state: 'waiting', waitingFor: 'a maintainer', madeWhenNoMaintainer: true });
    expect((await w.notices('dana'))[0]).toMatchObject({ head: 'Asked.', rest: 'The Admins are told that you want to maintain lab.', link: { label: 'Open the project' } });
    for (const who of ['root', 'rita'] as const) {
      expect((await w.notices(who))[0]).toMatchObject({ head: 'Dana asked to maintain lab.', rest: 'It has no maintainer, and 0 requests wait.', link: { label: 'Appoint a maintainer', page: 'project' } });
    }
    expect(await w.notices('mara')).toEqual([]);
    expect(await w.notices('ed')).toEqual([]);
    expect(await w.fleet.projectNotices.callouts(w.root.person.id)).toEqual([expect.objectContaining({ text: 'Dana asked to maintain lab. It has no maintainer, and 0 requests wait. Appoint a maintainer in the console.' })]);
    expect((await w.as.dana.post(`${WEB}/projects/${w.lab.id}/ask`).set(H)).body).toMatchObject({ ok: false, code: 'already-asked' });
    expect((await w.as.dana.get(`${WEB}/projects/${w.lab.id}`)).body).toMatchObject({ noMaintainer: true, you: { member: true, maintainer: false, canAsk: true }, ask: { state: 'waiting', waitingFor: 'a maintainer' } });
    expect((await w.as.root.get(`${WEB}/projects/${w.lab.id}/asks`)).body.asks).toEqual([expect.objectContaining({ person: 'Dana', waitingFor: 'a maintainer' })]);
    expect((await w.as.mara.get(`${WEB}/projects/${w.lab.id}/asks`)).status).toBe(403);
    const back = await w.as.dana.delete(`${WEB}/projects/${w.lab.id}/ask`).set(H);
    expect(back.body.ask).toMatchObject({ state: 'ended', howEnded: 'withdrawn' });
    for (const who of ['root', 'rita'] as const) expect((await w.notices(who)).filter((n) => n.kind === 'ask-admin')).toEqual([]);
    expect((await w.as.dana.delete(`${WEB}/projects/${w.lab.id}/ask`).set(H)).status).toBe(404);
  });

  it('is offered with maintainers too: they are told without an Appoint link, the Admins with one, and the asker waits for a decision from the maintainers', async () => {
    const w = await setup();
    const asked = await w.as.dana.post(`${WEB}/projects/${w.shop.id}/ask`).set(H);
    expect(asked.body.ask).toMatchObject({ state: 'waiting', waitingFor: 'a decision from the maintainers', madeWhenNoMaintainer: false });
    expect((await w.notices('dana'))[0]).toMatchObject({ rest: 'The maintainers and the Admins are told that you want to maintain shop.' });
    expect((await w.notices('ed'))[0]).toMatchObject({ head: 'Dana asked to maintain shop.', rest: 'An Admin appoints maintainers.', link: { label: 'Open the project' } });
    // Rita is an Admin and a maintainer: she is told once, as an Admin, and so is an Admin who is not a member.
    for (const who of ['rita', 'root'] as const) expect((await w.notices(who)).filter((n) => n.kind.startsWith('ask'))).toEqual([expect.objectContaining({ kind: 'ask-admin', rest: 'It has 2 maintainers.', link: expect.objectContaining({ label: 'Appoint a maintainer' }) })]);
    expect(await w.notices('mara')).toEqual([]);
    expect((await w.as.ed.get(`${WEB}/projects/${w.shop.id}`)).body).toMatchObject({ openAsks: 1, you: { maintainer: true } });
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}`)).body).not.toHaveProperty('openAsks');
  });

  it('answers a project that is not there as not found to an Admin, as not-a-member to anyone else, and a real project an Admin is not in as readable (#1404)', async () => {
    const w = await setup();
    expect((await w.as.root.get(`${WEB}/projects/99999`)).body).toMatchObject({ ok: false, code: 'not-found' });
    expect((await w.as.root.get(`${WEB}/projects/99999`)).status).toBe(404);
    expect((await w.as.eve.get(`${WEB}/projects/99999`)).body).toMatchObject({ code: 'not-a-member' });
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}`)).status).toBe(403);
    expect((await w.as.root.get(`${WEB}/projects/${w.shop.id}`)).status).toBe(200);
  });

  it('is for a member: a person in no group, an Admin who is not a member and the admin secret are refused, and a maintainer cannot ask', async () => {
    const w = await setup();
    for (const who of ['eve', 'root'] as const) expect(await w.as[who].post(`${WEB}/projects/${w.shop.id}/ask`).set(H)).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    expect((await w.as.secret.post(`${WEB}/projects/${w.shop.id}/ask`).set(H)).status).toBe(403);
    expect((await w.as.ed.post(`${WEB}/projects/${w.shop.id}/ask`).set(H)).body).toMatchObject({ ok: false, code: 'already-maintainer' });
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}`)).status).toBe(403);
    // An Admin who is not a member sees the project's name, who maintains it and the asks, and nothing a member wrote.
    expect((await w.as.root.get(`${WEB}/projects/${w.shop.id}`)).body).toMatchObject({ project: { name: 'shop' }, you: { member: false, admin: true, canAsk: false }, maintainers: { count: 2 }, openAsks: 0, held: 0 });
  });
});

describe('what the person is told', () => {
  it('reaches the person in their reporter session as a callout that only they get, and is the lower-right notice of the console', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const again = await w.report('s1', 'shop', w.sessions.ed);
    expect((again.body.adminNotices as { text: string }[]).map((n) => n.text)).toContain('Dana sent a request to shop. To remove deploys.');
    // The person who sent it reads nothing of Ed's, and the notice is the person's own.
    const danas = await w.report('s2', 'shop', w.sessions.dana);
    expect(JSON.stringify(danas.body.adminNotices ?? [])).not.toContain('sent a request to shop');
    expect((await w.as.secret.get(`${WEB}/project-notices`)).status).toBe(403);
    expect((await request(w.app).get(`${WEB}/project-notices`)).status).toBe(401);
  });

  it('keeps every notice across a restart, from the store, with the names of memories, until the thing is settled or the person opens the outcome', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const sent = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const id = sent.body.request.id as string;
    await w.as.mara.post(`${WEB}/memories/${m.id}/flag`).set(H);
    await w.as.dana.post(`${WEB}/projects/${w.lab.id}/ask`).set(H);
    const before = { ed: await w.notices('ed'), dana: await w.notices('dana'), root: await w.notices('root') };
    expect(before.ed.map((n) => n.kind).sort()).toEqual(['flag', 'request-new']);
    // A server that was started again over the same storage owes the same notices, word for word, and its reporter callouts.
    const again = new Fleet(w.storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
    const heard = async (who: number) => (await again.projectNotices.owedTo(who)).map((n) => [n.kind, n.head, n.rest]);
    expect(await heard(w.ed.person.id)).toEqual(before.ed.map((n) => [n.kind, n.head, n.rest]));
    expect(await heard(w.dana.person.id)).toEqual(before.dana.map((n) => [n.kind, n.head, n.rest]));
    expect((await again.projectNotices.callouts(w.root.person.id)).map((c) => c.text)).toEqual([expect.stringContaining('Dana asked to maintain lab.')]);
    // The decision takes back what told the maintainers and the sender that the request waited, and leaves the outcome, with the memory's name, until the sender opens it.
    expect((await w.decide('ed', id, { outcome: 'reject', reason: REASON })).status).toBe(200);
    expect((await again.projectNotices.owedTo(w.ed.person.id)).map((n) => n.kind)).toEqual(['flag']);
    expect((await again.projectNotices.owedTo(w.rita.person.id)).map((n) => n.kind).sort()).toEqual(['ask-admin', 'flag']);
    const out = (await again.projectNotices.owedTo(w.dana.person.id)).find((n) => n.kind === 'request-rejected');
    expect(out).toMatchObject({ kind: 'request-rejected', rest: `Ed rejected your request to remove deploys. Reason: ${REASON}`, requestId: id });
    await w.as.dana.post(`${WEB}/requests/${id}/seen`).set(H);
    expect((await again.projectNotices.owedTo(w.dana.person.id)).map((n) => n.kind)).toEqual(['ask-sent']);
    // The ask is taken back by its key as before.
    await w.as.dana.delete(`${WEB}/projects/${w.lab.id}/ask`).set(H);
    expect(await again.projectNotices.owedTo(w.dana.person.id)).toEqual([]);
    expect(await again.projectNotices.owedTo(w.root.person.id)).toEqual([]);
  });

  it('shows who sent a request by an agent, who decided it for whom, and the memory name once the text is gone', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const byAgent = await w.agents.dana.post('requests', { action: 'add', type: 'reference', name: 'seed notes', description: 'd', body: 'b' });
    expect(byAgent.body.request).toMatchObject({ requestedByAgentName: 's2', requester: { name: 'Dana' }, name: 'seed notes' });
    const plain = await w.send('mara', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    await w.permit('ed', w.ed.person.id, w.shop.id);
    expect((await w.agents.ed.post(`requests/${byAgent.body.request.id}/decide`, { outcome: 'reject', reason: REASON })).status).toBe(200);
    expect((await w.decide('ed', plain.body.request.id, { outcome: 'reject', reason: REASON })).status).toBe(200);
    await w.storage.brain.trashMemory(m.id, AGENT, NOW);
    const list = await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests?state=decided&sort=memory&dir=asc`);
    expect(list.body.rows.map((r: { name: string; decidedByName: string; decidedByAgentName: string | null; requestedByAgentName: string | null }) => [r.name, r.decidedByName, r.decidedByAgentName, r.requestedByAgentName])).toEqual([
      ['deploys', 'Ed', null, null],
      ['seed notes', 'Ed', 's1', 's2'],
    ]);
    expect((await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests?state=decided&q=seed`)).body.total).toBe(1);
  });

  it('refuses a request whose memory moved after the form was read as stale-request, from the store, and binds the version it was sent from', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const open = vi.spyOn(w.storage.brain, 'openRequest').mockRejectedValueOnce(new BrainError('version-mismatch', 'moved'));
    const late = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    expect(late).toMatchObject({ status: 409, body: { code: 'stale-request' } });
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ baseVersion: m.versionId }), expect.anything(), undefined);
    open.mockRestore();
    expect((await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId })).body.request.baseVersion).toBe(m.versionId);
  });

  it('keeps the ask history in the project log, for maintainers and for an Admin who confirms, and the names of who flagged for maintainers only', async () => {
    const w = await setup();
    await w.as.dana.post(`${WEB}/projects/${w.shop.id}/ask`).set(H);
    await w.as.mara.post(`${WEB}/projects/${w.shop.id}/ask`).set(H);
    await w.as.mara.delete(`${WEB}/projects/${w.shop.id}/ask`).set(H);
    await w.storage.projects.appoint(w.shop.id, w.dana.person.id, NOW + 5);
    const history = (r: { body: { asks: { rows: { person: string; outcome: string; madeWhenNoMaintainer: boolean }[] } } }) => r.body.asks.rows.map((x) => [x.person, x.outcome, x.madeWhenNoMaintainer]).sort();
    const expected = [['Dana', 'appointed', false], ['Mara', 'withdrawn', false]];
    expect(history(await w.as.ed.get(`${WEB}/projects/${w.shop.id}/record`))).toEqual(expected);
    // An Admin who is not a member confirms first, and the maintainers are told while the log is read, as for the rest of it.
    expect((await w.as.root.get(`${WEB}/projects/${w.shop.id}/log`)).body).toMatchObject({ code: 'confirm' });
    const read = await w.as.root.get(`${WEB}/projects/${w.shop.id}/log?confirm=1&askPageSize=1`);
    expect(read.body.asks).toMatchObject({ total: 2, pageSize: 1 });
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live.map((l) => l.text)).toEqual(['Root (an Admin, not a member) is reading shop’s memory log.']);
    expect(JSON.stringify(read.body.asks)).not.toMatch(/reason|body/);
    // A member who is not a maintainer reads neither the log nor who flagged; the page shows a count.
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}/record`)).status).toBe(403);
    const m = await w.shared('deploys');
    await w.as.mara.post(`${WEB}/memories/${m.id}/flag`).set(H);
    await w.as.eve.post(`${WEB}/memories/${m.id}/flag`).set(H);
    const flagged = await w.as.ed.get(`${WEB}/projects/${w.shop.id}/flagged`);
    expect(flagged.body.rows[0]).toMatchObject({ flaggers: 1, flaggedBy: [{ person: 'Mara', personId: w.mara.person.id, at: expect.any(Number) }] });
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}/flagged`)).status).toBe(403);
    expect(JSON.stringify((await w.as.mara.get(`${WEB}/projects/${w.shop.id}`)).body)).not.toContain('Mara');
  });

  it('reads the text of the rows on the page only, and leaves one open entry for each memory shown (#1404)', async () => {
    const w = await setup();
    const ms: Awaited<ReturnType<W['shared']>>[] = [];
    for (let i = 0; i < 30; i++) ms.push(await w.shared(`rule ${String(i).padStart(2, '0')}`));
    for (const m of ms) for (const who of ['dana', 'mara'] as const) expect((await w.send(who, w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: `new by ${who}` })).status).toBe(201);
    const readOpens = async () => {
      await w.fleet.memoryLog.flush();
      const opens = new Map<string, number>();
      for (const m of ms) opens.set(m.id, (await w.storage.brain.memoryLog(m.id, { pageSize: 100 })).rows.filter((e) => e.act === 'open').length);
      return opens;
    };
    const before = await readOpens();
    const read = { withText: 0 };
    for (const name of ['listRequests', 'getRequest'] as const) {
      const real = w.storage.brain[name].bind(w.storage.brain) as (...a: unknown[]) => Promise<unknown>;
      vi.spyOn(w.storage.brain, name).mockImplementation(async (...a: unknown[]) => {
        const out = (await real(...a)) as { rows?: { content: unknown }[]; content?: unknown };
        read.withText += out.rows ? out.rows.filter((r) => r.content !== null).length : out.content ? 1 : 0;
        return out as never;
      });
    }
    const res = await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests?pageSize=25`);
    expect(res.body).toMatchObject({ total: 60, pageSize: 25 });
    expect(res.body.rows).toHaveLength(25);
    // The warnings of a row on the page are still counted from its text.
    expect(res.body.rows[0].warnings).not.toBeNull();
    const shown = new Set(res.body.rows.map((r: { memoryId: string }) => r.memoryId));
    expect(read.withText).toBeLessThanOrEqual(25);
    const after = await readOpens();
    // One entry for each memory on the page, and none for a memory that is not shown.
    for (const [id, n] of after) expect(n - before.get(id)!).toBe(shown.has(id) ? 1 : 0);
  });

  it('lists the requests with search, sort, state and pages, and a member sees theirs only', async () => {
    const w = await setup();
    const ms = [await w.shared('alpha rule'), await w.shared('beta rule'), await w.shared('gamma rule')];
    for (const [i, m] of ms.entries()) await w.send(i === 1 ? 'mara' : 'dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const list = (q: string) => w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests?${q}`);
    expect((await list('sort=memory&dir=asc')).body.rows.map((r: { name: string }) => r.name)).toEqual(['alpha rule', 'beta rule', 'gamma rule']);
    expect((await list('sort=from&dir=asc')).body.rows.map((r: { requester: { name: string } }) => r.requester.name)).toEqual(['Dana', 'Dana', 'Mara']);
    expect((await list('q=mara')).body.rows.map((r: { name: string }) => r.name)).toEqual(['beta rule']);
    expect((await list('q=gamma')).body).toMatchObject({ total: 1 });
    expect((await list('pageSize=25&page=9')).body).toMatchObject({ page: 1, pageSize: 25, total: 3, counts: { pending: 3, decided: 0 } });
    expect((await list('state=decided')).body).toMatchObject({ total: 0, rows: [] });
    expect((await list('mine=1')).body.total).toBe(0);
    expect((await list('state=nope')).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.dana.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ role: 'member', total: 2 });
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ role: 'member', total: 1 });
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}/requests`)).body).toMatchObject({ code: 'not-a-member' });
  });
});

describe('what the console needs of a request (round 3)', () => {
  const save = (w: W, id: string, version: string, body: string, now = NOW + 1) => w.storage.brain.saveMemory(id, { version, content: text('deploys', { body }), author: AGENT }, now);

  it("gives the ordinal of the version a request was made from and of the memory's current one, on a row and on the detail, and none for an add", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const v2 = (await save(w, m.id, m.versionId!, 'second')).memory;
    const sent = await w.send('dana', w.shop.id, { action: 'update', memoryId: m.id, version: v2.versionId, body: 'third try' });
    const add = await w.send('dana', w.shop.id, { action: 'add', type: 'reference', name: 'fresh', description: 'd', body: 'b' });
    await save(w, m.id, v2.versionId!, 'third', NOW + 2);
    const rows = (await w.as.ed.get(`${WEB}/projects/${w.shop.id}/requests`)).body.rows as { id: string; baseVersionNumber: number | null; currentVersionNumber: number | null }[];
    expect(rows.find((r) => r.id === sent.body.request.id)).toMatchObject({ baseVersionNumber: 2, currentVersionNumber: 3 });
    expect(rows.find((r) => r.id === add.body.request.id)).toMatchObject({ baseVersionNumber: null, currentVersionNumber: null });
    const one = await w.as.ed.get(`${WEB}/requests/${sent.body.request.id}`);
    expect(one.body.request).toMatchObject({ baseVersionNumber: 2, currentVersionNumber: 3, stale: true });
    // A decided request keeps the number it was made from.
    await w.decide('ed', sent.body.request.id, { outcome: 'reject', reason: REASON });
    expect((await w.as.ed.get(`${WEB}/requests/${sent.body.request.id}`)).body.request).toMatchObject({ baseVersionNumber: 2, currentVersionNumber: 3 });
  });

  it('gives the text a remove and a link were made from when the memory has moved, as an update does, and none while it has not', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const other = await w.shared('other');
    const rm = await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId });
    const ln = await w.send('mara', w.shop.id, { action: 'link', memoryId: m.id, version: m.versionId, targetMemory: other.id, linkKind: 'related' });
    expect((await w.as.ed.get(`${WEB}/requests/${rm.body.request.id}`)).body.base).toBeNull();
    await save(w, m.id, m.versionId!, 'moved on');
    for (const sent of [rm, ln]) {
      const one = (await w.as.ed.get(`${WEB}/requests/${sent.body.request.id}`)).body;
      expect(one.base).toMatchObject({ body: 'the body of deploys' });
      expect(one.current.content.body).toBe('moved on');
    }
  });

  it('lists who may decide this request and why not, from the same rules a decision is held to, with names only', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const fromDana = (await w.send('dana', w.shop.id, { action: 'remove', memoryId: m.id, version: m.versionId })).body.request.id as string;
    const fromEd = (await w.send('ed', w.shop.id, { action: 'update', memoryId: m.id, version: m.versionId, body: 'mine' })).body.request.id as string;
    const deciders = async (id: string, who: keyof W['as'] = 'ed', q = '') => (await w.as[who].get(`${WEB}/requests/${id}${q}`)).body.deciders as { personId: number; person: string; agent: string | null; may: boolean; why: string }[];
    const ed = w.ed.person.id;
    const rita = w.rita.person.id;
    expect(await deciders(fromDana)).toEqual([
      { personId: ed, person: 'Ed', agent: null, may: true, why: '' },
      { personId: ed, person: 'Ed', agent: 'ed-mbp', may: false, why: 'agent permission is off' },
      { personId: rita, person: 'Rita', agent: null, may: true, why: '' },
      { personId: rita, person: 'Rita', agent: 'rita-mbp', may: false, why: 'agent permission is off' },
    ]);
    await w.permit('ed', w.ed.person.id, w.shop.id);
    expect((await deciders(fromDana)).find((d) => d.person === 'Ed' && d.agent)).toEqual({ personId: ed, person: 'Ed', agent: 'ed-mbp', may: true, why: '' });
    // What a person sent is decided by them in the console, and never by their own agent.
    expect((await deciders(fromEd)).filter((d) => d.person === 'Ed')).toEqual([
      { personId: ed, person: 'Ed', agent: null, may: true, why: 'sent this request, which a person may decide' },
      { personId: ed, person: 'Ed', agent: 'ed-mbp', may: false, why: 'the agent may not decide a request from its own person' },
    ]);
    // A reporter set to Read cannot use the permission.
    await w.storage.brainAccess.setAccess(w.ed.person.id, await w.keyOf(w.ed.person.id), 'read', NOW);
    expect((await deciders(fromDana)).find((d) => d.person === 'Ed' && d.agent)).toMatchObject({ may: false, why: 'the reporter is set to Read' });
    // An Admin who is not a member is listed as reading only, after the confirmation.
    expect((await deciders(fromDana, 'root', '?confirm=1')).find((d) => d.person === 'Root')).toEqual({ personId: w.root.person.id, person: 'Root', agent: null, may: false, why: 'an Admin who is not a member reads only' });
    // The same rule answers the decision itself.
    expect((await w.agents.ed.post(`requests/${fromDana}/decide`, { outcome: 'approve' })).status).toBe(403);
    expect(JSON.stringify(await deciders(fromDana))).not.toContain('the body of');
  });

  it("carries a count of flags on a memory's page for everyone, who flagged for its maintainers only, and the flag limit", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const own = await w.mine(w.dana.person.id, 'danas');
    await w.as.mara.post(`${WEB}/memories/${m.id}/flag`).set(H);
    await w.as.dana.post(`${WEB}/memories/${m.id}/flag`).set(H);
    const member = (await w.as.mara.get(`${WEB}/memories/${m.id}`)).body;
    expect(member).toMatchObject({ flags: 2, flagsToHide: 3 });
    expect(member).not.toHaveProperty('flaggedBy');
    expect(JSON.stringify(member)).not.toContain('Dana');
    const maintainer = (await w.as.ed.get(`${WEB}/memories/${m.id}`)).body;
    expect(maintainer).toMatchObject({ flags: 2, flagsToHide: 3 });
    expect(maintainer.flaggedBy.map((x: { person: string }) => x.person).sort()).toEqual(['Dana', 'Mara']);
    expect(maintainer.flaggedBy[0]).toEqual({ personId: expect.any(Number), person: expect.any(String), at: expect.any(Number), reason: null });
    expect((await w.as.dana.get(`${WEB}/memories/${own.id}`)).body).toMatchObject({ flags: 0 });
    expect((await w.as.mara.get(`${WEB}/projects/${w.shop.id}`)).body).toMatchObject({ limits: { flagsToHide: 3 } });
  });

  it("keeps the reason a flag was made with, for the maintainers and for the owner of a personal memory, never for a member, and cuts it for the tip of the list (#1586)", async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const own = await w.mine(w.dana.person.id, 'danas');
    const LONG = `${'a long reason '.repeat(20)}end`;
    await w.storage.brain.flag(m.id, w.mara.person.id, NOW + 1, undefined, LONG);
    await w.as.dana.post(`${WEB}/memories/${m.id}/flag`).set(H);
    await w.storage.brain.flag(own.id, w.dana.person.id, NOW + 3, undefined, 'my agent was unsure');
    // A member sees the count and nothing of who or why.
    const member = (await w.as.mara.get(`${WEB}/memories/${m.id}`)).body;
    expect(member).toMatchObject({ flags: 2 });
    expect(JSON.stringify(member)).not.toContain('a long reason');
    // A maintainer reads the whole reason on the memory's page, and a flag made with no words has none.
    const page = (await w.as.ed.get(`${WEB}/memories/${m.id}`)).body;
    expect(page.flaggedBy).toEqual([
      { personId: w.dana.person.id, person: 'Dana', at: NOW, reason: null }, { personId: w.mara.person.id, person: 'Mara', at: NOW + 1, reason: LONG },
    ]);
    // The list for the tip carries the reason cut at 160 characters and an ellipsis, and the page has the rest.
    const tip = (await w.as.ed.get(`${WEB}/projects/${w.shop.id}/flagged`)).body.rows[0].flaggedBy[1].reason as string;
    expect(tip).toBe(`${[...LONG].slice(0, 160).join('')}…`);
    expect([...tip]).toHaveLength(161);
    // The owner of a personal memory reads the reasons of its flags, and no one else who can open it does.
    expect((await w.as.dana.get(`${WEB}/memories/${own.id}`)).body.flaggedBy).toEqual([{ personId: w.dana.person.id, person: 'Dana', at: NOW + 3, reason: 'my agent was unsure' }]);
    // An Admin who is a member of the project reads the reasons as a maintainer, with a line in the Admin log that says so and no reason in it.
    expect((await w.as.rita.get(`${WEB}/memories/${m.id}`)).body.flaggedBy).toHaveLength(2);
    const lines = (await w.logged()).filter(([kind]) => kind === 'project_memory_read').map(([, detail]) => detail);
    expect(lines).toContainEqual('Rita read shop’s memories, including why it was flagged, as a maintainer');
    expect(JSON.stringify(await w.logged())).not.toContain('a long reason');
  });

  it('names the project in the confirmation an Admin who is not a member is asked for', async () => {
    const w = await setup();
    const asked = await w.as.root.get(`${WEB}/projects/${w.shop.id}/requests`);
    expect(asked.body).toMatchObject({ ok: false, code: 'confirm', project: { id: w.shop.id, name: 'shop' } });
    const log = await w.as.root.get(`${WEB}/projects/${w.shop.id}/log`);
    expect(log.body).toMatchObject({ code: 'confirm' });
  });
});

describe('the logs name the memory, and the requests of every project maintained (#1680)', () => {
  /** An update of `memory` sent by Dana from its current version. */
  const update = async (w: W, memory: { id: string; versionId: string | null }, projectId: number, over: Record<string, unknown>) =>
    (await w.send('dana', projectId, { action: 'update', memoryId: memory.id, version: memory.versionId, ...over })).body.request as { id: string };

  it('names each memory and says how each request stands in the logs, notes an out-of-date request once when a maintainer opens it, and gives an Admin who is not a member no names (#1680)', async () => {
    const w = await setup();
    const m = await w.shared('deploys');
    const stale = await update(w, m, w.shop.id, { body: 'late', reason: 'SENDER REASON' });
    const win = await update(w, m, w.shop.id, { name: 'deploys-2', body: 'first' });
    expect((await w.decide('ed', win.id, { outcome: 'approve' })).status).toBe(200);

    const open = () => w.as.ed.get(`${WEB}/requests/${stale.id}`);
    await open();
    const detail = (await open()).body;
    expect(detail.log).toEqual([
      { t: NOW, outcome: 'sent', action: 'update', person: 'Dana', agentName: null, fromVersion: 1, toVersion: null, reason: null },
      { t: NOW, outcome: 'stale', action: 'update', person: 'Ed', agentName: null, fromVersion: 1, toVersion: 2, reason: null },
    ]);
    expect((await w.decide('ed', stale.id, { outcome: 'reject', reason: REASON })).status).toBe(200);
    expect((await open()).body.log.at(-1)).toEqual({ t: NOW, outcome: 'rejected', action: 'update', person: 'Ed', agentName: null, fromVersion: 1, toVersion: null, reason: REASON });

    const log = (await w.as.ed.get(`${WEB}/memories/${m.id}/log`)).body.entries as { act: string; memoryName: string; personName: string; request: { outcome: string; sender: string; fromVersion: number; toVersion: number | null; reason: string | null } | null }[];
    expect(log.filter((e) => e.act === 'out-of-date')).toHaveLength(1);
    expect(log.find((e) => e.act === 'approval')).toMatchObject({ memoryName: 'deploys-2', personName: 'Ed', memoryOpenable: true, request: { action: 'update', outcome: 'approved', sender: 'Dana', fromVersion: 1, toVersion: 2, reason: null } });
    expect(log.find((e) => e.act === 'rejection')).toMatchObject({ request: { outcome: 'rejected', reason: REASON } });
    expect(JSON.stringify(log)).not.toContain('SENDER REASON');
    const record = (await w.as.ed.get(`${WEB}/projects/${w.shop.id}/record`)).body.rows as { source: string; act?: string; memoryName?: string | null; request?: unknown }[];
    expect(record.find((r) => r.act === 'approval')).toMatchObject({ memoryName: 'deploys-2', request: { outcome: 'approved' } });

    // An agent's tool gets the request without the console's log.
    await w.permit('ed', w.ed.person.id, w.shop.id);
    const tool = await w.agents.ed.get(`requests/${win.id}`);
    expect(tool.status).toBe(200);
    expect(tool.body).not.toHaveProperty('log');

    // A request to add that is approved shows in the new memory's log, with the name it proposed.
    const add = (await w.send('dana', w.shop.id, { action: 'add', type: 'project', name: 'fresh', description: 'd', body: 'b' })).body.request;
    const added = (await w.decide('ed', add.id, { outcome: 'approve' })).body.applied.memoryId;
    expect((await w.as.ed.get(`${WEB}/memories/${added}/log`)).body.entries.find((e: { act: string }) => e.act === 'approval')).toMatchObject({ memoryName: 'fresh', request: { action: 'add', fromVersion: null, toVersion: 1 } });
    expect((await w.as.ed.get(`${WEB}/requests/${add.id}`)).body.log.at(-1)).toMatchObject({ outcome: 'approved', fromVersion: null, toVersion: 1 });

    // An Admin who is a member is on the Admin log for the record; one who is not reads the logs and a request as before, with none of it.
    expect((await w.as.rita.get(`${WEB}/projects/${w.shop.id}/record`)).status).toBe(200);
    expect((await w.logged()).some(([, detailOf]) => detailOf.includes('Rita') && detailOf.includes('log'))).toBe(true);
    for (const path of [`projects/${w.shop.id}/log`, `memories/${m.id}/log`]) {
      const bare = await w.as.root.get(`${WEB}/${path}?confirm=1`);
      expect(bare.status).toBe(200);
      expect(bare.body.entries.length).toBeGreaterThan(0);
      for (const key of ['memoryName', 'personName', 'request', 'requestId', 'version']) expect(bare.body.entries[0]).not.toHaveProperty(key);
    }
    expect((await w.as.root.get(`${WEB}/requests/${add.id}?confirm=1`)).body.log).toEqual([]);
  });

  it("names a person's own memories in their log, with the agent's machine, and says which can still be opened (#1680)", async () => {
    const w = await setup();
    const brain = w.fleet.brainFor({ personId: w.ed.person.id, agent: { id: '7', name: 'worker' }, sessionId: 's1' });
    const own = await brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.shop.id, content: text('tabs', { type: 'feedback' }), author: AGENT }, NOW);
    const gone = await brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.shop.id, content: text('old', { type: 'feedback' }), author: AGENT }, NOW + 1);
    await brain.purgeExposedSecret(gone.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW + 2);
    const rows = (await w.as.ed.get(`${WEB}/log`)).body.entries as { act: string; memoryId: string; memoryName: string | null; memoryOpenable: boolean; personName: string; machine: string | null; version: number | null }[];
    expect(rows.find((r) => r.memoryId === own.id)).toMatchObject({ memoryName: 'tabs', memoryOpenable: true, personName: 'Ed', machine: 'ed-mbp', version: 1 });
    expect(rows.filter((r) => r.memoryId === gone.id).map((r) => [r.memoryName, r.memoryOpenable])).toEqual([[null, false], [null, false]]);
  });

  it('lists the requests of every project the person maintains and of no other, with the count the overview shows (#1680)', async () => {
    const w = await setup();
    const web = await w.storage.projects.create('web', NOW);
    await w.storage.projects.assignGroup(web.id, w.crew.id, NOW);
    await w.storage.projects.appoint(web.id, w.ed.person.id, NOW);
    const inShop = await update(w, await w.shared('zeta'), w.shop.id, { body: 'x' });
    await update(w, await w.shared('alpha', {}, web.id), web.id, { body: 'y' });

    const list = async (who: 'ed' | 'dana' | 'rita' | 'root', query = '') => (await w.as[who].get(`${WEB}/requests${query}`)).body;
    const pending = await list('ed', '?sort=memory&dir=asc');
    expect(pending).toMatchObject({ ok: true, total: 2, page: 1, pageSize: 25, counts: { pending: 2, decided: 0 }, projects: [{ name: 'shop' }, { name: 'web' }] });
    expect(pending.rows.map((r: { name: string; projectName: string }) => [r.name, r.projectName])).toEqual([['alpha', 'web'], ['zeta', 'shop']]);
    expect((await list('ed', '?q=alp')).rows).toHaveLength(1);
    expect((await w.as.ed.get(`${WEB}/overview`)).body.needs.requests).toBe(2);

    await w.decide('ed', inShop.id, { outcome: 'reject', reason: REASON });
    expect(await list('ed', '?state=decided')).toMatchObject({ total: 1, counts: { pending: 1, decided: 1 }, rows: [{ projectName: 'shop', state: 'rejected', decidedByName: 'Ed' }] });
    // A member maintains nothing, so has no list here, and neither has an Admin in no project. An Admin who is a member sees what they maintain.
    expect(await list('dana')).toMatchObject({ total: 0, rows: [], projects: [], counts: { pending: 0, decided: 0 } });
    expect(await list('root')).toMatchObject({ total: 0, projects: [] });
    expect((await list('rita')).projects).toEqual([{ id: w.shop.id, name: 'shop' }, { id: web.id, name: 'web' }]);
    expect((await w.as.secret.get(`${WEB}/requests`)).status).toBe(403);
  });
});
