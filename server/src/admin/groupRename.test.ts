// Renaming a group from Admin (#1487): the route, what it refuses and with what reason, the Admin log row, and the people of the group told.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import type { AdminActs } from '../fleet/adminActs.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';

const opened: SqliteStorage[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
});

async function setup(withActs = true) {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const acts = { onSession: vi.fn(async () => {}), onPerson: vi.fn(async (..._args: [{ id: number | null; name: string }, string, { id: number; name: string }, string?]) => {}) };
  const onGroupsChanged = vi.fn();
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 5000, log: () => undefined, onGroupsChanged, ...(withActs ? { adminActs: acts as unknown as AdminActs } : {}) }));
  const agent = request.agent(app);
  await agent.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const logged = async () => (await storage.people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail, r.actor]).reverse();
  return { storage, people: storage.people, agent, acts, onGroupsChanged, logged };
}

describe('PUT /groups/:id', () => {
  it('renames the group and its channel, logs who renamed which group from what to what, and tells each person in it', async () => {
    const { storage, people, agent, acts, onGroupsChanged, logged } = await setup();
    const web = await people.createGroup('web');
    const { person: jo } = await people.createPerson('Jo', web.id);
    const { person: al } = await people.createPerson('Al', web.id);
    const { person: gone } = await people.createPerson('Gone', web.id);
    await people.revoke(gone.id);
    const res = await agent.put(`${A}/groups/${web.id}`).set(H).send({ name: 'Site-Team' });
    expect([res.status, res.body]).toEqual([200, { ok: true, id: web.id, name: 'site-team', was: 'web' }]);
    expect(await people.getGroup(web.id)).toEqual({ id: web.id, name: 'site-team' });
    expect(await storage.chat({ now: () => 5000 }).groupChannels.get(web.id)).toMatchObject({ id: web.id, name: 'site-team' });
    // The channel keeps a permanent line of it, by the Admin who did it.
    const lines = (await storage.chat({ now: () => 5000 }).groupChannels.page(web.id, 'admin', { limit: 50 }))!.items.flatMap((i) => (i.kind === 'line' && i.line.action === 'renamed' ? [[i.line.byName, i.line.from, i.line.to]] : []));
    expect(lines).toEqual([['Admin', 'web', 'site-team']]);
    // The Admin log names who, which group and from what to what, and never a message.
    expect(await logged()).toEqual([['group_renamed', 'Renamed the group web to site-team', 'Admin secret']]);
    expect(onGroupsChanged).toHaveBeenCalledTimes(1);
    // Each current member is told, by name and id; a revoked person is not a current member.
    expect(acts.onPerson.mock.calls.map((c) => ({ kind: c[1], who: c[2], what: c[3] })).sort((a, b) => a.who.id - b.who.id).map((c) => [c.kind, c.who, c.what])).toEqual([
      ['group_renamed', { id: jo.id, name: 'Jo' }, 'your group web to site-team'],
      ['group_renamed', { id: al.id, name: 'Al' }, 'your group web to site-team'],
    ]);
    expect(acts.onPerson.mock.calls[0]![0]).toEqual({ id: null, name: 'Admin' });
    // The old name is free at once.
    expect((await agent.post(`${A}/groups`).set(H).send({ name: 'web' })).status).toBe(201);
  });

  it('logs and tells no one when the name is the one the group already has', async () => {
    const { people, agent, acts, onGroupsChanged, logged } = await setup();
    const web = await people.createGroup('web');
    await people.createPerson('Jo', web.id);
    const res = await agent.put(`${A}/groups/${web.id}`).set(H).send({ name: 'WEB' });
    expect([res.status, res.body]).toEqual([200, { ok: true, id: web.id, name: 'web', was: 'web' }]);
    expect(await logged()).toEqual([]);
    expect(acts.onPerson).not.toHaveBeenCalled();
    expect(onGroupsChanged).not.toHaveBeenCalled();
  });

  it('tells every member of a group of more than one page of people', async () => {
    const { people, agent, acts } = await setup();
    const big = await people.createGroup('big');
    for (let i = 0; i < 103; i++) await people.createPerson(`P${i}`, big.id);
    expect((await agent.put(`${A}/groups/${big.id}`).set(H).send({ name: 'bigger' })).status).toBe(200);
    expect(acts.onPerson).toHaveBeenCalledTimes(103);
  });

  it('works without the machinery that tells people, and logs the rename all the same', async () => {
    const { people, agent, logged } = await setup(false);
    const web = await people.createGroup('web');
    await people.createPerson('Jo', web.id);
    expect((await agent.put(`${A}/groups/${web.id}`).set(H).send({ name: 'site' })).status).toBe(200);
    expect(await logged()).toEqual([['group_renamed', 'Renamed the group web to site', 'Admin secret']]);
  });

  it('refuses each reason with its own words, changes nothing, and logs and tells no one', async () => {
    const { storage, people, agent, acts, onGroupsChanged, logged } = await setup();
    const admins = (await people.administratorsGroupId())!;
    const web = await people.createGroup('web');
    await people.createGroup('api');
    await people.createPerson('Jo', web.id);
    await storage.chat({ now: () => 1 }).channels.create({ name: 'release-notes', createdBy: 'Ed', createdById: null }, 1);
    const put = async (id: number | string, body: unknown) => {
      const r = await agent.put(`${A}/groups/${id}`).set(H).send(body as object);
      return [r.status, r.body.error, r.body.code];
    };
    expect(await put(web.id, { name: 'Two Words' })).toEqual([400, expect.stringContaining('A group name is 1 to 40 lowercase letters'), 'invalid']);
    expect(await put(web.id, { name: 'general' })).toEqual([400, expect.stringContaining('is reserved'), 'invalid']);
    expect(await put(web.id, { name: 42 })).toEqual([400, expect.stringContaining('A group name is 1 to 40 lowercase letters'), 'invalid']);
    expect(await put(web.id, {})).toEqual([400, expect.stringContaining('A group name is 1 to 40 lowercase letters'), 'invalid']);
    expect(await put(web.id, { name: 'api' })).toEqual([409, 'That group already exists', 'name-taken']);
    expect(await put(web.id, { name: 'release-notes' })).toEqual([409, 'There is already a channel named release-notes.', 'name-taken']);
    expect(await put(web.id, { name: 'administrators' })).toEqual([409, 'That group already exists', 'name-taken']);
    expect(await put(admins, { name: 'bosses' })).toEqual([400, 'administrators is built in and cannot be renamed', 'invalid']);
    expect(await put(999, { name: 'ghost' })).toEqual([404, 'That group does not exist', 'not-found']);
    expect(await put('x', { name: 'ghost' })).toEqual([400, 'bad id', 'invalid']);
    expect(await people.getGroup(web.id)).toEqual({ id: web.id, name: 'web' });
    // An archived group says so, and is not "unknown".
    await people.deleteGroup(web.id, 9000, { name: 'Admin', id: null });
    expect(await put(web.id, { name: 'site' })).toEqual([409, 'That group is archived (deleted) and cannot be renamed. Unarchive it first.', 'archived']);
    expect((await logged()).filter((r) => r[0] === 'group_renamed')).toEqual([]);
    expect(acts.onPerson).not.toHaveBeenCalled();
    expect(onGroupsChanged).not.toHaveBeenCalled();
    // The header every Admin write needs.
    expect((await agent.put(`${A}/groups/${admins}`).send({ name: 'x' })).status).toBe(403);
  });

  it('is refused for a request that is not unlocked', async () => {
    const storage = openSqliteStorage(':memory:', 0);
    opened.push(storage);
    const app = express();
    app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 5000, log: () => undefined }));
    expect((await request(app).put(`${A}/groups/1`).set(H).send({ name: 'x' })).status).toBe(401);
  });
});
