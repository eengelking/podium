// The join, read and leave alert, from the Admin's own routes (#1433, SPEC 13.13, DECISIONS 83): every way an Admin gains access to a project (puts themselves in a group, is put in one, a project assigned to a group
// they are in, a person created, a group unarchived), a read of the project's memories between, and the access given up inside 24 hours. The clock is a number the test moves, so the 24 hours are exact.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { ACCESS_ALERT_WITHIN_MS } from '../storage/accessAlertRows.js';
import type { NewLogEntry } from '../storage/brainRows.js';
import { createAdminRouter } from './adminRouter.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureTls, serverNames } from '../tlsCa.js';
import { LiveTlsSettings } from '../tlsLive.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';
const T0 = 1_800_000_000_000;
const MIN = 60_000;

const opened: SqliteStorage[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const clock = { t: T0 };
  const onAccessNoticesChanged = vi.fn();
  const app = express();
  // The certificates of people, so that Revoke all can be reached (#583).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-accessalerts-'));
  dirs.push(root);
  const dir = path.join(root, 'tls');
  const material = await ensureTls({ dir, names: serverNames('127.0.0.1', []) });
  const tls = new LiveTlsSettings(storage.tlsSettings, storage.tx);
  await tls.load();
  const certificates = { settings: tls, renewer: () => ({}) as never, people: { store: storage.personCerts, issuer: () => ({ dir, port: 8443, caCerts: () => [material.caCert] }) } };
  app.use(A, createAdminRouter({ certificates: certificates as never, secret: SECRET, storage, people: storage.people, projects: storage.projects, now: () => clock.t, idleMs: 1e13, log: () => undefined, onAccessNoticesChanged }));
  const { people, projects } = storage;
  const admins = (await people.administratorsGroupId())!;
  const dana = (await people.createPerson('Dana', [admins], T0)).person;
  const priya = (await people.createPerson('Priya', [admins], T0)).person;
  const sam = (await people.createPerson('Sam', [], T0)).person;
  const ann = (await people.createPerson('Ann', [], T0)).person;
  const crew = await people.createGroup('crew', T0);
  const store = await people.createGroup('storefront', T0);
  const shop = await projects.create('shop', T0);
  await projects.assignGroup(shop.id, crew.id, T0);
  await people.addToGroup(sam.id, crew.id, T0);
  await projects.appoint(shop.id, sam.id, T0);
  const named = request.agent(app);
  const { token } = (await people.rotate(dana.id, T0))!;
  await named.post(`${A}/unlock`).set(H).send({ name: 'Dana', token }).expect(200);
  const secret = request.agent(app);
  await secret.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  /** The Admin reads the project's memories: one open of each memory named, by the person. */
  const read = (personId: number, projectId: number, ids: string[]): Promise<unknown> => {
    const rows: NewLogEntry[] = ids.map((id, i) => ({ t: clock.t + i, act: 'open', memoryId: id, ownerId: null, projectId, personId, agentId: null, agentName: null, sessionId: null, loaded: null }));
    return storage.brain.appendLog(rows);
  };
  const alerts = () => storage.accessAlerts.list(null);
  return { storage, people, projects, clock, named, secret, dana, priya, sam, ann, crew, store, shop, admins, read, alerts, onAccessNoticesChanged };
}
type W = Awaited<ReturnType<typeof setup>>;

const join = (w: W, personId: number, groupId: number, as = w.named) => as.put(`${A}/people/${personId}/groups/${groupId}`).set(H);
const leave = (w: W, personId: number, groupId: number, as = w.named) => as.delete(`${A}/people/${personId}/groups/${groupId}`).set(H);

