// The brain's switches over HTTP (#1395, SPEC 13.1 and 13.11). The reporter's call, on the reporter port with the person's certificate, answers what a session may do with the brain now, or why it may not, with the
// `code` of 13.11 (`brain-off` or `no-person`). The person's own routes, on responding's browser router, read and set the mode of each of their reporters and the permission for an agent to act as maintainer.
// They are the signed-in person's own data: there is no Admin read of them, so nothing here needs the notice an Admin read of a person's content carries.
import type { Request, Response, Router } from 'express';
import { BRAIN_MODES, brainModeOf, type BrainMode, type MachineInfo } from '../../../plugin/core/protocol.js';
import { BRAIN_ACCESS, SYNC_DIRECTIONS, type BrainAccess, type SyncDirection } from '../storage/types.js';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { NO_PERSON_WORDS, type BrainGrant, type BrainRefusal } from '../brain/switches.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { BrainError, CLEAR_REASON_MIN, FLAG_REASON_MAX, type BrainReader, type BrainType, type LogEntry } from '../storage/brainRows.js';
import type { Paged } from '../storage/rows.js';
import { IndexingError } from '../brain/brainSearch.js';
import { AGENT_REASONS, PERSON_REASONS, type AgentReason } from '../brain/brainWeights.js';
import type { VoteReason } from '../storage/brainWeight.js';
import { CALL_RATES, FLAG_RATES, RateWindows, type Rate } from '../brain/rateLimit.js';
import { brainRefusal } from './brainWindow.js';
import { CODE_STATUS, MEMORY_ID, callOf, toolCall, withinRate } from './brainCall.js';
import { secretPatternNames } from './secretPatterns.js';
import { mountBrainMemoryRoutes } from './brainMemoryRoutes.js';
import { mountBrainConsoleRoutes } from './brainConsoleRoutes.js';
import { mountBrainLoadRoute } from './brainLoadRoute.js';
import { mountBrainShownRoute } from './brainShownRoute.js';
import { mountBrainSyncRoutes } from './brainSyncRoutes.js';
import { mountBrainSyncConsoleRoutes } from './brainSyncConsoleRoutes.js';
import { folderNeedsOf, mountBrainSyncFolderRoutes } from './brainSyncFolderRoutes.js';
import { REFUSED_WORDS, isRefused, reporterRefused } from './refusedReporters.js';
import { reporterKind } from './reporterNames.js';
import { BrainRequests, agentActorOf, consoleActorOf, type Actor } from './brainRequests.js';
import { mountAgentRequestRoutes, mountConsoleRequestRoutes } from './brainRequestRoutes.js';
import { mountAgentReviewRoutes, mountConsoleReviewRoutes } from './brainReviewRoutes.js';
import { mountConsoleOfferRoutes } from './brainOfferRoutes.js';
import { mountProjectStateRoutes } from './brainProjectRoutes.js';
import type { Toucher } from '../brain/memoryLog.js';
import { mountMemoryNoticeRoutes } from './memoryNoticeRoutes.js';
import type { SessionRow } from '../storage/rows.js';
import { ACCESS_ALERT_SHOWN_MS } from '../storage/accessAlertRows.js';
import type { ChatViewer } from './chatTypes.js';
import type { ReadMark } from './chatAdminReads.js';
import type { ProjectWhat } from './projectReadWords.js';
import { recordAlertWords } from './accessNotices.js';

const BRAIN_TYPE_NAMES = ['user', 'feedback', 'project', 'reference'] as const;

/** The shared words of a refusal that is not one of the brain's own codes. */
const NOT_FOUND = { ok: false, error: 'No such session.', code: 'not-found' } as const;

const NO_PERSON: BrainRefusal = { ok: false, status: 403, code: 'no-person', error: NO_PERSON_WORDS };

