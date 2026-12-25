// The requests to a project's maintainers, a maintainer's own acts on a project's memories, the asks to maintain a project and the notices of them, over HTTP (#1404, SPEC 13.3, 13.7, 13.11 and 13.13, DECISIONS 82 and 83).
// Two doors, one set of rules (`brainRequests.ts`):
// - the console, on responding's browser router (`/api/fleet/respond/brain`, a person's sign-in, `X-Podium-Respond: 1` on a change, `Cache-Control: no-store`): a member sends requests and asks to maintain, a maintainer
//   decides and acts, an Admin who is not a member reads the requests after a confirmation and decides nothing.
// - an agent, on the reporter port with the person's certificate (`/api/fleet/sessions/:id/brain`): the project is the session's own, never an argument, and every call goes through the brain's gate (the person, a live
//   session of theirs, the switches, the version window, the call rate and, for a write, a reporter at Read and write). A maintainer's agent acts only with the permission set in My reporters.
// A request, memory or project the reader may not read is answered as one that is not there. The words of every notice hold no memory text.
import type { Request, Response, Router } from 'express';
import { asyncHandler, type NamedParams } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { BrainError, type BrainReader } from '../storage/brainRows.js';
import { ReviewError } from '../storage/brainReviewRows.js';
import { OfferError } from '../storage/brainOfferRows.js';
import { IndexingError } from '../brain/brainSearch.js';
import { SAVE_RATES, type RateWindows } from '../brain/rateLimit.js';
import { CODE_STATUS, callOf, toolCall, withinRate } from './brainCall.js';
import { Refused, invalid } from './brainMemoryRoutes.js';
import { BrainRequests, agentActorOf, listQueryOf, type Actor } from './brainRequests.js';
import { projectRefusal } from '../admin/adminProjects.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';

const ID = /^\d{1,12}$/;
const REQUEST_BODY_LIMIT = '1mb';
const SMALL_BODY_LIMIT = '8kb';

/**
 * The console routes that take a memory's own text, which may be up to the memory's limits (a body of 100,000 characters and its resources): the request, its warnings, a maintainer's add, a change of a memory, an Import approval with its Review changes and a conflict's merged result. The browser
 * router's 64 KB parser leaves these to the `jsonBody` each route carries, because a body is parsed once, by whichever parser reaches it first. Every other console route keeps the 64 KB.
 */
const OWN_BODY = [
  { method: 'POST', path: /^\/brain\/projects\/\d{1,12}\/(requests|requests\/warnings|memories)$/ },
  { method: 'PUT', path: /^\/brain\/memories\/[^/]+$/ },
  { method: 'POST', path: /^\/brain\/offers\/[^/]+\/accept$/ },
  { method: 'POST', path: /^\/brain\/sync\/imports\/[^/]+\/approve$/ },
  { method: 'POST', path: /^\/brain\/sync\/conflicts\/[^/]+\/resolve$/ },
];
export const hasOwnBody = (req: Request): boolean => OWN_BODY.some((r) => r.method === req.method && r.path.test(req.path));

const REVIEW_STATUS = { invalid: 400, 'not-found': 404, 'no-run': 403, 'already-running': 409, 'already-decided': 409 } as const;
const OFFER_STATUS = { invalid: 400, 'not-found': 404, 'over-limit': 422, 'already-decided': 409 } as const;
const idOf =(v: unknown): number => (typeof v === 'string' && ID.test(v) ? Number(v) : 0);
const confirmed = (req: Request): boolean => req.query.confirm === '1';

/** What a refusal of any layer is: its status, `code` and words. Anything else is the server's own failure and is thrown on. */
export function refusal(err: unknown): { status: number; code: string; error: string; limit?: string; owner?: string; extra?: Record<string, unknown> } | null {
  if (err instanceof Refused) return { status: err.status, code: err.code, error: err.message, extra: err.extra };
  if (err instanceof BrainError) return { status: CODE_STATUS[err.code], code: err.code === 'version-mismatch' ? 'stale-request' : err.code, error: err.message, ...(err.limit ? { limit: err.limit } : {}) };
  if (err instanceof IndexingError) return { status: 503, code: 'indexing', error: err.message };
  if (err instanceof ReviewError) return { status: REVIEW_STATUS[err.code], code: err.code, error: err.message };
  if (err instanceof OfferError) return { status: OFFER_STATUS[err.code], code: err.code, error: err.message, ...(err.code === 'over-limit' ? { limit: 'offers' } : {}) };
  return null;
}

