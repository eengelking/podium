// An Admin reading the words of a request between a person's own reporters (#1389, PROJECT.md "An Admin Never Reads in Silence"): the list carries no words, reading one
// is a separate call that is recorded before it answers, and the person is told in the console and in `podium-reporter`.
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standIn } from './testCertificates.js';
import { createLogger } from '../logging/logger.js';
import { createAdminRouter, type AdminRouterOptions } from '../admin/adminRouter.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import type { Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { PEER_MESSAGING } from '../storage/features.js';
import { CHAT_ONLY } from './peerRoutes.js';
import { RESPOND } from '../storage/rows.js';
import { requestNotices, requestRecord, encodeSubject, requestThread, type RequestSubject } from './requestReads.js';

const SECRET = 'admin-secret-for-the-request-reads';
const H = { 'X-Podium-Respond': '1' };
const HA = { 'X-Podium-Admin': '1' };
const MESSAGE = 'HELD-WORDS: the old export endpoint still answers';
const REASON = 'REASON-WORDS: to rebuild the docs preview';
const READ_AT = 'Nov 30 at 14:02 UTC';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

const MAC = { name: 'ed-mbp', id: 'macmacmac001' };
const LINUX = { name: 'ci-runner-01', id: 'lnxlnxlnx001' };
const ALEX_BOX = { name: 'alex-box', id: 'alxalxalx001' };

const HELD = 'a held message in your Podium conversation between dev and Tester';

function report(userName: string, sid: string, name: string, machine: { name: string; id: string }, over: Partial<Report['session']> = {}): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'waiting', waitReason: 'input', peers: true, ...over };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  return r;
}

type SetupOpts = { admin?: Partial<AdminRouterOptions>; noRecorder?: boolean };

async function setup(opts: SetupOpts = {}) {
  let clock = Date.UTC(2026, 10, 30, 14, 2, 0);
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  const people = storage.people;
  const reporters = storage.reporters;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const lines: string[] = [];
  const logger = createLogger({ format: 'json', level: 'debug', write: (l) => lines.push(l) });
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters, peers: fleet.peers, features: fleet.features, lockout, respondBridge, now, logger, ...(opts.noRecorder ? {} : { requestReads: fleet.requestReads }), ...opts.admin }));
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  const ed = await people.createPerson('Ed');
  const alex = await people.createPerson('Alex');
  const post = (r: Report, token = ed.token) => request(app).post('/api/fleet/report').set('X-Podium-Token', token).send(r);
  return { app, fleet, storage, people, ed, alex, lines, post, now, tick: (ms: number) => (clock += ms) };
}

type Base = Awaited<ReturnType<typeof setup>>;

async function signedIn(s: Base, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}

async function adminAgent(s: Base, name = 'Admin', token = SECRET) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/admin/unlock').set(HA).send({ name, token })).status).toBe(200);
  return agent;
}

