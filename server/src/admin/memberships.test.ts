// The Admin routes for a person in several groups (#1390): memberships one at a time, the lists and pickers behind the People and
// Groups pages, what each refuses, and the Admin log's words.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';

const opened: SqliteStorage[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

async function setup() {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 5000, log: () => undefined }));
  const people = storage.people;
  const admins = (await people.administratorsGroupId())!;
  const agent = request.agent(app);
  await agent.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const logged = async () => (await people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail]).reverse();
  return { app, agent, people, admins, logged, storage };
}

describe('creating a person in groups', () => {
  it('takes any number of group ids, logs each as added when created, and makes nobody when one is unknown', async () => {
    const { agent, people, admins, logged } = await setup();
    const web = await people.createGroup('web');
    const res = await agent.post(`${A}/people`).set(H).send({ name: 'Jo', groupIds: [web.id, admins] });
    expect(res.status).toBe(201);
    expect(res.body.person.groups).toEqual([{ id: web.id, name: 'web' }, { id: admins, name: 'administrators' }]);
    expect(res.body.person).not.toHaveProperty('groupId');
    expect(await logged()).toEqual([
      ['person_created', 'Added Jo'],
      ['group_member_added', 'Jo added to web (when created)'],
      ['group_member_added', 'Jo added to administrators (when created)'],
    ]);
    expect((await people.membershipChanges({})).rows[0]).toMatchObject({ byName: 'Admin', byId: null, t: 5000 });
    const refused = await agent.post(`${A}/people`).set(H).send({ name: 'Kim', groupIds: [web.id, 999] });
    expect([refused.status, refused.body.error]).toEqual([404, 'That group does not exist']);
    expect(await people.findByName('Kim')).toBeUndefined();
    for (const groupIds of ['1', [0], [1.5], ['1'], Array.from({ length: 501 }, (_, i) => i + 1)]) {
      expect((await agent.post(`${A}/people`).set(H).send({ name: 'Kim', groupIds })).status, JSON.stringify(groupIds).slice(0, 40)).toBe(400);
    }
    expect((await agent.post(`${A}/people`).set(H).send({ name: 'Kim' })).body.person.groups).toEqual([]);
  });
});

