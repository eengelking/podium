// The reporter's routes of a sync of the brain with memory files (#1408, SPEC 13.5 and 13.11): the plan, a version, a push, a conflict, the list of a dry run and the confirm, with who is refused, what the memory log keeps
// and that one person never reaches another's mirrors, uploads or conflicts. The plan's rows are in `brain/syncPlan.test.ts`.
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
import type { BrainContentIn, MemoryView } from '../storage/brainRows.js';
import { syncRecordText } from '../../../plugin/core/brainSync.js';
import { createHash } from 'node:crypto';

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
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
const FOLDER = { harness: 'claude-code', folderId: 'folder-1' };
const OK_FOLDER = { exists: true, readable: true, managedFiles: 2 };

const content = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: `about ${name}`, body: `BODY of ${name}`, tags: [], resources: [], ...over });
const record = (name: string, over: Record<string, unknown> = {}) => ({ type: 'feedback', name, description: `about ${name}`, body: `BODY of ${name}`, tags: [], resources: [], ...over });
const sha = (c: BrainContentIn & { resources: { id: string; name: string; description: string; content: string }[] }): string => createHash('sha256').update(syncRecordText(c)).digest('hex');

/** Ed and Dana in Crew with the project `alpha`; Root is an Admin of the console in no group. Ed's session s1 is in `alpha` and his s3 in no project; Dana's d1 is in `alpha`. Every reporter is in sync mode, Read and write, direction `both`. */
async function setup(o: { access?: 'read' | 'readwrite'; direction?: 'off' | 'pull' | 'both'; mode?: 'sync' | 'memory' } = {}) {
  let now = NOW;
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => now, undefined, { authOn: true });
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
  const mode = o.mode ?? 'sync';
  const report = async (sid: string, repo: string | null, who: { name: string; token: string; machine: string }) => {
    const r = fixtureReport();
    r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: mode };
    if (repo) r.session.originRepo = repo;
    else delete r.session.originRepo;
    r.userName = who.name;
    r.reporter = { ...r.reporter, version: CURRENT };
    r.machine = { name: who.machine, id: `${who.machine}-0000001`, os: 'macOS 27.0.1' };
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', who.token).send(r)).status).toBe(200);
  };
  await report('s1', 'alpha', { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await report('s3', null, { name: 'Ed', token: ed.token, machine: 'ed-mbp' });
  await report('d1', 'alpha', { name: 'Dana', token: dana.token, machine: 'dana-mbp' });
  await report('r1', 'alpha', { name: 'Root', token: root.token, machine: 'root-mbp' });
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const edIn = await signIn('Ed', ed.token);
  const danaIn = await signIn('Dana', dana.token);
  const edKey = (await fleet.peers.reporters.ofOwner(ed.person.id))[0]!.key;
  const danaKey = (await fleet.peers.reporters.ofOwner(dana.person.id))[0]!.key;
  const setBrain = async (a: ReturnType<typeof request.agent>, key: string, body: object) => a.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send(body);
  expect((await setBrain(edIn, edKey, { mode, access: o.access ?? 'readwrite', syncDirection: o.direction ?? 'both' })).status).toBe(200);
  expect((await setBrain(danaIn, danaKey, { mode: 'sync', access: 'readwrite', syncDirection: 'both' })).status).toBe(200);
  await fleet.brainSearch.start();

  const url = (sid: string, path: string) => `/api/fleet/sessions/${sid}/brain/sync/${path}`;
  const as = (token: string) => ({
    plan: (sid: string, body: object) => request(app).post(url(sid, 'plan')).set('X-Podium-Token', token).send(body),
    version: (sid: string, id: string) => request(app).get(url(sid, `versions/${id}`)).set('X-Podium-Token', token),
    push: (sid: string, body: object) => request(app).post(url(sid, 'push')).set('X-Podium-Token', token).send(body),
    conflict: (sid: string, body: object) => request(app).post(url(sid, 'conflicts')).set('X-Podium-Token', token).send(body),
    upload: (sid: string, body: object) => request(app).post(url(sid, 'uploads')).set('X-Podium-Token', token).send(body),
    confirm: (sid: string, body: object) => request(app).post(url(sid, 'confirm')).set('X-Podium-Token', token).send(body),
  });
  const mine = (ownerId: number, projectId: number | null, name: string, over: Partial<BrainContentIn> = {}) => storage.brain.createMemory({ kind: 'personal', ownerId, projectId, content: content(name, over), author: AGENT }, now);
  const shared = (name: string) => storage.brain.createMemory({ kind: 'project', projectId: alpha.id, content: content(name, { type: 'project' }), author: AGENT }, now);
  const log = async (personId: number) => {
    await fleet.flush();
    return (await storage.brain.personLog(personId)).rows.reverse();
  };
  const plan = (over: object = {}) => ({ ...FOLDER, lastChange: null, includeGlobal: false, folder: OK_FOLDER, entries: [], files: [], released: [], ...over });
  const hashOf = async (m: MemoryView): Promise<string> => (await storage.brain.memoryVersion(m.versionId!))!.hash;
  const folder = { reporterKey: edKey, ...FOLDER };
  return { app, storage, fleet, ed, dana, root, alpha, edKey, danaKey, edIn, setBrain, as, ed_: as(ed.token), dana_: as(dana.token), mine, shared, log, plan, hashOf, folder, tick: (ms: number) => (now += ms) };
}

type World = Awaited<ReturnType<typeof setup>>;
/** Ed has `m` in `alpha`, mirrored in the folder at its first version. */
async function synced(w: World, name = 'tabs') {
  const m = await w.mine(w.ed.person.id, w.alpha.id, name);
  await w.storage.brain.setMirrors(w.folder, [{ memoryId: m.id, baseVersion: m.versionId! }], w.ed.person.id, NOW);
  return m;
}

describe('who may sync', () => {
  it('is refused `brain-off` while the person has not turned sync on, and in memory mode; and the admin secret has no person', async () => {
    const off = await setup({ direction: 'off' });
    expect((await off.ed_.plan('s1', off.plan())).body).toMatchObject({ ok: false, code: 'brain-off' });
    expect((await off.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [] })).status).toBe(403);
    const memory = await setup({ mode: 'memory' });
    expect((await memory.ed_.plan('s1', memory.plan())).body).toMatchObject({ ok: false, code: 'brain-off', error: expect.stringContaining('memory mode') });
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'tabs');
    const secret = w.as(SECRET);
    for (const out of [
      await secret.plan('s1', w.plan()), await secret.version('s1', m.versionId!), await secret.push('s1', { memoryId: null, record: record('x') }), await secret.conflict('s1', { ...FOLDER, memoryId: m.id, base: m.versionId, record: record('x') }),
      await secret.upload('s1', { ...FOLDER, kind: 'import', files: [] }), await secret.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [] }),
    ]) {
      expect(out.status).toBeGreaterThanOrEqual(401);
      expect(JSON.stringify(out.body)).not.toContain('tabs');
    }
  });

  it('answers an Admin and another person as for no session on every route: nobody reads a person\'s files, versions, uploads or conflicts but their own reporter', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'eds own');
    const up = await w.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [{ name: 'a.md', memoryId: m.id }] });
    expect(up.status).toBe(201);
    for (const who of [w.as(w.root.token), w.dana_]) {
      for (const out of [
        await who.plan('s1', w.plan({ upload: up.body.id })), await who.version('s1', m.versionId!), await who.push('s1', { memoryId: m.id, version: m.versionId, record: record('x') }),
        await who.conflict('s1', { ...FOLDER, memoryId: m.id, base: m.versionId, record: record('x') }), await who.upload('s1', { ...FOLDER, kind: 'import', files: [] }),
        await who.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [] }),
      ]) {
        expect(out.status).toBe(404);
        expect(out.body).toMatchObject({ ok: false, code: 'not-found' });
      }
    }
    // Only Ed's own upload read his memory: none of the refused calls left an entry in his log.
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'open')).toHaveLength(1);
  });

  it('keeps Ed\'s memories, versions, uploads, mirrors and conflicts from Dana in her own session, by id', async () => {
    const w = await setup();
    const m = await synced(w);
    const up = (await w.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [{ name: 'a.md', memoryId: m.id }] })).body.id as string;
    const side = (await w.mine(w.dana.person.id, w.alpha.id, 'danas')).versionId!;
    // A version of another person's memory, a project memory's and one that is not there are one answer.
    const projectMemory = await w.shared('team');
    for (const id of [m.versionId!, projectMemory.versionId!, GONE, 'not an id']) expect((await w.dana_.version('d1', id)).body).toMatchObject({ ok: false, code: 'not-found' });
    expect((await w.ed_.version('s1', projectMemory.versionId!)).status).toBe(404);
    expect((await w.dana_.plan('d1', w.plan({ upload: up }))).body).toMatchObject({ code: 'not-found', error: 'No such upload' });
    // The same folder id under Dana's reporter is another mirror: Ed's is not in her plan, and her confirm cannot name Ed's memory.
    expect((await w.dana_.plan('d1', w.plan())).body.entries.map((e: { memoryId: string }) => e.memoryId)).not.toContain(m.id);
    // Another person's memory is the answer for one that is not there.
    const theirs = await w.dana_.confirm('d1', { ...FOLDER, entries: [{ memoryId: m.id, version: m.versionId }], dropped: [], trashed: [] });
    const nothing = await w.dana_.confirm('d1', { ...FOLDER, entries: [{ memoryId: GONE, version: m.versionId }], dropped: [], trashed: [] });
    expect(theirs.status).toBe(nothing.status);
    expect(theirs.body.code).toBe(nothing.body.code);
    expect(theirs.body.ok).toBe(false);
    expect((await w.dana_.confirm('d1', { ...FOLDER, entries: [], dropped: [], trashed: [{ memoryId: m.id, version: m.versionId }] })).body).toMatchObject({ ok: true, trashed: [], notTrashed: [{ memoryId: m.id, code: 'not-found' }] });
    expect((await w.dana_.push('d1', { memoryId: m.id, version: m.versionId, record: record('taken') })).body).toMatchObject({ code: 'not-found' });
    expect((await w.dana_.conflict('d1', { ...FOLDER, memoryId: m.id, base: side, record: record('taken') })).body).toMatchObject({ code: 'not-found' });
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
    expect((await w.storage.brain.mirrorsOf(w.folder, NOW)).map((r) => r.memoryId)).toEqual([m.id]);
    expect(await w.storage.brain.conflictsOf(m.id)).toEqual([]);
    expect(await w.storage.brain.syncUpload(up)).toBeDefined();
  });

  it('lets a reporter at Read pull and show a dry run, and never push, store a conflict\'s local side or trash', async () => {
    const w = await setup({ access: 'read' });
    const m = await synced(w);
    const plan = await w.ed_.plan('s1', w.plan({ entries: [{ memoryId: m.id, baseVersion: m.versionId, hash: 'missing' }] }));
    expect(plan.body).toMatchObject({ ok: true, direction: 'pull', status: 'ok' });
    expect(plan.body.entries[0]).toMatchObject({ outcome: 'nothing', reason: 'deleted-here' });
    expect((await w.ed_.upload('s1', { ...FOLDER, kind: 'pause', files: [] })).status).toBe(201);
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [{ memoryId: m.id, version: m.versionId }], dropped: [], trashed: [] })).body).toMatchObject({ ok: true, mirrors: 1 });
    for (const out of [
      await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('x') }), await w.ed_.push('s1', { memoryId: null, record: record('x') }),
      await w.ed_.conflict('s1', { ...FOLDER, memoryId: m.id, base: m.versionId, record: record('x') }),
      await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [{ memoryId: m.id, version: m.versionId }] }),
    ]) expect(out.body).toMatchObject({ ok: false, code: 'read-only' });
    expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
  });

  it('keeps a reporter whose direction is pull from uploading, whatever its access, and does not plan a push for it', async () => {
    const w = await setup({ direction: 'pull' });
    const m = await synced(w);
    const edit = await w.ed_.plan('s1', w.plan({ entries: [{ memoryId: m.id, baseVersion: m.versionId, hash: 'ab'.repeat(32) }] }));
    expect(edit.body).toMatchObject({ direction: 'pull' });
    expect(edit.body.entries[0]).toMatchObject({ outcome: 'nothing', reason: 'not-uploaded' });
    expect((await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('x') })).body).toMatchObject({ ok: false, code: 'brain-off', error: expect.stringContaining('pull only') });
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [{ memoryId: m.id, version: m.versionId }] })).body).toMatchObject({ code: 'brain-off' });
  });

  it('answers a folder with no project and no Global set as `no-project`', async () => {
    const w = await setup();
    expect((await w.ed_.plan('s3', w.plan())).body).toMatchObject({ ok: false, code: 'no-project' });
    await w.mine(w.ed.person.id, null, 'glob', { type: 'user' });
    const out = await w.ed_.plan('s3', w.plan({ includeGlobal: true }));
    expect(out.body.entries).toEqual([expect.objectContaining({ outcome: 'write', reason: 'new-on-server', name: 'glob' })]);
  });
});

