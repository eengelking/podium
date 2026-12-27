// Pins in Chat (#1036): who may pin and unpin in each audience, the Pinned list and its strip, the refusal to delete a pinned message (an edit still goes), the notices of a pin removed
// (a warning naming the Admin for the person whose pin an Admin removed, in the console and in their reporter sessions; information for everyone else in a shared place; nothing for a person's
// own unpin in a place of their own), the acknowledgement, the live signal with no text, the Admin log, and the housekeeping that ends the notices.
import { describe, it, expect, afterEach, vi } from 'vitest';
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
import { publicThread, type ChatViewer } from './chatTypes.js';
import { PIN_NOTICE_KEEP_MS, type PinPlace } from './chatPins.js';
import { memoryText } from './pinMemories.js';
import { BrainRequests } from './brainRequests.js';
import { Refused } from './brainMemoryRoutes.js';
import { BrainError } from '../storage/brainRows.js';
import { pinNoticeText } from './chat.js';

const SECRET = 'admin-secret-for-the-pin-tests';
const H = { 'X-Podium-Respond': '1' };
const CH = '/api/fleet/respond/chat';
const PRIVATE = 'the private words of the crew';
const closers: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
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
  const logs: string[] = [];
  const logger = createLogger({ format: 'json', level: 'debug', write: (line) => void logs.push(line) });
  const app = express();
  app.use('/api/fleet', createFleetRouter(fleet, { ...standIn(app, storage), token: SECRET, people, reporters: storage.reporters, lockout, respondBridge, logger }));
  app.use('/api/admin', createAdminRouter({ secret: SECRET, storage, people, reporters: storage.reporters, peers: fleet.peers, chat: fleet.chat.settings, features: fleet.features, lockout, respondBridge, now, log: () => {} }));
  await fleet.init();
  closers.push(() => fleet.close());
  await fleet.features.setFeature(PEER_MESSAGING, true);
  await fleet.features.setFeature(RESPOND, true);
  await fleet.features.setFeature(ACTIVITY_FEED, true);
  return { app, fleet, people, storage, logs, tick: (ms: number) => (clock += ms), now };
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

const pin = (b: B, base: string, id: string, body: Record<string, unknown> = { memory: 'me' }) => b.put(`${base}/messages/${id}/pin`).set(H).send(body);
const unpin = (b: B, base: string, id: string, body: Record<string, unknown> = {}) => b.delete(`${base}/messages/${id}/pin`).set(H).send(body);
const pins = (b: B, base: string, q = '') => b.get(`${base}/pins${q}`);
const strip = (b: B, base: string, q = '') => b.get(`${base}/pins/strip${q}`);
const say = async (b: B, base: string, text: string): Promise<string> => {
  const res = await b.post(`${base}/messages`).set(H).send({ text });
  expect(res.status).toBeLessThan(300);
  return res.body.message.id as string;
};
type NoticeView = { id: number; kind: string; thread: string; messageId: string; where: string; byName: string; byAdmin: boolean; yours: boolean; severity: string; text: string; at: number };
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
    expect((await gcItem(w.b.ed, w, id)).pinned).toEqual({ byId: w.sam.person.id, byName: 'Sam', at: w.now(), memory: 'memory', project: null, people: null });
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
    expect(secret.body.code).toBe('needs-person');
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
    expect(out.body).toMatchObject({ ok: false, code: 'not-found' });
    expect((await pin(w.b.ed, w.gc, 'x'.repeat(65))).status).toBe(404);
    const gone = await say(w.b.ed, w.gc, 'soon gone');
    expect((await w.b.ed.delete(`${w.gc}/messages/${gone}`).set(H)).status).toBe(200);
    const dead = await pin(w.b.alex, w.gc, gone);
    expect(dead.status).toBe(409);
    expect(dead.body.code).toBe('message-deleted');
    expect(await w.fleet.chat.core.store.pins.get(elsewhere)).toBeNull();
  });

  it('lets the pinner unpin, refuses another person, and tells every other member once', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.gc, PRIVATE);
    expect((await pin(w.b.sam, w.gc, id)).status).toBe(201);
    const theirs = await unpin(w.b.alex, w.gc, id);
    expect(theirs.status).toBe(403);
    expect(theirs.body.code).toBe('not-yours');
    const out = await unpin(w.b.sam, w.gc, id);
    expect(out.status).toBe(200);
    expect(out.body).toMatchObject({ ok: true, notice: expect.any(Number), told: 0 });
    expect((await gcItem(w.b.ed, w, id)).pinned).toBeNull();
    expect((await unpin(w.b.sam, w.gc, id)).body.code).toBe('not-pinned');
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
      expect(res.body).toMatchObject({ ok: false, code: 'not-found', error: 'There is no such notice.' });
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
      expect(res.body.code).toBe('not-reading');
      expect(JSON.stringify(res.body)).not.toContain(PRIVATE);
    }
    expect((await pin(w.b.root, w.gc, id)).body.code).toBe('not-a-member');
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
    expect((await pin(w.b.root, w.gc, id)).body.code).toBe('not-a-member');
  });

  it('keeps an Admin\'s read live and on record when they read its pins, and sends no chat signal for it (#1616, #1639)', async () => {
    const w = await world();
    const mine = `${CH}/channels/group`;
    await say(w.b.ed, mine, 'a note in my group');
    const thread = (await w.b.ed.get(CH)).body.channels.find((c: { id: string }) => c.id === 'group').thread as string;
    const until = async (t: string) => ((await w.fleet.chat.adminReads.liveFor([t])).get(t) ?? []).map((r) => r.until);
    // The read that opens each place, which tells its people: a person's My group, and a group channel after the warning.
    const places = [
      { base: mine, q: '?owner=Ed', t: thread, open: () => w.b.root.get(`${mine}/messages?owner=Ed`) },
      { base: w.gc, q: '', t: `gch:${w.crew.id}`, open: () => w.b.root.post(`${w.gc}/read`).set(H).send({ confirm: true }) },
    ];
    for (const { base, q, t, open } of places) {
      expect((await open()).status).toBe(200);
      const [before] = await until(t);
      w.tick(1_000);
      const stream = watchStream(w);
      expect((await strip(w.b.root, base, q)).status).toBe(200);
      expect((await pins(w.b.root, base, q)).status).toBe(200);
      // The console reads the strip and the messages again on every `chat` signal, so a signal here would make it read, and signal, without end.
      expect(stream.count()).toBe(0);
      expect(await until(t)).toEqual([before! + 1_000]);
    }
  });

  it('lets an Admin remove a pin only inside a live read, tells the pinner as a warning naming the Admin in the console and in the reporter reply, tells the others, and logs it with no text', async () => {
    const w = await world();
    const id = await say(w.b.alex, w.gc, PRIVATE);
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    const early = await unpin(w.b.root, w.gc, id);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('not-reading');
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
    // The pin made a memory (#1515), so the callout says the memory stays.
    expect(callouts).toContain(`Root (an Admin) removed your pin of a message in the group channel crew. The message is no longer pinned. Your memory stays active.`);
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
    expect(out.body.code).toBe('not-pinned');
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
    expect(del.body).toMatchObject({ ok: false, code: 'pinned', error: PINNED_WORDS });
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
    expect(del.body).toMatchObject({ code: 'pinned', error: PINNED_WORDS });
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
    // Nor are they told what its pin holds (#1647).
    for (const b of [w.b.mia, w.b.root]) expect((await b.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ ok: false, code: 'not-pinned' });
    const del = await w.b.ed.delete(`${base}/messages/${id}`).set(H);
    expect(del.status).toBe(409);
    expect(del.body.code).toBe('pinned');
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
    expect(del.body).toMatchObject({ code: 'pinned', error: PINNED_WORDS });
    expect((await pins(w.b.ed, base)).body.items).toEqual([expect.objectContaining({ messageId: id, message: expect.objectContaining({ text: PRIVATE }) })]);
    // A message of another conversation is not found here.
    const general = await say(w.b.ed, w.general, 'not a direct message');
    expect((await pin(w.b.ed, base, general)).status).toBe(404);
    expect((await pin(w.b.mia, base, id)).status).toBe(404);
    // An Admin who is not reading the Direct Message is not told what its pin holds (#1647).
    expect((await w.b.root.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ ok: false, code: 'not-pinned' });
    const out = await unpin(w.b.ed, base, id);
    expect(out.status).toBe(200);
    expect(out.body.notice).toBeNull();
    expect(await notices(w.b.ed)).toEqual([]);
  });
});

