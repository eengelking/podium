// Another person signing in to the console ends the Admin session this browser holds (#1547, SPEC 6): the newcomer must not get the powers of the one before.
// Enforced at the sign-in route. The Admin cookie is scoped to /api/admin and is not sent there, so a second cookie that can only name the session, never open
// anything, goes with every request. A client-side agent is used, so what is sent is what a browser's cookie rules would send.
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from '../fleet/fleet.js';
import { createFleetRouter } from '../fleet/routes.js';
import { standIn } from '../fleet/testCertificates.js';
import { Lockout } from '../fleet/lockout.js';
import { createRespondBridge } from '../fleet/respondBridge.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'admin-secret';
const R = { 'X-Podium-Respond': '1' };
const A = { 'X-Podium-Admin': '1' };

const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup() {
  const storage = openSqliteStorage(':memory:');
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' });
  await fleet.init();
  const people = storage.people;
  const lockout = new Lockout(fleet.now);
  const respondBridge = createRespondBridge();
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, log: () => {} }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, features: fleet.features, lockout, respondBridge, log: () => {} }));
  closers.push(() => fleet.close());
  const admins = (await people.allGroups()).find((g) => g.builtIn)!;
  const priya = await people.createPerson('Priya', admins.id);
  const quinn = await people.createPerson('Quinn', admins.id);
  const ed = await people.createPerson('Ed');
  const browser = request.agent(app);
  const signIn = (name: string, token: string, path = '/api/fleet/respond/sign-in') => browser.post(path).set(R).send({ name, token });
  const unlock = (name: string, token: string) => browser.post('/api/admin/unlock').set(A).send({ name, token });
  /** The status of an Admin read with this browser's cookies: 200 while the Admin session is open, 401 once it has ended. */
  const adminStatus = async () => (await browser.get('/api/admin/people').set(A)).status;
  const session = async () => (await browser.get('/api/admin/session')).body as { unlocked: boolean; personId: number | null; ended?: string };
  return { app, people, priya, quinn, ed, browser, signIn, unlock, adminStatus, session };
}

