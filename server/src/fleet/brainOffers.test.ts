// A memory offered to one member, over HTTP (#1405, SPEC 13.3, 13.7, 13.9, 13.11 and 13.13, DECISIONS 82): an offer is bound to the version the sender picked, read by its recipient alone and found by no tool and no search; accepting
// makes a new personal memory of the recipient's with its source; the sender is never told how an offer ended; a block is not revealed; and a purge leaves no text in any offer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { BRAIN } from '../storage/features.js';
import { createLogger } from '../logging/logger.js';
import type { BrainContentIn } from '../storage/brainRows.js';
import { OFFERS_OPEN_MAX, OFFER_DAYS } from '../storage/brainOfferRows.js';
import { sweepBrainMemory } from './sweeper.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const H = { 'X-Podium-Respond': '1' };
const WEB = '/api/fleet/respond/brain';
const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: `about ${name}`, body: `the body of ${name}`, tags: ['style'], resources: [], ...over });
/** A made-up key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
const quiet = createLogger({ format: 'json', level: 'debug', write: () => {} });

/**
 * Crew has the project `shop`: Dana, Mara, Ed and Rita (an Admin) are members. Eve is in no group and Root is an Admin in no group. The `lab` project is assigned to the group Labs, whose members are Dana and Mara.
 */
async function setup() {
  let now = NOW;
  const logLines: string[] = [];
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => now, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), logger: createLogger({ format: 'json', level: 'debug', write: (line) => void logLines.push(line) }), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const labs = await people.createGroup('Labs');
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed', [crew.id]);
  const dana = await people.createPerson('Dana', [crew.id, labs.id]);
  const mara = await people.createPerson('Mara', [crew.id, labs.id]);
  const rita = await people.createPerson('Rita', [admins.id, crew.id]);
  const root = await people.createPerson('Root', [admins.id]);
  const eve = await people.createPerson('Eve');
  await fleet.features.setFeature(BRAIN, true);
  const shop = await storage.projects.create('shop', NOW);
  const lab = await storage.projects.create('lab', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.assignGroup(lab.id, labs.id, NOW);

  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), mara: await signIn('Mara', mara.token), rita: await signIn('Rita', rita.token), root: await signIn('Root', root.token), eve: await signIn('Eve', eve.token), secret: await signIn('Admin', SECRET) };
  type Who = keyof typeof as;
  const mine = (personId: number, name: string, over: Partial<BrainContentIn> = {}, projectId: number | null = shop.id) =>
    storage.brain.createMemory({ kind: 'personal', ownerId: personId, projectId, content: text(name, over), author: { kind: 'person', id: String(personId), name: 'owner' } }, now);
  /** The route that offers a memory of Dana's to a person. */
  const offer = (who: Who, memoryId: string, to: number, version: string) => as[who].post(`${WEB}/memories/${memoryId}/offers`).set(H).send({ to, version });
  /** A memory of Dana's, offered to Mara, in one step. */
  const tick = (ms: number) => (now += ms);
  const offered = async (name = 'prefer tabs', over: Partial<BrainContentIn> = {}) => {
    const m = await mine(dana.person.id, name, over);
    const out = await offer('dana', m.id, mara.person.id, m.versionId!);
    expect(out.status).toBe(201);
    // Each offer is made a moment after the last, so the lists have one order.
    tick(1);
    return { m, id: out.body.offer.id as string, out };
  };
  const inbox = async (who: Who) => (await as[who].get(`${WEB}/offers`)).body as { total: number; rows: { id: string; name: string; from: { id: number; name: string }; project: string }[] };
  const notices = async (who: Who) => (await as[who].get(`${WEB}/project-notices`)).body.notices as { head: string; rest: string; kind: string; link: { label: string; page: string; offerId?: string } | null }[];
  const log = async (personId: number) => {
    await fleet.memoryLog.flush();
    return (await storage.brain.personLog(personId)).rows.map((r) => [r.act, r.memoryId, r.ownerId, r.personId] as const);
  };
  return { logLines, app, storage, fleet, people, crew, labs, as, signIn, ed, dana, mara, rita, root, eve, shop, lab, mine, offer, offered, inbox, notices, log, tick, now: () => now };
}
type W = Awaited<ReturnType<typeof setup>>;

/** The memories a person owns, as the store holds them. */
const ownedBy = async (w: W, personId: number) => (await w.storage.brain.listMemories({ kind: 'personal', ownerId: personId }, { pageSize: 100 })).rows;

