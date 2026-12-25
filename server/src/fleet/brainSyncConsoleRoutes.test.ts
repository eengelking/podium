// The console's routes of a sync of the brain (#1411, SPEC 13.5, 13.8 and 13.11): the lists a first or a paused sync waits with, approving them, and settling a conflict beside its merge draft. They are the signed-in
// person's own data: another person's upload or conflict is not found, an Admin who is a person sees only their own, and the admin secret has no person and is refused.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import type { BrainContentIn, MemoryView } from '../storage/brainRows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const SYNC = '/api/fleet/respond/brain/sync';
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const GONE = '00000000-0000-4000-8000-000000000000';
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: `about ${name}`, body: 'one\ntwo\nthree', tags: [], resources: [], ...over });
const folder = (reporterKey: string, folderId = 'folder-1') => ({ reporterKey, harness: 'claude-code', folderId });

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
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), rita: await signIn('Rita', rita.token), secret: await signIn('Admin', SECRET) };
  const upload = (personId: number, kind: 'import' | 'pause', names: string[], scans: Record<string, string> = {}, key = 'ed-key') =>
    storage.brain.saveSyncUpload({ ...folder(key), personId, kind, items: names.map((n) => ({ name: n, ...(scans[n] ? { scan: scans[n] } : {}), content: text(n.replace('.md', '')) })) }, NOW);
  /** Ed's memory with a conflict open: the file changed one line, and so did the server. `local` is the file's body. */
  const conflict = async (owner: { id: number }, name: string, o: { server: string; local: string; key?: string } = { server: 'one\nTWO\nthree', local: 'one\ntwo!\nthree' }) => {
    const m: MemoryView = await storage.brain.createMemory({ kind: 'personal', ownerId: owner.id, projectId: null, content: text(name, { type: 'user' }), author: AGENT }, NOW);
    const key = o.key ?? 'ed-key';
    await storage.brain.setMirrors(folder(key), [{ memoryId: m.id, baseVersion: m.versionId! }], owner.id, NOW);
    await storage.brain.saveMemory(m.id, { version: m.versionId!, content: text(name, { type: 'user', body: o.server }), author: AGENT }, NOW + 1);
    const opened = await storage.brain.openConflict({ ...folder(key), memoryId: m.id, ownerId: owner.id, baseVersion: m.versionId!, content: text(name, { type: 'user', body: o.local }), author: AGENT }, NOW + 2);
    return { m, id: opened.conflict.id };
  };
  return { app, storage, fleet, as, ed: ed.person, dana: dana.person, rita: rita.person, upload, conflict };
}