describe('POST /sync/plan', () => {
  it('is a dry run on a first sync, carried out file by file once the person approved the uploaded list, and nothing at the next sync', async () => {
    const w = await setup();
    const a = await w.mine(w.ed.person.id, w.alpha.id, 'tabs');
    const b = await w.mine(w.ed.person.id, w.alpha.id, 'spaces');
    const first = await w.ed_.plan('s1', w.plan({ files: [{ file: 'new.md', name: 'brand new', hash: 'ee'.repeat(32) }] }));
    expect(first.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body).toMatchObject({ ok: true, status: 'paused', direction: 'both', pause: { reasons: ['first-sync'] }, notices: [], upload: null });
    expect(first.body.change).toBe(await w.storage.brain.latestChange());
    expect(first.body.entries.map((e: { outcome: string; held: string }) => [e.outcome, e.held])).toEqual([['import-needed', 'first-sync'], ['write', 'first-sync'], ['write', 'first-sync']]);
    // The list: the file to import with its text, and the two memories that would be written (the server fills in their own text).
    const up = await w.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [{ name: 'new.md', content: record('brand new') }, { name: 'tabs.md', memoryId: a.id }, { name: 'spaces.md', memoryId: b.id }] });
    expect(up.body).toMatchObject({ ok: true, files: 3 });
    const stored = (await w.storage.brain.syncUpload(up.body.id as string))!;
    expect(stored).toMatchObject({ personId: w.ed.person.id, kind: 'import', reporterKey: w.edKey, ...FOLDER });
    expect(stored.items.map((i) => [i.name, i.content.name])).toEqual([['new.md', 'brand new'], ['tabs.md', 'tabs'], ['spaces.md', 'spaces']]);
    // Nothing is approved yet.
    const unapproved = await w.ed_.plan('s1', w.plan({ upload: up.body.id, files: [{ file: 'new.md', name: 'brand new', hash: await hashOfRecord(w, record('brand new')) }] }));
    expect(unapproved.body).toMatchObject({ status: 'paused', upload: { approved: 0, total: 3 } });
    // The person approves the memory `tabs` and the new file, not `spaces`.
    await w.storage.brain.approveSyncUpload(up.body.id as string, [0, 1]);
    const carried = await w.ed_.plan('s1', w.plan({ upload: up.body.id, files: [{ file: 'new.md', name: 'brand new', hash: await hashOfRecord(w, record('brand new')) }] }));
    expect(carried.body.upload).toEqual({ approved: 2, total: 3 });
    expect(carried.body.status).toBe('paused');
    type Out = { outcome: string; held?: string; memoryId: string | null; file: string | null };
    const by = (f: (e: Out) => boolean) => (carried.body.entries as Out[]).find(f)!;
    expect(by((e) => e.file === 'new.md').held).toBeUndefined();
    expect(by((e) => e.memoryId === a.id).held).toBeUndefined();
    expect(by((e) => e.memoryId === b.id).held).toBe('first-sync');
  });

  it('plans the rows for entries and counts the trashes it would make toward the rolling day, so a repeated plan counts once', async () => {
    const w = await setup();
    const ms = [];
    for (const n of ['one', 'two', 'three', 'four']) ms.push(await synced(w, n));
    const entries = ms.map((m) => ({ memoryId: m.id, baseVersion: m.versionId, hash: 'missing' }));
    const body = w.plan({ entries });
    const first = await w.ed_.plan('s1', body);
    expect(first.body).toMatchObject({ status: 'paused', pause: { reasons: ['mass-change'], trashes: 4, trashesToday: 4 } });
    expect((await w.ed_.plan('s1', body)).body.pause).toMatchObject({ trashesToday: 4 });
    expect(await w.storage.brain.syncTrashes(w.edKey, NOW)).toBe(4);
    // The trashes the person waits on are not made by a plan.
    expect((await w.storage.brain.memoryView(ms[0]!.id))!.state).toBe('active');
  });

  it('tells a reporter that this server does not know the last change it saw', async () => {
    const w = await setup();
    const m = await synced(w);
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: content('tabs', { body: 'moved' }), author: AGENT }, NOW + 1);
    const known = await w.ed_.plan('s1', w.plan({ lastChange: await w.storage.brain.latestChange(), entries: [{ memoryId: m.id, baseVersion: m.versionId, hash: await w.hashOf(m) }] }));
    expect(known.body).toMatchObject({ status: 'ok', notices: [] });
    expect(known.body.entries[0]).toMatchObject({ outcome: 'write', reason: 'fast-forward' });
    const restored = await w.ed_.plan('s1', w.plan({ lastChange: GONE, entries: [{ memoryId: m.id, baseVersion: m.versionId, hash: await w.hashOf(m) }] }));
    expect(restored.body).toMatchObject({ status: 'paused', notices: ['restore'], pause: { reasons: ['after-restore'] } });
    expect(restored.body.entries[0]).toMatchObject({ outcome: 'write', held: 'after-restore' });
  });

  it('answers a bad request as invalid and never echoes what was sent', async () => {
    const w = await setup();
    const good = w.plan();
    const bad: [string, object][] = [
      ['not an object', [] as unknown as object],
      ['no harness', { ...good, harness: '' }],
      ['a harness with a slash', { ...good, harness: 'a/b' }],
      ['an include flag that is not one', { ...good, includeGlobal: 'yes' }],
      ['a folder with no count', { ...good, folder: { exists: true, readable: true } }],
      ['entries that are not a list', { ...good, entries: {} }],
      ['an entry with a bad hash', { ...good, entries: [{ memoryId: GONE, baseVersion: GONE, hash: 'zz' }] }],
      ['an entry with a bad id', { ...good, entries: [{ memoryId: 'x', baseVersion: GONE, hash: 'missing' }] }],
      ['a file with a bad hash', { ...good, files: [{ file: 'a', name: 'b', hash: 'nope' }] }],
      ['a released id that is not one', { ...good, released: ['SECRET-WORDS'] }],
      ['a bad upload id', { ...good, upload: 7 }],
      ['a last change that is not text', { ...good, lastChange: 7 }],
    ];
    for (const [why, body] of bad) {
      const out = await w.ed_.plan('s1', body);
      expect(out.status, why).toBe(400);
      expect(out.body.code, why).toBe('invalid');
      expect(JSON.stringify(out.body), why).not.toContain('SECRET-WORDS');
    }
  });
});

