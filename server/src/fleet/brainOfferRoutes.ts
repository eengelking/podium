// A memory offered to one member, over HTTP (#1405, SPEC 13.3, 13.7 and 13.11). The console's one door, on responding's browser router (`/api/fleet/respond/brain`, a person's sign-in, `X-Podium-Respond: 1` on a change,
// `Cache-Control: no-store`). There is no route on the reporter port: no tool offers, accepts, declines or returns an offer, and a reporter's certificate reaches none of these. The text of an offer is its recipient's alone, so
// the admin secret, which is no one, is refused with `owner-only`, and an Admin who is signed in is a person like any other here: there is no Admin read of anyone's offers, so nothing here needs the notice an Admin read carries.
// The rules are in `brainOffers.ts`.
import type { NextFunction, Request, Response, Router } from 'express';
import { jsonBody } from '../jsonBody.js';
import { BrainOfferService } from './brainOffers.js';
import { consoleDoor } from './brainRequestRoutes.js';
import { invalid } from './brainMemoryRoutes.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';

const ID = /^\d{1,12}$/;
const SMALL_BODY_LIMIT = '8kb';
/** An accepted offer may carry the text the person changed before saving it, up to a memory's own limits. */
const ACCEPT_BODY_LIMIT = '1mb';

const OWNER_ONLY_WORDS = 'Offers are read by the person they were offered to, and by no one else. The admin secret has no offers of its own: sign in with your own name and token.';

export function mountConsoleOfferRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const offers = new BrainOfferService(d);
  const { run: viewer } = consoleDoor(d, h);

  /** The admin secret names no one, so it is refused with `owner-only` before the door asks anything else. A person who is not signed in is the door's `sign-in-required`. */
  const ownerOnly = (req: Request, res: Response, next: NextFunction): void => {
    h.viewerOf(req).then((v) => {
      if (v && v.personId === null) return void res.status(403).json({ ok: false, error: OWNER_ONLY_WORDS, code: 'owner-only' });
      next();
    }, next);
  };

  const personOf = (value: unknown): number => {
    const id = typeof value === 'string' && ID.test(value) ? Number(value) : 0;
    if (id === 0) throw invalid('bad person id');
    return id;
  };
  const projectOf = (value: unknown): number => {
    const id = typeof value === 'string' && ID.test(value) ? Number(value) : 0;
    if (id === 0) throw invalid('bad project id');
    return id;
  };

  // The members of a project an offer can go to, for the picker.
  browser.get('/brain/projects/:projectId/offer-members', ownerOnly, viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await offers.members(a, projectOf(req.params.projectId))) });
  }));

  // Offers one of the person's own memories, at the version they picked (`{ to, version }`).
  browser.post('/brain/memories/:id/offers', ownerOnly, jsonBody({ limit: SMALL_BODY_LIMIT }), viewer(async (a, req, res) => {
    res.status(201).json({ ok: true, offer: await offers.offer(a, String(req.params.id), req.body) });
  }));

  // The tags the person has used, for the tag editor of an offer being edited before saving (names and counts, no text).
  browser.get('/brain/offer-tags', ownerOnly, viewer(async (a, _req, res) => {
    res.json({ ok: true, tags: await offers.tags(a) });
  }));

  // What the person sent, before `/brain/offers/:id`, which would take `sent` for an id.
  browser.get('/brain/offers/sent', ownerOnly, viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await offers.sent(a, req.query)) });
  }));
  browser.get('/brain/offers', ownerOnly, viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await offers.inbox(a, req.query)) });
  }));
  browser.get('/brain/offers/:id', ownerOnly, viewer(async (a, req, res) => {
    res.json({ ok: true, offer: await offers.detail(a, String(req.params.id)) });
  }));
  browser.post('/brain/offers/:id/accept', ownerOnly, jsonBody({ limit: ACCEPT_BODY_LIMIT }), viewer(async (a, req, res) => {
    res.status(201).json({ ok: true, ...(await offers.accept(a, String(req.params.id), req.body)) });
  }));
  browser.post('/brain/offers/:id/decline', ownerOnly, viewer(async (a, req, res) => {
    await offers.decline(a, String(req.params.id));
    res.json({ ok: true });
  }));
  browser.post('/brain/offers/:id/block', ownerOnly, viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await offers.block(a, String(req.params.id))) });
  }));
  browser.delete('/brain/offers/:id', ownerOnly, viewer(async (a, req, res) => {
    await offers.withdraw(a, String(req.params.id));
    res.json({ ok: true });
  }));

  // The senders the person blocked, and unblocking one.
  browser.get('/brain/blocks', ownerOnly, viewer(async (a, _req, res) => {
    res.json({ ok: true, blocked: await offers.blocks(a) });
  }));
  browser.delete('/brain/blocks/:personId', ownerOnly, viewer(async (a, req, res) => {
    await offers.unblock(a, personOf(req.params.personId));
    res.json({ ok: true });
  }));
}
