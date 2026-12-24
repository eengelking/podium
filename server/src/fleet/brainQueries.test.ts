// Stored memory queries and the Memory tab (#1428, SPEC 13.8 and 13.13, DECISIONS 82). Each search an agent makes is kept for the person who made it: the text, when, the session, the project and the ids it returned.
// Only that person reads them, through an `owner-only` route: another person, an Admin and the admin secret are refused with no text. No server log holds the text, and the memory log's `search` entry still holds none.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { fixtureReport } from './testing.js';
import { BRAIN } from '../storage/features.js';
import { RELEASE_LINES } from './releaseLines.js';
import { createLogger } from '../logging/logger.js';
import type { Report } from './protocol.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const MAC = { name: 'ed-mbp', id: 'macmacmac001' };
const CURRENT = `${RELEASE_LINES[RELEASE_LINES.length - 1]}.0`;
const AGENT = { kind: 'agent', id: '7', name: 'worker' } as const;
/** A word nothing but this test uses, so a scan of a log or a response for it finds only the query. */
const MARKER = 'zebraquillmarker';

async function setup() {
  const lines: string[] = [];
  const logger = createLogger({ format: 'json', level: 'debug', write: (l) => lines.push(l) });
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, logger, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {}, logger }));
  closers.push(() => fleet.close());
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const ed = await people.createPerson('Ed');
  const dana = await people.createPerson('Dana');
  const rita = await people.createPerson('Rita', [admins.id]);
  await fleet.features.setFeature(BRAIN, true);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const as = { ed: await signIn('Ed', ed.token), dana: await signIn('Dana', dana.token), rita: await signIn('Rita', rita.token), secret: await signIn('Admin', SECRET) };
  return { app, storage, fleet, lines, ed, dana, rita, as };
}
type W = Awaited<ReturnType<typeof setup>>;

function report(sid: string): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null, brain: 'memory' };
  r.userName = 'Ed';
  r.reporter = { ...r.reporter, version: CURRENT };
  r.machine = { ...MAC, os: 'macOS 27.0.1' };
  return r;
}

/** Ed's session `s1`, the brain on for it in memory mode, one memory of Ed's the searches find and one of Dana's they must not. */
async function ready() {
  const w = await setup();
  expect((await request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.ed.token).send(report('s1'))).status).toBe(200);
  const key = (await w.fleet.peers.reporters.ofOwner(w.ed.person.id))[0]!.key;
  expect((await w.as.ed.put(`/api/fleet/respond/brain/access/${encodeURIComponent(key)}`).set(H).send({ mode: 'memory' })).status).toBe(200);
  const mine = await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.ed.person.id, projectId: null, content: { type: 'user', name: 'Prefers tabs', description: 'editing', body: 'Use tabs always.', tags: ['style'], resources: [] }, author: AGENT }, NOW);
  await w.storage.brain.createMemory({ kind: 'personal', ownerId: w.dana.person.id, projectId: null, content: { type: 'user', name: 'Danas tabs', description: 'x', body: 'tabs', tags: [], resources: [] }, author: AGENT }, NOW);
  await w.fleet.brainSearch.start();
  closers.push(() => w.fleet.brainSearch.stop());
  return { ...w, mine };
}
const search = (w: W, query: string, body: object = {}, sid = 's1') => request(w.app).post(`/api/fleet/sessions/${sid}/brain/search`).set('X-Podium-Token', w.ed.token).send({ query, ...body });
const URL = (sid: string | null = 's1', q = '') => `/api/fleet/respond/brain/queries?${sid === null ? '' : `session=${sid}`}${q}`;

describe('a search is kept for the person who made it', () => {
  it('stores the text, time, session, project and the ids it returned, and none for a search that was refused', async () => {
    const w = await ready();
    expect((await search(w, 'tabs', { cursor: 'nonsense' })).status).toBe(400);
    expect((await w.storage.brain.listQueries(w.ed.person.id, null)).total).toBe(0);
    const hit = await search(w, `tabs ${MARKER}`);
    expect(hit.status).toBe(200);
    const none = await search(w, 'nothing matches this at all');
    expect(none.body.items).toEqual([]);
    const kept = await w.storage.brain.listQueries(w.ed.person.id, 's1');
    // Both were made at the same moment, so the order between them is not asserted here.
    expect(kept.rows.map((r) => [r.text, r.sessionId, r.t, r.resultIds]).sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1))).toEqual([
      ['nothing matches this at all', 's1', NOW, []],
      [`tabs ${MARKER}`, 's1', NOW, [hit.body.items[0].id]],
    ]);
    // The project is the one the search was made in: the session's.
    expect(kept.rows.map((r) => r.projectId)).toEqual([kept.rows[0]!.projectId, kept.rows[0]!.projectId]);
    expect(typeof kept.rows[0]!.projectId).toBe('number');
    expect(kept.rows.every((r) => r.ms >= 0)).toBe(true);
    // Not Dana's, and not any other person's.
    expect((await w.storage.brain.listQueries(w.dana.person.id, null)).total).toBe(0);
  });

  it('does not store the console\'s own search or the check for a look-alike a save makes, which no session or person typed as a search', async () => {
    const w = await ready();
    expect((await w.as.ed.post('/api/fleet/respond/brain/memories/search').set(H).send({ query: 'tabs' })).status).toBe(200);
    expect((await w.storage.brain.listQueries(w.ed.person.id, null)).total).toBe(0);
  });
});

