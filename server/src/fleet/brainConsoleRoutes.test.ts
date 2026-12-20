// My memories' routes (#1402, SPEC 13.8 and 13.11): a person lists, reads, edits, trashes, restores, checks, pins and moves their own memories and reads those of their projects. Another person's memory is not found for anyone,
// an Admin included; a project an Admin is not a member of is refused, and an Admin who is a member reads as a maintainer (logged, no one told). The live event carries nothing about a memory.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import type { BrainContentIn } from '../storage/brainRows.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const BRAIN = '/api/fleet/respond/brain';
const HOUR = 3_600_000;
/** The server's clock: a test moves it to be a visitor again later. */
let clock = NOW;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
const text = (name: string, type: BrainContentIn['type'] = 'feedback', over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type, name, description: `about ${name}`, body: `the body of ${name}`, tags: [], resources: [], ...over });

const make = (w: Awaited<ReturnType<typeof setup>>, name: string) => w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.shop.id, content: text(name), author: AGENT }, NOW + 5);

async function setup() {
  clock = NOW;
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => clock, undefined, { authOn: true });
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
  const root = await people.createPerson('Root', [admins.id]);
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, ed.person.id, NOW);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), secret: await signIn('Admin', SECRET) };
  const make = (owner: number | null, name: string, over: Partial<BrainContentIn> = {}, projectId: number | null = shop.id, now = NOW) =>
    storage.brain.createMemory(owner === null ? { kind: 'project', projectId: shop.id, content: text(name, 'project', over), author: AGENT } : { kind: 'personal', ownerId: owner, projectId, content: text(name, 'feedback', over), author: AGENT }, now);
  const a = await make(ed.person.id, 'a tabs', { tags: ['style'] }, shop.id, NOW + 1);
  const g = await make(ed.person.id, 'g habit', {}, null, NOW + 2);
  const shared = await make(null, 'shared deploy', {}, shop.id, NOW + 3);
  const danas = await make(dana.person.id, 'danas own', {}, shop.id, NOW + 4);
  return { app, storage, fleet, as, ed, dana, rita, root, shop, a, g, shared, danas };
}

describe('the overview', () => {
  it('counts each project of the person (their own memories and the project\'s), Global and Recently deleted, and nothing else', async () => {
    const w = await setup();
    await w.storage.brain.trashMemory(w.a.id, { kind: 'person', id: '1', name: 'Ed' }, NOW + 9);
    const res = await w.as.ed.get(`${BRAIN}/overview`);
    expect(res.body).toMatchObject({ ok: true, indexing: true, projects: [{ id: w.shop.id, name: 'shop', maintainer: true, personal: 0, shared: 1 }], global: 1, trash: 1 });
    expect((await w.as.dana.get(`${BRAIN}/overview`)).body).toMatchObject({ projects: [{ maintainer: false, personal: 1, shared: 1 }], global: 0, trash: 0 });
    expect((await w.as.secret.get(`${BRAIN}/overview`)).status).toBe(403);
  });
});

