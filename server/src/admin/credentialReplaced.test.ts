// Rotate token, Issue new token and Reissue config show the new credential to the Admin (#1434, SPEC 13.13, DECISIONS 82), so each is recorded for the person, with the people told, in the same step
// as the change itself: a record that cannot be written stops the act, and the new credential is never shown without one.
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { ensureTls, serverNames } from '../tlsCa.js';
import { LiveTlsSettings } from '../tlsLive.js';
import { CredentialReplacements } from '../fleet/credentialReplacements.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const NOW = 1_800_000_000_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-credreplaced-'));
  dirs.push(root);
  const dir = path.join(root, 'tls');
  const material = await ensureTls({ dir, names: serverNames('127.0.0.1', []) });
  const storage = openSqliteStorage(':memory:', NOW);
  const tls = new LiveTlsSettings(storage.tlsSettings, storage.tx);
  await tls.load();
  const certificates = { settings: tls, renewer: () => ({}) as never, people: { store: storage.personCerts, issuer: () => ({ dir, port: 8443, caCerts: () => [material.caCert] }) } };
  const changed: number[] = [];
  const credentials = new CredentialReplacements(storage, () => NOW, () => void changed.push(1));
  const app = express();
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people: storage.people, log: () => {}, now: () => NOW, certificates, credentials }));
  const agent = request.agent(app);
  expect((await agent.post('/api/admin/unlock').set(H).send({ name: 'Admin', token: SECRET })).status).toBe(200);
  const sam = (await storage.people.createPerson('Sam', [], NOW)).person;
  const history = async () => (await storage.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows;
  return { agent, storage, sam, history, changed, credentials };
}

describe('a replaced credential is recorded in the same step as the change', () => {
  it('Rotate token records it for the person, by the Admin, and still shows the new token once', async () => {
    const w = await setup();
    const res = await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H);
    expect(res.status).toBe(200);
    expect(res.body.token).toMatch(/^pdm_/);
    expect(await w.history()).toEqual([expect.objectContaining({ personId: w.sam.id, kind: 'token_rotated', byName: 'Admin', byId: null, at: NOW, fingerprintReplaced: null })]);
    expect(w.changed).toHaveLength(1);
  });

  it('Issue new token (a rotation of a revoked token) is recorded as an issue', async () => {
    const w = await setup();
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/revoke`).set(H)).status).toBe(200);
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H)).status).toBe(200);
    expect((await w.history()).map((r) => r.kind)).toEqual(['token_issued']);
  });

  it('Reissue config records the certificate it ended, so a reporter still on it can be told why it is refused', async () => {
    const w = await setup();
    // A person who never had a certificate has none to replace: nothing is recorded and nobody is told.
    const one = await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H);
    expect(one.status).toBe(200);
    expect(await w.history()).toEqual([]);
    expect(w.changed).toHaveLength(0);
    // One who had a live one: it is recorded with the fingerprint of the one it ended.
    const two = await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H);
    expect(two.status).toBe(200);
    const rows = await w.history();
    expect(rows.map((r) => [r.kind, r.fingerprintReplaced])).toEqual([['config_reissued', one.body.config.fingerprint]]);
    expect(await w.credentials.replacedCert(one.body.config.fingerprint)).toEqual({ by: 'Admin', at: NOW });
    expect(w.changed).toHaveLength(1);
  });

  it('Reissue config after the certificate was revoked still counts: the revoked one is being replaced', async () => {
    const w = await setup();
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H)).status).toBe(200);
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/revoke`).set(H)).status).toBe(200);
    expect((await w.storage.personCerts.listFor(w.sam.id)).every((c) => c.revokedAt !== null)).toBe(true);
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H)).status).toBe(200);
    expect((await w.history()).map((r) => [r.kind, r.fingerprintReplaced])).toEqual([['config_reissued', null]]);
  });

  it('tells no console and caches nothing when the step does not commit, and tells them once it has', async () => {
    const w = await setup();
    const real = w.storage.tx;
    w.storage.tx = (async (fn: () => Promise<unknown>) => {
      await fn();
      throw new Error('commit failed');
    }) as typeof real;
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H)).status).toBe(500);
    expect(w.changed).toHaveLength(0);
    w.storage.tx = real;
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H)).status).toBe(200);
    expect(w.changed).toHaveLength(1);
  });

  it('refuses to show the new token when the record cannot be written, and leaves the old token as it was', async () => {
    const w = await setup();
    const before = (await w.storage.people.getPerson(w.sam.id))!.tokenHash;
    w.storage.credentialHistory.record = () => Promise.reject(new Error('db down'));
    const res = await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('pdm_');
    expect((await w.storage.people.getPerson(w.sam.id))!.tokenHash).toBe(before);
  });

  it('refuses to show the new config when the record cannot be written, and the earlier certificate stays live', async () => {
    const w = await setup();
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H)).status).toBe(200);
    expect((await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H)).status).toBe(200);
    const live = (await w.storage.personCerts.listFor(w.sam.id)).filter((c) => c.revokedAt === null).map((c) => c.fingerprint);
    w.storage.credentialHistory.record = () => Promise.reject(new Error('db down'));
    const res = await w.agent.post(`/api/admin/people/${w.sam.id}/certificate/reissue`).set(H);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('PRIVATE KEY');
    expect((await w.storage.personCerts.listFor(w.sam.id)).filter((c) => c.revokedAt === null).map((c) => c.fingerprint)).toEqual(live);
  });

  it('has no route that changes or removes a record', async () => {
    const w = await setup();
    await w.agent.post(`/api/admin/people/${w.sam.id}/rotate`).set(H);
    for (const m of ['put', 'patch', 'delete'] as const) {
      expect([404, 405]).toContain((await w.agent[m](`/api/admin/people/${w.sam.id}/credential-history`).set(H)).status);
    }
    expect(await w.history()).toHaveLength(1);
  });
});