describe('offering a memory', () => {
  it('is bound to the version the sender picked, waits in the recipient\'s Inbox without its text, and the sender sees it waiting', async () => {
    const w = await setup();
    const { m, id, out } = await w.offered('prefer tabs');
    expect(out.body.offer).toEqual({ id, memoryId: m.id, memoryName: 'prefer tabs', versionAt: NOW, projectId: w.shop.id, project: 'shop', to: { id: w.mara.person.id, name: 'Mara' }, at: NOW, expiresAt: NOW + OFFER_DAYS * DAY, state: 'waiting' });
    expect(out.headers['cache-control']).toBe('no-store');
    // The Inbox lists what it is and who sent it, never its text.
    const box = await w.inbox('mara');
    expect(box.total).toBe(1);
    expect(box.rows[0]).toEqual({ id, from: { id: w.dana.person.id, name: 'Dana' }, projectId: w.shop.id, project: 'shop', at: NOW, expiresAt: NOW + OFFER_DAYS * DAY, type: 'feedback', name: 'prefer tabs', description: 'about prefer tabs', tags: ['style'] });
    expect(JSON.stringify(box)).not.toContain('the body of prefer tabs');
    // The recipient reads the whole text.
    const detail = await w.as.mara.get(`${WEB}/offers/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.offer).toMatchObject({ id, body: 'the body of prefer tabs', versionId: m.versionId, resources: [] });
    // Nobody else reads it, the sender included: it is the recipient's alone.
    for (const who of ['dana', 'ed', 'rita', 'eve'] as const) expect(await w.as[who].get(`${WEB}/offers/${id}`)).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect((await w.inbox('dana')).total).toBe(0);
    const sent = await w.as.dana.get(`${WEB}/offers/sent`);
    expect(sent.body).toMatchObject({ ok: true, total: 1, limit: OFFERS_OPEN_MAX, rows: [{ id, memoryId: m.id, memoryName: 'prefer tabs', versionAt: NOW, to: { name: 'Mara' }, state: 'waiting' }] });
    expect(JSON.stringify(sent.body)).not.toContain('the body of prefer tabs');
    // The offer holds the version it was bound to: a later change of the memory changes nothing in it.
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('prefer tabs', { body: 'changed' }), author: { kind: 'person', id: '1', name: 'Dana' } }, NOW + 1);
    expect((await w.as.mara.get(`${WEB}/offers/${id}`)).body.offer.body).toBe('the body of prefer tabs');
    // The sender's own log has the offer, and an open of their memory, and nothing else.
    expect((await w.log(w.dana.person.id)).filter(([act]) => act.startsWith('offer')).map(([act, memory]) => [act, memory])).toEqual([['offer', m.id]]);
    expect((await w.storage.brain.personLog(w.dana.person.id)).rows.find((r) => r.act === 'offer')).toMatchObject({ memoryName: 'prefer tabs' });
    // A personal memory shows only in its owner's log: the project's record, which its maintainers read, holds no offer line (SPEC 13.13).
    expect((await w.storage.brain.projectLog(w.shop.id)).rows.filter((r) => r.act.startsWith('offer'))).toEqual([]);
  });

  it('tells the recipient in the console and in the reporter, in words that hold no memory text, and takes the notice back when the offer is withdrawn', async () => {
    const w = await setup();
    const { id } = await w.offered('prefer tabs');
    const told = await w.notices('mara');
    expect(told).toEqual([expect.objectContaining({ kind: 'offer-new', head: 'Dana offered you a memory in shop.', rest: 'It waits in your Inbox for 30 days. Nothing reaches your agents until you save it.', link: { label: 'Open the Inbox', page: 'offer', projectId: w.shop.id, offerId: id } })]);
    expect(JSON.stringify(told)).not.toContain('prefer tabs');
    expect((await w.fleet.projectNotices.callouts(w.mara.person.id)).map((c) => c.text)).toEqual(['Dana offered you a memory in shop. It waits in your Inbox in the console for 30 days, and nothing reaches your agents until you save it.']);
    // The sender is told nothing, and no one else is.
    expect(await w.notices('dana')).toEqual([]);
    expect(await w.notices('ed')).toEqual([]);
    expect((await w.as.dana.delete(`${WEB}/offers/${id}`).set(H)).status).toBe(200);
    expect(await w.notices('mara')).toEqual([]);
    expect((await w.inbox('mara')).total).toBe(0);
    expect((await w.as.mara.get(`${WEB}/offers/${id}`)).status).toBe(404);
    expect((await w.log(w.dana.person.id)).map(([act]) => act)).toContain('offer-withdraw');
    // It cannot be withdrawn twice, nor by anyone else.
    expect((await w.as.dana.delete(`${WEB}/offers/${id}`).set(H)).status).toBe(404);
  });

  it('is refused for a Global memory, another person\'s memory, a stale version, oneself, a person who is not a member, a bad body and a project the sender left', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'tabs');
    const post = (who: 'dana' | 'ed', id: string, body: unknown) => w.as[who].post(`${WEB}/memories/${id}/offers`).set(H).send(body as object);
    const global = await w.mine(w.dana.person.id, 'about me', {}, null);
    expect(await post('dana', global.id, { to: w.mara.person.id, version: global.versionId })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await post('ed', m.id, { to: w.mara.person.id, version: m.versionId })).toMatchObject({ status: 404, body: { code: 'not-found' } });
    expect(await post('dana', 'no-such-memory', { to: w.mara.person.id, version: 'v' })).toMatchObject({ status: 404 });
    expect(await post('dana', m.id, { to: w.mara.person.id, version: 'an-old-version' })).toMatchObject({ status: 409, body: { code: 'version-mismatch' } });
    expect(await post('dana', m.id, { to: w.dana.person.id, version: m.versionId })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    // Eve is in no group, Root is an Admin who is not a member, and 9999 is no one: none is a member of shop.
    for (const to of [w.eve.person.id, w.root.person.id, 9999]) expect(await post('dana', m.id, { to, version: m.versionId })).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    for (const bad of [null, [], { to: 'mara', version: m.versionId }, { to: 1.5, version: m.versionId }, { to: 0, version: m.versionId }, { to: w.mara.person.id }, { to: w.mara.person.id, version: '' }]) {
      expect(await post('dana', m.id, bad)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    }
    // A memory of the lab project, offered by someone who is no longer a member of it.
    const inLab = await w.mine(w.dana.person.id, 'lab rule', {}, w.lab.id);
    await w.storage.projects.unassignGroup(w.lab.id, w.labs.id, NOW);
    expect(await post('dana', inLab.id, { to: w.mara.person.id, version: inLab.versionId })).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    // A trashed memory is not offered.
    await w.storage.brain.trashMemory(m.id, { kind: 'person', id: String(w.dana.person.id), name: 'Dana' }, NOW + 1);
    expect(await post('dana', m.id, { to: w.mara.person.id, version: m.versionId })).toMatchObject({ status: 404 });
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.total).toBe(0);
  });

  it('refuses text that looks like a secret, as a save does, and stores nothing', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'deploys', { body: `the key is ${KEY}` });
    const out = await w.offer('dana', m.id, w.mara.person.id, m.versionId!);
    expect([out.status, out.body.code]).toEqual([422, 'secret-found']);
    expect(JSON.stringify(out.body)).not.toContain(KEY);
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.total).toBe(0);
  });

  it('is refused while the brain is off, for offering and for accepting', async () => {
    const w = await setup();
    const { id } = await w.offered();
    await w.fleet.features.setFeature(BRAIN, false);
    const m = await w.mine(w.dana.person.id, 'more');
    expect(await w.offer('dana', m.id, w.mara.person.id, m.versionId!)).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    expect(await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({})).toMatchObject({ status: 403, body: { code: 'brain-off' } });
    await w.fleet.features.setFeature(BRAIN, true);
    expect((await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(201);
  });

  it('holds at most 20 that wait for a sender, and frees a place when one is withdrawn', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'tabs');
    const ids: string[] = [];
    for (let i = 0; i < OFFERS_OPEN_MAX; i++) {
      const out = await w.offer('dana', m.id, i % 2 === 0 ? w.mara.person.id : w.ed.person.id, m.versionId!);
      expect(out.status).toBe(201);
      ids.push(out.body.offer.id);
    }
    const over = await w.offer('dana', m.id, w.mara.person.id, m.versionId!);
    expect([over.status, over.body.code, over.body.limit]).toEqual([422, 'over-limit', 'offers']);
    expect((await w.as.dana.delete(`${WEB}/offers/${ids[0]}`).set(H)).status).toBe(200);
    expect((await w.offer('dana', m.id, w.mara.person.id, m.versionId!)).status).toBe(201);
    // Another sender is not held back, and answered offers do not count.
    const other = await w.mine(w.mara.person.id, 'mara rule');
    expect((await w.offer('mara', other.id, w.dana.person.id, other.versionId!)).status).toBe(201);
    expect((await w.as.mara.post(`${WEB}/offers/${ids[2]}/decline`).set(H)).status).toBe(200);
    expect((await w.as.dana.get(`${WEB}/offers/sent?pageSize=100`)).body.total).toBe(OFFERS_OPEN_MAX);
    expect((await w.offer('dana', m.id, w.mara.person.id, m.versionId!)).status).toBe(201);
  });
});

describe('accepting an offer', () => {
  it('makes a new personal memory of the recipient\'s, in the project, with its source, its author and its approver, and the sender is not told', async () => {
    const w = await setup();
    const { m, id } = await w.offered('prefer tabs', { resources: [{ name: 'notes', description: 'more', content: 'resource text' }] });
    const out = await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({});
    expect(out.status).toBe(201);
    const copy = (await w.storage.brain.memoryView(out.body.memory.id))!;
    expect(out.body.memory).toEqual({ id: copy.id, projectId: w.shop.id, versionId: copy.versionId });
    expect(copy).toMatchObject({ kind: 'personal', ownerId: w.mara.person.id, projectId: w.shop.id, state: 'active', sourceMemory: m.id, sourceVersion: m.versionId, writtenBy: `person:${w.dana.person.id}`, writtenByName: 'Dana', approvedBy: `person:${w.mara.person.id}` });
    expect(copy.current!.content).toMatchObject({ type: 'feedback', name: 'prefer tabs', description: 'about prefer tabs', body: 'the body of prefer tabs', tags: ['style'] });
    expect(copy.current!.content.resources.map((r) => [r.name, r.content])).toEqual([['notes', 'resource text']]);
    // The sender's memory is unchanged and still theirs.
    expect((await w.storage.brain.memoryView(m.id))).toMatchObject({ ownerId: w.dana.person.id, versionId: m.versionId, state: 'active' });
    expect((await ownedBy(w, w.dana.person.id)).map((r) => r.id)).toEqual([m.id]);
    // The offer is answered: gone from the Inbox, its notice taken back, and it cannot be answered again.
    expect((await w.inbox('mara')).total).toBe(0);
    expect(await w.notices('mara')).toEqual([]);
    for (const path of ['accept', 'decline', 'block']) expect((await w.as.mara.post(`${WEB}/offers/${id}/${path}`).set(H).send({})).status).toBe(404);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'accepted', content: null });
    // The sender sees it closed, as for a decline, and in no line of their log.
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.rows[0].state).toBe('closed');
    expect((await w.log(w.dana.person.id)).map(([act]) => act).filter((a) => a.startsWith('offer'))).toEqual(['offer']);
    expect(await w.log(w.mara.person.id)).toContainEqual(['offer-accept', copy.id, w.mara.person.id, w.mara.person.id]);
  });

  it('keeps the description, the tags and the text the recipient changed first, and the sender\'s memory does not change', async () => {
    const w = await setup();
    const { m, id } = await w.offered();
    const out = await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({ description: 'my words', tags: ['mine', 'Web'], body: 'my own text' });
    expect(out.status).toBe(201);
    expect((await w.storage.brain.memoryView(out.body.memory.id))!.current!.content).toMatchObject({ name: 'prefer tabs', description: 'my words', tags: ['mine', 'web'], body: 'my own text' });
    expect((await w.storage.brain.memoryView(m.id))!.current!.content.body).toBe('the body of prefer tabs');
  });

  it('makes the copy in the project the recipient chose, or Global for a user or feedback memory, and refuses a project they are not a member of or a Global one of another type', async () => {
    const w = await setup();
    const accept = (id: string, body: unknown) => w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send(body as object);
    const first = await w.offered('into lab');
    const out = await accept(first.id, { project: w.lab.id });
    expect(out.status).toBe(201);
    expect(out.body.memory.projectId).toBe(w.lab.id);
    expect(await w.storage.brain.memoryView(out.body.memory.id)).toMatchObject({ kind: 'personal', ownerId: w.mara.person.id, projectId: w.lab.id });
    const second = await w.offered('into global');
    const global = await accept(second.id, { project: null });
    expect(global.status).toBe(201);
    expect(global.body.memory.projectId).toBeNull();
    expect(await w.storage.brain.memoryView(global.body.memory.id)).toMatchObject({ ownerId: w.mara.person.id, projectId: null });
    // A person in no group of a project cannot save into it, a bad id is refused, and a project memory is never Global.
    const third = await w.offered('not mine');
    const outside = await w.storage.projects.create('elsewhere', NOW);
    expect(await accept(third.id, { project: outside.id })).toMatchObject({ status: 403, body: { code: 'not-a-member' } });
    for (const bad of ['lab', 0, 1.5]) expect(await accept(third.id, { project: bad })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    const ref = await w.offered('a reference', { type: 'reference' });
    expect(await accept(ref.id, { project: null })).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect((await w.inbox('mara')).total).toBe(2);
    expect((await accept(third.id, {})).body.memory.projectId).toBe(w.shop.id);
  });

  it('lists the tags the person has used, with their counts, for the tag editor, and the admin secret has none', async () => {
    const w = await setup();
    await w.mine(w.mara.person.id, 'one', { tags: ['alpha', 'beta'] });
    await w.mine(w.mara.person.id, 'two', { tags: ['alpha'] });
    const out = await w.as.mara.get(`${WEB}/offer-tags`);
    expect(out.status).toBe(200);
    expect(out.body.tags).toEqual(expect.arrayContaining([{ tag: 'alpha', count: 2 }, { tag: 'beta', count: 1 }]));
    expect((await w.as.eve.get(`${WEB}/offer-tags`)).body.tags).toEqual([]);
  });

  it('refuses a change of the name, the type or the resources, or a secret in the new text, and leaves the offer waiting', async () => {
    const w = await setup();
    const { id } = await w.offered();
    const accept = (body: unknown) => w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send(body as object);
    for (const bad of [{ name: 'other' }, { type: 'project' }, { resources: [] }, { links: [{ kind: 'related', memory: 'x' }] }, { body: 5 }]) expect(await accept(bad)).toMatchObject({ status: 400, body: { code: 'invalid' } });
    expect(await accept({ body: `the key is ${KEY}` })).toMatchObject({ status: 422, body: { code: 'secret-found' } });
    expect((await w.inbox('mara')).total).toBe(1);
    expect(await ownedBy(w, w.mara.person.id)).toEqual([]);
    expect((await accept({})).status).toBe(201);
  });

  it('leaves the offer waiting when the copy cannot be made, and makes none when the person is over their limit', async () => {
    const w = await setup();
    const { id } = await w.offered();
    await w.storage.brain.setBrainLimits({ perPerson: 1 }, NOW);
    await w.mine(w.mara.person.id, 'one already');
    const out = await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({});
    expect([out.status, out.body.code]).toEqual([422, 'over-limit']);
    expect((await w.inbox('mara')).total).toBe(1);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'open' });
    expect((await ownedBy(w, w.mara.person.id)).length).toBe(1);
  });

  it('is only for the recipient, and is not for a person who stopped being a member of the project, whose offer is voided', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'lab rule', {}, w.lab.id);
    const out = await w.offer('dana', m.id, w.mara.person.id, m.versionId!);
    expect(out.status).toBe(201);
    const id = out.body.offer.id as string;
    for (const who of ['dana', 'ed', 'rita', 'eve'] as const) expect((await w.as[who].post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(404);
    expect((await w.inbox('mara')).total).toBe(1);
    expect((await w.notices('mara')).map((n) => n.link?.offerId)).toEqual([id]);
    await w.storage.projects.unassignGroup(w.lab.id, w.labs.id, NOW);
    expect((await w.inbox('mara')).total).toBe(0);
    // The notice of the voided offer is taken back with it, so its link does not open "No such offer" (#1667).
    expect(await w.notices('mara')).toEqual([]);
    expect((await w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(404);
    expect((await w.as.mara.get(`${WEB}/offers/${id}`)).status).toBe(404);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'voided', content: null });
    expect(await ownedBy(w, w.mara.person.id)).toEqual([]);
    // The sender sees it closed.
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.rows[0].state).toBe('closed');
  });
});

describe('declining, blocking and expiry', () => {
  it('a decline leaves the Inbox and nothing is saved, and the sender sees it closed, as for any other end', async () => {
    const w = await setup();
    const { id } = await w.offered();
    expect((await w.as.mara.post(`${WEB}/offers/${id}/decline`).set(H)).body).toEqual({ ok: true });
    expect((await w.inbox('mara')).total).toBe(0);
    expect(await w.notices('mara')).toEqual([]);
    expect(await ownedBy(w, w.mara.person.id)).toEqual([]);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'declined', content: null });
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.rows[0]).toMatchObject({ state: 'closed' });
    expect((await w.as.dana.delete(`${WEB}/offers/${id}`).set(H))).toMatchObject({ status: 409, body: { code: 'already-decided' } });
    expect(await w.log(w.mara.person.id)).toContainEqual(['offer-decline', null, w.mara.person.id, w.mara.person.id]);
    expect((await w.log(w.dana.person.id)).map(([act]) => act).filter((a) => a.startsWith('offer'))).toEqual(['offer']);
  });

  it('blocking a sender declines what waits from them, and what they offer after goes nowhere while the route answers as it always does', async () => {
    const w = await setup();
    const first = await w.offered('one');
    const second = await w.offered('two');
    const edM = await w.mine(w.ed.person.id, 'ed rule');
    const fromEd = await w.offer('ed', edM.id, w.mara.person.id, edM.versionId!);
    expect(fromEd.status).toBe(201);
    const blocked = await w.as.mara.post(`${WEB}/offers/${first.id}/block`).set(H);
    expect(blocked.body).toEqual({ ok: true, blocked: { personId: w.dana.person.id, name: 'Dana' } });
    expect((await w.inbox('mara')).rows.map((r) => r.from.name)).toEqual(['Ed']);
    expect(await w.notices('mara').then((n) => n.map((x) => x.head))).toEqual(['Ed offered you a memory in shop.']);
    expect((await w.storage.brainOffers.getOffer(second.id))).toMatchObject({ state: 'declined' });
    expect((await w.as.mara.get(`${WEB}/blocks`)).body).toEqual({ ok: true, blocked: [{ personId: w.dana.person.id, name: 'Dana', at: expect.any(Number) }] });
    expect(await w.log(w.mara.person.id)).toContainEqual(['offer-block', null, w.mara.person.id, w.mara.person.id]);
    // The next offer from Dana is accepted by the route, the sender sees it waiting, and nothing reaches Mara: no Inbox line, no notice, no callout and no text.
    const again = await w.offered('three');
    expect(again.out.body.offer.state).toBe('waiting');
    expect((await w.inbox('mara')).rows.map((r) => r.from.name)).toEqual(['Ed']);
    expect(await w.notices('mara').then((n) => n.length)).toBe(1);
    expect((await w.fleet.projectNotices.callouts(w.mara.person.id)).length).toBe(1);
    expect((await w.as.mara.get(`${WEB}/offers/${again.id}`)).status).toBe(404);
    expect((await w.storage.brainOffers.getOffer(again.id))).toMatchObject({ state: 'blocked', content: null });
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.rows.map((r: { state: string }) => r.state)).toEqual(['waiting', 'closed', 'closed']);
    // The sender cannot tell: the offer to a person who blocked them and one to a person who did not look the same, and a withdrawal works.
    expect((await w.as.dana.delete(`${WEB}/offers/${again.id}`).set(H)).status).toBe(200);
    // Unblocking lets what is offered after reach the person again, and says so only to them.
    expect((await w.as.mara.delete(`${WEB}/blocks/${w.dana.person.id}`).set(H)).body).toEqual({ ok: true });
    expect((await w.as.mara.delete(`${WEB}/blocks/${w.dana.person.id}`).set(H)).status).toBe(404);
    expect((await w.as.mara.delete(`${WEB}/blocks/abc`).set(H)).status).toBe(400);
    expect((await w.as.mara.get(`${WEB}/blocks`)).body.blocked).toEqual([]);
    await w.offered('four');
    expect((await w.inbox('mara')).total).toBe(2);
  });

  it('lapses after 30 days with no text, tells the recipient in their own log and the sender in none, and removes the row 30 days on', async () => {
    const w = await setup();
    const { id } = await w.offered();
    // One more offer, from Ed to a person who blocked him: it holds no text and goes nowhere, and lapses without a line for anyone.
    await w.storage.brainOffers.block(w.mara.person.id, w.ed.person.id, 'Ed', NOW + 1);
    const edM = await w.mine(w.ed.person.id, 'ed rule');
    const hidden = (await w.offer('ed', edM.id, w.mara.person.id, edM.versionId!)).body.offer.id as string;
    expect(await w.storage.brainOffers.getOffer(hidden)).toMatchObject({ state: 'blocked' });
    const lapsed: unknown[] = [];
    const sweep = (at: number) => sweepBrainMemory(w.storage, quiet, at, () => undefined, async (e) => void (lapsed.push(...e), await w.fleet.offersLapsed(e)));
    await sweep(NOW + OFFER_DAYS * DAY - 1);
    expect((await w.inbox('mara')).total).toBe(1);
    w.tick(OFFER_DAYS * DAY);
    // Lapsed even before the sweep reaches it: it is not in the Inbox and cannot be answered. The sign-ins lapsed with the 30 days too.
    const [mara, dana, ed] = [await w.signIn('Mara', w.mara.token), await w.signIn('Dana', w.dana.token), await w.signIn('Ed', w.ed.token)];
    expect((await mara.get(`${WEB}/offers`)).body.total).toBe(0);
    expect((await mara.post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(404);
    expect((await dana.get(`${WEB}/offers/sent`)).body.rows.map((r: { state: string }) => r.state)).toEqual(['closed']);
    expect((await ed.get(`${WEB}/offers/sent`)).body.rows.map((r: { state: string }) => r.state)).toEqual(['closed']);
    await sweep(w.now());
    expect(lapsed).toEqual([{ id, recipientId: w.mara.person.id, projectId: w.shop.id }]);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'expired', content: null });
    expect(await w.log(w.mara.person.id)).toContainEqual(['offer-expire', null, w.mara.person.id, null]);
    expect((await w.log(w.mara.person.id)).filter(([act]) => act === 'offer-expire').length).toBe(1);
    expect((await w.log(w.dana.person.id)).map(([act]) => act).filter((a) => a.startsWith('offer'))).toEqual(['offer']);
    expect((await mara.get(`${WEB}/project-notices`)).body.notices).toEqual([]);
    await sweep(w.now() + 30 * DAY + 1);
    expect(await w.storage.brainOffers.getOffer(id)).toBeUndefined();
    expect(await w.storage.brainOffers.getOffer(hidden)).toBeUndefined();
  });
});

describe('the loose ends of an offer (#1667)', () => {
  it('names the memory in the sent list, from the memory itself in every state, so nothing shows how an offer ended or that it was blocked', async () => {
    const w = await setup();
    const { m } = await w.offered('prefer tabs');
    // A person who blocked the sender gets nothing, and the sender's list reads the same as for any other.
    const blockedOne = await w.mine(w.dana.person.id, 'blocked one');
    const blocker = await w.offer('dana', blockedOne.id, w.ed.person.id, blockedOne.versionId!);
    await w.as.ed.post(`${WEB}/offers/${blocker.body.offer.id}/block`).set(H);
    const again = await w.mine(w.dana.person.id, 'to the blocker');
    expect((await w.offer('dana', again.id, w.ed.person.id, again.versionId!)).status).toBe(201);
    // A rename after the offer shows in every row alike, whatever happened to the offer.
    await w.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('prefer tabs now', { body: 'changed' }), author: { kind: 'person', id: String(w.dana.person.id), name: 'Dana' } }, NOW + 1);
    const rows = (await w.as.dana.get(`${WEB}/offers/sent`)).body.rows as { memoryName: string; versionAt: number | null; state: string }[];
    expect(rows.map((r) => [r.memoryName, r.state]).sort()).toEqual([['blocked one', 'closed'], ['prefer tabs now', 'waiting'], ['to the blocker', 'waiting']]);
    // The date is the offered version's, whatever the offer's state and however the memory changed since: every row has one, and the renamed memory's is still the first version's.
    expect(rows.map((r) => r.versionAt)).toEqual(rows.map(() => expect.any(Number)));
    expect(rows.find((r) => r.memoryName === 'prefer tabs now')!.versionAt).toBe(NOW);
    // A memory in the trash still has its name, and a purged one has none (its offers are voided and hold no copy).
    await w.storage.brain.trashMemory(m.id, { kind: 'person', id: String(w.dana.person.id), name: 'Dana' }, NOW + 2);
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.rows.map((r: { memoryName: string }) => r.memoryName)).toContain('prefer tabs now');
    await w.storage.brain.purgeExposedSecret(m.id, { kind: 'person', id: '1', name: 'Root' }, NOW + 3);
    const purged = (await w.as.dana.get(`${WEB}/offers/sent`)).body.rows.find((r: { memoryId: string }) => r.memoryId === m.id);
    expect(purged).toMatchObject({ memoryName: '', versionAt: null, state: 'closed' });
  });

  it('a notice that cannot be sent does not fail the offer: it is stored, counts toward the limit, and the sender is not told', async () => {
    const w = await setup();
    const m = await w.mine(w.dana.person.id, 'deploys');
    vi.spyOn(w.fleet.projectNotices, 'tell').mockRejectedValue(new Error('the store is busy'));
    const out = await w.offer('dana', m.id, w.mara.person.id, m.versionId!);
    expect(out.status).toBe(201);
    expect(out.body.offer).toMatchObject({ state: 'waiting', memoryName: 'deploys', versionAt: NOW });
    expect(JSON.stringify(out.body)).not.toContain('busy');
    expect((await w.inbox('mara')).total).toBe(1);
    expect((await w.as.dana.get(`${WEB}/offers/sent`)).body.total).toBe(1);
    expect(w.logLines.join('\n')).toContain('brain.offer_notice_failed');
  });

  it('an accept and a withdraw at once never leave a memory of the recipient and a deleted offer', async () => {
    const w = await setup();
    let accepted = 0;
    for (let i = 0; i < 4; i++) {
      const { id } = await w.offered(`race ${i}`);
      const [accept, take] = await Promise.all([w.as.mara.post(`${WEB}/offers/${id}/accept`).set(H).send({}), w.as.dana.delete(`${WEB}/offers/${id}`).set(H)]);
      const row = await w.storage.brainOffers.getOffer(id);
      if (accept.status === 201) {
        expect([take.status, take.body.code]).toEqual([409, 'already-decided']);
        expect(row).toMatchObject({ state: 'accepted' });
        accepted++;
      } else {
        expect(take.status).toBe(200);
        expect(row).toBeUndefined();
      }
      expect(await w.notices('mara')).toEqual([]);
      // A copy exists exactly when its offer does: never a copy with a deleted offer.
      expect((await ownedBy(w, w.mara.person.id)).length).toBe(accepted);
    }
  });
});

describe('a purge, the Admin and the reporter', () => {
  it('a purge for an exposed secret leaves no text in any offer, voids the one that waited, and the offer cannot be read or accepted', async () => {
    const w = await setup();
    // The route refuses a secret, so an offer is made from a clean memory; the purge is what the store does for any memory whose text turned out to hold one.
    const clean = await w.mine(w.dana.person.id, 'deploys');
    const made = await w.offer('dana', clean.id, w.mara.person.id, clean.versionId!);
    const offerId = made.body.offer.id as string;
    const other = await w.mine(w.dana.person.id, 'other');
    const kept = await w.offer('dana', other.id, w.mara.person.id, other.versionId!);
    await w.storage.brain.purgeExposedSecret(clean.id, { kind: 'person', id: '1', name: 'Root' }, NOW + 5);
    expect(await w.storage.brainOffers.getOffer(offerId)).toMatchObject({ state: 'voided', content: null });
    expect((await w.as.mara.get(`${WEB}/offers/${offerId}`)).status).toBe(404);
    expect((await w.as.mara.post(`${WEB}/offers/${offerId}/accept`).set(H).send({})).status).toBe(404);
    expect((await w.inbox('mara')).rows.map((r) => r.id)).toEqual([kept.body.offer.id]);
    // The notice that named the memory is gone with it, and the other offer's stays.
    expect((await w.notices('mara')).map((n) => n.link?.offerId)).toEqual([kept.body.offer.id]);
    expect(await ownedBy(w, w.mara.person.id)).toEqual([]);
  });

  it('refuses the admin secret with owner-only on every route, and an Admin who is signed in reads only their own Inbox and none of anyone else\'s', async () => {
    const w = await setup();
    const { m, id } = await w.offered();
    const S = w.as.secret;
    const calls = [
      S.get(`${WEB}/offers`), S.get(`${WEB}/offers/sent`), S.get(`${WEB}/offers/${id}`), S.post(`${WEB}/offers/${id}/accept`).set(H).send({}), S.post(`${WEB}/offers/${id}/decline`).set(H),
      S.post(`${WEB}/offers/${id}/block`).set(H), S.delete(`${WEB}/offers/${id}`).set(H), S.get(`${WEB}/blocks`), S.delete(`${WEB}/blocks/1`).set(H), S.post(`${WEB}/memories/${m.id}/offers`).set(H).send({ to: 1, version: 'x' }),
      S.get(`${WEB}/projects/${w.shop.id}/offer-members`),
    ];
    for (const r of await Promise.all(calls)) expect([r.status, r.body.code]).toEqual([403, 'owner-only']);
    expect((await w.storage.brainOffers.getOffer(id))).toMatchObject({ state: 'open' });
    // An Admin who is a person is one like any other here: Rita reads her own Inbox, which is empty, and not Mara's offer.
    expect((await w.inbox('rita')).total).toBe(0);
    expect((await w.as.rita.get(`${WEB}/offers/${id}`)).status).toBe(404);
    expect((await w.as.rita.post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(404);
    expect((await request(w.app).get(`${WEB}/offers`)).status).toBe(401);
    expect((await request(w.app).post(`${WEB}/offers/${id}/accept`).set(H).send({})).status).toBe(401);
  });

  it('has no route for a reporter or an agent: its certificate or token reaches none of them', async () => {
    const w = await setup();
    const { m, id } = await w.offered();
    const tok = { 'X-Podium-Token': w.dana.token };
    for (const path of ['offers', 'offers/sent', `offers/${id}`, 'blocks']) expect((await request(w.app).get(`/api/fleet/sessions/s2/brain/${path}`).set(tok)).status).toBe(404);
    for (const path of [`memories/${m.id}/offers`, `offers/${id}/accept`, `offers/${id}/decline`, `offers/${id}/block`]) expect((await request(w.app).post(`/api/fleet/sessions/s2/brain/${path}`).set(tok).send({})).status).toBe(404);
    expect((await request(w.app).delete(`/api/fleet/sessions/s2/brain/offers/${id}`).set(tok)).status).toBe(404);
    // And a search finds no offer: nothing an offer holds is in the brain's index, so an agent's own search of its words finds no memory.
    expect((await w.storage.brain.listMemories({ kind: 'personal', ownerId: w.mara.person.id })).total).toBe(0);
  });

  it('lists the members an offer can go to: the others of the project, by name, and only to a member', async () => {
    const w = await setup();
    const out = await w.as.dana.get(`${WEB}/projects/${w.shop.id}/offer-members`);
    expect(out.body).toEqual({ ok: true, project: { id: w.shop.id, name: 'shop' }, members: [{ id: w.ed.person.id, name: 'Ed' }, { id: w.mara.person.id, name: 'Mara' }, { id: w.rita.person.id, name: 'Rita' }] });
    expect((await w.as.eve.get(`${WEB}/projects/${w.shop.id}/offer-members`)).body).toMatchObject({ code: 'not-a-member' });
    expect((await w.as.root.get(`${WEB}/projects/${w.shop.id}/offer-members`)).status).toBe(403);
    expect((await w.as.dana.get(`${WEB}/projects/abc/offer-members`)).status).toBe(400);
  });

  it('bumps the live brain counter and nothing else when an offer is made, answered and withdrawn', async () => {
    const w = await setup();
    const seen: { rev: number; scope: string }[] = [];
    const real = (w.fleet as unknown as { emit: (make: () => unknown) => Promise<void> }).emit.bind(w.fleet);
    (w.fleet as unknown as { emit: (make: () => unknown) => Promise<void> }).emit = async (make) => {
      const out = (await make()) as [string, { rev: number; scope: string }] | null;
      if (out && out[0] === 'brain') seen.push(out[1]);
      return real(() => out as never);
    };
    const { id } = await w.offered();
    await w.as.mara.post(`${WEB}/offers/${id}/decline`).set(H);
    await new Promise((r) => setTimeout(r, 20));
    const before = seen.length;
    expect(before).toBeGreaterThanOrEqual(2);
    await w.as.dana.get(`${WEB}/offers/sent`);
    expect(seen.length).toBe(before);
    for (const e of seen) expect(Object.keys(e).sort()).toEqual(['rev', 'scope']);
  });
});
