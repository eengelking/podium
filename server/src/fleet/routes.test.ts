import { serverBuild, serverNightly } from './build.js';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import express from 'express';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter, HISTORY_PAGE_SIZES } from './routes.js';
import { standIn } from './testCertificates.js';
import { MAIN_LOOP, type Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup(token: string | null = null, cfg: Partial<typeof DEFAULT_CONFIG> = {}, now: () => number = Date.now) {
  const logs: string[] = [];
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:', ...cfg }, now);
  await fleet.init();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token, people: storage.people, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: (l) => logs.push(l) }));
  closers.push(() => fleet.close());
  return { app, fleet, logs, storage };
}

const TOK = 'admin-secret';

/**
 * A server with Dana, who reports (a reporter is a person with a certificate, #683) and reads her own agent's text and live feed in a browser
 * signed in with her token (#1082). `post` sends a report as her.
 */
async function setupSignedIn(cfg: Partial<typeof DEFAULT_CONFIG> = {}) {
  const s = await setup(TOK, cfg);
  const dana = await s.storage.people.createPerson('Dana');
  await s.fleet.features.setFeature('peer-messaging', true); // a browser can sign in only while a feature that needs it is on
  const viewer = request.agent(s.app);
  expect((await viewer.post('/api/fleet/respond/sign-in').set('X-Podium-Respond', '1').send({ name: 'Dana', token: dana.token })).status).toBe(200);
  await s.fleet.features.setFeature('peer-messaging', false); // the sign-in stays, and the flags are what the tests below expect
  const post = (r: Report) => request(s.app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...r, userName: 'Dana' });
  return { ...s, viewer, post };
}

describe('POST /api/fleet/report', () => {
  it('ingests a valid report and acks its events', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/fleet/report').send(fixtureReport());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, ackedEvents: 3 });
    expect(typeof res.body.serverTime).toBe('number');
  });

  it('takes a v2 report from opencode, and answers 409 when the session id belongs to another harness (#850)', async () => {
    const { app } = await setup();
    const v2 = (id: string): Report => ({ ...fixtureReport(), v: 2, reporter: { ...fixtureReport().reporter, name: id === 'opencode' ? 'podium-reporter-opencode' : 'podium-reporter' }, harness: { id, name: id, version: '1', surface: 'tui' }, capabilities: { commands: [] } });
    const first = await request(app).post('/api/fleet/report').send(v2('opencode'));
    expect(first.status).toBe(200);
    const clash = await request(app).post('/api/fleet/report').send(v2('pi'));
    expect(clash.status).toBe(409);
    expect(clash.body).toMatchObject({ ok: false, path: '$.harness.id' });
    const v1 = fixtureReport();
    v1.session.harness = 'claude-code';
    expect((await request(app).post('/api/fleet/report').send(v1)).status).toBe(409);
    expect((await request(app).post('/api/fleet/report').send(fixtureReport())).status).toBe(200);
  });

  it('tells an older, a matching and a newer reporter where it stands, and accepts all three', async () => {
    const { app } = await setup();
    const send = async (version: string) => {
      const r = fixtureReport();
      r.reporter.version = version;
      return request(app).post('/api/fleet/report').send(r);
    };
    const older = await send('0.1.0');
    const matching = await send('0.3.2');
    const newer = await send('99.0.0');
    expect([older.status, matching.status, newer.status]).toEqual([200, 200, 200]);
    expect(older.body.reporterCompat).toBe('outdated');
    expect(matching.body.reporterCompat).toBe('ok');
    expect(newer.body.reporterCompat).toBe('newer');
    expect(older.body.serverVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(older.body.serverBuild).toBe(serverBuild());
    expect(older.body.serverNightly).toBe(serverNightly());
    expect(older.body.reporterSupport).toEqual({ min: expect.any(String), max: expect.any(String) });
  });

  it('stores the build and the nightly day a report carries with its reporter and its session, and clears them when a later report carries none (#1394)', async () => {
    const { storage, fleet } = await setup(TOK);
    const app = express();
    app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: TOK, people: storage.people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
    const dana = await storage.people.createPerson('Dana');
    const post = (r: Report) => request(app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...r, userName: 'Dana' });
    const report = (extra: Record<string, unknown>) => {
      const r = fixtureReport();
      r.reporter.version = '1.8.0';
      r.reporter.hostSurface = 'terminal'; // the simulator's surface is never listed as a reporter
      Object.assign(r.reporter, extra);
      return { ...r, machine: { id: 'box-1', name: 'box', os: 'macOS' } } as Report;
    };
    expect((await post(report({ build: 'a1b2c3d4', nightly: '20261201' }))).status).toBe(200);
    const row = (await storage.reporters.list({}, fleet.now())).rows[0]!;
    expect([row.version, row.build, row.nightly]).toEqual(['1.8.0', 'a1b2c3d4', '20261201']);
    const view = (await fleet.state()).sessions[0]!;
    expect([view.reporterVersion, view.reporterBuild, view.reporterNightly]).toEqual(['1.8.0', 'a1b2c3d4', '20261201']);
    // An older server, or a reporter that sends junk, leaves the day out rather than refusing the report.
    expect((await post(report({ build: 'a1b2c3d4', nightly: 'soon' }))).status).toBe(200);
    const junk = (await storage.reporters.list({}, fleet.now())).rows[0]!;
    expect([junk.build, junk.nightly]).toEqual(['a1b2c3d4', null]);
    expect((await post(report({}))).status).toBe(200);
    const released = (await storage.reporters.list({}, fleet.now())).rows[0]!;
    expect([released.build, released.nightly]).toEqual([null, null]);
  });

  it('400 with error and path for an invalid report, logging the path but not the body', async () => {
    const { app, logs } = await setup();
    const res = await request(app).post('/api/fleet/report').send({ ...fixtureReport(), v: 3, secret: 'sk-ant-should-not-be-logged' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ ok: false, error: 'unsupported protocol version', path: '$.v' });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('$.v');
    expect(logs[0]).not.toContain('sk-ant');
  });

  it('400 for malformed JSON', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/fleet/report').set('Content-Type', 'application/json').send('{"v":1,');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ ok: false, error: 'malformed JSON' });
  });

  it('413 over 512 KB', async () => {
    const { app } = await setup();
    const big = { ...fixtureReport(), pad: 'x'.repeat(600 * 1024) };
    const res = await request(app).post('/api/fleet/report').send(big);
    expect(res.status).toBe(413);
  });

  it('401 without a certificate when the server has sign-in, whatever token it sends (#683)', async () => {
    const { app, storage } = await setup('s3cret');
    const dana = await storage.people.createPerson('Dana');
    expect((await request(app).post('/api/fleet/report').send(fixtureReport())).status).toBe(401);
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', 'nope').send(fixtureReport())).status).toBe(401);
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', 's3cret').send(fixtureReport())).status).toBe(401);
    expect((await request(app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...fixtureReport(), userName: 'Dana' })).status).toBe(200); // the stand-in for her certificate
    // reads stay open
    expect((await request(app).get('/api/fleet/state')).status).toBe(200);
  });
});

