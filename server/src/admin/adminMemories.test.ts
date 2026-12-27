// Admin > Memories (#1403, SPEC 13.3, 13.8, 13.11 and 13.13, DECISIONS 82 and 83, PROJECT.md "An Admin Never Reads in Silence"): an Admin reads and deletes and never edits, and never reads in silence. These cases sign in as an
// Admin, make each read, delete and purge, and assert who is told, in the console and in `podium-reporter`, with no text anywhere in a record, a log line or a notice.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from '../fleet/fleet.js';
import { createFleetRouter } from '../fleet/routes.js';
import { Lockout } from '../fleet/lockout.js';
import { createRespondBridge } from '../fleet/respondBridge.js';
import { standIn } from '../fleet/testCertificates.js';
import { createAdminRouter } from './adminRouter.js';
import { fixtureReport } from '../fleet/testing.js';
import type { Report } from '../fleet/protocol.js';
import { BRAIN_LIMIT_RANGES, type BrainContentIn } from '../storage/brainRows.js';

const SECRET = 'admin-secret-for-the-memories';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const HA = { 'X-Podium-Admin': '1' };
const A = '/api/admin/brain';
const RESPOND = '/api/fleet/respond';
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const BODY = 'PRIVATE-BODY-WORDS: the staging password is hunter2';
const NAME = 'PRIVATE-NAME-WORDS';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const text = (name: string, type: BrainContentIn['type'] = 'feedback', over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type, name, description: `about ${name}`, body: `the body of ${name}`, tags: [], resources: [], ...over });

function report(userName: string, sid: string, token = 'x'): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: `${userName}-session`, status: 'running' };
  r.userName = userName;
  r.machine = { name: `${userName}-box`, id: `${userName}-machine-id`.slice(0, 20).padEnd(12, '0'), os: 'macOS 27.0.1' };
  void token;
  return r;
}

async function setup() {
  let clock = NOW;
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, log: () => {} }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, projects: storage.projects, brainAdmin: fleet.brainAdmin, lockout, respondBridge, now, log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed', [crew.id]);
  const kim = await people.createPerson('Kim', [crew.id]);
  const eve = await people.createPerson('Eve');
  const dana = await people.createPerson('Dana', [admins.id]);
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, kim.person.id, NOW);
  const make = (owner: number | null, name: string, over: Partial<BrainContentIn> = {}, projectId: number | null = shop.id, at = NOW) =>
    storage.brain.createMemory(owner === null ? { kind: 'project', projectId: shop.id, content: text(name, 'project', over), author: AGENT } : { kind: 'personal', ownerId: owner, projectId, content: text(name, 'feedback', over), author: AGENT }, at);
  const secret = await make(ed.person.id, NAME, { body: BODY }, shop.id, NOW + 1);
  const global = await make(ed.person.id, 'global habit', {}, null, NOW + 2);
  const shared = await make(null, 'shared deploy', { body: BODY }, shop.id, NOW + 3);
  const evens = await make(eve.person.id, 'eves own', {}, null, NOW + 4);
  const unlock = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/admin/unlock').set(HA).send({ name, token })).status).toBe(200);
    return a;
  };
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post(`${RESPOND}/sign-in`).set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const admin = { dana: await unlock('Dana', dana.token), rita: await unlock('Rita', rita.token), secret: await unlock('Admin', SECRET) };
  const as = { ed: await signIn('Ed', ed.token), kim: await signIn('Kim', kim.token), eve: await signIn('Eve', eve.token) };
  /** A reporter session of `userName`'s, and what it is shown (`adminNotices`) in the reply to its report. */
  const sessionOf = async (userName: string, token: string, sid: string): Promise<string[]> => {
    const res = await request(app).post('/api/fleet/report').set('X-Podium-Token', token).send(report(userName, sid));
    expect(res.status).toBe(200);
    return ((res.body as { adminNotices?: { text: string }[] }).adminNotices ?? []).map((n) => n.text);
  };
  const logged = async () => (await people.listLog({ page: 1, pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail] as const).reverse();
  return { app, storage, fleet, people, ed, kim, eve, dana, rita, shop, secret, global, shared, evens, admin, as, sessionOf, logged, tick: (ms: number) => (clock += ms) };
}

type World = Awaited<ReturnType<typeof setup>>;

describe("a requester's reason (#1697)", () => {
  it('is in no Admin answer, a member Admin’s included, while the project’s maintainer reads it', async () => {
    const w = await setup();
    const words = 'ED-TYPED-REASON';
    const sent = await w.storage.brain.openRequest({ action: 'remove', memoryId: w.shared.id, projectId: w.shop.id, requesterId: w.ed.person.id, requesterName: 'Ed', requestReason: words }, NOW + 10);
    await w.storage.brain.decideRequest(sent.id, 'approved', { kind: 'person', id: String(w.kim.person.id), name: 'Kim' }, NOW + 11);
    expect((await w.as.kim.get(`${RESPOND}/brain/memories/${w.shared.id}`).set(H)).body.memory).toMatchObject({ state: 'trashed', trashReason: words });
    // Rita is an Admin and a member of shop, whose read is told to nobody; Dana is not a member.
    for (const admin of [w.admin.rita, w.admin.dana]) {
      const page = await admin.get(`${A}/memories/${w.shared.id}?confirm=1`);
      expect(page.body.memory).toMatchObject({ state: 'trashed', trashedByName: 'Kim' });
      const list = await admin.get(`${A}/projects/${w.shop.id}/memories?confirm=1`);
      expect(list.status).toBe(200);
      expect(JSON.stringify([page.body, list.body])).not.toContain(words);
    }
    const purged = await w.admin.dana.post(`${A}/purge/${w.shared.id}`).set(HA).send({ reason: 'A key was pasted' });
    expect(purged.status).toBe(200);
    const tombstone = await w.admin.dana.get(`${A}/memories/${w.shared.id}`);
    expect(tombstone.body.memory).toMatchObject({ state: 'deleted', reason: 'A key was pasted' });
    expect(JSON.stringify([purged.body, tombstone.body])).not.toContain(words);
  });
});
const feed = async (w: World, who: keyof World['as']) => (await w.as[who].get(`${RESPOND}/brain/admin-reads`)).body as {
  live: { admin: string; text: string; severity: string; thread: string; startedAt: number }[];
  ended: { admin: string; text: string; severity: string; thread: string; startedAt: number }[];
  acts: { text: string; thread: string; admin: string; at: number; kind: string }[];
};
const noText = (...bodies: unknown[]): void => {
  for (const b of bodies) {
    const s = JSON.stringify(b);
    expect(s).not.toContain('PRIVATE-BODY-WORDS');
    expect(s).not.toContain('hunter2');
  }
};

describe('the settings', () => {
  it('reads the flag, the weight amounts and the limits, and changes the amounts with an Admin log line', async () => {
    const w = await setup();
    const got = await w.admin.dana.get(`${A}/settings`);
    expect(got.body).toMatchObject({ ok: true, on: false, weights: { use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 }, limits: { body: 10_000, trashDays: 30 } });
    const put = await w.admin.dana.put(`${A}/settings`).set(HA).send({ weights: { up: 5 } });
    expect(put.body).toMatchObject({ ok: true, weights: { up: 5 } });
    expect((await w.admin.dana.put(`${A}/settings`).set(HA).send({ weights: { up: 99 } })).status).toBe(400);
    expect((await w.admin.dana.put(`${A}/settings`).set(HA).send({})).body).toMatchObject({ code: 'invalid' });
    expect((await w.logged()).map((l) => l[0])).toContain('brain_weights_changed');
  });

  it('changes the limits, checks each, logs the change like the weights, and the next write and the trash window use them (#1584)', async () => {
    const w = await setup();
    // Both answers carry the range of each of the twelve limits, from the store's own list (#1584).
    const ranges = Object.fromEntries(Object.entries(BRAIN_LIMIT_RANGES).map(([k, r]) => [k, { min: 1, max: r.max }]));
    expect(Object.keys(ranges)).toHaveLength(13);
    expect((await w.admin.dana.get(`${A}/settings`)).body.ranges).toEqual(ranges);
    const put = await w.admin.dana.put(`${A}/settings`).set(HA).send({ limits: { body: 20_000, trashDays: 7 } });
    expect(put.body.ranges).toEqual(ranges);
    expect(put.body.ranges.body).toEqual({ min: 1, max: 100_000 });
    expect(put.body).toMatchObject({ ok: true, limits: { body: 20_000, trashDays: 7, perPerson: 5_000 }, weights: { up: 3 } });
    expect((await w.admin.dana.get(`${A}/settings`)).body.limits).toMatchObject({ body: 20_000, trashDays: 7 });
    expect((await w.logged()).filter((l) => l[0] === 'brain_limits_changed')).toEqual([['brain_limits_changed', 'Brain limits changed: body 10000 to 20000, trashDays 30 to 7']]);
    // A save over the old default is kept now, and the window of a delete is the saved one.
    const big = await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: text('big', 'feedback', { body: 'x'.repeat(15_000) }), author: AGENT }, NOW + 5);
    expect(big.state).toBe('active');
    const gone = await w.admin.dana.delete(`${A}/memories/${big.id}`).set(HA).send({ reason: 'Too big.' });
    expect(gone.body).toMatchObject({ ok: true, endsAt: NOW + 7 * 86_400_000 });
    // Both at once change both, and the amounts and the limits are each refused with nothing saved.
    expect((await w.admin.dana.put(`${A}/settings`).set(HA).send({ weights: { up: 4 }, limits: { name: 200 } })).body).toMatchObject({ ok: true, weights: { up: 4 }, limits: { name: 200 } });
    for (const bad of [{ limits: {} }, { limits: [] }, { limits: 5 }, { limits: { nope: 1 } }, { limits: { body: 0 } }, { limits: { body: 'a lot' } }, { limits: { trashDays: 99_999 } }, { weights: { up: 9 }, limits: { body: 0 } }, { weights: 5 }, {}]) {
      expect((await w.admin.dana.put(`${A}/settings`).set(HA).send(bad)).body).toMatchObject({ ok: false, code: 'invalid' });
    }
    expect((await w.admin.dana.get(`${A}/settings`)).body).toMatchObject({ weights: { up: 4 }, limits: { body: 20_000, name: 200 } });
    expect((await w.logged()).filter((l) => l[0] === 'brain_limits_changed')).toHaveLength(2);
  });
});

