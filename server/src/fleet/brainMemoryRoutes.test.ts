// The reporter's routes that read and save a memory (#1398, SPEC 13.3, 13.7 and 13.11): who may read what, what a save refuses, the version a change names, the rate limits, the version window,
// the event each call logs and the entries of the memory log.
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
import { createLogger } from '../logging/logger.js';
import { reporterTarget } from '../../../plugin/core/tls/routes.mjs';
import { isReporterRoute } from '../tlsHttp.js';
import type { BrainContentIn } from '../storage/brainRows.js';
import type { BrainCreateRequest } from '../../../plugin/core/protocol.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const GONE = '00000000-0000-4000-8000-000000000000';
const NO_MEMORY = { ok: false, error: 'No such memory', code: 'not-found' };
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;

const content = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: `about ${name}`, body: `BODY of ${name}`, tags: [], resources: [], ...over });
const fresh = (name: string, over: Record<string, unknown> = {}) => ({ ...({ type: 'feedback', name, description: `about ${name}`, body: 'the body' } satisfies BrainCreateRequest), ...over });

/** Ed and Dana in Crew, which has the projects `alpha`; Root is an Admin of the console in no group. Ed's session s1 is in `alpha`, his s2 in `beta`, which no group has, and s3 in no project. */
async function setup() {
  let now = NOW;
  const lines: Record<string, unknown>[] = [];
  const storage = openSqliteStorage(':memory:', NOW);
  const logger = createLogger({ format: 'json', write: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) });
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => now, logger, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {}, logger }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id]);
  const root = await people.createPerson('Root');
  await fleet.features.setFeature(BRAIN, true);
  const alpha = await storage.projects.create('alpha', NOW);
  const beta = await storage.projects.create('beta', NOW);
  await storage.projects.assignGroup(alpha.id, crew.id, NOW);

  const report = async (sid: string, repo: string | null, who: { name: string; token: string; machine: string }, version = CURRENT) => {
    const r = fixtureReport();
    r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: 'memory' };
    if (repo) r.session.originRepo = repo;
    else delete r.session.originRepo;
    r.userName = who.name;
    r.reporter = { ...r.reporter, version };
    r.machine = { name: who.machine, id: `${who.machine}-0000001`, os: 'macOS 27.0.1' };
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', who.token).send(r)).status).toBe(200);
  };
  const edAt = { name: 'Ed', token: ed.token, machine: 'ed-mbp' };
  const rootAt = { name: 'Root', token: root.token, machine: 'root-mbp' };
  await report('s1', 'alpha', edAt);
  await report('s2', 'beta', edAt);
  await report('s3', null, edAt);
  await report('r1', 'alpha', rootAt);
  const turnOn = async (name: string, token: string, personId: number) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    const key = (await fleet.peers.reporters.ofOwner(personId))[0]!.key;
    expect((await a.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode: 'memory', access: 'readwrite' })).status).toBe(200);
  };
  await turnOn('Ed', ed.token, ed.person.id);
  await turnOn('Root', root.token, root.person.id);
  await fleet.brainSearch.start();

  const url = (sid: string, path: string) => `/api/fleet/sessions/${sid}/brain/${path}`;
  const as = (token: string) => ({
    get: (sid: string, id: string) => request(app).get(url(sid, `memories/${id}`)).set('X-Podium-Token', token),
    resource: (sid: string, id: string, rid: string) => request(app).get(url(sid, `memories/${id}/resources/${rid}`)).set('X-Podium-Token', token),
    create: (sid: string, body: unknown) => request(app).post(url(sid, 'memories')).set('X-Podium-Token', token).send(body as object),
    change: (sid: string, id: string, body: unknown) => request(app).put(url(sid, `memories/${id}`)).set('X-Podium-Token', token).send(body as object),
    remove: (sid: string, id: string, version?: string | null, body: unknown = { reason: 'No longer true' }) => request(app).delete(url(sid, `memories/${id}`)).query(version ? { version } : {}).set('X-Podium-Token', token).send(body as object),
    checked: (sid: string, id: string) => request(app).post(url(sid, `memories/${id}/checked`)).set('X-Podium-Token', token),
    vote: (sid: string, id: string, reason: string) => request(app).post(url(sid, `memories/${id}/vote`)).set('X-Podium-Token', token).send({ reason }),
    flag: (sid: string, id: string) => request(app).post(url(sid, `memories/${id}/flag`)).set('X-Podium-Token', token),
  });
  const mine = (ownerId: number, projectId: number | null, name: string, over: Partial<BrainContentIn> = {}) => storage.brain.createMemory({ kind: 'personal', ownerId, projectId, content: content(name, over), author: AGENT }, now);
  const shared = (projectId: number, name: string, over: Partial<BrainContentIn> = {}) => storage.brain.createMemory({ kind: 'project', projectId, content: content(name, { type: 'project', ...over }), author: AGENT }, now);
  const log = async (personId: number) => {
    await fleet.flush();
    return (await storage.brain.personLog(personId)).rows.reverse();
  };
  const projectLog = async (projectId: number) => {
    await fleet.flush();
    return (await storage.brain.projectLog(projectId)).rows.reverse();
  };
  return { app, storage, fleet, lines, ed, dana, root, alpha, beta, report, edAt, as, ed_: as(ed.token), mine, shared, log, projectLog, tick: (ms: number) => (now += ms) };
}