/** The reporter's call: what this session may do with the brain, now. Every later route of the brain goes through the same `decide`. */
export function mountBrainRoutes(router: Router, d: PeerDeps): void {
  const { fleet, logger } = d;
  const refuse = refuser(logger, 'brain.refused', { session: true });
  const limits = new RateWindows(fleet.now);
  const requests = new BrainRequests(d);

  /** The three-version window (SPEC 13.7): every brain call is judged by the version the session's reporter sent. The reporter's name only chooses the words that say how to update. */
  const outdated = async (row: SessionRow, personId: number, reporterKey: string) => {
    if (!brainRefusal({ version: row.reporter_version })) return null;
    const name = (await fleet.peers.reporters.ofOwner(personId)).find((r) => r.key === reporterKey)?.reporterName;
    return brainRefusal({ name, version: row.reporter_version });
  };

  router.get('/sessions/:id/brain/status', d.requireCertificate, asyncHandler(async (req, res) => {
    const row = await fleet.db.getSession(req.params.id!);
    const id = d.identityOf(res);
    const no = (out: BrainRefusal): void => refuse(req, res, out.status, out.error, { code: out.code });
    // A credential that is not a person's (no sign-in on the server) has no person behind it, whatever session it names.
    if (id.kind !== 'person') {
      return void no(NO_PERSON);
    }
    // A session that is not there or has ended is not found. One that belongs to no one has no person behind it. Another person's is not found either, so no one learns that it exists.
    if (!row || !fleet.isLive(row.id)) return void res.status(404).json(NOT_FOUND);
    if (row.owner_id !== null && row.owner_id !== id.person.id) return void res.status(404).json(NOT_FOUND);
    const out = await fleet.brain.decide(row.id, row.owner_id);
    if (!out.ok) return void no(out);
    const old = await outdated(row, out.personId, out.reporterKey);
    if (old) return void refuse(req, res, old.status, old.error, { code: old.code });
    // How many project memories the session's person may read in its project (SPEC 13.7), a count and never a memory: null without a project or without membership of it, which is not a count of 0.
    const project = await fleet.storage.projects.projectOfSession(row.id);
    const projectId = project?.projectId ?? null;
    const member = projectId !== null && (await fleet.storage.projects.projectsOf(out.personId)).some((p) => p.id === projectId);
    const projectMemoryCount = member ? (await fleet.brainFor({ personId: out.personId }).listMemories({ kind: 'project', projectId, states: ['active', 'flagged'] }, { pageSize: 1 })).total : null;
    res.json({ ok: true, mode: out.mode, access: out.access, projectMemoryCount });
  }));

  /**
   * The gate of the brain's own calls (#1399, #1398): a person's certificate, a live session of theirs, the brain on for it (`decide`), a reporter inside the version window and the session's call rate. Answers and returns null otherwise.
   * `write` is for a call that saves, deletes, checks, votes or flags: a session its person set to Read is refused `read-only` (#1401) before the call is counted. On success it
   * gives the reader the access rules of SPEC 13.3 apply to: the session's project (none when it has none) and the projects its person is a member of.
   */
  const reader = async (req: Request, res: Response, write = false, rates: readonly Rate[] = CALL_RATES): Promise<BrainReader | null> => {
    const row = await fleet.db.getSession(String(req.params.id));
    const id = d.identityOf(res);
    const no = (out: BrainRefusal): null => {
      refuse(req, res, out.status, out.error, { code: out.code });
      return null;
    };
    if (id.kind !== 'person') return no(NO_PERSON);
    callOf(res).personId = id.person.id;
    if (!row || !fleet.isLive(row.id) || (row.owner_id !== null && row.owner_id !== id.person.id)) {
      res.status(404).json(NOT_FOUND);
      return null;
    }
    const out = await fleet.brain.decide(row.id, row.owner_id);
    if (!out.ok) return no(out);
    const old = await outdated(row, out.personId, out.reporterKey);
    if (old) {
      refuse(req, res, old.status, old.error, { code: old.code });
      return null;
    }
    // The reporter this session reports through, which a maintainer's permission is set for (#1404): the tools that act as a maintainer read it from here and never from an argument.
    (res.locals as { brainGrant?: BrainGrant }).brainGrant = out;
    if (write) {
      const ro = fleet.brain.writeRefusal(out);
      if (ro) return no(ro);
    }
    if (!withinRate(limits, `${rates === CALL_RATES ? 'calls' : 'sync'}:${row.id}`, rates, 'brain calls from this session', refuse, req, res)) return null;
    const [project, member] = await Promise.all([fleet.storage.projects.projectOfSession(row.id), fleet.storage.projects.projectsOf(id.person.id)]);
    // An agent reads the project its session started in, if its person is a member of it, and no other (SPEC 13.3): the reader's list is that one project or none, so the store's own check and the tag list hold the rule too.
    const projectId = project?.projectId ?? null;
    callOf(res).projectId = projectId;
    return { personId: id.person.id, projectId, memberOf: projectId !== null && member.some((p) => p.id === projectId) ? [projectId] : [] };
  };

  /** A search or a tag list that the index is not ready for, or a refusal of its input, as the code of SPEC 13.11. Anything else is the server's own failure. */
  const failed = (req: Request, res: Response, err: unknown): void => {
    if (err instanceof IndexingError) return void res.set('Retry-After', String(err.retryAfter)).status(503).json({ ok: false, error: err.message, code: 'indexing' });
    if (err instanceof BrainError) return refuse(req, res, CODE_STATUS[err.code], err.message, { code: err.code });
    throw err;
  };

  router.post('/sessions/:id/brain/search', toolCall(logger, 'podium_brain_search'), d.requireCertificate, jsonBody({ limit: '64kb' }), asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
    const bad = (why: string): void => refuse(req, res, 400, why, { code: 'invalid' });
    if (typeof body.query !== 'string') return bad('query must be text');
    if (body.type !== undefined && !(BRAIN_TYPE_NAMES as readonly unknown[]).includes(body.type)) return bad('type is user, feedback, project or reference');
    if (body.kind !== undefined && body.kind !== 'personal' && body.kind !== 'project') return bad('kind is personal or project');
    if (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.some((t) => typeof t !== 'string'))) return bad('tags is a list of text');
    if (body.exclude !== undefined && (!Array.isArray(body.exclude) || body.exclude.some((t) => typeof t !== 'string'))) return bad('exclude is a list of ids');
    if (body.limit !== undefined && (typeof body.limit !== 'number' || !Number.isFinite(body.limit))) return bad('limit is a number');
    const type = body.type as BrainType | undefined;
    const kind = body.kind as 'personal' | 'project' | undefined;
    const tags = body.tags as string[] | undefined;
    const exclude = body.exclude as string[] | undefined;
    const reference = str(body.reference);
    const cursor = str(body.cursor);
    // What this session rejected stays out of its searches, whatever it sends (SPEC 13.4); the server remembers it, in memory, until the session ends.
    const excluded = new Set([...(exclude?.slice(0, 200) ?? []), ...fleet.brainSessions.rejectedOf(String(req.params.id))]);
    try {
      // The search is logged as one entry (the ids it returned, never the query) by `searchBrain`; a route never searches through `brainSearch` directly (`brainGuard.test.ts`).
      const page = await fleet.searchBrain({ personId: who.personId }, { id: String(req.params.id), ownerId: who.personId }, who, {
        query: body.query,
        ...(type ? { type } : {}),
        ...(kind ? { kind } : {}),
        ...(body.globalOnly === true ? { globalOnly: true } : {}),
        ...(tags ? { tags } : {}),
        ...(reference !== undefined ? { reference } : {}),
        ...(excluded.size > 0 ? { exclude: excluded } : {}),
        ...(typeof body.limit === 'number' ? { limit: body.limit } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      }, { keep: true });
      callOf(res).memoryIds.push(...page.items.map((i) => i.id));
      res.set('Cache-Control', 'no-store').json({ ok: true, ...page });
    } catch (err) {
      failed(req, res, err);
    }
  }));

  /** The memory a path names, or a 404 already sent: an id that is not one is the same answer as one that is not there. */
  const memoryOf = (req: Request, res: Response): string | null => {
    const id = String(req.params.memoryId);
    if (MEMORY_ID.test(id)) return id;
    res.status(404).json({ ok: false, error: 'No such memory', code: 'not-found' });
    return null;
  };

  /** One of the person's flags of the day (SPEC 13.7), which a flag and an `unsafe` vote, that flags too, each take. Answers 429 and returns false when they are spent. */
  const flagsOf = (who: BrainReader): string => `flags:${who.personId}`;
  const mayFlag = (req: Request, res: Response, who: BrainReader): boolean => withinRate(limits, flagsOf(who), FLAG_RATES, 'flags from you today', refuse, req, res);

  // A vote on a memory, by an agent for its person (#1400, SPEC 13.4): one for the person and memory whatever the number of sessions, and only after this session opened the memory. `not-relevant` from a summary only keeps
  // the memory out of this session's later searches. Who voted is in the memory log; the weight history holds no one.
  router.post('/sessions/:id/brain/memories/:memoryId/vote', toolCall(logger, 'podium_brain_vote'), d.requireCertificate, jsonBody({ limit: '4kb' }), asyncHandler(async (req, res) => {
    const who = await reader(req, res, true);
    if (!who) return;
    const memoryId = memoryOf(req, res);
    if (memoryId === null) return;
    const reason = ((req.body ?? {}) as Record<string, unknown>).reason;
    if (!(AGENT_REASONS as readonly unknown[]).includes(reason)) return refuse(req, res, 400, 'reason is up, not-relevant, wrong, outdated or unsafe', { code: 'invalid' });
    if (reason === 'unsafe' && !mayFlag(req, res, who)) return;
    const session = String(req.params.id);
    try {
      const out = await fleet.brainWeights.agentVote({ personId: who.personId, sessionId: session, agent: { id: session, name: 'session' } }, who, session, memoryId, reason as AgentReason);
      // An unsafe vote is its person's flag too: the maintainers of a project memory are told, as for a flag (#1404).
      const a = out.kind === 'voted' && reason === 'unsafe' ? agentActorOf(d, res, who, session) : null;
      if (a && out.kind === 'voted') await requests.voted(a, memoryId, out);
      res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
    } catch (err) {
      // A refused vote flagged nothing, so it is not one of the day's flags.
      if (reason === 'unsafe') limits.giveBack(flagsOf(who));
      failed(req, res, err);
    }
  }));

  // A flag, by an agent for its person: the memory is still returned, marked flagged. A flag on a project memory is on the project's log for its maintainers.
  router.post('/sessions/:id/brain/memories/:memoryId/flag', toolCall(logger, 'podium_brain_flag'), d.requireCertificate, jsonBody({ limit: '4kb' }), asyncHandler(async (req, res) => {
    const who = await reader(req, res, true);
    if (!who) return;
    const memoryId = memoryOf(req, res);
    if (memoryId === null) return;
    // The reason (SPEC 13.7 and 13.2) is checked as a delete's is: text, at most FLAG_REASON_MAX characters, and no secret, naming the pattern and never the text. A reason that passes is kept with the flag (#1586) for the memory's owner and maintainers, and is never logged.
    const reason = ((req.body ?? {}) as Record<string, unknown>).reason;
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > FLAG_REASON_MAX)) return refuse(req, res, 400, `reason is text of at most ${FLAG_REASON_MAX} characters`, { code: 'invalid' });
    const found = typeof reason === 'string' ? secretPatternNames(reason) : [];
    if (found.length > 0) return refuse(req, res, 422, `Nothing was flagged: the reason looks like it holds a secret (${found.join(', ')}). Remove it and flag again.`, { code: 'secret-found' });
    if (!mayFlag(req, res, who)) return;
    const session = String(req.params.id);
    try {
      const out = await fleet.brainWeights.flag({ personId: who.personId, sessionId: session, agent: { id: session, name: 'session' } }, who, memoryId, typeof reason === 'string' ? reason : undefined);
      const a = agentActorOf(d, res, who, session);
      if (a) await requests.flagged(a, memoryId, out);
      res.set('Cache-Control', 'no-store').json({ ok: true, state: out.memory.state });
    } catch (err) {
      limits.giveBack(flagsOf(who));
      failed(req, res, err);
    }
  }));

  // A maintainer's agent with the permission clears every flag of a project memory, and an agent of the owner clears those of a personal one (#1404). The flags stay in the project's memory log.
  router.delete('/sessions/:id/brain/memories/:memoryId/flag', toolCall(logger, 'podium_brain_flag'), d.requireCertificate, asyncHandler(async (req, res) => {
    const who = await reader(req, res, true);
    if (!who) return;
    const memoryId = memoryOf(req, res);
    if (memoryId === null) return;
    const session = String(req.params.id);
    const a = agentActorOf(d, res, who, session);
    if (!a) return void res.status(404).json(NOT_FOUND);
    try {
      const flaggers = await requests.flaggerIds(a, memoryId);
      const out = await fleet.brainWeights.clearFlag(a.toucher as Toucher & { personId: number }, await requests.readerOf(a), memoryId, (projectId) => requests.maintains(a, projectId));
      if ('refused' in out) return void refuse(req, res, 403, "Only a maintainer's agent with the permission set in My reporters clears the flags of a project memory.", { code: 'not-a-maintainer' });
      await requests.cleared(a, out.memory, flaggers);
      res.set('Cache-Control', 'no-store').json({ ok: true, state: out.memory.state });
    } catch (err) {
      failed(req, res, err);
    }
  }));

  router.get('/sessions/:id/brain/tags', toolCall(logger, 'podium_brain_tags'), d.requireCertificate, asyncHandler(async (req, res) => {
    const who = await reader(req, res);
    if (!who) return;
    res.set('Cache-Control', 'no-store').json({ ok: true, tags: await fleet.brainSearch.tags(who) });
  }));

  // The session-start load of `memory` mode (#1430) is behind it too.
  mountBrainLoadRoute(router, d, reader);
  // What a session was shown from the reporter's offline copy is sent here when Podium is back (#1406, #1432).
  mountBrainShownRoute(router, d, reader);
  // The routes of a sync of the brain with a harness's memory files (#1408) are behind it too, with a rate of their own: a sync is the reporter's traffic and not a model's tool calls.
  mountBrainSyncRoutes(router, d, reader);
  // The routes that read, save, delete and check a memory (#1398) are behind the same gate.
  mountBrainMemoryRoutes(router, d, reader, limits, requests);
  // The requests to a project's maintainers and a maintainer's agent acting as one (#1404) are behind it too.
  mountAgentRequestRoutes(router, d, reader, limits);
  // The reviewer's queue and proposals (#1407): the brain's gate, then the one run this session is bound to.
  mountAgentReviewRoutes(router, d, reader);
}