describe('reads', () => {
  it('GET /state lists live sessions, KPIs and events', async () => {
    const { app } = await setup();
    await request(app).post('/api/fleet/report').send(fixtureReport());
    const res = await request(app).get('/api/fleet/state');
    expect(res.status).toBe(200);
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0].agents).toHaveLength(4);
    expect(res.body.kpis.live).toBe(1);
    expect(res.body.events).toHaveLength(3);
    expect(res.body.clearedToday).toBe(0);
  });

  it('GET /state is gzipped for a client that accepts it, and plain otherwise (#745)', async () => {
    // Both reads are made at one fixed time: the series move on by a point each second, so on the real clock two reads can differ (#1800).
    let clock = fixtureReport().sentAt;
    const { app } = await setup(null, {}, () => clock);
    await request(app).post('/api/fleet/report').send(fixtureReport());
    clock += 2_000; // the series leave out the second in progress, so the report's sample shows only once its second has passed
    const plain = await request(app).get('/api/fleet/state').set('Accept-Encoding', 'identity');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(Math.max(...plain.body.sessions[0].series.peakContext)).toBeGreaterThan(0); // the comparison below covers a series with a value in it
    const packed = await request(app).get('/api/fleet/state').set('Accept-Encoding', 'gzip');
    expect(packed.headers['content-encoding']).toBe('gzip');
    expect(packed.headers['vary']).toMatch(/Accept-Encoding/i);
    expect(packed.body).toEqual(plain.body); // supertest inflates it, so the same state arrives
  });

  it('GET /state stays plain when the router is built with compression off (#745)', async () => {
    const storage = openSqliteStorage(':memory:');
    const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' });
    await fleet.init();
    closers.push(() => fleet.close());
    const app = express();
    app.use('/api/fleet', createFleetRouter(fleet, { people: storage.people, compression: false }));
    await request(app).post('/api/fleet/report').send(fixtureReport());
    const res = await request(app).get('/api/fleet/state').set('Accept-Encoding', 'gzip');
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBeUndefined();
  });

  it('GET /sessions/:id returns a view, 404 when unknown', async () => {
    const { app } = await setup();
    const r = fixtureReport();
    await request(app).post('/api/fleet/report').send(r);
    const ok = await request(app).get(`/api/fleet/sessions/${r.session.id}`);
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe('invoice-v2');
    expect((await request(app).get('/api/fleet/sessions/nope')).status).toBe(404);
  });

  it('GET /sessions/:id/agents/:agentId/text serves the full text to a signed-in Admin, 404 when there is none, 401 with no sign-in (#1082)', async () => {
    const { app, viewer, post } = await setupSignedIn();
    const r = fixtureReport();
    r.agents[0]!.promptText = '# Task\n\nDo it.';
    await post(r);
    const url = (agent: string) => `/api/fleet/sessions/${r.session.id}/agents/${agent}/text`;
    expect((await request(app).get(url(r.agents[0]!.id))).status).toBe(401);
    const ok = await viewer.get(url(r.agents[0]!.id));
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ prompt: '# Task\n\nDo it.', answer: null });
    expect((await viewer.get(url(r.agents[1]!.id))).status).toBe(404);
    expect((await viewer.get('/api/fleet/sessions/nope/agents/x/text')).status).toBe(404);
  });

  it('the session view carries the text lengths, never the text', async () => {
    const { app } = await setup();
    const r = fixtureReport();
    r.agents[0]!.promptText = '# Task\n\nDo it.';
    await request(app).post('/api/fleet/report').send(r);
    const v = (await request(app).get(`/api/fleet/sessions/${r.session.id}`)).body;
    const a = v.agents.find((x: { id: string }) => x.id === r.agents[0]!.id);
    expect(a).toMatchObject({ promptChars: 14, answerChars: null });
    expect('promptText' in a).toBe(false);
    expect(JSON.stringify(v)).not.toContain('Do it.');
  });

  it('GET /events pages newest first with before and limit', async () => {
    const { app } = await setup();
    const r = fixtureReport();
    const events = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, t: 1000 + i, kind: 'note' as const, agentId: null, text: `n${i}`, data: null }));
    const rep: Report = { ...r, events: events.slice(0, 20) };
    await request(app).post('/api/fleet/report').send(rep);
    await request(app).post('/api/fleet/report').send({ ...r, events: events.slice(20) });
    const p1 = await request(app).get('/api/fleet/events?limit=10');
    expect(p1.body.events.map((e: { text: string }) => e.text)).toEqual(Array.from({ length: 10 }, (_, i) => `n${29 - i}`));
    const last = p1.body.events.at(-1).t;
    const p2 = await request(app).get(`/api/fleet/events?limit=10&before=${last}&sessionId=${r.session.id}`);
    expect(p2.body.events.map((e: { text: string }) => e.text)).toEqual(Array.from({ length: 10 }, (_, i) => `n${19 - i}`));
    const def = await request(app).get('/api/fleet/events');
    expect(def.body.events).toHaveLength(30);
    const capped = await request(app).get('/api/fleet/events?limit=5000');
    expect(capped.status).toBe(200);
    expect((await request(app).get('/api/fleet/events?limit=abc')).status).toBe(400);
    // A number no BIGINT column holds is a 400, not a database error.
    expect((await request(app).get('/api/fleet/events?before=100000000000000000000')).status).toBe(400);
    expect((await request(app).get('/api/fleet/events?limit=100000000000000000000')).status).toBe(400);
    expect((await request(app).get('/api/fleet/events?sessionId=nobody')).body.events).toEqual([]);
  });

  it('GET /health', async () => {
    const { app } = await setup();
    await request(app).post('/api/fleet/report').send(fixtureReport());
    const res = await request(app).get('/api/fleet/health');
    expect(res.body).toMatchObject({ ok: true, dbPath: ':memory:', liveSessions: 1, reporterVersionsSeen: ['0.14.2'] });
    expect(res.body.serverVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(res.body.reporterSupport).toEqual({ min: expect.any(String), max: expect.any(String) });
  });

  it('GET /health names the storage kind', async () => {
    expect((await request((await setup()).app).get('/api/fleet/health')).body.dbKind).toBe('unknown');
    const { app } = await setup(null, { dbKind: 'postgres' });
    expect((await request(app).get('/api/fleet/health')).body.dbKind).toBe('postgres');
  });

  it('GET /history lists ended sessions of a day', async () => {
    const { app, fleet } = await setup();
    const r = fixtureReport();
    await request(app).post('/api/fleet/report').send({ ...r, session: { ...r.session, status: 'done', endReason: 'clear' } });
    const d = new Date(fleet.now());
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const res = await request(app).get(`/api/fleet/history?day=${day}`);
    expect(res.body.sessions).toHaveLength(1);
    expect(res.body.sessions[0]).toMatchObject({ name: 'invoice-v2', endReason: 'clear', blowouts: 2, agents: 4, harness: 'claude-code', costSource: 'estimate' });
    expect((await request(app).get('/api/fleet/history?day=yesterday')).status).toBe(400);
    // a date that does not exist is a 400, not a silent roll over into the next month
    for (const bad of ['2026-02-31', '2026-13-01', '2026-00-10', '2026-04-31', '2025-02-29']) {
      const r = await request(app).get(`/api/fleet/history?day=${bad}`);
      expect(r.status, bad).toBe(400);
    }
    expect((await request(app).get('/api/fleet/history?day=2024-02-29')).status).toBe(200);
  });

  describe('paging (#195)', () => {
    /** Ends `n` sessions named s1..sn, and returns the app and today's date. */
    const endMany = async (n: number) => {
      // An hour's throttle keeps the per-session broadcast timers from firing, so no tick reads agents during a request (#494).
      const ctx = await setup(null, { throttleMs: 3_600_000 });
      const r = fixtureReport();
      for (let i = 1; i <= n; i++) {
        const session = { ...r.session, id: `5f0c2a8e-1b7d-4c3e-9a51-${String(i).padStart(12, '0')}`, name: `s${i}`, status: 'done' as const, endReason: 'clear' };
        await request(ctx.app).post('/api/fleet/report').send({ ...r, session });
      }
      const d = new Date(ctx.fleet.now());
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      return { ...ctx, day };
    };

    it('returns the first page of 50 with the whole day as the total', async () => {
      const { app, day } = await endMany(60);
      const res = await request(app).get(`/api/fleet/history?day=${day}`);
      expect(res.body).toMatchObject({ day, total: 60, page: 1, pageSize: 50 });
      expect(res.body.sessions).toHaveLength(50);
    });

    it('returns the rest on page 2 and does not repeat rows between pages', async () => {
      const { app, day } = await endMany(60);
      const one = await request(app).get(`/api/fleet/history?day=${day}&page=1&pageSize=25`);
      const two = await request(app).get(`/api/fleet/history?day=${day}&page=2&pageSize=25`);
      const three = await request(app).get(`/api/fleet/history?day=${day}&page=3&pageSize=25`);
      expect([one, two, three].map((r) => r.body.sessions.length)).toEqual([25, 25, 10]);
      const ids = [one, two, three].flatMap((r) => r.body.sessions.map((s: { id: string }) => s.id));
      expect(new Set(ids).size).toBe(60);
      const ended = [one, two, three].flatMap((r) => r.body.sessions.map((s: { endedAt: number }) => s.endedAt));
      expect(ended).toEqual([...ended].sort((a, b) => b - a));
    });

    it('builds rows for the requested page only (#273)', async () => {
      const { app, day, fleet } = await endMany(60);
      const agents = vi.spyOn(fleet.db, 'getAgents');
      try {
        await request(app).get(`/api/fleet/history?day=${day}&page=3&pageSize=25`);
        expect(agents).toHaveBeenCalledTimes(10);
        agents.mockClear();
        await request(app).get(`/api/fleet/history?day=${day}&page=1&pageSize=25`);
        expect(agents).toHaveBeenCalledTimes(25);
      } finally {
        agents.mockRestore();
      }
    });

    it('offers the same page sizes as the frontend pager (#273)', () => {
      const src = readFileSync(new URL('../../../frontend/src/fleet/admin/Pager.tsx', import.meta.url), 'utf8');
      const m = /export const PAGE_SIZES = \[([^\]]*)\]/.exec(src);
      expect(m).not.toBeNull();
      expect(m![1]!.split(',').map((n) => Number(n.trim()))).toEqual(HISTORY_PAGE_SIZES);
    });

    it('clamps a page past the end to the last page', async () => {
      const { app, day } = await endMany(60);
      const res = await request(app).get(`/api/fleet/history?day=${day}&page=9&pageSize=25`);
      expect(res.body).toMatchObject({ total: 60, page: 3, pageSize: 25 });
      expect(res.body.sessions).toHaveLength(10);
    });

    it('answers an empty day with page 1 and a total of 0', async () => {
      const { app } = await setup();
      const res = await request(app).get('/api/fleet/history?day=2020-01-01');
      expect(res.body).toMatchObject({ sessions: [], total: 0, page: 1, pageSize: 50 });
    });

    it('rejects a page or page size that is not allowed', async () => {
      const { app } = await setup();
      for (const q of ['page=0', 'page=abc', 'page=-1', 'pageSize=10', 'pageSize=abc', 'pageSize=1000']) {
        const r = await request(app).get(`/api/fleet/history?day=2024-02-29&${q}`);
        expect(r.status, q).toBe(400);
      }
    });
  });
});