describe('podium_brain_get', () => {
  it("returns the person's own memory with its body, version and resource list, no resource content, and records one open by the session's agent", async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'tabs', { tags: ['style'], resources: [{ name: 'ref', description: 'd', content: 'RESOURCE TEXT' }] });
    const out = await w.ed_.get('s1', m.id);
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body.memory).toMatchObject({
      id: m.id, kind: 'personal', project: { id: w.alpha.id, name: 'alpha' }, type: 'feedback', name: 'tabs', description: 'about tabs', body: 'BODY of tabs', tags: ['style'], version: m.versionId, flagged: false,
      writtenBy: { kind: 'agent', name: 'worker' }, weight: 0, links: [], supersededBy: [],
      resources: [{ name: 'ref', description: 'd', size: 13 }],
    });
    expect(JSON.stringify(out.body)).not.toContain('RESOURCE TEXT');
    const entries = await w.log(w.ed.person.id);
    expect(entries.map((e) => [e.act, e.memoryId, e.sessionId, e.personId, e.agentName])).toEqual([['open', m.id, 's1', w.ed.person.id, 's1']]);
    expect(entries[0]!.agentId).toBe(String(w.fleet.peers.messages.live('s1')!.agentId));
  });

  it('says a flagged memory is flagged, and links only what the reader may read, with what supersedes it', async () => {
    const w = await setup();
    const a = await w.mine(w.ed.person.id, w.alpha.id, 'old way');
    const b = await w.mine(w.ed.person.id, w.alpha.id, 'new way');
    const global = await w.mine(w.ed.person.id, null, 'global way');
    const elsewhere = await w.mine(w.ed.person.id, w.beta.id, 'beta way');
    for (const [from, to] of [[b.id, a.id], [global.id, a.id], [elsewhere.id, a.id]]) await w.storage.brain.addEdge({ kind: 'supersedes', fromId: from!, toId: to!, by: AGENT }, NOW);
    await w.storage.brain.flagMemory(a.id, true, NOW);
    const out = (await w.ed_.get('s1', a.id)).body.memory;
    expect(out.flagged).toBe(true);
    expect(out.links.map((l: { name: string; direction: string }) => [l.name, l.direction]).sort()).toEqual([['global way', 'from'], ['new way', 'from']]);
    // A Global memory is not of the same project, so its edge does not mark this one superseded.
    expect(out.supersededBy).toEqual([b.id]);
  });

  it("does not let an agent in one repository read another project's memory by id, and answers it as one that is not there", async () => {
    const w = await setup();
    await w.storage.projects.assignGroup(w.beta.id, (await w.storage.people.createGroup('Both')).id, NOW);
    const betaShared = await w.shared(w.beta.id, 'beta shared');
    const betaMine = await w.mine(w.ed.person.id, w.beta.id, 'beta mine');
    const alphaShared = await w.shared(w.alpha.id, 'alpha shared');
    const danas = await w.mine(w.dana.person.id, w.alpha.id, 'danas');
    const danasGlobal = await w.mine(w.dana.person.id, null, 'danas global');
    const trashed = await w.mine(w.ed.person.id, w.alpha.id, 'trashed');
    await w.storage.brain.trashMemory(trashed.id, AGENT, NOW);
    for (const id of [betaShared.id, betaMine.id, danas.id, danasGlobal.id, trashed.id, GONE, 'not-an-id', '%00%00%00%00%00%00%00%00']) {
      const out = await w.ed_.get('s1', id);
      expect([out.status, out.body], id).toEqual([404, NO_MEMORY]);
      expect((await w.ed_.resource('s1', id, GONE)).body, id).toEqual(NO_MEMORY);
      expect((await w.ed_.change('s1', id, { version: GONE, body: 'x' })).body, id).toEqual(NO_MEMORY);
    }
    // A member of the project reads its memory, and a session in no project reads none of any project.
    expect((await w.ed_.get('s1', alphaShared.id)).status).toBe(200);
    expect((await w.ed_.get('s3', alphaShared.id)).body).toEqual(NO_MEMORY);
    // A person who is not a member of the session's project does not read it.
    expect((await w.ed_.get('s2', betaShared.id)).body).toEqual(NO_MEMORY);
    // None of the refusals left an open: only the one read that was made did.
    expect((await w.projectLog(w.beta.id)).map((e) => e.act)).toEqual([]);
    expect(await w.log(w.dana.person.id)).toEqual([]);
    expect((await w.projectLog(w.alpha.id)).map((e) => [e.act, e.memoryId])).toEqual([['open', alphaShared.id]]);
  });

  it('answers an Admin who is neither the owner nor a member as for no memory, and refuses the admin secret', async () => {
    const w = await setup();
    const eds = await w.mine(w.ed.person.id, null, 'eds own', { resources: [{ name: 'r', description: '', content: 'c' }] });
    const shared = await w.shared(w.alpha.id, 'alpha shared');
    // Root is no member of alpha and owns neither: the answer is that of a memory that is not there.
    for (const id of [eds.id, shared.id]) {
      expect((await w.as(w.root.token).get('r1', id)).body).toEqual(NO_MEMORY);
      expect((await w.as(w.root.token).resource('r1', id, eds.current!.content.resources[0]!.id)).body).toEqual(NO_MEMORY);
    }
    // Another person's session is not found, whoever asks.
    expect((await w.as(w.root.token).get('s1', eds.id)).status).toBe(404);
    const secret = await w.as(SECRET).get('s1', eds.id);
    expect(secret.status).toBeGreaterThanOrEqual(401);
    expect(JSON.stringify(secret.body)).not.toContain('eds own');
    expect(await w.log(w.ed.person.id)).toEqual([]);
  });
});

describe('podium_brain_resource', () => {
  it('returns one resource of the current version, follows a change, and is not found once removed', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'with refs', { resources: [{ name: 'a', description: 'da', content: 'first' }, { name: 'b', description: '', content: 'second' }] });
    const [a, b] = m.current!.content.resources;
    expect((await w.ed_.resource('s1', m.id, a!.id)).body).toMatchObject({ ok: true, memoryId: m.id, version: m.versionId, kind: 'personal', project: null, resource: { id: a!.id, name: 'a', description: 'da', content: 'first' } });
    const changed = await w.ed_.change('s1', m.id, { version: m.versionId, resources: [{ id: a!.id, content: 'changed' }] });
    expect(changed.status).toBe(200);
    expect((await w.ed_.resource('s1', m.id, a!.id)).body.resource).toEqual({ id: a!.id, name: 'a', description: 'da', content: 'changed' });
    expect(await w.ed_.resource('s1', m.id, b!.id)).toMatchObject({ status: 404, body: { code: 'not-found' } });
  });
});

describe('what an open counts as', () => {
  it('is one use for the person that day, moves last_used each time and lets the session vote; a resource read is none of these', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs', { resources: [{ name: 'r', description: '', content: 'c' }] });
    const use = async () => (await w.storage.brain.weightsOf([m.id]))[0]!.weight!.use;
    const lastUsed = async () => (await w.storage.brain.memoryHeader(m.id))!.lastUsed;
    expect((await w.ed_.resource('s1', m.id, m.current!.content.resources[0]!.id)).status).toBe(200);
    expect([await use(), await lastUsed()]).toEqual([0, null]);
    expect(await w.ed_.vote('s1', m.id, 'up')).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect((await w.ed_.get('s1', m.id)).body.memory.weight).toBe(0);
    expect([await use(), await lastUsed()]).toEqual([1, NOW]);
    w.tick(1000);
    expect((await w.ed_.get('s3', m.id)).status).toBe(200);
    // A second open the same day adds no use, and the time of the last open moves.
    expect([await use(), await lastUsed()]).toEqual([1, NOW + 1000]);
    expect((await w.ed_.vote('s1', m.id, 'up')).status).toBe(200);
  });

  it('counts nothing for an open that is refused', async () => {
    const w = await setup();
    const danas = await w.mine(w.dana.person.id, null, 'danas');
    expect((await w.ed_.get('s1', danas.id)).status).toBe(404);
    expect((await w.storage.brain.memoryHeader(danas.id))!.lastUsed).toBeNull();
    expect(w.fleet.brainSessions.hasOpened('s1', danas.id)).toBe(false);
  });
});

