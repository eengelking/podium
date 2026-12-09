// A change to a group's channel, as the person meets it (#1488, DECISIONS 88 rule 9): the notices they are owed and the acknowledgement of one, the callouts in a report's reply (to the person only), and the
// stream's counter. The notice names a group, a person and who did it, and holds no message.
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

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const NOW = 1_800_000_000_000;
const H = { 'X-Podium-Respond': '1' };
const URL = '/api/fleet/respond/group-notices';

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, () => NOW, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const app = express();
  const stand = standIn(app, storage);
  app.use('/api/fleet', createFleetRouter(fleet, { ...stand, token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(fleet.now), respondBridge: createRespondBridge(), log: () => {} }));
  closers.push(() => fleet.close());
  const crew = await people.createGroup('crew');
  const dana = await people.createPerson('Dana', [], NOW);
  const ann = await people.createPerson('Ann', [crew.id], NOW);
  const bob = await people.createPerson('Bob', [], NOW);
  const ADMIN = { name: 'Dana', id: dana.person.id };
  await people.addToGroup(bob.person.id, crew.id, NOW + 1, ADMIN);
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    const r = await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token });
    expect(r.status).toBe(200);
    return a;
  };
  return { app, storage, fleet, people, crew, dana, ann, bob, ADMIN, signIn };
}
type W = Awaited<ReturnType<typeof setup>>;

const report = (sid: string, user: string) => {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null };
  r.userName = user;
  return r;
};
const post = (w: W, token: string, user: string, sid = 's1') => request(w.app).post('/api/fleet/report').set('X-Podium-Token', token).send(report(sid, user));

describe('GET /respond/group-notices', () => {
  it('lists what the person is owed, with the group, who did it and the severity, and nothing else', async () => {
    const w = await setup();
    expect((await request(w.app).get(URL)).status).toBe(401);
    const ann = await w.signIn('Ann', w.ann.token);
    const res = await ann.get(URL).set(H);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      ok: true,
      serverTime: NOW,
      total: 1,
      notices: [{ id: expect.any(Number), groupId: w.crew.id, group: 'crew', action: 'added', personName: 'Bob', byName: 'Dana', byAdmin: true, at: NOW + 1, kind: 'member', severity: 'info', closeOnly: false, hasChannel: true }],
    });
    // The Admin who made the change is not told, and the person removed is told as such.
    expect((await (await w.signIn('Dana', w.dana.token)).get(URL).set(H)).body.notices).toEqual([]);
    await w.people.removeFromGroup(w.bob.person.id, w.crew.id, NOW + 2, w.ADMIN);
    w.fleet.groupNotices.changed();
    const bob = (await (await w.signIn('Bob', w.bob.token)).get(URL).set(H)).body.notices as { kind: string; severity: string; closeOnly: boolean }[];
    expect(bob.map((n) => [n.kind, n.severity, n.closeOnly])).toEqual([['member', 'info', false], ['removed', 'critical', true]]);
  });

  it('refuses the admin secret, which has no person, with a code', async () => {
    const w = await setup();
    const admin = request.agent(w.app);
    expect((await admin.post('/api/fleet/respond/sign-in').set(H).send({ name: 'Admin', token: SECRET })).status).toBe(200);
    const res = await admin.get(URL).set(H);
    expect([res.status, res.body.code]).toEqual([403, 'admin-secret-has-no-person']);
    const ack = await admin.post(`${URL}/1/acknowledge`).set(H);
    expect([ack.status, ack.body.code]).toEqual([403, 'admin-secret-has-no-person']);
  });

  it('answers only the newest hundred, and says how many are owed', async () => {
    const w = await setup();
    for (let i = 0; i < 60; i++) {
      await w.people.removeFromGroup(w.bob.person.id, w.crew.id, NOW + 10 + 2 * i, w.ADMIN);
      await w.people.addToGroup(w.bob.person.id, w.crew.id, NOW + 11 + 2 * i, w.ADMIN);
    }
    const ann = await w.signIn('Ann', w.ann.token);
    const body = (await ann.get(URL).set(H)).body;
    expect(body.total).toBe(121);
    expect(body.notices).toHaveLength(100);
    expect(body.notices[99].at).toBe(NOW + 11 + 2 * 59);
  });
});

