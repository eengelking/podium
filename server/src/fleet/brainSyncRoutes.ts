// The reporter's routes of a sync of the brain with a harness's memory files (#1408, SPEC 13.5 and 13.11): `POST /sync/plan`, `GET /sync/versions/:versionId`, `POST /sync/push`, `/sync/conflicts`, `/sync/uploads` and
// `/sync/confirm`, on the reporter port with the person's certificate. `brainRoutes.ts` mounts them behind its gate (the person, their live session, the switches, the version window and the rate), so no argument names a
// person, an agent or a project. They are the signed-in person's own data: the admin secret has no person and is refused `no-person`, and an Admin who is not the session's person is told the session is not found, so
// no Admin reads a file's text through them and there is no notice to give (PROJECT.md, "An Admin Never Reads in Silence"). A reporter at Read, or whose sync direction is `pull`, can never push, store a conflict's local side or
// trash a memory; one whose direction is `off`, or whose mode is `memory`, is refused `brain-off`.
import type { Request, Response, Router } from 'express';
import { asyncHandler, type NamedParams } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { CODE_STATUS, toolCall } from './brainCall.js';
import { SYNC_RATES, type Rate } from '../brain/rateLimit.js';
import { IndexingError } from '../brain/brainSearch.js';
import { BrainError, type BrainReader } from '../storage/brainRows.js';
import type { BrainGrant } from '../brain/switches.js';
import type { PeerDeps } from './peerRoutes.js';
import { Refused } from './brainMemoryRoutes.js';
import { conflictIn, confirmIn, planIn, pushIn, uploadIn, type SyncCaller } from './brainSync.js';

type Gate = (req: Request, res: Response, write?: boolean, rates?: readonly Rate[]) => Promise<BrainReader | null>;

/** A plan names up to 1000 files and entries by hash, and a push or an upload holds records: the bodies are bounded by the limits of a memory, with room for 1000 of them in a list. */
const PLAN_BODY = '2mb';
const RECORD_BODY = '1mb';
const LIST_BODY = '16mb';

export function mountBrainSyncRoutes(router: Router, d: PeerDeps, gate: Gate): void {
  const { fleet, logger } = d;
  const refuse = refuser(logger, 'brain.refused', { session: true });
  const sync = fleet.brainSync;

  const failed = (req: Request, res: Response, err: unknown): void => {
    if (err instanceof IndexingError) return void res.set('Retry-After', String(err.retryAfter)).status(503).json({ ok: false, error: err.message, code: 'indexing' });
    if (err instanceof BrainError) return refuse(req, res, CODE_STATUS[err.code], err.message, { code: err.code, ...(err.limit ? { limit: err.limit } : {}) });
    if (err instanceof Refused) return refuse(req, res, err.status, err.message, { code: err.code });
    throw err;
  };

  /**
   * One call of the sync: the gate (`write` for a call that saves and so is refused `read-only` at Read), then the sync's own direction, then the work. `needs` is what the call needs of the direction: `any` is `pull` or `both`,
   * `both` is a call that uploads, and `trash` lets the work check that itself because only a confirm that trashes needs it.
   */
  const handle = (needs: 'any' | 'both' | 'import', work: (req: Request<NamedParams>, res: Response, c: SyncCaller) => Promise<void>) =>
    asyncHandler(async (req, res) => {
      const reader = await gate(req, res, needs === 'both', SYNC_RATES);
      if (!reader) return;
      const sessionId = req.params.id!;
      const live = fleet.peers.messages.live(sessionId);
      if (!live) return void res.status(404).json({ ok: false, error: 'No such session.', code: 'not-found' });
      const grant = (res.locals as { brainGrant?: BrainGrant }).brainGrant!;
      const agent = { id: String(live.agentId), name: live.name };
      const c: SyncCaller = { reader, grant, author: { kind: 'agent', ...agent }, brain: fleet.brainFor({ personId: reader.personId, agent, sessionId }) };
      res.set('Cache-Control', 'no-store');
      try {
        const refusal = await sync.refusal(c, needs === 'both');
        // A reporter in memory mode, where no sync runs, may upload the list of its memory files once, when its person asked it to (#1411, SPEC 13.12).
        const asked = refusal !== null && needs === 'import' && c.grant.mode === 'memory' && (req.body as { kind?: unknown } | undefined)?.kind === 'import' && (await sync.importAsked(c));
        if (refusal && !asked) throw refusal;
        await work(req, res, c);
      } catch (err) {
        failed(req, res, err);
      }
    });

  const plan = handle('any', async (req, res, c) => void res.json(await sync.plan(c, planIn(req.body))));
  router.post('/sessions/:id/brain/sync/plan', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, jsonBody({ limit: PLAN_BODY }), plan);

  const version = handle('any', async (req, res, c) => void res.json(await sync.version(c, String(req.params.versionId))));
  router.get('/sessions/:id/brain/sync/versions/:versionId', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, version);

  const push = handle('both', async (req, res, c) => {
    const out = await sync.push(c, pushIn(req.body));
    res.status(out.created ? 201 : 200).json(out);
  });
  router.post('/sessions/:id/brain/sync/push', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, jsonBody({ limit: RECORD_BODY }), push);

  const conflict = handle('both', async (req, res, c) => void res.json(await sync.conflict(c, conflictIn(req.body))));
  router.post('/sessions/:id/brain/sync/conflicts', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, jsonBody({ limit: RECORD_BODY }), conflict);

  // The list of a first or a paused sync is stored for the person to approve, and is allowed at Read: a dry run only shows what would be done.
  const uploads = handle('import', async (req, res, c) => {
    const out = await sync.uploadList(c, uploadIn(req.body));
    // The person's console is told, with a counter and nothing else, so its Import page reads again (#1411).
    void fleet.brainChanged([]);
    res.status(201).json(out);
  });
  router.post('/sessions/:id/brain/sync/uploads', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, jsonBody({ limit: LIST_BODY }), uploads);

  // A confirm moves mirrors, which a pull does too; only a confirm that trashes is a write, and is refused `read-only` at Read and `brain-off` in pull.
  const confirm = handle('any', async (req, res, c) => {
    const body = confirmIn(req.body);
    if (body.trashed.length > 0) {
      const ro = fleet.brain.writeRefusal(c.grant);
      if (ro) throw new Refused(ro.status, ro.code, ro.error);
      const refusal = await sync.refusal(c, true);
      if (refusal) throw refusal;
    }
    res.json(await sync.confirm(c, body));
  });
  router.post('/sessions/:id/brain/sync/confirm', toolCall(logger, 'podium_brain_sync'), d.requireCertificate, jsonBody({ limit: RECORD_BODY }), confirm);
}
