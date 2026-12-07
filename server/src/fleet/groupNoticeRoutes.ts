// A person's own notices of the changes to a group's channel (#1488, DECISIONS 88 rule 9): the ones they are owed, and the acknowledgement of one (for the person removed, closing it), on responding's browser router.
// It is the signed-in person's own data. The admin secret has no person, so it is refused. A notice holds a group's name, a person's name and who did it, never a message, so there is no Admin read of it to tell anyone of.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { sourceOf } from './routeGate.js';

/** The most notices one read answers, the newest of them; `total` says how many are owed. */
const MAX_NOTICES = 100;

export function mountGroupNoticeBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;

  /** The signed-in person; the admin secret has no notices of its own. Otherwise answers, with a code, and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number; name: string } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your group notices', code: 'sign-in-required' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no group notices of its own: sign in with your own name and token', code: 'admin-secret-has-no-person' });
      return null;
    }
    return { id: v.personId, name: v.name };
  };

  browser.get('/group-notices', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const owed = await fleet.groupNotices.owedTo(me.id);
    res.json({
      ok: true,
      serverTime: fleet.now(),
      total: owed.length,
      notices: owed.slice(-MAX_NOTICES).map((n) => ({
        id: n.changeId,
        groupId: n.groupId,
        group: n.groupName,
        action: n.action,
        personName: n.personName,
        byName: n.byName,
        byAdmin: n.byAdmin,
        at: n.t,
        kind: n.kind,
        severity: n.severity,
        closeOnly: n.closeOnly,
        // A permanent delete (#1496) carries counts and the lapse time, never a name or text; the request also says where to answer it.
        ...(n.detail ? { detail: n.detail, ...(n.action === 'delete_requested' ? { link: 'Admin > Archived channels' } : {}) } : {}),
      })),
    });
  }));

  browser.post('/group-notices/:id/acknowledge', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const raw = typeof req.params.id === 'string' ? req.params.id : '';
    const id = /^\d{1,15}$/.test(raw) ? Number(raw) : null;
    if (id === null || id < 1) return void res.status(400).json({ ok: false, error: 'bad id', code: 'bad-id' });
    if (!(await fleet.groupNotices.acknowledge(id, me, sourceOf(req)))) return void res.status(404).json({ ok: false, error: 'no such notice', code: 'not-found' });
    res.json({ ok: true });
  }));
}
