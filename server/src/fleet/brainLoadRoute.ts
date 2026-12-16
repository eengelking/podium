// The session-start load of `memory` mode (#1430, SPEC 13.12 "When a session starts"). The reporter asks once for the summaries (name and description, never a body) of what its session may read: the person's own memories of the
// session's project, their Global ones, and the project's, pinned first and then by weight. The reporter cuts the list to its own byte budget and says how many were left out. This is the person's own read through their reporter, on
// the reporter port with the person's certificate, and the whole load is one `session-load` entry in the memory log (ids, never text), so it is on record like a search. No Admin reads anything here, so there is no notice to give.
import type { Request, Response, Router } from 'express';
import type { BrainLoadAnswer, BrainLoadItem } from '../../../plugin/core/protocol.js';
import { asyncHandler } from './asyncHandler.js';
import { toolCall } from './brainCall.js';
import { LOG_LOADED_MAX, type BrainReader } from '../storage/brainRows.js';
import type { BrainGrant } from '../brain/switches.js';
import type { PeerDeps } from './peerRoutes.js';

/** The most summaries one load carries: far more than the reporter's byte budget fits, so that the reporter, which cuts, never runs out of list. */
const LOAD_MAX = 200;
/** What each list asks the store for at most (the store's page limit). */
const LIST_PAGE = 100;

type Gate = (req: Request, res: Response, write?: boolean) => Promise<BrainReader | null>;

const round2 = (n: number): number => Math.round(n * 100) / 100;

export function mountBrainLoadRoute(router: Router, d: PeerDeps, reader: Gate): void {
  const { fleet, logger } = d;

  router.get('/sessions/:id/brain/load', toolCall(logger, 'podium_brain_load'), d.requireCertificate, asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    const grant = (res.locals as { brainGrant?: BrainGrant }).brainGrant;
    const session = String(req.params.id);
    // Only `memory` mode takes the harness's place. In `sync` mode the brain's files do that and nothing is loaded.
    if (grant?.mode !== 'memory') return void res.set('Cache-Control', 'no-store').json({ ok: true, mode: grant?.mode ?? 'sync', project: null, items: [], total: 0 } satisfies BrainLoadAnswer);
    const brain = fleet.brainFor({ personId: who.personId, sessionId: session });
    const project = who.projectId !== null && who.memberOf.includes(who.projectId) ? who.projectId : null;
    const page = { page: 1, pageSize: LIST_PAGE };
    const weightOf = (id: string): number => fleet.brainSearch.index.weightAt(id, fleet.now());
    // Three lists: the person's own memories of the project, their Global ones, and the project's. Each is the store's, under the access rules of SPEC 13.3.
    const lists = await Promise.all([
      ...(project === null ? [] : [brain.listReadable(who, { sort: 'weight', kind: 'personal', project }, page, weightOf), brain.listReadable(who, { sort: 'weight', kind: 'project', project }, page, weightOf)]),
      brain.listReadable(who, { sort: 'weight', kind: 'personal', project: null }, page, weightOf),
    ]);
    const all = lists.flatMap((l) => l.rows);
    // A project memory that enough people flagged is hidden from its members and their agents until a maintainer clears the flags.
    const rows = all.filter((m) => !m.hidden);
    const total = lists.reduce((n, l) => n + l.total, 0) - (all.length - rows.length);
    const items: BrainLoadItem[] = rows
      .map((m) => ({
        id: m.id, kind: m.kind, projectId: m.projectId, type: m.type, state: m.state === 'flagged' ? ('flagged' as const) : ('active' as const), name: m.name, description: m.description, tags: m.tags, pinned: m.pinnedAt !== null,
        weight: round2(weightOf(m.id)), writtenBy: { kind: (m.writtenBy.split(':')[0] ?? 'person') as BrainLoadItem['writtenBy']['kind'], name: m.writtenByName },
      }))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.weight - a.weight || (a.id < b.id ? -1 : 1))
      .slice(0, Math.min(LOAD_MAX, LOG_LOADED_MAX));
    brain.sessionLoaded({ sessionId: session, ownerId: who.personId, projectId: project, loaded: items.map((i) => i.id), shown: items.flatMap((i) => (i.kind === 'project' && i.projectId !== null ? [{ id: i.id, projectId: i.projectId }] : [])), now: fleet.now() });
    const projectName = project === null ? null : ((await fleet.storage.projects.projectOfSession(session))?.name ?? null);
    // The person asked this reporter to list its memory files once (#1411): the answer says so, and the reporter's upload ends the ask.
    const asked = grant.reporterKey ? (await brain.importAskOf(grant.reporterKey))?.personId === who.personId : false;
    const answer: BrainLoadAnswer = { ok: true, mode: 'memory', project: project === null ? null : { id: project, name: projectName ?? '' }, items, total, ...(asked ? { importAsked: true as const } : {}) };
    res.set('Cache-Control', 'no-store').json(answer);
  }));
}