/** The console's door. */
export function consoleDoor(d: PeerDeps, h: BrowserHelpers) {
  const { fleet } = d;

  /** The signed-in person as an actor of the console. The admin secret names no one, so it is refused. Otherwise answers and returns null. */
  const actor = async (req: Request, res: Response): Promise<Actor | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see the requests', code: 'sign-in-required' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no requests of its own, and a read of a project by an Admin names the Admin: sign in with your own name and token', code: 'admin-read-needs-notice' });
      return null;
    }
    const mine = await fleet.storage.projects.projectsOf(v.personId);
    res.set('Cache-Control', 'no-store');
    return {
      personId: v.personId, name: v.name, surface: 'console', admin: v.admin, viewer: { name: v.name, actor: v.actor, admin: v.admin, personId: v.personId },
      reader: { personId: v.personId, projectId: null, memberOf: mine.map((p) => p.id), console: true, maintainerOf: mine.filter((p) => p.maintainer).map((p) => p.id) },
      author: { kind: 'person', id: String(v.personId), name: v.name }, toucher: { personId: v.personId }, agent: null,
    };
  };

  /** Runs a route's work for the signed-in person and answers a refusal with its code. */
  const run = (work: (a: Actor, req: Request, res: Response) => Promise<void>) =>
    asyncHandler(async (req, res) => {
      const a = await actor(req, res);
      if (!a) return;
      try {
        await work(a, req, res);
      } catch (err) {
        const r = refusal(err);
        if (!r) {
          if (projectRefusal(res, err)) return;
          throw err;
        }
        res.status(r.status).json({ ok: false, error: r.error, code: r.code, ...(r.limit ? { limit: r.limit } : {}), ...r.extra });
      }
    });
  return { run };
}

export function mountConsoleRequestRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;
  const requests = new BrainRequests(d);
  // For the signed-in viewer: the credential is read before anything else is done, and a refusal is answered with its code.
  const { run: viewer } = consoleDoor(d, h);

  const projectOf = (req: Request): number => {
    const id = idOf(req.params.projectId);
    if (id === 0) throw invalid('bad project id');
    return id;
  };

  // The Requests page of a project: a maintainer's list of all of them, a member's of their own (SPEC 13.8). An Admin who is not a member confirms first (`confirm=1`), which tells the maintainers while the read is open.
  browser.get('/brain/projects/:projectId/requests', viewer(async (a, req, res) => {
    const out = await requests.list(a, projectOf(req), listQueryOf(req.query), confirmed(req));
    res.json({ ok: true, project: out.scope.project, role: out.scope.role, readOnly: out.readOnly, counts: out.counts, total: out.total, page: out.page, pageSize: out.pageSize, rows: out.rows });
  }));

  // Every request in every project the person maintains (#1680): their own maintainer's list, so no confirmation and no Admin read.
  browser.get('/brain/requests', viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await requests.listMaintained(a, listQueryOf(req.query))) });
  }));

  browser.get('/brain/requests/:id', viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await requests.detail(a, String(req.params.id), confirmed(req))) });
  }));

  browser.post('/brain/projects/:projectId/requests', jsonBody({ limit: REQUEST_BODY_LIMIT }), viewer(async (a, req, res) => {
    const out = await requests.submit(a, projectOf(req), req.body);
    res.status(201).json({ ok: true, ...out });
  }));

  // What a text would be warned of before it is sent: no state changes.
  browser.post('/brain/projects/:projectId/requests/warnings', jsonBody({ limit: REQUEST_BODY_LIMIT }), viewer(async (a, req, res) => {
    res.json({ ok: true, ...(await requests.preview(a, projectOf(req), req.body)) });
  }));

  browser.post('/brain/requests/:id/decide', jsonBody({ limit: SMALL_BODY_LIMIT }), viewer(async (a, req, res) => {
    const out = await requests.decide(a, String(req.params.id), req.body);
    if (out.stale) return void res.status(409).json({ ok: false, code: 'stale-request', error: 'This request is out of date: the memory changed after it was made. Nothing was applied, and the request is closed as out of date. Its sender can send it again from the new version.', request: out.request });
    res.json({ ok: true, ...out });
  }));

  browser.post('/brain/requests/:id/withdraw', viewer(async (a, req, res) => {
    res.json({ ok: true, request: await requests.withdraw(a, String(req.params.id)) });
  }));

  // The sender opened the outcome of their request.
  browser.post('/brain/requests/:id/seen', viewer(async (a, req, res) => {
    await requests.seen(a, String(req.params.id));
    res.json({ ok: true });
  }));

  // A maintainer adds a project memory, or a copy of one of their own, at once (the console's own act; an agent's is `POST /requests`).
  browser.post('/brain/projects/:projectId/memories', jsonBody({ limit: REQUEST_BODY_LIMIT }), viewer(async (a, req, res) => {
    const body = { ...(req.body as Record<string, unknown> | undefined), action: 'add' };
    res.status(201).json({ ok: true, ...(await requests.apply(a, projectOf(req), body)) });
  }));

  // The lower-right notices of the requests, flags and asks (#1404): the person's outcomes not yet seen, and what the maintainers and Admins are told. Words only. The console reads it again each time the stream's
  // `access-notices` counter moves; its X hides a notice in this browser only.
  browser.get('/brain/project-notices', viewer(async (a, _req, res) => {
    res.json({ ok: true, serverTime: fleet.now(), notices: await fleet.projectNotices.owedTo(a.personId) });
  }));
}

/** What the gate of the brain's own calls is: the reader the access rules apply to. It also records the grant on `res.locals`. */
export type Gate = (req: Request, res: Response, write?: boolean) => Promise<BrainReader | null>;