describe('podium_brain_checked', () => {
  it("records that the person's memory is still true, by the session's agent, which get and search then say, and a new body does not set it", async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule');
    expect((await w.ed_.get('s1', m.id)).body.memory.checkedAt).toBeNull();
    const changed = await w.ed_.change('s1', m.id, { version: m.versionId, body: 'new body' });
    expect((await w.storage.brain.memoryHeader(m.id))!.checkedAt).toBeNull();
    w.tick(1000);
    const out = await w.ed_.checked('s1', m.id);
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body).toEqual({ ok: true, id: m.id, checkedAt: NOW + 1000 });
    const agentId = String(w.fleet.peers.messages.live('s1')!.agentId);
    expect((await w.storage.brain.memoryHeader(m.id))!).toMatchObject({ checkedAt: NOW + 1000, checkedBy: `agent:${agentId}`, checkedByName: 's1', versionId: changed.body.version });
    expect((await w.ed_.get('s1', m.id)).body.memory.checkedAt).toBe(NOW + 1000);
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'zebra' });
    expect(found.body.items).toMatchObject([{ id: m.id, checkedAt: NOW + 1000 }]);
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'change').map((e) => [e.memoryId, e.agentId, e.sessionId])).toEqual([[m.id, agentId, 's1'], [m.id, agentId, 's1']]);
    expect(w.lines.filter((l) => l.event === 'brain.call' && l.tool === 'podium_brain_checked')).toMatchObject([{ outcome: 'ok', memory_ids: m.id, person_id: w.ed.person.id }]);
  });

  it('is refused for a project memory, a maintainer included, and answers one the reader may not read as one that is not there', async () => {
    const w = await setup();
    await w.storage.projects.appoint(w.alpha.id, w.ed.person.id, NOW);
    const shared = await w.shared(w.alpha.id, 'shared');
    expect(await w.ed_.checked('s1', shared.id)).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    const danas = await w.mine(w.dana.person.id, w.alpha.id, 'danas');
    const elsewhere = await w.mine(w.ed.person.id, w.beta.id, 'beta mine');
    const trashed = await w.mine(w.ed.person.id, null, 'trashed');
    await w.storage.brain.trashMemory(trashed.id, AGENT, NOW);
    for (const id of [danas.id, elsewhere.id, trashed.id, GONE, 'not-an-id']) {
      const out = await w.ed_.checked('s1', id);
      expect([out.status, out.body], id).toEqual([404, NO_MEMORY]);
    }
    for (const id of [shared.id, danas.id, elsewhere.id, trashed.id]) expect((await w.storage.brain.memoryHeader(id))!.checkedAt).toBeNull();
  });
});

describe('podium_brain_delete', () => {
  it("moves the person's memory to the trash from the current version, restorable, out of search and get, and on record as the agent's", async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule');
    const out = await w.ed_.remove('s1', m.id, m.versionId);
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body).toEqual({ ok: true, id: m.id, trashedAt: NOW });
    const agentId = String(w.fleet.peers.messages.live('s1')!.agentId);
    // The trash, not a purge: the text is still there for a restore.
    expect((await w.storage.brain.memoryView(m.id))!).toMatchObject({ state: 'trashed', trashedBy: `agent:${agentId}`, trashedByName: 's1', trashReason: 'No longer true', current: { content: { name: 'zebra rule' } } });
    expect((await w.ed_.get('s1', m.id)).body).toEqual(NO_MEMORY);
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'zebra' });
    expect(found.body.items).toEqual([]);
    expect(await w.storage.brain.restoreMemory(m.id, NOW + 1)).toMatchObject({ state: 'active' });
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'delete').map((e) => [e.memoryId, e.agentId, e.sessionId])).toEqual([[m.id, agentId, 's1']]);
  });

  it('answers a repeated delete as the first, changing and recording nothing more', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    const first = await w.ed_.remove('s1', m.id, m.versionId);
    const held = await w.storage.brain.memoryHeader(m.id);
    w.tick(1000);
    const again = await w.ed_.remove('s1', m.id, m.versionId);
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await w.storage.brain.memoryHeader(m.id)).toEqual(held);
    expect((await w.log(w.ed.person.id)).map((e) => e.act)).toEqual(['delete']);
    // From another version it is refused, and once it is a tombstone it is not found.
    expect(await w.ed_.remove('s1', m.id, GONE)).toMatchObject({ status: 409, body: { code: 'version-mismatch' } });
    await w.storage.brain.purgeExposedSecret(m.id, AGENT, NOW);
    expect((await w.ed_.remove('s1', m.id, m.versionId)).body).toEqual(NO_MEMORY);
  });

  it('names the version it was made from, and is refused without one or from an old one', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    const changed = await w.ed_.change('s1', m.id, { version: m.versionId, body: 'newer' });
    expect(await w.ed_.remove('s1', m.id, null)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await w.ed_.remove('s1', m.id, m.versionId)).toMatchObject({ status: 409, body: { code: 'version-mismatch' } });
    expect((await w.storage.brain.memoryHeader(m.id))!.state).toBe('active');
    expect((await w.ed_.remove('s1', m.id, changed.body.version)).status).toBe(200);
  });

  it('needs a reason of at most 300 characters with no secret, says what to do, and keeps it as one line (#1697)', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    // None, as an older reporter sends it, a blank one and one that is not text.
    for (const body of [undefined, {}, { reason: '' }, { reason: ' \n\t ' }, { reason: 7 }]) {
      const out = await w.ed_.remove('s1', m.id, m.versionId, body ?? '');
      expect(out, JSON.stringify(body)).toMatchObject({ status: 400, body: { code: 'invalid', error: 'A delete needs a reason: send "reason", one line of at most 300 characters that says why, with no secrets. A reporter that sends none needs updating.' } });
    }
    expect(await w.ed_.remove('s1', m.id, m.versionId, { reason: 'r'.repeat(301) })).toMatchObject({ status: 400, body: { code: 'invalid', error: 'Nothing was deleted: the reason is at most 300 characters. Say it in fewer words and delete again.' } });
    const secret = await w.ed_.remove('s1', m.id, m.versionId, { reason: `the key AKIA${'Q3EGWXLZ7P2NRTVB'} leaked` });
    expect(secret).toMatchObject({ status: 422, body: { code: 'secret-found' } });
    expect(secret.body.error).toContain('Remove it and delete again.');
    expect(JSON.stringify([secret.body, w.lines])).not.toContain('Q3EGWXLZ7P2NRTVB');
    expect((await w.storage.brain.memoryHeader(m.id))!.state).toBe('active');
    // Line ends and tabs become spaces and other controls go, as in a memory's name. 300 characters are kept.
    const long = 'r'.repeat(300 - 'gone for good '.length);
    expect((await w.ed_.remove('s1', m.id, m.versionId, { reason: `  gone\nfor\tgo\u0007od ${long} ` })).status).toBe(200);
    expect((await w.storage.brain.memoryHeader(m.id))!.trashReason).toBe(`gone for good ${long}`);
    expect(JSON.stringify(w.lines)).not.toContain('gone for good');
  });

  it('deletes no project memory, a maintainer included, and answers one the reader may not read as one that is not there', async () => {
    const w = await setup();
    await w.storage.projects.appoint(w.alpha.id, w.ed.person.id, NOW);
    const shared = await w.shared(w.alpha.id, 'shared');
    expect(await w.ed_.remove('s1', shared.id, shared.versionId)).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    const goneShared = await w.shared(w.alpha.id, 'gone shared');
    await w.storage.brain.trashMemory(goneShared.id, AGENT, NOW);
    const danas = await w.mine(w.dana.person.id, w.alpha.id, 'danas');
    const danasGone = await w.mine(w.dana.person.id, null, 'danas gone');
    await w.storage.brain.trashMemory(danasGone.id, AGENT, NOW);
    const elsewhere = await w.mine(w.ed.person.id, w.beta.id, 'beta mine');
    const elsewhereGone = await w.mine(w.ed.person.id, w.beta.id, 'beta gone');
    await w.storage.brain.trashMemory(elsewhereGone.id, AGENT, NOW);
    for (const m of [goneShared, danas, danasGone, elsewhere, elsewhereGone, { id: GONE, versionId: GONE }, { id: 'not-an-id', versionId: GONE }]) {
      const out = await w.ed_.remove('s1', m.id, m.versionId);
      expect([out.status, out.body], m.id).toEqual([404, NO_MEMORY]);
    }
    // The same without a version: a refused id says nothing about what is wrong with the call.
    expect((await w.ed_.remove('s1', danas.id, null)).body).toEqual(NO_MEMORY);
    for (const id of [shared.id, danas.id, elsewhere.id]) expect((await w.storage.brain.memoryHeader(id))!.state).toBe('active');
  });

  it('spends the save rate of the session, as a save does', async () => {
    const w = await setup();
    for (let i = 0; i < 20; i++) expect((await w.ed_.remove('s1', GONE, GONE)).status).toBe(404);
    const over = await w.ed_.remove('s1', GONE, GONE);
    expect(over).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect(over.headers['retry-after']).toBe('60');
    expect((await w.ed_.create('s1', fresh('x', { anyway: true }))).status).toBe(429);
  });
});

