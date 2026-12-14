// Pins in Chat (#1036): who may pin and unpin in each audience, the Pinned list and its strip, the refusal to delete a pinned message (an edit still goes), the notices of a pin removed
// (a warning naming the Admin for the person whose pin an Admin removed, in the console and in their reporter sessions; information for everyone else in a shared place; nothing for a person's
// own unpin in a place of their own), the acknowledgement, the live signal with no text, the Admin log, and the housekeeping that ends the notices.
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { DEFAULT_CONFIG, Fleet } from './fleet.js';
import { createFleetRouter } from './routes.js';
import { standIn } from './testCertificates.js';
import { createLogger } from '../logging/logger.js';
import { createAdminRouter } from '../admin/adminRouter.js';
import { Lockout } from './lockout.js';
import { createRespondBridge } from './respondBridge.js';
import type { Report } from './protocol.js';
import { fixtureReport } from './testing.js';
import { ACTIVITY_FEED, PEER_MESSAGING, RESPOND } from '../storage/features.js';
import { PINNED_WORDS } from './chatCore.js';
import { publicThread } from './chatTypes.js';
import { PIN_NOTICE_KEEP_MS } from './chatPins.js';

const SECRET = 'admin-secret-for-the-pin-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
const PRIVATE = 'the private words of the crew';
const closers: (() => void)[] = [];
afterEach(() => {
  for (const c of closers.splice(0)) c();
});

async function setup() {
  let clock = 1_800_000_000_000;
  const now = () => clock;
  const storage = openSqliteStorage(':memory:', now());
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/Users/dev', dbPath: ':memory:' }, now);
  const people = storage.people;
  const lockout = new Lockout(now);
  const respondBridge = createRespondBridge();
  const logger = createLogger({ format: 'json', level: 'debug', write: () => {} });
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters: storage.reporters, peers: fleet.peers, chat: fleet.chat.settings, features: fleet.features, lockout, respondBridge, now, log: () => {} }));
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  await fleet.features.setFeature(RESPOND, true);
  await fleet.features.setFeature(ACTIVITY_FEED, true);
  return { app, fleet, people, storage, tick: (ms: number) => (clock += ms), now };
}

const ACCEPTS = ['message', 'command', 'question', 'plan-approve', 'plan-feedback', 'permission'] as const;
function report(userName: string, sid: string, name: string, machine: { name: string; id: string }): Report {
  const r = fixtureReport();
  r.session = { ...r.session, id: sid, name, status: 'waiting', waitReason: 'input', peers: true, respond: { level: 'everything', accepts: [...ACCEPTS], limits: [] } };
  r.userName = userName;
  r.machine = { ...machine, os: 'macOS 27.0.1' };
  r.adminNotices = true;
  return r;
}
type S = Awaited<ReturnType<typeof setup>>;
type B = ReturnType<typeof request.agent>;
async function signedIn(s: S, name: string, token: string) {
  const agent = request.agent(s.app);
  expect((await agent.post('/api/fleet/respond/sign-in').set(H).send({ name, token })).status).toBe(200);
  return agent;
}

/** The group `crew` with Ed, Alex and Sam in it, Mia outside it, and the Admin Root outside it. Ed and Alex each have a reporter session. */
async function world() {
  const s = await setup();
  const crew = await s.people.createGroup('crew');
  const admins = (await s.people.allGroups()).find((g) => g.builtIn)!;
  const ed = await s.people.createPerson('Ed', [crew.id]);
  const alex = await s.people.createPerson('Alex', [crew.id]);
  const sam = await s.people.createPerson('Sam', [crew.id]);
  const mia = await s.people.createPerson('Mia');
  const root = await s.people.createPerson('Root', admins.id);
  const sessions = {
    ed: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', ed.token).send(report('Ed', 'sess-ed', 'dev', { name: 'dev-box', id: 'macmacmac001' })),
    alex: () => request(s.app).post('/api/fleet/report').set('X-Podium-Token', alex.token).send(report('Alex', 'sess-alex', 'review', { name: 'alex-box', id: 'alxalxalx001' })),
  };
  for (const r of Object.values(sessions)) expect((await r()).status).toBe(200);
  const b = {
    ed: await signedIn(s, 'Ed', ed.token),
    alex: await signedIn(s, 'Alex', alex.token),
    sam: await signedIn(s, 'Sam', sam.token),
    mia: await signedIn(s, 'Mia', mia.token),
    root: await signedIn(s, 'Root', root.token),
    secret: await signedIn(s, 'Admin', SECRET),
  };
  return { ...s, crew, ed, alex, sam, mia, root, sessions, b, gc: `${CH}/group-channels/${crew.id}`, general: `${CH}/channels/general` };
}
type W = Awaited<ReturnType<typeof world>>;