/** The agent's door: the same service, with the session's person and agent as the actor. */
export function mountAgentRequestRoutes(router: Router, d: PeerDeps, gate: Gate, limits: RateWindows): void {
  const { logger } = d;
  const requests = new BrainRequests(d);
  const refuse = refuser(logger, 'brain.refused', { session: true });

  /** One tool call's work, for the agent behind the session: the brain's gate first (a person's certificate is checked before it, in the route), then the work, with its refusals answered as codes. */
  const handle = (work: (a: Actor, req: Request<NamedParams>, res: Response) => Promise<void>) =>
    asyncHandler(async (req, res) => {
      // Every call here is a readwrite tool (SPEC 13.7): a session its person set to Read is refused before anything is read.
      const reader = await gate(req, res, true);
      if (!reader) return;
      const a = agentActorOf(d, res, reader, req.params.id!);
      if (!a) return void res.status(404).json({ ok: false, error: 'No such session.', code: 'not-found' });
      res.set('Cache-Control', 'no-store');
      try {
        await work(a, req, res);
      } catch (err) {
        const r = refusal(err);
        if (!r) {
          if (projectRefusal(res, err)) return;
          throw err;
        }
        refuse(req, res, r.status, r.error, { code: r.code, ...(r.limit ? { limit: r.limit } : {}), ...r.extra });
      }
    });

  /** The session's project: the one its directory is in, and none is `no-project`. A tool names no project. */
  const projectOf = (a: Actor): number => {
    if (a.reader.projectId === null) throw new Refused(422, 'no-project', 'This directory has no project, so there are no requests here.');
    return a.reader.projectId;
  };

  /** Only a maintainer's agent with the permission reads a project's requests (SPEC 13.7). */
  const asMaintainer = async (a: Actor, projectId: number): Promise<void> => {
    if (!(await requests.maintains(a, projectId))) throw new Refused(403, 'not-a-maintainer', "Only a maintainer's agent with the permission set in My reporters reads the requests of a project and decides them.");
  };

  router.get('/sessions/:id/brain/requests', toolCall(logger, 'podium_brain_requests'), d.requireCertificate, handle(async (a, req, res) => {
    const projectId = projectOf(a);
    await asMaintainer(a, projectId);
    callOf(res).projectId = projectId;
    const out = await requests.list(a, projectId, listQueryOf(req.query), false);
    res.json({ ok: true, project: out.scope.project, counts: out.counts, total: out.total, page: out.page, pageSize: out.pageSize, rows: out.rows });
  }));

  router.get('/sessions/:id/brain/requests/:requestId', toolCall(logger, 'podium_brain_requests'), d.requireCertificate, handle(async (a, req, res) => {
    await asMaintainer(a, projectOf(a));
    // The log of the request, and who made the current version, are for the console's window: a tool's answer stays as it was (#1680).
    const { log: _log, currentBy: _currentBy, ...out } =await requests.detail(a, String(req.params.requestId), false);
    if (out.project.id !== a.reader.projectId) throw new Refused(404, 'not-found', 'No such request');
    res.json({ ok: true, ...out });
  }));

  // `podium_brain_request`: a member's request; a maintainer's agent with the permission makes the change at once, as a maintainer's act (SPEC 13.7).
  router.post('/sessions/:id/brain/requests', toolCall(logger, 'podium_brain_request'), d.requireCertificate, jsonBody({ limit: REQUEST_BODY_LIMIT }), handle(async (a, req, res) => {
    if (!withinRate(limits, `saves:${a.toucher.sessionId}`, SAVE_RATES, 'requests and saves from this session', refuse, req, res)) return;
    const projectId = projectOf(a);
    callOf(res).projectId = projectId;
    if (await requests.maintains(a, projectId)) {
      const out = await requests.apply(a, projectId, req.body);
      callOf(res).outcome = 'applied';
      return void res.status(out.changed ? 201 : 200).json({ ok: true, applied: true, ...out });
    }
    const out = await requests.submit(a, projectId, req.body);
    res.status(201).json({ ok: true, applied: false, ...out });
  }));

  router.post('/sessions/:id/brain/requests/:requestId/decide', toolCall(logger, 'podium_brain_approve'), d.requireCertificate, jsonBody({ limit: SMALL_BODY_LIMIT }), handle(async (a, req, res) => {
    const out = await requests.decide(a, String(req.params.requestId), req.body);
    if (out.stale) return void res.status(409).json({ ok: false, code: 'stale-request', error: 'This request is out of date: the memory changed after it was made. Nothing was applied, and the request is closed as out of date. Its sender can send it again from the new version.', request: out.request });
    res.json({ ok: true, ...out });
  }));

  router.post('/sessions/:id/brain/requests/:requestId/withdraw', toolCall(logger, 'podium_brain_request'), d.requireCertificate, handle(async (a, req, res) => {
    res.json({ ok: true, request: await requests.withdraw(a, String(req.params.requestId)) });
  }));
}
