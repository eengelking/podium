// GET /api/fleet/respond/peers/refused: the signed-in person's own refused token reporters (#684). Only their own, never an Admin's read of someone else's.
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../logging/logger.js';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { REFUSED_TOKEN_RETAIN_MS } from '../storage/rows.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createRespondBridge } from './respondBridge.js';
import { Lockout } from './lockout.js';
import { createFleetRouter } from './routes.js';
import { PEER_MESSAGING } from '../storage/features.js';

const SECRET = 'admin-secret-for-the-refused-tests';
const H = { 'X-Podium-Respond': '1' };
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup() {
  const now = () => 1_800_000_000_000;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  const app = express();
  const logger = createLogger({ format: 'json', write: () => {} });
  app.use('/api/fleet', createFleetRouter(fleet, { token: SECRET, people: storage.people, reporters: storage.reporters, lockout: new Lockout(now), respondBridge: createRespondBridge(), logger }));
  const ed = await storage.people.createPerson('Ed');
  const una = await storage.people.createPerson('Una');
  const signIn = async (name: string, token: string) => {
    const agent = request.agent(app);
    expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return agent;
  };
  return { app, fleet, storage, ed, una, signIn, now };
}

describe('GET /respond/peers/refused', () => {
  it('lists the signed-in person\'s refused token reporters, newest first, and no one else\'s', async () => {
    const s = await setup();
    const t = s.now();
    await s.storage.reporters.noteRefusedToken({ personId: s.ed.person.id, source: '10.0.0.5', reason: 'refused over HTTP' }, t - 5_000);
    await s.storage.reporters.noteRefusedToken({ personId: s.ed.person.id, source: '10.0.0.6', reason: 'refused over HTTP' }, t - 1_000);
    await s.storage.reporters.noteRefusedToken({ personId: s.una.person.id, source: '10.0.0.7', reason: 'refused over HTTP' }, t - 1_000);
    const res = await (await s.signIn('Ed', s.ed.token)).get('/api/fleet/respond/peers/refused');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      refused: [
        { source: '10.0.0.6', machineName: null, reason: 'refused over HTTP', firstAt: t - 1_000, lastAt: t - 1_000, count: 1 },
        { source: '10.0.0.5', machineName: null, reason: 'refused over HTTP', firstAt: t - 5_000, lastAt: t - 5_000, count: 1 },
      ],
      retainDays: REFUSED_TOKEN_RETAIN_MS / 86_400_000,
      serverTime: t,
    });
    expect(JSON.stringify(res.body)).not.toContain('10.0.0.7');
  });

  it('refuses no sign-in and the admin secret, which has no reporters of its own, and shows a person only their own', async () => {
    const s = await setup();
    expect((await (await s.signIn('Una', s.una.token)).get('/api/fleet/respond/peers/refused')).body.refused).toEqual([]);
    expect((await request(s.app).get('/api/fleet/respond/peers/refused')).status).toBe(403);
    const admin = request.agent(s.app);
    expect((await admin.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Admin', token: SECRET })).status).toBe(200);
    expect((await admin.get('/api/fleet/respond/peers/refused')).status).toBe(403);
  });

  it('works with orchestrator messaging off, because a person on a token needs to see it whatever else is on', async () => {
    const s = await setup();
    const agent = await s.signIn('Ed', s.ed.token);
    await s.storage.reporters.noteRefusedToken({ personId: s.ed.person.id, source: '10.0.0.5', reason: 'r' }, s.now());
    // The Admin turns messaging off after the sign-in: the route reads no flag.
    await s.fleet.features.setFeature(PEER_MESSAGING, false);
    expect((await agent.get('/api/fleet/respond/peers/refused')).body.refused).toHaveLength(1);
  });
});