describe('the people, with counts only', () => {
  it('reads the counts of a whole page of people, or of every person to sort by a count, in one store call (#1584)', async () => {
    const w = await setup();
    const counts = vi.spyOn(w.storage.brain, 'personMemoryCounts');
    const list = vi.spyOn(w.storage.brain, 'listMemories');
    const byName = await w.admin.dana.get(`${A}/people?pageSize=100`);
    expect(byName.body.rows.length).toBeGreaterThan(3);
    expect(counts).toHaveBeenCalledTimes(1);
    expect(counts.mock.calls[0]![0]).toEqual(expect.arrayContaining(byName.body.rows.map((r: { id: number }) => r.id)));
    const byCount = await w.admin.dana.get(`${A}/people?sort=trashed&dir=desc`);
    expect(byCount.body.rows.length).toBe(byName.body.rows.length);
    expect(counts).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
  });

  it('counts the memories and those in Recently deleted of each person, and names no memory', async () => {
    const w = await setup();
    await w.storage.brain.trashMemory(w.global.id, { kind: 'person', id: '1', name: 'Ed' }, NOW + 9);
    const res = await w.admin.dana.get(`${A}/people?q=e`);
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Ed', memories: 1, trashed: 1 }), expect.objectContaining({ name: 'Eve', memories: 1, trashed: 0 })]));
    expect(JSON.stringify(res.body)).not.toContain(NAME);
    const byCount = await w.admin.dana.get(`${A}/people?sort=memories&dir=desc`);
    expect(byCount.body.rows[0]).toMatchObject({ memories: 1 });
    expect(byCount.body).toMatchObject({ sort: 'memories', dir: 'desc' });
    expect((await w.admin.dana.get(`${A}/people?sort=weight`)).status).toBe(400);
    expect((await w.admin.dana.get(`${A}/people?dir=up`)).status).toBe(400);
    expect((await request(w.app).get(`${A}/people`)).status).toBe(401);
    expect((await w.admin.secret.get(`${A}/people`)).status).toBe(200);
  });
});

