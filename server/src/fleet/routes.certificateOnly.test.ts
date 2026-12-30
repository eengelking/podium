// A reporter connects with a certificate and nothing else (#683). A token over HTTP on a route a reporter calls is refused with
// the words that say what to do; a certificate is unaffected; the operator's DELETE keeps its token.
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standInCertificates } from './testCertificates.js';
import { fixtureReport } from './testing.js';

const SECRET = 'admin-secret-0123456789';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

/** `withCertificate` mounts the stand-in for mutual TLS; without it every request is a plain connection that presents no certificate. */
async function setup(o: { secret?: string | null; withCertificate?: boolean } = {}) {
  const secret = o.secret === undefined ? SECRET : o.secret;
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' });
  await fleet.init();
  closers.push(() => fleet.close());
  const stand = standInCertificates({ people: storage.people, store: storage.personCerts });
  const app = express();
  if (o.withCertificate) app.use(stand.stamp);
  app.use('/api/fleet', createFleetRouter(fleet, { token: secret, people: storage.people, reporters: storage.reporters, log: () => {}, certs: stand.certs }));
  return { app, storage, fleet };
}

const report = (userName: string | null, id = 'sess-1') => {
  const r = fixtureReport() as unknown as Record<string, unknown> & { session: { id: string } };
  return { ...r, session: { ...r.session, id }, ...(userName ? { userName } : {}) };
};
const WORDS = /reporter config/;

describe('the stand-in certificate', () => {
  it('goes with its request, so the next one on the same connection starts with no TLS on its socket', async () => {
    const storage = openSqliteStorage(':memory:');
    closers.push(() => void storage.close());
    const { token } = await storage.people.createPerson('Dana');
    const seen: { socket: unknown; before: unknown }[] = [];
    const stamped: unknown[] = [];
    const tls = (s: unknown) => (s as { encrypted?: boolean }).encrypted;
    const app = express();
    app.use((req, _res, next) => {
      seen.push({ socket: req.socket, before: tls(req.socket) });
      next();
    });
    app.use(standInCertificates({ people: storage.people, store: storage.personCerts }).stamp);
    app.get('/', (req, res) => {
      stamped.push(tls(req.socket));
      res.end();
    });
    await request(app).get('/').set('X-Podium-Token', token);
    await request(app).get('/');
    expect(seen[1].socket).toBe(seen[0].socket);
    expect(seen.map((s) => s.before)).toEqual([undefined, undefined]);
    expect(stamped).toEqual([true, false]);
  });
});

describe('a reporter route takes a certificate and nothing else', () => {
  it('refuses a person token on a report and says to use a reporter config', async () => {
    const { app, storage, fleet } = await setup();
    const { token } = await storage.people.createPerson('Dana');
    const res = await request(app).post('/api/fleet/report').set('X-Podium-Token', token).send(report('Dana'));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(WORDS);
    expect(await fleet.db.getSession('sess-1')).toBeUndefined();
  });

  it('refuses the admin secret the same way', async () => {
    const { app } = await setup();
    const res = await request(app).post('/api/fleet/report').set('X-Podium-Token', SECRET).send(report(null));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatch(WORDS);
  });

  it('refuses a token on the hook, the peers read and the recording route', async () => {
    const { app, storage } = await setup();
    const { token } = await storage.people.createPerson('Dana');
    for (const [method, path] of [['post', '/api/fleet/hook'], ['get', '/api/fleet/sessions/s1/peers'], ['post', '/api/fleet/sessions/s1/recording'], ['get', '/api/fleet/sessions/s1/chat/channels']] as const) {
      const res = await request(app)[method](path).set('X-Podium-Token', token).send({});
      expect([method, path, res.status]).toEqual([method, path, 401]);
    }
  });

  it('accepts a request that presents a certificate, and records that the reporter used one', async () => {
    const { app, storage } = await setup({ withCertificate: true });
    const { token } = await storage.people.createPerson('Dana');
    const res = await request(app).post('/api/fleet/report').set('X-Podium-Token', token).send(report('Dana'));
    expect(res.status).toBe(200);
    const rows = (await storage.reporters.list({}, Date.now())).rows;
    expect(rows.map((r) => r.credentialKind)).toEqual(['certificate']);
  });

  it('accepts a report with no credential on a server that has no sign-in', async () => {
    const { app } = await setup({ secret: null });
    expect((await request(app).post('/api/fleet/report').send(report(null))).status).toBe(200);
  });

  it('leaves the operator DELETE on its token', async () => {
    const { app } = await setup();
    const res = await request(app).delete('/api/fleet/sessions/nope').set('X-Podium-Token', SECRET);
    expect(res.status).toBe(404);
  });
});
