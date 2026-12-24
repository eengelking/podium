// The browser's routes for Chat's channels (#1034), under /respond/chat/channels. Mounted on responding's browser router, so they share its sign-in
// cookie, its cross-site check and its no-store header. These routes read and write General and My group only: they never touch a direct message.
import { type Request, type Response, type Router } from 'express';
import type { ChatSearchOutcome, ChatSearchReader, ChatSearchRequest } from '../brain/chatSearch.js';
import type { Fleet } from './fleet.js';
import { messageView } from './chatChannels.js';
import { PIN_PAGE_DEFAULT, PIN_PAGE_SIZES, PIN_STRIP_DEFAULT, PIN_STRIP_MAX } from './chatPins.js';
import { fail, GROUP, GENERAL, isPublicChannel, noOwnMessages, type ChannelId, type ChatViewer, type Fail, type PersonRef } from './chatTypes.js';

/** What Chat's browser routes share: the gate (messaging on, and a signed-in viewer) and how a refusal is answered. */
export interface ChatBrowserDeps {
  fleet: Fleet;
  viewer: (req: Request, res: Response) => Promise<ChatViewer | null>;
  refuse: (req: Request, res: Response, f: Fail) => void;
  /** Who is signed in while orchestrator messaging is off, when `viewer` refuses them: for the record of a refused Admin read. Null while it is on, or with no sign-in. */
  offViewer: (req: Request) => Promise<ChatViewer | null>;
}

const PAGE_DEFAULT = 50;
const PAGE_MAX = 100;