/** Ed's `dev` on the Mac has a message to `Tester` held for his approval, and `Tester` has asked to see the Mac, with a reason. */
async function held(opts: SetupOpts = {}) {
  const s = await setup(opts);
  const dev = (over: Partial<Report['session']> = {}) => s.post(report('Ed', 'sess-dev', 'dev', MAC, { status: 'running', waitReason: null, ...over }));
  const tester = (over: Partial<Report['session']> = {}) => s.post(report('Ed', 'sess-tester', 'Tester', LINUX, over));
  await dev();
  await tester();
  await s.post(report('Alex', 'sess-alex', 'review', ALEX_BOX), s.alex.token);
  const edBrowser = await signedIn(s, 'Ed', s.ed.token);
  expect((await edBrowser.put('/api/fleet/respond/peers/rights').set(H).send({ from: MAC.id, to: LINUX.id, level: 'ask' })).status).toBe(200);
  const sent = await request(s.app).post('/api/fleet/sessions/sess-dev/peers/messages').set('X-Podium-Token', s.ed.token).send({ to: 'Tester@ci-runner-01', text: MESSAGE });
  expect(sent.status).toBe(202);
  const asked = await request(s.app).post('/api/fleet/sessions/sess-tester/peers/access').set('X-Podium-Token', s.ed.token).send({ to: MAC.name, right: 'see', reason: REASON });
  expect(asked.status).toBe(202);
  const admin = await adminAgent(s);
  const rows = (await admin.get(`/api/admin/reporters/${MAC.id}/peers`)).body.requests.rows as { id: string; kind: string }[];
  const messageId = rows.find((r) => r.kind === 'message')!.id;
  const accessId = rows.find((r) => r.kind === 'access')!.id;
  const url = (id: string, what: 'read' | 'reading' = 'read', key = MAC.id) => `/api/admin/reporters/${key}/peers/requests/${id}/${what}`;
  const read = (agent: Awaited<ReturnType<typeof adminAgent>>, id: string, key?: string) => agent.post(url(id, 'read', key)).set(HA);
  const ping = (agent: Awaited<ReturnType<typeof adminAgent>>, id: string) => agent.post(url(id, 'reading')).set(HA);
  const mine = async () => (await edBrowser.get('/api/fleet/respond/request-reads')).body.records as { id: string; live: boolean; unseen: boolean; admin: string; doing: string; did: string; startedAt: number; lastSeenAt: number; until: number }[];
  const told = async (r: Promise<request.Response>) => (((await r).body as { adminNotices?: { id: string; text: string }[] }).adminNotices ?? []);
  const records = async () => storageRecords(s);
  return { ...s, dev, tester, edBrowser, admin, messageId, accessId, read, ping, url, mine, told, records };
}

const storageRecords = (s: Base) => s.storage.chat({ now: s.now }).adminReads.under('request:');
const logRows = async (s: Base) => (await s.people.listLog({ page: 1, pageSize: 100 })).rows.filter((r) => r.kind === 'peer_request_read');

describe("an Admin's list of a reporter's requests (#1389)", () => {
  it('carries no held message and no reason, and says only whether there are words', async () => {
    const s = await held();
    const view = await s.admin.get(`/api/admin/reporters/${MAC.id}/peers`);
    expect(JSON.stringify(view.body)).not.toContain('HELD-WORDS');
    expect(JSON.stringify(view.body)).not.toContain('REASON-WORDS');
    expect(view.body.requests).toMatchObject({ total: 2, page: 1, pageSize: 50 });
    expect(view.body.requests.rows.map((r: { kind: string; hasWords: boolean }) => [r.kind, r.hasWords])).toEqual([['access', true], ['message', true]]);
    expect(Object.keys(view.body.requests.rows[0]).sort()).toEqual(['at', 'by', 'from', 'fromKey', 'hasWords', 'id', 'kind', 'level', 'to', 'toKey']);
    expect(view.body.proposals).toEqual([]);
    expect(view.body.own).toBe(false);
    // The name the person will be told, so the confirmation can show them the same words before anything is read.
    expect(view.body.viewer).toBe('Admin secret');
    expect(await s.records()).toEqual([]);
  });

  it('pages the requests, newest first, and keeps every proposal whatever page is shown', async () => {
    const s = await held();
    s.tick(1000);
    expect((await s.admin.post(`/api/admin/reporters/${LINUX.id}/peers/propose`).set(HA).send({ to: MAC.id, level: 'send' })).status).toBe(202);
    const two = (await s.admin.get(`/api/admin/reporters/${MAC.id}/peers?page=2&pageSize=2`)).body;
    expect(two.requests).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(two.requests.rows.map((r: { kind: string }) => r.kind)).toEqual(['message']);
    expect(two.proposals.map((r: { kind: string; hasWords: boolean }) => [r.kind, r.hasWords])).toEqual([['proposal', false]]);
  });
});

