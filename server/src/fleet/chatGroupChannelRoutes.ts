// The browser's routes for Chat's group channels (#1489, DECISIONS 88), under /respond/chat/group-channels. A channel is named by the id it shares with its group, never by a name.
// Only a current member may use them: a stranger, a revoked person, a person who left and an archived or unknown channel are all answered "no such conversation". These routes read
// and write `gchannel_*` only, through the group channel service; they never touch a public channel, My group, a direct message or a conversation. There is no clear.
import { type Request, type Response, type Router } from 'express';
import { pageOf, pinPageOf, pinStripOf, type ChatBrowserDeps } from './chatChannelRoutes.js';
import { groupChannelIdOf, noConversation, type ChatViewer } from './chatTypes.js';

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
    const t = await target(req, res);
    if (!t) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await gc().adminRead(t.v, t.id, { ...page, confirm: ((req.body ?? {}) as Record<string, unknown>).confirm });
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
    const out = await d.fleet.chat.pins.pin(t.v, place, String(req.params.messageId));
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(out.pinned ? 201 : 200).json(out);
  }));

  browser.delete('/chat/group-channels/:id/messages/:messageId/pin', chatHandler(async (req, res) => {
    const t = await target(req, res);
    const place = t && (await placeOf(req, res, t));
    if (!t || !place) return;
    const out = await d.fleet.chat.pins.unpin(t.v, place, String(req.params.messageId));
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