const pin = (b: B, base: string, id: string, body: Record<string, unknown> = {}) => b.put(`${base}/messages/${id}/pin`).set(H).send(body);
const unpin = (b: B, base: string, id: string, body: Record<string, unknown> = {}) => b.delete(`${base}/messages/${id}/pin`).set(H).send(body);
const pins = (b: B, base: string, q = '') => b.get(`${base}/pins${q}`);
const strip = (b: B, base: string, q = '') => b.get(`${base}/pins/strip${q}`);
const say = async (b: B, base: string, text: string): Promise<string> => {
  const res = await b.post(`${base}/messages`).set(H).send({ text });
  expect(res.status).toBeLessThan(300);
  return res.body.message.id as string;
};
type NoticeView = { id: number; thread: string; messageId: string; where: string; byName: string; byAdmin: boolean; yours: boolean; severity: string; text: string; at: number };
const notices = async (b: B): Promise<NoticeView[]> => {
  const res = await b.get(`${CH}/pin-notices`);
  expect(res.status).toBe(200);
  expect(res.body.total).toBe(res.body.notices.length);
  return res.body.notices as NoticeView[];
};
const noticeTexts = async (r: Promise<{ body: { adminNotices?: { text: string }[] } }>) => ((await r).body.adminNotices ?? []).map((n) => n.text);
const logRows = async (w: W) => (await w.people.listLog({ page: 1, pageSize: 200 })).rows;
const gcItem = async (b: B, w: W, id: string) =>
  ((await b.get(`${w.gc}/messages`)).body.items as { kind: string; message?: { id: string; pinned: unknown } }[]).find((i) => i.kind === 'message' && i.message!.id === id)!.message!;
/** The number of `chat` events the stream has written so far, and all it wrote. */
const watchStream = (w: W) => {
  const sse: string[] = [];
  w.fleet.hub.add({ write: (c: string) => sse.push(c) });
  return { count: () => sse.join('').split('\n\n').filter((c) => c.includes('event: chat')).length, raw: () => sse.join('') };
};

