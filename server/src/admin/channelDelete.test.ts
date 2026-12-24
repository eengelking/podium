// The permanent delete of an archived channel (#1496): the four Admin routes, who may use them, the codes they refuse with, the Admin log (who and when, never text), the notices and reporter callouts every Admin is
// owed, and the seven-day lapse (on a list, an answer, an unarchive and the hourly retention).
import { afterEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from '../fleet/fleet.js';
import { GroupNotices } from '../fleet/groupNotices.js';
import { createAdminRouter } from './adminRouter.js';

const SECRET = 'the-admin-secret-0123456789';
const H = { 'X-Podium-Admin': '1' };
const A = '/api/admin';
const T0 = 1_800_000_000_000;
const DAY = 86_400_000;

const closers: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(admins: string[]) {
  let clock = T0;
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  await fleet.init();
  closers.push(() => fleet.close());
  const people = storage.people;
  const calls = { groups: vi.fn(), notices: vi.fn(), brain: vi.fn() };
  const app = express();
  app.use(A, createAdminRouter({ secret: SECRET, storage, people, now, log: () => undefined, onGroupsChanged: calls.groups, onGroupNoticesChanged: calls.notices, onBrainAccessChanged: calls.brain }));
  const adminsGroup = (await people.administratorsGroupId())!;
  const who: Record<string, { id: number; agent: ReturnType<typeof request.agent> }> = {};
  const logins: (() => Promise<void>)[] = [];
  for (const name of admins) {
    const p = (await people.createPerson(name, [adminsGroup], now())).person;
    const { token } = (await people.rotate(p.id))!;
    const agent = request.agent(app);
    const login = async () => void (await agent.post(`${A}/unlock`).set(H).send({ name, token }).expect(200));
    await login();
    logins.push(login);
    who[name] = { id: p.id, agent };
  }
  const secret = request.agent(app);
  const loginSecret = async () => void (await secret.post(`${A}/unlock`).set(H).send({ name: 'Admin', token: SECRET }).expect(200));
  await loginSecret();
  logins.push(loginSecret);
  // An archived channel with two people and a message.
  const g = await people.createGroup('crew', now());
  const ann = (await people.createPerson('Ann', [g.id], now())).person;
  await people.createPerson('Bob', [g.id], now());
  await storage.chat({ now }).groupChannels.post(g.id, { authorKind: 'person', authorRef: 'Ann', authorName: 'Ann', authorId: ann.id, text: 'private words' });
  await people.deleteGroup(g.id, now(), { name: 'Admin', id: null });
  const post = (a: { post: (u: string) => request.Test }, path = '') => a.post(`${A}/archived-channels/${g.id}/delete-request${path}`).set(H);
  const log = async () => (await people.listLog({ pageSize: 200 })).rows.filter((r) => r.kind.startsWith('channel_')).map((r) => [r.kind, r.actor]).reverse();
  const logText = async () => JSON.stringify((await people.listLog({ pageSize: 200 })).rows);
  const owed = async (id: number) => (await people.groupNoticesOwed(id)).filter((n) => n.action.startsWith('delete') || n.action === 'deleted').map((n) => `${n.action}:${n.byName}:${n.severity}:${n.kind}`);
  return { storage, people, fleet, who, secret, g, ann, post, log, logText, owed, calls, now, tick: async (ms: number) => {
      clock += ms;
      for (const login of logins) await login(); // a session does not last a week
    },
    callouts: async (id: number) => (await fleet.groupNotices.noticesFor(id)).map((n) => n.text).filter((t) => !t.includes('archived the group')), list: () => secret.get(`${A}/archived-channels`) };
}

describe('who may use the routes', () => {
  it('refuses the admin secret on all four, a request that is not unlocked, and a bad id', async () => {
    const w = await setup(['Dana', 'Eve']);
    for (const path of ['', '/approve', '/refuse', '/cancel']) {
      const res = await w.post(w.secret, path);
      expect([path, res.status, res.body.code]).toEqual([path, 403, 'named-admin']);
    }
    expect((await w.people.getChannelDelete(w.g.id))).toBeNull();
    expect((await w.who.Dana!.agent.post(`${A}/archived-channels/x/delete-request`).set(H)).status).toBe(400);
    const app = express();
    app.use(A, createAdminRouter({ secret: SECRET, storage: w.storage, people: w.people, now: () => T0, log: () => undefined }));
    expect((await request(app).post(`${A}/archived-channels/${w.g.id}/delete-request`).set(H)).status).toBe(401);
    expect(await w.log()).toEqual([]);
  });
});

describe('the codes', () => {
  it('maps the store refusals to 404, 409 and 403', async () => {
    const w = await setup(['Dana', 'Eve']);
    const dana = w.who.Dana!.agent;
    const eve = w.who.Eve!.agent;
    const live = await w.people.createGroup('live', T0);
    expect((await dana.post(`${A}/archived-channels/9999/delete-request`).set(H)).body).toMatchObject({ code: 'not-found' });
    const notArchived = await dana.post(`${A}/archived-channels/${live.id}/delete-request`).set(H);
    expect([notArchived.status, notArchived.body.code]).toEqual([404, 'not-archived']);
    expect((await w.post(dana, '/approve')).body).toMatchObject({ code: 'not-open' });
    expect((await w.post(dana, '/approve')).status).toBe(409);
    await w.post(dana).expect(200);
    const again = await w.post(dana);
    expect([again.status, again.body.code]).toEqual([409, 'already-open']);
    const cancel = await w.post(eve, '/cancel');
    expect([cancel.status, cancel.body.code]).toEqual([403, 'not-requester']);
    await w.post(eve, '/approve').expect(200);
  });

  it('refuses an unarchive while a request is open, with 409 delete-pending, and allows it once cancelled', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    const res = await w.secret.post(`${A}/archived-channels/${w.g.id}/unarchive`).set(H);
    expect([res.status, res.body.code]).toEqual([409, 'delete-pending']);
    await w.post(w.who.Dana!.agent, '/cancel').expect(200);
    await w.secret.post(`${A}/archived-channels/${w.g.id}/unarchive`).set(H).expect(200);
  });
});

