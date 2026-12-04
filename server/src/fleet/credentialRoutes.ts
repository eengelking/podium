// A person's own record of replaced credentials (#1434, SPEC 13.13): the notices they are owed (their own, and those of people in the projects they maintain) and their history, on responding's browser router.
// It is the signed-in person's own data and only ever read: there is no route to change or remove a record, so a session that holds the new credential cannot clear it. Nothing here holds a credential,
// and there is no Admin read of it (an Admin sees their own person's record like anyone's, and the log of Admin acts is the Admin log).
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { pageIn } from '../storage/projectRows.js';

export function mountCredentialBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;

  /** The signed-in person; the admin secret has no credentials of its own. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your credential history' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no credentials of its own: sign in with your own name and token' });
      return null;
    }
    return { id: v.personId };
  };

  browser.get('/credentials', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const { page, pageSize } = pageIn({ page: Number(req.query.page), pageSize: Number(req.query.pageSize) });
    const [owed, history] = await Promise.all([fleet.credentials.owedTo(me.id), fleet.storage.credentialHistory.listFor(me.id, { page, pageSize })]);
    res.json({
      ok: true,
      serverTime: fleet.now(),
      notices: owed.map((r) => ({ id: r.id, kind: r.kind, at: r.at, byName: r.byName, personName: r.personName, mine: r.personId === me.id, firstUsedAt: r.firstUsedAt, firstUsedDetail: r.firstUsedDetail, projects: r.projects })),
      history: { ...history, rows: history.rows.map((r) => ({ id: r.id, kind: r.kind, at: r.at, byName: r.byName, firstUsedAt: r.firstUsedAt, firstUsedDetail: r.firstUsedDetail })) },
    });
  }));
}