/** The hash a reporter computes for a record with no resources. */
const hashOfRecord = async (_w: World, r: ReturnType<typeof record>): Promise<string> => sha({ ...(r as BrainContentIn), resources: [] });

describe('GET /sync/versions/:versionId', () => {
  it('gives a version of the person\'s own memory, trashed ones included, and records one open for it', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'tabs', { tags: ['style'], resources: [{ name: 'ref', description: 'd', content: 'RESOURCE' }] });
    const saved = (await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: content('tabs', { body: 'second' }), author: AGENT }, NOW + 1)).memory;
    const out = await w.ed_.version('s1', m.versionId!);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, memoryId: m.id, version: m.versionId, parent: null, mergedFrom: null, record: { type: 'feedback', name: 'tabs', body: 'BODY of tabs', tags: ['style'], resources: [{ name: 'ref', content: 'RESOURCE' }] } });
    expect(sha(out.body.record)).toBe(await w.hashOf(m));
    expect((await w.ed_.version('s1', saved.versionId!)).body).toMatchObject({ parent: m.versionId, record: { body: 'second' } });
    await w.storage.brain.trashMemory(m.id, { kind: 'person', id: '1', name: 'ed' }, NOW + 2);
    expect((await w.ed_.version('s1', m.versionId!)).status).toBe(200);
    const entries = await w.log(w.ed.person.id);
    expect(entries.filter((e) => e.act === 'open').map((e) => [e.memoryId, e.sessionId])).toEqual([[m.id, 's1'], [m.id, 's1'], [m.id, 's1']]);
    expect((await w.ed_.version('s1', GONE)).body).toMatchObject({ code: 'not-found', error: 'No such version' });
  });
});