describe('pins in a group channel (#1036)', () => {
  it('lets a current member pin, marks the message on the page, lists it in the Pinned list and the strip, and refuses a stranger, the admin secret and an archived channel', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.gc, PRIVATE);
    const first = await pin(w.b.sam, w.gc, id);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ ok: true, pinned: true, pin: { messageId: id, pinnedBy: { id: w.sam.person.id, name: 'Sam' }, pinnedAt: w.now() } });
    // Pinning it again changes nothing and says so.
    const again = await pin(w.b.alex, w.gc, id);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ pinned: false, pin: { pinnedBy: { name: 'Sam' } } });
    expect((await gcItem(w.b.ed, w, id)).pinned).toEqual({ byId: w.sam.person.id, byName: 'Sam', at: w.now() });
    const list = await pins(w.b.ed, w.gc);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ ok: true, total: 1, page: 1, size: 50 });
    expect(list.body.items).toEqual([expect.objectContaining({ messageId: id, pinnedBy: { id: w.sam.person.id, name: 'Sam' }, message: expect.objectContaining({ id, text: PRIVATE, pinned: expect.objectContaining({ byName: 'Sam' }) }) })]);
    const top = await strip(w.b.ed, w.gc);
    expect(top.body).toMatchObject({ ok: true, total: 1 });
    expect(top.body.items).toHaveLength(1);
    // A bad page size or strip length is refused, not guessed.
    expect((await pins(w.b.ed, w.gc, '?size=30')).status).toBe(400);
    expect((await pins(w.b.ed, w.gc, '?page=0')).status).toBe(400);
    expect((await strip(w.b.ed, w.gc, '?limit=101')).status).toBe(400);
    expect((await pins(w.b.ed, w.gc, '?page=2&size=25')).body).toMatchObject({ items: [], total: 1, page: 2, size: 25 });
    // A person who is not a member is answered no such conversation, as on every route of the channel; the admin secret has no pins.
    for (const res of [await pin(w.b.mia, w.gc, id), await unpin(w.b.mia, w.gc, id), await pins(w.b.mia, w.gc), await strip(w.b.mia, w.gc)]) expect(res.status).toBe(404);
    const secret = await pin(w.b.secret, w.gc, id);
    expect(secret.status).toBe(403);
    expect(secret.body.reason).toBe('needs-person');
    expect((await unpin(w.b.secret, w.gc, id)).status).toBe(403);
    // An archived channel is answered no such conversation, for its members too.
    await w.people.deleteGroup(w.crew.id, w.now());
    for (const res of [await pin(w.b.ed, w.gc, id), await unpin(w.b.sam, w.gc, id), await pins(w.b.ed, w.gc)]) expect(res.status).toBe(404);
  });

  it('refuses a message that is not in this channel, or is deleted, and says nothing of where it is', async () => {
    const w = await world();
    const elsewhere = await say(w.b.ed, w.general, 'a line in General');
    const out = await pin(w.b.ed, w.gc, elsewhere);
    expect(out.status).toBe(404);
    expect(out.body).toMatchObject({ ok: false, reason: 'not-found' });
    expect((await pin(w.b.ed, w.gc, 'x'.repeat(65))).status).toBe(404);
    const gone = await say(w.b.ed, w.gc, 'soon gone');
    expect((await w.b.ed.delete(`${w.gc}/messages/${gone}`).set(H)).status).toBe(200);
    const dead = await pin(w.b.alex, w.gc, gone);
    expect(dead.status).toBe(409);
    expect(dead.body.reason).toBe('deleted');
    expect(await w.fleet.chat.core.store.pins.get(elsewhere)).toBeNull();
  });

  it('lets the pinner unpin, refuses another person, and tells every other member once', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.gc, PRIVATE);
    expect((await pin(w.b.sam, w.gc, id)).status).toBe(201);
    const theirs = await unpin(w.b.alex, w.gc, id);
    expect(theirs.status).toBe(403);
    expect(theirs.body.reason).toBe('not-yours');
    const out = await unpin(w.b.sam, w.gc, id);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, notice: expect.any(Number), told: 0 });
    expect((await gcItem(w.b.ed, w, id)).pinned).toBeNull();
    expect((await unpin(w.b.sam, w.gc, id)).body.reason).toBe('not-pinned');
    for (const b of [w.b.ed, w.b.alex]) {
      expect(await notices(b)).toEqual([expect.objectContaining({ messageId: id, byName: 'Sam', byAdmin: false, yours: false, severity: 'info', text: 'Sam unpinned a message in the group channel crew.' })]);
    }
    // The one who unpinned is not told of it, and a person outside the channel is told nothing.
    expect(await notices(w.b.sam)).toEqual([]);
    expect(await notices(w.b.mia)).toEqual([]);
    expect(JSON.stringify(await notices(w.b.ed))).not.toContain(PRIVATE);
    expect((await logRows(w)).find((r) => r.kind === 'chat_unpinned')).toMatchObject({ actor: 'Sam' });
  });

  it('closes a notice only for a person it is owed to, and answers every other id as no such notice, so ids cannot be probed', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.gc, PRIVATE);
    expect((await pin(w.b.sam, w.gc, id)).status).toBe(201);
    expect((await unpin(w.b.sam, w.gc, id)).status).toBe(200);
    const [owed] = await notices(w.b.ed);
    const ack = (b: B, n: number) => b.post(`${CH}/pin-notices/${n}/acknowledge`).set(H);
    // Mia is not in the channel and Sam removed it: for both, the notice is the same as one that does not exist.
    for (const b of [w.b.mia, w.b.sam]) {
      const res = await ack(b, owed!.id);
      expect(res.status).toBe(404);
      expect(res.body).toMatchObject({ ok: false, reason: 'not-found', error: 'There is no such notice.' });
      expect(await ack(b, owed!.id + 1000)).toMatchObject({ status: 404 });
    }
    // Ed, who is owed it, closes it; Alex still has it.
    expect((await ack(w.b.ed, owed!.id)).status).toBe(200);
    expect(await notices(w.b.ed)).toEqual([]);
    expect(await notices(w.b.alex)).toHaveLength(1);
  });

  it('lets an Admin who is not in a conversation read its pins only inside a live read, and notes the read for its people with no text', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.gc, PRIVATE);
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    // Outside a live read the Admin reads nothing and pins nothing.
    for (const res of [await pins(w.b.root, w.gc), await strip(w.b.root, w.gc)]) {
      expect(res.status).toBe(409);
      expect(res.body.reason).toBe('not-reading');
      expect(JSON.stringify(res.body)).not.toContain(PRIVATE);
    }
    expect((await pin(w.b.root, w.gc, id)).body.reason).toBe('not-a-member');
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    // The read that the warning begins tells the members; the Pinned list read inside it is noted again, so the read stays live and on record.
    expect((await w.b.root.post(`${w.gc}/read`).set(H).send({ confirm: true })).status).toBe(200);
    w.tick(20_000);
    const list = await pins(w.b.root, w.gc);
    expect(list.status).toBe(200);
    expect(list.body.items[0].message.text).toBe(PRIVATE);
    w.tick(20_000);
    const live = (await w.fleet.chat.adminReads.liveFor([`gch:${w.crew.id}`])).get(`gch:${w.crew.id}`) ?? [];
    expect(live.map((r) => r.admin)).toEqual(['Root']);
    expect((await strip(w.b.root, w.gc)).status).toBe(200);
    // The members are told that an Admin reads, by name and with no text.
    const told = await noticeTexts(w.sessions.ed());
    expect(told.some((t) => t.includes('Root'))).toBe(true);
    expect(told.join(' ')).not.toContain(PRIVATE);
    expect((await pin(w.b.root, w.gc, id)).body.reason).toBe('not-a-member');
  });

  it('lets an Admin remove a pin only inside a live read, tells the pinner as a warning naming the Admin in the console and in the reporter reply, tells the others, and logs it with no text', async () => {
    const w = await world();
    const id = await say(w.b.alex, w.gc, PRIVATE);
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    const early = await unpin(w.b.root, w.gc, id);
    expect(early.status).toBe(409);
    expect(early.body.reason).toBe('not-reading');
    expect(await w.fleet.chat.core.store.pins.get(id)).not.toBeNull();
    expect((await w.b.root.post(`${w.gc}/read`).set(H).send({ confirm: true })).status).toBe(200);
    await w.sessions.ed(); // The read's own notice is shown and seen first, so what follows is the pin's.
    const out = await unpin(w.b.root, w.gc, id);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, notice: expect.any(Number) });
    // In the console: a warning for Ed, whose pin it was, naming the Admin; information for the other members.
    const words = 'Root (an Admin) removed your pin of a message in the group channel crew.';
    expect(await notices(w.b.ed)).toEqual([expect.objectContaining({ yours: true, byAdmin: true, byName: 'Root', severity: 'warning', text: words })]);
    expect(await notices(w.b.sam)).toEqual([expect.objectContaining({ yours: false, byAdmin: true, severity: 'info', text: 'Root (an Admin) unpinned a message in the group channel crew.' })]);
    expect(await notices(w.b.root)).toEqual([]);
    // In podium-reporter: the reply to Ed's session carries the callout, which the reporter shows the person and never sends to the model. No change to the plugin is needed for it.
    const callouts = await noticeTexts(w.sessions.ed());
    expect(callouts).toContain(`Root (an Admin) removed your pin of a message in the group channel crew.`);
    expect(callouts.join(' ')).not.toContain(PRIVATE);
    // Alex's message was pinned by Ed, so Alex's session is told nothing of a pin that was not Alex's.
    expect((await noticeTexts(w.sessions.alex())).filter((t) => t.includes('pin'))).toEqual([]);
    // The Admin log: who, whose and when, never the text.
    const row = (await logRows(w)).find((r) => r.kind === 'chat_admin_unpinned')!;
    expect(row).toMatchObject({ actor: 'Root' });
    expect(row.detail).toContain("Ed's pin");
    expect(JSON.stringify(row)).not.toContain(PRIVATE);
  });

  it('keeps the record of an Admin removal that found the pin already gone, and tells the pinner nothing of it', async () => {
    const w = await world();
    const id = await say(w.b.alex, w.gc, PRIVATE);
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    expect((await w.b.root.post(`${w.gc}/read`).set(H).send({ confirm: true })).status).toBe(200);
    await w.sessions.ed(); // The read's own notice is shown and seen first.
    // The pin goes by another hand between the Admin's look and the removal: the store finds nothing to remove.
    const store = w.fleet.chat.core.store.pins;
    const real = store.unpin.bind(store);
    store.unpin = async (messageId) => {
      await real(messageId, null);
      return null;
    };
    const out = await unpin(w.b.root, w.gc, id);
    expect(out.status).toBe(404);
    expect(out.body.reason).toBe('not-pinned');
    // Ed is told of no removal by Root, neither in the console nor in the reporter.
    expect(await notices(w.b.ed)).toEqual([]);
    expect((await noticeTexts(w.sessions.ed())).filter((t) => t.includes('pin'))).toEqual([]);
    const overview = await w.fleet.chat.adminReads.unseenFor(w.ed.person.id);
    expect(overview.filter((r) => r.kind === 'pin_removed')).toEqual([]);
    // The Admin's record was written first and stays.
    const kept = await w.fleet.chat.adminReads.recordsUnder(`act:${w.ed.person.id}`);
    expect(kept.filter((r) => r.kind === 'pin_removed')).toHaveLength(1);
  });
});