describe('another person signing in ends the Admin session of the browser (#1547)', () => {
  it('sends the sign-in route a cookie that names the session and opens nothing', async () => {
    const w = await setup();
    const res = await w.unlock('Priya', w.priya.token);
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const admin = cookies.find((c) => c.startsWith('podium_admin='))!;
    const ref = cookies.find((c) => c.startsWith('podium_admin_ref='))!;
    expect(admin).toContain('Path=/api/admin');
    // Path=/ : the routes match in any letter case, and a cookie path does not, so a narrower path could be stepped around.
    expect(ref).toMatch(/; Path=\/;/);
    expect(ref).toContain('HttpOnly');
    expect(ref).toContain('SameSite=Strict');
    const value = (c: string) => c.split(';')[0]!.split('=')[1]!;
    expect(value(ref)).not.toBe(value(admin));
    const asAdminCookie = await request(w.app).get('/api/admin/people').set(A).set('Cookie', `podium_admin=${value(ref)}`);
    expect(asAdminCookie.status).toBe(401);
  });

  it('ends it when another person signs in, and says why to the page that held it', async () => {
    const w = await setup();
    expect((await w.unlock('Priya', w.priya.token)).status).toBe(200);
    expect(await w.adminStatus()).toBe(200);
    expect((await w.signIn('Ed', w.ed.token)).status).toBe(200);
    expect(await w.adminStatus()).toBe(401);
    expect(await w.session()).toMatchObject({ unlocked: false, personId: null, ended: 'another-sign-in' });
  });

  it('ends it whatever letter case or trailing slash the sign-in route is called with', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    expect((await w.signIn('Ed', w.ed.token, '/API/Fleet/Respond/Sign-In/')).status).toBe(200);
    expect(await w.adminStatus()).toBe(401);
  });

  it('ends it for another Administrator too, who then opens Admin only as themselves', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    await w.signIn('Quinn', w.quinn.token);
    expect(await w.adminStatus()).toBe(401);
    expect((await w.browser.post('/api/admin/unlock/from-respond').set(A)).status).toBe(200);
    expect(await w.session()).toMatchObject({ unlocked: true, personId: w.quinn.person.id });
    expect((await w.session()).ended).toBeUndefined();
  });

  it('keeps it when the same person signs in, also with the new token after replacing their own', async () => {
    const w = await setup();
    await w.signIn('Priya', w.priya.token);
    expect((await w.browser.post('/api/admin/unlock/from-respond').set(A)).status).toBe(200);
    const rotated = await w.browser.post(`/api/admin/people/${w.priya.person.id}/rotate`).set(A);
    expect(rotated.status).toBe(200);
    // Replacing your own token ends your own sign-in, not the Admin session that shows the new token.
    expect((await w.browser.get('/api/fleet/respond/me')).body.signedIn).toBe(false);
    expect((await w.signIn('Priya', rotated.body.token)).status).toBe(200);
    expect(await w.adminStatus()).toBe(200);
  });

  it('ends it after a sign-out and then another person signing in, while a sign-out alone ends nothing', async () => {
    const w = await setup();
    await w.signIn('Priya', w.priya.token);
    await w.unlock('Priya', w.priya.token);
    expect((await w.browser.post('/api/fleet/respond/sign-out').set(R)).status).toBe(200);
    expect(await w.adminStatus()).toBe(200);
    await w.signIn('Ed', w.ed.token);
    expect(await w.adminStatus()).toBe(401);
  });

  it('changes nothing on a sign-in that fails', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    expect((await w.signIn('Ed', 'wrong')).status).toBe(401);
    expect((await w.signIn('Priya', w.ed.token)).status).toBe(401);
    expect((await w.signIn('Ed', '')).status).toBe(400);
    expect((await w.browser.post('/api/fleet/respond/sign-in').send({ name: 'Ed', token: w.ed.token })).status).toBe(403);
    expect(await w.adminStatus()).toBe(200);
  });

  it('ends a session opened with the admin secret when a person signs in, and keeps it when the admin secret does', async () => {
    const w = await setup();
    await w.unlock('Admin', SECRET);
    expect((await w.signIn('Admin', SECRET)).status).toBe(200);
    expect(await w.adminStatus()).toBe(200);
    // Even an Administrator: they cannot be shown to be whoever typed the secret.
    await w.signIn('Priya', w.priya.token);
    expect(await w.adminStatus()).toBe(401);
  });

  it('ends the session of a person when the admin secret signs in, so what is done is not logged under their name', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    await w.signIn('Admin', SECRET);
    expect(await w.adminStatus()).toBe(401);
  });

  it('leaves the Admin session of another browser alone', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    const elsewhere = request.agent(w.app);
    expect((await elsewhere.post('/api/fleet/respond/sign-in').set(R).send({ name: 'Ed', token: w.ed.token })).status).toBe(200);
    expect(await w.adminStatus()).toBe(200);
  });

  it('drops the second cookie on Lock Admin, and records no Admin log line of its own for the end', async () => {
    const w = await setup();
    await w.unlock('Priya', w.priya.token);
    const locked = await w.browser.post('/api/admin/lock').set(A);
    expect(([] as string[]).concat(locked.headers['set-cookie'] ?? []).find((c) => c.startsWith('podium_admin_ref='))).toContain('Expires=Thu, 01 Jan 1970');
    await w.unlock('Priya', w.priya.token);
    const kinds = async () => (await w.people.listLog({ page: 1, pageSize: 50 })).rows.map((r) => r.kind).sort();
    const before = await kinds();
    await w.signIn('Ed', w.ed.token);
    expect(await kinds()).toEqual([...before, 'respond_sign_in'].sort());
  });
});