describe('POST /sync/push', () => {
  it('is a compare-and-swap over the version named: a plain push has the base, a stale one is `version-mismatch` and changes nothing', async () => {
    const w = await setup();
    const m = await synced(w);
    const pushed = await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('tabs', { body: 'local edit' }) });
    expect(pushed.status).toBe(200);
    expect(pushed.body).toMatchObject({ ok: true, memoryId: m.id, created: false, changed: true, change: await w.storage.brain.latestChange() });
    const now = (await w.storage.brain.memoryView(m.id))!;
    expect(now.versionId).toBe(pushed.body.version);
    expect(now.current).toMatchObject({ parentId: m.versionId, parent2Id: null, authorKind: 'agent', content: { body: 'local edit' } });
    // Another machine pushed in between: this one is told, and the memory stays as it is.
    const stale = await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('tabs', { body: 'second machine' }) });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ ok: false, code: 'version-mismatch' });
    expect((await w.storage.brain.memoryView(m.id))!.versionId).toBe(pushed.body.version);
    // The same text again changes nothing.
    expect((await w.ed_.push('s1', { memoryId: m.id, version: pushed.body.version, record: record('tabs', { body: 'local edit' }) })).body).toMatchObject({ changed: false, version: pushed.body.version });
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'change').map((e) => [e.memoryId, e.sessionId])).toEqual([[m.id, 's1']]);
  });

  it('makes a version of two parents for a merge: the server\'s current version and the base the local edit was made from', async () => {
    const w = await setup();
    const m = await synced(w);
    const server = (await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: content('tabs', { body: 'server side' }), author: AGENT }, NOW + 1)).memory;
    const merged = await w.ed_.push('s1', { memoryId: m.id, version: server.versionId, mergedFrom: m.versionId, record: record('tabs', { body: 'merged body' }) });
    expect(merged.body).toMatchObject({ ok: true, changed: true });
    expect((await w.storage.brain.memoryView(m.id))!.current).toMatchObject({ parentId: server.versionId, parent2Id: m.versionId, content: { body: 'merged body' } });
    // A merge names a version of the same memory.
    const other = await w.mine(w.ed.person.id, w.alpha.id, 'other');
    expect((await w.ed_.push('s1', { memoryId: m.id, version: merged.body.version, mergedFrom: other.versionId, record: record('tabs', { body: 'again' }) })).body).toMatchObject({ code: 'invalid' });
  });

  it('makes a new personal memory in the session\'s project or, with `global`, a Global one, and refuses the cases that cannot be made', async () => {
    const w = await setup();
    const made = await w.ed_.push('s1', { memoryId: null, record: record('from a file') });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ ok: true, created: true, changed: true });
    expect(await w.storage.brain.memoryView(made.body.memoryId as string)).toMatchObject({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.alpha.id });
    const glob = await w.ed_.push('s1', { memoryId: null, global: true, record: record('global file', { type: 'user' }) });
    expect(await w.storage.brain.memoryView(glob.body.memoryId as string)).toMatchObject({ projectId: null });
    expect((await w.ed_.push('s1', { memoryId: null, global: true, record: record('wrong type', { type: 'reference' }) })).body).toMatchObject({ code: 'invalid' });
    expect((await w.ed_.push('s3', { memoryId: null, record: record('no project') })).body).toMatchObject({ code: 'no-project' });
    const entries = await w.log(w.ed.person.id);
    expect(entries.filter((e) => e.act === 'create')).toHaveLength(2);
  });

  it('refuses a text that holds a secret, naming the pattern and never the text, and a project memory, a trashed one and a missing version', async () => {
    const w = await setup();
    const m = await synced(w);
    const secret = await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('tabs', { body: `key ${KEY}` }) });
    expect(secret.status).toBe(422);
    expect(secret.body).toMatchObject({ ok: false, code: 'secret-found' });
    expect(JSON.stringify(secret.body)).not.toContain(KEY);
    expect((await w.ed_.push('s1', { memoryId: null, record: record('new', { body: `key ${KEY}` }) })).body).toMatchObject({ code: 'secret-found' });
    const project = await w.shared('team');
    expect((await w.ed_.push('s1', { memoryId: project.id, version: project.versionId, record: record('team') })).body).toMatchObject({ code: 'not-found' });
    expect((await w.ed_.push('s1', { memoryId: m.id, record: record('tabs') })).body).toMatchObject({ code: 'invalid' });
    await w.storage.brain.trashMemory(m.id, { kind: 'person', id: '1', name: 'ed' }, NOW + 1);
    expect((await w.ed_.push('s1', { memoryId: m.id, version: m.versionId, record: record('tabs', { body: 'x' }) })).body).toMatchObject({ code: 'not-found' });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('BODY of tabs');
  });

  it('answers a bad body as invalid', async () => {
    const w = await setup();
    const bad: object[] = [
      { memoryId: 'x', record: record('a') }, { memoryId: null }, { memoryId: null, record: { ...record('a'), type: 'weird' } }, { memoryId: null, record: { ...record('a'), tags: [1] } },
      { memoryId: null, record: { ...record('a'), resources: 'x' } }, { memoryId: null, record: { ...record('a'), resources: [{ name: 1 }] } }, { memoryId: null, record: { ...record('a'), resources: [{ id: 1, name: 'a', description: '', content: '' }] } },
      { memoryId: null, record: { ...record('a'), body: 3 } }, { memoryId: null, global: 'yes', record: record('a') }, { memoryId: null, version: 'x', record: record('a') }, { memoryId: null, mergedFrom: 3, record: record('a') },
    ];
    for (const body of bad) expect((await w.ed_.push('s1', body)).body, JSON.stringify(body)).toMatchObject({ ok: false, code: 'invalid' });
  });
});