/** A page size from a query: 1 to 100, 50 when absent. Null for anything else. */
export function limitOf(raw: unknown): number | null {
  if (raw === undefined || raw === '') return PAGE_DEFAULT;
  if (typeof raw !== 'string' || !/^\d{1,4}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= PAGE_MAX ? n : null;
}

/** The page a request asks for: `limit` (`limitOf`) and the `before` cursor. A bad limit is answered 400 here and null returned. */
export function pageOf(req: Request, res: Response): { before: string | null; limit: number } | null {
  const limit = limitOf(req.query.limit);
  if (limit !== null) return { before: typeof req.query.before === 'string' ? req.query.before : null, limit };
  res.status(400).json({ ok: false, error: `limit must be a whole number from 1 to ${PAGE_MAX}` });
  return null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** The page of the Pinned list a request asks for (#1036): `page` from 1 (1 when absent) and `size` 25, 50 or 100 (50 when absent). A bad one is answered 400 here and null returned. */
export function pinPageOf(req: Request, res: Response): { page: number; size: number } | null {
  const rawPage = req.query.page;
  const rawSize = req.query.size;
  const page = rawPage === undefined || rawPage === '' ? 1 : typeof rawPage === 'string' && /^\d{1,4}$/.test(rawPage) ? Number(rawPage) : 0;
  const size = rawSize === undefined || rawSize === '' ? PIN_PAGE_DEFAULT : typeof rawSize === 'string' && /^\d{1,3}$/.test(rawSize) ? Number(rawSize) : 0;
  if (page >= 1 && PIN_PAGE_SIZES.includes(size)) return { page, size };
  res.status(400).json({ ok: false, error: `page must be a whole number from 1, and size one of ${PIN_PAGE_SIZES.join(', ')}`, code: 'invalid' });
  return null;
}

/** How many pins the strip asks for (#1036): 1 to 100, 3 when absent. A bad one is answered 400 here and null returned. */
export function pinStripOf(req: Request, res: Response): number | null {
  const raw = req.query.limit;
  const n = raw === undefined || raw === '' ? PIN_STRIP_DEFAULT : typeof raw === 'string' && /^\d{1,3}$/.test(raw) ? Number(raw) : 0;
  if (n >= 1 && n <= PIN_STRIP_MAX) return n;
  res.status(400).json({ ok: false, error: `limit must be a whole number from 1 to ${PIN_STRIP_MAX}`, code: 'invalid' });
  return null;
}

/**
 * The search a request's body asks for (#1036), with only the fields a search reads: `query`, `conversation` (a thread, never a name), `author` (a person by id or an agent by session id), `from` and `to` (ms),
 * `issue`, `milestone`, `offset` and `limit`. The search checks each one. The query is in the body so that it is never in a URL, and nothing here or in the search logs it.
 */
export function searchRequestOf(body: unknown): ChatSearchRequest {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = { query: b.query };
  for (const key of ['conversation', 'author', 'from', 'to', 'issue', 'milestone', 'offset', 'limit']) if (b[key] !== undefined) out[key] = b[key];
  return out as unknown as ChatSearchRequest;
}

/** Who searches: the signed-in person and whether they are an Admin. The admin secret has no person, and the search refuses it (`needs-person`). */
export const searchReader = (v: ChatViewer): ChatSearchReader => ({ personId: v.personId, admin: v.admin });

/** Answers a search: the page (`{ ok, audience, items, total, offset, limit }`), or the refusal with its status and its code in `code`, as every refusal carries it. */
export function answerSearch(d: ChatBrowserDeps, req: Request, res: Response, out: ChatSearchOutcome): void {
  if (!out.ok) return void d.refuse(req, res, fail(out.status, out.error, out.code));
  res.json({ ok: true, ...out.page });
}

export function mountChatChannelRoutes(browser: Router, d: ChatBrowserDeps): void {
  const { fleet } = d;
  const chatHandler = fleet.chat.handler;
  const channels = () => fleet.chat.channels;

  /** The viewer and the channel a route is about, or an answer already sent. */
  const target = async (req: Request, res: Response, named: unknown): Promise<{ v: ChatViewer; channel: ChannelId; owner: PersonRef | null } | null> => {
    const v = await d.viewer(req, res);
    if (!v) return null;
    const channel = await channels().resolve(req.params.channel);
    if (!channel) {
      res.status(404).json({ ok: false, error: 'no such channel' });
      return null;
    }
    const scope = await channels().scopeFor(v, channel, str(named));
    if ('status' in scope) {
      d.refuse(req, res, scope);
      return null;
    }
    return { v, channel, owner: scope.owner };
  };

  /** Opens a public channel (#1035): a signed-in person or an Admin. `201 { ok, channel }`, the channel as the overview lists it. */
  browser.post('/chat/channels', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await fleet.chat.publicChannels.open(v, (req.body ?? {}) as Record<string, unknown>);
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(201).json({ ok: true, channel: await fleet.chat.channelEntry(v, out.channel) });
  }));

  /** Changes a public channel's description: the person who opened it, or an Admin. */
  browser.patch('/chat/channels/:channel', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const channel = await channels().resolve(req.params.channel);
    if (channel === GENERAL || channel === GROUP) return void d.refuse(req, res, fail(403, `${channel === GENERAL ? 'General' : 'My group'} is built in: it has no description to change.`));
    if (!channel) return void res.status(404).json({ ok: false, error: 'no such channel' });
    const out = await fleet.chat.publicChannels.describe(v, channel, (req.body ?? {}) as Record<string, unknown>);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json({ ok: true, channel: await fleet.chat.channelEntry(v, out.channel) });
  }));

  /** Removes a public channel and everything in it: an Admin only. Its opener is told who did it. */
  browser.delete('/chat/channels/:channel', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const channel = await channels().resolve(req.params.channel);
    if (channel === GENERAL || channel === GROUP) return void d.refuse(req, res, fail(403, `${channel === GENERAL ? 'General' : 'My group'} is built in and cannot be removed.`));
    if (!channel) return void res.status(404).json({ ok: false, error: 'no such channel' });
    const out = await fleet.chat.publicChannels.remove(v, channel);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.get('/chat/channels/:channel/messages', chatHandler(async (req, res) => {
    const t = await target(req, res, req.query.owner);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    // The request is checked first (the cursor is, by reading the page), so a refused read records nothing and tells no one.
    const got = await channels().page(t.v, t.channel, t.owner, page);
    if ('status' in got) return void d.refuse(req, res, got);
    // An Admin's read of another person's group is recorded before it is answered, so none goes unrecorded; if recording fails the read fails. General is public and never is.
    const adminReads = await channels().readRecord(t.v, t.channel, t.owner, got.page.messages);
    const owners = await channels().ownersOf(got.page.messages);
    const pins = await channels().pinMarks(got.page.messages);
    const counts = await channels().replyCounts(t.channel, t.owner, got.page.messages);
    res.json({ ok: true, channel: t.channel, messages: got.page.messages.map((m) => messageView(m, t.v, owners, pins, counts)), older: got.page.older, total: got.total, adminReads });
  }));

  /**
   * The replies of one message, the thread (#1608): `?before=&limit=` as the messages route takes them, the newest page first and oldest first within it. `{ ok, channel, root, messages, older, total, adminReads }`, the root
   * as a message of the main chat shows it (with its `replyCount`) and `total` every reply. It is exactly as visible as the messages route of the same channel, through the same scope and the same record: an Admin's read of another
   * person's group is recorded before it is answered and the person is told, and General and the public channels are public and tell no one. A message that is not in this channel is 404 `thread-not-found`, and a reply 400 `thread-of-reply`.
   */
  browser.get('/chat/channels/:channel/messages/:id/thread', chatHandler(async (req, res) => {
    const t = await target(req, res, req.query.owner);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    // The request is checked first (the root and the cursor are, by reading the page), so a refused read records nothing and tells no one.
    const got = await channels().replies(t.channel, t.owner, String(req.params.id), page);
    if ('status' in got) return void d.refuse(req, res, got);
    const all = [got.root, ...got.page.messages];
    const adminReads = await channels().readRecord(t.v, t.channel, t.owner, all);
    const owners = await channels().ownersOf(all);
    const pins = await channels().pinMarks(all);
    const counts = await channels().replyCounts(t.channel, t.owner, [got.root]);
    res.json({ ok: true, channel: t.channel, root: messageView(got.root, t.v, owners, pins, counts), messages: got.page.messages.map((m) => messageView(m, t.v, owners, pins)), older: got.page.older, total: got.page.total, adminReads });
  }));

  /** An Admin's open group pings this every 15 seconds so its person keeps seeing that it is being read. Answers only `ok`. */
  browser.post('/chat/channels/:channel/reading', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const channel = await channels().resolve(req.params.channel);
    if (!channel) return void res.status(404).json({ ok: false, error: 'no such channel' });
    if (!v.admin) return void d.refuse(req, res, fail(403, 'Only an Admin reads a group that is not their own.'));
    if (isPublicChannel(channel)) return void res.status(400).json({ ok: false, error: `${channel === GENERAL ? 'General' : 'A public channel'} is public, so reading it is not recorded.` });
    const scope = await channels().scopeFor(v, channel, str(((req.body ?? {}) as Record<string, unknown>).owner));
    if ('status' in scope) return void d.refuse(req, res, scope);
    const out = await channels().reading(v, scope.owner);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json({ ok: true });
  }));

  browser.post('/chat/channels/:channel/messages', chatHandler(async (req, res) => {
    // An owner named in the body is the group the message is meant for: an Admin may name another person's, and is refused in `post`.
    const t = await target(req, res, ((req.body ?? {}) as Record<string, unknown>).owner);
    if (!t) return;
    const out = await channels().post(t.v, t.channel, t.owner, (req.body ?? {}) as Record<string, unknown>);
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(201).json({ ok: true, message: messageView(out.message, t.v, await channels().ownersOf([out.message])), warnings: out.warnings });
  }));

  /** The viewer and the channel a change of one of their own messages is about (#1269), or an answer already sent. The admin secret has no messages, so it is refused before anything is read. */
  const changeTarget = async (req: Request, res: Response): Promise<{ v: ChatViewer; channel: ChannelId; owner: PersonRef | null; id: string } | null> => {
    const v = await d.viewer(req, res);
    if (!v) return null;
    if (v.personId === null) {
      d.refuse(req, res, noOwnMessages());
      return null;
    }
    const channel = await channels().resolve(req.params.channel);
    if (!channel) {
      res.status(404).json({ ok: false, error: 'no such channel' });
      return null;
    }
    // Only the person's own group, as for a post: an owner is never named here.
    const scope = await channels().scopeFor(v, channel, undefined);
    if ('status' in scope) {
      d.refuse(req, res, scope);
      return null;
    }
    return { v, channel, owner: scope.owner, id: String(req.params.id) };
  };

  /** The author edits their own message: `{ text }`. `200 { ok, message }`, the message as a read returns it; refused with 404, 403, 409 (`locked`, `deleted`, `approval`), 400, 422 or 429. */
  browser.patch('/chat/channels/:channel/messages/:id', chatHandler(async (req, res) => {
    const t = await changeTarget(req, res);
    if (!t) return;
    const out = await channels().editMessage(t.v, t.channel, t.owner, t.id, (req.body ?? {}) as Record<string, unknown>);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json({ ok: true, message: messageView(out.message, t.v, await channels().ownersOf([out.message]), await channels().pinMarks([out.message])) });
  }));

  /** The author deletes their own message; a tombstone stays. `DELETE .../messages` without an id is Remove all and stays as it was. */
  browser.delete('/chat/channels/:channel/messages/:id', chatHandler(async (req, res) => {
    const t = await changeTarget(req, res);
    if (!t) return;
    const out = await channels().deleteMessage(t.v, t.channel, t.owner, t.id);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json({ ok: true, message: messageView(out.message, t.v, await channels().ownersOf([out.message])) });
  }));

  // ---- Pins (#1036). `owner` names another person's group for an Admin, in the body of a change and the query of a read, as for the messages. -------------------------------------------------------

  /** Pins a message: `201 { ok, pinned: true, pin }`, or `200` with `pinned: false` when it was already pinned. Refused 403 (admin secret, an Admin in another's group), 404, 409 (`deleted`). */
  browser.put('/chat/channels/:channel/messages/:id/pin', chatHandler(async (req, res) => {
    const t = await target(req, res, ((req.body ?? {}) as Record<string, unknown>).owner);
    if (!t) return;
    const out = await fleet.chat.pins.pin(t.v, channels().pinPlace(t.v, t.channel, t.owner), String(req.params.id), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(out.pinned ? 201 : 200).json(out);
  }));

  /** Unpins a message: its pinner or an Admin. `200 { ok, notice, told }`. Refused 403 (`not-yours`, the admin secret), 404 (`not-pinned`), 409 (`not-reading`: an Admin outside a live read of another's group). */
  browser.delete('/chat/channels/:channel/messages/:id/pin', chatHandler(async (req, res) => {
    const t = await target(req, res, ((req.body ?? {}) as Record<string, unknown>).owner);
    if (!t) return;
    const out = await fleet.chat.pins.unpin(t.v, channels().pinPlace(t.v, t.channel, t.owner), String(req.params.id), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** The Pinned list: `?page=&size=` (25, 50 or 100). `{ ok, items, total, page, size }`, newest pin first, each with its message as a read shows it. */
  browser.get('/chat/channels/:channel/pins', chatHandler(async (req, res) => {
    const t = await target(req, res, req.query.owner);
    if (!t) return;
    const q = pinPageOf(req, res);
    if (!q) return;
    const out = await fleet.chat.pins.list(t.v, channels().pinPlace(t.v, t.channel, t.owner), q);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** The strip: the newest `?limit=` pins (3 by default, at most 100) and how many there are. `{ ok, items, total }`. */
  browser.get('/chat/channels/:channel/pins/strip', chatHandler(async (req, res) => {
    const t = await target(req, res, req.query.owner);
    if (!t) return;
    const limit = pinStripOf(req, res);
    if (limit === null) return;
    const out = await fleet.chat.pins.strip(t.v, channels().pinPlace(t.v, t.channel, t.owner), limit);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  // ---- Search (#1036): one route for each audience, so no answer holds the text of two. An Admin's search here is a person's own: it never names another person's group. -----------------------------

  /** General and the public channels, which every signed-in person reads. The body is the search (`searchRequestOf`); the answer is a page of results, pinned first and then the newest. */
  browser.post('/chat/search/public', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    answerSearch(d, req, res, await fleet.chatSearch.searchPublic(searchReader(v), searchRequestOf(req.body)));
  }));

  /** The person's own My group: them and their own orchestrators. */
  browser.post('/chat/search/my-group', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    answerSearch(d, req, res, await fleet.chatSearch.searchMyGroup(searchReader(v), searchRequestOf(req.body)));
  }));

  browser.put('/chat/channels/:channel/pause', chatHandler(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const t = await target(req, res, b.owner);
    if (!t) return;
    if (typeof b.paused !== 'boolean') return void res.status(400).json({ ok: false, error: 'paused must be true or false' });
    const out = await channels().setPaused(t.v, t.channel, t.owner, b.paused, b.everyone === true);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.put('/chat/channels/:channel/disconnect', chatHandler(async (req, res) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const t = await target(req, res, b.owner);
    if (!t) return;
    if (typeof b.disconnected !== 'boolean') return void res.status(400).json({ ok: false, error: 'disconnected must be true or false' });
    const out = await channels().setDisconnected(t.v, t.channel, t.owner, b.disconnected);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.delete('/chat/channels/:channel/messages', chatHandler(async (req, res) => {
    const t = await target(req, res, (req.body as { owner?: unknown } | undefined)?.owner);
    if (!t) return;
    const out = await channels().clear(t.v, t.channel, t.owner);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** What a typed `@` can mean, narrowed by what is typed so far. For a direct message the list is the viewer's own agents. */
  browser.get('/chat/addresses', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    // A public channel's list is General's: everyone who can be reached from it. Anything that is not a channel is the viewer's group, as before.
    const named = await channels().resolve(req.query.channel);
    const channel: ChannelId = named !== null && isPublicChannel(named) ? named : GROUP;
    const scope = await channels().scopeFor(v, channel, undefined);
    if ('status' in scope) return void d.refuse(req, res, scope);
    const q = typeof req.query.q === 'string' ? req.query.q.toLowerCase() : '';
    const all = await channels().addressBook(channel, scope.owner);
    res.json({ ok: true, addresses: all.filter((a) => a.typed.toLowerCase().startsWith(q)) });
  }));
}