describe('the activity feed (#118)', () => {
  /** The fixture as the reporter would send it now, with the option on and the given entries on its first agent. */
  const live = (activity: { at: number; kind: 'tool' | 'text'; text: string }[] = [], main: typeof activity = []): Report => {
    const r = fixtureReport();
    r.sentAt = Date.now();
    r.session.activityFeed = true;
    r.agents[0]!.activity = activity;
    if (main.length) r.session.activity = main;
    return r;
  };
  const url = (r: Report, loop: string, every = '') => `/api/fleet/sessions/${encodeURIComponent(r.session.id)}/agents/${encodeURIComponent(loop)}/activity${every}`;

  it('the report reply lists no loop while nobody watches, and the agent once a viewer fetches', async () => {
    const { viewer, post } = await setupSignedIn();
    const r = live();
    const first = await post(r);
    expect(first.body.watch).toEqual([]);
    const got = await viewer.get(url(r, r.agents[0]!.id, '?every=10'));
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ entries: [], live: true });
    expect(typeof got.body.since).toBe('number');
    const second = await post(live());
    expect(second.body.watch).toEqual([r.agents[0]!.id]);
  });

  it('serves what the reporter sent for a watched loop, numbered, and the orchestrator under @orchestrator', async () => {
    const { viewer, post } = await setupSignedIn();
    const r = live();
    await post(r);
    await viewer.get(url(r, r.agents[0]!.id));
    await viewer.get(url(r, MAIN_LOOP));
    const at = Date.now() + 5;
    const second = await post(live([{ at, kind: 'tool', text: 'Bash npm test' }, { at: at + 1, kind: 'text', text: 'Two failures.' }], [{ at, kind: 'tool', text: 'Agent Map call sites' }]));
    expect(second.body.watch.sort()).toEqual([MAIN_LOOP, r.agents[0]!.id].sort());
    const agent = await viewer.get(url(r, r.agents[0]!.id));
    expect(agent.body.entries).toEqual([
      { seq: 1, at, kind: 'tool', text: 'Bash npm test' },
      { seq: 2, at: at + 1, kind: 'text', text: 'Two failures.' },
    ]);
    const main = await viewer.get(url(r, MAIN_LOOP));
    expect(main.body.entries.map((e: { text: string }) => e.text)).toEqual(['Agent Map call sites']);
  });

  it('keeps nothing for a loop nobody watches, and never puts entries in the session view', async () => {
    const { app, fleet, post } = await setupSignedIn();
    const r = live([{ at: Date.now(), kind: 'tool', text: 'Read a' }]);
    await post(r);
    expect(fleet.activity.size).toBe(0);
    const view = (await request(app).get(`/api/fleet/sessions/${r.session.id}`)).body;
    expect(view.activityFeed).toBe(true);
    expect(JSON.stringify(view)).not.toContain('Read a');
  });

  it('404 for an unknown session or agent; a session that has left the live set answers live: false and takes no lease', async () => {
    let t = Date.now();
    const storage = openSqliteStorage(':memory:');
    const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => t);
    await fleet.init();
    closers.push(() => fleet.close());
    const app = express();
    app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: TOK, people: storage.people, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
    await fleet.features.setFeature('peer-messaging', true);
    const dana = await storage.people.createPerson('Dana');
    const post = (r: Report) => request(app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...r, userName: 'Dana' });
    const viewer = request.agent(app);
    expect((await viewer.post('/api/fleet/respond/sign-in').set('X-Podium-Respond', '1').send({ name: 'Dana', token: dana.token })).status).toBe(200);
    const r = live();
    expect((await viewer.get(url(r, 'x'))).status).toBe(404);
    await post(r);
    expect((await viewer.get(url(r, 'no-such-agent'))).status).toBe(404);
    await viewer.get(url(r, r.agents[0]!.id));
    const done = live();
    done.session.status = 'done';
    done.session.endReason = 'prompt_input_exit';
    await post(done);
    t += DEFAULT_CONFIG.lingerMs + 1;
    await fleet.sweep();
    expect(fleet.isLive(r.session.id)).toBe(false);
    expect(fleet.activity.size).toBe(0);
    const got = await viewer.get(url(r, r.agents[0]!.id));
    expect(got.status).toBe(200);
    expect(got.body).toMatchObject({ entries: [], live: false, since: null });
    expect(fleet.activity.size).toBe(0);
  });

  it('says enabled: true while the Admin flag is on', async () => {
    const { app, viewer, post } = await setupSignedIn();
    const r = live();
    await post(r);
    expect((await viewer.get(url(r, r.agents[0]!.id))).body).toMatchObject({ enabled: true, live: true });
    expect((await request(app).get('/api/fleet/state')).body.features).toEqual({ 'activity-feed': true, 'activity-output': false, respond: false, 'file-diff': false, 'peer-messaging': false, 'chat-everyone': false, 'session-recording': false, 'my-usage': false, 'background-output': false, brain: false, 'update-check': true, 'activity-history': false });
  });

  it('with the Admin flag off: no lease, enabled: false, nothing watched, nothing kept; back on resumes', async () => {
    const { app, fleet, viewer, post } = await setupSignedIn();
    const r = live();
    const aid = r.agents[0]!.id;
    await post(r);
    await viewer.get(url(r, aid, '?every=60'));
    await viewer.get(url(r, MAIN_LOOP, '?every=60'));
    const at = Date.now() + 5;
    await post(live([{ at, kind: 'tool', text: 'Bash npm test' }]));
    expect(fleet.activity.size).toBe(2);

    // Turning it off drops every lease and entry at once.
    await fleet.features.setFeature('activity-feed', false);
    expect(fleet.activity.size).toBe(0);
    expect((await request(app).get('/api/fleet/state')).body.features).toEqual({ 'activity-feed': false, 'activity-output': false, respond: false, 'file-diff': false, 'peer-messaging': false, 'chat-everyone': false, 'session-recording': false, 'my-usage': false, 'background-output': false, brain: false, 'update-check': true, 'activity-history': false });

    const off = await viewer.get(url(r, aid));
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ entries: [], since: null, live: true, enabled: false });
    expect(typeof off.body.serverTime).toBe('number');
    expect(fleet.activity.size).toBe(0);
    // The mod is told nothing is watched, and what it sends anyway is not kept.
    const reply = await post(live([{ at: at + 10, kind: 'tool', text: 'Read secret-ish' }]));
    expect(reply.body.watch).toEqual([]);
    expect(fleet.activity.size).toBe(0);
    // An unknown agent is still a 404 while off.
    expect((await viewer.get(url(r, 'no-such-agent'))).status).toBe(404);

    // Back on: the next fetch takes a lease as usual and starts empty.
    await fleet.features.setFeature('activity-feed', true);
    const on = await viewer.get(url(r, aid));
    expect(on.body).toMatchObject({ entries: [], live: true, enabled: true });
    expect(typeof on.body.since).toBe('number');
    expect((await post(live())).body.watch).toEqual([aid]);
  });

  it('a flag change reaches open browsers as a fresh snapshot carrying the flags', async () => {
    const { fleet } = await setupSignedIn();
    const seen: string[] = [];
    fleet.hub.add({ write: (c: string) => void seen.push(c), end: () => {} });
    seen.length = 0;
    await fleet.features.setFeature('activity-feed', false);
    await fleet.flush();
    const all = seen.join('');
    expect(all).toContain('event: snapshot');
    expect(all).toContain('"features":{"activity-feed":false,"activity-output":false,"respond":false,"file-diff":false,"peer-messaging":false,"chat-everyone":false,"session-recording":false,"my-usage":false,"background-output":false,"brain":false,"update-check":true,"activity-history":false}');
  });

  it('a session that is deleted takes its feed with it', async () => {
    const { fleet, viewer, post } = await setupSignedIn();
    const r = live();
    await post(r);
    await viewer.get(url(r, r.agents[0]!.id));
    expect(fleet.activity.size).toBe(1);
    await fleet.deleteSession(r.session.id);
    expect(fleet.activity.size).toBe(0);
  });
});