describe('POST /sync/conflicts', () => {
  it('stores the local side on a side branch and leaves the memory, one conflict for a mirror, and the same text again is the same conflict', async () => {
    const w = await setup();
    const m = await synced(w);
    const server = (await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: content('tabs', { body: 'server side' }), author: AGENT }, NOW + 1)).memory;
    const body = { ...FOLDER, memoryId: m.id, base: m.versionId, record: record('tabs', { body: 'local side' }) };
    const first = await w.ed_.conflict('s1', body);
    expect(first.body).toMatchObject({ ok: true, made: true, serverVersion: server.versionId });
    expect((await w.storage.brain.memoryView(m.id))!.versionId).toBe(server.versionId);
    const stored = (await w.storage.brain.conflictsOf(m.id))[0]!;
    expect(stored).toMatchObject({ id: first.body.conflictId, reporterKey: w.edKey, memoryId: m.id, baseVersion: m.versionId, resolvedAt: null });
    expect((await w.storage.brain.memoryVersion(stored.sideVersion))!.content.body).toBe('local side');
    // The answer names the side, so the reporter can read the ids the server gave its resources and hash its file as the side does (the file is not touched, and a file hashed any other way looks changed at every sync).
    expect(first.body.sideVersion).toBe(stored.sideVersion);
    expect((await w.ed_.conflict('s1', body)).body).toMatchObject({ made: false, conflictId: first.body.conflictId });
    // Local text equal to the server's, or a base that is current, is no conflict.
    expect((await w.ed_.conflict('s1', { ...body, base: server.versionId })).body).toMatchObject({ code: 'invalid' });
    expect((await w.ed_.conflict('s1', { ...body, record: record('tabs', { body: 'secret ' + KEY }) })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.ed_.conflict('s1', { ...body, memoryId: GONE })).body).toMatchObject({ code: 'not-found' });
    expect((await w.ed_.conflict('s1', { ...body, base: 'x' })).body).toMatchObject({ code: 'invalid' });
  });
});