describe("an Admin's read of a person's memories", () => {
  it('tells a person, in the console and in their reporter session, when an Admin lists their memories, and records it before answering', async () => {
    const w = await setup();
    expect((await w.sessionOf('Ed', w.ed.token, 'sess-ed')).filter((t) => t.includes('reading your memories'))).toEqual([]);
    const url = `${A}/people/${w.ed.person.id}/memories`;
    // A confirmation first, naming who will be told and what they will see, and nothing is recorded or listed.
    const ask = await w.admin.dana.get(url);
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({ ok: false, code: 'confirm', confirm: { who: { names: ['Ed'], more: 0 }, sessions: 1, noSession: false, console: 'Dana (an Admin) is reading your memories.' } });
    expect(JSON.stringify(ask.body)).not.toContain(NAME);
    expect(await w.fleet.chat.adminReads.recordsUnder('pmr:')).toEqual([]);
    expect(await feed(w, 'ed')).toMatchObject({ live: [], ended: [], acts: [] });
    const got = await w.admin.dana.get(`${url}?confirm=1`);
    expect(got.status).toBe(200);
    expect(got.headers['cache-control']).toBe('no-store');
    expect(got.body).toMatchObject({ ok: true, person: { id: w.ed.person.id, name: 'Ed' }, total: 2, page: 1, sort: 'changed', dir: 'desc', counts: { memories: 2, trashed: 0 } });
    // The list names and describes each memory and carries no body, weight or use.
    expect(got.body.rows.map((r: { name: string }) => r.name)).toEqual(['global habit', NAME]);
    expect(Object.keys(got.body.rows[0]).sort()).toEqual(['createdAt', 'description', 'id', 'name', 'project', 'state', 'tags', 'type', 'updatedAt', 'checkedAt'].sort());
    noText(got.body);
    // Recorded, with the Admin's name, and the person is told in the console (Critical while it is live) and in their reporter session.
    const mine = await feed(w, 'ed');
    expect(mine.live).toEqual([expect.objectContaining({ admin: 'Dana', severity: 'critical', text: 'Dana (an Admin) is reading your memories.', thread: `pmr:${w.ed.person.id}` })]);
    expect(await w.sessionOf('Ed', w.ed.token, 'sess-ed')).toContain('Dana (an Admin) is reading your memories.');
    expect((await feed(w, 'kim')).live).toEqual([]);
    // The Admin log has who and whose, once for the reading session, and never a name, a description or text.
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toEqual([['memory_read', 'Dana read Ed’s memory list']]);
    await w.admin.dana.get(`${url}?confirm=1&page=1&pageSize=25`);
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toHaveLength(1);
    // It ends 30 seconds after the last read, then it is an Info line the person may close.
    w.tick(31_000);
    const after = await feed(w, 'ed');
    expect(after.live).toEqual([]);
    expect(after.ended).toEqual([expect.objectContaining({ admin: 'Dana', severity: 'info', text: 'Dana (an Admin) read your memories.' })]);
    const seen = { thread: after.ended[0]!.thread, admin: 'Dana', startedAt: after.ended[0]!.startedAt };
    expect((await w.as.ed.post(`${RESPOND}/brain/admin-reads/seen`).set(H).send(seen)).body).toEqual({ ok: true });
    expect((await w.as.ed.post(`${RESPOND}/brain/admin-reads/seen`).set(H).send(seen)).status).toBe(404);
    expect((await w.as.kim.post(`${RESPOND}/brain/admin-reads/seen`).set(H).send(seen)).status).toBe(404);
    expect((await w.as.ed.post(`${RESPOND}/brain/admin-reads/seen`).set(H).send({ thread: 1 })).body).toMatchObject({ code: 'bad-read' });
    expect((await feed(w, 'ed')).ended).toEqual([]);
  });

  it("is owed to a person with no live session, and is not told for the Admin's own memories", async () => {
    const w = await setup();
    const url = `${A}/people/${w.eve.person.id}/memories`;
    const ask = await w.admin.dana.get(url);
    expect(ask.body.confirm).toMatchObject({ sessions: 0, noSession: true });
    expect((await w.admin.dana.get(`${url}?confirm=1`)).status).toBe(200);
    expect((await feed(w, 'eve')).live).toEqual([expect.objectContaining({ admin: 'Dana' })]);
    w.tick(60_000);
    // Her first session after it still hears of it, from the record, and her console keeps the line until she closes it.
    expect(await w.sessionOf('Eve', w.eve.token, 'sess-eve')).toContain('Dana (an Admin) is reading your memories.');
    expect((await feed(w, 'eve')).ended).toHaveLength(1);
    // An Admin who is the person reads their own with no confirmation and no notice.
    const own = await w.admin.rita.get(`${A}/people/${w.rita.person.id}/memories`);
    expect(own.status).toBe(200);
    expect(await w.fleet.chat.adminReads.recordsUnder('pmr:')).toHaveLength(1);
  });

  it('keeps an open read live while the Admin pings it, and a ping makes no new record', async () => {
    const w = await setup();
    const url = `${A}/people/${w.ed.person.id}/memories`;
    await w.admin.dana.get(`${url}?confirm=1`);
    w.tick(20_000);
    expect((await w.admin.dana.post(`${A}/people/${w.ed.person.id}/reading`).set(HA).send({})).body).toEqual({ ok: true });
    w.tick(20_000);
    expect((await feed(w, 'ed')).live).toHaveLength(1);
    w.tick(60_000);
    expect((await feed(w, 'ed')).live).toEqual([]);
    expect(await w.fleet.chat.adminReads.recordsUnder('pmr:')).toHaveLength(1);
    expect((await w.admin.dana.post(`${A}/people/${w.kim.person.id}/reading`).set(HA).send({})).status).toBe(200);
    expect(await w.fleet.chat.adminReads.recordsUnder('pmr:')).toHaveLength(1);
    expect((await w.admin.dana.post(`${A}/people/999/reading`).set(HA).send({})).status).toBe(404);
  });

  it('sorts a person list by a date or by state only, and has no search or filter', async () => {
    const w = await setup();
    const url = `${A}/people/${w.ed.person.id}/memories`;
    await w.storage.brain.trashMemory(w.secret.id, { kind: 'person', id: '1', name: 'Ed' }, NOW + 9);
    const names = async (q: string) => ((await w.admin.dana.get(`${url}?confirm=1&${q}`)).body.rows as { name: string; state: string }[]).map((r) => r.name);
    expect(await names('sort=created&dir=asc')).toEqual([NAME, 'global habit']);
    expect(await names('sort=created&dir=desc')).toEqual(['global habit', NAME]);
    // State: the live memories first when ascending, and Recently deleted first when descending.
    expect(await names('sort=state&dir=asc')).toEqual(['global habit', NAME]);
    expect(await names('sort=state&dir=desc')).toEqual([NAME, 'global habit']);
    const page2 = await w.admin.dana.get(`${url}?confirm=1&sort=created&dir=asc&pageSize=1&page=2`);
    expect(page2.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(page2.body.rows.map((r: { name: string }) => r.name)).toEqual(['global habit']);
    for (const f of ['q=x', 'tag=x', 'type=user', 'kind=personal', 'project=1', 'search=x']) {
      const bad = await w.admin.dana.get(`${url}?confirm=1&${f}`);
      expect([bad.status, bad.body.code]).toEqual([400, 'invalid']);
    }
    for (const s of ['weight', 'used', 'name']) expect((await w.admin.dana.get(`${url}?confirm=1&sort=${s}`)).status).toBe(400);
    expect((await w.admin.dana.get(`${url}?confirm=1&dir=up`)).status).toBe(400);
    expect((await w.admin.dana.get(`${A}/people/999/memories?confirm=1`)).status).toBe(404);
    expect((await w.admin.secret.get(`${url}?confirm=1`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    expect((await request(w.app).get(`${url}?confirm=1`)).status).toBe(401);
  });

  it('tells a person again when an Admin opens another of their memories in the same reading, and not when the same one is opened again (#1458)', async () => {
    const w = await setup();
    const other = await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: text('second of mine', 'feedback'), author: AGENT }, NOW + 5);
    const open = (id: string) => w.admin.dana.get(`${A}/memories/${id}?confirm=1`).expect(200);
    const records = () => w.fleet.chat.adminReads.list(`pmr:${w.ed.person.id}`);
    await open(w.secret.id);
    await open(w.secret.id);
    expect(await records()).toHaveLength(1);
    await open(other.id);
    expect(await records()).toHaveLength(2);
    await open(w.secret.id);
    await open(other.id);
    expect(await records()).toHaveLength(2);
    expect((await w.sessionOf('Ed', w.ed.token, 'sess-ed')).filter((t) => t.includes('reading your memories'))).toHaveLength(2);
    // Both records are live, and the console names the Admin once.
    expect((await feed(w, 'ed')).live).toHaveLength(1);
  });

  it('tells again when an Admin comes back to a list of memories that holds something newer, and not for the same list (#1458)', async () => {
    const w = await setup();
    const person = () => w.admin.dana.get(`${A}/people/${w.ed.person.id}/memories?confirm=1`).expect(200);
    const project = () => w.admin.dana.get(`${A}/projects/${w.shop.id}/memories?confirm=1`).expect(200);
    const records = async () => [(await w.fleet.chat.adminReads.list(`pmr:${w.ed.person.id}`)).length, (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:mem`)).length];
    await person();
    await project();
    w.tick(5 * 60_000);
    await person();
    await project();
    expect(await records()).toEqual([1, 1]);
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: text('newer of mine', 'feedback'), author: AGENT }, NOW + 1000);
    await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('newer of ours'), author: AGENT }, NOW + 1000);
    w.tick(5 * 60_000);
    await person();
    await project();
    expect(await records()).toEqual([2, 2]);
  });

  it('tells again when a memory the Admin opened, or searched for, was edited since (#1458)', async () => {
    const w = await setup();
    await w.fleet.brainSearch.start();
    const open = (id: string) => w.admin.dana.get(`${A}/memories/${id}?confirm=1`).expect(200);
    const search = () => w.admin.dana.get(`${A}/projects/${w.shop.id}/memories?q=deploy&confirm=1`).expect(200);
    const records = async () => [
      (await w.fleet.chat.adminReads.list(`pmr:${w.ed.person.id}`)).length,
      (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:mem`)).length,
      (await w.fleet.chat.core.store.adminReads.under(`pm:${w.shop.id}:q:`)).length,
    ];
    const all = async () => {
      await open(w.secret.id);
      await open(w.shared.id);
      await search();
    };
    await all();
    const first = await records();
    w.tick(1000);
    for (const m of [w.secret, w.shared]) await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('shared deploy', 'feedback', { body: 'edited words' }), author: AGENT }, NOW + 1000);
    w.tick(5 * 60_000);
    await all();
    const second = await records();
    expect(second).toEqual(first.map((n) => n + 1));
    w.tick(5 * 60_000);
    await all();
    expect(await records()).toEqual(second);
  });

  it('tells the maintainers again for another memory’s text or log, and not for the same one (#1458)', async () => {
    const w = await setup();
    const other = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('release train'), author: AGENT }, NOW + 5);
    const records = async (what: string) => (await w.fleet.chat.adminReads.list(`pm:${w.shop.id}:${what}`)).length;
    for (const [path, what] of [['', 'mem'], ['/log', 'mlog']] as const) {
      const open = (id: string) => w.admin.dana.get(`${A}/memories/${id}${path}?confirm=1`).expect(200);
      await open(w.shared.id);
      await open(w.shared.id);
      expect(await records(what)).toBe(1);
      await open(other.id);
      expect(await records(what)).toBe(2);
    }
  });

  it('tells a person when an Admin opens one of their memories, and the maintainers when an Admin who is not a member opens a project memory', async () => {
    const w = await setup();
    // A person's own memory: a confirmation, then the text, with the person told and the touch in the person's own log.
    const own = `${A}/memories/${w.secret.id}`;
    expect((await w.admin.dana.get(own)).body).toMatchObject({ code: 'confirm' });
    const opened = await w.admin.dana.get(`${own}?confirm=1`);
    expect(opened.status).toBe(200);
    expect(opened.body.memory).toMatchObject({ id: w.secret.id, kind: 'personal', person: { id: w.ed.person.id, name: 'Ed' }, name: NAME, body: BODY });
    expect(opened.body.memory.weight).toBeUndefined();
    expect((await feed(w, 'ed')).live).toEqual([expect.objectContaining({ admin: 'Dana', text: 'Dana (an Admin) is reading your memories.' })]);
    expect(await w.sessionOf('Ed', w.ed.token, 'sess-ed')).toContain('Dana (an Admin) is reading your memories.');
    await w.fleet.memoryLog.flush();
    const log = await w.storage.brain.personLog(w.ed.person.id);
    expect(log.rows.map((e) => [e.act, e.personId])).toContainEqual(['open', w.dana.person.id]);
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toEqual([['memory_read', 'Dana opened a memory of Ed’s']]);
    // A project memory, Admin not a member: confirmed first, then the maintainers are told (Kim, who is one), and Ed, who is only a member, is not.
    const shared = `${A}/memories/${w.shared.id}`;
    const ask = await w.admin.dana.get(shared);
    expect(ask.body).toMatchObject({ code: 'confirm', confirm: { who: { names: expect.arrayContaining(['Kim']) }, empty: false } });
    const read = await w.admin.dana.get(`${shared}?confirm=1`);
    expect(read.body.memory).toMatchObject({ kind: 'project', project: { id: w.shop.id, name: 'shop' }, body: BODY });
    expect(read.body.memory.weight).toBeUndefined();
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toEqual([expect.objectContaining({ admin: 'Dana', project: 'shop' })]);
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    expect((await w.logged()).map((l) => l[0])).toContain('project_memory_read');
    // An Admin who is a member is a maintainer: no confirmation, no one told, a line in the Admin log, and the weight.
    const member = await w.admin.rita.get(shared);
    expect(member.status).toBe(200);
    expect(member.body.memory.weight).toEqual(expect.any(Number));
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toHaveLength(1);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_read').map((l) => l[1])).toContainEqual('Rita read shop’s memories, as a maintainer');
    // The versions are there with no text, a tombstone is a page with no text, and an id that is none is not found.
    expect(read.body.versions).toEqual([expect.objectContaining({ current: true })]);
    expect((await w.admin.dana.get(`${A}/memories/not-an-id`)).status).toBe(404);
    expect((await w.admin.dana.get(`${A}/memories/${'a'.repeat(32)}`)).status).toBe(404);
    expect((await w.admin.secret.get(`${own}?confirm=1`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
  });

  it('lists a project\'s memories and log after a confirmation for an Admin who is not a member, and as a maintainer for one who is', async () => {
    const w = await setup();
    const url = `${A}/projects/${w.shop.id}/memories`;
    expect((await w.admin.dana.get(url)).body).toMatchObject({ code: 'confirm' });
    const got = await w.admin.dana.get(`${url}?confirm=1`);
    expect(got.body).toMatchObject({ ok: true, project: { name: 'shop' }, total: 1, member: false });
    expect(got.body.rows[0]).toMatchObject({ name: 'shared deploy' });
    expect(got.body.rows[0].weight).toBeUndefined();
    expect(got.body.rows[0].body).toBeUndefined();
    expect((await w.admin.dana.get(`${url}?confirm=1&sort=weight`)).status).toBe(400);
    expect((await w.admin.dana.get(`${url}?confirm=1&type=nope`)).status).toBe(400);
    expect((await w.admin.dana.get(`${url}?confirm=1&tag=${'x'.repeat(61)}`)).status).toBe(400);
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toHaveLength(1);
    const member = await w.admin.rita.get(`${url}?sort=weight`);
    expect(member.body).toMatchObject({ member: true, total: 1 });
    expect(member.body.rows[0].weight).toEqual(expect.any(Number));
    // The log: confirmed first, then the maintainers are told; never any text.
    const logUrl = `${A}/projects/${w.shop.id}/log`;
    expect((await w.admin.dana.get(logUrl)).body).toMatchObject({ code: 'confirm' });
    const log = await w.admin.dana.get(`${logUrl}?confirm=1`);
    expect(log.body).toMatchObject({ ok: true });
    noText(log.body);
    await w.admin.dana.get(`${A}/memories/${w.shared.id}?confirm=1`);
    const memLog = await w.admin.dana.get(`${A}/memories/${w.shared.id}/log?confirm=1`);
    expect(memLog.status).toBe(200);
    expect(memLog.body.entries.length).toBeGreaterThan(0);
    // The names and request words the log keeps (#1680) are not given here.
    for (const body of [log.body, memLog.body]) for (const key of ['memoryName', 'request', 'requestId', 'version']) for (const e of body.entries) expect(e).not.toHaveProperty(key);
    // A person's own memory has no log here, and a project that is none is not found.
    expect((await w.admin.dana.get(`${A}/memories/${w.secret.id}/log?confirm=1`)).status).toBe(404);
    expect((await w.admin.dana.get(`${A}/projects/999/memories?confirm=1`)).status).toBe(404);
    expect((await w.admin.dana.get(`${A}/projects/x/log`)).status).toBe(404);
    // The ping names what is open.
    expect((await w.admin.dana.post(`${A}/projects/${w.shop.id}/reading`).set(HA).send({ what: 'memories' })).body).toEqual({ ok: true });
    expect((await w.admin.dana.post(`${A}/projects/${w.shop.id}/reading`).set(HA).send({})).body).toEqual({ ok: true });
    expect((await w.admin.dana.post(`${A}/projects/${w.shop.id}/reading`).set(HA).send({ what: 'nope' })).status).toBe(400);
  });
});

describe("an Admin's search of a project's memories (#1587)", () => {
  /** A project that holds a memory a search finds by its description and its tag, over the one 'shared deploy' (whose body holds words no Admin reads). */
  const searchable = async () => {
    const w = await setup();
    await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('release train', 'project', { description: 'how deploys ship', tags: ['ops'] }), author: AGENT }, NOW + 5);
    await w.fleet.brainSearch.start();
    return w;
  };
  const url = (w: World) => `${A}/projects/${w.shop.id}/memories`;
  const names = (body: { rows: { name: string }[] }): string[] => body.rows.map((r) => r.name).sort((a, b) => a.localeCompare(b));

  it('tells the maintainers what an Admin who is not a member searched a project for, and logs it for a member', async () => {
    const w = await searchable();
    // A non-member Admin: the confirmation first, and nothing is told, searched or logged before it.
    expect((await w.admin.dana.get(`${url(w)}?q=deploy`)).body).toMatchObject({ code: 'confirm' });
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toEqual([]);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_read')).toEqual([]);
    // Then the search finds a memory by a word in its name, description or tag, ranked by the index, with no body, and never a person's own memory.
    const got = await w.admin.dana.get(`${url(w)}?q=deploy&confirm=1`);
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ ok: true, sort: 'relevance', member: false, search: { q: 'deploy', more: false }, told: { names: ['Kim', 'Rita'] } });
    expect(names(got.body)).toEqual(['release train', 'shared deploy']);
    expect(got.body.rows[0].weight).toBeUndefined();
    noText(got.body);
    expect(JSON.stringify(got.body)).not.toContain(NAME);
    expect(names((await w.admin.dana.get(`${url(w)}?q=%23ops&confirm=1`)).body)).toEqual(['release train']);
    // A word only the body holds finds nothing: an Admin does not read the text.
    expect((await w.admin.dana.get(`${url(w)}?q=hunter2&confirm=1`)).body).toMatchObject({ total: 0, rows: [] });
    // The maintainers are told what was searched for, in the console and in their reporter session; a member who is not one is not.
    const kim = (await w.fleet.projectReads.readsOf(w.kim.person.id)).live.map((r) => r.text);
    expect(kim).toContain('Dana (an Admin, not a member) is searching shop’s memories for “deploy”.');
    expect(kim).toContain('Dana (an Admin, not a member) is searching shop’s memories for “#ops”.');
    expect(await w.sessionOf('Kim', w.kim.token, 'sess-kim')).toContain('Dana (an Admin, not a member) is searching shop’s memories for “deploy”.');
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    expect(JSON.stringify(await feed(w, 'ed'))).not.toContain('deploy”');
    expect((await w.sessionOf('Ed', w.ed.token, 'sess-ed')).join(' ')).not.toContain('deploy”');
    // The Admin log holds the words, once for each search.
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_search').map((l) => l[1])).toEqual([
      'Dana searched shop’s memories for “deploy”, not being a member',
      'Dana searched shop’s memories for “#ops”, not being a member',
      'Dana searched shop’s memories for “hunter2”, not being a member',
    ]);
    // The project's memory log holds who, the project, when, how many and the words, and no person's own log holds them.
    await w.fleet.memoryLog.flush();
    const rows = (await w.storage.brain.projectLog(w.shop.id)).rows.filter((e) => e.act === 'search');
    expect(rows.map((e) => [e.query, e.loaded?.length, e.ownerId, e.personId, e.projectId]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ['#ops', 1, null, w.dana.person.id, w.shop.id], ['deploy', 2, null, w.dana.person.id, w.shop.id], ['hunter2', 0, null, w.dana.person.id, w.shop.id],
    ]);
    expect((await w.storage.brain.personLog(w.dana.person.id)).rows.filter((e) => e.query !== undefined)).toEqual([]);
    // A member Admin acts as a maintainer: no confirmation, no notice, the same lines with the words and the weight.
    const before = (await w.fleet.projectReads.readsOf(w.kim.person.id)).live.length;
    const member = await w.admin.rita.get(`${url(w)}?q=deploy`);
    expect(member.body).toMatchObject({ ok: true, member: true, total: 2 });
    expect(member.body.rows[0].weight).toEqual(expect.any(Number));
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toHaveLength(before);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_search').map((l) => l[1])).toContain('Rita searched shop’s memories for “deploy”, as a maintainer');
    // The words are in the project's log for a maintainer and an Admin who is a member, and an Admin who is not one sees that a search was made and not what for.
    const logUrl = `${A}/projects/${w.shop.id}/log`;
    const asMember = (await w.admin.rita.get(logUrl)).body as { entries: { act: string; query?: string }[] };
    expect(asMember.entries.filter((e) => e.act === 'search').map((e) => e.query).sort((a, b) => String(a).localeCompare(String(b)))).toEqual(['#ops', 'deploy', 'deploy', 'hunter2']);
    const outsider = (await w.admin.dana.get(`${logUrl}?confirm=1`)).body as { entries: { act: string; query?: string }[] };
    expect(outsider.entries.filter((e) => e.act === 'search')).toHaveLength(4);
    expect(JSON.stringify(outsider)).not.toContain('hunter2');
    expect(outsider.entries.every((e) => e.query === undefined)).toBe(true);
    // The record every Admin reads says that a search was made and by whom, and not what for; the Admin log shows the words to the Admin who searched and not to another.
    const record = JSON.stringify((await w.admin.rita.get(`${A}/record`)).body);
    expect(record).toContain('Dana (an Admin, not a member) searched shop’s memories"');
    expect(record).not.toContain('deploy”');
    const logOf = async (a: keyof World['admin']) => ((await w.admin[a].get('/api/admin/log?pageSize=100')).body.rows as { kind: string; detail: string }[]).filter((r) => r.kind === 'project_memory_search').map((r) => r.detail);
    expect(await logOf('dana')).toContain('Dana searched shop’s memories for “deploy”, not being a member');
    const others = await logOf('rita');
    expect(others).toContain('Dana searched shop’s memories, not being a member');
    expect(others).toContain('Rita searched shop’s memories for “deploy”, as a maintainer');
    expect(others.join(' ')).not.toContain('Dana searched shop’s memories for');
  });

  it('finds a tag typed in capitals, because a memory keeps its tags in lower case', async () => {
    const w = await searchable();
    expect(names((await w.admin.dana.get(`${url(w)}?q=%23OPS&confirm=1`)).body)).toEqual(['release train']);
  });

  it('refuses the admin secret, words that look like a secret, long words and a control character, before anything is told or logged', async () => {
    const w = await searchable();
    expect((await w.admin.secret.get(`${url(w)}?q=deploy&confirm=1`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    const key = encodeURIComponent(`AKIA${'Q3EGWXLZ7P2NRTVB'}`);
    expect((await w.admin.dana.get(`${url(w)}?q=${key}&confirm=1`)).body).toMatchObject({ code: 'secret-found' });
    expect((await w.admin.dana.get(`${url(w)}?q=${'a'.repeat(101)}&confirm=1`)).status).toBe(400);
    expect((await w.admin.dana.get(`${url(w)}?q=a%01b&confirm=1`)).status).toBe(400);
    expect((await w.admin.dana.get(`${url(w)}?q=%23a%20%23b%20%23c%20%23d%20%23e%20%23f&confirm=1`)).status).toBe(400);
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toEqual([]);
    expect((await w.logged()).filter((l) => l[0].startsWith('project_memory_'))).toEqual([]);
    await w.fleet.memoryLog.flush();
    expect((await w.storage.brain.projectLog(w.shop.id)).rows.filter((e) => e.act === 'search')).toEqual([]);
    // Blank words are no search at all: the list, as it was.
    expect((await w.admin.dana.get(`${url(w)}?q=%20%20&confirm=1`)).body).toMatchObject({ sort: 'changed' });
  });
});

describe('a project with no maintainer', () => {
  it('tells its members and the other Admins, and says so in the confirmation, the Admin log and the record', async () => {
    const w = await setup();
    // Rita is an Admin who is a member of the crew, so she is a maintainer wherever the crew is; the project here is of a group of two with no Admin in it.
    const small = await w.people.createGroup('Small');
    const zed = await w.people.createPerson('Zed', [small.id]);
    await w.people.createPerson('Zoe', [small.id]);
    const quiet = await w.storage.projects.create('quiet', NOW);
    await w.storage.projects.assignGroup(quiet.id, small.id, NOW);
    const url = `${A}/projects/${quiet.id}/memories`;
    const ask = await w.admin.dana.get(url);
    expect(ask.body).toMatchObject({ code: 'confirm', confirm: { empty: true, who: { names: expect.arrayContaining(['Zed', 'Zoe', 'Rita']) } } });
    expect((await w.admin.dana.get(`${url}?confirm=1`)).status).toBe(200);
    expect((await w.fleet.projectReads.readsOf(zed.person.id)).live).toHaveLength(1);
    expect((await w.fleet.projectReads.readsOf(w.rita.person.id)).live).toHaveLength(1);
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    expect((await w.fleet.projectReads.readsOf(w.dana.person.id)).live).toEqual([]);
    expect((await w.logged()).find((l) => l[0] === 'project_memory_read')![1]).toContain('it has no maintainer, so its members and the other Admins are told');
  });
});

describe("an Admin's delete and purge", () => {
  it("trashes a person's memory with a reason, and tells the person in the console and in their reporter session", async () => {
    const w = await setup();
    await w.sessionOf('Ed', w.ed.token, 'sess-ed');
    const url = `${A}/memories/${w.secret.id}`;
    expect((await w.admin.dana.delete(url).set(HA).send({})).body).toMatchObject({ code: 'invalid' });
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789AAAA' })).body).toMatchObject({ code: 'secret-found' });
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: 'x'.repeat(301) })).status).toBe(400);
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: 'bad\u0001reason' })).status).toBe(400);
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: 12 })).status).toBe(400);
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: '   ' })).status).toBe(400);
    expect((await w.storage.brain.memoryHeader(w.secret.id))!.state).toBe('active');
    const gone = await w.admin.dana.delete(url).set(HA).send({ reason: 'Held a password hint.' });
    expect(gone.body).toMatchObject({ ok: true, id: w.secret.id, trashedAt: NOW, endsAt: NOW + 30 * 86_400_000, told: 1, sessions: 1, asMaintainer: false });
    const header = (await w.storage.brain.memoryHeader(w.secret.id))!;
    expect([header.state, header.trashedByName]).toEqual(['trashed', 'Dana']);
    // The typed reason is on the memory (#1584): the owner sees it in Recently deleted and on the memory's page, the Admin on the page and in the person's list, and it is words and never a memory's text.
    expect(header.trashReason).toBe('Held a password hint.');
    const ownersTrash = await w.as.ed.get(`${RESPOND}/brain/trash`).set(H);
    expect(ownersTrash.body.rows).toEqual([expect.objectContaining({ id: w.secret.id, trashedByName: 'Dana', trashReason: 'Held a password hint.' })]);
    expect((await w.as.ed.get(`${RESPOND}/brain/memories/${w.secret.id}`).set(H)).body.memory).toMatchObject({ state: 'trashed', trashReason: 'Held a password hint.' });
    expect((await w.admin.dana.get(`${A}/memories/${w.secret.id}?confirm=1`)).body.memory).toMatchObject({ state: 'trashed', trashReason: 'Held a password hint.' });
    expect((await w.admin.dana.get(`${A}/people/${w.ed.person.id}/memories?confirm=1`)).body.rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: w.secret.id, trashReason: 'Held a password hint.' })]));
    const words = 'Dana (an Admin) deleted one of your memories. Reason: Held a password hint.';
    expect((await feed(w, 'ed')).acts).toEqual([expect.objectContaining({ admin: 'Dana', kind: 'memory_deleted', text: words, at: NOW, thread: `mact:${w.ed.person.id}` })]);
    expect(await w.sessionOf('Ed', w.ed.token, 'sess-ed')).toContain(words);
    expect((await w.logged()).filter((l) => l[0] === 'memory_deleted')).toEqual([['memory_deleted', 'Dana deleted a memory of Ed’s. Reason: Held a password hint.']]);
    noText(await feed(w, 'ed'), await w.logged());
    // Deleting it again changes nothing, and a tombstone and an id that is none are not found.
    expect((await w.admin.dana.delete(url).set(HA).send({ reason: 'again' })).body).toMatchObject({ code: 'trashed' });
    // The person closes the notice.
    expect((await w.as.ed.post(`${RESPOND}/brain/admin-reads/seen`).set(H).send({ thread: `mact:${w.ed.person.id}`, admin: 'Dana', startedAt: NOW })).body).toEqual({ ok: true });
    expect((await feed(w, 'ed')).acts).toEqual([]);
    // The owner restores it, as they can any memory of theirs in the trash.
    expect((await w.as.ed.post(`${RESPOND}/brain/memories/${w.secret.id}/restore`).set(H)).body).toMatchObject({ ok: true, state: 'active' });
    expect((await w.storage.brain.memoryHeader(w.secret.id))!.trashReason).toBeNull();
    expect((await w.admin.dana.delete(`${A}/memories/not-an-id`).set(HA).send({ reason: 'x' })).status).toBe(404);
  });

  it("tells the maintainers when an Admin who is not a member deletes a project memory, and no one when the Admin is a member", async () => {
    const w = await setup();
    const url = `${A}/memories/${w.shared.id}`;
    expect((await w.admin.dana.delete(url).set(HA).send({})).body).toMatchObject({ code: 'invalid' });
    const gone = await w.admin.dana.delete(url).set(HA).send({ reason: 'Held a password.' });
    expect(gone.body).toMatchObject({ ok: true, asMaintainer: false });
    expect(gone.body.told).toBeGreaterThanOrEqual(1);
    const words = 'Dana (an Admin) deleted a memory of shop, not being a member. Reason: Held a password.';
    expect((await feed(w, 'kim')).acts).toEqual([expect.objectContaining({ text: words })]);
    expect((await feed(w, 'ed')).acts).toEqual([]);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_deleted').map((l) => l[1])).toEqual(['Dana deleted a memory of shop’s, not being a member. Reason: Held a password.']);
    // A member is a maintainer: no reason is asked for, no one is told, and the Admin log says so.
    const second = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('second'), author: AGENT }, NOW + 20);
    const mine = await w.admin.rita.delete(`${A}/memories/${second.id}`).set(HA).send({});
    expect(mine.body).toMatchObject({ ok: true, told: 0, asMaintainer: true });
    expect((await feed(w, 'kim')).acts).toHaveLength(1);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_deleted').map((l) => l[1])).toContainEqual('Rita deleted a memory of shop’s, as a maintainer. Reason: ');
  });

  it('purges for an exposed secret at once, logged and told in those words, and leaves a page with no text', async () => {
    const w = await setup();
    await w.sessionOf('Ed', w.ed.token, 'sess-ed');
    const url = `${A}/purge/${w.secret.id}`;
    expect((await w.admin.dana.post(url).set(HA).send({})).body).toMatchObject({ code: 'invalid' });
    expect((await w.admin.dana.post(url).set(HA).send({ reason: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789ABCD' })).body).toMatchObject({ code: 'secret-found' });
    const out = await w.admin.dana.post(url).set(HA).send({ reason: 'A password was pasted.' });
    expect(out.body).toMatchObject({ ok: true, id: w.secret.id, told: 1, sessions: 1, asMaintainer: false });
    expect(out.body.note).toContain('rotate the secret');
    const words = 'Dana (an Admin) purged one of your memories, with every copy, for an exposed secret. Reason: A password was pasted.';
    expect((await feed(w, 'ed')).acts).toEqual([expect.objectContaining({ kind: 'memory_purged', text: words })]);
    expect(await w.sessionOf('Ed', w.ed.token, 'sess-ed')).toContain(words);
    expect((await w.logged()).filter((l) => l[0] === 'memory_purged').map((l) => l[1])).toEqual(['Dana purged, for an exposed secret, a memory of Ed’s. Reason: A password was pasted.']);
    const page = await w.admin.dana.get(`${A}/memories/${w.secret.id}`);
    // The page shows the reason the Admin typed, and the store's own code apart from it (#1584).
    expect(page.body.memory).toEqual(expect.objectContaining({ id: w.secret.id, state: 'deleted', reason: 'A password was pasted.', code: 'secret' }));
    noText(page.body, await w.logged());
    expect(JSON.stringify(page.body)).not.toContain(NAME);
    // A tombstone is gone for a second purge and a delete.
    expect((await w.admin.dana.post(url).set(HA).send({ reason: 'again' })).status).toBe(404);
    expect((await w.admin.dana.delete(`${A}/memories/${w.secret.id}`).set(HA).send({ reason: 'again' })).status).toBe(404);
    // The admin secret can purge, told as "Admin", and a project memory it purges tells the maintainers.
    const second = await w.admin.secret.post(`${A}/purge/${w.shared.id}`).set(HA).send({ reason: 'Key pasted.' });
    expect(second.body).toMatchObject({ ok: true, asMaintainer: false });
    expect((await feed(w, 'kim')).acts).toEqual([expect.objectContaining({ admin: 'Admin', text: 'Admin purged a memory of shop, with every copy, for an exposed secret, not being a member. Reason: Key pasted.' })]);
    // An Admin who is a member purges as a maintainer, with a reason all the same.
    const third = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('third'), author: AGENT }, NOW + 30);
    expect((await w.admin.rita.post(`${A}/purge/${third.id}`).set(HA).send({})).body).toMatchObject({ code: 'invalid' });
    // A maintainer's delete with no reason leaves none on the memory (#1584).
    const fourth = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('fourth'), author: AGENT }, NOW + 31);
    expect((await w.admin.rita.delete(`${A}/memories/${fourth.id}`).set(HA).send({})).body).toMatchObject({ ok: true, asMaintainer: true });
    expect((await w.storage.brain.memoryHeader(fourth.id))!.trashReason).toBeNull();
    expect((await w.admin.rita.get(`${A}/memories/${fourth.id}`)).body.memory).not.toHaveProperty('trashReason');
    expect((await w.admin.rita.post(`${A}/purge/${third.id}`).set(HA).send({ reason: 'Key pasted.' })).body).toMatchObject({ ok: true, told: 0, asMaintainer: true });
  });

  it('cuts a long reason in the words the person is told, so a callout stays short, and names it in the Admin log', async () => {
    const w = await setup();
    const reason = `${'because '.repeat(36)}end`.slice(0, 300);
    expect((await w.admin.dana.delete(`${A}/memories/${w.secret.id}`).set(HA).send({ reason })).body).toMatchObject({ ok: true });
    const told = (await feed(w, 'ed')).acts[0]!.text;
    expect(told.length).toBeLessThanOrEqual(260);
    expect(told.endsWith('…')).toBe(true);
    expect((await w.logged()).find((l) => l[0] === 'memory_deleted')![1]).toContain(reason.slice(0, 100));
  });

  it('never edits: no add or update by an Admin, no search or filter over a person, and no route returns a memory query', async () => {
    const w = await setup();
    for (const [method, path] of [['post', `${A}/memories`], ['put', `${A}/memories/${w.shared.id}`], ['patch', `${A}/memories/${w.shared.id}`], ['post', `${A}/projects/${w.shop.id}/memories`], ['put', `${A}/people/${w.ed.person.id}/memories`]] as const) {
      const res = await w.admin.dana[method](path).set(HA).send({ body: 'changed' });
      expect([method, res.status, res.body.code]).toEqual([method, 403, 'admin-no-edit']);
    }
    expect((await w.storage.brain.memoryView(w.shared.id))!.current!.content.body).toBe(BODY);
    for (const path of ['queries', `queries?person=${w.ed.person.id}`, `people/${w.ed.person.id}/queries`, 'search']) expect((await w.admin.dana.get(`${A}/${path}`)).status).toBe(404);
    expect((await w.admin.dana.post(`${A}/search`).set(HA).send({ query: 'x' })).status).toBe(404);
  });
});