describe('one Admin', () => {
  it('deletes at once, says so in the Admin log, and the log holds no message text', async () => {
    const w = await setup(['Dana']);
    const res = await w.post(w.who.Dana!.agent);
    expect([res.status, res.body]).toEqual([200, { ok: true, state: 'deleted', approved: 1, of: 1 }]);
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_deleted', 'Dana']]);
    const text = await w.logText();
    expect(text).toContain('no other Admin existed');
    expect(text).not.toContain('private words');
    expect((await w.list()).body.total).toBe(0);
    expect(w.calls.brain).toHaveBeenCalled();
    expect(w.calls.groups).toHaveBeenCalled();
    expect(w.calls.notices).toHaveBeenCalled();
    expect((await w.post(w.who.Dana!.agent)).status).toBe(404);
  });
});

describe('several Admins', () => {
  it('needs every Admin: the request, each approval, and the last one deletes; each Admin but the actor is told, as a notice and a callout', async () => {
    const w = await setup(['Dana', 'Eve', 'Fay']);
    const { Dana, Eve, Fay } = w.who;
    const res = await w.post(Dana!.agent);
    expect(res.body).toEqual({ ok: true, state: 'open', approved: 1, of: 3 });
    expect((await w.list()).body.rows[0].request).toMatchObject({ state: 'open', requestedByName: 'Dana', approved: [{ name: 'Dana' }], pending: [{ name: 'Eve' }, { name: 'Fay' }] });
    expect(await w.owed(Dana!.id)).toEqual([]);
    expect(await w.owed(Eve!.id)).toEqual(['delete_requested:Dana:warning:admin']);
    expect(await w.owed(w.ann.id)).toEqual([]);
    const callouts = (await w.callouts(Eve!.id));
    expect(callouts).toEqual([expect.stringMatching(/^Dana \(an Admin\) asked to delete crew permanently\. Your answer is needed: 1 of 3 Admins has approved\. It lapses on Jan 22\. Open Admin > Archived channels to approve or refuse\.$/)]);
    expect(await w.callouts(w.ann.id)).toEqual([]);
    expect((await w.post(Dana!.agent, '/approve')).body.code).toBe('already-answered');

    expect((await w.post(Eve!.agent, '/approve')).body).toEqual({ ok: true, state: 'open', approved: 2, of: 3 });
    expect((await w.callouts(Fay!.id)).pop()).toMatch(/^Eve \(an Admin\) approved deleting crew\. 2 of 3 Admins have approved\.$/);
    expect(await w.owed(Fay!.id)).toEqual(['delete_requested:Dana:warning:admin', 'delete_approved:Eve:info:admin']);

    expect((await w.post(Fay!.agent, '/approve')).body).toEqual({ ok: true, state: 'deleted', approved: 3, of: 3 });
    expect(await w.owed(Dana!.id)).toEqual(['delete_approved:Eve:info:admin', 'deleted:Fay:critical:admin']);
    expect((await w.callouts(Dana!.id)).pop()).toMatch(/^crew was permanently deleted\. All 3 Admins approved\. Its id and spend history stay\.$/);
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_delete_approved', 'Eve'], ['channel_delete_approved', 'Fay'], ['channel_deleted', 'Fay']]);
    expect(await w.logText()).not.toContain('private words');
  });

  it('ends on one refusal and tells every Admin but the one who refused', async () => {
    const w = await setup(['Dana', 'Eve', 'Fay']);
    const { Dana, Eve, Fay } = w.who;
    await w.post(Dana!.agent).expect(200);
    expect((await w.post(Eve!.agent, '/refuse')).body).toEqual({ ok: true, state: 'refused', approved: 1, of: 3 });
    expect(await w.owed(Dana!.id)).toEqual(['delete_refused:Eve:warning:admin']);
    expect(await w.owed(Fay!.id)).toEqual(['delete_requested:Dana:warning:admin', 'delete_refused:Eve:warning:admin']);
    expect((await w.callouts(Dana!.id))).toEqual([expect.stringMatching(/^Eve \(an Admin\) refused to delete crew\. The request ended and nothing was deleted\.$/)]);
    expect((await w.list()).body.rows[0].request).toMatchObject({ state: 'refused', endedByName: 'Eve' });
    expect((await w.post(Fay!.agent, '/approve')).body.code).toBe('not-open');
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_delete_refused', 'Eve']]);
  });

  it('lets only the requester cancel, clears the request and tells nobody', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    const before = await w.owed(w.who.Eve!.id);
    expect((await w.post(w.who.Eve!.agent, '/cancel')).status).toBe(403);
    await w.post(w.who.Dana!.agent, '/cancel').expect(200);
    expect((await w.list()).body.rows[0].request).toBeNull();
    expect(await w.owed(w.who.Eve!.id)).toEqual(before);
    expect((await w.post(w.who.Dana!.agent, '/cancel')).body.code).toBe('not-open');
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_delete_cancelled', 'Dana']]);
  });
});