describe('adding and removing a membership', () => {
  it('changes one membership at a time and logs it once', async () => {
    const { agent, people, logged } = await setup();
    const web = await people.createGroup('web');
    const { person } = await people.createPerson('Jo');
    const url = `${A}/people/${person.id}/groups/${web.id}`;
    expect((await agent.put(url).set(H)).body).toEqual({ ok: true, changed: true, locked: false });
    expect((await agent.put(url).set(H)).body).toEqual({ ok: true, changed: false, locked: false });
    expect((await agent.delete(url).set(H)).body).toEqual({ ok: true, changed: true, locked: false });
    expect((await agent.delete(url).set(H)).body).toEqual({ ok: true, changed: false, locked: false });
    expect(await logged()).toEqual([['group_member_added', 'Jo added to web'], ['group_member_removed', 'Jo removed from web']]);
  });

  it('refuses a bad or unknown id, a revoked person, the last Administrator and a request without the header', async () => {
    const { app, agent, people, admins } = await setup();
    const web = await people.createGroup('web');
    const { person: boss } = await people.createPerson('Boss', admins);
    const { person: gone } = await people.createPerson('Gone', web.id);
    await people.revoke(gone.id);
    for (const method of ['put', 'delete'] as const) {
      expect((await agent[method](`${A}/people/x/groups/${web.id}`).set(H)).status).toBe(400);
      expect((await agent[method](`${A}/people/${boss.id}/groups/x`).set(H)).status).toBe(400);
      expect((await agent[method](`${A}/people/999/groups/${web.id}`).set(H)).status).toBe(404);
      expect((await agent[method](`${A}/people/${boss.id}/groups/999`).set(H)).status).toBe(404);
      const revoked = await agent[method](`${A}/people/${gone.id}/groups/${web.id}`).set(H);
      expect([revoked.status, revoked.body.error]).toEqual([400, 'Their token is revoked. Issue a new token to change their groups.']);
      expect((await agent[method](`${A}/people/${boss.id}/groups/${web.id}`)).status).toBe(403);
      expect((await request(app)[method](`${A}/people/${boss.id}/groups/${web.id}`).set(H)).status).toBe(401);
    }
    const last = await agent.delete(`${A}/people/${boss.id}/groups/${admins}`).set(H);
    expect([last.status, last.body.error]).toEqual([400, 'Boss is the last person in administrators who can sign in. Add another person to it first.']);
    expect(await people.isAdministrator(boss.id)).toBe(true);
    const deleted = await agent.post(`${A}/people/delete`).set(H).send({ ids: [boss.id] });
    expect([deleted.status, deleted.body.error]).toEqual([400, 'That would remove the last person in administrators. Add another person to it first.']);
  });

  it('keeps the Admin session of someone who is still in Administrators after leaving another group', async () => {
    const { app, people, admins } = await setup();
    const web = await people.createGroup('web');
    const { person, token } = await people.createPerson('Priya', [web.id, admins]);
    const mine = request.agent(app);
    await mine.post(`${A}/unlock`).set(H).send({ name: 'Priya', token }).expect(200);
    expect((await mine.delete(`${A}/people/${person.id}/groups/${web.id}`).set(H)).body.locked).toBe(false);
    expect((await mine.get(`${A}/groups`)).status).toBe(200);
  });

  it('records the Admin who deleted a person, each membership that ended, and logs only the deletion', async () => {
    const { agent, people, logged } = await setup();
    const web = await people.createGroup('web');
    const { person } = await people.createPerson('Jo', web.id);
    expect((await agent.post(`${A}/people/delete`).set(H).send({ ids: [person.id] })).status).toBe(200);
    expect((await people.membershipChanges({})).rows[0]).toMatchObject({ action: 'removed', personId: person.id, groupId: web.id, groupName: 'web', byName: 'Admin', t: 5000 });
    expect(await logged()).toEqual([['person_deleted', 'Deleted Jo']]);
  });

  it('purges a deleted person\'s personal memories at once and leaves a project\'s alone (#1397)', async () => {
    const { agent, people, storage } = await setup();
    const { person } = await people.createPerson('Jo');
    const by = { kind: 'agent' as const, id: '1', name: 'w' };
    const content = { type: 'feedback' as const, name: 'n', description: '', body: 'b', tags: [], resources: [] };
    const mine = await storage.brain.createMemory({ kind: 'personal', ownerId: person.id, content, author: by }, 1);
    const project = await storage.brain.createMemory({ kind: 'project', projectId: (await storage.projects.create('alpha', 1)).id, content: { ...content, type: 'project' }, author: by }, 1);
    expect((await agent.post(`${A}/people/delete`).set(H).send({ ids: [person.id] })).status).toBe(200);
    expect(await storage.brain.memoryView(mine.id)).toMatchObject({ state: 'deleted', deleteReason: 'person', current: null });
    expect(await storage.brain.memoryView(project.id)).toMatchObject({ state: 'active' });
  });

  it('still answers, logs and tells when the purge of a deleted person\'s memories fails (#1397)', async () => {
    const { agent, people, storage, logged } = await setup();
    const { person } = await people.createPerson('Jo');
    vi.spyOn(storage.brain, 'purgePerson').mockRejectedValue(new Error('boom'));
    expect((await agent.post(`${A}/people/delete`).set(H).send({ ids: [person.id] })).body).toEqual({ ok: true, removed: 1 });
    expect(await logged()).toEqual([['person_deleted', 'Deleted Jo']]);
  });

  it('logs a deleted group and then each person taken out of it', async () => {
    const { agent, people, admins, logged } = await setup();
    const web = await people.createGroup('web');
    await people.createPerson('Jo', web.id);
    await people.createPerson('Al', web.id);
    expect((await agent.delete(`${A}/groups/${web.id}`).set(H)).body).toEqual({ ok: true, removed: 2 });
    expect(await logged()).toEqual([
      ['group_deleted', 'Deleted the group web'],
      ['group_member_removed', 'Al removed from web (the group was deleted)'],
      ['group_member_removed', 'Jo removed from web (the group was deleted)'],
    ]);
    expect((await agent.delete(`${A}/groups/${web.id}`).set(H)).status).toBe(404);
    expect((await agent.delete(`${A}/groups/${admins}`).set(H)).status).toBe(400);
  });
});