describe('who reads them', () => {
  it('lists the owner\'s queries for the session, newest first and paged, each with the names of the memories that came back and a count of those no longer readable', async () => {
    const w = await ready();
    await search(w, `tabs ${MARKER}`);
    await w.storage.brain.trashMemory(w.mine.id, { kind: 'person', id: String(w.ed.person.id), name: 'Ed' }, NOW);
    await w.storage.brain.recordQuery({ ownerId: w.ed.person.id, t: NOW + 5, sessionId: 's1', projectId: null, text: 'a later one', resultIds: [w.mine.id, 'gone-1'], ms: 4 });
    const out = await w.as.ed.get(URL());
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body).toMatchObject({ ok: true, total: 2, page: 1, pageSize: 50 });
    expect(out.body.rows.map((r: { text: string }) => r.text)).toEqual(['a later one', `tabs ${MARKER}`]);
    // The memory is in the trash now: it is no longer readable as a result, and is counted, not named.
    expect(out.body.rows[0]).toMatchObject({ projectId: null, ms: 4, memories: [], gone: 2 });
    const paged = await w.as.ed.get(URL('s1', '&page=2&pageSize=1'));
    expect(paged.body).toMatchObject({ total: 2, page: 2, pageSize: 1 });
    expect(paged.body.rows.map((r: { text: string }) => r.text)).toEqual([`tabs ${MARKER}`]);
    expect(paged.body.rows[0].memories).toEqual([]);
  });

  it('names a memory that is still readable', async () => {
    const w = await ready();
    const hit = await search(w, 'tabs');
    const out = await w.as.ed.get(URL());
    expect(out.body.rows[0]).toMatchObject({ memories: [{ id: hit.body.items[0].id, name: 'Prefers tabs' }], gone: 0 });
  });

  it('refuses another person, an Administrator who is not the owner and the admin secret, with no text, and no one who is not signed in', async () => {
    const w = await ready();
    await search(w, `tabs ${MARKER}`);
    for (const [who, a] of [['Dana', w.as.dana], ['Rita', w.as.rita]] as const) {
      const res = await a.get(URL());
      expect([who, res.status]).toEqual([who, 403]);
      expect(res.body).toMatchObject({ ok: false, code: 'not-owner', owner: 'Ed' });
      expect(JSON.stringify(res.body)).not.toContain(MARKER);
    }
    const secret = await w.as.secret.get(URL());
    expect(secret.status).toBe(403);
    expect(JSON.stringify(secret.body)).not.toContain(MARKER);
    expect((await request(w.app).get(URL())).status).toBe(401);
    expect(JSON.stringify((await w.as.dana.get(URL('nope')).then((r) => r.body)))).not.toContain(MARKER);
  });

  it('lists a person\'s own queries of every session when no session is named, and never another person\'s: an Admin who asks gets only their own', async () => {
    const w = await ready();
    await search(w, `tabs ${MARKER}`);
    await w.storage.brain.recordQuery({ ownerId: w.ed.person.id, t: NOW + 1, sessionId: 's9', projectId: null, text: 'another session', resultIds: [], ms: 1 });
    const mine = await w.as.ed.get(URL(null));
    expect(mine.body.rows.map((r: { sessionId: string }) => r.sessionId)).toEqual(['s9', 's1']);
    for (const a of [w.as.dana, w.as.rita]) {
      const theirs = await a.get(URL(null));
      expect(theirs.status).toBe(200);
      expect(theirs.body).toMatchObject({ ok: true, total: 0, rows: [] });
    }
    expect((await w.as.secret.get(URL(null))).status).toBe(403);
  });

  it('answers a session that is not there as unknown', async () => {
    const w = await ready();
    expect((await w.as.ed.get(URL('nope'))).status).toBe(404);
  });
});

describe('what the server logs', () => {
  it('answers a search whose query could not be kept, and logs that with no text', async () => {
    const w = await ready();
    vi.spyOn(w.storage.brain, 'recordQuery').mockRejectedValue(new Error(`disk full ${MARKER}`));
    const hit = await search(w, `tabs ${MARKER}`);
    expect(hit.status).toBe(200);
    expect(hit.body.items).toHaveLength(1);
    const kept = w.lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'brain.query_not_kept');
    expect(kept).toMatchObject({ session_id: 's1', person_id: w.ed.person.id, reason: 'Error' });
    expect(w.lines.filter((l) => l.includes(MARKER))).toEqual([]);
  });


  it('holds who, session, project, time, ids and duration of a search, and nothing of its text, in any line it wrote', async () => {
    const w = await ready();
    const hit = await search(w, `tabs ${MARKER}`);
    expect(hit.status).toBe(200);
    await w.fleet.flush();
    await w.as.ed.get(URL());
    await w.as.rita.get(URL());
    const call = w.lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.event === 'brain.call');
    expect(call).toMatchObject({ person_id: w.ed.person.id, session_id: 's1', project_id: expect.any(Number), memory_ids: hit.body.items[0].id });
    expect(typeof call?.duration_ms).toBe('number');
    expect(w.lines.length).toBeGreaterThan(0);
    expect(w.lines.filter((l) => l.includes(MARKER))).toEqual([]);
    // The memory log's entry for it holds the ids and no text, as before.
    expect(JSON.stringify(await w.storage.brain.personLog(w.ed.person.id))).not.toContain(MARKER);
  });
});