describe('vote and flag as tool calls', () => {
  it('count against the 60 calls a minute and are logged with the tool, ids and outcome', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    await w.ed_.vote('s1', m.id, 'not-relevant');
    await w.ed_.flag('s1', m.id);
    await w.ed_.flag('s1', GONE);
    expect(w.lines.filter((l) => l.event === 'brain.call').map((c) => [c.tool, c.outcome, c.memory_ids])).toEqual([
      ['podium_brain_vote', 'ok', m.id],
      ['podium_brain_flag', 'ok', m.id],
      ['podium_brain_flag', 'not-found', GONE],
    ]);
    for (let i = 0; i < 57; i++) await w.ed_.get('s1', GONE);
    expect(await w.ed_.vote('s1', m.id, 'not-relevant')).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect(await w.ed_.flag('s1', m.id)).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect(await w.ed_.checked('s1', m.id)).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
  });

  it('holds a person to 20 flags a day over all their sessions, an unsafe vote among them, and leaves other votes alone', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    expect((await w.ed_.get('s1', m.id)).status).toBe(200);
    for (let i = 0; i < 10; i++) expect((await w.ed_.flag('s1', m.id)).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await w.ed_.flag('s3', m.id)).status).toBe(200);
    expect((await w.ed_.vote('s1', m.id, 'unsafe')).status).toBe(200);
    const over = await w.ed_.flag('s3', m.id);
    expect(over).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect(over.headers['retry-after']).toBe('86400');
    expect(await w.ed_.vote('s1', m.id, 'unsafe')).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect((await w.ed_.vote('s1', m.id, 'outdated')).status).toBe(200);
    // Another person has their own twenty, and a day later Ed has them again.
    const roots = await w.mine(w.root.person.id, null, 'roots');
    expect((await w.as(w.root.token).flag('r1', roots.id)).status).toBe(200);
    w.tick(86_400_000);
    await w.report('s1', 'alpha', w.edAt);
    expect((await w.ed_.flag('s1', m.id)).status).toBe(200);
  });

  it("does not take one of the day's flags for a flag or an unsafe vote that was refused", async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    for (let i = 0; i < 15; i++) expect((await w.ed_.flag('s1', GONE)).status).toBe(404);
    // Not opened in this session, so the vote is refused.
    for (let i = 0; i < 15; i++) expect((await w.ed_.vote('s1', m.id, 'unsafe')).status).toBe(400);
    expect((await w.ed_.flag('s1', m.id)).status).toBe(200);
  });
});

describe('links of an opened memory', () => {
  it('still names what supersedes it when it has more links than are listed', async () => {
    const w = await setup();
    const old = await w.mine(w.ed.person.id, null, 'old');
    for (let i = 0; i < 50; i++) {
      const other = await w.mine(w.ed.person.id, null, `other ${i}`);
      await w.storage.brain.addEdge({ kind: 'related', fromId: old.id, toId: other.id, by: AGENT }, NOW);
    }
    const newer = await w.mine(w.ed.person.id, null, 'newer');
    await w.storage.brain.addEdge({ kind: 'supersedes', fromId: newer.id, toId: old.id, by: AGENT }, NOW + 1);
    expect((await w.ed_.get('s1', old.id)).body.memory.supersededBy).toEqual([newer.id]);
  });
});

