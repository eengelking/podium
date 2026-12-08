// The Admin settings for the brain's weight (#1400, SPEC 13.4): the amounts and the half-life, checked, audited, and applying from the change on.
import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const T0 = 1_800_000_000_000;

async function unlocked(withBrain = true) {
  const storage = openSqliteStorage(':memory:');
  const app = express();
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage: withBrain ? storage : { tx: storage.tx.bind(storage) }, people: storage.people, now: () => T0, log: () => {} }));
  const agent = request.agent(app);
  expect((await agent.post('/api/admin/unlock').set(H).send({ name: 'Admin', token: SECRET })).status).toBe(200);
  return { agent, storage };
}

describe('the brain weight settings', () => {
  it('start at the defaults, are changed one or several at a time, and are written to the Admin log without any memory', async () => {
    const { agent, storage } = await unlocked();
    expect((await agent.get('/api/admin/settings')).body.brainWeights).toEqual({ use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 });
    const out = await agent.put('/api/admin/settings').set(H).send({ brainWeights: { up: 5, halfLifeDays: 30 } });
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, brainWeights: { up: 5, halfLifeDays: 30, down: -4 }, more: false });
    expect(await storage.brain.weightSettings()).toMatchObject({ up: 5, halfLifeDays: 30 });
    const log = (await storage.people.listLog({ page: 1, pageSize: 10 })).rows;
    expect(log[0]).toMatchObject({ kind: 'brain_weights_changed' });
    expect(log[0]!.detail).toContain('up 3 to 5');
    // Setting what is already set changes nothing and says so.
    expect((await agent.put('/api/admin/settings').set(H).send({ brainWeights: { up: 5 } })).status).toBe(200);
  });

  it('refuses an amount out of its range, a name it does not know and a body that is not an object', async () => {
    const { agent, storage } = await unlocked();
    for (const bad of [{ up: 1000 }, { halfLifeDays: 0 }, { nope: 1 }, [], 'x', null]) {
      const out = await agent.put('/api/admin/settings').set(H).send({ brainWeights: bad });
      expect(out.status).toBe(400);
      expect(out.body.ok).toBe(false);
    }
    expect(await storage.brain.weightSettings()).toMatchObject({ up: 3, halfLifeDays: 90 });
  });

  it('is refused where the brain has no store', async () => {
    const { agent } = await unlocked(false);
    expect((await agent.put('/api/admin/settings').set(H).send({ brainWeights: { up: 4 } })).status).toBe(400);
    expect((await agent.get('/api/admin/settings')).body).not.toHaveProperty('brainWeights');
  });
});