describe('pins in General and the public channels (#1036)', () => {
  it('tells everyone else once each when a pin is removed, and an acknowledgement clears it for that person only', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'a line everyone reads');
    expect((await pin(w.b.ed, w.general, id)).status).toBe(201);
    expect((await w.b.ed.get(`${w.general}/messages`)).body.messages[0].pinned).toMatchObject({ byName: 'Ed' });
    expect((await unpin(w.b.ed, w.general, id)).status).toBe(200);
    expect(await notices(w.b.ed)).toEqual([]);
    const [mine] = await notices(w.b.alex);
    expect(mine).toMatchObject({ thread: publicThread, messageId: id, where: 'General', severity: 'info', text: 'Ed unpinned a message in General.' });
    expect(await notices(w.b.mia)).toHaveLength(1);
    const ack = await w.b.alex.post(`${CH}/pin-notices/${mine!.id}/acknowledge`).set(H);
    expect(ack.status).toBe(200);
    expect(await notices(w.b.alex)).toEqual([]);
    expect((await w.b.alex.post(`${CH}/pin-notices/${mine!.id}/acknowledge`).set(H)).status).toBe(404);
    expect((await w.b.alex.post(`${CH}/pin-notices/x/acknowledge`).set(H)).status).toBe(400);
    expect((await w.b.secret.post(`${CH}/pin-notices/${mine!.id}/acknowledge`).set(H)).status).toBe(403);
    expect((await w.b.secret.get(`${CH}/pin-notices`)).body.notices).toEqual([]);
    // Mia has not closed hers.
    expect(await notices(w.b.mia)).toHaveLength(1);
  });

  it('refuses to delete a pinned message with the words, and still lets its author edit it', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'keep this');
    expect((await pin(w.b.alex, w.general, id)).status).toBe(201);
    const del = await w.b.ed.delete(`${w.general}/messages/${id}`).set(H);
    expect(del.status).toBe(409);
    expect(del.body).toMatchObject({ ok: false, reason: 'pinned', error: PINNED_WORDS });
    const edit = await w.b.ed.patch(`${w.general}/messages/${id}`).set(H).send({ text: 'keep this, edited' });
    expect(edit.status).toBe(200);
    expect(edit.body.message).toMatchObject({ text: 'keep this, edited', canChange: true, pinned: { byName: 'Alex' } });
    expect((await unpin(w.b.alex, w.general, id)).status).toBe(200);
    expect((await w.b.ed.delete(`${w.general}/messages/${id}`).set(H)).status).toBe(200);
  });

  it.each(['General', 'a group channel'])('refuses a pinned message that waits for approval before its copy is touched, in %s', async (where) => {
    const w = await world();
    const store = w.fleet.chat.core.store;
    const inGeneral = where === 'General';
    const base = inGeneral ? w.general : w.gc;
    // In a group channel an agent is mentioned only once its own person has joined it there.
    if (!inGeneral) expect((await w.b.alex.post(`${w.gc}/agents`).set(H).send({ sessionId: 'sess-alex' })).status).toBeLessThan(300);
    const id = await say(w.b.ed, base, '@review@alex-box please look');
    const copyId = (inGeneral ? await store.public.getMessage('general', id) : await store.groupChannels.getMessage(w.crew.id, id))!.mentions[0]!.copyId;
    expect(copyId).toEqual(expect.any(String));
    expect((await pin(w.b.sam, base, id)).status).toBe(201);
    const del = await w.b.ed.delete(`${base}/messages/${id}`).set(H);
    expect(del.status).toBe(409);
    expect(del.body).toMatchObject({ reason: 'pinned', error: PINNED_WORDS });
    // The copy Alex is asked about is still there and still waiting: a refused delete withdrew nothing.
    const copy = await w.fleet.peers.messages.message(copyId!);
    expect(copy).toMatchObject({ deletedAt: null });
    expect(copy!.state).not.toBe('dropped');
  });

  it('raises a chat signal with no text on a pin and an unpin', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, PRIVATE);
    const stream = watchStream(w);
    expect((await pin(w.b.ed, w.general, id)).status).toBe(201);
    expect(stream.count()).toBe(1);
    expect((await pin(w.b.ed, w.general, id)).status).toBe(200);
    expect(stream.count()).toBe(1);
    expect((await unpin(w.b.ed, w.general, id)).status).toBe(200);
    expect(stream.count()).toBe(2);
    expect(stream.raw()).not.toContain(PRIVATE);
    expect(stream.raw()).not.toContain(id);
  });

  it('keeps a notice for a week and the hourly housekeeping removes it after', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'a short-lived pin');
    await pin(w.b.ed, w.general, id);
    await unpin(w.b.ed, w.general, id);
    const store = w.fleet.chat.core.store.pins;
    expect(await store.noticesOwed(w.alex.person.id, [publicThread], 0)).toHaveLength(1);
    w.tick(PIN_NOTICE_KEEP_MS - 1_000);
    await w.fleet.chat.maintain();
    // A week on, a browser signs in again; the notice is still shown until the week is out.
    const alex = await signedIn(w, 'Alex', w.alex.token);
    expect(await notices(alex)).toHaveLength(1);
    w.tick(2_000);
    expect(await notices(alex)).toEqual([]);
    expect(await store.noticesOwed(w.alex.person.id, [publicThread], 0)).toHaveLength(1);
    await w.fleet.chat.maintain();
    expect(await store.noticesOwed(w.alex.person.id, [publicThread], 0)).toEqual([]);
  });
});