describe('an Admin who puts themselves in a group, reads and leaves', () => {
  it('raises one alert, told to the maintainer and the other Admin and not to Dana, with the access notices raised both times', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id).expect(200);
    w.clock.t += 2 * MIN;
    await w.read(w.dana.id, w.shop.id, ['m1', 'm2', 'm3', 'm4']);
    w.clock.t += 9 * MIN;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    const rows = (await w.alerts()).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ personName: 'Dana', projectName: 'shop', via: 'self', groupName: 'crew', byName: 'Dana', reads: 4, memories: 4, t: T0 + 11 * MIN, gainedAt: T0 });
    expect((await w.storage.accessAlerts.owedTo(w.sam.id, w.clock.t)).map((a) => a.kind)).toEqual(['maintainer']);
    expect((await w.storage.accessAlerts.owedTo(w.priya.id, w.clock.t)).map((a) => a.kind)).toEqual(['admin']);
    expect(await w.storage.accessAlerts.owedTo(w.dana.id, w.clock.t)).toEqual([]);
    // Each change also raised its own access notice for the maintainer, and the consoles were told.
    expect((await w.storage.accessNotices.owedTo(w.sam.id, w.clock.t)).map((n) => n.action)).toEqual(expect.arrayContaining(['person-added', 'person-removed']));
    expect(w.onAccessNoticesChanged).toHaveBeenCalled();
  });

  it('raises none when the Admin still has the access another way, and one when the last way is gone', async () => {
    const w = await setup();
    await w.projects.assignGroup(w.shop.id, w.store.id, T0);
    await join(w, w.dana.id, w.crew.id).expect(200);
    await join(w, w.dana.id, w.store.id).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    expect((await w.alerts()).total).toBe(0);
    await leave(w, w.dana.id, w.store.id).expect(200);
    expect((await w.alerts()).total).toBe(1);
  });

  it('raises one alert for a plain join and leave, with the number of reads and the way in', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += 11 * MIN;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.via, a.reads, a.memories])).toEqual([['self', 1, 1]]);
  });

  it('raises none when nothing was read, when the access is given up after 24 hours, or when it is the first of two acts at the edge', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id).expect(200);
    w.clock.t += MIN;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    expect((await w.alerts()).total).toBe(0);
    await join(w, w.dana.id, w.crew.id).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += ACCESS_ALERT_WITHIN_MS + 1;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    expect((await w.alerts()).total).toBe(0);
    // The edge: exactly 24 hours still raises one.
    await join(w, w.dana.id, w.crew.id).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m2']);
    w.clock.t += ACCESS_ALERT_WITHIN_MS;
    await leave(w, w.dana.id, w.crew.id).expect(200);
    expect((await w.alerts()).total).toBe(1);
  });

  it('raises none for a person who is not an Admin', async () => {
    const w = await setup();
    await join(w, w.ann.id, w.crew.id).expect(200);
    await w.read(w.ann.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    await leave(w, w.ann.id, w.crew.id).expect(200);
    expect((await w.alerts()).total).toBe(0);
  });

  it('counts a change made with the admin secret as made by Admin, and tells Dana, who did not do it', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id, w.secret).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    await leave(w, w.dana.id, w.crew.id, w.secret).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.via, a.byName, a.byId])).toEqual([['group', 'Admin', null]]);
    expect((await w.storage.accessAlerts.owedTo(w.priya.id, w.clock.t)).map((a) => a.kind)).toEqual(['admin']);
  });
});

describe('a project assigned to a group an Admin is in', () => {
  it('raises an alert when it is assigned, read and taken off within 24 hours', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.store.id).expect(200);
    await w.named.put(`${A}/brain/projects/${w.shop.id}/groups/${w.store.id}`).set(H).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1', 'm2']);
    w.clock.t += 11 * MIN;
    await w.named.delete(`${A}/brain/projects/${w.shop.id}/groups/${w.store.id}`).set(H).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.via, a.groupName, a.memories])).toEqual([['assign', 'storefront', 2]]);
  });

  it('opens nothing for an Admin who is not in the group, and nothing for an assignment that changed nothing', async () => {
    const w = await setup();
    await w.named.put(`${A}/brain/projects/${w.shop.id}/groups/${w.crew.id}`).set(H).expect(200);
    await w.named.put(`${A}/brain/projects/${w.shop.id}/groups/${w.store.id}`).set(H).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    await w.named.delete(`${A}/brain/projects/${w.shop.id}/groups/${w.store.id}`).set(H).expect(200);
    expect((await w.alerts()).total).toBe(0);
  });

  it('works without the alert store, and appoints and ends a maintainer without opening a window', async () => {
    const w = await setup();
    await w.named.put(`${A}/brain/projects/${w.shop.id}/maintainers/${w.sam.id}`).set(H).expect(200);
    await w.named.delete(`${A}/brain/projects/${w.shop.id}/maintainers/${w.sam.id}`).set(H).expect(200);
    expect((await w.alerts()).total).toBe(0);
  });
});