describe('the overview dashboard (#1673)', () => {
  it('opens with no visit before it, and a reload keeps the visit it was shown while a later one makes the last open the visit before', async () => {
    const w = await setup();
    expect((await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.lastVisit).toBeNull();
    clock = NOW + 10 * 60_000;
    expect((await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.lastVisit).toBeNull();
    clock = NOW + 2 * HOUR;
    expect((await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.lastVisit).toBe(NOW + 10 * 60_000);
    clock = NOW + 2 * HOUR + 60_000;
    expect((await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.lastVisit).toBe(NOW + 10 * 60_000);
    // Each person has their own, and the admin secret has none.
    expect((await w.as.dana.get(`${BRAIN}/overview?dashboard=1`)).body.lastVisit).toBeNull();
    expect((await w.as.secret.get(`${BRAIN}/overview?dashboard=1`)).status).toBe(403);
  });

  it('answers the plain call from what is stored and writes nothing, and only the dashboard call records the visit', async () => {
    const w = await setup();
    const plain = () => w.as.ed.get(`${BRAIN}/overview`);
    const dash = () => w.as.ed.get(`${BRAIN}/overview?dashboard=1`);
    // The plain call has the counts, `needs` and `lastVisit`, and none of the dashboard's figures; it records no visit, however often it is asked.
    const first = await plain();
    expect(first.body).toMatchObject({ ok: true, global: 1, needs: { total: 0 }, lastVisit: null });
    expect(first.body).not.toHaveProperty('since');
    expect(first.body).not.toHaveProperty('usage');
    expect(first.body).not.toHaveProperty('health');
    expect(await w.storage.brain.visitOf(w.ed.person.id)).toEqual({ previous: null });
    clock = NOW + HOUR;
    await plain();
    // The dashboard call records the first visit, and a plain call after it leaves the stored visit as it was.
    const open = await dash();
    expect(open.body).toMatchObject({ lastVisit: null, needs: { total: 0 }, since: { changed: 0 }, usage: expect.any(Array), health: { total: { memories: 3 } } });
    clock = NOW + 3 * HOUR;
    expect((await dash()).body.lastVisit).toBe(NOW + HOUR);
    // A tab left open asks the plain call again and again, and the visit does not slide: the next dashboard call is a visit with the last one before it.
    for (let i = 1; i <= 4; i++) {
      clock = NOW + 3 * HOUR + i * 10 * 60_000;
      expect((await plain()).body.lastVisit).toBe(NOW + HOUR);
    }
    clock = NOW + 4 * HOUR;
    expect((await plain()).body.lastVisit).toBe(NOW + HOUR);
    expect((await dash()).body.lastVisit).toBe(NOW + 3 * HOUR);
    expect((await plain()).body.lastVisit).toBe(NOW + 3 * HOUR);
    // Each person's own, and the admin secret has none.
    expect((await w.as.dana.get(`${BRAIN}/overview`)).body.lastVisit).toBeNull();
    expect((await w.as.secret.get(`${BRAIN}/overview`)).status).toBe(403);
    expect((await w.as.secret.get(`${BRAIN}/overview?dashboard=1`)).status).toBe(403);
  });

  it('counts the open requests of the projects the person maintains, and none for a member who does not', async () => {
    const w = await setup();
    const open = (n: number) => w.storage.brain.openRequest({ action: 'update', memoryId: w.shared.id, projectId: w.shop.id, requesterId: w.dana.person.id, requesterName: 'Dana', content: text('shared deploy', 'project', { body: `newer ${n}` }), baseVersion: w.shared.versionId! }, NOW + 20 + n);
    await open(1);
    await open(2);
    expect((await w.as.ed.get(`${BRAIN}/overview`)).body.needs).toEqual({ requests: 2, offers: 0, conflicts: 0, imports: 0, paused: 0, review: 0, total: 2 });
    expect((await w.as.dana.get(`${BRAIN}/overview`)).body.needs).toEqual({ requests: 0, offers: 0, conflicts: 0, imports: 0, paused: 0, review: 0, total: 0 });
  });

  it('counts an offer in the Inbox, an open conflict, a first sync and the paused syncs, for their owner only', async () => {
    const w = await setup();
    await w.storage.brainOffers.createOffer({ memoryId: w.danas.id, versionId: w.danas.versionId!, projectId: w.shop.id, senderId: w.dana.person.id, senderName: 'Dana', recipientId: w.ed.person.id, recipientName: 'Ed', content: text('danas own') }, NOW + 5);
    const folder = (folderId: string) => ({ reporterKey: 'ed-key', harness: 'claude-code', folderId });
    const up = (kind: 'import' | 'pause', folderId: string) => w.storage.brain.saveSyncUpload({ ...folder(folderId), personId: w.ed.person.id, kind, items: [{ name: 'x.md', content: text('x') }] }, NOW + 6);
    await up('import', 'f1');
    await up('pause', 'f2');
    await up('pause', 'f3');
    // A conflict: the file and the server both changed the memory.
    await w.storage.brain.setMirrors(folder('f4'), [{ memoryId: w.g.id, baseVersion: w.g.versionId! }], w.ed.person.id, NOW + 7);
    await w.storage.brain.saveMemory(w.g.id, { version: w.g.versionId!, content: text('g habit', 'feedback', { body: 'server side' }), author: AGENT }, NOW + 8);
    await w.storage.brain.openConflict({ ...folder('f4'), memoryId: w.g.id, ownerId: w.ed.person.id, baseVersion: w.g.versionId!, content: text('g habit', 'feedback', { body: 'file side' }), author: AGENT }, NOW + 9);
    expect((await w.as.ed.get(`${BRAIN}/overview`)).body.needs).toEqual({ requests: 0, offers: 1, conflicts: 1, imports: 1, paused: 2, review: 0, total: 5 });
    expect((await w.as.dana.get(`${BRAIN}/overview`)).body.needs.total).toBe(0);
  });

  it('counts the changes since the last visit, the uses and the votes, and lists the newest changes with who made them', async () => {
    const w = await setup();
    clock = NOW + HOUR;
    await w.as.ed.get(`${BRAIN}/overview?dashboard=1`);
    clock = NOW + 3 * HOUR;
    await w.storage.brain.saveMemory(w.a.id, { version: w.a.versionId!, content: text('a tabs', 'feedback', { body: 'edited by an agent' }), author: AGENT }, clock);
    await w.storage.brain.saveMemory(w.g.id, { version: w.g.versionId!, content: text('g habit', 'feedback', { body: 'edited by the person' }), author: { kind: 'person', id: String(w.ed.person.id), name: 'Ed' } }, clock + 1);
    await w.storage.brain.recordUse({ memoryId: w.a.id, personId: w.dana.person.id, kind: 'use' }, clock);
    await w.storage.brain.castVote({ memoryId: w.a.id, personId: w.dana.person.id, agent: null, reason: 'up' }, clock + 2);
    await w.storage.brain.castVote({ memoryId: w.g.id, personId: w.dana.person.id, agent: null, reason: 'wrong' }, clock + 3);
    clock = NOW + 4 * HOUR;
    const body = (await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body;
    expect(body.lastVisit).toBe(NOW + HOUR);
    expect(body.since).toMatchObject({ changed: 2, votes: { up: 1, down: 1 } });
    expect(body.since.rows).toEqual([
      { id: w.g.id, name: 'g habit', kind: 'personal', projectId: null, version: expect.any(String), changedAt: NOW + 3 * HOUR + 1, by: 'Ed', byKind: 'person', byYou: true },
      { id: w.a.id, name: 'a tabs', kind: 'personal', projectId: w.shop.id, version: expect.any(String), changedAt: NOW + 3 * HOUR, by: 'worker', byKind: 'agent', byYou: false },
    ]);
    expect(JSON.stringify(body)).not.toContain('edited by');
    // The chart has the last 30 days, today last, each day starting at midnight UTC.
    expect(body.usage).toHaveLength(30);
    expect(body.usage.at(-1)).toMatchObject({ use: 1, notRelevant: 0 });
    expect(body.usage.reduce((n: number, d: { use: number }) => n + d.use, 0)).toBe(1);
    expect(new Set(body.usage.map((d: { day: number }) => d.day % 86_400_000))).toEqual(new Set([0]));
    // Dana's own view has no change, use or vote of Ed's, and a first visit has no figures since.
    const dana = (await w.as.dana.get(`${BRAIN}/overview?dashboard=1`)).body;
    expect(dana.lastVisit).toBeNull();
    expect(dana.since).toEqual({ changed: 0, uses: 0, votes: { up: 0, down: 0 }, rows: [] });
    expect(dana.usage.reduce((n: number, d: { use: number }) => n + d.use, 0)).toBe(0);
  });

  it('counts the uses on the days after the last visit, and lists at most six changes while counting them all', async () => {
    const w = await setup();
    // The first visit was the evening before (NOW is 08:00 UTC), so the use of the test is on a later UTC day.
    clock = NOW - 9 * HOUR;
    await w.as.ed.get(`${BRAIN}/overview?dashboard=1`);
    clock = NOW + HOUR;
    for (let i = 0; i < 8; i++) await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: text(`more ${i}`), author: AGENT }, clock + i);
    await w.storage.brain.recordUse({ memoryId: w.a.id, personId: w.dana.person.id, kind: 'use' }, clock);
    clock = NOW + 2 * HOUR;
    const body = (await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body;
    expect(body.since.changed).toBe(11);
    expect(body.since.rows).toHaveLength(6);
    expect(body.since.rows[0].name).toBe('more 7');
    expect(body.since.uses).toBe(1);
  });

  it('gives each project and Global its health: not checked in 90 days, voted down, never used and flagged, and the total', async () => {
    const w = await setup();
    await w.storage.brain.castVote({ memoryId: w.a.id, personId: w.dana.person.id, agent: null, reason: 'wrong' }, NOW + 10);
    await w.storage.brain.markChecked(w.g.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW + 11);
    await w.storage.brain.markChecked(w.shared.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW + 11);
    await w.storage.brain.markUsed(w.shared.id, NOW + 12);
    await w.storage.brain.castVote({ memoryId: w.shared.id, personId: w.ed.person.id, agent: null, reason: 'unsafe' }, NOW + 13);
    const health = (await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.health;
    expect(health.projects).toEqual([{ id: w.shop.id, name: 'shop', memories: 2, stale: 1, down: 2, never: 1, flagged: 1 }]);
    expect(health.global).toEqual({ id: null, name: 'Global', memories: 1, stale: 0, down: 0, never: 1, flagged: 0 });
    expect(health.total).toEqual({ memories: 3, stale: 1, down: 2, never: 2, flagged: 1 });
    expect(health.truncated).toBe(false);
    // A check 91 days old is stale, and a check just now is not.
    await w.storage.brain.markChecked(w.g.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW - 91 * 24 * HOUR);
    expect((await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body.health.global.stale).toBe(1);
  });

  it("is the person's own view: another person's memories and their votes are in no figure", async () => {
    const w = await setup();
    await w.storage.brain.castVote({ memoryId: w.danas.id, personId: w.ed.person.id, agent: null, reason: 'wrong' }, NOW + 10);
    const ed = (await w.as.ed.get(`${BRAIN}/overview?dashboard=1`)).body;
    expect(ed.health.total).toMatchObject({ memories: 3, down: 0 });
    // An Admin sees the overview of their own: the one project memory they read as a member, and not Ed's or Dana's own.
    const rita = (await w.as.rita.get(`${BRAIN}/overview?dashboard=1`)).body;
    expect(rita.health.total.memories).toBe(1);
    expect(JSON.stringify(rita)).not.toContain('danas own');
    expect(JSON.stringify(rita)).not.toContain('a tabs');
  });
});

describe('the list', () => {
  it('says in the overview whether the search index is being built (#1674)', async () => {
    const w = await setup();
    expect((await w.as.ed.get(`${BRAIN}/overview`)).body.indexing).toBe(true);
    await w.fleet.brainSearch.start();
    expect((await w.as.ed.get(`${BRAIN}/overview`)).body.indexing).toBe(false);
  });

  it("is the person's own memories and those of their projects, with no body, the weight, and the sort and filters in the query", async () => {
    const w = await setup();
    const res = await w.as.ed.get(`${BRAIN}/memories`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ ok: true, total: 3, page: 1, sort: 'changed' });
    expect(res.body.rows.map((r: { name: string }) => r.name)).toEqual(['shared deploy', 'g habit', 'a tabs']);
    expect(res.body.rows[0]).toMatchObject({ kind: 'project', pinned: false, weight: expect.any(Number) });
    expect(JSON.stringify(res.body)).not.toContain('the body of');
    expect(JSON.stringify(res.body)).not.toContain('danas own');
    expect((await w.as.ed.get(`${BRAIN}/memories?project=global`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['g habit']);
    expect((await w.as.ed.get(`${BRAIN}/memories?project=${w.shop.id}&kind=personal`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['a tabs']);
    expect((await w.as.ed.get(`${BRAIN}/memories?tag=style`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['a tabs']);
    expect((await w.as.ed.get(`${BRAIN}/memories?type=project`)).body.rows.map((r: { name: string }) => r.name)).toEqual(['shared deploy']);
    expect((await w.as.ed.get(`${BRAIN}/memories?sort=weight&page=1&pageSize=2`)).body).toMatchObject({ total: 3, pageSize: 2, sort: 'weight' });
    expect((await w.as.ed.get(`${BRAIN}/memories?sort=used`)).body.sort).toBe('used');
  });

  it('refuses a bad filter, a project the person is not a member of, an Admin who is not a member, the admin secret and no sign-in', async () => {
    const w = await setup();
    expect((await w.as.ed.get(`${BRAIN}/memories?project=x`)).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.get(`${BRAIN}/memories?kind=other`)).status).toBe(400);
    expect((await w.as.ed.get(`${BRAIN}/memories?type=other`)).status).toBe(400);
    expect((await w.as.ed.get(`${BRAIN}/memories?tag=${'x'.repeat(61)}`)).status).toBe(400);
    expect((await w.as.dana.get(`${BRAIN}/memories?project=${w.shop.id + 5}`)).body).toMatchObject({ code: 'not-a-member' });
    expect((await w.as.root.get(`${BRAIN}/memories?project=${w.shop.id}`)).status).toBe(403);
    expect((await w.as.secret.get(`${BRAIN}/memories`)).body).toMatchObject({ code: 'admin-read-needs-notice' });
    expect((await request(w.app).get(`${BRAIN}/memories`)).status).toBe(401);
  });

  it('is read by an Admin who is a member as a maintainer: the Admin log has the line and no one is told', async () => {
    const w = await setup();
    const res = await w.as.rita.get(`${BRAIN}/memories`);
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { name: string }) => r.name)).toEqual(['shared deploy']);
    expect(await w.fleet.chat.adminReads.unseenFor(w.ed.person.id)).toEqual([]);
  });

  it("finds by words through the index, over every project of the person's, and is one entry in the memory log with no query", async () => {
    const w = await setup();
    await w.fleet.brainSearch.start();
    const res = await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'tabs' });
    expect(res.status).toBe(200);
    expect(res.body.rows.map((r: { name: string }) => r.name)).toEqual(['a tabs']);
    expect(res.body).toMatchObject({ more: false, cursor: null });
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: '', tags: ['style'], type: 'feedback', kind: 'personal', limit: 5 })).body.rows).toHaveLength(1);
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'x'.repeat(2001) })).status).toBe(400);
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'a', type: 'nope' })).status).toBe(400);
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'a', kind: 'nope' })).status).toBe(400);
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'danas' })).body.rows).toEqual([]);
    expect((await w.as.rita.post(`${BRAIN}/memories/search`).set(H).send({ query: 'deploy' })).body.rows).toHaveLength(1);
    expect((await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'a', cursor: 'bad' })).status).toBe(400);
    const log = await w.storage.brain.personLog(w.ed.person.id);
    expect(JSON.stringify(log.rows)).not.toContain('tabs');
  });

  it("answers the page's own list with every memory the filters read, and for each whether it is the reader's, voted down or has a change waiting (#1674)", async () => {
    const w = await setup();
    await w.storage.brain.castVote({ memoryId: w.a.id, personId: w.ed.person.id, agent: null, reason: 'wrong' }, NOW + 10);
    await w.storage.brain.castVote({ memoryId: w.shared.id, personId: w.ed.person.id, agent: null, reason: 'up' }, NOW + 10);
    await w.storage.brain.openRequest({ action: 'update', memoryId: w.shared.id, projectId: w.shop.id, requesterId: w.dana.person.id, requesterName: 'Dana', content: text('shared deploy', 'project', { body: 'newer' }), baseVersion: w.shared.versionId! }, NOW + 11);
    const res = await w.as.ed.get(`${BRAIN}/memories?view=list&project=${w.shop.id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, total: 2, truncated: false });
    const by = (name: string) => res.body.rows.find((r: { name: string }) => r.name === name);
    expect(by('a tabs')).toMatchObject({ mine: true, votedDown: true, changeWaiting: false, version: w.a.versionId });
    expect(by('shared deploy')).toMatchObject({ mine: false, votedDown: false, changeWaiting: true });
    expect(JSON.stringify(res.body)).not.toContain('the body of');
    // An Admin who is not a member reading the project's memories shows on its project memories' rows while the read is live.
    expect(by('shared deploy').adminReading).toBe(false);
    await w.fleet.projectReads.note({ name: 'Root', actor: 'Root', admin: true, personId: w.root.person.id }, w.shop.id, { kind: 'memories' });
    const reading = (await w.as.ed.get(`${BRAIN}/memories?view=list&project=${w.shop.id}`)).body.rows;
    expect(reading.map((r: { name: string; adminReading: boolean }) => [r.name, r.adminReading]).sort()).toEqual([['a tabs', false], ['shared deploy', true]]);
    expect((await w.as.ed.get(`${BRAIN}/memories?view=list&project=global`)).body.rows.map((r: { name: string; mine: boolean }) => [r.name, r.mine])).toEqual([['g habit', true]]);
    expect((await w.as.dana.get(`${BRAIN}/memories?view=list&project=${w.shop.id + 5}`)).body).toMatchObject({ code: 'not-a-member' });
  });

  it('marks a project memory as the reader\'s when their own agent wrote it through an approved request, or they wrote it', async () => {
    const w = await setup();
    const mem = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('by request', 'project'), author: { kind: 'request', id: 'r-1', name: 'a request' } }, NOW + 20);
    await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('by ed', 'project'), author: { kind: 'person', id: String(w.ed.person.id), name: 'Ed' } }, NOW + 21);
    const ids = (r: { body: { rows: { name: string; mine: boolean }[] } }) => Object.fromEntries(r.body.rows.map((x) => [x.name, x.mine]));
    expect(ids(await w.as.ed.get(`${BRAIN}/memories?view=list&project=${w.shop.id}&kind=project`))).toMatchObject({ 'by ed': true, 'by request': false, 'shared deploy': false });
    expect(mem.id).toBeTruthy();
  });

  it('shows a line of the text around a search word that only the text holds, and none when the name or the tags hold it (#1674)', async () => {
    const w = await setup();
    await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: w.shop.id, content: text('plain title', 'feedback', { body: `${'x '.repeat(60)}idempotency keys are required ${'y '.repeat(60)}` }), author: AGENT }, NOW + 30);
    await w.fleet.brainSearch.start();
    const found = await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'idempotency', project: w.shop.id });
    expect(found.body.rows).toHaveLength(1);
    expect(found.body.rows[0].snippet).toMatch(/^….*idempotency keys are required.*…$/);
    const titled = await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'tabs', project: w.shop.id });
    expect(titled.body.rows[0].snippet).toBeUndefined();
    const other = await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'idempotency', project: 'global' });
    expect(other.body.rows[0]?.snippet).toBeUndefined();
  });

  it('is told to wait while the index builds', async () => {
    const w = await setup();
    const res = await w.as.ed.post(`${BRAIN}/memories/search`).set(H).send({ query: 'tabs' });
    expect(res.status).toBe(503);
    expect(res.body).toMatchObject({ code: 'indexing' });
    expect(res.headers['retry-after']).toBeDefined();
  });
});

describe("a memory's page", () => {
  it('has the text, resources, tags, links, versions and votes, and opening it is on record; another person\'s memory is not found for anyone, an Admin included', async () => {
    const w = await setup();
    await w.storage.brain.addEdge({ kind: 'related', fromId: w.a.id, toId: w.g.id, by: { kind: 'person', id: String(w.ed.person.id), name: 'Ed' } }, NOW + 5);
    const res = await w.as.ed.get(`${BRAIN}/memories/${w.a.id}`);
    expect(res.status).toBe(200);
    expect(res.body.memory).toMatchObject({ id: w.a.id, kind: 'personal', name: 'a tabs', body: 'the body of a tabs', tags: ['style'], pinned: false, version: w.a.versionId, project: { id: w.shop.id, name: 'shop' } });
    expect(res.body.links).toEqual([expect.objectContaining({ kind: 'related', direction: 'to', memoryId: w.g.id, name: 'g habit' })]);
    expect(res.body.versions).toEqual([expect.objectContaining({ id: w.a.versionId, current: true })]);
    expect(res.body).toMatchObject({ votes: { mine: null, events: 0, uses: 0 }, adminReading: [] });
    await w.fleet.memoryLog.flush();
    expect((await w.storage.brain.memoryLog(w.a.id)).rows.map((e) => [e.act, e.personId])).toContainEqual(['open', w.ed.person.id]);
    expect((await w.as.dana.get(`${BRAIN}/memories/${w.a.id}`)).status).toBe(404);
    expect((await w.as.root.get(`${BRAIN}/memories/${w.a.id}`)).status).toBe(404);
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.danas.id}`)).status).toBe(404);
    expect((await w.as.ed.get(`${BRAIN}/memories/not-an-id`)).status).toBe(404);
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.shared.id}`)).body.memory).toMatchObject({ kind: 'project', pinned: false });
    expect((await w.as.rita.get(`${BRAIN}/memories/${w.shared.id}`)).status).toBe(200);
    expect((await w.as.root.get(`${BRAIN}/memories/${w.shared.id}`)).body).toMatchObject({ code: 'not-a-member' });
    expect((await w.as.dana.get(`${BRAIN}/memories/${w.shared.id}`)).status).toBe(200);
  });

  it("says which Admins are reading a project's memories now, for the maintainers' red notice", async () => {
    const w = await setup();
    await w.fleet.projectReads.note({ name: 'Root', actor: 'Root', admin: true, personId: w.root.person.id }, w.shop.id, { kind: 'memories' });
    const res = await w.as.ed.get(`${BRAIN}/memories/${w.shared.id}`);
    expect(res.body.adminReading).toEqual([expect.objectContaining({ admin: 'Root' })]);
  });

  it('gives one version\'s text, and only of this memory', async () => {
    const w = await setup();
    const v = await w.as.ed.get(`${BRAIN}/memories/${w.a.id}/versions/${w.a.versionId}`);
    expect(v.body.version).toMatchObject({ id: w.a.versionId, name: 'a tabs', body: 'the body of a tabs', authorKind: 'agent' });
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.g.id}/versions/${w.a.versionId}`)).status).toBe(404);
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.a.id}/versions/nope`)).status).toBe(404);
  });

  it("writes the Admin log line when an Admin who is a member reads an old version of a project memory, and none for a person's own", async () => {
    const w = await setup();
    const note = vi.spyOn(w.fleet.projectReads, 'note');
    const sharedVersion = w.shared.versionId;
    expect((await w.as.rita.get(`${BRAIN}/memories/${w.shared.id}/versions/${sharedVersion}`)).status).toBe(200);
    expect(note).toHaveBeenCalledTimes(1);
    expect(note).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), w.shop.id, { kind: 'memories' });
    note.mockClear();
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.shared.id}/versions/${sharedVersion}`)).status).toBe(200);
    expect(note).not.toHaveBeenCalled();
  });
});

