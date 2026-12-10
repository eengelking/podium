// A person's own notices of the changes to a group's channel (#1488, DECISIONS 88 rule 9): the ones they are owed, and the acknowledgement of one (for the person removed, closing it), on responding's browser router.
// It is the signed-in person's own data. The admin secret has no person, so it is refused. A notice holds a group's name, a person's name and who did it, never a message, so there is no Admin read of it to tell anyone of.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { adminWho } from './credentialReplacements.js';
import { cut } from './groupNotices.js';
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
    // A removal from a group that has a channel is one notice with the access notice of the same change (`/access-notices`): it is not listed twice.
    const merged = new Set((await fleet.accessNotices.owedTo(me.id)).merged);
    const owed = (await fleet.groupNotices.owedTo(me.id)).filter((n) => !merged.has(n.changeId));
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
        hasChannel: n.hasChannel,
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

  // The notices of a change to who can read a project, and the join, read and leave alert, the person is owed (#1433): Info when access is given or kept, Warning when it is taken from others and Critical for the
  // person's own loss, the alert Critical with its stays line and no way to dismiss it. The console reads it again each time the stream's `access-notices` counter moves, and hides a notice by its id in that
  // browser. A removal from a group that has a channel is one notice here, with `acknowledge` naming the group notice to close with it. Words only: a project, a group, a person and who did it, never a memory.
  const json = jsonBody({ limit: '1kb' });

  browser.get('/access-notices', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const owed = await fleet.accessNotices.owedTo(me.id);
    res.json({ ok: true, serverTime: fleet.now(), notices: owed.notices, alerts: owed.alerts, projectReads: await fleet.projectReads.readsOf(me.id) });
  }));

  // The person closes the notice of one read of a project that ended (#1433). The body names the read: its thread, the Admin and the start, as the feed gave them.
  browser.post('/project-reads/seen', json, asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as { thread?: unknown; admin?: unknown; startedAt?: unknown };
    if (typeof b.thread !== 'string' || b.thread.length > 300 || typeof b.admin !== 'string' || b.admin.length < 1 || b.admin.length > 80 || typeof b.startedAt !== 'number' || !Number.isSafeInteger(b.startedAt)) {
      return void res.status(400).json({ ok: false, error: 'thread, admin and startedAt name the read', code: 'bad-read' });
    }
    if (!(await fleet.projectReads.seen(me.id, b.thread, b.admin, b.startedAt))) return void res.status(404).json({ ok: false, error: 'no such notice', code: 'not-found' });
    res.json({ ok: true });
  }));

  // An Admin's reads of the group channels the person is in (#1433, decided B1): live now (Critical while it lasts; `until` is when it lapses unless the Admin reads on) and ended and not yet closed (Info, which the
  // person may close). The channel row's "Admin reading" tag is `adminReading` of the Chat list. Never any text: the channel, the Admin and the time.
  browser.get('/group-channel-reads', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const got = await fleet.chat.groupChannels.readsOf(me.id);
    res.json({
      ok: true,
      serverTime: fleet.now(),
      live: got.live.map((r) => ({ groupId: r.groupId, group: r.group, admin: r.admin, since: r.since, until: r.until, severity: 'critical', text: `${adminWho(r.admin)} is reading the channel ${cut(r.group)}.` })),
      ended: got.ended.map((r) => ({ groupId: r.groupId, group: r.group, admin: r.admin, startedAt: r.startedAt, endedAt: r.lastSeenAt, severity: 'info', text: `${adminWho(r.admin)} read the channel ${cut(r.group)}.` })),
    });
  }));

  browser.post('/group-channel-reads/seen', json, asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const b = (req.body ?? {}) as { groupId?: unknown; admin?: unknown; startedAt?: unknown };
    if (typeof b.groupId !== 'number' || !Number.isSafeInteger(b.groupId) || b.groupId < 1 || typeof b.admin !== 'string' || b.admin.length < 1 || b.admin.length > 80 || typeof b.startedAt !== 'number' || !Number.isSafeInteger(b.startedAt)) {
      return void res.status(400).json({ ok: false, error: 'groupId, admin and startedAt name the read', code: 'bad-read' });
    }
    if (!(await fleet.chat.groupChannels.seenRead(me.id, b.groupId, b.admin, b.startedAt))) return void res.status(404).json({ ok: false, error: 'no such notice', code: 'not-found' });
    fleet.accessNoticesChanged();
    res.json({ ok: true });
  }));
}
