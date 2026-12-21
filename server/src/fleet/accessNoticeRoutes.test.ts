// The notices of a change to who can read a project, and the join, read and leave alert, as a person meets them (#1433, SPEC 13.13, DECISIONS 83): the console's feed (`/access-notices`), the merged notice for a removal
// from a group that has a channel, the callouts in a report's reply (to the person only), an Admin's read of a group channel as a notice (`/group-channel-reads`), the project record for its maintainers and the
// Admin's record of the alerts. The clock is a number the test moves. A notice names a project, a group, a person and who did it, and holds no memory.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccessNotices } from './accessNotices.js';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { createAdminRouter } from '../admin/adminRouter.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import { standIn } from './testCertificates.js';
import { PEER_MESSAGING, RESPOND } from '../storage/features.js';
import { fixtureReport } from './testing.js';
import { ACCESS_ALERT_SHOWN_MS } from '../storage/accessAlertRows.js';
import { ACCESS_NOTICE_SHOWN_MS } from '../storage/accessNoticeRows.js';
import type { NewLogEntry } from '../storage/brainRows.js';
import type { ChatViewer } from './chatTypes.js';
import { LIVE_MS } from './chatAdminReads.js';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

const SECRET = 'admin-secret';
const T0 = 1_800_000_000_000;
const MIN = 60_000;
const H = { 'X-Podium-Respond': '1' };
const R = '/api/fleet/respond';
const HA = { 'X-Podium-Admin': '1' };

async function setup(readLiveMs?: number) {
  const clock = { t: T0 };
  const now = () => clock.t;
  const storage = openSqliteStorage(':memory:', T0);
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:', readLiveMs }, now, undefined, { authOn: true });
  await fleet.init();
  await fleet.features.setFeature(PEER_MESSAGING, true);
  await fleet.features.setFeature(RESPOND, true);
  const people = storage.people;
  const app = express();
  const stand = standIn(app, storage);
  app.use('/api/fleet', createFleetRouter(fleet, { ...stand, token: SECRET, people, reporters: storage.reporters, lockout: new Lockout(now), respondBridge: createRespondBridge(), log: () => {} }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, projects: storage.projects, now, idleMs: 1e13, lockout: new Lockout(now), log: () => undefined, onAccessNoticesChanged: () => fleet.accessNotices.changed() }));
  closers.push(() => fleet.close());
  const admins = (await people.administratorsGroupId())!;
  const crew = await people.createGroup('crew', T0);
  const kitchen = await people.createGroup('kitchen', T0);
  const dana = await people.createPerson('Dana', [admins], T0);
  const priya = await people.createPerson('Priya', [admins], T0);
  const sam = await people.createPerson('Sam', [kitchen.id], T0);
  const ann = await people.createPerson('Ann', [crew.id], T0);
  const bob = await people.createPerson('Bob', [crew.id], T0);
  const shop = await storage.projects.create('shop', T0);
  await storage.projects.assignGroup(shop.id, crew.id, T0);
  await storage.projects.assignGroup(shop.id, kitchen.id, T0);
  await storage.projects.appoint(shop.id, sam.person.id, T0);
  const BY = { id: dana.person.id, name: 'Dana' };
  const signIn = async (name: string, token: string) => {
    const a = request.agent(app);
    expect((await a.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
    return a;
  };
  const viewer = (p: { person: { id: number; name: string } }): ChatViewer => ({ name: p.person.name, actor: p.person.name, admin: true, personId: p.person.id });
  return { app, storage, fleet, people, clock, admins, crew, kitchen, dana, priya, sam, ann, bob, shop, BY, signIn, viewer };
}
type W = Awaited<ReturnType<typeof setup>>;

const reportOf = (sid: string, user: string) => {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name: sid, status: 'running', waitReason: null };
  r.userName = user;
  r.adminNotices = true;
  return r;
};
const callouts = async (w: W, token: string, user: string, sid: string): Promise<string[]> => {
  const res = await request(w.app).post('/api/fleet/report').set('X-Podium-Token', token).send(reportOf(sid, user));
  return ((res.body.adminNotices ?? []) as { text: string }[]).map((n) => n.text);
};
/** What the test raised: the set-up's own notices (made by the server at the start) are left out. */
const fresh = <T extends { at: number }>(list: T[]): T[] => list.filter((n) => n.at > T0);
const read = (w: W, personId: number, ids: string[]) => w.storage.brain.appendLog(ids.map((id, i): NewLogEntry => ({ t: w.clock.t + i, act: 'open', memoryId: id, ownerId: null, projectId: w.shop.id, personId, agentId: null, agentName: null, sessionId: null, loaded: null })));