describe('POST /respond/group-notices/:id/acknowledge', () => {
  it('clears one notice for the person, tells the consoles, logs a row with no text, and refuses a second time, another person\'s and a bad id with a code', async () => {
    const w = await setup();
    const ann = await w.signIn('Ann', w.ann.token);
    const id = (await ann.get(URL).set(H)).body.notices[0].id as number;
    const broadcast = vi.spyOn((w.fleet as unknown as { hub: { broadcast: (e: string, d: unknown) => void } }).hub, 'broadcast');
    const dana = await w.signIn('Dana', w.dana.token);
    const other = await dana.post(`${URL}/${id}/acknowledge`).set(H);
    expect([other.status, other.body]).toEqual([404, { ok: false, error: 'no such notice', code: 'not-found' }]);
    expect((await ann.post(`${URL}/${id}/acknowledge`).set(H)).body).toEqual({ ok: true });
    expect((await ann.get(URL).set(H)).body.notices).toEqual([]);
    await new Promise((r) => setTimeout(r, 20));
    expect(broadcast.mock.calls.filter((c) => c[0] === 'group-notices').map((c) => c[1])).toEqual([{ rev: 1 }]);
    const again = await ann.post(`${URL}/${id}/acknowledge`).set(H);
    expect([again.status, again.body.code]).toEqual([404, 'not-found']);
    for (const bad of ['0', 'x', '1.5', '99999999999999999999']) expect([(await ann.post(`${URL}/${bad}/acknowledge`).set(H)).status, bad]).toEqual([400, bad]);
    expect((await ann.post(`${URL}/x/acknowledge`).set(H)).body).toEqual({ ok: false, error: 'bad id', code: 'bad-id' });
    expect((await request(w.app).post(`${URL}/${id}/acknowledge`).set(H)).body.code).toBe('sign-in-required');
    const log = (await w.people.listLog({ pageSize: 20 })).rows.filter((r) => r.kind === 'group_notice_acknowledged');
    expect(log.map((r) => [r.detail, r.actor])).toEqual([['Ann acknowledged a group notice', 'Ann']]);
  });
});

describe('the callouts in a report\'s reply', () => {
  it('go to the person when an Admin made the change, once per id, to each current member and the person removed, and never to the Admin who acted', async () => {
    const w = await setup();
    const ann = (await post(w, w.ann.token, 'Ann')).body.adminNotices as { id: string; text: string }[];
    expect(ann.map((n) => n.text)).toEqual(['Dana (an Admin) added Bob to the group crew.']);
    expect((await post(w, w.ann.token, 'Ann')).body.adminNotices.map((n: { id: string }) => n.id)).toEqual(ann.map((n) => n.id));
    expect((await post(w, w.dana.token, 'Dana', 's2')).body.adminNotices).toBeUndefined();
    await w.people.removeFromGroup(w.bob.person.id, w.crew.id, NOW + 2, w.ADMIN);
    w.fleet.groupNotices.changed();
    const bob = (await post(w, w.bob.token, 'Bob', 's3')).body.adminNotices as { text: string }[];
    expect(bob.map((n) => n.text).pop()).toBe('Dana (an Admin) removed you from the group crew.');
  });

  it('is gone once the person has acknowledged it', async () => {
    const w = await setup();
    const ann = await w.signIn('Ann', w.ann.token);
    const id = (await ann.get(URL).set(H)).body.notices[0].id as number;
    await ann.post(`${URL}/${id}/acknowledge`).set(H);
    expect((await post(w, w.ann.token, 'Ann')).body.adminNotices).toBeUndefined();
  });

  it('are not sent for a change the server made, to a member, and hold no text of any message', async () => {
    const w = await setup();
    await w.people.addToGroup(w.dana.person.id, w.crew.id, NOW + 5);
    w.fleet.groupNotices.changed();
    const texts = ((await post(w, w.ann.token, 'Ann')).body.adminNotices as { text: string }[]).map((n) => n.text);
    expect(texts).toEqual(['Dana (an Admin) added Bob to the group crew.']);
  });
});

describe('the stream', () => {
  it('sends a counter and nothing else when a change is told', async () => {
    const w = await setup();
    const seen: unknown[] = [];
    vi.spyOn((w.fleet as unknown as { hub: { broadcast: (e: string, d: unknown) => void } }).hub, 'broadcast').mockImplementation((e, d) => {
      if (e === 'group-notices') seen.push(d);
    });
    w.fleet.groupNotices.changed();
    w.fleet.groupNotices.changed();
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toEqual([{ rev: 1 }, { rev: 2 }]);
  });
});

describe('GET /respond/group-notices, a permanent delete (#1496)', () => {
  it('carries the counts and the lapse time, and for a request where to answer it, to an Admin who is not the one who asked', async () => {
    const w = await setup();
    const admins = (await w.people.administratorsGroupId())!;
    const eve = await w.people.createPerson('Eve', [admins], NOW);
    const fay = await w.people.createPerson('Fay', [admins], NOW);
    await w.people.deleteGroup(w.crew.id, NOW + 2, { name: 'Admin', id: null });
    await w.people.requestChannelDelete(w.crew.id, eve.person.id, NOW + 3);
    w.fleet.groupNotices.changed();
    const notices = (await (await w.signIn('Fay', fay.token)).get(URL).set(H)).body.notices as { action: string; kind: string; severity: string; detail?: unknown; link?: string }[];
    const asked = notices.find((n) => n.action === 'delete_requested')!;
    expect([asked.kind, asked.severity, asked.link]).toEqual(['admin', 'warning', 'Admin > Archived channels']);
    expect(asked.detail).toEqual({ approved: 1, of: 2, admins: 2, expiresAt: NOW + 3 + 7 * 86_400_000 });
    expect(notices.find((n) => n.action === 'archived')).not.toHaveProperty('detail');
    expect((await (await w.signIn('Eve', eve.token)).get(URL).set(H)).body.notices.map((n: { action: string }) => n.action)).not.toContain('delete_requested');
  });
});
