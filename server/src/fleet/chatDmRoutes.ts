// The browser's routes for Chat's direct messages (#1034), under /respond/chat/dm. Only the conversation's owner, or an Admin to read, may use them.
// These routes read and write a conversation (`peer_messages`) only: they never touch a channel.
import { type Request, type Response, type Router } from 'express';
import { answerSearch, pageOf, pinPageOf, pinStripOf, searchReader, searchRequestOf, type ChatBrowserDeps } from './chatChannelRoutes.js';
import type { ChatViewer } from './chatTypes.js';

export function mountChatDmRoutes(browser: Router, d: ChatBrowserDeps): void {
  const chatHandler = d.fleet.chat.handler;
  const direct = () => d.fleet.chat.direct;

  /**
   * The picker for a new Direct Message (#1035): the live orchestrators the viewer may start a conversation with, their own and other people's, never a subagent, a
   * fork or an ended session. Names, owners, machines and states only, never a message's text. The first message goes to `POST /chat/dm/me/<sessionId>/messages`.
   */
  browser.get('/chat/direct-targets', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    res.json({ ok: true, targets: await direct().targets(v, typeof req.query.q === 'string' ? req.query.q : '') });
  }));

  /** What was concluded for the viewer because an agent in a Direct Message ended (#1283): names and times, never text. */
  browser.get('/chat/concluded', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    res.json({ ok: true, concluded: v.personId === null ? [] : d.fleet.chat.core.concluded.of(v.personId) });
  }));

  /** The viewer dismisses one of their own. Another person's id answers 404, as an unknown one does. */
  browser.delete('/chat/concluded/:id', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    if (v.personId === null || !d.fleet.chat.core.concluded.dismiss(v.personId, req.params.id!)) return void res.status(404).json({ ok: false, error: 'There is no such notice.' });
    res.json({ ok: true });
  }));

  /**
   * Search of the person's own Direct Messages, hidden ones too (#1036): the body is the search (`searchRequestOf`), the answer a page of results. Only the person's own: an Admin's search never reaches
   * another person's conversations, and the admin secret is refused.
   */
  browser.post('/chat/search/dm', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    answerSearch(d, req, res, await d.fleet.chatSearch.searchDirect(searchReader(v), searchRequestOf(req.body)));
  }));

  browser.get('/chat/dm/:a/:b/messages', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await direct().thread(v, req.params.a!, req.params.b!, page);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /**
   * The replies of one message of a Direct Message, the thread (#1608): `?before=&limit=` as the messages route takes them. `{ ok, thread, root, messages, older, total, adminReads }`. Exactly as visible as the messages
   * route: the conversation's owner and the person who wrote read it, and an Admin who is not one of them reads it recorded before it is answered and told to its people.
   */
  browser.get('/chat/dm/:a/:b/messages/:id/thread', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const page = pageOf(req, res);
    if (!page) return;
    const out = await direct().replies(v, req.params.a!, req.params.b!, req.params.id!, page);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** An Admin's open conversation pings this every 15 seconds so its people keep seeing that it is being read. Answers only `ok`. */
  browser.post('/chat/dm/:a/:b/reading', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().reading(v, req.params.a!, req.params.b!);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json({ ok: true });
  }));

  browser.post('/chat/dm/:a/:b/messages', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().send(v, req.params.a!, req.params.b!, (req.body ?? {}) as Record<string, unknown>);
    if ('status' in out) return void d.refuse(req, res, out);
    res.status(202).json(out);
  }));

  /** The author edits their own message: `{ text }`. `200 { ok, message }`, the message as a read returns it; refused with 404, 403, 409 (`locked`, `deleted`), 400, 422 or 429. */
  browser.patch('/chat/dm/:a/:b/messages/:id', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().editMessage(v, req.params.a!, req.params.b!, req.params.id!, (req.body ?? {}) as Record<string, unknown>);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** The author deletes their own message; a tombstone stays, and a request that waited for its owner is closed. */
  browser.delete('/chat/dm/:a/:b/messages/:id', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().deleteMessage(v, req.params.a!, req.params.b!, req.params.id!);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  // ---- Pins (#1036): the people of the conversation, or an Admin who is not one inside a live read of it (to unpin and to read the list, never to pin). -------------------------------------------

  /** The place of a pin route for the signed-in viewer, or null with the refusal already sent. */
  const placeOf = async (req: Request, res: Response, v: ChatViewer) => {
    const place = await direct().pinPlace(v, String(req.params.a), String(req.params.b));
    if (!('status' in place)) return place;
    d.refuse(req, res, place);
    return null;
  };

  browser.put('/chat/dm/:a/:b/messages/:id/pin', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    const place = v && (await placeOf(req, res, v));
    if (!v || !place) return;
    const out = await d.fleet.chat.pins.pin(v, place, String(req.params.id), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.status(out.pinned ? 201 : 200).json(out);
  }));

  browser.delete('/chat/dm/:a/:b/messages/:id/pin', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    const place = v && (await placeOf(req, res, v));
    if (!v || !place) return;
    const out = await d.fleet.chat.pins.unpin(v, place, String(req.params.id), req.body ?? {});
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.get('/chat/dm/:a/:b/pins', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    const place = v && (await placeOf(req, res, v));
    if (!v || !place) return;
    const q = pinPageOf(req, res);
    if (!q) return;
    const out = await d.fleet.chat.pins.list(v, place, q);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  browser.get('/chat/dm/:a/:b/pins/strip', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    const place = v && (await placeOf(req, res, v));
    if (!v || !place) return;
    const limit = pinStripOf(req, res);
    if (limit === null) return;
    const out = await d.fleet.chat.pins.strip(v, place, limit);
    if (!out.ok) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** Pause, Resume or Remove the link of a conversation across owners (and the owner opening it again): either person of it, at any time. */
  browser.put('/chat/dm/:a/:b/link', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().link(v, req.params.a!, req.params.b!, ((req.body ?? {}) as Record<string, unknown>).op);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));

  /** Delete conversation: its messages and its row. The link and its rights stay. */
  browser.delete('/chat/dm/:a/:b', chatHandler(async (req, res) => {
    const v = await d.viewer(req, res);
    if (!v) return;
    const out = await direct().remove(v, req.params.a!, req.params.b!);
    if ('status' in out) return void d.refuse(req, res, out);
    res.json(out);
  }));
}