describe('the seven days', () => {
  it('lapses on a list, as the server, telling every Admin, and an Admin can ask again', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.tick(7 * DAY + 1);
    expect((await w.list()).body.rows[0].request).toMatchObject({ state: 'expired' });
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_delete_expired', 'Podium']]);
    expect(await w.owed(w.who.Dana!.id)).toEqual(['delete_expired:Podium:info:admin']);
    expect(await w.owed(w.who.Eve!.id)).toEqual(['delete_requested:Dana:warning:admin', 'delete_expired:Podium:info:admin']);
    expect((await w.callouts(w.who.Eve!.id)).pop()).toMatch(/^The request to delete crew lapsed after 7 days\. Nothing was deleted\.$/);
    await w.post(w.who.Eve!.agent).expect(200);
  });

  it('reports expired to an answer that arrives after it, and answers nothing', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.tick(7 * DAY + 1);
    const res = await w.post(w.who.Eve!.agent, '/approve');
    expect([res.status, res.body.state]).toEqual([200, 'expired']);
    expect((await w.people.getChannelDelete(w.g.id))?.approved.map((a) => a.name)).toEqual(['Dana']);
    expect((await w.log()).map((r) => r[0])).toEqual(['channel_delete_requested', 'channel_delete_expired']);
  });

  it('lapses on an unarchive, which then goes through', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.tick(7 * DAY + 1);
    await w.secret.post(`${A}/archived-channels/${w.g.id}/unarchive`).set(H).expect(200);
    expect((await w.log()).map((r) => r[0])).toContain('channel_delete_expired');
  });

  it('lapses in the hourly retention, as the server, and tells the consoles', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.tick(7 * DAY + 1);
    await w.fleet.retain();
    expect(await w.log()).toEqual([['channel_delete_requested', 'Dana'], ['channel_delete_expired', 'Podium']]);
    expect(await w.owed(w.who.Eve!.id)).toContain('delete_expired:Podium:info:admin');
    await w.fleet.retain();
    expect((await w.log()).length).toBe(2);
  });
});