// A pin makes a memory (#1515, SPEC 13.2 and 13.3).
const BRAIN = '/api/fleet/respond/brain';
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
type MemoryRow = { id: string; name: string; description: string; state: string; kind: string; source: { messageId: string; thread: string; removedAt: number | null } | null; heldByPin: boolean; shared: boolean; sourceWhere?: string };
const memories = async (b: B, q = ''): Promise<MemoryRow[]> => (await b.get(`${BRAIN}/memories${q}`)).body.rows as MemoryRow[];
const fromPin = async (b: B, messageId: string) => (await memories(b)).find((m) => m.source?.messageId === messageId);
/** The project `shop` of the crew, with Sam its maintainer. */
async function shopOf(w: W) {
  const shop = await w.storage.projects.create('shop', w.now());
  await w.storage.projects.assignGroup(shop.id, w.crew.id, w.now());
  await w.storage.projects.appoint(shop.id, w.sam.person.id, w.now());
  return shop;
}

describe('memoryText and the words of a pin notice (#1515)', () => {
  it('names a memory by its first line, describes it by its start, and keeps the whole text as its body', () => {
    const long = `${'a'.repeat(130)}\nsecond line`;
    expect(memoryText(long)).toEqual({ name: 'a'.repeat(120), description: `${'a'.repeat(130)} second line`.slice(0, 300), body: long });
    expect(memoryText('\n\n  first  \nnext')).toMatchObject({ name: 'first', body: 'first  \nnext' });
  });

  it('says what happened to a pin, by its kind, with names and never a message', () => {
    expect(pinNoticeText('removed', true, 'Root (an Admin)', 'General')).toBe('Root (an Admin) removed your pin of a message in General.');
    expect(pinNoticeText('removed', false, 'Sam', 'General')).toBe('Sam unpinned a message in General.');
    expect(pinNoticeText('released', true, 'Podium', 'the channel ops')).toContain('removed with its conversation');
    expect(pinNoticeText('request-ended', true, 'Podium', 'General')).toContain('ended without one');
    expect(pinNoticeText('assigned', true, 'Root (an Admin)', 'General')).toContain('Root (an Admin) gave you the pins');
    expect(pinNoticeText('assigned', false, 'Root (an Admin)', 'General', 'Sam')).toBe('Root (an Admin) gave the pins of a person who left, with their memories, to Sam.');
    expect(pinNoticeText('assigned', false, 'Root (an Admin)', 'General')).toContain('to another person.');
  });
});