describe('DELETE /sessions/:id', () => {
  it('removes a session; requires the token when configured; 404 when unknown', async () => {
    const { app, storage } = await setup('t');
    const dana = await storage.people.createPerson('Dana');
    const r = fixtureReport();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...r, userName: 'Dana' });
    expect((await request(app).delete(`/api/fleet/sessions/${r.session.id}`)).status).toBe(401);
    expect((await request(app).delete(`/api/fleet/sessions/${r.session.id}`).set('X-Podium-Token', 't')).status).toBe(200);
    expect((await request(app).delete(`/api/fleet/sessions/${r.session.id}`).set('X-Podium-Token', 't')).status).toBe(404);
    expect((await request(app).get('/api/fleet/state')).body.sessions).toHaveLength(0);
  });
});

describe('POST /sessions/:id/drop', () => {
  it('removes a stale session without a token; 409 while it is not stale; 404 when unknown', async () => {
    const { app, storage } = await setup('t');
    const dana = await storage.people.createPerson('Dana');
    const r = fixtureReport();
    await request(app).post('/api/fleet/report').set('X-Podium-Token', dana.token).send({ ...r, userName: 'Dana' });
    expect((await request(app).post(`/api/fleet/sessions/${r.session.id}/drop`)).status).toBe(409);
    expect((await request(app).post('/api/fleet/sessions/nope/drop')).status).toBe(404);
    // A restarted server treats stored sessions as stale until they report again.
    const restarted = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' });
    await restarted.init();
    closers.push(() => restarted.close());
    const app2 = express();
    app2.use('/api/fleet', createFleetRouter(restarted, { token: 't', log: () => {} }));
    expect((await request(app2).post(`/api/fleet/sessions/${r.session.id}/drop`)).status).toBe(200);
    expect((await request(app2).get('/api/fleet/state')).body.sessions).toHaveLength(0);
    expect((await request(app2).get(`/api/fleet/sessions/${r.session.id}`)).status).toBe(200);
  });
});