describe('what a person does to their own memory', () => {
  it('edits from the version seen, keeps what it does not name, and refuses a stale version, a missing one and a project memory', async () => {
    const w = await setup();
    const url = `${BRAIN}/memories/${w.a.id}`;
    const ok = await w.as.ed.put(url).set(H).send({ version: w.a.versionId, body: 'new body', tags: ['style', 'tabs'] });
    expect(ok.body).toMatchObject({ ok: true, id: w.a.id, changed: true });
    const after = (await w.as.ed.get(url)).body;
    expect(after.memory).toMatchObject({ name: 'a tabs', body: 'new body', tags: ['style', 'tabs'], version: ok.body.version });
    expect(after.versions).toHaveLength(2);
    expect((await w.as.ed.put(url).set(H).send({ version: w.a.versionId, body: 'late' })).body).toMatchObject({ code: 'version-mismatch' });
    expect((await w.as.ed.put(url).set(H).send({ body: 'no version' })).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.put(url).set(H).send({ version: ok.body.version, body: 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789AAAA' })).body).toMatchObject({ code: 'secret-found' });
    // A project memory is changed by its maintainer at once (#1404), and a member who is not one is told a change is a request.
    expect((await w.as.dana.put(`${BRAIN}/memories/${w.shared.id}`).set(H).send({ version: w.shared.versionId, body: 'x' })).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await w.as.ed.put(`${BRAIN}/memories/${w.shared.id}`).set(H).send({ version: w.shared.versionId, body: 'x' })).body).toMatchObject({ ok: true, changed: true });
    expect((await w.as.dana.put(url).set(H).send({ version: w.a.versionId, body: 'x' })).status).toBe(404);
    expect((await w.as.ed.put(url).send({ version: ok.body.version, body: 'x' })).status).toBe(403);
  });

  it('checks an edit and says the window of a delete against the limits the Admin saved (#1584)', async () => {
    const w = await setup();
    const url = `${BRAIN}/memories/${w.a.id}`;
    const big = 'x'.repeat(10_500);
    expect((await w.as.ed.put(url).set(H).send({ version: w.a.versionId, body: big })).body).toMatchObject({ code: 'over-limit', limit: 'body' });
    await w.storage.brain.setBrainLimits({ body: 12_000, trashDays: 3 }, NOW);
    const ok = await w.as.ed.put(url).set(H).send({ version: w.a.versionId, body: big });
    expect(ok.body).toMatchObject({ ok: true, changed: true });
    await w.storage.brain.setBrainLimits({ body: 100 }, NOW);
    expect((await w.as.ed.put(url).set(H).send({ version: ok.body.version, body: 'y'.repeat(101) })).body).toMatchObject({ code: 'over-limit', limit: 'body' });
    const gone = await w.as.ed.delete(`${url}?version=${ok.body.version}`).set(H);
    expect(gone.body).toMatchObject({ ok: true, endsAt: NOW + 3 * 86_400_000 });
    expect((await w.as.ed.get(`${BRAIN}/trash`)).body.rows).toEqual([expect.objectContaining({ id: w.a.id, endsAt: NOW + 3 * 86_400_000 })]);
    expect((await w.as.ed.get(url)).body.memory).toMatchObject({ state: 'trashed', endsAt: NOW + 3 * 86_400_000 });
    expect((await w.as.ed.get(url)).body.memory).not.toHaveProperty('trashReason');
  });

  it('trashes from the version seen, lists it in Recently deleted with the day it is gone, and restores it', async () => {
    const w = await setup();
    const url = `${BRAIN}/memories/${w.a.id}`;
    expect((await w.as.ed.delete(url).set(H)).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.delete(`${url}?version=old`).set(H)).body).toMatchObject({ code: 'version-mismatch' });
    const gone = await w.as.ed.delete(`${url}?version=${w.a.versionId}`).set(H);
    expect(gone.body).toMatchObject({ ok: true, id: w.a.id, trashedAt: NOW, endsAt: NOW + 30 * 86_400_000 });
    expect((await w.as.ed.get(`${BRAIN}/memories`)).body.rows.map((r: { name: string }) => r.name)).not.toContain('a tabs');
    const trash = await w.as.ed.get(`${BRAIN}/trash`);
    expect(trash.body.rows).toEqual([expect.objectContaining({ id: w.a.id, name: 'a tabs', trashedAt: NOW, trashedByName: 'Ed' })]);
    expect((await w.as.ed.get(url)).body.memory).toMatchObject({ state: 'trashed', endsAt: NOW + 30 * 86_400_000 });
    expect((await w.as.dana.get(`${BRAIN}/trash`)).body.rows).toEqual([]);
    expect((await w.as.dana.post(`${url}/restore`).set(H)).status).toBe(404);
    expect((await w.as.ed.post(`${url}/restore`).set(H)).body).toMatchObject({ ok: true, state: 'active' });
    expect((await w.as.ed.get(`${BRAIN}/trash`)).body.rows).toEqual([]);
  });

  it('says who deleted each memory in Recently deleted: you, your agent, an Admin, a review, or another person (#1679)', async () => {
    const w = await setup();
    const own = { kind: 'person', id: String(w.ed.person.id), name: 'Ed' } as const;
    const agentRow = await w.storage.brain.trashMemory(w.a.id, AGENT, NOW + 10);
    const review = await w.storage.brain.trashMemory(w.g.id, { kind: 'review', id: 'run1', name: 'worker' }, NOW + 11, undefined, 'It says the same as another memory.');
    const admin = await make(w, 'by an admin');
    await w.storage.brain.trashMemory(admin.id, { kind: 'person', id: String(w.rita.person.id), name: 'Rita' }, NOW + 12, undefined, 'held a password hint');
    const mine = await make(w, 'by me');
    await w.storage.brain.trashMemory(mine.id, own, NOW + 13);
    const other = await make(w, 'by a person');
    await w.storage.brain.trashMemory(other.id, { kind: 'person', id: String(w.dana.person.id), name: 'Dana' }, NOW + 14);
    expect(agentRow.state).toBe('trashed');
    expect(review.trashReason).toBe('It says the same as another memory.');
    const kinds = Object.fromEntries((await w.as.ed.get(`${BRAIN}/trash`)).body.rows.map((r: { id: string; trashedByKind: string }) => [r.id, r.trashedByKind]));
    expect(kinds).toEqual({ [w.a.id]: 'agent', [w.g.id]: 'review', [admin.id]: 'admin', [mine.id]: 'you', [other.id]: 'person' });
    // The page of one deleted memory says the same.
    expect((await w.as.ed.get(`${BRAIN}/memories/${admin.id}`)).body.memory).toMatchObject({ trashedByKind: 'admin', trashedByName: 'Rita', trashReason: 'held a password hint' });
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.a.id}`)).body.memory).toMatchObject({ trashedByKind: 'agent' });
    // A deleted memory that a living one replaces names it, for Compare the two; one nothing replaces names none.
    expect((await w.as.ed.get(`${BRAIN}/memories/${w.a.id}`)).body.memory).not.toHaveProperty('duplicateOf');
    const keeper = await make(w, 'keeper');
    await w.storage.brain.addEdge({ kind: 'supersedes', fromId: keeper.id, toId: other.id, by: own }, NOW + 20);
    expect((await w.as.ed.get(`${BRAIN}/memories/${other.id}`)).body.memory).toMatchObject({ duplicateOf: { id: keeper.id, name: 'keeper' } });
  });

  it("does not call another maintainer's agent, review or Admin-as-maintainer delete of a project memory yours or an Admin's (#1679)", async () => {
    const w = await setup();
    const one = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('by an agent'), author: AGENT }, NOW + 5);
    const two = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('by a review'), author: AGENT }, NOW + 6);
    const three = await w.storage.brain.createMemory({ kind: 'project', projectId: w.shop.id, content: text('by an admin maintainer'), author: AGENT }, NOW + 7);
    await w.storage.brain.trashMemory(one.id, { kind: 'agent', id: '99', name: 'dana-agent' }, NOW + 10);
    await w.storage.brain.trashMemory(two.id, { kind: 'review', id: 'run9', name: 'dana-review' }, NOW + 11);
    await w.storage.brain.trashMemory(three.id, { kind: 'person', id: String(w.rita.person.id), name: 'Rita' }, NOW + 12);
    const rows = (await w.as.ed.get(`${BRAIN}/trash`)).body.rows as { id: string; trashedByKind: string }[];
    expect(Object.fromEntries(rows.map((r) => [r.id, r.trashedByKind]))).toEqual({ [one.id]: 'person', [two.id]: 'person', [three.id]: 'person' });
    expect((await w.as.ed.get(`${BRAIN}/memories/${three.id}`)).body.memory).toMatchObject({ trashedByKind: 'person' });
  });

  it('lists a project memory a maintainer removed in Recently deleted and the overview count, to the maintainers only, and restores it into its project (#1672)', async () => {
    const w = await setup();
    const url = `${BRAIN}/memories/${w.shared.id}`;
    expect((await w.as.ed.delete(`${url}?version=${w.shared.versionId}`).set(H)).body).toMatchObject({ ok: true, id: w.shared.id });
    // A second removal of the same memory is not found, and is not logged again.
    expect((await w.as.ed.delete(`${url}?version=${w.shared.versionId}`).set(H)).status).toBe(404);
    const trash = await w.as.ed.get(`${BRAIN}/trash`);
    expect(trash.body.rows).toEqual([expect.objectContaining({ id: w.shared.id, name: 'shared deploy', kind: 'project', trashedByName: 'Ed' })]);
    expect(trash.body.total).toBe(1);
    expect((await w.as.ed.get(`${BRAIN}/overview`)).body.trash).toBe(1);
    // A member who does not maintain the project, and an Admin who is not a member, do not see it, and cannot open or restore it.
    for (const who of [w.as.dana, w.as.root]) {
      expect((await who.get(`${BRAIN}/trash`)).body.rows).toEqual([]);
      expect((await who.get(`${BRAIN}/overview`)).body.trash).toBe(0);
    }
    expect((await w.as.dana.get(url)).status).toBe(404);
    expect((await w.as.dana.post(`${url}/restore`).set(H)).status).toBe(404);
    expect((await w.as.ed.get(url)).body.memory).toMatchObject({ state: 'trashed', kind: 'project', endsAt: NOW + 30 * 86_400_000 });
    expect((await w.as.ed.post(`${url}/restore`).set(H)).body).toMatchObject({ ok: true, state: 'active' });
    expect((await w.as.ed.get(`${BRAIN}/trash`)).body.rows).toEqual([]);
    expect((await w.as.dana.get(url)).status).toBe(200);
    expect((await w.as.ed.get(url)).body.versions).toHaveLength(1);
  });

  it('marks a memory checked, pins and unpins it so that it leads the list, and moves it to another project or to Global', async () => {
    const w = await setup();
    const url = `${BRAIN}/memories/${w.a.id}`;
    expect((await w.as.ed.post(`${url}/checked`).set(H)).body).toMatchObject({ ok: true, checkedAt: NOW });
    expect((await w.as.ed.get(url)).body.memory).toMatchObject({ checkedAt: NOW, checkedByName: 'Ed' });
    expect((await w.as.ed.post(`${url}/pin`).set(H).send({ pinned: 'yes' })).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.ed.post(`${url}/pin`).set(H).send({ pinned: true })).body).toMatchObject({ ok: true, pinned: true });
    expect((await w.as.ed.get(`${BRAIN}/memories`)).body.rows.map((r: { name: string; pinned: boolean }) => [r.name, r.pinned])[0]).toEqual(['a tabs', true]);
    expect((await w.as.ed.post(`${url}/pin`).set(H).send({ pinned: false })).body).toMatchObject({ pinned: false });
    expect((await w.as.ed.post(`${url}/move`).set(H).send({ project: null })).body).toMatchObject({ ok: true, projectId: null });
    expect((await w.as.ed.post(`${url}/move`).set(H).send({ project: w.shop.id })).body).toMatchObject({ projectId: w.shop.id });
    expect((await w.as.ed.post(`${url}/move`).set(H).send({ project: w.shop.id + 9 })).body).toMatchObject({ code: 'not-a-member' });
    expect((await w.as.ed.post(`${url}/move`).set(H).send({ project: 'x' })).body).toMatchObject({ code: 'invalid' });
    expect((await w.as.dana.post(`${url}/pin`).set(H).send({ pinned: true })).status).toBe(404);
    expect((await w.as.ed.post(`${BRAIN}/memories/${w.shared.id}/pin`).set(H).send({ pinned: true })).body).toMatchObject({ code: 'not-a-maintainer' });
  });
});

describe('Copy to my memories (#1674)', () => {
  it("makes the reader's own personal copy of a project memory in the same project, and refuses their own memory, a memory they cannot read and a bad id", async () => {
    const w = await setup();
    const res = await w.as.dana.post(`${BRAIN}/memories/${w.shared.id}/copy`).set(H).send({});
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, projectId: w.shop.id });
    const copy = await w.as.dana.get(`${BRAIN}/memories/${res.body.id}`);
    expect(copy.body.memory).toMatchObject({ kind: 'personal', name: 'shared deploy', body: 'the body of shared deploy', mine: true, project: { id: w.shop.id } });
    expect((await w.as.dana.post(`${BRAIN}/memories/${w.danas.id}/copy`).set(H).send({})).status).toBe(400);
    // An Admin who is a member reads the project memory as a maintainer to copy it: the Admin log has the read, and no one is told.
    const note = vi.spyOn(w.fleet.projectReads, 'note');
    expect((await w.as.rita.post(`${BRAIN}/memories/${w.shared.id}/copy`).set(H).send({})).status).toBe(200);
    expect(note).toHaveBeenCalledWith(expect.objectContaining({ admin: true }), w.shop.id, { kind: 'memories' });
    expect((await w.as.dana.post(`${BRAIN}/memories/${w.a.id}/copy`).set(H).send({})).body).toMatchObject({ code: 'not-found' });
    expect((await w.as.dana.post(`${BRAIN}/memories/nope/copy`).set(H).send({})).status).toBe(404);
    await w.storage.brain.trashMemory(w.a.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW + 40);
    expect((await w.as.ed.post(`${BRAIN}/memories/${w.a.id}/copy`).set(H).send({})).body).toMatchObject({ code: 'not-found' });
  });
});

describe('the live event', () => {
  it('carries a counter and the scope and nothing about a memory', async () => {
    const w = await setup();
    const seen: { rev: number; scope: string }[] = [];
    const real = (w.fleet as unknown as { emit: (make: () => unknown) => Promise<void> }).emit.bind(w.fleet);
    (w.fleet as unknown as { emit: (make: () => unknown) => Promise<void> }).emit = async (make) => {
      const out = (await make()) as [string, { rev: number; scope: string }] | null;
      if (out && out[0] === 'brain') seen.push(out[1]);
      return real(() => out as never);
    };
    await w.fleet.brainChanged([w.a.id]);
    await w.fleet.brainChanged([w.shared.id]);
    await w.fleet.brainChanged([]);
    const base = seen[0]!.rev;
    expect(seen.slice(0, 3)).toEqual([{ rev: base, scope: 'personal' }, { rev: base + 1, scope: 'project' }, { rev: base + 2, scope: 'project' }]);
    expect(Object.keys(seen[0]!).sort()).toEqual(['rev', 'scope']);
    const edit = await w.as.ed.post(`${BRAIN}/memories/${w.a.id}/pin`).set(H).send({ pinned: true });
    expect(edit.status).toBe(200);
    await w.storage.brain.saveMemory(w.a.id, { version: w.a.versionId!, content: text('a tabs', 'feedback', { body: 'changed' }), author: AGENT }, NOW + 9);
    expect(seen.length).toBeGreaterThanOrEqual(5);
  });
});