describe('POST /sync/uploads', () => {
  it('stores the list of a dry run with the memory\'s own text for a file that has none, and a stub for one with a secret found', async () => {
    const w = await setup();
    const m = await w.mine(w.ed.person.id, w.alpha.id, 'tabs');
    const out = await w.ed_.upload('s1', { ...FOLDER, kind: 'pause', files: [{ name: 'tabs.md', memoryId: m.id }, { name: 'leaky.md', scan: 'AWS access key' }, { name: 'gone.md', memoryId: m.id, scan: 'x' }, { name: 'plain.md', content: record('plain') }] });
    expect(out.status).toBe(201);
    const u = (await w.storage.brain.syncUpload(out.body.id as string))!;
    expect(u.items.map((i) => [i.name, i.content.name, i.memoryId, i.scan])).toEqual([['tabs.md', 'tabs', m.id, null], ['leaky.md', 'leaky.md', null, 'AWS access key'], ['gone.md', 'gone.md', m.id, 'x'], ['plain.md', 'plain', null, null]]);
    // The memory's text is read for the upload, which is an open of it in the log.
    expect((await w.log(w.ed.person.id)).filter((e) => e.act === 'open')).toHaveLength(1);
  });

  it('refuses a file whose text holds a secret, naming its place and the pattern, and stores nothing', async () => {
    const w = await setup();
    const out = await w.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [{ name: 'ok.md', content: record('ok') }, { name: 'bad.md', content: record('bad', { body: KEY }) }] });
    expect(out.status).toBe(422);
    expect(out.body).toMatchObject({ code: 'secret-found', error: expect.stringContaining('File 2') });
    expect(JSON.stringify(out.body)).not.toContain(KEY);
  });

  it('answers a bad body as invalid, and a memory that is not the person\'s as not found', async () => {
    const w = await setup();
    const project = await w.shared('team');
    for (const body of [{ ...FOLDER, kind: 'later', files: [] }, { ...FOLDER, kind: 'import', files: [{ name: '' }] }, { ...FOLDER, kind: 'import', files: [{ name: 'a', memoryId: 4 }] }, { ...FOLDER, kind: 'import', files: [{ name: 'a', scan: 4 }] }, { harness: 'a b', folderId: 'f', kind: 'import', files: [] }]) {
      expect((await w.ed_.upload('s1', body)).body, JSON.stringify(body)).toMatchObject({ code: 'invalid' });
    }
    expect((await w.ed_.upload('s1', { ...FOLDER, kind: 'import', files: [{ name: 'a', memoryId: project.id }] })).body).toMatchObject({ code: 'not-found' });
  });
});