describe('the record of reads, deletes and purges', () => {
  it('lists who read, deleted and purged, whose and when, with the reason, never any text', async () => {
    const w = await setup();
    await w.admin.dana.get(`${A}/people/${w.ed.person.id}/memories?confirm=1`);
    await w.admin.dana.get(`${A}/memories/${w.shared.id}?confirm=1`);
    w.tick(1000);
    await w.admin.dana.delete(`${A}/memories/${w.global.id}`).set(HA).send({ reason: 'Held a hint.' });
    w.tick(1000);
    await w.admin.dana.post(`${A}/purge/${w.shared.id}`).set(HA).send({ reason: 'A key was pasted.' });
    const all = await w.admin.rita.get(`${A}/record`);
    expect(all.body).toMatchObject({ ok: true, total: 4, page: 1, show: 'all' });
    expect(all.body.rows.slice(0, 2).map((r: { what: string; scope: string }) => [r.what, r.scope])).toEqual([['purge', 'project'], ['delete', 'person']]);
    const deletes = (await w.admin.rita.get(`${A}/record?show=deletes`)).body.rows as { what: string; reason?: string; text: string; admin: string; told: string[] }[];
    expect(deletes.map((r) => r.what).sort()).toEqual(['delete', 'purge']);
    expect(deletes.find((r) => r.what === 'delete')).toMatchObject({ admin: 'Dana', reason: 'Held a hint.', told: ['Ed'], text: 'Dana (an Admin) deleted one of your memories. Reason: Held a hint.' });
    const reads = (await w.admin.rita.get(`${A}/record?show=reads`)).body.rows as { what: string; scope: string; text: string; told: string[] }[];
    expect(reads.map((r) => r.scope).sort()).toEqual(['person', 'project']);
    expect(reads.find((r) => r.scope === 'person')).toMatchObject({ text: 'Dana (an Admin) read Ed’s memories', told: ['Ed'] });
    expect(reads.find((r) => r.scope === 'project')!.text).toContain('not a member');
    noText(all.body);
    expect(JSON.stringify(all.body)).not.toContain(NAME);
    expect((await w.admin.rita.get(`${A}/record?show=nope`)).status).toBe(400);
    expect((await w.admin.rita.get(`${A}/record?pageSize=1&page=2`)).body).toMatchObject({ total: 4, page: 2, pageSize: 1 });
    expect((await request(w.app).get(`${A}/record`)).status).toBe(401);
  });
});

