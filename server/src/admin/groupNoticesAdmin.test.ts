// The Admin routes that change who is in a group's channel, and who is told (#1488, DECISIONS 88 rule 9): each names the Admin who acted, so the store tells every member and not the Admin; revoking and restoring
// a person write the per-group Admin log rows too, a rotate that brings a revoked person back is a restore, and the archive of a group is told. The consoles are told after the change has committed.
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openSqliteStorage, type SqliteStorage } from '../storage/sqlite/index.js';
import { ensureTls, serverNames } from '../tlsCa.js';
import { LiveTlsSettings } from '../tlsLive.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';

const opened: SqliteStorage[] = [];
const dirs: string[] = [];
afterEach(async () => {
  while (opened.length) await opened.pop()!.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const storage = openSqliteStorage(':memory:', 0);
  opened.push(storage);
  const onGroupNoticesChanged = vi.fn();
  const onGroupsChanged = vi.fn();
  const app = express();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-groupnotices-'));
  dirs.push(root);
  const dir = path.join(root, 'tls');
  const material = await ensureTls({ dir, names: serverNames('127.0.0.1', []) });
  const tls = new LiveTlsSettings(storage.tlsSettings, storage.tx);
  await tls.load();
  const certs = { settings: tls, renewer: () => ({}) as never, people: { store: storage.personCerts, issuer: () => ({ dir, port: 8443, caCerts: () => [material.caCert] }) } };
  app.use(A, createAdminRouter({ secret: SECRET, storage, people: storage.people, now: () => 5000, log: () => undefined, onGroupNoticesChanged, onGroupsChanged, certificates: certs as never }));
  const people = storage.people;
  const secret = request.agent(app);
  await secret.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200);
  const crew = await people.createGroup('crew');
  const ops = await people.createGroup('ops');
  const admins = (await people.administratorsGroupId())!;
  const dana = (await people.createPerson('Dana', [admins])).person;
  const second = (await people.createPerson('Eve', [admins])).person;
  const ann = (await people.createPerson('Ann', [crew.id, ops.id])).person;
  const bob = (await people.createPerson('Bob', [crew.id])).person;
  await people.createPerson('Cy', [ops.id]);
  const named = request.agent(app);
  const { token } = (await people.rotate(dana.id))!;
  await named.post(`${A}/unlock`).set(H).send({ name: 'Dana', token }).expect(200);
  const logged = async () => (await people.listLog({ pageSize: 100 })).rows.filter((r) => r.kind !== 'unlock').map((r) => [r.kind, r.detail]).reverse();
  const owed = async (id: number) => (await people.groupNoticesOwed(id)).filter((n) => n.byName !== 'Podium' && n.groupName !== 'administrators').map((n) => `${n.action}:${n.groupName}:${n.personName ?? '-'}:${n.byName}:${n.kind}:${n.severity}`);
  return { people, secret, named, crew, ops, dana, second, ann, bob, logged, owed, onGroupNoticesChanged, onGroupsChanged };
}