describe('a pin makes a memory (#1515)', () => {
  it('makes the memory with the Brain switch off too, which is what the pin\'s words say (#1759)', async () => {
    const w = await world();
    expect((await w.b.ed.get('/api/fleet/state')).body.features.brain).toBe(false);
    const group = `${CH}/channels/group`;
    const id = await say(w.b.ed, group, 'Deploy from the release branch.');
    expect((await pin(w.b.ed, group, id, {})).status).toBe(201);
    expect(await fromPin(w.b.ed, id)).toMatchObject({ kind: 'personal', state: 'active', heldByPin: true });
  });

  it('makes a personal memory of a pin in My group, holds it against the trash, and an unpin of a memory with nothing more trashes it', async () => {
    const w = await world();
    const group = `${CH}/channels/group`;
    const id = await say(w.b.ed, group, 'Deploy from the release branch\nand never on a Friday.');
    expect((await pin(w.b.ed, group, id, {})).status).toBe(201);
    const m = (await fromPin(w.b.ed, id))!;
    expect(m).toMatchObject({ kind: 'personal', name: 'Deploy from the release branch', description: 'Deploy from the release branch and never on a Friday.', state: 'active', heldByPin: true, shared: false, sourceWhere: expect.any(String) });
    expect((await w.fleet.chat.pins.records.get(id))?.memoryId).toBe(m.id);
    // My memories cannot delete it while the pin holds it.
    const version = (await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory.version as string;
    expect((await w.b.ed.delete(`${BRAIN}/memories/${m.id}?version=${version}`).set(H)).body).toMatchObject({ code: 'pinned' });
    // The pinner sees what the pin holds, counts only; another person finds no pin.
    expect((await w.b.ed.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ ok: true, holds: 'personal', related: false, counts: { versions: 1, resources: 0, links: 0, references: 0 } });
    expect((await w.b.alex.get(`${CH}/pins/${id}/memory`)).status).toBe(404);
    const out = await unpin(w.b.ed, group, id);
    expect(out.body).toMatchObject({ ok: true, memory: 'deleted' });
    expect((await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory).toMatchObject({ state: 'trashed', heldByPin: false });
  });

  it('asks the pinner to choose when the memory holds more than the message, and keeps it on Keep', async () => {
    const w = await world();
    const group = `${CH}/channels/group`;
    const id = await say(w.b.ed, group, 'Use tabs in the shop repo.');
    await pin(w.b.ed, group, id);
    const m = (await fromPin(w.b.ed, id))!;
    const open = (await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory;
    expect((await w.b.ed.put(`${BRAIN}/memories/${m.id}`).set(H).send({ version: open.version, body: 'Use tabs in the shop repo, width 4.' })).status).toBe(200);
    expect((await w.b.ed.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ related: true, counts: { versions: 2 } });
    expect((await unpin(w.b.ed, group, id)).body).toMatchObject({ code: 'choose-memory' });
    expect((await w.fleet.chat.pins.records.get(id))).not.toBeNull();
    expect((await unpin(w.b.ed, group, id, { memory: 'ask' })).body).toMatchObject({ code: 'bad-choice' });
    expect((await unpin(w.b.ed, group, id, { memory: 'nonsense' })).body).toMatchObject({ code: 'bad-choice' });
    expect((await unpin(w.b.ed, group, id, { memory: 'keep' })).body).toMatchObject({ ok: true, memory: 'kept' });
    expect((await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory).toMatchObject({ state: 'active', heldByPin: false, source: { messageId: id } });
  });

  it('refuses a pin of a message that looks like it holds a secret, naming the pattern and making nothing, though Chat redacts one before it is stored', async () => {
    const w = await world();
    const ed: ChatViewer = { name: 'Ed', actor: 'Ed', admin: false, personId: w.ed.person.id };
    const place = { kind: 'own', thread: `group:${w.ed.person.id}` } as unknown as PinPlace<unknown>;
    const out = await w.fleet.chat.pins.memoryService!.made(ed, place, 'm-1', { deleted: false, text: `the key is ${KEY}`, authorSession: null, threadOf: null }, {});
    expect(out).toMatchObject({ ok: false, status: 422, code: 'secret-found' });
    expect(JSON.stringify(out)).not.toContain(KEY);
    expect(await w.fleet.chat.pins.memoryService!.made(ed, place, 'm-2', { deleted: false, text: '  \n ', authorSession: null, threadOf: null }, {})).toMatchObject({ code: 'empty' });
    expect(await memories(w.b.ed)).toEqual([]);
  });

  it('asks for a project in a channel, sends the request to its maintainers, and holds the memory once it is approved', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const id = await say(w.b.ed, w.general, 'The shop deploys from main.');
    expect((await pin(w.b.ed, w.general, id, {})).body).toMatchObject({ code: 'choose-project' });
    expect((await pin(w.b.ed, w.general, id, { memory: 'shop' })).body).toMatchObject({ code: 'choose-project' });
    // A project the brain refuses (here, none by that id) is the brain's refusal, and nothing is pinned.
    const none = await pin(w.b.ed, w.general, id, { memory: 9999 });
    expect(none.body).toMatchObject({ ok: false, code: expect.any(String) });
    expect(none.status).toBeGreaterThanOrEqual(400);
    expect(await w.fleet.chat.pins.records.get(id)).toBeNull();
    expect((await w.b.secret.get(`${CH}/pins/${id}/memory`)).status).toBe(403);
    expect((await pin(w.b.ed, w.general, id, { memory: shop.id })).status).toBe(201);
    const held = (await w.fleet.chat.pins.records.get(id))!;
    expect(held).toMatchObject({ memoryId: null, requestId: expect.any(String) });
    // The chip names the project, which is not private content (13.3), on the strip and on the message's marker.
    expect((await strip(w.b.ed, w.general)).body.items[0]).toMatchObject({ memory: 'request', project: 'shop' });
    expect((await w.b.alex.get(`${w.general}/messages`)).body.messages.find((x: { id: string }) => x.id === id).pinned).toMatchObject({ memory: 'request', project: 'shop' });
    expect((await w.b.ed.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ holds: 'request', project: 'shop', maintainer: false });
    expect((await w.b.sam.post(`${BRAIN}/requests/${held.requestId}/decide`).set(H).send({ outcome: 'approve' })).status).toBe(200);
    const now = (await w.fleet.chat.pins.records.get(id))!;
    expect(now).toMatchObject({ requestId: null, memoryId: expect.any(String) });
    expect((await strip(w.b.ed, w.general)).body.items[0]).toMatchObject({ memory: 'memory', project: 'shop' });
    expect((await w.b.ed.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ holds: 'project', project: 'shop', maintainer: false });
    // Ed does not maintain shop: he keeps it, or asks for its removal; Delete is the maintainers'.
    expect((await unpin(w.b.ed, w.general, id, { memory: 'delete' })).body).toMatchObject({ code: 'not-a-maintainer' });
    expect((await unpin(w.b.ed, w.general, id, { memory: 'ask' })).body).toMatchObject({ ok: true, memory: 'asked' });
    expect((await w.b.ed.get(`${BRAIN}/memories/${now.memoryId}`)).body.memory).toMatchObject({ state: 'active', heldByPin: false });
  });

  it('lets a maintainer delete the project memory a pin made, and Just me makes a personal one', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const id = await say(w.b.ed, w.general, 'Releases are tagged by Sam.');
    expect((await pin(w.b.sam, w.general, id, { memory: shop.id })).status).toBe(201);
    const memoryId = (await w.fleet.chat.pins.records.get(id))!.memoryId;
    // A maintainer's own request is applied at once.
    expect(memoryId).toEqual(expect.any(String));
    expect((await w.b.sam.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ holds: 'project', maintainer: true });
    expect((await unpin(w.b.sam, w.general, id, { memory: 'delete' })).body).toMatchObject({ ok: true, memory: 'deleted' });
    // A trashed project memory is in its project's trash: its maintainer opens it there (#1672), and a person who does not maintain the project does not find it.
    expect((await w.b.sam.get(`${BRAIN}/memories/${memoryId}`)).body.memory).toMatchObject({ state: 'trashed', kind: 'project' });
    expect((await w.b.ed.get(`${BRAIN}/memories/${memoryId}`)).status).toBe(404);
    const mine = await say(w.b.ed, w.general, 'A note for me.');
    expect((await pin(w.b.ed, w.general, mine, { memory: 'me' })).status).toBe(201);
    expect(await fromPin(w.b.ed, mine)).toMatchObject({ kind: 'personal', heldByPin: true });
    expect((await strip(w.b.ed, w.general)).body.items[0]).toMatchObject({ messageId: mine, memory: 'memory', project: null, people: null });
  });

  it('releases the pin and tells the pinner when the request is rejected, and withdraws the request on the pinner\'s own unpin', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const id = await say(w.b.ed, w.general, 'We use pnpm.');
    await pin(w.b.ed, w.general, id, { memory: shop.id });
    const requestId = (await w.fleet.chat.pins.records.get(id))!.requestId;
    expect((await w.b.sam.post(`${BRAIN}/requests/${requestId}/decide`).set(H).send({ outcome: 'reject', reason: 'We moved to npm last month.' })).status).toBe(200);
    expect(await w.fleet.chat.pins.records.get(id)).toBeNull();
    expect(await notices(w.b.ed)).toEqual([expect.objectContaining({ kind: 'request-ended', yours: true, severity: 'info' })]);
    const again = await say(w.b.ed, w.general, 'We use npm.');
    await pin(w.b.ed, w.general, again, { memory: shop.id });
    const second = (await w.fleet.chat.pins.records.get(again))!.requestId;
    expect((await unpin(w.b.ed, w.general, again)).body).toMatchObject({ ok: true, memory: 'withdrawn' });
    expect((await w.b.ed.get(`${BRAIN}/requests/${second}`)).body.request).toMatchObject({ state: 'withdrawn' });
  });

  it('shares a pin in a conversation with another person: its members read the memory in the console, only the pinner changes it', async () => {
    const w = await world();
    const opened = await w.b.ed.post(`${CH}/conversations`).set(H).send({ members: [{ kind: 'person', name: 'Alex' }] });
    const base = `${CH}/conversations/${opened.body.conversation.id}`;
    const id = await say(w.b.ed, base, 'The staging box is slow on Mondays.');
    expect((await pin(w.b.ed, base, id)).status).toBe(201);
    const m = (await fromPin(w.b.ed, id))!;
    expect(m).toMatchObject({ shared: true, heldByPin: true });
    expect((await w.b.ed.get(`${base}/messages`)).body.messages.find((x: { id: string }) => x.id === id).pinned).toMatchObject({ memory: 'shared' , people: 2 });
    expect((await strip(w.b.alex, base)).body.items[0]).toMatchObject({ memory: 'shared', people: 2 });
    const read = await w.b.alex.get(`${BRAIN}/memories/${m.id}`);
    expect(read.status).toBe(200);
    // A member of the conversation reads where it came from and who pinned it, for the Source panel.
    expect(read.body.memory).toMatchObject({ mine: false, shared: true, sourceWhere: 'your conversation with Ed', pinnedBy: { id: w.ed.person.id, name: 'Ed', at: w.now() }, source: { messageId: id, thread: expect.stringMatching(/^convo:/) } });
    expect((await w.b.alex.put(`${BRAIN}/memories/${m.id}`).set(H).send({ version: read.body.memory.version, body: 'x' })).body).toMatchObject({ code: 'not-yours' });
    expect((await w.b.mia.get(`${BRAIN}/memories/${m.id}`)).status).toBe(404);
    // The unpin ends the share.
    expect((await unpin(w.b.ed, base, id, { memory: 'keep' })).body).toMatchObject({ memory: 'kept' });
    expect((await w.b.alex.get(`${BRAIN}/memories/${m.id}`)).status).toBe(404);
  });

  it('tells a reader of the memory who does not read its conversation only that it came from a pin, never where, by whom or the way to it (#1647)', async () => {
    const w = await world();
    const shop = await shopOf(w);
    // Mia is a member of shop through another group, and not in the crew's channel.
    const ops = await w.people.createGroup('ops');
    await w.people.addToGroup(w.mia.person.id, ops.id);
    await w.storage.projects.assignGroup(shop.id, ops.id, w.now());
    const id = await say(w.b.sam, w.gc, 'Tag releases from main only.');
    expect((await pin(w.b.sam, w.gc, id, { memory: shop.id })).status).toBe(201);
    const memoryId = (await w.fleet.chat.pins.records.get(id))!.memoryId!;
    const sam = (await w.b.sam.get(`${BRAIN}/memories/${memoryId}`)).body.memory;
    expect(sam).toMatchObject({ heldByPin: true, sourceWhere: 'the group channel crew', pinnedBy: { name: 'Sam' }, source: { messageId: id, thread: `gch:${w.crew.id}` } });
    const mia = (await w.b.mia.get(`${BRAIN}/memories/${memoryId}`)).body.memory;
    expect(mia).toMatchObject({ heldByPin: true, shared: false, source: { removedAt: null } });
    expect(mia.source).toEqual({ removedAt: null });
    expect(mia).not.toHaveProperty('sourceWhere');
    expect(mia).not.toHaveProperty('pinnedBy');
    // The list says the same.
    const row = (await memories(w.b.mia, `?project=${shop.id}`)).find((r) => r.id === memoryId)!;
    expect(row.source).toEqual({ removedAt: null });
    expect(row).not.toHaveProperty('sourceWhere');
    expect((await memories(w.b.sam, `?project=${shop.id}`)).find((r) => r.id === memoryId)).toMatchObject({ sourceWhere: 'the group channel crew' });
  });

  it('releases a pin whose channel was removed: the memory stays marked chat removed, and the pinner is told', async () => {
    const w = await world();
    expect((await w.b.ed.post(`${CH}/channels`).set(H).send({ name: 'ops' })).status).toBe(201);
    const ops = `${CH}/channels/ops`;
    const id = await say(w.b.ed, ops, 'Restart the queue at noon.');
    await pin(w.b.ed, ops, id, { memory: 'me' });
    const m = (await fromPin(w.b.ed, id))!;
    expect((await w.b.root.delete(ops).set(H).send({})).status).toBe(200);
    expect(await w.fleet.chat.pins.memoryService!.drainReleases()).toBe(1);
    expect(await w.fleet.chat.pins.memoryService!.drainReleases()).toBe(0);
    expect((await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory).toMatchObject({ state: 'active', heldByPin: false, source: { removedAt: expect.any(Number) } });
    expect((await notices(w.b.ed)).map((n) => n.kind)).toContain('released');
  });

  it('lets an Admin unpin another person\'s pin, which removes only the pin and keeps the memory active', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'Lunch is at one.');
    await pin(w.b.ed, w.general, id, { memory: 'me' });
    const m = (await fromPin(w.b.ed, id))!;
    expect((await w.b.root.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ holds: 'personal', counts: null });
    expect((await unpin(w.b.root, w.general, id, { memory: 'delete' })).body).toMatchObject({ ok: true, memory: 'pin-only' });
    expect((await w.b.ed.get(`${BRAIN}/memories/${m.id}`)).body.memory).toMatchObject({ state: 'active', heldByPin: false });
  });

  it('lists a deleted person\'s pins for an Admin, counts only, and gives them and their memories to another person', async () => {
    const w = await world();
    // In General, whose messages stay when their author goes: a deleted person's own group and Direct Messages go with them, and so do their pins, which release their memories.
    const id = await say(w.b.ed, w.general, 'Back up the shop database weekly.');
    await pin(w.b.ed, w.general, id, { memory: 'me' });
    const m = (await fromPin(w.b.ed, id))!;
    await w.people.deleteMany([w.ed.person.id], w.now(), { name: 'Root', id: w.root.person.id });
    // The pinned memory stays until an Admin gives it away or unpins it.
    await w.storage.brain.purgePerson(w.ed.person.id, w.now());
    expect((await w.b.alex.get(`${CH}/admin/pins/departed`)).status).toBe(403);
    const listed = await w.b.root.get(`${CH}/admin/pins/departed`);
    expect(listed.body).toEqual({ ok: true, people: [{ personId: w.ed.person.id, name: 'Ed', why: 'deleted', pins: 1, memories: 1, places: [{ name: 'General', kind: 'public' }], elsewhere: 0 }] });
    // The admin secret reads no conversation, so it is told how many places and none by name.
    expect((await w.b.secret.get(`${CH}/admin/pins/departed`)).body.people).toEqual([expect.objectContaining({ places: [], elsewhere: 1 })]);
    expect(JSON.stringify(listed.body)).not.toContain('Back up');
    for (const bad of [{}, { from: w.ed.person.id, to: w.ed.person.id }, { from: 'x', to: 1 }]) expect((await w.b.root.post(`${CH}/admin/pins/assign`).set(H).send(bad)).status).toBe(400);
    expect((await w.b.root.post(`${CH}/admin/pins/assign`).set(H).send({ from: w.ed.person.id, to: 9999 })).status).toBe(404);
    expect((await w.b.root.post(`${CH}/admin/pins/assign`).set(H).send({ from: w.alex.person.id, to: w.sam.person.id })).status).toBe(404);
    const out = await w.b.root.post(`${CH}/admin/pins/assign`).set(H).send({ from: w.ed.person.id, to: w.sam.person.id });
    expect(out.body).toEqual({ ok: true, pins: 1, memories: 1 });
    expect((await w.fleet.chat.pins.records.get(id))).toMatchObject({ pinnedById: w.sam.person.id });
    expect((await w.b.sam.get(`${BRAIN}/memories/${m.id}`)).body.memory).toMatchObject({ mine: true, heldByPin: true });
    expect((await notices(w.b.sam)).map((n) => n.kind)).toContain('assigned');
    const row = (await logRows(w)).find((r) => r.kind === 'pins_assigned')!;
    expect(row.detail).toContain('1 pin and 1 memory of Ed to Sam');
    expect((await w.b.root.get(`${CH}/admin/pins/departed`)).body.people).toEqual([]);
  });

  it('lists a person who can no longer read where they pinned, searches everyone for who may take the pins, and tells every Admin and the person given them', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    // Kay is an Admin who is in no group: told of the assignment, but not where the pins are.
    const kay = await w.people.createPerson('Kay', admins.id);
    const kayB = await signedIn(w, 'Kay', kay.token);
    await w.people.addToGroup(w.alex.person.id, admins.id);
    // Sam reports too, so his reporter session shows what he is owed.
    const samReports = () => request(w.app).post('/api/fleet/report').set('X-Podium-Token', w.sam.token).send(report('Sam', 'sess-sam', 'ops', { name: 'sam-box', id: 'samsamsam001' }));
    expect((await samReports()).status).toBe(200);
    const id = await say(w.b.ed, w.gc, 'The crew deploys on Tuesdays.');
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    await w.people.removeFromGroup(w.ed.person.id, w.crew.id);
    const ed = w.ed.person.id;
    // Where the pins are is the conversation's (#1647): Root, outside the crew's channel, is told there is one place; Alex, an Admin in it, is told its name.
    expect((await w.b.root.get(`${CH}/admin/pins/departed`)).body.people).toEqual([{ personId: ed, name: 'Ed', why: 'left', pins: 1, memories: 1, places: [], elsewhere: 1 }]);
    expect((await w.b.alex.get(`${CH}/admin/pins/departed`)).body.people).toEqual([expect.objectContaining({ places: [{ name: 'crew', kind: 'group' }], elsewhere: 0 })]);
    // Who may take them: everyone matching, not a page of people; one who cannot read the group channel is listed, off.
    const rec = `${CH}/admin/pins/departed/${ed}/recipients`;
    const all = await w.b.root.get(`${rec}?q=`);
    expect(all.status).toBe(200);
    expect(all.body.rows).toEqual(expect.arrayContaining([{ id: w.sam.person.id, name: 'Sam', canRead: true, cannot: [], cannotElsewhere: 0 }, { id: w.mia.person.id, name: 'Mia', canRead: false, cannot: [], cannotElsewhere: 1 }]));
    expect((await w.b.alex.get(`${rec}?q=Mia`)).body.rows).toEqual([{ id: w.mia.person.id, name: 'Mia', canRead: false, cannot: ['crew'], cannotElsewhere: 0 }]);
    expect(all.body.rows.map((r: { id: number }) => r.id)).not.toContain(ed);
    expect((await w.b.root.get(`${rec}?q=Mia`)).body.rows).toEqual([{ id: w.mia.person.id, name: 'Mia', canRead: false, cannot: [], cannotElsewhere: 1 }]);
    expect((await w.b.mia.get(rec)).status).toBe(403);
    expect((await w.b.root.get(`${CH}/admin/pins/departed/x/recipients`)).status).toBe(400);
    expect((await w.b.root.get(`${CH}/admin/pins/departed/${w.sam.person.id}/recipients`)).status).toBe(404);
    const assign = (to: number) => w.b.root.post(`${CH}/admin/pins/assign`).set(H).send({ from: ed, to });
    expect((await assign(w.mia.person.id)).body).toMatchObject({ code: 'cannot-read' });
    await w.people.revoke(w.mia.person.id);
    expect((await assign(w.mia.person.id)).body).toMatchObject({ code: 'revoked' });
    expect((await w.b.root.get(`${rec}?q=Mia`)).body.rows).toEqual([]);
    expect((await assign(w.sam.person.id)).body).toEqual({ ok: true, pins: 1, memories: 1 });
    // The person given them, in the console and in podium-reporter.
    expect(await notices(w.b.sam)).toEqual([expect.objectContaining({ kind: 'assigned', yours: true, text: 'Root (an Admin) gave you the pins of a person who left, with their memories. They are in My memories.' })]);
    expect(await noticeTexts(samReports())).toContain('Root (an Admin) gave you 1 pin of Ed, who left, and their memories. They are in My memories.');
    // Every other Admin, the same two ways; the Admin who did it is not told of their own act.
    expect(await notices(w.b.alex)).toEqual([expect.objectContaining({ kind: 'assigned', yours: false, text: 'Root (an Admin) gave the pins of a person who left, with their memories, to Sam.' })]);
    expect(await noticeTexts(w.sessions.alex())).toContain('Root (an Admin) gave 1 pin of Ed, who left, and their memories to Sam.');
    expect(await notices(w.b.alex)).toEqual([expect.objectContaining({ thread: `gch:${w.crew.id}`, messageId: id })]);
    expect(await notices(kayB)).toEqual([expect.objectContaining({ kind: 'assigned', yours: false, thread: '', messageId: '', where: '', text: 'Root (an Admin) gave the pins of a person who left, with their memories, to Sam.' })]);
    expect((await notices(w.b.root)).filter((n) => n.kind === 'assigned')).toEqual([]);
    expect((await w.fleet.chat.pins.records.get(id))).toMatchObject({ pinnedById: w.sam.person.id });
  });

  it('assigns the pins when the Admin log cannot be written, and the failure is logged instead', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'Rotate the keys monthly.');
    await pin(w.b.ed, w.general, id, { memory: 'me' });
    await w.people.deleteMany([w.ed.person.id], w.now(), { name: 'Root', id: w.root.person.id });
    const log = vi.spyOn(w.fleet.storage.people, 'log').mockRejectedValueOnce(new Error('the log is full'));
    const out = await w.b.root.post(`${CH}/admin/pins/assign`).set(H).send({ from: w.ed.person.id, to: w.sam.person.id });
    expect(out.body).toEqual({ ok: true, pins: 1, memories: 1 });
    expect(log).toHaveBeenCalled();
  });

  it('takes the pin away when the request it waits on was decided by another hand between the look and the unpin', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const id = await say(w.b.ed, w.general, 'Builds run on the big runner.');
    await pin(w.b.ed, w.general, id, { memory: shop.id });
    const withdraw = vi.spyOn(BrainRequests.prototype, 'withdraw').mockRejectedValueOnce(new Refused(409, 'decided', 'This request was decided already.'));
    expect((await unpin(w.b.ed, w.general, id)).body).toMatchObject({ ok: true, memory: 'pin-only' });
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(await w.fleet.chat.pins.records.get(id)).toBeNull();
    // Anything else is the server's own failure, and is not taken for a decision.
    const again = await say(w.b.ed, w.general, 'Builds run on the small runner.');
    await pin(w.b.ed, w.general, again, { memory: shop.id });
    vi.spyOn(BrainRequests.prototype, 'withdraw').mockRejectedValueOnce(new Error('the disk is gone'));
    expect((await unpin(w.b.ed, w.general, again)).status).toBe(500);
  });

  it('answers what a pin holds to its pinner and an Admin who reads the conversation, gives nothing to an Admin outside it, and notes the read of an Admin inside a live read (#1647)', async () => {
    const w = await world();
    const admins = (await w.people.allGroups()).find((g) => g.builtIn)!;
    await w.people.addToGroup(w.alex.person.id, admins.id);
    const id = await say(w.b.ed, w.gc, 'The crew deploys on Tuesdays.');
    expect((await pin(w.b.ed, w.gc, id)).status).toBe(201);
    const info = (b: B) => b.get(`${CH}/pins/${id}/memory`);
    // The pinner, and an Admin who is a member of the group channel: answered, and the member Admin's read tells no one.
    expect((await info(w.b.ed)).body).toMatchObject({ ok: true, holds: 'personal', pinnedBy: { id: w.ed.person.id, name: 'Ed' } });
    expect((await info(w.b.alex)).body).toMatchObject({ ok: true, holds: 'personal', pinnedBy: { id: w.ed.person.id, name: 'Ed' } });
    expect((await w.fleet.chat.adminReads.liveFor([`gch:${w.crew.id}`])).get(`gch:${w.crew.id}`) ?? []).toEqual([]);
    // Someone who is not an Admin and did not pin it, and an Admin outside the conversation: nothing, not even that it is pinned.
    for (const b of [w.b.sam, w.b.mia, w.b.root]) {
      const res = await info(b);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ ok: false, error: expect.any(String), code: 'not-pinned' });
    }
    expect(await noticeTexts(w.sessions.ed())).toEqual([]);
    // Inside the live read the warning began (which told the members), the Admin is answered and the read is noted again, so it stays live and on record.
    expect((await w.b.root.post(`${w.gc}/read`).set(H).send({ confirm: true })).status).toBe(200);
    w.tick(20_000);
    const liveRead = async () => ((await w.fleet.chat.adminReads.liveFor([`gch:${w.crew.id}`])).get(`gch:${w.crew.id}`) ?? []).map((r) => ({ admin: r.admin, until: r.until }));
    const before = await liveRead();
    expect((await info(w.b.root)).body).toMatchObject({ ok: true, holds: 'personal', counts: null });
    const after = await liveRead();
    expect(after).toEqual([{ admin: 'Root', until: expect.any(Number) }]);
    expect(after[0]!.until).toBeGreaterThan(before[0]!.until);
    expect((await noticeTexts(w.sessions.ed())).some((t) => t.includes('Root'))).toBe(true);
  });

  it('gives an Admin outside another person\'s My group nothing about a pin in it, and answers inside a live read', async () => {
    const w = await world();
    const mine = `${CH}/channels/group`;
    const id = await say(w.b.ed, mine, 'A note for my group.');
    expect((await pin(w.b.ed, mine, id)).status).toBe(201);
    expect((await w.b.root.get(`${CH}/pins/${id}/memory`)).status).toBe(404);
    expect((await w.b.root.get(`${mine}/messages?owner=Ed`)).status).toBe(200);
    expect((await w.b.root.get(`${CH}/pins/${id}/memory`)).body).toMatchObject({ ok: true, holds: 'personal' });
  });

  it('takes back the memory made for a pin that cannot be stored, and the failure is the server\'s', async () => {
    const w = await world();
    const id = await say(w.b.ed, w.general, 'Keep the runbook short.');
    vi.spyOn(w.fleet.chat.pins.records, 'pin').mockRejectedValueOnce(new Error('the disk is gone'));
    expect((await pin(w.b.ed, w.general, id, { memory: 'me' })).status).toBe(500);
    expect(await w.fleet.chat.pins.records.get(id)).toBeNull();
    expect(await fromPin(w.b.ed, id)).toBeUndefined();
    // The same pin works once the store does, and makes one memory.
    expect((await pin(w.b.ed, w.general, id, { memory: 'me' })).status).toBe(201);
    expect((await memories(w.b.ed)).filter((m) => m.source?.messageId === id)).toHaveLength(1);
    // An undo that fails too does not hide the store's failure: the answer is still the server's, and nothing is pinned.
    const next = await say(w.b.ed, w.general, 'Keep the runbook shorter.');
    const real = w.fleet.brainFor.bind(w.fleet);
    vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => ({ ...real(who), trashMemory: async () => Promise.reject(new Error('the trash is gone')) }));
    vi.spyOn(w.fleet.chat.pins.records, 'pin').mockRejectedValueOnce(new Error('the disk is gone'));
    expect((await pin(w.b.ed, w.general, next, { memory: 'me' })).status).toBe(500);
    expect(await w.fleet.chat.pins.records.get(next)).toBeNull();
  });

  it('keeps an unpin done when settling the memory is refused after the pin went, and fails on anything else', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const real = w.fleet.brainFor.bind(w.fleet);
    // A personal memory that cannot be trashed any more: the pin is gone, the memory stays, and the answer is pin-only.
    const mine = await say(w.b.ed, w.general, 'A note for me.');
    await pin(w.b.ed, w.general, mine, { memory: 'me' });
    const brain = vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => ({ ...real(who), trashMemory: async () => Promise.reject(new BrainError('not-found', 'No such memory')) }));
    expect((await unpin(w.b.ed, w.general, mine, { memory: 'delete' })).body).toMatchObject({ ok: true, memory: 'pin-only' });
    brain.mockRestore();
    expect(await w.fleet.chat.pins.records.get(mine)).toBeNull();
    expect(await fromPin(w.b.ed, mine)).toMatchObject({ state: 'active', heldByPin: false });
    // A project memory whose removal request the maintainers' rules refuse: the same.
    const id = await say(w.b.ed, w.general, 'The shop deploys from main.');
    await pin(w.b.ed, w.general, id, { memory: shop.id });
    expect((await w.b.sam.post(`${BRAIN}/requests/${(await w.fleet.chat.pins.records.get(id))!.requestId}/decide`).set(H).send({ outcome: 'approve' })).status).toBe(200);
    vi.spyOn(BrainRequests.prototype, 'submit').mockRejectedValueOnce(new Refused(409, 'open-request', 'A request to remove it is open already.'));
    expect((await unpin(w.b.ed, w.general, id, { memory: 'ask' })).body).toMatchObject({ ok: true, memory: 'pin-only' });
    expect(await w.fleet.chat.pins.records.get(id)).toBeNull();
    // Anything that is not a refusal is the server's own failure.
    const other = await say(w.b.ed, w.general, 'Another note for me.');
    await pin(w.b.ed, w.general, other, { memory: 'me' });
    vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => ({ ...real(who), trashMemory: async () => Promise.reject(new Error('the disk is gone')) }));
    expect((await unpin(w.b.ed, w.general, other, { memory: 'delete' })).status).toBe(500);
  });

  it('keeps a decision on a request when the pin waiting on it cannot be settled: the requester is told and the failure is logged', async () => {
    const w = await world();
    const shop = await shopOf(w);
    const id = await say(w.b.ed, w.general, 'Builds run nightly.');
    await pin(w.b.ed, w.general, id, { memory: shop.id });
    const requestId = (await w.fleet.chat.pins.records.get(id))!.requestId;
    vi.spyOn(w.fleet.chat.pins.records, 'link').mockRejectedValueOnce(new Error('the disk is gone'));
    const told = vi.spyOn(w.fleet.projectNotices, 'tell');
    expect((await w.b.sam.post(`${BRAIN}/requests/${requestId}/decide`).set(H).send({ outcome: 'approve' })).status).toBe(200);
    expect((await w.b.ed.get(`${BRAIN}/requests/${requestId}`)).body.request).toMatchObject({ state: 'approved' });
    expect(told).toHaveBeenCalledWith([w.ed.person.id], expect.anything());
    expect(w.logs.some((l) => l.includes('chat.pin_request_end_failed') && l.includes('the disk is gone'))).toBe(true);
  });

  it('clears each release as it is done, so a failure later in the batch does not tell anyone twice', async () => {
    const w = await world();
    expect((await w.b.ed.post(`${CH}/channels`).set(H).send({ name: 'ops' })).status).toBe(201);
    const ops = `${CH}/channels/ops`;
    const first = await say(w.b.ed, ops, 'Page the on-call first.');
    const second = await say(w.b.ed, ops, 'Page the lead second.');
    await pin(w.b.ed, ops, first, { memory: 'me' });
    await pin(w.b.ed, ops, second, { memory: 'me' });
    expect((await w.b.root.delete(ops).set(H).send({})).status).toBe(200);
    const order = (await w.fleet.chat.pins.records.releases(10)).map((r) => r.messageId);
    expect(order).toHaveLength(2);
    const real = w.fleet.brainFor.bind(w.fleet);
    let calls = 0;
    const brain = vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => {
      const b = real(who);
      return { ...b, releaseChatSource: async (memoryId: string, at: number) => (++calls === 2 ? Promise.reject(new Error('the disk is gone')) : b.releaseChatSource(memoryId, at)) };
    });
    await expect(w.fleet.chat.pins.memoryService!.drainReleases()).rejects.toThrow('the disk is gone');
    expect((await w.fleet.chat.pins.records.releases(10)).map((r) => r.messageId)).toEqual([order[1]]);
    brain.mockRestore();
    expect(await w.fleet.chat.pins.memoryService!.drainReleases()).toBe(1);
    // One notice for each pin, never two for the first.
    expect((await notices(w.b.ed)).filter((n) => n.kind === 'released').map((n) => n.messageId).sort()).toEqual([...order].sort());
  });

  it('releases a pin whose memory was purged since its chat went, and tells the pinner all the same', async () => {
    const w = await world();
    expect((await w.b.ed.post(`${CH}/channels`).set(H).send({ name: 'ops' })).status).toBe(201);
    const ops = `${CH}/channels/ops`;
    const id = await say(w.b.ed, ops, 'Page the on-call first.');
    await pin(w.b.ed, ops, id, { memory: 'me' });
    expect((await w.b.root.delete(ops).set(H).send({})).status).toBe(200);
    const real = w.fleet.brainFor.bind(w.fleet);
    const purged = vi.fn(async () => Promise.reject(new BrainError('not-found', 'No such memory')));
    const gone = vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => ({ ...real(who), releaseChatSource: purged }));
    expect(await w.fleet.chat.pins.records.releases(10)).toEqual([expect.objectContaining({ messageId: id, memoryId: expect.any(String) })]);
    expect(await w.fleet.chat.pins.memoryService!.drainReleases()).toBe(1);
    expect(purged).toHaveBeenCalledTimes(1);
    gone.mockRestore();
    expect((await notices(w.b.ed)).map((n) => n.kind)).toContain('released');
    // Any other failure stops the drain, and the release waits for the next one.
    expect((await w.b.ed.post(`${CH}/channels`).set(H).send({ name: 'ops2' })).status).toBe(201);
    const again = await say(w.b.ed, `${CH}/channels/ops2`, 'Page the lead second.');
    await pin(w.b.ed, `${CH}/channels/ops2`, again, { memory: 'me' });
    expect((await w.b.root.delete(`${CH}/channels/ops2`).set(H).send({})).status).toBe(200);
    vi.spyOn(w.fleet, 'brainFor').mockImplementation((who) => ({ ...real(who), releaseChatSource: async () => Promise.reject(new Error('the disk is gone')) }));
    await expect(w.fleet.chat.pins.memoryService!.drainReleases()).rejects.toThrow('the disk is gone');
    expect(await w.fleet.chat.pins.records.releases(10)).toEqual([expect.objectContaining({ messageId: again })]);
  });
});