describe('GET /respond/access-notices', () => {
  it('tells the person whose access changed in their own words, a maintainer in the others, and no one else', async () => {
    const w = await setup();
    w.clock.t = T0 + 5 * MIN;
    const cy = await w.people.createPerson('Cy', [], T0);
    await w.people.addToGroup(cy.person.id, w.crew.id, w.clock.t, w.BY);
    const cyRes = await (await w.signIn('Cy', cy.token)).get(`${R}/access-notices`).set(H);
    expect(cyRes.status).toBe(200);
    expect(cyRes.body).toEqual({
      ok: true,
      serverTime: w.clock.t,
      alerts: [],
      projectReads: { live: [], ended: [] },
      notices: [expect.objectContaining({ action: 'person-added', kind: 'person', severity: 'info', project: 'shop', group: 'crew', by: 'Dana', byAdmin: true, acknowledge: null, text: 'Dana (an Admin) added you to the crew group. You can now read shop’s memories.' })],
    });
    const sam = await (await w.signIn('Sam', w.sam.token)).get(`${R}/access-notices`).set(H);
    expect(fresh<{ at: number; kind: string; text: string }>(sam.body.notices).map((n) => [n.kind, n.text])).toEqual([['maintainer', 'Dana (an Admin) added Cy to the crew group. Cy can now read shop’s memories.']]);
    // The Admin who did it, a member who is not told, and a person who is not in the project are told nothing.
    expect(fresh((await (await w.signIn('Ann', w.ann.token)).get(`${R}/access-notices`).set(H)).body.notices)).toEqual([]);
    // No sign-in, and the admin secret has no notices of its own.
    expect((await request(w.app).get(`${R}/access-notices`)).status).toBe(401);
    expect((await (await w.signIn('Admin', SECRET)).get(`${R}/access-notices`).set(H)).status).toBe(403);
  });

  it('leaves a notice 30 days after it was raised', async () => {
    const w = await setup();
    const cy = await w.people.createPerson('Cy', [], T0);
    await w.people.addToGroup(cy.person.id, w.crew.id, T0 + 1, w.BY);
    w.clock.t = T0 + 1 + ACCESS_NOTICE_SHOWN_MS - 1;
    w.fleet.accessNotices.changed();
    expect(fresh((await (await w.signIn('Sam', w.sam.token)).get(`${R}/access-notices`).set(H)).body.notices)).toHaveLength(1);
    w.clock.t = T0 + 1 + ACCESS_NOTICE_SHOWN_MS;
    w.fleet.accessNotices.changed();
    expect(fresh((await (await w.signIn('Sam', w.sam.token)).get(`${R}/access-notices`).set(H)).body.notices)).toEqual([]);
  });

  it('combines the removal from a group that has a channel into one Critical notice with the group notice to close', async () => {
    const w = await setup();
    await w.people.removeFromGroup(w.ann.person.id, w.crew.id, T0 + 10, w.BY);
    const ann = await w.signIn('Ann', w.ann.token);
    const res = await ann.get(`${R}/access-notices`).set(H);
    const group = (await ann.get(`${R}/group-notices`).set(H)).body;
    expect(fresh(res.body.notices)).toEqual([
      expect.objectContaining({
        action: 'person-removed', kind: 'person', severity: 'critical', project: 'shop', acknowledge: expect.any(Number),
        text: 'You were removed from crew by Dana (an Admin). You can no longer read its channel or shop’s memories. What you wrote stays in the channel.',
      }),
    ]);
    // The group notice of the same change is not listed twice, and the reporter is told once.
    expect(fresh(group.notices as { at: number }[])).toEqual([]);
    expect((await callouts(w, w.ann.token, 'Ann', 'sa')).filter((t) => t.includes('removed from crew'))).toEqual([expect.stringContaining('You were removed from crew by Dana (an Admin).')]);
    // Closing it acknowledges the group notice.
    expect((await ann.post(`${R}/group-notices/${res.body.notices[0].acknowledge}/acknowledge`).set(H)).status).toBe(200);
  });

  it('does not speak of a channel when the group has none', async () => {
    const w = await setup();
    const solo = await w.people.createGroup('solo', T0);
    const cy = await w.people.createPerson('Cy', [solo.id], T0);
    await w.storage.projects.assignGroup(w.shop.id, solo.id, T0);
    await w.people.removeFromGroup(cy.person.id, solo.id, T0 + 10, w.BY);
    const me = await w.signIn('Cy', cy.token);
    const notices = fresh<{ at: number; text: string; severity: string; acknowledge: number | null }>((await me.get(`${R}/access-notices`).set(H)).body.notices);
    expect(notices.map((n) => [n.severity, n.text, n.acknowledge !== null])).toEqual([['critical', 'You were removed from solo by Dana (an Admin). You can no longer read shop’s memories.', true]]);
    expect((await me.get(`${R}/group-notices`).set(H)).body.notices).toEqual([]);
  });

  it('says what the person keeps, and names every project of a group that gave several', async () => {
    const w = await setup();
    const docs = await w.storage.projects.create('docs', T0);
    await w.storage.projects.assignGroup(docs.id, w.crew.id, T0);
    await w.storage.projects.assignGroup(docs.id, w.kitchen.id, T0);
    await w.people.addToGroup(w.ann.person.id, w.kitchen.id, T0 + 1, w.BY);
    await w.people.removeFromGroup(w.ann.person.id, w.crew.id, T0 + 10, w.BY);
    const ann = await w.signIn('Ann', w.ann.token);
    const [one] = fresh<{ at: number; action: string; severity: string; text: string; ids: number[] }>((await ann.get(`${R}/access-notices`).set(H)).body.notices).filter((n: { action: string }) => n.action === 'person-removed');
    expect(one.severity).toBe('critical');
    expect(one.text).toBe('You were removed from crew by Dana (an Admin). You can no longer read its channel. You still have access to docs’s memories through the kitchen group. You still have access to shop’s memories through the kitchen group. What you wrote stays in the channel.');
    expect(one.ids).toHaveLength(2);
  });

  it('raises the alert, Critical with the stays line and no way to dismiss it, for the maintainer and the other Admin, for 30 days', async () => {
    const w = await setup();
    await w.storage.accessAlerts.gained([{ personId: w.dana.person.id, projectId: w.shop.id, via: 'self', groupId: w.crew.id, groupName: 'crew', by: w.BY }], T0);
    await read(w, w.dana.person.id, ['m1', 'm2', 'm3', 'm4']);
    const left = T0 + 11 * MIN;
    w.clock.t = left;
    await w.storage.accessAlerts.lost([{ personId: w.dana.person.id, projectId: w.shop.id }], left);
    w.fleet.accessNotices.changed();
    const priya = await (await w.signIn('Priya', w.priya.token)).get(`${R}/access-notices`).set(H);
    expect(priya.body.alerts).toEqual([
      expect.objectContaining({
        kind: 'admin', severity: 'critical', project: 'shop', person: 'Dana', by: 'Dana', via: 'self', reads: 4, memories: 4, at: left, until: left + ACCESS_ALERT_SHOWN_MS, dismissible: false,
        stays: 'Stays for 30 days. It cannot be dismissed.', head: 'Dana (an Admin) added themselves to the crew group, read 4 memories in shop, and left 11 minutes later.',
        text: 'Dana (an Admin) added themselves to the crew group, read 4 memories in shop, and left 11 minutes later. This sequence avoids the normal read notice.',
      }),
    ]);
    expect((await (await w.signIn('Sam', w.sam.token)).get(`${R}/access-notices`).set(H)).body.alerts.map((a: { kind: string }) => a.kind)).toEqual(['maintainer']);
    expect((await (await w.signIn('Dana', w.dana.token)).get(`${R}/access-notices`).set(H)).body.alerts).toEqual([]);
    // The reporter of the other Admin shows it too, with its time, and the alert leaves after 30 days.
    expect((await callouts(w, w.priya.token, 'Priya', 'sp')).filter((t) => t.includes('This sequence'))).toHaveLength(1);
    w.clock.t = left + ACCESS_ALERT_SHOWN_MS;
    w.fleet.accessNotices.changed();
    expect((await (await w.signIn('Priya', w.priya.token)).get(`${R}/access-notices`).set(H)).body.alerts).toEqual([]);
  });

  it('shows at most three lines in a reporter and counts the rest, newest first', async () => {
    const w = await setup();
    for (let i = 0; i < 5; i++) {
      const p = await w.people.createPerson(`New${i}`, [], T0);
      await w.people.addToGroup(p.person.id, w.crew.id, T0 + 100 + i, w.BY);
    }
    const lines = await callouts(w, w.sam.token, 'Sam', 'ss');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('5 more notices are in the console.');
    expect(lines[1]).toContain('New4');
  });
});

