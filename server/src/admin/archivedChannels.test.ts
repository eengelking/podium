// Admin > Archived channels (#1511): the list route, the unarchive route, what it refuses and with what reason, the Admin log row, and the people told.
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
  const calls = { groups: vi.fn(), notices: vi.fn(), brain: vi.fn() };
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 9000, log: () => undefined, onGroupsChanged: calls.groups, onGroupNoticesChanged: calls.notices, onBrainAccessChanged: calls.brain }));
  const agent = request.agent(app);
  await agent.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const logged = async () => (await storage.people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail, r.actor]).reverse();
  const crew = async () => {
    const g = await storage.people.createGroup('crew', 1);
    const jo = (await storage.people.createPerson('Jo', g.id, 2)).person;
    await storage.people.createPerson('Al', g.id, 3);
    return Object.assign(g, { jo });
  };
  return { storage, people: storage.people, agent, calls, logged, crew };
}

describe('GET /archived-channels', () => {
  it('lists the archived channels with their counts and never a message, searched, sorted and paged', async () => {
    const { storage, people, agent, crew } = await setup();
    const g = await crew();
    await storage.chat({ now: () => 5 }).groupChannels.post(g.id, { authorKind: 'person', authorRef: 'Jo', authorName: 'Jo', authorId: g.jo.id, text: 'private words' });
    await people.deleteGroup(g.id, 4000, { name: 'Admin', id: null });
    const res = await agent.get(`${A}/archived-channels`).query({ sort: 'at', dir: 'desc' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 1, page: 1, pageSize: expect.any(Number), rows: [{ id: g.id, name: 'crew-4000', group: 'crew', archivedAt: 4000, archivedById: null, archivedByName: 'Admin', people: 2, messages: 1, request: null }] });
    expect(JSON.stringify(res.body)).not.toContain('private words');
    expect((await agent.get(`${A}/archived-channels`).query({ q: 'CRE' })).body.total).toBe(1);
    expect((await agent.get(`${A}/archived-channels`).query({ q: 'zzz' })).body).toMatchObject({ total: 0, rows: [] });
    expect((await agent.get(`${A}/archived-channels`).query({ sort: 'bogus' })).status).toBe(400);
    expect((await agent.get(`${A}/archived-channels`).query({ dir: 'up' })).status).toBe(400);
  });

  it('is refused for a request that is not unlocked', async () => {
    const storage = openSqliteStorage(':memory:', 0);
    opened.push(storage);
    const app = express();
    app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 9000, log: () => undefined }));
    expect((await request(app).get(`${A}/archived-channels`)).status).toBe(401);
    expect((await request(app).post(`${A}/archived-channels/1/unarchive`).set(H)).status).toBe(401);
  });
});

describe('POST /archived-channels/:id/unarchive', () => {
  it('brings the group and its channel back under the same id, logs who and which channel and never text, and tells the people', async () => {
    const { storage, people, agent, calls, logged, crew } = await setup();
    const g = await crew();
    await people.deleteGroup(g.id, 4000, { name: 'Admin', id: null });
    calls.groups.mockClear();
    calls.notices.mockClear();
    calls.brain.mockClear();
    const res = await agent.post(`${A}/archived-channels/${g.id}/unarchive`).set(H);
    expect([res.status, res.body]).toEqual([200, { ok: true, id: g.id, name: 'crew' }]);
    expect(await people.getGroup(g.id)).toEqual({ id: g.id, name: 'crew' });
    expect(await storage.chat({ now: () => 9000 }).groupChannels.get(g.id)).toMatchObject({ id: g.id, name: 'crew', unarchivedAt: 9000 });
    // One row in the Admin log, with who, which channel and when, and no text.
    expect(await logged()).toEqual([['channel_unarchived', 'Unarchived the channel crew', 'Admin secret']]);
    // Open consoles read the groups again, the people regain their projects and the stored notices are sent on.
    expect(calls.groups).toHaveBeenCalledTimes(1);
    expect(calls.notices).toHaveBeenCalledTimes(1);
    expect(calls.brain).toHaveBeenCalledTimes(1);
    // The unarchive is stored as a notice to each member, and the page lists nothing now.
    const lines = (await storage.chat({ now: () => 9000 }).groupChannels.page(g.id, 'admin', { limit: 50 }))!.items.flatMap((i) => (i.kind === 'line' ? [i.line.action] : []));
    expect(lines).toEqual(['added', 'added', 'archived', 'unarchived']);
    expect((await agent.get(`${A}/archived-channels`)).body.total).toBe(0);
  });

  it('refuses while the name is used, with the reason and a code, changing and logging nothing', async () => {
    const { people, agent, calls, logged, crew } = await setup();
    const g = await crew();
    await people.deleteGroup(g.id, 4000, { name: 'Admin', id: null });
    await people.createGroup('crew', 5000);
    calls.groups.mockClear();
    const res = await agent.post(`${A}/archived-channels/${g.id}/unarchive`).set(H);
    expect([res.status, res.body]).toEqual([409, { ok: false, error: 'That group already exists', code: 'name-taken' }]);
    expect((await agent.get(`${A}/archived-channels`)).body.total).toBe(1);
    expect((await logged()).filter((r) => r[0] === 'channel_unarchived')).toEqual([]);
    expect(calls.groups).not.toHaveBeenCalled();
    expect(calls.notices).not.toHaveBeenCalled();
  });

  it('refuses a channel that is not archived, one that does not exist and a bad id, and needs the Admin header', async () => {
    const { agent, crew } = await setup();
    const g = await crew();
    const post = async (id: number | string) => {
      const r = await agent.post(`${A}/archived-channels/${id}/unarchive`).set(H);
      return [r.status, r.body.code];
    };
    expect(await post(g.id)).toEqual([404, 'not-found']);
    expect(await post(999)).toEqual([404, 'not-found']);
    expect(await post('x')).toEqual([400, 'invalid']);
    expect((await agent.post(`${A}/archived-channels/${g.id}/unarchive`)).status).toBe(403);
  });
});