describe('the lists', () => {
  async function filled() {
    const s = await setup();
    const web = await s.people.createGroup('web');
    const api = await s.people.createGroup('api');
    const { person: jo } = await s.people.createPerson('Jo', [web.id, api.id]);
    const { person: al } = await s.people.createPerson('Al', web.id);
    await s.people.touch(jo.id, null, 100, { name: 'laptop', id: 'aaaa' });
    await s.people.touch(jo.id, null, 200, { name: 'tower', id: 'bbbb' });
    return { ...s, web, api, jo, al };
  }

  it('sorts and searches the People list over the whole of it, with counts and no group names', async () => {
    const { agent, web } = await filled();
    const res = await agent.get(`${A}/people?sort=groups&dir=desc&pageSize=1`);
    expect(res.body).toMatchObject({ total: 2, page: 1, pageSize: 1 });
    expect(res.body).not.toHaveProperty('tls');
    expect(res.body.rows[0]).toMatchObject({ name: 'Jo', groupCount: 2, machineCount: 2, inAdministrators: false, soleOtherGroup: null, certificate: null });
    expect(res.body.rows[0]).not.toHaveProperty('tokenHash');
    expect(res.body.groups.find((g: { id: number }) => g.id === web.id)).toEqual({ id: web.id, name: 'web', builtIn: false });
    expect((await agent.get(`${A}/people?q=api`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['Jo']);
    for (const bad of ['sort=nope', 'dir=up', 'sort=name&sort=last']) expect((await agent.get(`${A}/people?${bad}`)).status, bad).toBe(400);
  });

  it('lists a person\'s groups and machines', async () => {
    const { agent, jo, web, api } = await filled();
    const groups = await agent.get(`${A}/people/${jo.id}/groups?sort=count&dir=desc`);
    expect(groups.body).toMatchObject({ groupsTotal: 3, total: 2, person: { id: jo.id, name: 'Jo', revokedAt: null, groupCount: 2, inAdministrators: false, soleOtherGroup: null } });
    expect(groups.body.rows.map((g: { id: number; memberCount: number }) => [g.id, g.memberCount])).toEqual([[web.id, 2], [api.id, 1]]);
    const machines = await agent.get(`${A}/people/${jo.id}/machines?sort=seen&dir=desc&q=l`);
    expect(machines.body).toMatchObject({ machineCount: 2, total: 1, rows: [{ name: 'laptop (aaaa)', lastSeenAt: 100 }] });
    for (const list of ['groups', 'machines']) {
      expect((await agent.get(`${A}/people/x/${list}`)).status).toBe(400);
      expect((await agent.get(`${A}/people/999/${list}`)).status).toBe(404);
      expect((await agent.get(`${A}/people/${jo.id}/${list}?sort=nope`)).status).toBe(400);
    }
  });

  it('lists the groups, one group and its members', async () => {
    const { agent, web, jo, al } = await filled();
    const list = await agent.get(`${A}/groups?sort=count&dir=desc`);
    expect(list.body.rows.map((g: { name: string; memberCount: number }) => [g.name, g.memberCount])).toEqual([['web', 2], ['api', 1], ['administrators', 0]]);
    expect((await agent.get(`${A}/groups/${web.id}`)).body).toMatchObject({ id: web.id, name: 'web', builtIn: false, memberCount: 2, activeCount: 2, onlyGroupCount: 1 });
    const members = await agent.get(`${A}/groups/${web.id}/members?q=j`);
    expect(members.body).toMatchObject({ group: { id: web.id, memberCount: 2 }, total: 1, rows: [{ id: jo.id, groupCount: 2 }] });
    expect((await agent.get(`${A}/groups/${web.id}/members`)).body.rows.map((m: { id: number }) => m.id)).toEqual([al.id, jo.id]);
    expect((await agent.get(`${A}/groups?sort=nope`)).status).toBe(400);
    expect((await agent.get(`${A}/groups/x`)).status).toBe(400);
    expect((await agent.get(`${A}/groups/999`)).status).toBe(404);
    expect((await agent.get(`${A}/groups/999/members`)).status).toBe(404);
    expect((await agent.get(`${A}/groups/${web.id}/members?dir=up`)).status).toBe(400);
  });

  it('offers groups and people to pick', async () => {
    const { agent, web, api, al } = await filled();
    const groups = await agent.get(`${A}/groups/pick?person=${al.id}`);
    expect(groups.body.total).toBe(3);
    expect(groups.body.rows.map((g: { name: string; has: boolean }) => [g.name, g.has])).toEqual([['administrators', false], ['api', false], ['web', true]]);
    expect((await agent.get(`${A}/groups/pick?have=${web.id},${api.id}&q=&limit=2`)).body.rows.map((g: { name: string }) => g.name)).toEqual(['administrators', 'api']);
    expect((await agent.get(`${A}/groups/pick?have=`)).status).toBe(200);
    for (const bad of ['person=x', 'have=1,x', 'have=1&have=2', `have=${Array.from({ length: 501 }, () => 1).join(',')}`]) expect((await agent.get(`${A}/groups/pick?${bad}`)).status, bad.slice(0, 20)).toBe(400);
    const people = await agent.get(`${A}/people/pick?group=${api.id}`);
    expect(people.body).toMatchObject({ total: 2, rows: [{ name: 'Al', has: false, revoked: false, groupCount: 1 }, { name: 'Jo', has: true }] });
    expect((await agent.get(`${A}/people/pick`)).status).toBe(400);
    expect((await agent.get(`${A}/people/pick?group=999`)).status).toBe(404);
  });
});