describe('the keep-alive of a project read from My memories (#1433, #1403)', () => {
  it('names what is open, so the log of one memory and the list can be kept alive too', async () => {
    const w = await setup();
    const dana = request.agent(w.app);
    expect((await dana.post(`${RESPOND}/sign-in`).set(H).send({ name: 'Dana', token: w.dana.token })).status).toBe(200);
    const ping = (body: unknown) => dana.post(`${RESPOND}/brain/projects/${w.shop.id}/reading`).set(H).send(body as object);
    expect((await ping({ what: 'memories' })).body).toEqual({ ok: true });
    expect((await ping({})).body).toEqual({ ok: true });
    expect((await ping({ what: 'sessions' })).body).toMatchObject({ code: 'invalid' });
  });
});

describe('a delete told to a long audience, and the lines of the record (#1403)', () => {
  it('tells every member of a project with no maintainer, past the 200 the confirmation names', async () => {
    const w = await setup();
    const big = await w.people.createGroup('Big');
    const ids: number[] = [];
    for (let i = 0; i < 205; i++) ids.push((await w.people.createPerson(`Member${String(i).padStart(3, '0')}`, [big.id])).person.id);
    const huge = await w.storage.projects.create('huge', NOW);
    await w.storage.projects.assignGroup(huge.id, big.id, NOW);
    const mem = await w.storage.brain.createMemory({ kind: 'project', projectId: huge.id, content: text('huge memory'), author: AGENT }, NOW + 40);
    const owed = (await w.fleet.projectReads.told(huge.id, w.dana.person.id)).people;
    expect(owed.length).toBeGreaterThan(200);
    // The confirmation names at most 200 people, but the act is owed to all of them.
    const audience = await w.fleet.memoryReads.audience({ admin: true, personId: w.dana.person.id, actor: 'Dana' } as never, { kind: 'project', project: { id: huge.id, name: 'huge' } });
    expect(audience.people).toHaveLength(200);
    expect(audience.toldIds).toHaveLength(owed.length);
    const out = await w.admin.dana.post(`${A}/purge/${mem.id}`).set(HA).send({ reason: 'Key pasted.' });
    expect(out.body).toMatchObject({ ok: true, told: owed.length, asMaintainer: false });
    // A member the old cut never reached has the notice on record.
    for (const id of [ids[0]!, ids[204]!, owed[owed.length - 1]!]) expect(await w.fleet.memoryReads.actViews(id)).toHaveLength(1);
  });

  it('keeps two deletes of one person by one Admin with one reason as two lines, and still merges one delete told to two people', async () => {
    const w = await setup();
    // Ed's two memories, deleted in a row with one reason: the words do not name the memory, so they are two lines and Ed is on each once.
    for (const id of [w.secret.id, w.global.id]) expect((await w.admin.dana.delete(`${A}/memories/${id}`).set(HA).send({ reason: 'Held a hint.' })).body).toMatchObject({ ok: true });
    const rows = ((await w.admin.rita.get(`${A}/record?show=deletes`)).body.rows as { told: string[]; about: string }[]).filter((r) => r.about === 'Ed');
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.told)).toEqual([['Ed'], ['Ed']]);
    // One delete of a project memory told to two maintainers is one line naming each once.
    const two = await w.storage.projects.create('duo', NOW);
    const duo = await w.people.createGroup('Duo');
    const ann = await w.people.createPerson('Ann', [duo.id]);
    const bob = await w.people.createPerson('Bob', [duo.id]);
    await w.storage.projects.assignGroup(two.id, duo.id, NOW);
    await w.storage.projects.appoint(two.id, ann.person.id, NOW);
    await w.storage.projects.appoint(two.id, bob.person.id, NOW);
    const m = await w.storage.brain.createMemory({ kind: 'project', projectId: two.id, content: text('duo memory'), author: AGENT }, NOW + 50);
    expect((await w.admin.dana.delete(`${A}/memories/${m.id}`).set(HA).send({ reason: 'Held a hint.' })).body).toMatchObject({ ok: true, told: 2 });
    const merged = ((await w.admin.rita.get(`${A}/record?show=deletes`)).body.rows as { scope: string; told: string[] }[]).filter((r) => r.scope === 'project');
    expect(merged).toHaveLength(1);
    expect([...merged[0]!.told].sort()).toEqual(['Ann', 'Bob']);
  });

  it("reads a line's scope from the words the code wrote, not from a reason that says 'not being a member'", async () => {
    const w = await setup();
    await w.admin.dana.delete(`${A}/memories/${w.secret.id}`).set(HA).send({ reason: 'a maintainer, not being a member' });
    const rows = (await w.admin.rita.get(`${A}/record?show=deletes`)).body.rows as { scope: string; reason?: string }[];
    expect(rows).toEqual([expect.objectContaining({ scope: 'person', reason: 'a maintainer, not being a member' })]);
  });
});

