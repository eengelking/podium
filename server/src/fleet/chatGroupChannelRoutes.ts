// The browser's routes for Chat's group channels (#1489, DECISIONS 88), under /respond/chat/group-channels. A channel is named by the id it shares with its group, never by a name.
// Only a current member may use them: a stranger, a revoked person, a person who left and an archived or unknown channel are all answered "no such conversation". These routes read
// and write `gchannel_*` only, through the group channel service; they never touch a public channel, My group, a direct message or a conversation. There is no clear.
import { type Request, type Response, type Router } from 'express';
import { checkSearchRequest, PICKED_MAX } from '../brain/chatSearch.js';
import { answerSearch, pageOf, pinPageOf, pinStripOf, searchReader, searchRequestOf, type ChatBrowserDeps } from './chatChannelRoutes.js';
import { contentHash, fail, groupChannelIdOf, noConversation, type ChatViewer } from './chatTypes.js';
import type { ChatSearchOutcome } from '../brain/chatSearch.js';

/**
 * The group channels an Admin picked to search (#1036, D14): absent or empty for none, else each by its id (`12` or `gch:12`), at most PICKED_MAX, each once. Null for anything else.
 */
function pickedOf(raw: unknown): number[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > PICKED_MAX) return null;
  const ids: number[] = [];
  for (const x of raw) {
    const id = groupChannelIdOf(typeof x === 'number' ? String(x) : x);
    if (id === null) return null;
    ids.push(id);
  }
  return [...new Set(ids)];
}

const BAD_PICKED = `picked must be a list of at most ${PICKED_MAX} group channels, by id.`;

/** What one search is, for the Admin's read record: a hash of its words and filters, never the words, and not which page of the results was asked. */
const searchItem = ({ offset: _offset, limit: _limit, ...search }: ReturnType<typeof searchRequestOf>): string => `q:${contentHash(JSON.stringify(search))}`;

