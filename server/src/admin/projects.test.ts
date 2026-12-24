// The Admin routes for the projects of the brain (#1396): naming, renaming, repository names, groups and maintainers, what each refuses, the Admin log's words,
// a group's deletion taking it off every project, and the guard that keeps a project holding memories from being deleted.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { ProjectError, holdsMemoriesWords, type MaintainAsk } from '../storage/projectRows.js';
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

async function setup(projects?: (s: SqliteStorage) => ProjectStoreApi, onBrainAccessChanged: () => void = () => undefined, onAsksEnded?: (projectId: number, asks: MaintainAsk[], appointed: string) => void) {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const store = projects ? projects(storage) : storage.projects;
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, projects: store, onBrainAccessChanged, onAsksEnded, now: () => 5000, log: () => undefined }));
  const agent = request.agent(app);
  await agent.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const logged = async () => (await storage.people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail]).reverse();
  return { app, agent, storage, store, logged };
}

describe('projects', () => {
  it('tells who asked to maintain a project that an appointment ended their ask, and what it ended as (#1404)', async () => {
    const ended: [number, string[], string][] = [];
    const { agent, storage } = await setup(undefined, undefined, (id, asks, name) => void ended.push([id, asks.map((a) => `${a.personName}:${a.howEnded}`), name]));
    const crew = await storage.people.createGroup('Crew');
    const ann = await storage.people.createPerson('Ann', [crew.id]);
    const bo = await storage.people.createPerson('Bo', [crew.id]);
    const shop = await storage.projects.create('shop', 1);
    await storage.projects.assignGroup(shop.id, crew.id, 1);
    await storage.projects.askToMaintain(shop.id, ann.person.id, 2);
    await storage.projects.askToMaintain(shop.id, bo.person.id, 3);
    expect((await agent.put(`${P}/${shop.id}/maintainers/${ann.person.id}`).set(H)).body).toEqual({ ok: true, changed: true });
    expect(ended).toEqual([[shop.id, ['Ann:appointed', 'Bo:other-appointed'], 'Ann']]);
    // Appointing again changes nothing and tells no one; a project with no ask tells no one.
    await agent.put(`${P}/${shop.id}/maintainers/${ann.person.id}`).set(H);
    expect(ended).toHaveLength(1);
  });

  it('tells the asks the appointment itself ended, never a re-read of the asks (#1404)', async () => {
    const ended: string[][] = [];
    const reread = () => { throw new Error('the route re-read the asks'); };
    const { agent, storage } = await setup((s) => ({ ...s.projects, openAsks: reread, askOf: reread }) as unknown as ProjectStoreApi, undefined, (_id, asks) => void ended.push(asks.map((a) => `${a.personName}:${a.howEnded}`)));
    const crew = await storage.people.createGroup('Crew');
    const ann = await storage.people.createPerson('Ann', [crew.id]);
    const bo = await storage.people.createPerson('Bo', [crew.id]);
    const shop = await storage.projects.create('shop', 1);
    await storage.projects.assignGroup(shop.id, crew.id, 1);
    await storage.projects.askToMaintain(shop.id, ann.person.id, 2);
    await storage.projects.askToMaintain(shop.id, bo.person.id, 3);
    expect((await agent.put(`${P}/${shop.id}/maintainers/${ann.person.id}`).set(H)).body).toEqual({ ok: true, changed: true });
    expect(ended).toEqual([['Ann:appointed', 'Bo:other-appointed']]);
  });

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
    expect(list).toMatchObject({ total: 1, rows: [{ id, name: 'Shop', names: ['Shop'], memories: 0, kept: 0, flagged: 0, trashed: 0, requests: 0 }] });
    expect((await agent.get(`${P}?sort=requests&dir=desc`).set(H)).status).toBe(200);
    expect((await agent.get(`${P}?sort=nope`).set(H)).status).toBe(400);
    expect((await agent.put(`${P}/${id}`).set(H).send({ name: 'Store' })).body).toMatchObject({ ok: true, name: 'Store' });
    expect((await agent.get(`${P}/${id}`).set(H)).body).toMatchObject({ name: 'Store', names: ['Shop'], memberCount: 0, kept: 0, flagged: 0, trashed: 0, requests: 0 });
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
    const crew = await storage.people.createGroup('crew');
    const ops = await storage.people.createGroup('ops');
    await agent.put(`${P}/${p.id}/groups/${crew.id}`).set(H);
    const pick = (await agent.get(`${P}/${p.id}/groups/pick`).set(H)).body.rows as { id: number; has: boolean }[];
    expect(pick.filter((g) => g.id === crew.id || g.id === ops.id).map((g) => [g.id, g.has])).toEqual([[ops.id, false], [crew.id, true]]);
    expect(((await agent.get(`${P}/${p.id}/groups/pick?q=cre`).set(H)).body.rows as { id: number; has: boolean }[]).map((g) => [g.id, g.has])).toEqual([[crew.id, true]]);
    expect((await agent.get(`${P}/9999/groups/pick`).set(H)).status).toBe(404);
  });

  it('assigns groups and appoints maintainers, records each change for the notices, and refuses a non-member', async () => {
    const { agent, storage, store, logged } = await setup();
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('crew');
    const ann = (await storage.people.createPerson('ann', [crew.id])).person;
    const out = (await storage.people.createPerson('out')).person;
    const g = `${P}/${p.id}/groups/${crew.id}`;
    expect((await agent.put(g).set(H)).body).toEqual({ ok: true, changed: true });
    expect((await agent.put(g).set(H)).body).toEqual({ ok: true, changed: false });
    expect((await agent.get(`${P}/${p.id}/groups`).set(H)).body).toMatchObject({ total: 1, rows: [{ name: 'crew', people: 1 }] });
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
      ['project_group_assigned', 'Assigned the project shop to the group crew'],
      ['project_maintainer_appointed', 'Appointed ann a maintainer of the project shop'],
      ['project_maintainer_removed', "Ended ann's appointment as a maintainer of the project shop"],
      ['project_group_removed', 'Took the project shop off the group crew'],
    ]);
  });

  it('keeps the projects a deleted group was assigned to, hidden while it is archived and back when it is unarchived, and records no removal (#1486)', async () => {
    const { agent, storage, store } = await setup();
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('crew');
    await storage.people.createPerson('ann', [crew.id], 1);
    await storage.people.createPerson('bob', [crew.id], 1);
    await store.assignGroup(p.id, crew.id, 1);
    expect((await agent.delete(`${A}/groups/${crew.id}`).set(H)).body).toMatchObject({ ok: true });
    expect((await store.groupsOf(p.id, {})).total).toBe(0);
    expect((await store.assignGroup(p.id, crew.id, 2)).changed).toBe(false);
    expect((await store.changes({})).rows.map((r) => r.kind)).toEqual(['group-assigned']);
    await storage.people.unarchiveGroup(crew.id, 3);
    expect((await store.groupsOf(p.id, {})).rows.map((r) => r.name)).toEqual(['crew']);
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

describe('a change of who is a member or a maintainer of a project tells the consoles once, and a refused or empty request tells nobody (#1395)', () => {
  it('rings on each change a person\'s membership or role of a project goes through, and not on a refusal or a request that changes nothing', async () => {
    const rang = vi.fn();
    const { agent, storage, store } = await setup(undefined, rang);
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('crew');
    const ann = (await storage.people.createPerson('ann', [crew.id])).person;
    const out = (await storage.people.createPerson('out')).person;
    const g = `${P}/${p.id}/groups/${crew.id}`;
    /** How many times the console was told by one request. */
    const told = async (request: Promise<{ status: number }>) => {
      rang.mockClear();
      await request;
      return rang.mock.calls.length;
    };
    // Membership of the project: a group assigned, assigned again, taken off, taken off again, a group that is not there.
    expect(await told(agent.put(g).set(H))).toBe(1);
    expect(await told(agent.put(g).set(H))).toBe(0);
    expect(await told(agent.put(`${P}/${p.id}/groups/999`).set(H))).toBe(0);
    // The role: appointed, appointed again, refused for a person who is not a member, ended, ended again.
    expect(await told(agent.put(`${P}/${p.id}/maintainers/${ann.id}`).set(H))).toBe(1);
    expect(await told(agent.put(`${P}/${p.id}/maintainers/${ann.id}`).set(H))).toBe(0);
    expect(await told(agent.put(`${P}/${p.id}/maintainers/${out.id}`).set(H))).toBe(0);
    expect(await told(agent.delete(`${P}/${p.id}/maintainers/${ann.id}`).set(H))).toBe(1);
    expect(await told(agent.delete(`${P}/${p.id}/maintainers/${ann.id}`).set(H))).toBe(0);
    expect(await told(agent.delete(g).set(H))).toBe(1);
    expect(await told(agent.delete(g).set(H))).toBe(0);
    // A person added to a group, or taken out of it, is a member or not of every project the group is on.
    expect(await told(agent.put(`${A}/people/${out.id}/groups/${crew.id}`).set(H))).toBe(1);
    expect(await told(agent.put(`${A}/people/${out.id}/groups/${crew.id}`).set(H))).toBe(0);
    expect(await told(agent.delete(`${A}/people/${out.id}/groups/${crew.id}`).set(H))).toBe(1);
    expect(await told(agent.delete(`${A}/people/${out.id}/groups/${crew.id}`).set(H))).toBe(0);
    expect(await told(agent.put(`${A}/people/999/groups/${crew.id}`).set(H))).toBe(0);
    // A project deleted, or refused because it holds memories or is not there.
    expect(await told(agent.delete(`${P}/${p.id}`).set(H))).toBe(1);
    expect(await told(agent.delete(`${P}/${p.id}`).set(H))).toBe(0);
  });

  it('rings once when a group is deleted, because its people no longer reach its projects while it is archived (#1486), and not when the group is unknown', async () => {
    const rang = vi.fn();
    const { agent, storage, store } = await setup(undefined, rang);
    const p = await store.create('shop', 1);
    const on = await storage.people.createGroup('on');
    await store.assignGroup(p.id, on.id, 1);
    expect((await agent.delete(`${A}/groups/99999`).set(H)).status).toBe(404);
    expect(rang).not.toHaveBeenCalled();
    expect((await agent.delete(`${A}/groups/${on.id}`).set(H)).status).toBe(200);
    expect(rang).toHaveBeenCalledTimes(1);
  });

  it('does not ring when the store refuses the deletion of a project', async () => {
    const rang = vi.fn();
    const { agent, store } = await setup((s) => ({ ...s.projects, delete: async () => { throw new ProjectError('holds-memories', holdsMemoriesWords(1)); } }), rang);
    const p = await store.create('shop', 1);
    expect((await agent.delete(`${P}/${p.id}`).set(H)).status).toBe(409);
    expect(rang).not.toHaveBeenCalled();
  });
});