describe('GET /stream', () => {
  it('ends a client that stops reading and keeps one that reads, over a real socket (#748)', async () => {
    const { app, fleet } = await setup();
    (fleet.hub as unknown as { maxQueuedBytes: number }).maxQueuedBytes = 1024 * 1024;
    const reasons: string[] = [];
    fleet.hub.onSlowClient = (r) => reasons.push(r);
    const server = app.listen(0, '127.0.0.1');
    closers.push(() => server.close());
    await new Promise<void>((r) => server.once('listening', () => r()));
    const { port } = server.address() as AddressInfo;
    // A reader, and a socket that sends the request and never reads.
    let readBytes = 0;
    const reader = http.get({ host: '127.0.0.1', port, path: '/api/fleet/stream' }, (res) => res.on('data', (c: Buffer) => (readBytes += c.length)));
    const stalled = net.connect(port, '127.0.0.1', () => stalled.write('GET /api/fleet/stream HTTP/1.1\r\nHost: x\r\n\r\n'));
    stalled.pause();
    stalled.on('error', () => {});
    closers.push(() => { reader.destroy(); stalled.destroy(); });
    for (let i = 0; i < 500 && fleet.hub.size < 2; i++) await new Promise((r) => setTimeout(r, 10));
    expect(fleet.hub.size).toBe(2);
    const pad = 'x'.repeat(256 * 1024);
    for (let i = 0; i < 200 && fleet.hub.size === 2; i++) {
      fleet.hub.broadcast('tick', { pad });
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(fleet.hub.size).toBe(1);
    expect(reasons).toHaveLength(1);
    const before = readBytes;
    fleet.hub.broadcast('tick', { pad: 'y' });
    await new Promise((r) => setTimeout(r, 100));
    expect(readBytes).toBeGreaterThan(before);
    expect(fleet.hub.size).toBe(1);
  });

  it('streams a snapshot, then session and activity messages, with SSE headers', async () => {
    const { app, fleet } = await setup();
    const server = app.listen(0, '127.0.0.1');
    closers.push(() => server.close());
    await new Promise<void>((r) => server.once('listening', () => r()));
    const { port } = server.address() as AddressInfo;
    const received: string[] = [];
    const { headers, done } = await new Promise<{ headers: http.IncomingHttpHeaders; done: Promise<void> }>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/api/fleet/stream', headers: { 'Accept-Encoding': 'gzip' } }, (res) => {
        res.setEncoding('utf8');
        const done = new Promise<void>((fin) => {
          res.on('data', (c: string) => {
            received.push(c);
            const all = received.join('');
            if (all.includes('event: session')) {
              req.destroy();
              fin();
            }
          });
        });
        resolve({ headers: res.headers, done });
      });
      req.on('error', reject);
    });
    expect(headers['content-type']).toMatch(/^text\/event-stream/);
    expect(headers['cache-control']).toMatch(/no-cache/);
    expect(headers['content-encoding']).toBeUndefined(); // the stream is never compressed, whatever the client accepts (#745, SPEC 7.6)
    // wait for the snapshot, then report
    while (!received.join('').includes('event: snapshot')) await new Promise((r) => setTimeout(r, 10));
    expect(fleet.hub.size).toBe(1);
    await fleet.ingest(fixtureReport());
    await done;
    const all = received.join('');
    expect(all.startsWith('retry: 2000')).toBe(true);
    expect(all.indexOf('event: snapshot')).toBeLessThan(all.indexOf('event: activity'));
    expect(all).toContain('event: session');
    // the hub forgets the client once its socket closes
    for (let i = 0; i < 50 && fleet.hub.size > 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(fleet.hub.size).toBe(0);
  });
});