describe('POST /sync/confirm', () => {
  it('moves the mirrors\' bases, ends the mirrors of dropped memories, trashes with the version the file was at and ends an upload that was carried out', async () => {
    const w = await setup();
    const a = await synced(w, 'one');
    const b = await synced(w, 'two');
    const c = await synced(w, 'three');
    const fresh = await w.mine(w.ed.person.id, w.alpha.id, 'fresh');
    const server = (await w.storage.brain.saveMemory(a.id, { version: a.versionId!, content: content('one', { body: 'moved' }), author: AGENT }, NOW + 1)).memory;
    const up = await w.ed_.upload('s1', { ...FOLDER, kind: 'pause', files: [{ name: 'two.md', memoryId: b.id }] });
    const out = await w.ed_.confirm('s1', { ...FOLDER, entries: [{ memoryId: a.id, version: server.versionId }, { memoryId: fresh.id, version: fresh.versionId }], dropped: [c.id], trashed: [{ memoryId: b.id, version: b.versionId }], upload: up.body.id });
    expect(out.body).toMatchObject({ ok: true, mirrors: 2, dropped: 1, trashed: [b.id], notTrashed: [], change: await w.storage.brain.latestChange() });
    const mirrors = await w.storage.brain.mirrorsOf(w.folder, NOW);
    expect(mirrors.map((r) => [r.memoryId, r.baseVersion]).sort()).toEqual([[a.id, server.versionId], [fresh.id, fresh.versionId]].sort());
    expect((await w.storage.brain.memoryView(b.id))!.state).toBe('trashed');
    expect(await w.storage.brain.syncUpload(up.body.id as string)).toBeUndefined();
    const log = await w.log(w.ed.person.id);
    expect(log.filter((e) => e.act === 'delete').map((e) => [e.memoryId, e.sessionId])).toEqual([[b.id, 's1']]);
    expect(await w.storage.brain.syncTrashes(w.edKey, NOW)).toBe(1);
  });

  it('a confirm that waits for approval changes nothing: the mirrors\' bases and the dropped ones stay as they were', async () => {
    const w = await setup();
    const ms = [];
    for (let n = 0; n < 4; n += 1) ms.push(await synced(w, `m${n}`));
    const dropped = await synced(w, 'dropped');
    const fresh = await w.mine(w.ed.person.id, w.alpha.id, 'fresh');
    const before = (await w.storage.brain.mirrorsOf(w.folder, NOW)).map((r) => [r.memoryId, r.baseVersion]).sort();
    const trashed = ms.map((m) => ({ memoryId: m.id, version: m.versionId }));
    const refused = await w.ed_.confirm('s1', { ...FOLDER, entries: [{ memoryId: fresh.id, version: fresh.versionId }], dropped: [dropped.id], trashed });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ ok: false, code: 'paused' });
    expect((await w.storage.brain.mirrorsOf(w.folder, NOW)).map((r) => [r.memoryId, r.baseVersion]).sort()).toEqual(before);
  });

  it('does not trash a memory that changed since its file was read, or one that is not the person\'s, and says which and why', async () => {
    const w = await setup();
    const a = await synced(w, 'one');
    await w.storage.brain.saveMemory(a.id, { version: a.versionId!, content: content('one', { body: 'moved' }), author: AGENT }, NOW + 1);
    const project = await w.shared('team');
    const out = await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [{ memoryId: a.id, version: a.versionId }, { memoryId: project.id, version: project.versionId }] });
    expect(out.body).toMatchObject({ ok: true, trashed: [], notTrashed: [{ memoryId: a.id, code: 'version-mismatch' }, { memoryId: project.id, code: 'not-found' }] });
    expect((await w.storage.brain.memoryView(a.id))!.state).toBe('active');
  });

  it('asks the person before more than 3 memories are trashed in one sync or more than 10 in a day, and lets their approval through', async () => {
    const w = await setup();
    const ms = [];
    for (let n = 0; n < 5; n += 1) ms.push(await synced(w, `m${n}`));
    const trashed = ms.slice(0, 4).map((m) => ({ memoryId: m.id, version: m.versionId }));
    const refused = await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ ok: false, code: 'paused' });
    for (const m of ms) expect((await w.storage.brain.memoryView(m.id))!.state).toBe('active');
    // Waiting counts once however often it is asked for.
    expect(await w.storage.brain.syncTrashes(w.edKey, NOW)).toBe(4);
    await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed });
    expect(await w.storage.brain.syncTrashes(w.edKey, NOW)).toBe(4);
    const up = await w.ed_.upload('s1', { ...FOLDER, kind: 'pause', files: ms.slice(0, 4).map((m, i) => ({ name: `${i}.md`, memoryId: m.id })) });
    // One file is not approved, so the whole confirm still waits.
    await w.storage.brain.approveSyncUpload(up.body.id as string, [0, 1, 2]);
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed, upload: up.body.id })).body).toMatchObject({ code: 'paused' });
    await w.storage.brain.approveSyncUpload(up.body.id as string, 'all');
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed, upload: up.body.id })).body).toMatchObject({ ok: true, trashed: trashed.map((t) => t.memoryId) });
    // A rolling day over 10 asks even for one: 7 more are marked in the day, and the 12th is over.
    const more = [];
    for (let n = 0; n < 7; n += 1) more.push(await synced(w, `x${n}`));
    for (const m of more) await w.storage.brain.noteSyncTrash(w.edKey, m.id, NOW);
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [{ memoryId: ms[4]!.id, version: ms[4]!.versionId }] })).body).toMatchObject({ code: 'paused' });
  });

  it('answers a bad body as invalid and an upload of another folder as not found', async () => {
    const w = await setup();
    const up = await w.ed_.upload('s1', { ...FOLDER, kind: 'pause', files: [] });
    for (const body of [{ ...FOLDER, entries: [{ memoryId: 'x', version: GONE }], dropped: [], trashed: [] }, { ...FOLDER, entries: [], dropped: [1], trashed: [] }, { ...FOLDER, entries: [], dropped: [], trashed: 'x' }, { ...FOLDER, entries: [], dropped: [], trashed: [], upload: 4 }]) {
      expect((await w.ed_.confirm('s1', body)).body, JSON.stringify(body)).toMatchObject({ code: 'invalid' });
    }
    expect((await w.ed_.confirm('s1', { harness: 'claude-code', folderId: 'other', entries: [], dropped: [], trashed: [], upload: up.body.id })).body).toMatchObject({ code: 'not-found' });
    expect((await w.ed_.confirm('s1', { ...FOLDER, entries: [], dropped: [], trashed: [] })).body).toMatchObject({ ok: true, mirrors: 0, dropped: 0, trashed: [], notTrashed: [] });
  });
});