describe('podium_brain_save: a new memory', () => {
  it("is the person's own, in the session's project or Global when asked, written by the session's agent, and found by a search at once", async () => {
    const w = await setup();
    const out = await w.ed_.create('s1', fresh('Run the linter', { tags: ['CI'], resources: [{ name: 'cmd', content: 'npm run lint' }] }));
    expect(out.status).toBe(201);
    expect(out.body).toMatchObject({ ok: true, created: true });
    const saved = (await w.storage.brain.memoryView(out.body.id))!;
    expect(saved).toMatchObject({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.alpha.id, versionId: out.body.version, writtenByName: 's1', writtenBy: `agent:${w.fleet.peers.messages.live('s1')!.agentId}` });
    expect(saved.current!.content).toMatchObject({ tags: ['ci'], resources: [{ name: 'cmd', content: 'npm run lint', description: '' }] });
    const global = await w.ed_.create('s1', fresh('Prefers short answers', { global: true }));
    expect((await w.storage.brain.memoryHeader(global.body.id))!.projectId).toBeNull();
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'linter' });
    expect(found.body.items.map((i: { id: string }) => i.id)).toEqual([out.body.id]);
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'create').map((e) => [e.memoryId, e.sessionId])).toEqual([[out.body.id, 's1'], [global.body.id, 's1']]);
  });

  it('takes no person, project or kind from the call', async () => {
    const w = await setup();
    const out = await w.ed_.create('s1', fresh('Mine only', { kind: 'project', ownerId: w.dana.person.id, projectId: w.beta.id, project: 'beta', author: 'x' }));
    expect((await w.storage.brain.memoryHeader(out.body.id))!).toMatchObject({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.alpha.id });
  });

  it('saves only a Global memory where there is no project, of type user or feedback', async () => {
    const w = await setup();
    expect(await w.ed_.create('s3', fresh('No project here'))).toMatchObject({ status: 422, body: { code: 'no-project' } });
    expect(await w.ed_.create('s3', fresh('No project here', { global: true, type: 'reference' }))).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect((await w.ed_.create('s3', fresh('No project here', { global: true }))).status).toBe(201);
  });

  it('lists the similar memories first and creates nothing until told to create it anyway', async () => {
    const w = await setup();
    const old = await w.mine(w.ed.person.id, w.alpha.id, 'Deploy to staging');
    await w.mine(w.ed.person.id, w.alpha.id, 'Unrelated note', { body: 'we deploy on Fridays' });
    await w.mine(w.dana.person.id, w.alpha.id, 'Deploy to staging');
    await w.shared(w.alpha.id, 'Deploy to staging');
    const held = await w.ed_.create('s1', fresh('Deploy to the staging server'));
    expect(held.status).toBe(200);
    expect(held.body).toEqual({ ok: true, created: false, similar: [{ id: old.id, type: 'feedback', name: 'Deploy to staging', description: 'about Deploy to staging', tags: [], global: false, flagged: false }] });
    expect(JSON.stringify(held.body)).not.toContain('BODY of');
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(2);
    // The look is a search of the person's own, on record as one.
    expect((await w.log(w.ed.person.id)).map((e) => e.act)).toEqual(['search']);
    expect((await w.ed_.create('s1', fresh('Deploy to the staging server', { anyway: true }))).status).toBe(201);
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(3);
  });

  it('waits for the index rather than create unchecked, unless told to create anyway', async () => {
    const w = await setup();
    w.fleet.brainSearch.stop();
    (w.fleet.brainSearch as unknown as { state: string }).state = 'building';
    const waiting = await w.ed_.create('s1', fresh('Something new'));
    expect(waiting).toMatchObject({ status: 503, body: { code: 'indexing' } });
    expect(waiting.headers['retry-after']).toBe('5');
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(0);
    expect((await w.ed_.create('s1', fresh('Something new', { anyway: true }))).status).toBe(201);
  });

  it('refuses a secret wherever it is, naming the pattern and never the text, and writes and logs nothing of it', async () => {
    const w = await setup();
    const cases = [
      fresh(`key ${KEY}`),
      fresh('a', { description: KEY }),
      fresh('b', { body: `before\n${KEY}\nafter` }),
      // A control character inside it is stripped before it is stored, so it is read as it will be stored.
      fresh('c', { body: `AKIA\u0000${KEY.slice(4)}` }),
      fresh('d', { resources: [{ name: 'r', content: KEY }] }),
      fresh('e', { resources: [{ name: 'r', description: KEY, content: '' }] }),
      fresh('f', { resources: [{ name: KEY, content: '' }] }),
    ];
    for (const body of cases) {
      const out = await w.ed_.create('s1', body);
      expect([out.status, out.body.code], JSON.stringify(body).slice(0, 60)).toEqual([422, 'secret-found']);
      expect(out.body.error).toMatch(/AWS/i);
      expect(JSON.stringify(out.body)).not.toContain(KEY.slice(4));
    }
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(0);
    expect(await w.log(w.ed.person.id)).toEqual([]);
    expect(JSON.stringify(w.lines)).not.toContain(KEY.slice(4));
  });

  it('refuses a list of tags far longer than a memory holds, however the entries repeat', async () => {
    const w = await setup();
    expect(await w.ed_.create('s1', fresh('x', { tags: Array.from({ length: 101 }, () => 'a') }))).toMatchObject({ status: 400, body: { code: 'invalid' } });
  });

  it('refuses a Global memory of a type that cannot be Global before it lists similar ones', async () => {
    const w = await setup();
    await w.mine(w.ed.person.id, w.alpha.id, 'Deploy to staging');
    expect(await w.ed_.create('s1', fresh('Deploy to staging', { global: true, type: 'reference' }))).toMatchObject({ status: 400, body: { code: 'invalid' } });
  });

  it('checks a save against the limits the Admin saved, a raised one accepted and a lowered one refused, with the limit named (#1584)', async () => {
    const w = await setup();
    expect(await w.ed_.create('s1', fresh('n'.repeat(121)))).toMatchObject({ status: 422, body: { limit: 'name' } });
    await w.storage.brain.setBrainLimits({ name: 200, body: 5 }, NOW);
    expect(await w.ed_.create('s1', fresh('n'.repeat(121), { body: 'short' }))).toMatchObject({ status: 201, body: { ok: true } });
    expect(await w.ed_.create('s1', fresh('other', { body: 'too long now' }))).toMatchObject({ status: 422, body: { code: 'over-limit', limit: 'body' } });
  });

  it('checks the lengths, control characters and tags on the server, naming the limit', async () => {
    const w = await setup();
    expect(await w.ed_.create('s1', fresh('n'.repeat(121)))).toMatchObject({ status: 422, body: { code: 'over-limit', limit: 'name' } });
    expect(await w.ed_.create('s1', fresh('x', { description: 'd'.repeat(301) }))).toMatchObject({ status: 422, body: { limit: 'description' } });
    expect(await w.ed_.create('s1', fresh('x', { body: 'b'.repeat(10_001) }))).toMatchObject({ status: 422, body: { limit: 'body' } });
    expect(await w.ed_.create('s1', fresh('x', { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }))).toMatchObject({ status: 422, body: { limit: 'tags' } });
    expect(await w.ed_.create('s1', fresh('x', { resources: [{ name: 'r', content: 'c'.repeat(8001) }] }))).toMatchObject({ status: 422, body: { limit: 'resource' } });
    const bad = [
      {}, { name: 'x' }, fresh('x', { tags: ['No Spaces'] }), fresh('x', { type: 'note' }), fresh(''), fresh('x', { body: 5 }), fresh('x', { tags: 'a' }), fresh('x', { tags: [1] }), fresh('x', { resources: {} }),
      fresh('x', { resources: ['r'] }), fresh('x', { resources: [{ name: 1 }] }), fresh('x', { resources: [{ id: GONE, name: 'r' }] }), fresh('x', { global: 'yes' }), fresh('x', { anyway: 1 }),
      fresh('x', { links: [{ kind: 'blocks', id: GONE }] }), fresh('x', { links: [{ kind: 'related', id: 'nope' }] }), fresh('x', { links: Array.from({ length: 11 }, () => ({ kind: 'related', id: GONE })) }),
    ];
    for (const [i, body] of bad.entries()) {
      // A new minute now and then, so the save rate is not what refuses.
      if (i % 10 === 0) w.tick(60_000);
      expect(await w.ed_.create('s1', body), JSON.stringify(body).slice(0, 80)).toMatchObject({ status: 400, body: { ok: false, code: 'invalid' } });
    }
    w.tick(60_000);
    expect((await w.ed_.create('s1', 'not json')).status).toBe(400);
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(0);
    const clean = await w.ed_.create('s1', fresh('Tidy\u202e name\n', { body: 'a\u0007b\r\nc' }));
    expect((await w.storage.brain.memoryView(clean.body.id))!.current!.content).toMatchObject({ name: 'Tidy name', body: 'ab\nc' });
  });
});

