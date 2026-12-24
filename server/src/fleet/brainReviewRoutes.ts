// The reviewer over HTTP (#1407, SPEC 13.6, 13.7 and 13.11). Two doors, one set of rules (`brainReview.ts`):
// - the console, on responding's browser router (`/api/fleet/respond/brain`, a person's sign-in, `X-Podium-Respond: 1` on a change, `Cache-Control: no-store`): the Reviewer switch, starting and ending a run and reading,
//   approving and rejecting the proposals of the person's own runs. The admin secret names no one, so it is refused, and an Admin who is signed in is a person like any other here: there is no Admin-run review and no Admin
//   read of anyone's proposals, so nothing here needs the notice an Admin read of a person's content carries.
// - an agent, on the reporter port with the person's certificate (`/api/fleet/sessions/:id/brain/review`): the queue and the proposals, behind the brain's own gate (a reporter at Read and write) and then the run bound to this
//   one session, so that every other session is `no-run`. The calls are `podium_brain_review_*` tools, which the Activity feed, its history and a recording leave out like every brain tool.
import type { Request, Response, Router } from 'express';
import { asyncHandler, type NamedParams } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { callOf, toolCall } from './brainCall.js';
import { invalid } from './brainMemoryRoutes.js';
import { BrainRequests, agentActorOf, type Actor } from './brainRequests.js';
import { BrainReviewService } from './brainReview.js';
import { consoleDoor, refusal, type Gate } from './brainRequestRoutes.js';
import { projectRefusal } from '../admin/adminProjects.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';

const ID = /^\d{1,12}$/;
const SMALL_BODY_LIMIT = '8kb';
const PROPOSAL_BODY_LIMIT = '1mb';


/** The console's door. */
export function mountConsoleReviewRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const review = new BrainReviewService(d, new BrainRequests(d));
  const { run: viewer } = consoleDoor(d, h);
  const projectOf = (req: Request): number => {
    const id = ID.test(String(req.params.projectId)) ? Number(req.params.projectId) : 0;
    if (id === 0) throw invalid('bad project id');
    return id;
  };

  // The person's Reviewer switch: off until they turn it on, and turning it off ends their open runs.
  browser.get('/brain/settings', viewer(async (a, _req, res) => {
    res.json({ ok: true, ...(await review.settings(a)) });
  }));
  browser.put('/brain/settings', jsonBody({ limit: SMALL_BODY_LIMIT }), viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await review.setReviewer(a, req.body)), brainOn: (await review.settings(a)).brainOn });
  }));

  // What starting a run asks and shows: the person's live sessions in the project that can do it, what a run may read and how much there is, and the run that is open.
  browser.get('/brain/projects/:projectId/review', viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await review.preview(a, projectOf(req))) });
  }));

  browser.post('/brain/review/runs', jsonBody({ limit: SMALL_BODY_LIMIT }), viewer(async (a, req, res) => {
    res.status(201).json({ ok: true, run: await review.start(a, req.body) });
  }));
  browser.get('/brain/review/runs', viewer(async (a, req, res) => {
    const project = typeof req.query.projectId === 'string' ? (ID.test(req.query.projectId) ? Number(req.query.projectId) : 0) : null;
    if (project === 0) throw invalid('bad project id');
    res.json({ ok: true, runs: await review.runs(a, project) });
  }));
  browser.delete('/brain/review/runs/:id', viewer(async (a, req, res) => {
    res.json({ ok: true, run: await review.end(a, String(req.params.id)) });
  }));

  browser.get('/brain/review/proposals', viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await review.list(a, req.query)) });
  }));
  browser.get('/brain/review/proposals/:id', viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await review.detail(a, String(req.params.id))) });
  }));
  browser.post('/brain/review/proposals/:id', jsonBody({ limit: SMALL_BODY_LIMIT }), viewer(async (a, req, res) => {
    const out = await review.decide(a, String(req.params.id), req.body);
    res.json({ ok: true, ...out });
  }));
}

/** The agent's door: the brain's gate, then the one run this session is bound to. */
export function mountAgentReviewRoutes(router: Router, d: PeerDeps, gate: Gate): void {
  const { logger } = d;
  const review = new BrainReviewService(d, new BrainRequests(d));
  const refuse = refuser(logger, 'brain.refused', { session: true });

  /**
   * One tool call's work. The brain's gate first, for a readwrite tool: a reporter its person set to Read, or a brain that went off, ends the run of this session at once (SPEC 13.6: turning the Reviewer or the reporter's mode
   * off ends the run at the next call). Then the actor, the run and the work, with its refusals answered as codes.
   */
  const handle = (work: (a: Actor, run: Awaited<ReturnType<BrainReviewService['runFor']>>, req: Request<NamedParams>, res: Response) => Promise<void>) =>
    asyncHandler(async (req, res) => {
      const reader = await gate(req, res, true);
      if (!reader) {
        const outcome = callOf(res).outcome;
        if (outcome === 'brain-off' || outcome === 'read-only') await review.endSessionRun(String(req.params.id), 'off');
        return;
      }
      const a = agentActorOf(d, res, reader, req.params.id!);
      if (!a) return void res.status(404).json({ ok: false, error: 'No such session.', code: 'not-found' });
      res.set('Cache-Control', 'no-store');
      try {
        await work(a, await review.runFor(a), req, res);
      } catch (err) {
        const r = refusal(err);
        if (!r) {
          if (projectRefusal(res, err)) return;
          throw err;
        }
        refuse(req, res, r.status, r.error, { code: r.code, ...(r.limit ? { limit: r.limit } : {}), ...r.extra });
      }
    });

  // `podium_brain_review_queue`: the next memories the run may look at, oldest unreviewed first, with why each is queued.
  router.get('/sessions/:id/brain/review/queue', toolCall(logger, 'podium_brain_review_queue'), d.requireCertificate, handle(async (a, run, req, res) => {
    callOf(res).projectId = run.projectId;
    res.json({ ok: true, ...(await review.queue(a, run, req.query.limit)) });
  }));

  // `podium_brain_review_propose`: a proposal against one memory, which changes nothing until its starter approves it in the console.
  router.post('/sessions/:id/brain/review/proposals', toolCall(logger, 'podium_brain_review_propose'), d.requireCertificate, jsonBody({ limit: PROPOSAL_BODY_LIMIT }), handle(async (a, run, req, res) => {
    callOf(res).projectId = run.projectId;
    const out = await review.propose(a, run, req.body);
    res.status(201).json({ ok: true, ...out });
  }));

  // The reviewer says the run is done.
  router.delete('/sessions/:id/brain/review/run', toolCall(logger, 'podium_brain_review_queue'), d.requireCertificate, handle(async (a, run, _req, res) => {
    callOf(res).projectId = run.projectId;
    res.json({ ok: true, run: await review.finish(a, run) });
  }));
}