describe('the Admin\'s read of a group channel, as a notice of its members', () => {
  async function reading(readLiveMs?: number) {
    const w = await setup(readLiveMs);
    const priya = w.viewer(w.priya);
    const ann = await w.signIn('Ann', w.ann.token);
    const out = await w.fleet.chat.groupChannels.adminRead(priya, w.crew.id, { confirm: true, before: null, limit: 10 });
    expect(out.ok).toBe(true);
    return { w, ann, priya };
  }

  it('is Critical while the read is live, then Info until the person closes it, and tells only the members', async () => {
    const { w, ann } = await reading();
    const live = await ann.get(`${R}/group-channel-reads`).set(H);
    expect(live.body).toEqual({
      ok: true, serverTime: T0, ended: [],
      live: [{ groupId: w.crew.id, group: 'crew', admin: 'Priya', since: T0, until: T0 + LIVE_MS, severity: 'critical', text: 'Priya (an Admin) is reading the channel crew.' }],
    });
    // Not a member: nothing. The Admin who reads is not told of their own read.
    expect((await (await w.signIn('Sam', w.sam.token)).get(`${R}/group-channel-reads`).set(H)).body).toMatchObject({ live: [], ended: [] });
    w.clock.t = T0 + LIVE_MS + 1;
    const ended = (await ann.get(`${R}/group-channel-reads`).set(H)).body;
    expect(ended.live).toEqual([]);
    expect(ended.ended).toEqual([{ groupId: w.crew.id, group: 'crew', admin: 'Priya', startedAt: T0, endedAt: T0, severity: 'info', text: 'Priya (an Admin) read the channel crew.' }]);
    // The person closes it: it is gone, for good, and closing it again is no such notice.
    const body = { groupId: w.crew.id, admin: 'Priya', startedAt: T0 };
    expect((await ann.post(`${R}/group-channel-reads/seen`).set(H).send(body)).status).toBe(200);
    expect((await ann.get(`${R}/group-channel-reads`).set(H)).body.ended).toEqual([]);
    expect((await ann.post(`${R}/group-channel-reads/seen`).set(H).send(body)).status).toBe(404);
  });

  it('is live for the test window instead of 30 seconds when a test timing sets it (#1623)', async () => {
    const { w, ann } = await reading(15_000);
    expect((await ann.get(`${R}/group-channel-reads`).set(H)).body.live).toEqual([expect.objectContaining({ admin: 'Priya', since: T0, until: T0 + 15_000 })]);
    w.clock.t = T0 + 15_001;
    const ended = (await ann.get(`${R}/group-channel-reads`).set(H)).body;
    expect(ended.live).toEqual([]);
    expect(ended.ended).toEqual([expect.objectContaining({ admin: 'Priya', startedAt: T0, severity: 'info' })]);
  });

  it('refuses a bad body, no sign-in and the admin secret', async () => {
    const { w, ann } = await reading();
    for (const bad of [{}, { groupId: 'x', admin: 'Priya', startedAt: 1 }, { groupId: 1, admin: '', startedAt: 1 }, { groupId: 1, admin: 'P', startedAt: 'x' }, { groupId: 0, admin: 'P', startedAt: 1 }]) {
      const res = await ann.post(`${R}/group-channel-reads/seen`).set(H).send(bad);
      expect([res.status, res.body.code]).toEqual([400, 'bad-read']);
    }
    expect((await request(w.app).get(`${R}/group-channel-reads`)).status).toBe(401);
    expect((await (await w.signIn('Admin', SECRET)).get(`${R}/group-channel-reads`).set(H)).status).toBe(403);
    expect((await (await w.signIn('Admin', SECRET)).post(`${R}/group-channel-reads/seen`).set(H).send({ groupId: 1, admin: 'P', startedAt: 1 })).status).toBe(403);
  });

  it('shows the Admin reading on the row of the member\'s channel', async () => {
    const { ann } = await reading();
    const list = await ann.get(`${R}/chat/group-channels`).set(H);
    expect(list.body.channels.map((c: { name: string; adminReading: { admin: string }[] }) => [c.name, c.adminReading.map((r) => r.admin)])).toEqual([['crew', ['Priya']]]);
  });
});