describe("a flagged memory's reason (#1586)", () => {
  it("records a member Admin's list as a plain read of the memories when no listed row is flagged, and as one that includes why when one is", async () => {
    const w = await setup();
    const lines = async () => (await w.logged()).filter((l) => l[0] === 'project_memory_read').map((l) => l[1]);
    const plain = await w.admin.rita.get(`${A}/projects/${w.shop.id}/memories`);
    expect(plain.body.rows.some((r: object) => 'flaggedBy' in r)).toBe(false);
    expect(await lines()).toEqual(['Rita read shop’s memories, as a maintainer']);
    await w.storage.brain.flag(w.shared.id, w.ed.person.id, NOW + 10, undefined, 'out of date');
    const flagged = await w.admin.rita.get(`${A}/projects/${w.shop.id}/memories`);
    expect(flagged.body.rows.find((r: { id: string }) => r.id === w.shared.id).flaggedBy).toHaveLength(1);
    expect(await lines()).toContainEqual('Rita read shop’s memories, including why it was flagged, as a maintainer');
  });

  const WHY_ED = 'PRIVATE-REASON-WORDS: the staging notes are out of date';
  const WHY_MARA = 'PRIVATE-REASON-WORDS: it still names the old cluster';
  const WORDS = ', including why it was flagged';
  const flagged = async () => {
    const w = await setup();
    await w.storage.brain.flag(w.secret.id, w.ed.person.id, NOW + 10, undefined, WHY_ED);
    await w.storage.brain.flag(w.shared.id, w.ed.person.id, NOW + 11, undefined, WHY_ED);
    await w.storage.brain.flag(w.shared.id, w.kim.person.id, NOW + 12, undefined, WHY_MARA);
    return w;
  };

  it("asks, tells the person and writes one record line in words that say the reason is part of the read, before it returns the reason of a person's memory", async () => {
    const w = await flagged();
    const own = `${A}/memories/${w.secret.id}`;
    const ask = await w.admin.dana.get(own);
    expect(ask.status).toBe(409);
    expect(ask.body).toMatchObject({ code: 'confirm', confirm: { flagReason: true, console: `Dana (an Admin) is reading your memories${WORDS}.` } });
    expect(ask.body.error).toContain('including why it was flagged');
    expect(JSON.stringify(ask.body)).not.toContain('PRIVATE-REASON-WORDS');
    const opened = await w.admin.dana.get(`${own}?confirm=1`);
    expect(opened.body.flaggedBy).toEqual([{ personId: w.ed.person.id, person: 'Ed', at: NOW + 10, reason: WHY_ED }]);
    expect((await feed(w, 'ed')).live).toEqual([expect.objectContaining({ admin: 'Dana', text: `Dana (an Admin) is reading your memories${WORDS}.` })]);
    expect(await w.sessionOf('Ed', w.ed.token, 'sess-ed')).toContain(`Dana (an Admin) is reading your memories${WORDS}.`);
    // One line in the Admin log and one row in the record, with the words and never the reason.
    expect((await w.logged()).filter((l) => l[0] === 'memory_read')).toEqual([['memory_read', `Dana opened a memory of Ed’s${WORDS}`]]);
    const rows = (await w.admin.rita.get(`${A}/record?show=reads`)).body.rows as { scope: string; text: string; told: string[] }[];
    expect(rows).toEqual([expect.objectContaining({ scope: 'person', text: `Dana (an Admin) read Ed’s memories${WORDS}`, told: ['Ed'] })]);
    // The admin secret names no Admin to tell, so it is refused, and a memory nobody flagged keeps today's words and answers no reason.
    expect((await w.admin.secret.get(`${own}?confirm=1`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    const plain = await w.admin.dana.get(`${A}/memories/${w.global.id}`);
    expect(plain.body.confirm).not.toHaveProperty('flagReason');
    expect(plain.body.confirm.console).toBe('Dana (an Admin) is reading your memories.');
    expect((await w.admin.dana.get(`${A}/memories/${w.global.id}?confirm=1`)).body).not.toHaveProperty('flaggedBy');
    expect(JSON.stringify([await w.logged(), rows])).not.toContain('PRIVATE-REASON-WORDS');
  });

  it("tells the maintainers when an Admin who is not a member opens a flagged project memory, and tells no one when the Admin is a member, who reads it as a maintainer", async () => {
    const w = await flagged();
    const shared = `${A}/memories/${w.shared.id}`;
    const ask = await w.admin.dana.get(shared);
    expect(ask.body).toMatchObject({ code: 'confirm', confirm: { flagReason: true, who: { names: expect.arrayContaining(['Kim']) } } });
    expect(ask.body.confirm.console).toBe(`Dana (an Admin) is reading shop’s memories${WORDS}, not being a member.`);
    const read = await w.admin.dana.get(`${shared}?confirm=1`);
    expect(read.body.flaggedBy).toEqual([
      { personId: w.ed.person.id, person: 'Ed', at: NOW + 11, reason: WHY_ED }, { personId: w.kim.person.id, person: 'Kim', at: NOW + 12, reason: WHY_MARA },
    ]);
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toEqual([expect.objectContaining({ admin: 'Dana', text: `Dana (an Admin, not a member) is reading shop’s memories${WORDS}.` })]);
    expect((await w.fleet.projectReads.readsOf(w.ed.person.id)).live).toEqual([]);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_read').map((l) => l[1])).toEqual([`Dana read shop’s memories${WORDS}, not being a member`]);
    const rows = (await w.admin.rita.get(`${A}/record?show=reads`)).body.rows as { scope: string; text: string }[];
    expect(rows.map((r) => r.text)).toEqual([expect.stringContaining(`is reading shop’s memories${WORDS}`.replace('is reading', 'read'))]);
    // A member Admin reads as a maintainer: no confirmation, the reason, a log line and no one told.
    const member = await w.admin.rita.get(shared);
    expect(member.status).toBe(200);
    expect(member.body.flaggedBy).toHaveLength(2);
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live).toHaveLength(1);
    expect((await w.logged()).filter((l) => l[0] === 'project_memory_read').map((l) => l[1])).toContainEqual(`Rita read shop’s memories${WORDS}, as a maintainer`);
    // The list of a project's memories carries no reason for an Admin who is not a member, and the tip's cut reason for one who is (a member read: no notice, and the Admin log has no reason).
    expect(JSON.stringify((await w.admin.dana.get(`${A}/projects/${w.shop.id}/memories?confirm=1`)).body)).not.toContain('PRIVATE-REASON-WORDS');
    // Two flags leave it listed for a member (three hide it), and a long reason is cut for the tip.
    const long = `PRIVATE-REASON-WORDS ${'x'.repeat(200)}`;
    const tip = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('tip memory', 'project'), author: AGENT }, NOW + 5);
    await w.storage.brain.flag(tip.id, w.eve.person.id, NOW + 13, undefined, long);
    await w.storage.brain.flag(tip.id, w.kim.person.id, NOW + 14);
    const list = (await w.admin.rita.get(`${A}/projects/${w.shop.id}/memories`)).body;
    const row = list.rows.find((r: { id: string }) => r.id === tip.id);
    expect(row.flaggedBy).toEqual([
      { personId: w.eve.person.id, person: 'Eve', at: NOW + 13, reason: `${long.slice(0, 160)}…` }, { personId: w.kim.person.id, person: 'Kim', at: NOW + 14, reason: null },
    ]);
    expect(list.rows.filter((r: { id: string }) => r.id !== tip.id && r.id !== w.shared.id).every((r: object) => !('flaggedBy' in r))).toBe(true);
    expect(JSON.stringify((await w.admin.dana.get(`${A}/projects/${w.shop.id}/memories?confirm=1`)).body)).not.toContain('PRIVATE-REASON-WORDS');
    // Only the non-member Admin's reads tell anyone: the member's list read told no one.
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live.every((r) => r.admin === 'Dana')).toBe(true);
    expect(JSON.stringify(await w.logged())).not.toContain('PRIVATE-REASON-WORDS');
  });
});