export function mountBrainBrowserRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet, logger } = d;
  const store = fleet.storage.brainAccess;
  const now = fleet.now;
  const requests = new BrainRequests(d);

  /** The signed-in person; the admin secret has no reporters of its own. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<{ id: number; actor: string; name: string; admin: boolean } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your reporters' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: 'the admin secret has no reporters of its own: sign in with your own name and token' });
      return null;
    }
    return { id: v.personId, actor: v.actor, name: v.name, admin: v.admin };
  };

  /** One of the person's own reporters by key, or a 404 that does not say whether another person has it. */
  const mine = async (req: Request, res: Response, me: { id: number }): Promise<string | null> => {
    const key = String(req.params.reporterKey ?? '');
    const found = key.length >= 1 && key.length <= 383 ? (await fleet.peers.reporters.ofOwner(me.id)).find((r) => r.key === key && !r.adminSecret) : undefined;
    if (!found) {
      res.status(404).json({ ok: false, error: 'no reporter of yours has that key' });
      return null;
    }
    return found.key;
  };

  // My memories (#1402): the list, a memory's page and what a person does to their own memory.
  mountBrainConsoleRoutes(browser, d, h);
  // The lists a first or a paused sync waits with, and the conflicts of a sync, for their owner to settle (#1411).
  mountBrainSyncConsoleRoutes(browser, d, h);
  // A machine's memory folders, the notice of a merge a sync made by itself, and the ask to list memory files once (#1411).
  mountBrainSyncFolderRoutes(browser, d, h);
  // What Admins did to the person's memories, told to the person (#1403).
  mountMemoryNoticeRoutes(browser, d, h);
  // The requests to a project's maintainers, a maintainer's own acts, and what the person is told of them (#1404).
  mountConsoleRequestRoutes(browser, d, h);
  // The Reviewer switch, the runs and the proposals of a person's own review runs (#1407).
  mountConsoleReviewRoutes(browser, d, h);
  // A memory offered to one member, and the blocks of a sender (#1405): the console only, no tool and no reporter route.
  mountConsoleOfferRoutes(browser, d, h);
  // A project's page for its members, the asks to maintain it, and the maintainers' view of what is flagged (#1404).
  mountProjectStateRoutes(browser, d, h);

  browser.get('/brain/access', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    const [reporters, modes, projects, grants, directions, asks, statuses] = await Promise.all([fleet.peers.reporters.ofOwnerSeen(me.id, now()), store.modesOf(me.id), fleet.storage.projects.projectsOf(me.id), store.agentGrantsOf(me.id), store.syncDirectionsOf(me.id), fleet.brainFor({ personId: me.id }).importAsksOf(me.id), store.statusesOf(me.id)]);
    const [needs, refused] = await Promise.all([folderNeedsOf(fleet, me.id), d.reporters?.refusedTokenReporters(me.id, now()) ?? []]);
    const statusOf = new Map(statuses.map((s) => [s.reporterKey, { ...s.status, reportedAt: s.reportedAt }]));
    const asked = new Set(asks.map((a) => a.reporterKey));
    const settingOf = new Map(modes.map((m) => [m.reporterKey, m]));
    const directionOf = new Map(directions.map((d) => [d.reporterKey, d.direction]));
    const maintained = projects.filter((p) => p.maintainer).map((p) => ({ id: p.id, name: p.name }));
    res.set('Cache-Control', 'no-store').json({
      on: fleet.brain.adminOn(),
      // The search index is being built (#1693): memory tools answer that search is back shortly. The server's clock times each reporter's `lastSeenAt`.
      indexing: fleet.brainSearch.status().state !== 'ready',
      serverTime: now(),
      reporters: reporters
        .filter((r) => !r.adminSecret)
        .sort((a, b) => a.machine.localeCompare(b.machine) || a.key.localeCompare(b.key))
        .map((r) => {
          // The mode they chose (Sync until they pick), and whether the brain is on for the machine: what sessions do is the lowest of that, the machine's option and the Admin's flag.
          const set = settingOf.get(r.key);
          const mode = set?.chosen ?? 'sync';
          const on = set?.on ?? false;
          const option = fleet.brain.optionOf(r.key);
          const access = set?.access ?? 'read';
          const effective = fleet.brain.effective(on ? mode : 'off', option);
          // `canWrite` is what the Maintainer tab depends on (SPEC 13.1): the brain works for this reporter and its person chose Read and write.
          // `syncDirection` is what the person chose for the sync of memory files (#1408): `off` until they choose.
          // What the reporter last said of its offline copy and outbox (#1693), the person's own only, and whether it is reporting now.
          const status = statusOf.get(r.key) ?? null;
          // What the Brain cell names of its memory folders, and whether the server refuses it now (#1693): both the person's own.
          const folders = needs.get(r.key) ?? { moved: [], first: [], noproject: [] };
          const kind = reporterKind(r.reporterName);
          const harness = kind === 'claudecode' ? 'claude-code' : kind === 'opencode' ? 'opencode' : null;
          return { folders, harness, refused: isRefused(refused, r, status !== null), status, outbox: status?.waiting ?? 0, state: r.state, lastSeenAt: r.lastSeenAt, key: r.key, machine: r.machine, os: r.os, version: r.version, option, mode, on, access, syncDirection: directionOf.get(r.key) ?? 'off', importAsked: asked.has(r.key), effective, canWrite: effective !== 'off' && access === 'readwrite' };
        }),
      projects: maintained,
      others: projects.filter((p) => !p.maintainer).map((p) => p.name),
      // Only where the person is still a maintainer: leaving the project ends the permission (SPEC 13.3).
      agents: grants.filter((g) => maintained.some((p) => p.id === g.projectId)).map((g) => ({ reporterKey: g.reporterKey, projectId: g.projectId })),
    });
  }));

  // The memory log (#1427, SPEC 13.11 and 13.13): who touched which memory and how, never any text. A project's log and the log of a project memory are read by its maintainers (an Admin who is a member is one), the
  // log of a person's own memory by that person, and `GET /brain/log` is everything done to a person's own memories. A named Admin who is not a maintainer of the project reads its log, or the log of one of
  // its memories, as a told read (#1433): the read is recorded before it is answered and the maintainers are told, in the console and in `podium-reporter`; an Admin who is a member is a maintainer, and that read is logged
  // and tells no one (DECISIONS 82). A person's own memory is the person's: an Admin is told it is not found. The admin secret names no one, so it is refused. No route here removes an entry.
  const SECRET_HAS_NO_PERSON = 'the admin secret has no memories or projects of its own, and a read of a project by an Admin names the Admin: sign in with your own name and token';
  type Reader = { personId: number; admin: boolean; viewer: ChatViewer };

  /** The signed-in person who asks; the admin secret has no memories or projects of its own. Otherwise answers and returns null. */
  const logReader = async (req: Request, res: Response): Promise<Reader | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to read the memory log' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: SECRET_HAS_NO_PERSON, code: 'admin-read-needs-notice' });
      return null;
    }
    return { personId: v.personId, admin: v.admin, viewer: { name: v.name, actor: v.actor, admin: v.admin, personId: v.personId } };
  };

  /** Hides what is not theirs from a person who may not read it. */
  const notYours = (res: Response, hide: 'not-found' | 'not-a-maintainer'): void => {
    if (hide === 'not-found') return void res.status(404).json({ ok: false, error: 'no such memory', code: 'not-found' });
    res.status(403).json({ ok: false, error: 'you are not a maintainer of this project', code: 'not-a-maintainer' });
  };

  /**
   * An Admin's read of a project is recorded before it is answered (#1433): the maintainers are told when the Admin is not a member, and the Admin log says it either way. A read that cannot be recorded is not
   * made: this answers 503 and returns false.
   */
  const recorded = async (req: Request, res: Response, me: Reader, projectId: number, what: ProjectWhat, mark?: ReadMark): Promise<boolean> => {
    if (!me.admin) return true;
    // An Admin who is not a member reads only after a confirmation that names who will be told (#1403): the page asks, and sends `confirm=1` once the Admin has said yes. A member reads as a maintainer, with no question.
    if (req.query.confirm !== '1' && !(await fleet.storage.projects.memberOf(projectId, me.personId))) {
      res.status(409).json({ ok: false, error: 'An Admin who is not a member reads a project\'s log only after a confirmation: its maintainers are told. Send the request again with confirm=1 once the Admin has said yes.', code: 'confirm', project: { id: projectId, name: (await fleet.storage.projects.get(projectId))?.name ?? '' } });
      return false;
    }
    try {
      await fleet.projectReads.note(me.viewer, projectId, what, false, mark);
      return true;
    } catch (err) {
      logger.error('brain.read_not_recorded', `podium: an Admin read of a project could not be recorded: ${(err as Error).message}`, { reason: (err as Error).message });
      res.status(503).json({ ok: false, error: 'This read cannot be recorded, so it was not made.', code: 'not-recorded' });
      return false;
    }
  };

  const pageOf = (req: Request): Partial<{ page: number; pageSize: number }> => ({ page: Number(req.query.page), pageSize: Number(req.query.pageSize) });
  /** An entry as the console gets it. A project's log gives how many memories a session was loaded with and not which, since some may be a person's own. */
  const shown = (e: LogEntry, ids: boolean, words: boolean) => {
    const { loaded, query, ...rest } = e;
    // The words an Admin searched a project's memories for are only for that project's maintainers (#1587): `words` is whether this reader is one.
    const more = words && query !== undefined ? { query } : {};
    return ids ? { ...rest, loaded, ...more } : { ...rest, loaded: undefined, loadedCount: loaded === null ? null : loaded.length, ...more };
  };
  /** Whether this reader can still open a memory a log names (#1680): their own, or one of a project they are a member of, and not deleted for good. */
  const openableBy = (me: Reader) => async (id: string): Promise<boolean> => {
    const m = await fleet.brainFor({ personId: me.personId }).memoryHeader(id);
    if (!m || m.state === 'deleted') return false;
    return m.kind === 'personal' ? m.ownerId === me.personId : m.projectId !== null && (await fleet.storage.projects.memberOf(m.projectId, me.personId));
  };
  /**
   * What names an entry (#1680): the memory's name as it was, whether it can still be opened by this reader, who did it, the machine of the agent's session while the server still has it, the version and the
   * request. A reader who is neither the person nor a member (an Admin's told read) gets none of it.
   */
  const named = async (me: Reader, rows: LogEntry[]) => {
    const once = <K, V>(load: (key: K) => Promise<V>) => {
      const seen = new Map<K, Promise<V>>();
      return (key: K): Promise<V> => seen.get(key) ?? seen.set(key, load(key)).get(key)!;
    };
    const person = once(async (id: number) => (await fleet.storage.people.getPerson(id))?.name ?? null);
    const machine = once(async (id: string) => {
      const json = (await fleet.db.getSession(id))?.machine_json;
      return json ? (JSON.parse(json) as MachineInfo).name : null;
    });
    const openable = once(openableBy(me));
    return Promise.all(rows.map(async (e) => ({
      memoryName: e.memoryName ?? null, memoryOpenable: e.memoryId !== null && (await openable(e.memoryId)), personName: e.personId === null ? null : await person(e.personId), machine: e.sessionId === null || e.agentId === null ? null : await machine(e.sessionId),
      version: e.version ?? null, requestId: e.requestId ?? null, request: e.request ?? null,
    })));
  };
  const send = async (res: Response, me: Reader, log: Paged<LogEntry>, ids: boolean, o: { asks?: unknown; words?: boolean; bare?: boolean; reasons?: boolean } = {}): Promise<void> => {
    const names = o.bare ? null : await named(me, log.rows);
    const entries = log.rows.map((e, i) => {
      const { memoryName: _name, version: _version, requestId: _requestId, request: _request, clearReason: why, ...rest } = e;
      // Why a flag was cleared is in a person's own log and a memory's, and not in a project's (DECISIONS 95).
      return { ...shown(rest, ids, o.words === true), ...names?.[i], ...(o.reasons && names ? { clearReason: why ?? null } : {}) };
    });
    res.set('Cache-Control', 'no-store').json({ ok: true, total: log.total, page: log.page, pageSize: log.pageSize, entries, ...(o.asks === undefined ? {} : { asks: o.asks }) });
  };
  /**
   * The ask history of a project, for its log (#1404, board Q21): each ask to maintain with who made it and when, and how it ended (`asked` while it is open, then `appointed`, `other-appointed` or `withdrawn`), newest first and paged
   * by `askPage` and `askPageSize`. Names and times only, no text and no reason.
   */
  const askHistory = async (req: Request, projectId: number) => {
    const got = await fleet.storage.projects.askHistory(projectId, { page: Number(req.query.askPage), pageSize: Number(req.query.askPageSize) });
    return {
      total: got.total, page: got.page, pageSize: got.pageSize,
      rows: got.rows.map((a) => ({ id: a.id, personId: a.personId, person: a.personName, askedAt: a.createdAt, endedAt: a.endedAt, outcome: a.howEnded ?? 'asked', madeWhenNoMaintainer: a.madeWhenNoMaintainer })),
    };
  };

  browser.get('/brain/log', asyncHandler(async (req, res) => {
    const me = await logReader(req, res);
    if (!me) return;
    await fleet.memoryLog.flush();
    await send(res, me, await fleet.brainFor({ personId: me.personId }).personLog(me.personId, pageOf(req)), true, { reasons: true });
  }));

  browser.get('/brain/projects/:projectId/log', asyncHandler(async (req, res) => {
    const me = await logReader(req, res);
    if (!me) return;
    const projectId = /^\d{1,12}$/.test(String(req.params.projectId)) ? Number(req.params.projectId) : null;
    if (projectId === null || projectId < 1) return void res.status(400).json({ ok: false, error: 'bad id' });
    if (me.admin && !(await fleet.storage.projects.get(projectId))) return void res.status(404).json({ ok: false, error: 'unknown project', code: 'not-found' });
    const maintainer = await fleet.storage.projects.maintainerOf(projectId, me.personId);
    if (!maintainer && !me.admin) return notYours(res, 'not-a-maintainer');
    if (!(await recorded(req, res, me, projectId, { kind: 'log' }))) return;
    await fleet.memoryLog.flush();
    // An Admin who is a member acts as a maintainer and reads the words of a search too; one who is not sees that a search was made and not what for (#1587).
    const words = Boolean(maintainer) || (me.admin && (await fleet.storage.projects.memberOf(projectId, me.personId)));
    // An Admin who is not a member reads as before, with no names (#1680): the same bare entries as Admin > Memories.
    const bare = me.admin && !(await fleet.storage.projects.memberOf(projectId, me.personId));
    await send(res, me, await fleet.brainFor({ personId: me.personId }).projectLog(projectId, pageOf(req)), false, { asks: await askHistory(req, projectId), words, bare });
  }));

  // An Admin's open read of a project's log pings this every 15 seconds so the maintainers keep seeing that it is being read (#1433). It records nothing new: a read that was never made is not kept alive.
  browser.post('/brain/projects/:projectId/reading', asyncHandler(async (req, res) => {
    const v = await h.viewerOf(req);
    if (!v) return void res.status(401).json({ ok: false, error: 'sign in to read the memory log' });
    if (v.personId === null) return void res.status(403).json({ ok: false, error: SECRET_HAS_NO_PERSON, code: 'admin-read-needs-notice' });
    const projectId = /^\d{1,12}$/.test(String(req.params.projectId)) ? Number(req.params.projectId) : null;
    if (projectId === null || projectId < 1) return void res.status(400).json({ ok: false, error: 'bad id' });
    if (!v.admin) return void res.status(403).json({ ok: false, error: 'only an Admin reads a project that is not their own', code: 'not-an-admin' });
    // The ping names what is open, so every read can be kept alive: the log, one memory's log or the memories (#1403). Without a name it is the log's, as before.
    const what = (req.body as { what?: unknown } | undefined)?.what ?? 'log';
    if (what !== 'log' && what !== 'memory-log' && what !== 'memories' && what !== 'requests') return void res.status(400).json({ ok: false, error: 'what is log, memory-log, memories or requests', code: 'invalid' });
    const viewer = { name: v.name, actor: v.actor, admin: v.admin, personId: v.personId };
    await fleet.projectReads.note(viewer, projectId, { kind: what }, true);
    // An open request's detail also keeps the read the sender is told of live. It is the sender of that request of this project, and no one else is kept alive.
    const requestId = (req.body as { requestId?: unknown } | undefined)?.requestId;
    if (what === 'requests' && typeof requestId === 'string' && /^[0-9a-f-]{8,64}$/i.test(requestId)) {
      const found = await fleet.brainFor({ personId: v.personId }).getRequest(requestId);
      if (found && found.projectId === projectId && found.requesterId !== v.personId) await fleet.memoryReads.readPersonal(viewer, { id: found.requesterId, name: found.requesterName }, 'request', true);
    }
    res.json({ ok: true });
  }));

  // The record of one project for its maintainers (#1433, SPEC 13.13): its access changes, the touches of its project memories (never a memory's text, never a person's own memory or a memory search) and its
  // join, read and leave alerts, newest first, paged. The alert's line stays for good; `active` says whether it is still shown as an alert (30 days from `t`), and `text` is its words. Maintainers only: an Admin who is not
  // a maintainer reads the alerts and the changes in Admin, which hold no touch of a memory. A project with no maintainer has no log (its members are told, and read nothing here).
  browser.get('/brain/projects/:projectId/record', asyncHandler(async (req, res) => {
    const me = await logReader(req, res);
    if (!me) return;
    const projectId = /^\d{1,12}$/.test(String(req.params.projectId)) ? Number(req.params.projectId) : null;
    if (projectId === null || projectId < 1) return void res.status(400).json({ ok: false, error: 'bad id' });
    if (!(await fleet.storage.projects.maintainerOf(projectId, me.personId))) return void res.status(403).json({ ok: false, error: 'you are not a maintainer of this project', code: 'not-a-maintainer' });
    // Its lines name memories (#1680): an Admin who is a member is on the Admin log, with no notice (DECISIONS 82).
    if (!(await recorded(req, res, me, projectId, { kind: 'log' }))) return;
    await fleet.memoryLog.flush();
    const name = (await fleet.storage.projects.get(projectId))?.name ?? '';
    const now = fleet.now();
    const got = await fleet.storage.projects.record(projectId, pageOf(req));
    const openable = openableBy(me);
    const rows = await Promise.all(got.rows.map(async (r) => {
      if (r.source === 'alert') return { ...r, ...recordAlertWords(r, name, projectId), active: now - r.t < ACCESS_ALERT_SHOWN_MS };
      // The name of a memory that can still be opened is a link on the page (#1680).
      return r.source === 'memory' ? { ...r, memoryOpenable: r.memoryId !== null && (await openable(r.memoryId)) } : r;
    }));
    res.set('Cache-Control', 'no-store').json({ ok: true, serverTime: now, project: name, total: got.total, page: got.page, pageSize: got.pageSize, rows, asks: await askHistory(req, projectId) });
  }));

  browser.get('/brain/memories/:id/log', asyncHandler(async (req, res) => {
    const me = await logReader(req, res);
    if (!me) return;
    const brain = fleet.brainFor({ personId: me.personId });
    const memory = await brain.memoryHeader(String(req.params.id));
    if (!memory) return void res.status(404).json({ ok: false, error: 'no such memory', code: 'not-found' });
    const allowed = memory.kind === 'personal' ? memory.ownerId === me.personId : memory.projectId !== null && (await fleet.storage.projects.maintainerOf(memory.projectId, me.personId));
    // A personal memory that is not yours is not found, whoever asks and whether or not it exists, so an Admin's answer tells nothing; the told read of one is #1433's.
    if (!allowed && memory.kind === 'personal') return void res.status(404).json({ ok: false, error: 'no such memory', code: 'not-found' });
    if (!allowed && !me.admin) return notYours(res, 'not-found');
    // An Admin who is not a maintainer reads the log of a project memory as a told read; maintainers' own reads are not told, and an Admin who is one is only logged.
    // Another memory's log is a read of something else and is told again; this one again is not (DECISIONS 98).
    if (memory.kind === 'project' && memory.projectId !== null && !(await recorded(req, res, me, memory.projectId, { kind: 'memory-log' }, { items: [`m:${memory.id}`] }))) return;
    await fleet.memoryLog.flush();
    const bare = memory.kind === 'project' && me.admin && !(await fleet.storage.projects.memberOf(memory.projectId!, me.personId));
    await send(res, me, await brain.memoryLog(memory.id, pageOf(req)), memory.kind === 'personal', { bare, reasons: true });
  }));

  // Votes and flags in the console (#1400, SPEC 13.4 and 13.11): on what the person may read, which is their own memories and those of a project they are a member of. An Admin who is neither is told it is not found,
  // and sees nothing of the memory. Who voted is in the memory log, which the owner or the maintainers read.
  /** A person as a reader of the console: their own memories and those of the projects they are a member of. */
  const readerOf = async (personId: number): Promise<{ who: { personId: number }; reader: BrainReader }> => {
    const mine = await fleet.storage.projects.projectsOf(personId);
    const reader: BrainReader = { personId, projectId: null, memberOf: mine.map((p) => p.id), console: true, maintainerOf: mine.filter((p) => p.maintainer).map((p) => p.id) };
    return { who: { personId }, reader };
  };
  /** The signed-in person as an actor of the console, for the notices a flag or an unsafe vote owes the maintainers of a project (#1404). */
  const actorOf = async (v: { id: number; name: string; actor: string; admin: boolean } | null): Promise<{ who: { personId: number }; reader: BrainReader; actor: Actor } | null> => {
    if (!v) return null;
    const me = await readerOf(v.id);
    return { ...me, actor: consoleActorOf({ id: v.id, name: v.name, viewer: { name: v.name, actor: v.actor, admin: v.admin, personId: v.id }, reader: me.reader, author: { kind: 'person', id: String(v.id), name: v.name } }) };
  };
  const memoryId = (req: Request, res: Response): string | null => {
    const id = String(req.params.id);
    if (MEMORY_ID.test(id)) return id;
    res.status(404).json({ ok: false, error: 'No such memory', code: 'not-found' });
    return null;
  };
  const refused = (res: Response, err: unknown): void => {
    if (!(err instanceof BrainError)) throw err;
    res.status(CODE_STATUS[err.code]).json({ ok: false, error: err.message, code: err.code });
  };

  browser.post('/brain/memories/:id/vote', asyncHandler(async (req, res) => {
    const v = await viewer(req, res);
    const me = await actorOf(v);
    const id = me && memoryId(req, res);
    if (!me || id === null || id === undefined) return;
    const reason = ((req.body ?? {}) as { reason?: unknown }).reason;
    if (!(PERSON_REASONS as readonly unknown[]).includes(reason)) return void res.status(400).json({ ok: false, error: 'reason is up, wrong, outdated, not-relevant or unsafe', code: 'invalid', path: '$.reason' });
    try {
      const out = await fleet.brainWeights.personVote(me.who, me.reader, id, reason as VoteReason);
      if (reason === 'unsafe') await requests.voted(me.actor, id, out);
      // A vote changed away from unsafe took its flag back: the maintainers' notices of it are taken back too (#1675).
      else if (out.flagWithdrawn) await requests.flagTakenBack(me.actor, id, out.flaggers);
      res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
    } catch (err) {
      refused(res, err);
    }
  }));

  browser.delete('/brain/memories/:id/vote', asyncHandler(async (req, res) => {
    const v = await viewer(req, res);
    const me = v && (await readerOf(v.id));
    const id = me && memoryId(req, res);
    if (!me || id === null || id === undefined) return;
    try {
      const out = await fleet.brainWeights.withdrawVote(me.who, id);
      // The flag an unsafe vote made went with it: the maintainers' notices of it are taken back (#1675).
      if (out.flagWithdrawn) {
        const actor = await actorOf(v);
        if (actor) await requests.flagTakenBack(actor.actor, id, out.flaggers);
      }
      res.set('Cache-Control', 'no-store').json({ ok: true, ...out });
    } catch (err) {
      refused(res, err);
    }
  }));

  /**
   * The reason a person gives for clearing a flag (#1675): 10 to 500 characters once trimmed, and no secret, checked before anything is cleared. It is kept on the `unflag` entry of the memory log
   * (DECISIONS 95) and in no notice or log line. Answers and returns null when it is refused.
   */
  const clearReason = (req: Request, res: Response): string | null => {
    const given = ((req.body ?? {}) as { reason?: unknown }).reason;
    const reason = typeof given === 'string' ? given.trim() : '';
    const n = [...reason].length;
    if (n < CLEAR_REASON_MIN || n > FLAG_REASON_MAX) {
      res.status(400).json({ ok: false, error: `A reason is ${CLEAR_REASON_MIN} to ${FLAG_REASON_MAX} characters`, code: 'invalid', path: '$.reason' });
      return null;
    }
    const found = secretPatternNames(reason);
    if (found.length === 0) return reason;
    res.status(422).json({ ok: false, error: `Nothing was cleared: the reason looks like it holds a secret (${found.join(', ')}). Remove it and clear again.`, code: 'secret-found' });
    return null;
  };

  browser.post('/brain/memories/:id/flag', asyncHandler(async (req, res) => {
    const v = await viewer(req, res);
    const me = await actorOf(v);
    const id = me && memoryId(req, res);
    if (!me || id === null || id === undefined) return;
    // The console's Flag dialog sends the reason it asks for (#1586); it is kept with the flag for the owner and the maintainers.
    const given = ((req.body ?? {}) as { reason?: unknown }).reason;
    if (given !== undefined && (typeof given !== 'string' || [...given].length > FLAG_REASON_MAX)) return void res.status(400).json({ ok: false, error: `reason is text of at most ${FLAG_REASON_MAX} characters`, code: 'invalid', path: '$.reason' });
    const found = typeof given === 'string' ? secretPatternNames(given) : [];
    if (found.length > 0) return void res.status(422).json({ ok: false, error: `Nothing was flagged: the reason looks like it holds a secret (${found.join(', ')}). Remove it and flag again.`, code: 'secret-found' });
    try {
      const out = await fleet.brainWeights.flag(me.who, me.reader, id, typeof given === 'string' ? given : undefined);
      await requests.flagged(me.actor, id, out);
      // A member sees the memory's flag as a count: how many people flagged it is the maintainers' to read (#1404).
      res.set('Cache-Control', 'no-store').json({ ok: true, state: out.memory.state });
    } catch (err) {
      refused(res, err);
    }
  }));

  // A person takes back their own flag, with a reason (#1675). A flag that an unsafe vote made takes the vote back with it. Anyone who may read the memory may do it; a person with no flag clears nothing (`removed` is false).
  browser.delete('/brain/memories/:id/flag/mine', asyncHandler(async (req, res) => {
    const v = await viewer(req, res);
    const me = await actorOf(v);
    const id = me && memoryId(req, res);
    if (!me || id === null || id === undefined) return;
    const reason = clearReason(req, res);
    if (reason === null) return;
    try {
      const out = await fleet.brainWeights.unflag(me.who, me.reader, id, reason);
      await requests.unflagged(me.actor, out.memory, out);
      res.set('Cache-Control', 'no-store').json({ ok: true, state: out.memory.state, removed: out.removed, voteWithdrawn: out.voteWithdrawn });
    } catch (err) {
      refused(res, err);
    }
  }));

  // Every flag is cleared by the owner of a personal memory or a maintainer of the project, with a reason (#1675).
  browser.delete('/brain/memories/:id/flag', asyncHandler(async (req, res) => {
    const v = await viewer(req, res);
    const me = await actorOf(v);
    const id = me && memoryId(req, res);
    if (!me || id === null || id === undefined) return;
    const reason = clearReason(req, res);
    if (reason === null) return;
    try {
      const flaggers = await requests.flaggerIds(me.actor, id);
      const out = await fleet.brainWeights.clearFlag(me.who, me.reader, id, (projectId) => requests.maintains(me.actor, projectId), reason);
      if ('refused' in out) return void res.status(403).json({ ok: false, error: 'you are not a maintainer of this project', code: out.refused });
      await requests.cleared(me.actor, out.memory, flaggers);
      res.set('Cache-Control', 'no-store').json({ ok: true, state: out.memory.state });
    } catch (err) {
      refused(res, err);
    }
  }));

  /** A reporter the server refuses is read-only (#1693): answers the refusal and says so. */
  const refusedNow = async (res: Response, personId: number, key: string): Promise<boolean> => {
    if (!(await reporterRefused(d, personId, key, now()))) return false;
    res.status(403).json({ ok: false, error: REFUSED_WORDS, code: 'reporter-refused' });
    return true;
  };

  browser.put('/brain/access/:reporterKey', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const key = me && (await mine(req, res, me));
    if (!me || key === null || key === undefined) return;
    if (await refusedNow(res, me.id, key)) return;
    // `on` turns the brain on or off; off resets the mode to `sync` and the sync direction to `off` (#1689), so on again starts from those. `mode` sets the mode, and `off` there is the same as `on: false`. `access` (`read` or `readwrite`, #1401) is what the reporter's agents may do, and may be sent alone.
    const body = (req.body ?? {}) as { mode?: unknown; on?: unknown; access?: unknown; syncDirection?: unknown };
    const was = await store.modeOf(key);
    if (body.access !== undefined && !(BRAIN_ACCESS as readonly unknown[]).includes(body.access)) return void res.status(400).json({ ok: false, error: 'access must be read or readwrite', path: '$.access' });
    const access = body.access as BrainAccess | undefined;
    if (body.syncDirection !== undefined && !SYNC_DIRECTIONS.includes(body.syncDirection as string)) return void res.status(400).json({ ok: false, error: 'syncDirection must be off, pull or both', path: '$.syncDirection' });
    const direction = body.syncDirection as SyncDirection | undefined;
    let mode: BrainMode | null;
    if (body.on === undefined && body.mode === undefined && (access !== undefined || direction !== undefined)) mode = null;
    else if (body.on !== undefined) {
      if (typeof body.on !== 'boolean') return void res.status(400).json({ ok: false, error: 'on must be true or false', path: '$.on' });
      // Turned on from off it starts in Sync (#1689), whatever a row turned off before that rule still holds.
      mode = body.on ? (was.on ? was.chosen : 'sync') : 'off';
    } else if (typeof body.mode === 'string' && (BRAIN_MODES as readonly string[]).includes(body.mode)) mode = brainModeOf(body.mode);
    else return void res.status(400).json({ ok: false, error: 'mode must be off, sync or memory', path: '$.mode' });
    // A machine whose brain is off keeps no folder sync (#1689): one chosen now would start the moment the brain is turned on. Checked before anything is written.
    if (direction !== undefined && direction !== 'off' && !(mode === null ? was.on : mode !== 'off')) return void res.status(400).json({ ok: false, error: 'syncDirection must be off while the brain is off on this machine', path: '$.syncDirection' });
    if (mode !== null) await store.setMode(me.id, key, mode, now());
    if (access !== undefined) await store.setAccess(me.id, key, access, now());
    const directionWas = (await store.syncDirectionOf(key)).direction;
    // A machine turned on starts with no folder sync (#1689), unless this request chooses one.
    const toSet = direction ?? (!was.on && mode !== null && mode !== 'off' ? 'off' : undefined);
    if (toSet !== undefined) await store.setSyncDirection(me.id, key, toSet, now());
    const after = await store.modeOf(key);
    fleet.brainAccessChanged();
    if (was.access !== after.access) logger.info('brain.access_set', `podium: ${me.actor} set what the agents of one of their reporters may do to ${after.access}`, { person_id: me.id, reporter: key, access: after.access, was: was.access });
    if (was.mode !== after.mode || was.chosen !== after.chosen) logger.info('brain.mode_set', `podium: ${me.actor} set the brain to ${after.mode} on one of their reporters`, { person_id: me.id, reporter: key, mode: after.mode, was: was.mode });
    if (toSet !== undefined && toSet !== directionWas) logger.info('brain.sync_direction_set', `podium: ${me.actor} set the sync of memory files of one of their reporters to ${toSet}`, { person_id: me.id, reporter: key, direction: toSet, was: directionWas });
    res.json({ ok: true, mode: after.chosen, on: after.on, access: after.access, syncDirection: (await store.syncDirectionOf(key)).direction });
  }));

  browser.put('/brain/access/:reporterKey/agents/:projectId', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    const key = me && (await mine(req, res, me));
    if (!me || key === null || key === undefined) return;
    if (await refusedNow(res, me.id, key)) return;
    const projectId = /^\d{1,12}$/.test(String(req.params.projectId)) ? Number(req.params.projectId) : null;
    const allow = (req.body as { allow?: unknown } | undefined)?.allow;
    if (projectId === null) return void res.status(400).json({ ok: false, error: 'bad id' });
    if (typeof allow !== 'boolean') return void res.status(400).json({ ok: false, error: 'allow must be true or false', path: '$.allow' });
    // Only a maintainer of the project gives it, and only while they are one. Taking it back needs no role, so a stale grant of a person who left the project can still be cleared.
    if (allow && !(await fleet.storage.projects.maintainerOf(projectId, me.id))) return void res.status(403).json({ ok: false, error: 'you are not a maintainer of this project', code: 'not-a-maintainer' });
    // An agent of a reporter set to Read cannot use the maintainer tools (a write), so the permission is not given there: the person turns the reporter to Read and write first (#1404, decided with #1401).
    if (allow && (await store.modeOf(key)).access !== 'readwrite') return void res.status(403).json({ ok: false, error: 'this reporter is set to Read, and its agents cannot act as a maintainer there: choose Read and write for it first', code: 'read-only' });
    const changed = await store.setAgentMayAct(me.id, key, projectId, allow, now());
    if (changed) fleet.brainAccessChanged();
    if (changed) logger.info('brain.agent_permission', `podium: ${me.actor} ${allow ? 'allowed' : 'stopped'} agents of one of their reporters acting as maintainer`, { person_id: me.id, reporter: key, project_id: projectId, allow });
    res.json({ ok: true, allow });
  }));
}