describe('the lists a first or a paused sync waits with', () => {
  it("lists the person's own uploads with each file's name, scan and what it would become, and no body", async () => {
    const w = await setup();
    const first = await w.upload(w.ed.id, 'import', ['tabs.md', 'secret.md'], { 'secret.md': 'aws-key' });
    await w.upload(w.ed.id, 'pause', ['gone.md']);
    await w.upload(w.dana.id, 'import', ['danas.md']);
    const res = await w.as.ed.get(`${SYNC}/imports`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.uploads.map((u: { kind: string }) => u.kind).sort()).toEqual(['import', 'pause']);
    res.body.uploads.sort((a: { id: string }, b: { id: string }) => (a.id === first.id ? -1 : b.id === first.id ? 1 : 0));
    expect(res.body.uploads[0]).toMatchObject({ id: first.id, harness: 'claude-code', folderId: 'folder-1', machine: 'A machine that is gone', createdAt: NOW, endsAt: NOW + 7 * 86_400_000 });
    expect(res.body.uploads[0].items).toEqual([
      { pos: 0, name: 'tabs.md', memoryId: null, scan: null, approved: false, type: 'feedback', title: 'tabs', description: 'about tabs', body: expect.any(String), tags: [], write: false, origin: null },
      { pos: 1, name: 'secret.md', memoryId: null, scan: 'aws-key', approved: false, type: 'feedback', title: 'secret', description: 'about secret', body: expect.any(String), tags: [], write: false, origin: null },
    ]);
    expect(JSON.stringify(res.body)).not.toContain('danas');
  });

  it('refuses the admin secret and a call with no sign-in, and shows an Admin who is a person only their own', async () => {
    const w = await setup();
    await w.upload(w.ed.id, 'import', ['tabs.md']);
    const secret = await w.as.secret.get(`${SYNC}/imports`);
    expect(secret.status).toBe(403);
    expect(secret.body.code).toBe('admin-read-needs-notice');
    expect((await request(w.app).get(`${SYNC}/imports`)).status).toBe(401);
    for (const [method, path] of [['get', '/conflicts'], ['get', `/conflicts/${GONE}`], ['post', `/conflicts/${GONE}/resolve`], ['post', `/imports/${GONE}/approve`], ['delete', `/imports/${GONE}`]] as const) {
      expect((await w.as.secret[method](`${SYNC}${path}`).set(H).send({})).status).toBe(403);
    }
    expect((await w.as.rita.get(`${SYNC}/imports`)).body.uploads).toEqual([]);
    expect((await w.as.rita.get(`${SYNC}/conflicts`)).body.conflicts).toEqual([]);
  });

  it('approves the files by position or all, never a file with a secret in it, and carries nothing out itself', async () => {
    const w = await setup();
    const up = await w.upload(w.ed.id, 'pause', ['a.md', 'b.md', 'c.md', 'secret.md'], { 'secret.md': 'aws-key' });
    const approved = async (body: object) => (await w.as.ed.post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body)).body;
    expect(await approved({ positions: [1, 3, 9] })).toEqual({ ok: true, approved: 1 });
    expect((await w.storage.brain.syncUpload(up.id))!.items.map((i) => i.approved)).toEqual([false, true, false, false]);
    expect(await approved({ all: true })).toEqual({ ok: true, approved: 2 });
    expect((await w.storage.brain.syncUpload(up.id))!.items.map((i) => i.approved)).toEqual([true, true, true, false]);
    expect((await w.as.ed.get(`${SYNC}/imports`)).body.uploads[0].items.map((i: { approved: boolean }) => i.approved)).toEqual([true, true, true, false]);
    // Nothing was written or trashed by approving.
    expect(await w.storage.brain.listMemories({ ownerId: w.ed.id })).toMatchObject({ total: 0 });
  });

  it('answers a bad body as invalid, and another person\'s upload or one that is not there as not found, changing nothing', async () => {
    const w = await setup();
    const up = await w.upload(w.ed.id, 'pause', ['a.md']);
    for (const body of [{}, { positions: 'all' }, { positions: [-1] }, { positions: [1.5] }, { all: 'yes' }]) {
      expect((await w.as.ed.post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body)).body).toMatchObject({ code: 'invalid' });
    }
    expect((await w.as.dana.post(`${SYNC}/imports/${up.id}/approve`).set(H).send({ all: true })).status).toBe(404);
    expect((await w.as.dana.delete(`${SYNC}/imports/${up.id}`).set(H)).status).toBe(404);
    expect((await w.as.ed.post(`${SYNC}/imports/${GONE}/approve`).set(H).send({ all: true })).status).toBe(404);
    expect((await w.as.ed.post(`${SYNC}/imports/not-an-id/approve`).set(H).send({ all: true })).status).toBe(404);
    expect((await w.storage.brain.syncUpload(up.id))!.items[0]!.approved).toBe(false);
  });

  it('a first sync: a file needs a tag, a Review change is what is approved, what is left out is noted once, and the list is applied once (#1678)', async () => {
    const w = await setup();
    const note = { label: 'The alpha memory folder', files: 3, present: true, projectId: null, missing: [] };
    await w.storage.brain.noteSyncFolder(folder('ed-key'), w.ed.id, note, NOW);
    const up = await w.upload(w.ed.id, 'import', ['a.md', 'b.md', 'c.md', 'secret.md'], { 'secret.md': 'aws-key' });
    const send = async (body: object) => (await w.as.ed.post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body));
    // No tag: refused by name, and with `all` nothing goes up.
    expect((await send({ positions: [0] })).body).toMatchObject({ code: 'invalid', error: 'A file needs a tag before it can go up' });
    for (const edits of [3, [{}], [{ pos: 0, tags: 'web' }], [{ pos: 0, type: 'note' }], [{ pos: 9, tags: ['web'] }], [{ pos: 3, tags: ['web'] }]]) {
      expect((await send({ positions: [0], edits })).body, JSON.stringify(edits)).toMatchObject({ code: 'invalid' });
    }
    expect((await send({ positions: [0], edits: [{ pos: 0, tags: ['web'], body: 'AKIAIOSFODNN7EXAMPLE' }] })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.storage.brain.syncUpload(up.id))!.items[0]!.origin).toBeNull();
    expect((await send({ positions: [0], edits: [{ pos: 0, tags: ['web'], description: 'mine now', type: 'user', body: 'new text' }] })).body).toEqual({ ok: true, approved: 1 });
    const items = (await w.storage.brain.syncUpload(up.id))!.items;
    expect(items[0]).toMatchObject({ approved: true, origin: { by: 'edit', name: 'Ed' }, content: { tags: ['web'], description: 'mine now', type: 'user', body: 'new text' } });
    expect((await w.storage.brain.syncFolder(folder('ed-key')))!.first).toMatchObject({ leftFiles: ['b.md', 'c.md'], rewrite: [] });
    expect((await send({ all: true })).body).toMatchObject({ code: 'invalid', error: 'This list was applied already' });
  });

  it('notes nothing as left out when nothing was approved, and the list stays to be applied (#1678)', async () => {
    const w = await setup();
    const note = { label: 'The alpha memory folder', files: 2, present: true, projectId: null, missing: [] };
    await w.storage.brain.noteSyncFolder(folder('ed-key'), w.ed.id, note, NOW);
    const up = await w.upload(w.ed.id, 'import', ['a.md', 'secret.md'], { 'secret.md': 'aws-key' });
    for (const body of [{ all: true }, { positions: [] }, { positions: [1] }]) {
      expect((await w.as.ed.post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body)).body, JSON.stringify(body)).toEqual({ ok: true, approved: 0 });
    }
    expect((await w.storage.brain.syncFolder(folder('ed-key')))!.first.leftFiles).toEqual([]);
  });

  it('takes an approval with Review changes past the router\'s own body limit, and reads no body for a call with no sign-in (#1678)', async () => {
    const w = await setup();
    const up = await w.upload(w.ed.id, 'import', Array.from({ length: 12 }, (_, i) => `f${i}.md`));
    const edits = Array.from({ length: 12 }, (_, pos) => ({ pos, tags: ['web'], body: 'x'.repeat(9_000) }));
    const body = { positions: edits.map((e) => e.pos), edits };
    const res = await w.as.ed.post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body);
    expect([res.status, res.body]).toEqual([200, { ok: true, approved: 12 }]);
    expect((await request(w.app).post(`${SYNC}/imports/${up.id}/approve`).set(H).send(body)).status).toBe(401);
  });

  it('counts the lists with no file\'s text or name, for the person only, and drops a kept one (#1678)', async () => {
    const w = await setup();
    const note = { label: 'The folder', files: 1, present: true, projectId: null, missing: [] };
    await w.storage.brain.noteSyncFolder(folder('ed-key'), w.ed.id, note, NOW);
    const first = await w.upload(w.ed.id, 'import', ['tabs.md']);
    const paused = await w.upload(w.ed.id, 'pause', ['gone.md']);
    await w.upload(w.dana.id, 'import', ['danas.md']);
    const row = (id: string, kind: string, applied: boolean) => ({ id, kind, reporterKey: 'ed-key', harness: 'claude-code', folderId: 'folder-1', applied });
    const counted = async () => {
      const res = await w.as.ed.get(`${SYNC}/waiting`);
      expect([res.status, res.headers['cache-control']]).toEqual([200, 'no-store']);
      return (res.body.uploads as { id: string }[]).sort((a, b) => (a.id === first.id ? -1 : b.id === first.id ? 1 : 0));
    };
    expect(await counted()).toEqual([row(first.id, 'import', false), row(paused.id, 'pause', false)]);
    await w.as.ed.post(`${SYNC}/imports/${first.id}/approve`).set(H).send({ positions: [0], edits: [{ pos: 0, tags: ['web'] }] });
    expect(await counted()).toEqual([row(first.id, 'import', true), row(paused.id, 'pause', false)]);
    await w.storage.brain.settleSyncUpload(first.id);
    expect(await counted()).toEqual([row(paused.id, 'pause', false)]);
    expect((await w.as.secret.get(`${SYNC}/waiting`)).status).toBe(403);
    expect((await request(w.app).get(`${SYNC}/waiting`)).status).toBe(401);
  });

  it('throws an upload away on the person\'s say, and the change needs the console\'s header', async () => {
    const w = await setup();
    const up = await w.upload(w.ed.id, 'import', ['a.md']);
    expect((await w.as.ed.delete(`${SYNC}/imports/${up.id}`)).status).toBeGreaterThanOrEqual(400);
    expect(await w.storage.brain.syncUpload(up.id)).toBeDefined();
    expect((await w.as.ed.delete(`${SYNC}/imports/${up.id}`).set(H)).body).toEqual({ ok: true });
    expect(await w.storage.brain.syncUpload(up.id)).toBeUndefined();
    expect((await w.as.ed.get(`${SYNC}/imports`)).body.uploads).toEqual([]);
  });
});

