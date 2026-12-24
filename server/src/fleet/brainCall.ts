// The event each brain tool call leaves in the server's log (#1398, SPEC 13.7): the tool, the person, the session, the project, the memory ids, the outcome and the duration, and never a memory's text or a query
// (PATTERNS, "Logging takes named fields, never a body"). It is written when the answer is sent, so a call that was refused is on record like one that worked.
import type { Request, RequestHandler, Response } from 'express';
import type { Logger } from '../logging/logger.js';
import type { NamedParams } from './asyncHandler.js';
import type { refuser } from './routeGate.js';
import type { Rate, RateWindows } from '../brain/rateLimit.js';

/** A memory or resource id as a path or a body gives it: the store's ids are UUIDs, and anything else is no memory, and is not written to a log. */
export const MEMORY_ID = /^[0-9a-fA-F-]{8,64}$/;

/** The status of each refusal of the brain's own (SPEC 13.11). */
export const CODE_STATUS = { invalid: 400, 'not-found': 404, 'version-mismatch': 409, 'over-limit': 422, pinned: 409 } as const;

export type BrainTool =
  | 'podium_brain_search'
  | 'podium_brain_tags'
  | 'podium_brain_load'
  | 'podium_brain_get'
  | 'podium_brain_resource'
  | 'podium_brain_save'
  | 'podium_brain_delete'
  | 'podium_brain_checked'
  | 'podium_brain_vote'
  | 'podium_brain_flag'
  | 'podium_brain_request'
  | 'podium_brain_requests'
  | 'podium_brain_approve'
  | 'podium_brain_review_queue'
  | 'podium_brain_review_propose'
  | 'podium_brain_sync';

/** Counts one call of `key` against its rate limit (SPEC 13.7). Over it, answers `429` with `Retry-After`, counts nothing and returns false. `what` names what there were too many of. */
export function withinRate(limits: RateWindows, key: string, rates: readonly Rate[], what: string, refuse: ReturnType<typeof refuser>, req: Request, res: Response): boolean {
  const wait = limits.take(key, rates);
  if (wait === 0) return true;
  res.set('Retry-After', String(wait));
  refuse(req, res, 429, `Too many ${what}: wait ${wait} seconds and try again.`, { code: 'rate-limited' });
  return false;
}

/** What the handler fills in as it learns it. */
interface BrainCall {
  personId: number | null;
  projectId: number | null;
  memoryIds: string[];
  /** `ok` when left null and the answer is not a refusal; else a word of the handler's, or the `code` of the refusal. */
  outcome: string | null;
}

/** The record of the call being answered; a route that is not a tool call has a record no one reads. */
export function callOf(res: Response): BrainCall {
  const locals = res.locals as { brainCall?: BrainCall };
  return (locals.brainCall ??= { personId: null, projectId: null, memoryIds: [], outcome: null });
}

export function toolCall(logger: Logger, tool: BrainTool): RequestHandler<NamedParams> {
  return (req: Request<NamedParams>, res, next) => {
    const call = callOf(res);
    const began = Date.now();
    const memoryId = req.params.memoryId;
    if (memoryId !== undefined && MEMORY_ID.test(memoryId)) call.memoryIds.push(memoryId);
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      const refused = body as { ok?: unknown; code?: unknown } | null;
      if (refused?.ok === false && typeof refused.code === 'string') call.outcome = refused.code;
      return json(body);
    };
    res.once('finish', () => {
      const outcome = call.outcome ?? (res.statusCode < 400 ? 'ok' : String(res.statusCode));
      logger.info('brain.call', `podium: ${tool} answered ${outcome}`, {
        tool, person_id: call.personId, session_id: req.params.id ?? null, project_id: call.projectId, memory_ids: call.memoryIds.join(','), outcome, status: res.statusCode, duration_ms: Date.now() - began,
      });
    });
    next();
  };
}
