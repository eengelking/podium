// The routes of a pin's memory (#1515): what the unpin dialog is shown (counts and kinds, never any text), and an Admin's view of the people who left with pins standing and the assignment of those pins to another
// person. The pin and unpin themselves are each audience's own routes, which pass their body to `ChatPins`.
import type { Router } from 'express';
import type { ChatBrowserDeps } from './chatChannelRoutes.js';
import { fail } from './chatTypes.js';
import type { PinMemories } from './pinMemories.js';

export function mountChatPinMemoryRoutes(browser: Router, d: ChatBrowserDeps, memories: PinMemories): void {
  const { fleet, viewer, refuse } = d;
  const chatHandler = fleet.chat.handler;

  /** What a pin holds, for its pinner, or an Admin who is a member of its conversation or reads it inside a live read (#1647): `{ ok, holds, project, maintainer, shared, counts, related, pinnedBy }`. Counts only. Refused 404, with no details, for anyone else and for no pin. */
  browser.get('/chat/pins/:messageId/memory', chatHandler(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const out = await memories.info(v, String(req.params.messageId));
    if ('status' in out) return void refuse(req, res, out);
    res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
  }));

  /** Admin > People: the people who left with pins standing, by id, with how many pins and how many of them hold a memory. Counts only. */
  browser.get('/chat/admin/pins/departed', chatHandler(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    if (!v.admin) return void refuse(req, res, fail(403, 'Only an Admin sees the pins of people who left.', 'not-admin'));
    res.set('Cache-Control', 'no-store').json({ ok: true, people: await memories.departed(v) });
  }));

  /** Admin > People, the Assign dialog: the people `?q=` names that a departed person's pins may go to, each with whether they read where the pins are. `{ ok, rows, total }`, as every search-to-pick answers. Names only. */
  browser.get('/chat/admin/pins/departed/:personId/recipients', chatHandler(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const from = Number(req.params.personId);
    if (!Number.isSafeInteger(from) || from < 1) return void refuse(req, res, fail(400, 'The person is named by id.', 'invalid'));
    const out = await memories.recipients(v, from, typeof req.query.q === 'string' ? req.query.q : '');
    if ('status' in out) return void refuse(req, res, out);
    res.set('Cache-Control', 'no-store').json({ ok: true, rows: out.people, total: out.total });
  }));

  /** Admin > People: gives a departed person's pins to another person: `{ from, to }`, two `people.id`s. `{ ok, pins, memories }`. */
  browser.post('/chat/admin/pins/assign', chatHandler(async (req, res) => {
    const v = await viewer(req, res);
    if (!v) return;
    const b = (req.body ?? {}) as Record<string, unknown>;
    const from = b.from;
    const to = b.to;
    if (typeof from !== 'number' || typeof to !== 'number' || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from === to) {
      return void refuse(req, res, fail(400, 'from and to are two different people, by id.', 'invalid'));
    }
    const out = await memories.assign(v, from, to);
    if ('status' in out) return void refuse(req, res, out);
    res.json({ ok: true, ...out });
  }));
}