describe('podium_brain_save: a change', () => {
  it('names the version it was made from, keeps what it leaves out, and records one change and no open', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'tabs', { tags: ['style'], resources: [{ name: 'ref', description: 'd', content: 'kept' }] });
    expect(await w.ed_.change('s1', m.id, { body: 'no version' })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    const out = await w.ed_.change('s1', m.id, { version: m.versionId, body: 'Use spaces.' });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, created: false, id: m.id, changed: true });
    expect(JSON.stringify(out.body)).not.toContain('Use spaces');
    expect((await w.storage.brain.memoryView(m.id))!.current!.content).toMatchObject({ name: 'tabs', description: 'about tabs', body: 'Use spaces.', tags: ['style'], resources: [{ name: 'ref', content: 'kept' }] });
    const stale = await w.ed_.change('s1', m.id, { version: m.versionId, body: 'from the old one' });
    expect(stale).toMatchObject({ status: 409, body: { code: 'version-mismatch' } });
    // The same content again is no new version.
    expect((await w.ed_.change('s1', m.id, { version: out.body.version, body: 'Use spaces.' })).body).toMatchObject({ changed: false, version: out.body.version });
    expect((await w.log(w.ed.person.id)).map((e) => [e.act, e.memoryId])).toEqual([['change', m.id]]);
  });

  it('refuses a secret and a limit in a change, and writes nothing', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    expect(await w.ed_.change('s1', m.id, { version: m.versionId, body: KEY })).toMatchObject({ status: 422, body: { code: 'secret-found' } });
    expect(await w.ed_.change('s1', m.id, { version: m.versionId, name: 'n'.repeat(121) })).toMatchObject({ status: 422, body: { code: 'over-limit' } });
    expect(await w.ed_.change('s1', m.id, { version: m.versionId, type: 'project' })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect((await w.storage.brain.memoryHeader(m.id))!.versionId).toBe(m.versionId);
    expect(await w.log(w.ed.person.id)).toEqual([]);
  });

  it('does not change a project memory, whoever asks, a maintainer included', async () => {
    const w = await setup();
    await w.storage.projects.appoint(w.alpha.id, w.ed.person.id, NOW);
    const m = await w.shared(w.alpha.id, 'shared');
    expect(await w.ed_.change('s1', m.id, { version: m.versionId, body: 'mine now' })).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect(await w.ed_.create('s1', fresh('linker', { anyway: true, links: [{ kind: 'supersedes', id: m.id }] }))).toMatchObject({ status: 403, body: { code: 'not-a-maintainer' } });
    expect((await w.storage.brain.memoryHeader(m.id))!.versionId).toBe(m.versionId);
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(0);
  });

  it("links the person's own memories, and checks every link before writing", async () => {
    const w = await setup();
    const old = await w.mine(w.ed.person.id, w.alpha.id, 'old');
    const danas = await w.mine(w.dana.person.id, w.alpha.id, 'danas');
    const made = await w.ed_.create('s1', fresh('newer', { anyway: true, links: [{ kind: 'supersedes', id: old.id }] }));
    expect(made.status).toBe(201);
    expect(await w.storage.brain.edgesOf(old.id)).toMatchObject([{ kind: 'supersedes', fromId: made.body.id, toId: old.id }]);
    expect(await w.ed_.change('s1', made.body.id, { version: made.body.version, body: 'x', links: [{ kind: 'related', id: danas.id }] })).toMatchObject({ status: 404, body: NO_MEMORY });
    expect(await w.ed_.change('s1', made.body.id, { version: made.body.version, links: [{ kind: 'related', id: made.body.id }] })).toMatchObject({ status: 400 });
    expect((await w.storage.brain.memoryHeader(made.body.id))!.versionId).toBe(made.body.version);
    const linked = await w.ed_.change('s1', made.body.id, { version: made.body.version, links: [{ kind: 'related', id: old.id }] });
    expect(linked.body).toMatchObject({ changed: false });
    expect((await w.storage.brain.edgesOf(old.id)).map((e) => e.kind).sort()).toEqual(['related', 'supersedes']);
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'link')).toHaveLength(4);
  });

  it('names a link it could not make after the save was written', async () => {
    const w = await setup();
    const old = await w.mine(w.ed.person.id, null, 'old');
    const addEdge = w.storage.brain.addEdge;
    w.storage.brain.addEdge = async () => {
      await w.storage.brain.purgeExposedSecret(old.id, AGENT, NOW);
      return addEdge({ kind: 'related', fromId: GONE, toId: old.id, by: AGENT }, NOW);
    };
    closers.unshift(() => void (w.storage.brain.addEdge = addEdge));
    const out = await w.ed_.create('s1', fresh('newer', { anyway: true, links: [{ kind: 'related', id: old.id }] }));
    expect(out).toMatchObject({ status: 201, body: { created: true, unlinked: [old.id] } });
  });
});