export function mountChatGroupChannelRoutes(browser: Router, d: ChatBrowserDeps): void {
  const chatHandler = d.fleet.chat.handler;
  const gc = () => d.fleet.chat.groupChannels;

  /** The viewer and the channel a route is about, or an answer already sent. An id that is not one (a name, a zero) is the answer of a channel that does not exist. */
  const target = async (req: Request, res: Response) => {
    const v = await d.viewer(req, res);
    if (!v) return null;
    const id = groupChannelIdOf(req.params.id);
    if (id === null) {
      d.refuse(req, res, noConversation());
      return null;
    }
    return { v, id };
  };

  /** An Admin's read asked for while messaging is off is refused by `viewer`, and goes on record first (#1458). `ids` are the channels it asked for. */
  const noteRefused = async (req: Request, ids: readonly number[]) => {
    const v = await d.offViewer(req);
    if (v) await gc().refusedOff(v, ids);
  };
  const namedChannel = (req: Request): number[] => [groupChannelIdOf(req.params.id)].filter((id) => id !== null);

  /** The channels the viewer is a member of, with their unread counts, flags and agents. */
  browser.get('/chat/group-channels', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    res.json(await gc().list(v));
  }));

  /** A page of the channel, newest first with `older` for the page before it: its messages merged with the membership and archive lines by time. */
  browser.get('/chat/group-channels/:id/messages', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await gc().page(t.v, t.id, page);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /**
   * An Admin who is not a member reads the channel (#1490): a POST because it is an act, sent only after the warning (`{ confirm: true }`), paged as the member's read is. It is recorded before it is
   * answered, its members are told, and the admin secret is refused. A member who is an Admin reads as a member.
   */
  browser.post('/chat/group-channels/:id/read', chatHandler(async (req, res) => {
    await noteRefused(req, namedChannel(req));
    const t = await target(req, res);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await gc().adminRead(t.v, t.id, { ...page, confirm: ((req.body ?? {}) as Record<string, unknown>).confirm });
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /**
   * The replies of one message of the channel, the thread (#1608), for a current member: `?before=&limit=` as the messages route takes them. `{ ok, channel, root, messages, older, total, adminReads }`. Exactly as visible
   * as the messages route: a member only; an Admin who is not one, the admin secret and a stranger are answered no such conversation, and an Admin reads it through the route below.
   */
  browser.get('/chat/group-channels/:id/messages/:messageId/thread', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await gc().replies(t.v, t.id, String(req.params.messageId), page);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /**
   * An Admin who is not a member reads the replies of one message (#1608): the same act as `/read`, through the same warning (`{ confirm: true }`), record, Admin log and notice to every member in the console and in
   * `podium-reporter`, which are made before it is answered. Only a named Admin. A member who is an Admin reads as a member, with no warning.
   */
  browser.post('/chat/group-channels/:id/messages/:messageId/thread/read', chatHandler(async (req, res) => {
    await noteRefused(req, namedChannel(req));
    const t = await target(req, res);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await gc().adminReplies(t.v, t.id, String(req.params.messageId), { ...page, confirm: ((req.body ?? {}) as Record<string, unknown>).confirm });
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** The Admin's open read says it is still being read, every 15 seconds, so its members keep seeing it. Answers only `ok`. */
  browser.post('/chat/group-channels/:id/reading', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().adminRead(t.v, t.id, { confirm: ((req.body ?? {}) as Record<string, unknown>).confirm, before: null, limit: 1 }, true);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json({ ok: true });
  }));

  // ---- Search (#1036) ----------------------------------------------------------------------------------------------------

  /**
   * Search of the group channels the person is a current member of, never an archived one or one they left. The body is the search (`searchRequestOf`); the answer a page of results.
   * An Admin may add group channels they are not a member of, and only the ones they picked (`picked`, by id), after the warning (`confirm: true`): before anything is answered, each picked live channel's
   * read is recorded, its members are told in the console and in `podium-reporter`, and the Admin log names the Admin and the channel and never what was searched for. The admin secret is refused, a request
   * that would be refused or would read nothing records nothing, and a read that cannot be recorded answers nothing.
   */
  browser.post('/chat/search/group-channels', chatHandler(async (req, res) => {
    await noteRefused(req, pickedOf((req.body as { picked?: unknown } | undefined)?.picked) ?? []);
    const v = await d.viewer(req, res);
    if (!v) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const search = searchRequestOf(body);
    const picked = pickedOf(body.picked);
    if (picked === null) return void d.refuse(req, res, fail(400, BAD_PICKED, 'invalid'));
    if (picked.length === 0) return void answerSearch(d, req, res, await d.fleet.chatSearch.searchGroupChannels(searchReader(v), search));
    if (v.personId === null) return void d.refuse(req, res, fail(403, 'The admin secret cannot search group channels. Sign in with your name and token, as an Admin.', 'needs-named-admin'));
    if (!v.admin) return void d.refuse(req, res, fail(403, 'Only an Admin can search group channels they are not a member of.', 'not-admin'));
    const checked = checkSearchRequest('gchannel', search);
    if (!checked.ok) return void answerSearch(d, req, res, checked);
    if (body.confirm !== true) return void d.refuse(req, res, fail(409, 'Searching group channels you are not in asks first: it tells every member. Confirm the warning to search them.', 'confirm'));
    // Nothing to search for reads nothing, so it is not recorded: the search answers its empty page.
    if (checked.empty) return void answerSearch(d, req, res, await d.fleet.chatSearch.searchGroupChannels(searchReader(v), search));
    // The results are held until the reads are recorded from them: nothing is answered when a record cannot be made.
    let found: ChatSearchOutcome | undefined;
    const noted = await gc().noteSearch(v, picked, false, searchItem(search), async (channels) => {
      found = await d.fleet.chatSearch.searchGroupChannels(searchReader(v), search, { pickedByAdmin: channels });
      return found.ok ? found.page.items : [];
    });
    if ('status' in noted) return void d.refuse(req, res, noted);
    answerSearch(d, req, res, found!);
  }));

  /** The Admin's open search results say they are still open, every 15 seconds, so the members of each picked channel keep seeing it: `{ picked }`. `{ ok, channels }`, the ids kept; `409 confirm` when none is. */
  browser.post('/chat/search/group-channels/reading', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const picked = pickedOf(((req.body ?? {}) as Record<string, unknown>).picked);
    if (picked === null) return void d.refuse(req, res, fail(400, BAD_PICKED, 'invalid'));
    const out = await gc().noteSearch(v, picked, true);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** Who read the channel and when, for an Admin who is not a member: records only, never any text. */
  browser.get('/chat/group-channels/:id/reads', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().adminRecords(t.v, t.id);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.post('/chat/group-channels/:id/messages', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().send(t.v, t.id, (req.body ?? {}) as Record<string, unknown>);
    if ('status' in out) return void d.refuse(req, res, out);
    res.status(201).json(out);
  }));

  /** The author edits their own message: `{ text }`. */
  browser.patch('/chat/group-channels/:id/messages/:messageId', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().change(t.v, t.id, String(req.params.messageId), (req.body ?? {}) as Record<string, unknown>);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** The author deletes their own message; a tombstone stays. */
  browser.delete('/chat/group-channels/:id/messages/:messageId', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().change(t.v, t.id, String(req.params.messageId), null);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  // ---- Pins (#1036): a current member, or an Admin who is not one inside the live read the warning began (to unpin and to read the list, never to pin). ----------------------------------------------

  /** The place of a pin route for the signed-in viewer, or null with the refusal already sent. */
  const placeOf = async (req: Request, res: Response, t: { v: ChatViewer; id: number }) => {
    const place = await gc().pinPlace(t.v, t.id);
    if (!('status' in place)) return place;
    d.refuse(req, res, place);
    return null;
  };

  browser.put('/chat/group-channels/:id/messages/:messageId/pin', chatHandler(async (req, res) => {
    const t = await target(req, res);
    const place = t && (await placeOf(req, res, t));
    if (!t || !place) return;
    const out = await d.fleet.chat.pins.pin(t.v, place, String(req.params.messageId), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(out.pinned ? 201 : 200).json(out);
  }));

  browser.delete('/chat/group-channels/:id/messages/:messageId/pin', chatHandler(async (req, res) => {
    const t = await target(req, res);
    const place = t && (await placeOf(req, res, t));
    if (!t || !place) return;
    const out = await d.fleet.chat.pins.unpin(t.v, place, String(req.params.messageId), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.get('/chat/group-channels/:id/pins', chatHandler(async (req, res) => {
    const t = await target(req, res);
    const place = t && (await placeOf(req, res, t));
    if (!t || !place) return;
    const q = pinPageOf(req, res);
    if (!q) return;
    const out = await d.fleet.chat.pins.list(t.v, place, q);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.get('/chat/group-channels/:id/pins/strip', chatHandler(async (req, res) => {
    const t = await target(req, res);
    const place = t && (await placeOf(req, res, t));
    if (!t || !place) return;
    const limit = pinStripOf(req, res);
    if (limit === null) return;
    const out = await d.fleet.chat.pins.strip(t.v, place, limit);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** `{ sessionId }`: a member joins one of their own running agents. */
  browser.post('/chat/group-channels/:id/agents', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().joinAgent(t.v, t.id, ((req.body ?? {}) as Record<string, unknown>).sessionId);
    if ('status' in out) return void d.refuse(req, res, out);
    res.status(out.joined ? 201 : 200).json(out);
  }));

  browser.delete('/chat/group-channels/:id/agents/:sessionId', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const out = await gc().leaveAgent(t.v, t.id, String(req.params.sessionId));
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** `{ paused, everyone? }`: a member pauses it for their own agents; an Admin may pause it for everyone, and its members are told. */
  browser.put('/chat/group-channels/:id/pause', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.paused !== 'boolean') return void res.status(400).json({ ok: false, error: 'paused must be true or false', code: 'invalid' });
    const out = await gc().setPaused(t.v, t.id, b.paused, b.everyone === true);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.put('/chat/group-channels/:id/disconnect', chatHandler(async (req, res) => {
    const t = await target(req, res);
    if (!t) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    if (typeof b.disconnected !== 'boolean') return void res.status(400).json({ ok: false, error: 'disconnected must be true or false', code: 'invalid' });
    const out = await gc().setDisconnected(t.v, t.id, b.disconnected, b.everyone === true);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));
}