describe('GET /respond/brain/projects/:id/record', () => {
  it('shows a maintainer the access changes, the touches of the project\'s memories and the alert lines, and never a memory', async () => {
    const w = await setup();
    await w.storage.accessAlerts.gained([{ personId: w.dana.person.id, projectId: w.shop.id, via: 'self', groupId: null, groupName: 'crew', by: w.BY }], T0);
    await read(w, w.dana.person.id, ['mem-1']);
    w.clock.t = T0 + 11 * MIN;
    await w.storage.accessAlerts.lost([{ personId: w.dana.person.id, projectId: w.shop.id }], w.clock.t);
    const sam = await w.signIn('Sam', w.sam.token);
    const res = await sam.get(`${R}/brain/projects/${w.shop.id}/record`).set(H);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, project: 'shop', serverTime: w.clock.t });
    const sources = res.body.rows.map((r: { source: string }) => r.source);
    expect(sources).toEqual(expect.arrayContaining(['access', 'memory', 'alert']));
    // A touch of a memory that cannot be opened says so, so the page draws its name as plain text (#1680).
    expect(res.body.rows.filter((r: { source: string }) => r.source === 'memory').map((r: { memoryOpenable: boolean }) => r.memoryOpenable)).toEqual(expect.arrayContaining([false]));
    const alert = res.body.rows.find((r: { source: string }) => r.source === 'alert');
    expect(alert).toMatchObject({ active: true, personName: 'Dana', text: expect.stringContaining('read 1 memory in shop') });
    // After 30 days the alert is no longer shown as one, and its line stays.
    w.clock.t = T0 + 11 * MIN + ACCESS_ALERT_SHOWN_MS;
    const later = (await (await w.signIn('Sam', w.sam.token)).get(`${R}/brain/projects/${w.shop.id}/record`).set(H)).body.rows.find((r: { source: string }) => r.source === 'alert');
    expect(later.active).toBe(false);
  });

  it('refuses a member who is not a maintainer, an Admin who is not one, the admin secret and a bad id', async () => {
    const w = await setup();
    const url = `${R}/brain/projects/${w.shop.id}/record`;
    expect((await (await w.signIn('Ann', w.ann.token)).get(url).set(H)).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await (await w.signIn('Priya', w.priya.token)).get(url).set(H)).status).toBe(403);
    expect((await (await w.signIn('Admin', SECRET)).get(url).set(H)).status).toBe(403);
    expect((await (await w.signIn('Sam', w.sam.token)).get(`${R}/brain/projects/x/record`).set(H)).status).toBe(400);
    expect((await request(w.app).get(url)).status).toBe(401);
  });

  it('gives a project with no maintainer no record to its members', async () => {
    const w = await setup();
    const none = await w.storage.projects.create('quiet', T0);
    await w.storage.projects.assignGroup(none.id, w.crew.id, T0);
    expect((await (await w.signIn('Ann', w.ann.token)).get(`${R}/brain/projects/${none.id}/record`).set(H)).status).toBe(403);
  });
});