describe('conflicts', () => {
  it("lists the person's own open conflicts with the memory's name, and no one else's", async () => {
    const w = await setup();
    const mine = await w.conflict(w.ed, 'Prefer tabs');
    await w.conflict(w.dana, 'Danas', { server: 'one\nTWO\nthree', local: 'one\ntwo!\nthree', key: 'dana-key' });
    const res = await w.as.ed.get(`${SYNC}/conflicts`);
    expect(res.status).toBe(200);
    expect(res.body.conflicts).toEqual([{ id: mine.id, memoryId: mine.m.id, name: 'Prefer tabs', machine: 'A machine that is gone', harness: 'claude-code', folderId: 'folder-1', createdAt: NOW + 2 }]);
    expect(JSON.stringify(res.body)).not.toContain('Danas');
  });

  it('shows both sides, the version they were made from and a merge draft that holds both between markers where lines clash', async () => {
    const w = await setup();
    const c = await w.conflict(w.ed, 'Prefer tabs', { server: 'one\nTWO\nthree', local: 'one\nTWO?\nthree' });
    const res = await w.as.ed.get(`${SYNC}/conflicts/${c.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, clean: false, fields: ['body'], conflict: { id: c.id, memoryId: c.m.id } });
    expect(res.body.base.body).toBe('one\ntwo\nthree');
    expect(res.body.baseAt).toEqual(expect.any(Number));
    expect(res.body.server.body).toBe('one\nTWO\nthree');
    expect(res.body.local.body).toBe('one\nTWO?\nthree');
    expect(res.body.draft.body).toContain('TWO?');
    expect(res.body.draft.body).toContain('<<<<<<<');
    // The same conflict change by change (#1677): the line both sides changed, and the lines around it.
    expect(res.body.parts).toEqual({
      fields: [],
      tags: null,
      body: [{ kind: 'same', lines: ['one'] }, { kind: 'conflict', line: 1, base: ['two'], local: ['TWO?'], server: ['TWO'] }, { kind: 'same', lines: ['three'] }],
    });
  });

  it('shows a clean merge when the two edits do not touch the same lines, and the server\'s text when the base is gone', async () => {
    const w = await setup();
    const c = await w.conflict(w.ed, 'Clean', { server: 'ONE\ntwo\nthree', local: 'one\ntwo\nTHREE' });
    const res = await w.as.ed.get(`${SYNC}/conflicts/${c.id}`);
    expect(res.body.clean).toBe(true);
    expect(res.body.fields).toEqual([]);
    expect(res.body.draft.body).toBe('ONE\ntwo\nTHREE');
    expect(res.body.parts.body.map((p: { kind: string }) => p.kind)).toEqual(['auto', 'same', 'auto']);
  });

  it("settles with either side, or a text of the person's own: a new version of two parents, and it does not open again", async () => {
    const w = await setup();
    for (const choice of ['server', 'local'] as const) {
      const c = await w.conflict(w.ed, `Pick ${choice}`);
      const res = await w.as.ed.post(`${SYNC}/conflicts/${c.id}/resolve`).set(H).send({ choice });
      expect(res.body).toMatchObject({ ok: true, resolution: choice, memoryId: c.m.id });
      const view = (await w.storage.brain.memoryView(c.m.id))!;
      expect(view.versionId).toBe(res.body.version);
      expect(view.current!.content.body).toBe(choice === 'server' ? 'one\nTWO\nthree' : 'one\ntwo!\nthree');
      expect((await w.as.ed.post(`${SYNC}/conflicts/${c.id}/resolve`).set(H).send({ choice })).status).toBe(404);
    }
    const c = await w.conflict(w.ed, 'Edited');
    const merged = await w.as.ed.post(`${SYNC}/conflicts/${c.id}/resolve`).set(H).send({ choice: 'merged', content: text('Edited', { type: 'user', body: 'one\nTWO and two!\nthree' }) });
    expect(merged.body).toMatchObject({ ok: true, resolution: 'merged' });
    expect((await w.storage.brain.memoryView(c.m.id))!.current!.content.body).toBe('one\nTWO and two!\nthree');
    expect((await w.as.ed.get(`${SYNC}/conflicts`)).body.conflicts).toEqual([]);
    // The conflicted mirror's base is the stored local side, so the next sync is a fast-forward and the same conflict does not return.
    expect((await w.storage.brain.mirrorsOf(folder('ed-key'), NOW + 9)).every((m) => m.conflictId === null)).toBe(true);
  });

  it('refuses a text with a secret in it, a bad choice and a text that is no record, settling nothing', async () => {
    const w = await setup();
    const c = await w.conflict(w.ed, 'Prefer tabs');
    const post = async (body: object) => w.as.ed.post(`${SYNC}/conflicts/${c.id}/resolve`).set(H).send(body);
    const secret = await post({ choice: 'merged', content: text('Prefer tabs', { type: 'user', body: `the key is ${KEY}` }) });
    expect(secret.status).toBe(422);
    expect(secret.body.code).toBe('secret-found');
    expect(JSON.stringify(secret.body)).not.toContain(KEY);
    expect((await post({ choice: 'sideways' })).body).toMatchObject({ code: 'invalid' });
    expect((await post({})).body).toMatchObject({ code: 'invalid' });
    expect((await post({ choice: 'merged', content: { name: 'x' } })).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.get(`${SYNC}/conflicts`)).body.conflicts).toHaveLength(1);
  });

  it("takes a merged text past the router's own body limit, and reads no body for a call with no sign-in or no person (#1733)", async () => {
    const w = await setup();
    const c = await w.conflict(w.ed, 'Long one');
    // Past 64 KB within the default limits: nine resources of 8,000 characters.
    const resources = Array.from({ length: 9 }, (_, i) => ({ name: `r${i}`, description: 'notes', content: 'x'.repeat(8_000) }));
    const path = `${SYNC}/conflicts/${c.id}/resolve`;
    // Unreadable JSON over the limit: a 401 or 403 shows the body was never parsed.
    const unread = `{"choice":"${'x'.repeat(70_000)}`;
    expect((await request(w.app).post(path).set(H).type('json').send(unread)).status).toBe(401);
    expect((await w.as.secret.post(path).set(H).type('json').send(unread)).status).toBe(403);
    const res = await w.as.ed.post(path).set(H).send({ choice: 'merged', content: text('Long one', { type: 'user', resources }) });
    expect([res.status, res.body]).toMatchObject([200, { ok: true, resolution: 'merged' }]);
    expect((await w.storage.brain.memoryView(c.m.id))!.current!.content.resources.map((r) => r.content)).toEqual(resources.map((r) => r.content));
  });

  it("answers another person's conflict, a settled one, one that is not there and a bad id as not found, and puts no memory in the other person's log", async () => {
    const w = await setup();
    const c = await w.conflict(w.ed, 'Prefer tabs');
    for (const id of [c.id, GONE, 'nope']) {
      expect((await w.as.dana.get(`${SYNC}/conflicts/${id}`)).status).toBe(404);
      expect((await w.as.dana.post(`${SYNC}/conflicts/${id}/resolve`).set(H).send({ choice: 'server' })).status).toBe(404);
    }
    expect((await w.as.rita.get(`${SYNC}/conflicts/${c.id}`)).status).toBe(404);
    expect((await w.storage.brain.conflictsOf(c.m.id))[0]!.resolvedAt).toBeNull();
    await fleetFlush(w);
    expect((await w.storage.brain.personLog(w.dana.id)).rows).toEqual([]);
  });
});

async function fleetFlush(w: Awaited<ReturnType<typeof setup>>): Promise<void> {
  await w.fleet.flush();
}
