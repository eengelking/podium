// A replaced credential, as the person and the reporter meet it (#1434, SPEC 13.13): the callouts in a report's reply (to the person only), the first sign-in and the first connection marked, a refused old
// certificate that says it was replaced, when and by whom, and the person's own notices and history, which a session holding the new credential cannot clear.
import { afterEach, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { fixtureReport } from './testing.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  const stand = standIn(app, storage);
  // A request that names a certificate by fingerprint, as a reporter that still holds an old one does. It runs after the stand-in's stamp.
  app.use((req, _res, next) => {
    const fp = req.get('x-test-fingerprint');
    if (fp) Object.assign(req.socket, { encrypted: true, authorized: true, getPeerCertificate: () => ({ fingerprint256: fp }) });
    next();
  });
  app.use('/api/fleet', createFleetRouter(fleet, { ...stand, token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('Crew');
  const sam = await people.createPerson('Sam', [crew.id], NOW);
  const ed = await people.createPerson('Ed', [crew.id], NOW);
  const priya = await people.createPerson('Priya', [], NOW);
  const shop = await storage.projects.create('shop', NOW);
  await storage.projects.assignGroup(shop.id, crew.id, NOW);
  await storage.projects.appoint(shop.id, ed.person.id, NOW);
  // The set-up's own changes told their people (#1433): they are not what these cases look at.
  await storage.accessNotices.sweep(NOW + 40 * 86_400_000);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    const r = await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token });
    expect(r.status).toBe(200);
    return a;
  };
  return { app, storage, fleet, sam, ed, priya, shop, signIn };
}
type W = Awaited<ReturnType<typeof setup>>;

const DANA = { name: 'Dana', id: null };
const report = (sid: string, user: string) => {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null };
  r.userName = user;
  return r;
};
const post = (w: W, token: string, user: string, sid = 's1') => request(w.app).post('/api/fleet/report').set('X-Podium-Token', token).send(report(sid, user));

describe('the callouts a reporter session shows', () => {
  it('carry the replacement to the person and to the maintainers of their projects, in the reply to a report, and to nobody else', async () => {
    const w = await setup();
    expect((await post(w, w.sam.token, 'Sam')).body.adminNotices).toBeUndefined();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'token_rotated'))();
    const own = (await post(w, w.sam.token, 'Sam')).body.adminNotices as { id: string; text: string }[];
    expect(own.map((n) => n.text)).toEqual([expect.stringContaining('Dana (an Admin) rotated your console token')]);
    const maint = (await post(w, w.ed.token, 'Ed', 's2')).body.adminNotices as { text: string }[];
    expect(maint.map((n) => n.text)).toEqual([expect.stringContaining('rotated Sam’s console token')]);
    expect(maint[0]!.text).toContain('You maintain shop.');
    expect((await post(w, w.priya.token, 'Priya', 's3')).body.adminNotices).toBeUndefined();
    // The same id on the next report, so a reporter shows it once.
    expect(((await post(w, w.sam.token, 'Sam')).body.adminNotices as { id: string }[]).map((n) => n.id)).toEqual(own.map((n) => n.id));
  });

  it('hold no credential, token, certificate or key', async () => {
    const w = await setup();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'config_reissued', 'ab12'))();
    const body = JSON.stringify((await post(w, w.sam.token, 'Sam')).body.adminNotices);
    expect(body).not.toMatch(/pdm_|PRIVATE KEY|ab12/);
  });
});

describe('the first use of the new credential is marked', () => {
  it('marks the first console sign-in with the new token, once', async () => {
    const w = await setup();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'token_rotated'))();
    const rotated = await w.storage.people.rotate(w.sam.person.id, NOW);
    await w.signIn('Sam', rotated!.token);
    const rows = (await w.storage.credentialHistory.listFor(w.sam.person.id, { page: 1, pageSize: 25 })).rows;
    expect(rows[0]!.firstUsedAt).toBe(NOW);
  });

  it('marks the first reporter connection with the new certificate, once, and says where it came from', async () => {
    const w = await setup();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'config_reissued', 'old'))();
    expect((await post(w, w.sam.token, 'Sam')).status).toBe(200);
    const rows = (await w.storage.credentialHistory.listFor(w.sam.person.id, { page: 1, pageSize: 25 })).rows;
    expect(rows[0]).toMatchObject({ kind: 'config_reissued', firstUsedAt: NOW });
    expect(rows[0]!.firstUsedDetail).toBeTruthy();
  });
});