describe("linked memories' names (#1850)", () => {
  const link = (id: string): string => `[[id:${id}]]`;
  const note = (w: World, owner: number | null, name: string, over: Partial<BrainContentIn> = {}) =>
    w.storage.brain.createMemory(owner === null ? { kind: 'project', projectId: w.shop.id, content: text(name, 'project', over), author: AGENT } : { kind: 'personal', ownerId: owner, projectId: null, content: text(name, 'feedback', over), author: AGENT }, NOW + 20);

  it('names a link of the same person with the read it is part of, and names nothing deleted', async () => {
    const w = await setup();
    const gone = await note(w, w.eve.person.id, 'thrown away');
    await w.storage.brain.trashMemory(gone.id, { kind: 'person', id: String(w.eve.person.id), name: 'Eve' }, NOW + 21);
    const from = await note(w, w.eve.person.id, 'from', { body: `see ${link(w.evens.id)} and ${link(gone.id)}`, resources: [{ name: 'r', description: '', content: `and ${link(w.evens.id)}` } as never] });
    const ask = await w.admin.dana.get(`${A}/memories/${from.id}`);
    expect(ask.status).toBe(409);
    expect(ask.body.confirm.also).toBeUndefined();
    const got = await w.admin.dana.get(`${A}/memories/${from.id}?confirm=1`);
    expect(got.body.linkNames).toEqual({ [w.evens.id]: 'eves own' });
    expect(got.body.alsoTold).toBeUndefined();
  });

  it('asks first about a link into a project the Admin is not in, then tells its maintainers that a name was seen', async () => {
    const w = await setup();
    const from = await note(w, w.eve.person.id, 'from', { body: `see ${link(w.shared.id)}` });
    const ask = await w.admin.dana.get(`${A}/memories/${from.id}`);
    expect(ask.status).toBe(409);
    expect(ask.body.confirm.also).toEqual([expect.objectContaining({ scope: 'project', whose: 'shop', who: { names: ['Kim', 'Rita'], more: 0 }, console: 'Dana (an Admin, not a member) saw the name of a memory of shop.' })]);
    expect(JSON.stringify(ask.body)).not.toContain('shared deploy');
    expect((await feed(w, 'kim')).live).toEqual([]);
    const got = await w.admin.dana.get(`${A}/memories/${from.id}?confirm=1`);
    expect(got.body.linkNames).toEqual({ [w.shared.id]: 'shared deploy' });
    expect(got.body.alsoTold).toEqual([{ scope: 'project', id: w.shop.id, whose: 'shop', names: ['Kim', 'Rita'], more: 0 }]);
    expect((await w.fleet.projectReads.readsOf(w.kim.person.id)).live.map((r) => r.text)).toEqual(['Dana (an Admin, not a member) saw the name of a memory of shop.']);
    expect((await w.logged()).map((l) => l[1])).toContain('Dana saw the name of a memory of shop, not being a member');
    expect((await w.admin.dana.post(`${A}/projects/${w.shop.id}/reading`).set(HA).send({ what: 'memory-name' })).status).toBe(200);
    noText(ask.body, got.body);
  });

  it("asks a member Admin too about a link to a person's memory, and tells that person only that a name was seen", async () => {
    const w = await setup();
    const from = await note(w, null, 'release order', { body: `see ${link(w.evens.id)}` });
    const ask = await w.admin.rita.get(`${A}/memories/${from.id}`);
    expect(ask.status).toBe(409);
    expect(ask.body.confirm).toMatchObject({ quiet: true, also: [{ scope: 'person', whose: 'Eve', console: 'Rita (an Admin) saw the name of one of your memories.' }] });
    expect((await feed(w, 'eve')).live).toEqual([]);
    const got = await w.admin.rita.get(`${A}/memories/${from.id}?confirm=1`);
    expect(got.body.linkNames).toEqual({ [w.evens.id]: 'eves own' });
    expect((await feed(w, 'eve')).live).toEqual([expect.objectContaining({ text: 'Rita (an Admin) saw the name of one of your memories.', thread: `pmr:${w.eve.person.id}:name` })]);
    expect((await w.logged()).map((l) => l[1])).toContain('Rita saw the name of a memory of Eve’s');
    expect((await w.fleet.memoryReads.recordRows()).map((r) => r.text)).toContain('Rita (an Admin) saw the name of one of Eve’s memories');
    expect((await w.admin.rita.post(`${A}/people/${w.eve.person.id}/reading`).set(HA).send({ what: 'name' })).status).toBe(200);
  });
});

describe('a memory that links to itself (#1850)', () => {
  it('names itself, and tells no one more', async () => {
    const w = await setup();
    const own = await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.eve.person.id, projectId: null, content: text('selfish'), author: AGENT }, NOW + 20);
    await w.storage.brain.saveMemory(own.id, { version: own.versionId!, content: text('selfish', 'feedback', { body: `[[id:${own.id}]]` }), author: AGENT }, NOW + 21, await w.storage.brain.brainLimits());
    const got = await w.admin.dana.get(`${A}/memories/${own.id}?confirm=1`);
    expect(got.body.linkNames).toEqual({ [own.id]: 'selfish' });
    expect(got.body.alsoTold).toBeUndefined();
  });
});