describe('rate limits, the version window and the log of a call', () => {
  it('holds a session to 60 calls a minute, another session apart, with Retry-After', async () => {
    const w = await setup();
    for (let i = 0; i < 60; i++) expect((await w.ed_.get('s1', GONE)).status).toBe(404);
    const over = await w.ed_.get('s1', GONE);
    expect(over).toMatchObject({ status: 429, body: { ok: false, code: 'rate-limited' } });
    expect(over.headers['retry-after']).toBe('60');
    expect((await w.ed_.get('s3', GONE)).status).toBe(404);
    // Another person asking about the session does not use its calls up.
    w.tick(60_000);
    for (let i = 0; i < 70; i++) await w.as(w.root.token).get('s1', GONE);
    expect((await w.ed_.get('s1', GONE)).status).toBe(404);
  });

  it('holds a session to 20 saves a minute', async () => {
    const w = await setup();
    for (let i = 0; i < 20; i++) expect((await w.ed_.create('s1', {})).status).toBe(400);
    const over = await w.ed_.create('s1', fresh('one more', { anyway: true }));
    expect(over).toMatchObject({ status: 429, body: { code: 'rate-limited' } });
    expect(over.headers['retry-after']).toBe('60');
    expect((await w.ed_.change('s1', GONE, {})).status).toBe(429);
    expect((await w.ed_.get('s1', GONE)).status).toBe(404);
    w.tick(60_000);
    expect((await w.ed_.create('s1', fresh('one more', { anyway: true }))).status).toBe(201);
  });

  it('refuses a reporter outside the three-version window on every brain call, saying which to update', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, null, 'tabs');
    await w.report('s1', 'alpha', w.edAt, '1.7.9');
    const out = await w.ed_.get('s1', m.id);
    expect(out).toMatchObject({ status: 403, body: { code: 'reporter-too-old' } });
    expect(out.body.error).toMatch(/update/i);
    expect((await request(w.app).get('/api/fleet/sessions/s1/brain/status').set('X-Podium-Token', w.ed.token)).body.code).toBe('reporter-too-old');
    await w.report('s1', 'alpha', w.edAt, '99.0.0');
    expect(await w.ed_.create('s1', fresh('x'))).toMatchObject({ status: 403, body: { code: 'server-too-old' } });
    expect(await w.log(w.ed.person.id)).toEqual([]);
  });

  it('is refused like status is when the brain is off', async () => {
    const w = await setup();
    await w.fleet.features.setFeature(BRAIN, false);
    expect(await w.ed_.get('s1', GONE)).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    expect(await w.ed_.create('s1', fresh('x'))).toMatchObject({ status: 403, body: { code: 'brain-off' } });
  });

  it('logs each call with the tool, person, session, project, ids, outcome and duration, and never text or a query', async () => {
    const w = await setup();
    const made = await w.ed_.create('s1', fresh('SECRETNAME zebra', { body: 'SECRETBODY', anyway: true }));
    await w.ed_.get('s1', made.body.id);
    await w.ed_.get('s1', GONE);
    await w.ed_.get('s1', 'SECRETWORDS');
    await w.ed_.create('s1', fresh('SECRETNAME zebra'));
    await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'zebra SECRETQUERY' });
    await request(w.app).get('/api/fleet/sessions/s1/brain/tags').set('X-Podium-Token', w.ed.token);
    const calls = w.lines.filter((l) => l.event === 'brain.call');
    const seen = calls.map((c) => [c.tool, c.outcome, c.memory_ids]);
    expect(seen).toEqual([
      ['podium_brain_save', 'ok', made.body.id],
      ['podium_brain_get', 'ok', made.body.id],
      ['podium_brain_get', 'not-found', GONE],
      ['podium_brain_get', 'not-found', ''],
      ['podium_brain_save', 'similar', made.body.id],
      ['podium_brain_search', 'ok', made.body.id],
      ['podium_brain_tags', 'ok', ''],
    ]);
    expect(calls[0]).toMatchObject({ person_id: w.ed.person.id, session_id: 's1', project_id: w.alpha.id, status: 201, duration_ms: expect.any(Number) });
    expect(JSON.stringify(calls)).not.toMatch(/SECRET(NAME|BODY|QUERY)|zebra/);
  });

  it('is a reporter route: the helper forwards each one and the HTTP listener refuses it', () => {
    const base = '/api/fleet/sessions/s1/brain/memories';
    for (const [method, path] of [
      ['GET', `${base}/${GONE}`], ['GET', `${base}/${GONE}/resources/${GONE}`], ['POST', base], ['PUT', `${base}/${GONE}`], ['DELETE', `${base}/${GONE}`], ['POST', `${base}/${GONE}/checked`], ['POST', `${base}/${GONE}/vote`], ['POST', `${base}/${GONE}/flag`],
    ]) {
      expect(reporterTarget(method!, path!), `${method} ${path}`).toEqual({ method, path });
      expect(isReporterRoute(method!, path!), `${method} ${path}`).toBe(true);
    }
    // The version of a delete travels in the query, which the helper passes on. There is no route that empties a list or restores.
    expect(reporterTarget('DELETE', `${base}/${GONE}?version=${GONE}`)).toEqual({ method: 'DELETE', path: `${base}/${GONE}?version=${GONE}` });
    expect(reporterTarget('DELETE', base)).toBeNull();
    expect(reporterTarget('POST', `${base}/${GONE}/restore`)).toBeNull();
  });
});