describe('Admin > Memory record of the alerts', () => {
  it('lists the alert lines of one project or of all, with their words, and nothing a memory says', async () => {
    const w = await setup();
    await w.storage.accessAlerts.gained([{ personId: w.dana.person.id, projectId: w.shop.id, via: 'assign', groupId: w.crew.id, groupName: 'crew', by: w.BY }], T0);
    await read(w, w.dana.person.id, ['m1', 'm2']);
    await w.storage.accessAlerts.lost([{ personId: w.dana.person.id, projectId: w.shop.id }], T0 + 3 * MIN);
    const admin = request.agent(w.app);
    await admin.post('/api/admin/unlock').set(HA).send({ name: 'Admin', token: SECRET }).expect(200);
    const all = await admin.get('/api/admin/brain/access-alerts').set(HA);
    expect(all.status).toBe(200);
    expect(all.body.rows).toEqual([expect.objectContaining({ personName: 'Dana', via: 'assign', active: true, text: expect.stringContaining('assigned shop to the crew group, which they are in, read 2 memories in shop, and removed it 3 minutes later.') })]);
    expect((await admin.get(`/api/admin/brain/access-alerts?project=${w.shop.id}`).set(HA)).body.total).toBe(1);
    expect((await admin.get(`/api/admin/brain/access-alerts?project=${w.shop.id + 1}`).set(HA)).body.total).toBe(0);
    expect((await admin.get('/api/admin/brain/access-alerts?project=x').set(HA)).status).toBe(400);
    expect((await request(w.app).get('/api/admin/brain/access-alerts').set(HA)).status).toBe(401);
  });
});

