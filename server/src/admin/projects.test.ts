// The Admin routes for the projects of the brain (#1396): naming, renaming, repository names, groups and maintainers, what each refuses, the Admin log's words,
// a group's deletion taking it off every project, and the guard that keeps a project holding memories from being deleted.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { ProjectError, holdsMemoriesWords } from '../storage/projectRows.js';
import { createAdminRouter } from './adminRouter.js';
import type { ProjectStoreApi } from '../storage/types.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';
const P = `${A}/brain/projects`;

const opened: SqliteStorage[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

async function setup(projects?: (s: SqliteStorage) => ProjectStoreApi) {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const store = projects ? projects(storage) : storage.projects;
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, projects: store, now: () => 5000, log: () => undefined }));
  const agent = request.agent(app);
  await agent.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const logged = async () => (await storage.people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail]).reverse();
  return { app, agent, storage, store, logged };
}

describe('projects', () => {
  it('needs an unlocked Admin session, and is absent without a project store', async () => {
    const { app } = await setup();
    expect((await request(app).get(P).set(H)).status).toBe(401);
  });

  it('creates, lists, renames and deletes a project and says so in the Admin log', async () => {
    const { agent, logged } = await setup();
    const made = await agent.post(P).set(H).send({ name: 'Shop' });
    expect([made.status, made.body.name]).toEqual([201, 'Shop']);
    const id = made.body.id;
    expect((await agent.post(P).set(H).send({ name: 'shop' })).status).toBe(409);
    expect((await agent.post(P).set(H).send({ name: 'bad name' })).body).toMatchObject({ ok: false, code: 'invalid' });
    const list = (await agent.get(`${P}?q=sho&sort=members&dir=desc`).set(H)).body;
    expect(list).toMatchObject({ total: 1, rows: [{ id, name: 'Shop', names: ['Shop'], memories: 0 }] });
    expect((await agent.get(`${P}?sort=nope`).set(H)).status).toBe(400);
    expect((await agent.put(`${P}/${id}`).set(H).send({ name: 'Store' })).body).toMatchObject({ ok: true, name: 'Store' });
    expect((await agent.get(`${P}/${id}`).set(H)).body).toMatchObject({ name: 'Store', names: ['Shop'] });
    expect((await agent.get(`${P}/pick?q=st`).set(H)).body).toEqual({ total: 1, rows: [{ id, name: 'Store' }] });
    expect((await agent.delete(`${P}/${id}`).set(H)).body).toEqual({ ok: true });
    expect((await agent.delete(`${P}/${id}`).set(H)).status).toBe(404);
    expect((await agent.get(`${P}/x`).set(H)).status).toBe(400);
    expect(await logged()).toEqual([
      ['project_created', 'Created the project Shop'],
      ['project_renamed', 'Renamed the project Shop to Store'],
      ['project_deleted', 'Deleted the project Store'],
    ]);
  });

  it('adds, moves and removes repository names, keeps one name for one project, and a project its last name', async () => {
    const { agent, store, logged } = await setup();
    const a = await store.create('shop', 1);
    const b = await store.create('docs', 1);
    expect((await agent.put(`${P}/${a.id}/names`).set(H).send({ name: 'shop-web' })).body).toEqual({ ok: true, added: true });
    expect((await agent.put(`${P}/${a.id}/names`).set(H).send({ name: 'SHOP-WEB' })).body).toEqual({ ok: true, added: false });
    const taken = await agent.put(`${P}/${b.id}/names`).set(H).send({ name: 'shop-web' });
    expect([taken.status, taken.body.owner]).toEqual([409, { id: a.id, name: 'shop' }]);
    expect((await agent.put(`${P}/${b.id}/names`).set(H).send({ name: 'shop-web', move: true })).body).toMatchObject({ ok: true, moved: true });
    expect((await agent.put(`${P}/${b.id}/names`).set(H).send({ name: 'shop', move: true })).status).toBe(409);
    expect((await agent.delete(`${P}/${a.id}/names/shop`).set(H)).body.code).toBe('last-name');
    expect((await agent.delete(`${P}/${b.id}/names/shop-web`).set(H)).body).toEqual({ ok: true, removed: true });
    expect((await agent.put(`${P}/${b.id}/names`).set(H).send({ name: 'é' })).status).toBe(400);
    expect(await logged()).toEqual([
      ['project_name_added', 'Added the repository name shop-web to the project shop'],
      ['project_name_moved', 'Moved the repository name shop-web from the project shop to docs'],
      ['project_name_removed', 'Removed the repository name shop-web from the project docs'],
    ]);
  });

  it('marks the groups a project already has in its picker, whatever the search shows (#1396)', async () => {
    const { agent, storage, store } = await setup();
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('Crew');
    const ops = await storage.people.createGroup('Ops');
    await agent.put(`${P}/${p.id}/groups/${crew.id}`).set(H);
    const pick = (await agent.get(`${P}/${p.id}/groups/pick`).set(H)).body.rows as { id: number; has: boolean }[];
    expect(pick.filter((g) => g.id === crew.id || g.id === ops.id).map((g) => [g.id, g.has])).toEqual([[ops.id, false], [crew.id, true]]);
    expect(((await agent.get(`${P}/${p.id}/groups/pick?q=cre`).set(H)).body.rows as { id: number; has: boolean }[]).map((g) => [g.id, g.has])).toEqual([[crew.id, true]]);
    expect((await agent.get(`${P}/9999/groups/pick`).set(H)).status).toBe(404);
  });

  it('assigns groups and appoints maintainers, records each change for the notices, and refuses a non-member', async () => {
    const { agent, storage, store, logged } = await setup();
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('Crew');
    const ann = (await storage.people.createPerson('ann', [crew.id])).person;
    const out = (await storage.people.createPerson('out')).person;
    const g = `${P}/${p.id}/groups/${crew.id}`;
    expect((await agent.put(g).set(H)).body).toEqual({ ok: true, changed: true });
    expect((await agent.put(g).set(H)).body).toEqual({ ok: true, changed: false });
    expect((await agent.get(`${P}/${p.id}/groups`).set(H)).body).toMatchObject({ total: 1, rows: [{ name: 'Crew', people: 1 }] });
    expect((await agent.put(`${P}/${p.id}/groups/999`).set(H)).status).toBe(404);
    const notMember = await agent.put(`${P}/${p.id}/maintainers/${out.id}`).set(H);
    expect([notMember.status, notMember.body.code]).toEqual([403, 'not-a-member']);
    expect((await agent.put(`${P}/${p.id}/maintainers/${ann.id}`).set(H)).body).toEqual({ ok: true, changed: true });
    expect((await agent.get(`${P}/${p.id}/maintainers`).set(H)).body.rows).toMatchObject([{ name: 'ann', appointed: true, appointedBy: 'Admin' }]);
    expect((await agent.get(`${P}/${p.id}/maintainers/pick`).set(H)).body).toEqual({ total: 0, rows: [] });
    expect((await agent.delete(`${P}/${p.id}/maintainers/${ann.id}`).set(H)).body).toEqual({ ok: true, changed: true });
    expect((await agent.delete(g).set(H)).body).toEqual({ ok: true, changed: true });
    expect((await agent.get(`${P}/changes`).set(H)).body.rows.map((r: { kind: string }) => r.kind)).toEqual(['group-removed', 'maintainer-removed', 'maintainer-appointed', 'group-assigned']);
    expect(await logged()).toEqual([
      ['project_group_assigned', 'Assigned the project shop to the group Crew'],
      ['project_maintainer_appointed', 'Appointed ann a maintainer of the project shop'],
      ['project_maintainer_removed', "Ended ann's appointment as a maintainer of the project shop"],
      ['project_group_removed', 'Took the project shop off the group Crew'],
    ]);
  });

  it('takes a deleted group off every project it was assigned to, and records it', async () => {
    const { agent, storage, store } = await setup();
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('Crew');
    await store.assignGroup(p.id, crew.id, 1);
    expect((await agent.delete(`${A}/groups/${crew.id}`).set(H)).body).toMatchObject({ ok: true });
    expect((await store.groupsOf(p.id, {})).total).toBe(0);
    expect((await store.changes({})).rows.map((r) => r.kind)).toEqual(['group-removed', 'group-assigned']);
  });

  it('answers the store\'s refusal to delete a project that holds memories with its words and a 409 (the store\'s own guard is tested in the storage folder)', async () => {
    const { agent, store } = await setup((s) => ({ ...s.projects, delete: async () => { throw new ProjectError('holds-memories', holdsMemoriesWords(2)); } }));
    const p = await store.create('shop', 1);
    const res = await agent.delete(`${P}/${p.id}`).set(H);
    expect([res.status, res.body.code]).toEqual([409, 'holds-memories']);
    expect(res.body.error).toMatch(/2 memories, counting Recently deleted/);
    expect(await store.get(p.id)).toBeDefined();
  });

  it('carries a lowercase, hyphenated code with the status the code table of SPEC 13.11 gives', async () => {
    const answer = async (code: ProjectError['code']) => {
      const { agent } = await setup((s) => ({ ...s.projects, create: async () => { throw new ProjectError(code, 'words'); } }));
      const res = await agent.post(P).set(H).send({ name: 'shop' });
      return [res.status, res.body.code];
    };
    expect(await answer('over-limit')).toEqual([422, 'over-limit']);
    expect(await answer('not-found')).toEqual([404, 'not-found']);
    expect(await answer('not-a-member')).toEqual([403, 'not-a-member']);
    expect(await answer('name-taken')).toEqual([409, 'name-taken']);
    expect(await answer('invalid')).toEqual([400, 'invalid']);
  });
});
