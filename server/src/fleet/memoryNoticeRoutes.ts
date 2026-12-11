// A person's own notices of what Admins did to their memories (#1403, SPEC 13.3 and 13.13, PROJECT.md "An Admin Never Reads in Silence"): the Admins reading their memories now (Critical while it lasts, Info after, which the
// person may close), and the Admin deletes and purges of a memory they are owed (Critical until they close them). On responding's browser router. It is the signed-in person's own data; the admin secret has no person, so it is
// refused. Words only: an Admin, a time and for a delete or a purge the reason the Admin typed. Never a memory's name, description, tag or text, so there is no Admin read of it to tell anyone of. The console reads it again each time
// the stream's `access-notices` counter moves, and closes a notice by the thread, Admin and start it names.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';

export function mountMemoryNoticeRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;

  /** The signed-in person; the admin secret has no memories of its own. Otherwise answers, with a code, and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see who read your memories', code: 'sign-in-required' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no memories of its own: sign in with your own name and token', code: 'admin-secret-has-no-person' });
      return null;
    }
    return { id: v.personId };
  };

  browser.get('/brain/admin-reads', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const [reads, acts] = await Promise.all([fleet.memoryReads.readsOf(me.id), fleet.memoryReads.actViews(me.id)]);
    res.set('Cache-Control', 'no-store').json({ ok: true, serverTime: fleet.now(), live: reads.live, ended: reads.ended, acts });
  }));

  // The person closes one notice: a read that ended, or a delete or purge. The body names it as the feed gave it.
  browser.post('/brain/admin-reads/seen', jsonBody({ limit: '1kb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as { thread?: unknown; admin?: unknown; startedAt?: unknown };
    if (typeof b.thread !== 'string' || b.thread.length > 300 || typeof b.admin !== 'string' || b.admin.length < 1 || b.admin.length > 80 || typeof b.startedAt !== 'number' || !Number.isSafeInteger(b.startedAt)) {
      return void res.status(400).json({ ok: false, error: 'thread, admin and startedAt name the notice', code: 'bad-read' });
    }
    if (!(await fleet.memoryReads.seen(me.id, b.thread, b.admin, b.startedAt))) return void res.status(404).json({ ok: false, error: 'no such notice', code: 'not-found' });
    res.json({ ok: true });
  }));
}