// A reporter its person set to Read may search and open but not save, delete, check, vote or flag (#1401, SPEC 13.1 and 13.11). The setup turns the brain on at `readwrite`; each test sets the level in the store, which every call reads.
describe('a reporter set to Read', () => {
  const READ_ONLY = { ok: false, code: 'read-only' };
  async function atLevel(access: 'read' | 'readwrite') {
    const w = await setup();
    const key = (await w.fleet.peers.reporters.ofOwner(w.ed.person.id))[0]!.key;
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, access, NOW);
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule');
    await w.fleet.brainWeights.opened({ personId: w.ed.person.id, sessionId: 's1' }, 's1', m.id);
    return { w, m, key };
  }

  it('is refused read-only by a new save, with words a model can be shown, and nothing is written', async () => {
    const { w } = await atLevel('read');
    const out = await w.ed_.create('s1', fresh('Run the linter'));
    expect(out).toMatchObject({ status: 403, body: { ...READ_ONLY, error: expect.stringContaining('Read and write') } });
    expect((await w.storage.brain.listMemories({ ownerId: w.ed.person.id })).total).toBe(1);
  });

  it('is refused read-only by a change of a memory, and the text is kept', async () => {
    const { w, m } = await atLevel('read');
    expect(await w.ed_.change('s1', m.id, { version: m.versionId, body: 'new text' })).toMatchObject({ status: 403, body: READ_ONLY });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('BODY of zebra rule');
  });

  it('is refused read-only by a delete, and the memory stays', async () => {
    const { w, m } = await atLevel('read');
    expect(await w.ed_.remove('s1', m.id, m.versionId)).toMatchObject({ status: 403, body: READ_ONLY });
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
  });

  it('is refused read-only by checked, and the mark is not set', async () => {
    const { w, m } = await atLevel('read');
    expect(await w.ed_.checked('s1', m.id)).toMatchObject({ status: 403, body: READ_ONLY });
    expect((await w.storage.brain.memoryView(m.id))!.checkedAt).toBeNull();
  });

  it('is refused read-only by a vote, and counts nothing', async () => {
    const { w, m } = await atLevel('read');
    expect(await w.ed_.vote('s1', m.id, 'wrong')).toMatchObject({ status: 403, body: READ_ONLY });
  });

  it('is refused read-only by a flag, and the memory is not flagged', async () => {
    const { w, m } = await atLevel('read');
    expect(await w.ed_.flag('s1', m.id)).toMatchObject({ status: 403, body: READ_ONLY });
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
  });

  it('still searches, lists tags, opens a memory and reads a resource, and logs a refused call with the code', async () => {
    const { w, m } = await atLevel('read');
    await w.fleet.brainSearch.start();
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'zebra' });
    expect(found.status).toBe(200);
    expect((await request(w.app).get('/api/fleet/sessions/s1/brain/tags').set('X-Podium-Token', w.ed.token)).status).toBe(200);
    expect((await w.ed_.get('s1', m.id)).status).toBe(200);
    await w.ed_.flag('s1', m.id);
    expect(w.lines.find((l) => l.event === 'brain.call' && l.outcome === 'read-only')).toMatchObject({ tool: 'podium_brain_flag', status: 403 });
  });

  it('does everything the routes allow once its person chooses Read and write, and again nothing when they choose Read', async () => {
    const { w, m, key } = await atLevel('readwrite');
    expect((await w.ed_.create('s1', fresh('Run the linter'))).status).toBe(201);
    expect((await w.ed_.change('s1', m.id, { version: m.versionId, body: 'new text' })).status).toBe(200);
    expect((await w.ed_.checked('s1', m.id)).status).toBe(200);
    expect((await w.ed_.vote('s1', m.id, 'up')).status).toBe(200);
    expect((await w.ed_.flag('s1', m.id)).status).toBe(200);
    const view = (await w.storage.brain.memoryView(m.id))!;
    expect((await w.ed_.remove('s1', m.id, view.versionId!)).status).toBe(200);
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'read', NOW + 1);
    expect(await w.ed_.create('s1', fresh('Another'))).toMatchObject({ status: 403, body: READ_ONLY });
  });

  it('is told how far the session may go by the status route, with how many project memories its person may read in its project', async () => {
    const { w, key } = await atLevel('read');
    await w.shared(w.alpha.id, 'one');
    await w.shared(w.alpha.id, 'two');
    await w.shared(w.beta.id, 'elsewhere');
    const status = (sid: string) => request(w.app).get(`/api/fleet/sessions/${sid}/brain/status`).set('X-Podium-Token', w.ed.token);
    expect((await status('s1')).body).toMatchObject({ ok: true, mode: 'memory', access: 'read', projectMemoryCount: 2 });
    await w.storage.brainAccess.setAccess(w.ed.person.id, key, 'readwrite', NOW + 1);
    expect((await status('s1')).body).toMatchObject({ access: 'readwrite', projectMemoryCount: 2 });
    // No project, or one the person is not a member of, has none to show.
    expect((await status('s3')).body).toMatchObject({ projectMemoryCount: null });
    expect((await status('s2')).body).toMatchObject({ projectMemoryCount: null });
  });
});

describe('a flag with a reason, and what a search names (#1401)', () => {
  it('takes a reason of text, refuses one that is not or is too long, and refuses a secret naming the pattern and never the text, flagging nothing and spending no flag', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule');
    const flag = (body: unknown) => request(w.app).post(`/api/fleet/sessions/s1/brain/memories/${m.id}/flag`).set('X-Podium-Token', w.ed.token).send(body as object);
    expect(await flag({ reason: 7 })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await flag({ reason: 'x'.repeat(501) })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    const secret = await flag({ reason: `the key is ${KEY}` });
    expect(secret).toMatchObject({ status: 422, body: { ok: false, code: 'secret-found' } });
    expect(JSON.stringify(secret.body)).not.toContain(KEY);
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
    expect(await flag({ reason: 'it says the build is green and it is not' })).toMatchObject({ status: 200, body: { ok: true, state: 'flagged' } });
    expect(JSON.stringify(w.lines)).not.toContain('the build is green');
    // A reason that passes is kept with the flag (#1586), and one that was refused kept nothing; it is in no memory log entry either.
    expect(await w.storage.brain.flaggers(m.id)).toEqual([{ personId: w.ed.person.id, personName: 'Ed', t: expect.any(Number), reason: 'it says the build is green and it is not' }]);
    await w.fleet.memoryLog.flush();
    expect(JSON.stringify(await w.storage.brain.personLog(w.ed.person.id))).not.toContain('the build is green');
  });

  it('names the writer of each search result and the name of each memory that supersedes it', async () => {
    const w = await setup();
    const oldOne = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule');
    const newOne = await w.mine(w.ed.person.id, w.alpha.id, 'zebra rule revised');
    await w.storage.brain.addEdge({ kind: 'supersedes', fromId: newOne.id, toId: oldOne.id, by: AGENT }, NOW);
    await w.fleet.brainSearch.start();
    const found = await request(w.app).post('/api/fleet/sessions/s1/brain/search').set('X-Podium-Token', w.ed.token).send({ query: 'zebra' });
    expect(found.status).toBe(200);
    const old = found.body.items.find((i: { id: string }) => i.id === oldOne.id);
    expect(old).toMatchObject({ writtenBy: { kind: 'agent', name: 'worker' }, supersededBy: [newOne.id], supersededByNames: ['zebra rule revised'] });
    expect(found.body.items.find((i: { id: string }) => i.id === newOne.id)).toMatchObject({ supersededBy: [], supersededByNames: [] });
    const opened = await w.ed_.get('s1', oldOne.id);
    expect(opened.body.memory).toMatchObject({ supersededBy: [newOne.id], supersededByNames: ['zebra rule revised'] });
  });
});