describe('an Admin reading the words of a request (#1389)', () => {
  it('tells the owner in the console and in every reporter session when an Admin reads a held message, with messaging on or off in the session', async () => {
    const s = await held();
    const res = await s.read(s.admin, s.messageId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, own: false, requestId: s.messageId, kind: 'message', text: MESSAGE });
    // The console: a live record, not yet seen, in words and never with the message.
    const [record] = await s.mine();
    expect(record).toMatchObject({ admin: 'Admin secret', live: true, unseen: true, doing: `reading ${HELD}`, did: `read ${HELD}`, requestId: s.messageId, what: 'message', from: 'dev', to: 'Tester', level: null, sessions: ['sess-dev', 'sess-tester'] });
    // Every session of Ed's is told, one that has messaging off included, and no one else's.
    const line = `Admin secret (an Admin) is ${`reading ${HELD}`}.`;
    expect(await s.told(s.dev())).toEqual([{ id: record!.id, at: record!.startedAt, text: line }]);
    expect(await s.told(s.tester({ peers: false }))).toEqual([{ id: record!.id, at: record!.startedAt, text: line }]);
    // One that never had messaging on, and began after the read.
    expect(await s.told(s.post(report('Ed', 'sess-quiet', 'quiet', MAC, { peers: false })))).toEqual([{ id: record!.id, at: record!.startedAt, text: line }]);
    expect(await s.told(s.post(report('Alex', 'sess-alex', 'review', ALEX_BOX), s.alex.token))).toEqual([]);
    const rows = await logRows(s);
    expect(rows).toMatchObject([{ detail: 'Admin secret read a held message of Ed (Ed told, 2 sessions)', actor: 'Admin secret' }]);
    // No record, log row or server log line holds the words.
    expect(JSON.stringify([rows, await s.records(), s.lines])).not.toContain('HELD-WORDS');
  });

  it("says why an agent asked when it is the reason that is read, and names the Administrator who read it", async () => {
    const s = await held();
    const root = await s.people.createPerson('Root');
    expect(await s.people.addToGroup(root.person.id, (await s.people.administratorsGroupId())!)).toMatchObject({ changed: true });
    const res = await s.read(await adminAgent(s, 'Root', root.token), s.accessId);
    expect(res.body).toMatchObject({ kind: 'access', own: false, text: REASON });
    expect((await s.told(s.dev())).map((n) => n.text)).toEqual(['Root (an Admin) is reading why Tester asks to see ed-mbp.']);
    expect((await logRows(s))[0]!.detail).toBe("Root read the reason of Tester's access request to Ed (Ed told, 2 sessions)");
    expect(JSON.stringify([await s.records(), s.lines, await logRows(s)])).not.toContain('REASON-WORDS');
  });

  it('says "send to" for a request to send, which is stored as send with approval', async () => {
    const s = await held();
    expect((await request(s.app).post('/api/fleet/sessions/sess-tester/peers/access').set('X-Podium-Token', s.ed.token).send({ to: MAC.name, right: 'send', reason: 'to hand over results' })).status).toBe(202);
    const rows = (await s.admin.get(`/api/admin/reporters/${MAC.id}/peers`)).body.requests.rows as { id: string; kind: string; level: string | null }[];
    const send = rows.find((r) => r.kind === 'access' && r.level !== 'see')!;
    expect(send.level).toBe('ask');
    expect((await s.read(s.admin, send.id)).status).toBe(200);
    expect((await s.mine())[0]!.doing).toBe('reading why Tester asks to send to ed-mbp');
  });

  it('counts every confirmed read on its own: a record, a callout and a log line each, and a ping extends only the latest', async () => {
    const s = await held();
    expect((await s.read(s.admin, s.messageId)).status).toBe(200);
    s.tick(10_000);
    expect((await s.read(s.admin, s.messageId)).status).toBe(200);
    expect(await logRows(s)).toHaveLength(2);
    const [second, first] = await s.mine();
    expect(second!.id).not.toBe(first!.id);
    expect(await s.told(s.dev())).toHaveLength(2);
    s.tick(15_000);
    expect((await s.ping(s.admin, s.messageId)).body).toEqual({ ok: true });
    const after = await s.mine();
    expect(after.map((r) => r.lastSeenAt - r.startedAt)).toEqual([15_000, 0]);
    expect(await logRows(s)).toHaveLength(2);
  });

  it('keeps a read live 30 seconds past its last ping, then ends it for good: a late ping is refused and records nothing', async () => {
    const s = await held();
    expect((await s.ping(s.admin, s.messageId)).status).toBe(409);
    expect(await s.records()).toEqual([]);
    await s.read(s.admin, s.messageId);
    s.tick(29_000);
    expect((await s.mine())[0]!.live).toBe(true);
    s.tick(2_000);
    expect((await s.mine())[0]!.live).toBe(false);
    const late = await s.ping(s.admin, s.messageId);
    expect([late.status, late.body.error]).toEqual([409, 'that read has ended']);
    expect(await s.records()).toHaveLength(1);
  });

  it('tells a later session in the past tense with the date, under the same id, until the person has seen the record', async () => {
    const s = await held();
    await s.read(s.admin, s.messageId);
    const live = await s.told(s.dev());
    s.tick(3 * 86_400_000);
    await s.dev();
    const later = await s.told(s.post(report('Ed', 'sess-new', 'later', MAC)));
    expect(later).toEqual([{ id: live[0]!.id, at: expect.any(Number), text: `Admin secret (an Admin) read ${HELD} on ${READ_AT}.` }]);
    // Seeing it in the console ends what is owed.
    const edBrowser = await signedIn(s, 'Ed', s.ed.token);
    expect((await edBrowser.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: [live[0]!.id, 'rq-unknown'] })).body).toEqual({ ok: true, seen: 1 });
    expect((await edBrowser.get('/api/fleet/respond/request-reads')).body.records).toMatchObject([{ unseen: false }]);
    expect(await s.told(s.post(report('Ed', 'sess-newer', 'newer', MAC)))).toEqual([]);
    expect((await edBrowser.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: [live[0]!.id] })).body).toEqual({ ok: true, seen: 0 });
  });

  it('marks seen only the records whose lines were drawn', async () => {
    const s = await held();
    for (let i = 0; i < 4; i++) {
      s.tick(60_000);
      await s.read(s.admin, s.messageId);
    }
    const all = await s.mine();
    expect((await s.edBrowser.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: all.slice(0, 3).map((r) => r.id) })).body.seen).toBe(3);
    expect((await s.mine()).map((r) => r.unseen)).toEqual([false, false, false, true]);
  });

  /** Twelve reads of Ed's held message, a minute apart, and `stops` Admin stops owed to him: what one session of his is then told. */
  async function crowded(stops: number) {
    const s = await held();
    for (let i = 0; i < 12; i++) {
      s.tick(60_000);
      await s.read(s.admin, s.messageId);
    }
    for (let i = 0; i < stops; i++) await s.fleet.chat.stopOwed({ name: 'Root', id: null }, s.ed.person.id, 'links_paused', `paused all messaging links of your reporter box-${i}`);
    // A session with messaging off, which shows the stops too.
    const told = (await s.told(s.tester({ peers: false }))).map((n) => n.text);
    return { told, stops: told.filter((t) => t.startsWith('Root ')), reads: told.filter((t) => !t.startsWith('Root ')) };
  }
  const waiting = (n: number) => `${n} more Admin reads are waiting for you on My reporters.`;
  /** What OpenCode's board still shows of a reply: a reporter keeps its first 8 notices (`plugin/core/transport.ts`), and the board the last 5 of those (`plugin/opencode/notice.ts`). */
  const onBoard = (told: string[]) => told.slice(0, 8).slice(-5);

  it('keeps a reply within the 5 lines a board holds: the newest reads, oldest first, then how many more wait', async () => {
    const { told } = await crowded(0);
    expect(told).toHaveLength(5);
    expect(told.slice(0, 3).every((t) => t.includes(' read a held message '))).toBe(true);
    expect(told[3]).toContain('is reading');
    expect(told[4]).toBe(waiting(8));
  });

  it('leaves the other notices their room, and puts the reads after them', async () => {
    const { told, stops, reads } = await crowded(2);
    expect(told).toHaveLength(5);
    expect(told.slice(0, 2)).toEqual(stops);
    expect(reads).toHaveLength(3);
    expect(reads[2]).toBe(waiting(10));
  });

  /** The line that names the Admin of the live read, which is never given up for the count. */
  const named = `Admin secret (an Admin) is reading ${HELD}.`;

  it.each([4, 6])('names the live read and counts the rest when %i other notices leave no room, and drops none of the others', async (n) => {
    const { told, stops } = await crowded(n);
    expect(stops).toHaveLength(n);
    expect(told).toEqual([...stops, named, waiting(11)]);
    expect(onBoard(told)).toEqual(expect.arrayContaining([named, waiting(11)]));
  });

  // A reporter keeps 8 of a reply: the two lines of the reads take places 7 and 8, and the others past them are the ones it does not take.
  it.each([7, 8])("puts both lines within the reporter's first 8 when %i other notices fill them", async (n) => {
    const { told, stops } = await crowded(n);
    expect(told).toEqual([...stops.slice(0, 6), named, waiting(11), ...stops.slice(6)]);
    expect(onBoard(told)).toEqual(expect.arrayContaining([named, waiting(11)]));
  });

  it('still tells the owner, in the console and the reporter, after messaging is switched off, and takes no new read or ping', async () => {
    const s = await held();
    await s.read(s.admin, s.messageId);
    await s.fleet.features.setFeature(PEER_MESSAGING, false);
    for (const res of [await s.read(s.admin, s.messageId), await s.read(s.admin, s.accessId), await s.ping(s.admin, s.messageId)]) expect([res.status, res.body.error]).toEqual([403, 'orchestrator messaging is off']);
    expect(await s.records()).toHaveLength(1);
    expect(await logRows(s)).toHaveLength(1);
    expect(await s.mine()).toMatchObject([{ live: true, unseen: true }]);
    expect((await s.told(s.dev())).map((n) => n.text)).toEqual([`Admin secret (an Admin) is reading ${HELD}.`]);
  });

  it('keeps the records readable after messaging is switched off, and a person can always sign in (#684)', async () => {
    const me = async (agent: ReturnType<typeof request.agent>) => (await agent.get('/api/fleet/respond/me')).body as { enabled: boolean; signedIn: boolean };
    // Nothing is on record and no feature is on, and a person signs in all the same.
    const nothing = await held();
    await nothing.fleet.features.setFeature(PEER_MESSAGING, false);
    expect(await me(request.agent(nothing.app))).toMatchObject({ enabled: true, signedIn: false });
    expect((await request(nothing.app).post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: nothing.ed.token })).status).toBe(200);

    const s = await held();
    await s.read(s.admin, s.messageId);
    await s.fleet.features.setFeature(PEER_MESSAGING, false);
    const later = request.agent(s.app);
    expect(await me(later)).toMatchObject({ enabled: true, signedIn: false });
    expect((await later.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Ed', token: s.ed.token })).status).toBe(200);
    expect(await me(later)).toMatchObject({ enabled: true, signedIn: true });
    const records = (await later.get('/api/fleet/respond/request-reads')).body.records as { id: string }[];
    expect(records).toHaveLength(1);
    // Seen records stay readable until retention removes them (`maintain`), which does not end the sign-in.
    expect((await later.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: [records[0]!.id] })).body).toEqual({ ok: true, seen: 1 });
    expect(await me(later)).toMatchObject({ enabled: true, signedIn: true });
    s.tick(91 * 86_400_000);
    await s.storage.chat({ now: s.now }).adminReads.purge(s.now());
    expect(await me(request.agent(s.app))).toMatchObject({ enabled: true, signedIn: false });
    expect((await request.agent(s.app).get('/api/fleet/respond/request-reads')).status).toBe(401);
  });

  it("shows an Administrator their own request's words with no record, by person id, and the list says it is theirs", async () => {
    const s = await held();
    expect(await s.people.addToGroup(s.ed.person.id, (await s.people.administratorsGroupId())!)).toMatchObject({ changed: true });
    const asEd = await adminAgent(s, 'Ed', s.ed.token);
    expect((await asEd.get(`/api/admin/reporters/${MAC.id}/peers`)).body).toMatchObject({ own: true, viewer: 'Ed' });
    expect((await s.read(asEd, s.messageId)).body).toMatchObject({ own: true, text: MESSAGE });
    expect((await s.ping(asEd, s.messageId)).body).toEqual({ ok: true });
    expect(await s.records()).toEqual([]);
    expect(await logRows(s)).toEqual([]);
    expect(await s.told(s.dev())).toEqual([]);
  });

  it('refuses, and records nothing, what it does not read', async () => {
    const s = await held();
    const refused = async (res: request.Response, status: number, error: string) => expect([res.status, res.body.error]).toEqual([status, error]);
    await refused(await s.read(s.admin, 'prq_nope'), 404, 'no such request');
    await refused(await s.read(s.admin, s.messageId, 'nope'), 404, 'unknown reporter');
    // Another person's reporter page does not reach Ed's request.
    await refused(await s.read(s.admin, s.messageId, ALEX_BOX.id), 404, 'no such request');
    const proposed = (await s.admin.post(`/api/admin/reporters/${LINUX.id}/peers/propose`).set(HA).send({ to: MAC.id, level: 'send' })).body.requestId as string;
    await refused(await s.read(s.admin, proposed), 409, 'that request has no words to read');
    expect((await s.edBrowser.post(`/api/fleet/respond/peers/requests/${s.messageId}`).set(H).send({ answer: 'deliver' })).status).toBe(200);
    await refused(await s.read(s.admin, s.messageId), 410, 'that request is no longer waiting');
    await refused(await s.ping(s.admin, s.messageId), 410, 'that request is no longer waiting');
    expect((await request(s.app).post(s.url(s.accessId)).set(HA)).status).toBe(401);
    expect((await s.admin.post(s.url(s.accessId))).status).toBe(403);
    expect(await s.records()).toEqual([]);
    expect(await logRows(s)).toEqual([]);
  });

  it("refuses a person's message to an agent, which holds two people's content", async () => {
    const s = await held();
    // A person writes to an agent through responding.
    await s.fleet.features.setFeature(RESPOND, true);
    await s.dev({ respond: { level: 'everything', accepts: ['message'], limits: [] } });
    const alexBrowser = await signedIn(s, 'Alex', s.alex.token);
    const sent = await alexBrowser.post(`/api/fleet/respond/chat/dm/me/sess-dev/messages`).set(H).send({ text: 'PERSON-WORDS: can you look?' });
    expect(sent.status).toBe(202);
    const rows = (await s.edBrowser.get('/api/fleet/respond/peers')).body.requests as { id: string; fromPerson: boolean }[];
    const across = rows.find((r) => r.fromPerson)!;
    const res = await s.read(s.admin, across.id);
    expect([res.status, res.body.error]).toEqual([403, CHAT_ONLY]);
    expect(await s.records()).toEqual([]);
    expect((await s.admin.get(`/api/admin/reporters/${MAC.id}/peers`)).body.requests.rows.map((r: { id: string }) => r.id)).not.toContain(across.id);
  });

  it('gives no words when the read cannot be recorded', async () => {
    const cannot = 'the request cannot be read here: the read cannot be recorded';
    const none = await held({ noRecorder: true });
    const res = await none.read(none.admin, none.messageId);
    expect([res.status, res.body.error]).toEqual([503, cannot]);
    expect((await none.ping(none.admin, none.messageId)).status).toBe(409);
    expect(JSON.stringify(res.body)).not.toContain('HELD-WORDS');
    const broken = await held({ admin: { requestReads: { note: () => Promise.reject(new Error('disk is full')), ping: () => Promise.resolve(false) } } });
    const failed = await broken.read(broken.admin, broken.messageId);
    expect([failed.status, failed.body.error]).toEqual([503, cannot]);
    expect(JSON.stringify([failed.body, broken.lines])).not.toContain('HELD-WORDS');
    expect(await logRows(broken)).toEqual([]);
  });

  it('does not count a ping as Admin activity, so Admin still locks and the lock ends the read', async () => {
    const s = await held({ admin: { idleMs: 40_000 } });
    const admin = await adminAgent(s);
    await s.read(admin, s.messageId);
    for (const ms of [15_000, 15_000]) {
      s.tick(ms);
      expect((await s.ping(admin, s.messageId)).status).toBe(200);
    }
    s.tick(15_000);
    expect((await s.ping(admin, s.messageId)).status).toBe(401);
  });

  it("does not count the page's own refreshes as Admin activity while words are read, so Admin still locks", async () => {
    const s = await held({ admin: { idleMs: 40_000 } });
    const admin = await adminAgent(s);
    await s.read(admin, s.messageId);
    const refresh = async () => [
      (await admin.get(`/api/admin/reporters/${MAC.id}`).set('X-Podium-Background', '1')).status,
      (await admin.get(`/api/admin/reporters/${MAC.id}/peers`).set('X-Podium-Background', '1')).status,
    ];
    for (let i = 0; i < 4; i++) {
      s.tick(10_000);
      expect(await refresh()).toEqual([200, 200]);
    }
    s.tick(10_000);
    expect(await refresh()).toEqual([401, 401]);
  });

  it('wakes the consoles when a read begins', async () => {
    const s = await held();
    const events: string[] = [];
    s.fleet.hub.add({ write: (m: string) => events.push(m), end: () => undefined } as never);
    await s.read(s.admin, s.messageId);
    await new Promise((r) => setTimeout(r, 20));
    expect(events.some((e) => e.startsWith('event: reads'))).toBe(true);
    expect(events.join('')).not.toContain('HELD-WORDS');
  });

  it("carries the records of a held message on the owner's views of its conversation, in Chat and in Traffic, and on no one else's", async () => {
    const s = await held();
    await s.read(s.admin, s.messageId);
    await s.read(s.admin, s.accessId);
    for (const path of ['/api/fleet/respond/peers/conversations/sess-dev/sess-tester', '/api/fleet/respond/chat/dm/sess-tester/sess-dev/messages']) {
      const res = await s.edBrowser.get(path);
      expect(res.status).toBe(200);
      expect(res.body.requestReads).toMatchObject([{ requestId: s.messageId, what: 'message', live: true, unseen: true }]);
    }
    // Opening the conversation draws no line, so nothing is seen yet.
    expect((await s.mine()).every((r) => r.unseen)).toBe(true);
    const root = await s.people.createPerson('Root');
    await s.people.addToGroup(root.person.id, (await s.people.administratorsGroupId())!);
    const rootBrowser = await signedIn(s, 'Root', root.token);
    expect((await rootBrowser.get('/api/fleet/respond/peers/conversations/sess-dev/sess-tester')).body.requestReads).toBeUndefined();
    expect((await rootBrowser.get('/api/fleet/respond/chat/dm/sess-dev/sess-tester/messages')).body.requestReads).toEqual([]);
  });

  it("keeps the person's records to a signed-in person, and refuses a list that is not one", async () => {
    const s = await held();
    expect((await request(s.app).get('/api/fleet/respond/request-reads')).status).toBe(401);
    expect((await request(s.app).post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: [] })).status).toBe(401);
    for (const ids of ['x', [1], ['x'.repeat(65)], Array.from({ length: 101 }, () => 'a')]) {
      const res = await s.edBrowser.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids });
      expect([res.status, res.body.error]).toEqual([400, 'ids must be a list of at most 100 record ids']);
    }
    const secret = await signedIn(s, 'Admin', SECRET);
    expect((await secret.get('/api/fleet/respond/request-reads')).body.records).toEqual([]);
    expect((await secret.post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: ['a'] })).body).toEqual({ ok: true, seen: 0 });
    const open = express();
    open.use('/api/fleet', createFleetRouter(s.fleet, { token: null, people: s.people, reporters: s.storage.reporters }));
    expect((await request(open).get('/api/fleet/respond/request-reads')).status).toBe(404);
    expect((await request(open).post('/api/fleet/respond/request-reads/seen').set(H).send({ ids: [] })).status).toBe(404);
  });
});