describe('pins in My group, a conversation and a Direct Message (#1036)', () => {
  it('tells no one when a person unpins their own pin in their own group', async () => {
    const w = await world();
    const group = `${CH}/channels/group`;
    const id = await say(w.b.ed, group, 'a note to self');
    expect((await pin(w.b.ed, group, id)).status).toBe(201);
    expect((await pins(w.b.ed, group)).body.items[0].message.text).toBe('a note to self');
    const out = await unpin(w.b.ed, group, id);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ notice: null, told: 0 });
    expect(await notices(w.b.ed)).toEqual([]);
  });

  it('pins in a conversation of people for its members only, refuses a pinned delete, and tells the other members of an unpin', async () => {
    const w = await world();
    const opened = await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }] });
    expect(opened.status).toBeLessThan(300);
    const base = `${CH}/conversations/${opened.body.conversation.id}`;
    const id = await say(w.b.ed, base, PRIVATE);
    expect((await pin(w.b.alex, base, id)).status).toBe(201);
    expect((await w.b.ed.get(`${base}/messages`)).body.messages[0].pinned).toMatchObject({ byName: 'Alex' });
    // Mia is not in it, and an Admin is not let into a conversation of people alone.
    for (const b of [w.b.mia, w.b.root]) expect((await pin(b, base, id)).status).toBe(404);
    expect((await pins(w.b.root, base)).status).toBe(404);
    const del = await w.b.ed.delete(`${base}/messages/${id}`).set(H);
    expect(del.status).toBe(409);
    expect(del.body.reason).toBe('pinned');
    expect((await w.b.ed.patch(`${base}/messages/${id}`).set(H).send({ text: 'changed' })).body.message.pinned).toMatchObject({ byName: 'Alex' });
    expect((await pins(w.b.ed, base)).body.items[0].message.text).toBe('changed');
    expect((await unpin(w.b.alex, base, id)).status).toBe(200);
    expect(await notices(w.b.ed)).toEqual([expect.objectContaining({ severity: 'info', text: 'Alex unpinned a message in your conversation with Alex.' })]);
    expect(await notices(w.b.mia)).toEqual([]);
  });

  it('pins in a Direct Message, refuses a pinned delete, shows it in the Pinned list, and tells no one of its owner\'s own unpin', async () => {
    const w = await world();
    const sent = await w.b.ed.post(`${CH}/dm/me/sess-alex/messages`).set(H).send({ text: PRIVATE });
    expect(sent.status).toBe(202);
    const id = sent.body.message.id as string;
    const base = `${CH}/dm/me/sess-alex`;
    expect((await pin(w.b.ed, base, id)).status).toBe(201);
    expect((await w.b.ed.get(`${base}/messages`)).body.messages[0].pinned).toMatchObject({ byName: 'Ed' });
    const del = await w.b.ed.delete(`${base}/messages/${id}`).set(H);
    expect(del.status).toBe(409);
    expect(del.body).toMatchObject({ reason: 'pinned', error: PINNED_WORDS });
    expect((await pins(w.b.ed, base)).body.items).toEqual([expect.objectContaining({ messageId: id, message: expect.objectContaining({ text: PRIVATE }) })]);
    // A message of another conversation is not found here.
    const general = await say(w.b.ed, w.general, 'not a direct message');
    expect((await pin(w.b.ed, base, general)).status).toBe(404);
    expect((await pin(w.b.mia, base, id)).status).toBe(404);
    const out = await unpin(w.b.ed, base, id);
    expect(out.status).toBe(200);
    expect(out.body.notice).toBeNull();
    expect(await notices(w.b.ed)).toEqual([]);
  });
});