describe('revoke and restore', () => {
  it('revoking tells every member of each group, as the Admin who did it, and the person revoked in each, and logs a removal from each group', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.ann.id}/revoke`).set(H).expect(200);
    expect(await w.owed(w.bob.id)).toEqual(['revoked:crew:Ann:Admin:member:warning']);
    expect(await w.owed(w.ann.id)).toEqual(['revoked:crew:Ann:Admin:removed:critical', 'revoked:ops:Ann:Admin:removed:critical']);
    const rows = (await w.logged()).filter((r) => r[0] !== 'person_created' && r[0] !== 'token_rotated' && !String(r[0]).startsWith('group_created'));
    expect(rows).toEqual([
      ['token_revoked', 'Revoked the token of Ann'],
      ['group_member_removed', 'Ann removed from crew (access revoked)'],
      ['group_member_removed', 'Ann removed from ops (access revoked)'],
    ]);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
  });

  it('a named Admin who revokes is not told of it, and the others are', async () => {
    const w = await setup();
    await w.people.addToGroup(w.dana.id, w.crew.id);
    await w.named.post(`${A}/people/${w.bob.id}/revoke`).set(H).expect(200);
    expect(await w.owed(w.dana.id)).toEqual([]);
    expect(await w.owed(w.ann.id)).toEqual(['revoked:crew:Bob:Dana:member:warning']);
  });

  it('revoking a person who is already revoked, or in no group, adds no notice and no group row', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.bob.id}/revoke`).set(H).expect(200);
    const before = (await w.logged()).length;
    await w.secret.post(`${A}/people/${w.bob.id}/revoke`).set(H).expect(200);
    expect((await w.logged()).length).toBe(before);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
    const { person: lone } = await w.people.createPerson('Lone');
    await w.secret.post(`${A}/people/${lone.id}/revoke`).set(H).expect(200);
    expect((await w.logged()).filter((r) => r[0] === 'group_member_removed')).toHaveLength(1);
  });

  it('rotating a revoked person restores them: every member is told, and each group gets an added row', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.ann.id}/revoke`).set(H).expect(200);
    await w.secret.post(`${A}/people/${w.ann.id}/rotate`).set(H).expect(200);
    expect(await w.owed(w.bob.id)).toEqual(['revoked:crew:Ann:Admin:member:warning', 'restored:crew:Ann:Admin:member:info']);
    expect((await w.logged()).filter((r) => r[0] === 'group_member_added')).toEqual([
      ['group_member_added', 'Ann added to crew (access restored)'],
      ['group_member_added', 'Ann added to ops (access restored)'],
    ]);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(2);
  });

  it('a revoke and a restore refresh the open consoles, so a channel that is open shows the new line and the wall reads the groups again', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.ann.id}/revoke`).set(H).expect(200);
    expect(w.onGroupsChanged).toHaveBeenCalledTimes(1);
    await w.secret.post(`${A}/people/${w.ann.id}/rotate`).set(H).expect(200);
    expect(w.onGroupsChanged).toHaveBeenCalledTimes(2);
  });

  it('rotating a person who was not revoked tells nobody', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.ann.id}/rotate`).set(H).expect(200);
    expect(await w.owed(w.bob.id)).toEqual([]);
    expect((await w.logged()).filter((r) => r[0] === 'group_member_added')).toEqual([]);
    expect(w.onGroupNoticesChanged).not.toHaveBeenCalled();
    await w.secret.post(`${A}/people/999/rotate`).set(H).expect(404);
  });

  it('reissuing a config restores a revoked person, as the Admin, with the person_restored row and an added row for each group', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.ann.id}/revoke`).set(H).expect(200);
    expect((await w.secret.post(`${A}/people/${w.ann.id}/certificate/reissue`).set(H)).status).toBe(200);
    expect(await w.owed(w.bob.id)).toEqual(['revoked:crew:Ann:Admin:member:warning', 'restored:crew:Ann:Admin:member:info']);
    expect((await w.logged()).filter((r) => r[0] === 'person_restored' || r[0] === 'group_member_added')).toEqual([
      ['person_restored', 'Restored Ann by reissuing their certificate'],
      ['group_member_added', 'Ann added to crew (access restored)'],
      ['group_member_added', 'Ann added to ops (access restored)'],
    ]);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(2);
    // Not revoked any more: a second reissue restores nobody.
    await w.secret.post(`${A}/people/${w.ann.id}/certificate/reissue`).set(H).expect(200);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(2);
  });

  it('revoke-all revokes the token as the Admin, tells the members and logs a removal from each group', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/${w.bob.id}/revoke-all`).set(H).expect(200);
    expect(await w.owed(w.ann.id)).toEqual(['revoked:crew:Bob:Admin:member:warning']);
    expect((await w.logged()).filter((r) => r[0] === 'group_member_removed')).toEqual([['group_member_removed', 'Bob removed from crew (access revoked)']]);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
    // Nothing to revoke any more: nothing new is told.
    await w.secret.post(`${A}/people/${w.bob.id}/revoke-all`).set(H).expect(200);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
  });
});

describe('a membership change and the archive of a group', () => {
  it('names the Admin who added or removed a person, so the members are told and that Admin is not', async () => {
    const w = await setup();
    await w.secret.put(`${A}/people/${w.second.id}/groups/${w.crew.id}`).set(H).expect(200);
    expect(await w.owed(w.ann.id)).toEqual(['added:crew:Eve:Admin:member:info']);
    await w.named.delete(`${A}/people/${w.bob.id}/groups/${w.crew.id}`).set(H).expect(200);
    expect(await w.owed(w.bob.id)).toEqual(['added:crew:Eve:Admin:member:info', 'removed:crew:Bob:Dana:removed:critical']);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(2);
    // Nothing changed, so nobody is told.
    await w.named.delete(`${A}/people/${w.bob.id}/groups/${w.crew.id}`).set(H).expect(200);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(2);
  });

  it('a person made in groups tells the members of each, and the consoles', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people`).set(H).send({ name: 'Dee', groupIds: [w.crew.id] }).expect(201);
    expect(await w.owed(w.ann.id)).toEqual(['added:crew:Dee:Admin:member:info']);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
    await w.secret.post(`${A}/people`).set(H).send({ name: 'Solo' }).expect(201);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
  });

  it('deleting a group tells every member and every Admin who is not one, keeps its per-member rows, and tells the consoles', async () => {
    const w = await setup();
    await w.secret.delete(`${A}/groups/${w.crew.id}`).set(H).expect(200);
    expect(await w.owed(w.ann.id)).toEqual(['archived:crew:-:Admin:member:warning']);
    expect(await w.owed(w.dana.id)).toEqual(['archived:crew:-:Admin:admin:warning']);
    expect((await w.logged()).filter((r) => r[0] === 'group_deleted' || r[0] === 'group_member_removed')).toEqual([
      ['group_deleted', 'Deleted the group crew'],
      ['group_member_removed', 'Ann removed from crew (the group was deleted)'],
      ['group_member_removed', 'Bob removed from crew (the group was deleted)'],
    ]);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
  });

  it('deleting a group of one member tells the Admins and no member, as it has no channel to tell them in (#1433)', async () => {
    const w = await setup();
    const solo = await w.people.createGroup('solo');
    await w.people.createPerson('Sol', [solo.id]);
    await w.secret.delete(`${A}/groups/${solo.id}`).set(H).expect(200);
    expect(await w.owed(w.dana.id)).toEqual(['archived:solo:-:Admin:admin:warning']);
  });

  it('deleting people tells the consoles once', async () => {
    const w = await setup();
    await w.secret.post(`${A}/people/delete`).set(H).send({ ids: [w.bob.id] }).expect(200);
    expect(w.onGroupNoticesChanged).toHaveBeenCalledTimes(1);
  });
});