describe('the Admin log names the channel by the name it had, not its id', () => {
  const lines = async (w: Awaited<ReturnType<typeof setup>>) => (await w.people.listLog({ pageSize: 200 })).rows.filter((r) => r.kind.startsWith('channel_')).map((r) => r.detail).reverse();

  it('names it on a request, an approval, a refusal and a cancel', async () => {
    const w = await setup(['Dana', 'Eve', 'Fay']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.post(w.who.Eve!.agent, '/approve').expect(200);
    await w.post(w.who.Dana!.agent, '/cancel').expect(200);
    await w.post(w.who.Eve!.agent).expect(200);
    await w.post(w.who.Fay!.agent, '/refuse').expect(200);
    const got = await lines(w);
    expect(got).toEqual([
      'Asked to permanently delete the channel crew',
      'Approved deleting the channel crew (2 of 3 Admins)',
      'Took back the request to delete the channel crew',
      'Asked to permanently delete the channel crew',
      'Refused to delete the channel crew; the request ended',
    ]);
  });

  it('names it on the delete, after the group was renamed to its placeholder, for one Admin and for several', async () => {
    const one = await setup(['Dana']);
    await one.post(one.who.Dana!.agent).expect(200);
    expect(await lines(one)).toEqual(['Asked to permanently delete the channel crew', 'Permanently deleted the channel crew (no other Admin existed)']);
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.post(w.who.Eve!.agent, '/approve').expect(200);
    expect(await lines(w)).toEqual(['Asked to permanently delete the channel crew', 'Approved deleting the channel crew (2 of 2 Admins)', 'Permanently deleted the channel crew (all 2 Admins approved)']);
    expect(await w.people.getGroup(w.g.id)).toBeUndefined();
  });

  it('names it on a lapse, on an answer that arrives after it and on the hourly retention', async () => {
    const w = await setup(['Dana', 'Eve']);
    await w.post(w.who.Dana!.agent).expect(200);
    await w.tick(7 * DAY + 1);
    await w.post(w.who.Eve!.agent, '/approve').expect(200);
    const second = await setup(['Dana', 'Eve']);
    await second.post(second.who.Dana!.agent).expect(200);
    await second.tick(7 * DAY + 1);
    await second.fleet.retain();
    const lapsed = 'The request to delete the channel crew lapsed after 7 days with no answer';
    expect(await lines(w)).toEqual(['Asked to permanently delete the channel crew', lapsed]);
    expect(await lines(second)).toEqual(['Asked to permanently delete the channel crew', lapsed]);
  });
});

describe('the callouts', () => {
  it('words each of the five, keeps a one-Admin delete honest, and shows none to a member who is not an Admin', () => {
    const base = { changeId: 7, groupId: 1, groupName: 'crew', personId: null, personName: null, byId: 5, byName: 'Dana', t: T0, kind: 'admin' as const, severity: 'warning' as const, hasChannel: true };
    const d = { approved: 1, of: 3, admins: 3, expiresAt: T0 + 7 * DAY };
    const text = (action: Parameters<typeof GroupNotices.callout>[0]['action'], over = {}) => GroupNotices.callout({ ...base, action, detail: d, ...over })?.text;
    expect(text('delete_requested')).toBe('Dana (an Admin) asked to delete crew permanently. Your answer is needed: 1 of 3 Admins has approved. It lapses on Jan 22. Open Admin > Archived channels to approve or refuse.');
    expect(text('delete_approved', { detail: { ...d, approved: 2 } })).toBe('Dana (an Admin) approved deleting crew. 2 of 3 Admins have approved.');
    expect(text('delete_refused')).toBe('Dana (an Admin) refused to delete crew. The request ended and nothing was deleted.');
    expect(text('delete_expired', { byId: null, byName: 'Podium' })).toBe('The request to delete crew lapsed after 7 days. Nothing was deleted.');
    expect(text('deleted', { detail: { ...d, approved: 3, of: 3 } })).toBe('crew was permanently deleted. All 3 Admins approved. Its id and spend history stay.');
    expect(text('deleted', { detail: { ...d, approved: 1, of: 1, admins: 1 } })).toBe('crew was permanently deleted. The only Admin approved. Its id and spend history stay.');
    expect(GroupNotices.callout({ ...base, action: 'delete_requested', detail: d, kind: 'member', byId: null, byName: 'Podium' })).toBeNull();
  });
});