describe('the update notice (#499)', () => {
  const stubRelease = (tag: string) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ tag_name: tag, html_url: 'x', prerelease: false, draft: false }), { status: 200 })));
  afterEach(() => vi.unstubAllGlobals());

  it('carries a newer release in the state body, with the release link', async () => {
    stubRelease('v99.0.0');
    const { app, fleet } = await setup();
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toBeNull();
    await fleet.updates.check();
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toEqual({
      latest: '99.0.0',
      url: 'https://github.com/eengelking/podium/releases/tag/v99.0.0',
    });
  });

  it('shows nothing when the release is not newer than the running server', async () => {
    stubRelease('v0.0.1');
    const { app, fleet } = await setup();
    await fleet.updates.check();
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toBeNull();
  });

  it('dismisses the release it names for everyone, without a token, and shows a still newer release again', async () => {
    stubRelease('v99.0.0');
    const { app, fleet } = await setup('t');
    await fleet.updates.check();
    const res = await request(app).post('/api/fleet/update-notice/close').send({ version: '99.0.0' });
    expect(res.status).toBe(200);
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toBeNull();
    expect(fleet.wall.updateDismissed()).toBe('99.0.0');
    stubRelease('v99.0.1');
    await fleet.updates.check();
    expect((await request(app).get('/api/fleet/state')).body.wall.update?.latest).toBe('99.0.1');
  });

  it('keeps a dismissal across a restart and tells open streams', async () => {
    const { fleet } = await setup();
    const sent: string[] = [];
    fleet.hub.add({ write: (c: string) => (sent.push(c), true), end() {} } as never);
    await fleet.wall.dismissUpdate('99.0.0');
    await fleet.flush();
    expect(sent.join('')).toContain('event: wall');
    expect(sent.join('')).toContain('"update":null');
    await fleet.wall.dismissUpdate('99.0.0');
    await fleet.flush();
    expect(sent.join('').match(/event: wall/g)).toHaveLength(1);
  });

  it('never moves a dismissal back to an older release', async () => {
    const { fleet } = await setup();
    await fleet.wall.dismissUpdate('99.0.1');
    await fleet.wall.dismissUpdate('99.0.0');
    expect(fleet.wall.updateDismissed()).toBe('99.0.1');
  });

  it('refuses to close a release newer than the one on offer, or when none is on offer, so a made-up version cannot silence every later release', async () => {
    stubRelease('v99.0.0');
    const { app, fleet } = await setup();
    const close = (version: string) => request(app).post('/api/fleet/update-notice/close').send({ version });
    const none = await close('99.0.0');
    expect(none.status).toBe(400);
    expect(none.body).toMatchObject({ ok: false, path: '$.version' });
    await fleet.updates.check();
    expect((await close('999.0.0')).status).toBe(400);
    expect(fleet.wall.updateDismissed()).toBeNull();
    expect((await close('99.0.0')).status).toBe(200);
    expect(fleet.wall.updateDismissed()).toBe('99.0.0');
  });

  it('rejects a version that is not MAJOR.MINOR.PATCH', async () => {
    const { app } = await setup();
    for (const body of [{}, { version: 5 }, { version: 'latest' }, { version: '1.2' }, { version: '1.2.3-rc.1' }, { version: 'v1.2.3' }]) {
      const res = await request(app).post('/api/fleet/update-notice/close').send(body);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ ok: false, path: '$.version' });
    }
  });

  it('makes no request to GitHub and shows no notice while the Release check is off, and checks as soon as it is turned on', async () => {
    stubRelease('v99.0.0');
    const { app, fleet } = await setup();
    await fleet.features.setFeature('update-check', false);
    await fleet.updates.check();
    expect(fetch).not.toHaveBeenCalled();
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toBeNull();
    await fleet.features.setFeature('update-check', true);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await vi.waitFor(async () => expect((await request(app).get('/api/fleet/state')).body.wall.update?.latest).toBe('99.0.0'));
  });

  it('removes a notice that was showing when the Release check is turned off', async () => {
    stubRelease('v99.0.0');
    const { app, fleet } = await setup();
    await fleet.updates.check();
    await fleet.features.setFeature('update-check', false);
    expect((await request(app).get('/api/fleet/state')).body.wall.update).toBeNull();
  });

  it('ignores a dismissal that is not a version it can read, so a bad stored value never hides a release', async () => {
    stubRelease('v99.0.0');
    const { app, fleet, storage } = await setup();
    await fleet.updates.check();
    storage.sqliteHandle.prepare("INSERT INTO settings (key, value) VALUES ('wall_update_dismissed', 'junk')").run();
    expect(fleet.wall.updateDismissed()).toBeNull();
    expect((await request(app).get('/api/fleet/state')).body.wall.update?.latest).toBe('99.0.0');
  });
});