describe('the sync direction of a reporter, in My reporters', () => {
  it('is off until the person sets it, is read and set by its owner, keeps the mode and the access, and says so in the log', async () => {
    const w = await setup({ direction: 'off' });
    const list = async () => (await w.edIn.get('/api/fleet/respond/brain/access')).body.reporters.find((r: { key: string }) => r.key === w.edKey);
    expect(await list()).toMatchObject({ syncDirection: 'off', mode: 'sync', access: 'readwrite' });
    const set = await w.setBrain(w.edIn, w.edKey, { syncDirection: 'pull' });
    expect(set.body).toEqual({ ok: true, mode: 'sync', on: true, access: 'readwrite', syncDirection: 'pull' });
    expect(await list()).toMatchObject({ syncDirection: 'pull', mode: 'sync', on: true });
    expect((await w.ed_.plan('s1', w.plan())).body).toMatchObject({ ok: true, direction: 'pull' });
    expect((await w.setBrain(w.edIn, w.edKey, { syncDirection: 'both', access: 'read' })).body).toMatchObject({ syncDirection: 'both', access: 'read' });
    expect((await w.ed_.plan('s1', w.plan())).body).toMatchObject({ direction: 'pull' });
    expect((await w.setBrain(w.edIn, w.edKey, { syncDirection: 'sideways' })).status).toBe(400);
    expect((await w.setBrain(w.edIn, w.edKey, {})).status).toBe(400);
    // Not another person's reporter, and not the admin secret's.
    expect((await w.setBrain(w.edIn, w.danaKey, { syncDirection: 'both' })).status).toBe(404);
    expect(await w.storage.brainAccess.syncDirectionOf(w.danaKey)).toMatchObject({ personId: w.dana.person.id, direction: 'both' });
    const wrongPerson = await w.storage.brainAccess.syncDirectionOf(w.edKey);
    expect(wrongPerson).toMatchObject({ personId: w.ed.person.id, direction: 'both' });
  });

  it('is not Ed\'s choice for a reporter key another person set it for', async () => {
    const w = await setup();
    await w.storage.brainAccess.setSyncDirection(w.dana.person.id, w.edKey, 'both', NOW + 1);
    expect((await w.ed_.plan('s1', w.plan())).body).toMatchObject({ ok: false, code: 'brain-off' });
  });
});