describe('the hourly retention', () => {
  it('sweeps who was told of the notices and alerts older than 30 days and keeps their record', async () => {
    const w = await setup();
    const cy = await w.people.createPerson('Cy', [], T0);
    await w.people.addToGroup(cy.person.id, w.crew.id, T0 + 1, w.BY);
    w.clock.t = T0 + ACCESS_NOTICE_SHOWN_MS + 2;
    await w.fleet.retain();
    expect(await w.storage.accessNotices.owedTo(w.sam.person.id, T0 + 2)).toEqual([]);
    expect((await w.storage.projects.record(w.shop.id, { pageSize: 100 })).rows.some((r) => r.source === 'membership' && r.action === 'person-added')).toBe(true);
  });
});

describe('what the server keeps in memory and what fails', () => {
  it('holds a bounded number of people and drops the oldest, and a failing sweep does not stop the retention', async () => {
    const w = await setup();
    const small = new AccessNotices(w.storage, w.fleet.groupNotices, () => w.clock.t, undefined, 1);
    await small.owedTo(w.sam.person.id);
    await small.owedTo(w.ann.person.id);
    expect((await small.owedTo(w.ann.person.id)).notices.length).toBeGreaterThan(0);
    const sweep = vi.spyOn(w.storage.accessNotices, 'sweep').mockRejectedValue(new Error('boom'));
    await expect(w.fleet.retain()).resolves.toBeDefined();
    expect(sweep).toHaveBeenCalled();
  });
});