describe('wall notices', () => {
  it('closes a known notice without a token, rejects an unknown one, and carries the switches in the state body', async () => {
    const { app, fleet } = await setup('t');
    expect((await request(app).get('/api/fleet/state')).body.wall).toEqual({ notices: { 'background-sessions': true, 'concluded-direct-messages': true }, showBackgroundSessions: false, cardTitleMachine: false, update: null });
    expect((await request(app).post('/api/fleet/notices/nope/close')).status).toBe(400);
    expect((await request(app).post('/api/fleet/notices/background-sessions/close')).status).toBe(200);
    expect((await request(app).get('/api/fleet/state')).body.wall.notices['background-sessions']).toBe(false);
    expect(fleet.wall.noticeOn('background-sessions')).toBe(false);
  });

  it('sets the background-sessions setting without a token and rejects a non-boolean', async () => {
    const { app } = await setup('t');
    expect((await request(app).put('/api/fleet/wall/background-sessions').send({ show: 'yes' })).status).toBe(400);
    expect((await request(app).put('/api/fleet/wall/background-sessions').send({ show: true })).status).toBe(200);
    expect((await request(app).get('/api/fleet/state')).body.wall.showBackgroundSessions).toBe(true);
  });

  it('keeps the switches across a restart and tells open streams when one changes', async () => {
    const { fleet, storage } = await setup();
    const sent: string[] = [];
    fleet.hub.add({ write: (c: string) => (sent.push(c), true), end() {} } as never);
    await fleet.wall.setNotice('background-sessions', false);
    await fleet.flush();
    expect(sent.join('')).toContain('event: wall');
    const restarted = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' });
    await restarted.init();
    closers.push(() => restarted.close());
    expect(restarted.wall.noticeOn('background-sessions')).toBe(false);
  });
});