describe('the words of a read of a request (#1389)', () => {
  const T = Date.UTC(2026, 0, 2, 3, 4);
  /** The longest names the server takes: an Admin 48, a session 80, a machine 64 characters. */
  const admin = 'A'.repeat(48);
  const name = 'n'.repeat(80);
  const record = (subject: RequestSubject, live: boolean, at = T) => requestRecord({ thread: requestThread(7, 'prq_1'), admin, startedAt: at, lastSeenAt: at, kind: 'read', detail: encodeSubject(subject) }, live ? at : at + 60_000, 30_000, true);
  const lines = (subject: RequestSubject) => [true, false].map((live) => requestNotices([record(subject, live)], 8)[0]!.text);

  it('fits the longest names in the 300 characters a reporter keeps, cutting a session name only in a held message', () => {
    const message: RequestSubject = { what: 'message', from: name, to: name, sessions: ['a', 'b'] };
    const reason: RequestSubject = { what: 'reason', from: name, to: 'm'.repeat(64), level: 'send' };
    for (const text of [...lines(message), ...lines(reason)]) expect(text.length).toBeLessThanOrEqual(300);
    const cut = `${'n'.repeat(59)}…`;
    expect(lines(message)[1]).toBe(`${admin} (an Admin) read a held message in your Podium conversation between ${cut} and ${cut} on Jan 2 at 03:04 UTC.`);
    expect(lines(reason)[0]).toBe(`${admin} (an Admin) is reading why ${name} asks to send to ${'m'.repeat(64)}.`);
    expect(lines(reason)[1]).toContain(` read why ${name} asked to send to `);
  });

  it('always names an Admin, however little room there is: the live read first, then the newest', () => {
    const reason: RequestSubject = { what: 'reason', from: 'a', to: 'b', level: 'see' };
    const texts = (records: ReturnType<typeof record>[], room: number) => requestNotices(records, room).map((n) => n.text);
    const old = record(reason, false);
    const live = record(reason, true, T + 1);
    const newer = record(reason, false, T + 2);
    const more = '2 more Admin reads are waiting for you on My reporters.';
    for (const room of [0, 1, 2]) {
      expect(texts([old, live, newer], room)).toEqual([`${admin} (an Admin) is reading why a asks to see b.`, more]);
      expect(texts([old, newer], room)).toHaveLength(2);
      expect(texts([old], room)).toEqual([`${admin} (an Admin) read why a asked to see b on Jan 2 at 03:04 UTC.`]);
    }
    // The newest of the ended reads is the one named.
    expect(requestNotices([old, newer, record(reason, false, T + 1)], 1)[0]!.at).toBe(T + 2);
    expect(requestNotices([], 1)).toEqual([]);
  });
});
