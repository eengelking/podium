// What a session was shown from the reporter's offline copy (#1406, #1432, SPEC 13.12). In `memory` mode a reporter that cannot reach Podium answers a load, a search or an open from its copy, and the server sees none of it. The
// reporter notes what it served (the session, the way, the project and the memory ids, never any text) and sends the notes here when Podium is back. The server writes them into the record of what a session was shown, the one
// an Admin's read of the session is checked against, so the maintainers of a project are told even of a session that was shown its memories while it was offline.
//
// Only the person's own sessions are taken, and only for a project they are a member of now: a note about another person's session, or about a project the person cannot read, is dropped. Whatever is dropped, the reporter is
// told the notes were taken, so that it does not send them again. A memory that is a person's own is dropped too, because the record names project memories only.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { LOG_LOADED_MAX, type BrainReader } from '../storage/brainRows.js';
import type { PeerDeps } from './peerRoutes.js';

type Gate = (req: Request, res: Response, write?: boolean) => Promise<BrainReader | null>;

/** The most notes one call carries, which is what the reporter keeps (`SHOWN_MAX` in `plugin/core/brainOffline.ts`). */
const NOTES_MAX = 500;
/** The longest session id taken: the store's own ids are far shorter. */
const SESSION_ID_MAX = 200;
/** A memory id as the store makes it, and nothing else, so that no text reaches the record. */
const MEMORY_ID = /^[0-9a-fA-F-]{8,64}$/;
const BODY_LIMIT = 1_000_000;

interface Note {
  session: string;
  at: number;
  projectId: number;
  ids: string[];
}

/** The note a body names, or null when it is not one. */
function noteOf(v: unknown): Note | null {
  if (typeof v !== 'object' || v === null) return null;
  const r = v as Record<string, unknown>;
  if (typeof r.session !== 'string' || r.session === '' || r.session.length > SESSION_ID_MAX) return null;
  if (!Number.isSafeInteger(r.at) || !Number.isSafeInteger(r.projectId) || (r.projectId as number) < 1) return null;
  if (!Array.isArray(r.ids) || r.ids.length > LOG_LOADED_MAX || !r.ids.every((i) => typeof i === 'string' && MEMORY_ID.test(i))) return null;
  return { session: r.session, at: r.at as number, projectId: r.projectId as number, ids: r.ids as string[] };
}

export function mountBrainShownRoute(router: Router, d: PeerDeps, reader: Gate): void {
  const { fleet } = d;

  router.post('/sessions/:id/brain/shown', d.requireCertificate, jsonBody({ limit: BODY_LIMIT }), asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    const body = req.body as { notes?: unknown } | undefined;
    if (!Array.isArray(body?.notes) || body.notes.length > NOTES_MAX) return void res.status(400).json({ ok: false, error: `notes is a list of at most ${NOTES_MAX} notes of what a session was shown`, code: 'invalid' });
    const notes = body.notes.map(noteOf);
    if (notes.some((n) => n === null)) return void res.status(400).json({ ok: false, error: 'a note names a session, a time, a project and the memory ids', code: 'invalid' });
    const projects = new Set((await fleet.storage.projects.projectsOf(who.personId)).map((p) => p.id));
    const owned = new Map<string, boolean>();
    let taken = 0;
    for (const n of notes as Note[]) {
      if (!projects.has(n.projectId) || n.ids.length === 0) continue;
      if (!owned.has(n.session)) owned.set(n.session, (await fleet.db.getSession(n.session))?.owner_id === who.personId);
      if (!owned.get(n.session)) continue;
      // A memory that is a person's own is no project memory; one that is gone (purged, tombstoned) was a project memory when it was shown, and is kept.
      const brain = fleet.brainFor({ personId: who.personId });
      const headers = await Promise.all(n.ids.map((id) => brain.memoryHeader(id)));
      const items = n.ids.flatMap((id, i) => (headers[i] === undefined || headers[i]!.kind === 'project' ? [{ id, projectId: n.projectId }] : []));
      if (items.length === 0) continue;
      fleet.noteShown({ sessionId: n.session, t: Math.min(n.at, fleet.now()), items });
      taken += items.length;
    }
    res.set('Cache-Control', 'no-store').json({ ok: true, taken });
  }));
}