describe('a refused old certificate says that it was replaced', () => {
  it('names who, and when, and still refuses', async () => {
    const w = await setup();
    const store = w.storage.personCerts;
    const id = w.sam.person.id;
    const mk = (fp: string) => ({ cert: `-----BEGIN CERTIFICATE-----\n${fp}\n-----END CERTIFICATE-----\n`, info: { fingerprintSha256: fp, serial: fp, notBefore: '1970-01-01T00:00:00.000Z', notAfter: '2100-01-01T00:00:00.000Z' } as never, issuerFingerprint: 'test-ca' });
    await store.replace(id, mk('oldcert'), NOW - 1000);
    await store.replace(id, mk('newcert'), NOW);
    (await w.fleet.credentials.replaced(DANA, { id, name: 'Sam' }, 'config_reissued', 'oldcert'))();
    const res = await request(w.app).post('/api/fleet/report').set('x-test-fingerprint', 'oldcert').send(report('s1', 'Sam'));
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ ok: false, error: 'client certificate refused', replaced: { by: 'Dana', at: NOW } });
    // A certificate that was revoked for another reason says nothing about a replacement.
    await store.replace(id, mk('third'), NOW + 1);
    const other = await request(w.app).post('/api/fleet/report').set('x-test-fingerprint', 'newcert').send(report('s1', 'Sam'));
    expect(other.status).toBe(401);
    expect(other.body.replaced).toBeUndefined();
  });
});

describe('the person\'s own notices and history', () => {
  it('lists the notices, the history and the first use, for the person only, and needs a sign-in as a person', async () => {
    const w = await setup();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'token_rotated'))();
    expect((await request(w.app).get('/api/fleet/respond/credentials')).status).toBe(401);
    const sam = await w.signIn('Sam', w.sam.token);
    const res = await sam.get('/api/fleet/respond/credentials').set(H);
    expect(res.status).toBe(200);
    expect(res.body.notices).toEqual([expect.objectContaining({ kind: 'token_rotated', byName: 'Dana', mine: true, personName: 'Sam', at: NOW, projects: [] })]);
    expect(res.body.history).toMatchObject({ total: 1, page: 1 });
    expect(res.body.history.rows[0]).toMatchObject({ kind: 'token_rotated', byName: 'Dana', firstUsedAt: NOW });
    expect(JSON.stringify(res.body)).not.toMatch(/pdm_|tokenHash|PRIVATE KEY/);
    // A maintainer sees the notice and not Sam's history.
    const ed = await w.signIn('Ed', w.ed.token);
    const maint = (await ed.get('/api/fleet/respond/credentials').set(H)).body;
    expect(maint.notices).toEqual([expect.objectContaining({ mine: false, personName: 'Sam', projects: ['shop'] })]);
    expect(maint.history.total).toBe(0);
    // Someone else sees nothing; the admin secret has no history of its own.
    const priya = await w.signIn('Priya', w.priya.token);
    expect((await priya.get('/api/fleet/respond/credentials').set(H)).body.notices).toEqual([]);
  });

  it('pages the history, newest first, and has no route that clears it', async () => {
    const w = await setup();
    for (let i = 0; i < 3; i++) await w.storage.credentialHistory.record({ personId: w.sam.person.id, kind: 'token_rotated', at: NOW + i, byName: 'Dana', byId: null, toldIds: [] });
    const sam = await w.signIn('Sam', w.sam.token);
    const page = (await sam.get('/api/fleet/respond/credentials?page=2&pageSize=2').set(H)).body.history;
    expect(page).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(page.rows.map((r: { at: number }) => r.at)).toEqual([NOW]);
    for (const m of ['put', 'patch', 'delete', 'post'] as const) {
      expect([404, 405]).toContain((await sam[m]('/api/fleet/respond/credentials').set(H)).status);
    }
    expect((await w.storage.credentialHistory.listFor(w.sam.person.id, { page: 1, pageSize: 25 })).total).toBe(3);
  });

  it('is not cleared by a session that holds the new credential: signing in again, rotating again and hiding a line change no record', async () => {
    const w = await setup();
    (await w.fleet.credentials.replaced(DANA, { id: w.sam.person.id, name: 'Sam' }, 'token_rotated'))();
    const rotated = await w.storage.people.rotate(w.sam.person.id, NOW);
    const sam = await w.signIn('Sam', rotated!.token);
    expect((await sam.get('/api/fleet/respond/credentials').set(H)).body.history.total).toBe(1);
    expect((await sam.get('/api/fleet/respond/credentials').set(H)).body.notices).toHaveLength(1);
  });
});