describe('a person an Admin created', () => {
  it('raises an alert when the new Admin is created in a group, reads, and is revoked within 24 hours', async () => {
    const w = await setup();
    const made = await w.named.post(`${A}/people`).set(H).send({ name: 'Jo', groupIds: [w.admins, w.crew.id] }).expect(201);
    const jo = made.body.person.id as number;
    await w.read(jo, w.shop.id, ['m1']);
    w.clock.t += 11 * MIN;
    await w.named.post(`${A}/people/${jo}/revoke`).set(H).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.personName, a.via, a.groupName, a.byName])).toEqual([['Jo', 'create', 'crew', 'Dana']]);
  });

  it('raises an alert when the new Admin is deleted, and none for a new person who is not an Admin', async () => {
    const w = await setup();
    const jo = (await w.named.post(`${A}/people`).set(H).send({ name: 'Jo', groupIds: [w.admins, w.crew.id] }).expect(201)).body.person.id as number;
    const al = (await w.named.post(`${A}/people`).set(H).send({ name: 'Al', groupIds: [w.crew.id] }).expect(201)).body.person.id as number;
    await w.read(jo, w.shop.id, ['m1']);
    await w.read(al, w.shop.id, ['m2']);
    w.clock.t += MIN;
    await w.named.post(`${A}/people/delete`).set(H).send({ ids: [jo, al] }).expect(200);
    expect((await w.alerts()).rows.map((a) => a.personName)).toEqual(['Jo']);
  });

  it('opens no window for a person made in no group, or in a group that gives no project', async () => {
    const w = await setup();
    await w.named.post(`${A}/people`).set(H).send({ name: 'Solo' }).expect(201);
    const jo = (await w.named.post(`${A}/people`).set(H).send({ name: 'Jo', groupIds: [w.admins, w.store.id] }).expect(201)).body.person.id as number;
    await w.read(jo, w.shop.id, ['m1']);
    await w.named.post(`${A}/people/${jo}/revoke`).set(H).expect(200);
    expect((await w.alerts()).total).toBe(0);
  });
});

describe('a group archived and unarchived', () => {
  it('raises an alert for an Admin who is in the group when it is archived after they read', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1']);
    w.clock.t += 5 * MIN;
    await w.named.delete(`${A}/groups/${w.crew.id}`).set(H).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.via, a.groupName])).toEqual([['self', 'crew']]);
  });

  it('raises an alert when an Admin\'s group is unarchived, read and archived again within 24 hours', async () => {
    const w = await setup();
    await join(w, w.dana.id, w.crew.id).expect(200);
    await w.named.delete(`${A}/groups/${w.crew.id}`).set(H).expect(200);
    w.clock.t += MIN;
    await w.named.post(`${A}/archived-channels/${w.crew.id}/unarchive`).set(H).expect(200);
    await w.read(w.dana.id, w.shop.id, ['m1', 'm2', 'm3']);
    w.clock.t += 11 * MIN;
    await w.named.delete(`${A}/groups/${w.crew.id}`).set(H).expect(200);
    const rows = (await w.alerts()).rows;
    expect(rows.map((a) => [a.via, a.groupName, a.memories, a.t - a.gainedAt])).toEqual([['unarchive', 'crew', 3, 11 * MIN]]);
  });

  it('unarchives a group of one person, which has no channel, and logs the unarchive', async () => {
    const w = await setup();
    const solo = await w.people.createGroup('solo', T0);
    await w.people.createPerson('Sol', [solo.id], T0);
    await w.named.delete(`${A}/groups/${solo.id}`).set(H).expect(200);
    const back = await w.named.post(`${A}/archived-channels/${solo.id}/unarchive`).set(H).expect(200);
    expect(back.body).toEqual({ ok: true, id: solo.id, name: 'solo' });
    expect((await w.people.listLog({ pageSize: 100 })).rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['group_deleted', 'channel_unarchived']));
  });
});

describe('a person revoked while an Admin holds a window', () => {
  it('closes the window of an Admin whose token and certificate are revoked together', async () => {
    const w = await setup();
    await join(w, w.priya.id, w.crew.id).expect(200);
    await w.read(w.priya.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    expect((await w.named.post(`${A}/people/${w.priya.id}/revoke-all`).set(H).expect(200)).body).toMatchObject({ tokenRevoked: true });
    expect((await w.alerts()).rows.map((a) => [a.personName, a.byName])).toEqual([['Priya', 'Dana']]);
  });


  it('closes the window of an Admin who is revoked, by another Admin', async () => {
    const w = await setup();
    await join(w, w.priya.id, w.crew.id).expect(200);
    await w.read(w.priya.id, w.shop.id, ['m1']);
    w.clock.t += MIN;
    await w.named.post(`${A}/people/${w.priya.id}/revoke`).set(H).expect(200);
    expect((await w.alerts()).rows.map((a) => [a.personName, a.byName])).toEqual([['Priya', 'Dana']]);
  });
});
