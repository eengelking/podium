// The reviewer a project member runs by hand (#1407, SPEC 13.6, 13.7, 13.9 and 13.11, DECISIONS 82). One service for both doors, as the requests are (`brainRequests.ts`): the console (a signed-in person: the Reviewer switch,
// starting and ending a run, reading their own proposals and approving or rejecting them) and the agent (a person's certificate and the one live session a run is bound to: the queue and the proposals).
// The rules, in one place:
// - a run is a member's, started for one project and one live session of theirs, and bound to that session id. The agent's calls are judged by the session they come from: another session has no run, and answers `no-run`.
// - a run reads that project's memories and the starter's own of that project, never another person's personal ones, and at most 500 of them; it makes at most 200 proposals and lasts at most two hours.
// - a proposal changes nothing until it is approved. A personal memory's proposal is approved or rejected by its owner, the starter, and made at once. A project memory's edit, delete or merge becomes a request to the project's
//   maintainers when it is proposed (state `requested`), who decide it as any request, with #1404's own stale rule; its flag waits for a maintainer of the project, who applies it as their own flag or rejects it. A proposal against
//   a version that changed since is stale: it cannot be approved. It can be rejected, dismissed (no reason) or asked again (#1727): a run that may read the memory is then shown it first, once.
// - there is no Admin-run review and no Admin read of a proposal. The console's door refuses the admin secret. A person reads the proposals of their own runs; a maintainer of a project also reads the proposals about its project
//   memories (never a personal memory's), as they read its requests, so an Admin who is a member reads as a maintainer with the line in the Admin log and an Admin who is not a member reads none.
// Every refusal is a `Refused` or a `BrainError`. A proposal's text is only ever text: the routes return it as data and nothing here renders or follows it.
import { BrainError, DECISION_REASON_MAX, type BrainActor, type BrainContentIn, type BrainReader, type ListedMemory, type MemoryRow, type ReadableList } from '../storage/brainRows.js';
import {
  REVIEW_CHANGES, REVIEW_MEMORIES_MAX, REVIEW_NOTE_MAX, REVIEW_PROPOSALS_MAX, REVIEW_REASON_MAX, REVIEW_RUN_MS, ReviewError, type ReviewEnd,
  type DecideOutcome, type ProposalQuery, type ReviewAgent, type ReviewChange, type ReviewProposal, type ReviewRun, type ReviewState,
} from '../storage/brainReviewRows.js';
import { IndexingError } from '../brain/brainSearch.js';
import type { AuditedBrain } from '../brain/memoryLog.js';
import { MEMORY_ID } from './brainCall.js';
import { Refused, checkContent, fieldsOf, invalid, isObject, mergedContent, textField } from './brainMemoryRoutes.js';
import type { Actor, BrainRequests } from './brainRequests.js';
import { secretPatternNames } from './secretPatterns.js';
import { nameKey } from '../storage/rows.js';
import type { PeerDeps } from './peerRoutes.js';

const DAY_MS = 86_400_000;
/** A memory made in the last 7 days that no run has been shown is `new`; one nobody checked or changed for 90 days is `not-checked` (the weight's half-life, SPEC 13.4). */
const NEW_DAYS = 7;
const UNCHECKED_DAYS = 90;
/** The most memories of each source (the project's, the starter's own) a call of the queue looks through, the oldest changed first. */
const SCAN_PER_SOURCE = 1_000;
const SCAN_PAGE = 100;
const QUEUE_PAGE_DEFAULT = 20;
const QUEUE_PAGE_MAX = 50;

/** Why a memory is queued (SPEC 13.6). */
type QueueReason = 'asked-again' | 'new' | 'downvoted' | 'flagged' | 'duplicate' | 'superseded' | 'not-checked';

const NO_RUN_WORDS = 'There is no review run for this session. A project member starts one in the console (the Reviewer switch must be on in Settings, and the run is bound to the one session they choose).';
const REVIEWER_OFF_WORDS = 'This run ended: the Reviewer was switched off. Turn it on in the console to start another.';
const LEFT_WORDS = 'This run ended: the person who started it is no longer a member of its project.';
/** What the refusal says of a run that is over, by how it ended (#1686). The code stays `no-run`. */
const ENDED_WORDS: Record<ReviewEnd, string> = {
  reviewer: 'This run ended: the reviewer said it was done.',
  starter: 'This run ended: the person who started it ended it.',
  proposals: `This run ended: it made its ${REVIEW_PROPOSALS_MAX} proposals.`,
  time: `This run ended: it timed out after ${REVIEW_RUN_MS / 3_600_000} hours.`,
  session: 'This run ended: the session it was bound to ended.',
  off: 'This run ended: the Reviewer was switched off.',
  left: LEFT_WORDS,
};
/** An `off` the brain's gate caused (the brain or this reporter's access to it went off), which the store does not tell apart from the Reviewer switch. */
const GATE_OFF_WORDS = 'This run ended: the brain, or this reporter’s access to it, was switched off.';
/** How many runs the gate ended are remembered for their words; past it the oldest is forgotten and reads as the Reviewer switch. */
const GATE_OFF_MAX = 1000;
const STALE_WORDS = 'This proposal is out of date: the memory changed after it was made. It cannot be approved: dismiss it, ask again or reject it, and the reviewer can propose again from the new version.';
const NOT_STALE_WORDS = 'This proposal is not out of date: approve it or reject it.';
const DECIDED_WORDS = 'This proposal was decided already.';
const BRAIN_OFF_WORDS = 'The brain is off: the Podium Admin has not turned it on.';

const alive = (m: { state: string }): boolean => m.state === 'active' || m.state === 'flagged';
const noMemory = (): BrainError => new BrainError('not-found', 'No such memory');
const noProposal = (): Refused => new Refused(404, 'not-found', 'No such proposal');
const stale = (): Refused => new Refused(409, 'stale-proposal', STALE_WORDS);
const decided = (): Refused => new Refused(409, 'already-decided', DECIDED_WORDS);
const noRun = (words = NO_RUN_WORDS): Refused => new Refused(403, 'no-run', words);

/** A run as the console and the agent get it. */
export interface RunView {
  id: string;
  projectId: number;
  project: string;
  sessionId: string;
  /** The session's name now, and null when the server no longer holds it. */
  session: string | null;
  live: boolean;
  startedAt: number;
  /** When the two hours are up. */
  expiresAt: number;
  endedAt: number | null;
  endedHow: string | null;
  open: boolean;
  agent: ReviewAgent | null;
  reads: number;
  proposals: number;
  limits: { memories: number; proposals: number; minutes: number };
}

/** A proposal as the console gets it: the words of the reviewer and never a memory's text, which the detail adds for its starter. */
export interface ProposalView {
  id: string;
  runId: string;
  projectId: number;
  memoryId: string;
  /** The memory's name when the proposal was made; null once the memory was purged. */
  name: string | null;
  kind: 'project' | 'personal';
  /** The person who started the run, by id and the name they had. */
  starter: { id: number; name: string };
  change: ReviewChange;
  reason: string | null;
  note: string | null;
  state: ReviewState;
  /** An open proposal whose memory moved on from the version it was made against, or whose memory or merge target is gone: it cannot be approved, only rejected, dismissed or asked again. */
  stale: boolean;
  targetMemory: string | null;
  createdAt: number;
  decidedAt: number | null;
  decisionReason: string | null;
  requestId: string | null;
  agent: ReviewAgent | null;
}

/** One queued memory (SPEC 13.7): what the reviewer needs to decide whether to open it, never its body. */
export interface QueueItem {
  memoryId: string;
  kind: 'project' | 'personal';
  type: string;
  name: string;
  description: string;
  /** The version the memory is at now, which a proposal names. */
  version: string;
  reasons: QueueReason[];
  flagged: boolean;
  updatedAt: number;
  checkedAt: number | null;
  /** When a run last was shown it, or null when none was. */
  lastReviewed: number | null;
}

interface Candidate extends QueueItem {
  weight: number;
}

/** What a decision's body may name, and the state each makes. */
/** The names asked of the search at once: it reads no more than this. */
const NAMES_AT_ONCE = 50;
const OUTCOMES = new Map<unknown, 'approved' | 'rejected' | 'dismissed' | 'again'>([['approve', 'approved'], ['approved', 'approved'], ['reject', 'rejected'], ['rejected', 'rejected'], ['dismiss', 'dismissed'], ['again', 'again']]);

const kindOf = (h: Pick<MemoryRow, 'kind'>): 'project' | 'personal' => (h.kind === 'project' ? 'project' : 'personal');

export class BrainReviewService {
  constructor(private readonly d: PeerDeps, private readonly requests: BrainRequests) {}

  private get fleet(): PeerDeps['fleet'] {
    return this.d.fleet;
  }
  private get store(): PeerDeps['fleet']['storage']['brainReview'] {
    return this.fleet.storage.brainReview;
  }
  private now(): number {
    return this.fleet.now();
  }

  /** Open consoles read the review's runs and proposals again (the stream's `brain` counter, which carries nothing else). */
  private changed(): void {
    void this.fleet.brainChanged([]).catch(() => undefined);
  }

  // ---- views --------------------------------------------------------------------------------------------------------------

  private async runView(r: ReviewRun): Promise<RunView> {
    const [project, session] = await Promise.all([this.fleet.storage.projects.get(r.projectId), this.fleet.db.getSession(r.sessionId)]);
    return {
      id: r.id, projectId: r.projectId, project: project?.name ?? '', sessionId: r.sessionId, session: session?.name ?? null, live: r.endedAt === null && this.fleet.isLive(r.sessionId), startedAt: r.startedAt,
      expiresAt: r.startedAt + REVIEW_RUN_MS, endedAt: r.endedAt, endedHow: r.endedHow, open: r.endedAt === null, agent: r.agent, reads: r.reads, proposals: r.proposals,
      limits: { memories: REVIEW_MEMORIES_MAX, proposals: REVIEW_PROPOSALS_MAX, minutes: REVIEW_RUN_MS / 60_000 },
    };
  }

  /** Whether a proposal can no longer be approved: it was ended as stale, or its memory moved on, left the living or (for a merge) lost its target. */
  private async staleOf(brain: AuditedBrain, p: ReviewProposal): Promise<boolean> {
    if (p.state === 'stale') return true;
    if (p.state !== 'open') return false;
    const header = await brain.memoryHeader(p.memoryId);
    if (!header || !alive(header) || header.versionId !== p.baseVersion) return true;
    if (p.change === 'merge') {
      const target = await brain.memoryHeader(p.targetMemory!);
      if (!target || !alive(target) || target.kind !== header.kind) return true;
    }
    return false;
  }

  private async proposalViews(a: Actor, rows: ReviewProposal[]): Promise<ProposalView[]> {
    const brain = this.fleet.brainFor(a.toucher);
    const out: ProposalView[] = [];
    for (const p of rows) {
      out.push({
        id: p.id, runId: p.runId, projectId: p.projectId, memoryId: p.memoryId, name: p.memoryName, kind: p.memoryKind, starter: { id: p.starterId, name: p.starterName }, change: p.change, reason: p.reason, note: p.note, state: p.state,
        stale: await this.staleOf(brain, p), targetMemory: p.targetMemory,
        createdAt: p.createdAt, decidedAt: p.decidedAt, decisionReason: p.decisionReason, requestId: p.requestId, agent: p.agent,
      });
    }
    return out;
  }

  // ---- the switch -------------------------------------------------------------------------------------------------------

  async settings(a: Actor): Promise<{ reviewer: boolean; brainOn: boolean }> {
    return { reviewer: await this.store.reviewerOn(a.personId), brainOn: this.fleet.brain.adminOn() };
  }

  /** Turns the person's Reviewer switch on or off. Off ends every run of theirs that is open, at once. */
  async setReviewer(a: Actor, body: unknown): Promise<{ reviewer: boolean; ended: number }> {
    if (!isObject(body) || typeof body.reviewer !== 'boolean') throw invalid('reviewer must be true or false');
    await this.store.setReviewer(a.personId, body.reviewer, this.now());
    let ended = 0;
    if (!body.reviewer) for (const r of await this.store.runsOf(a.personId, this.now())) if (r.endedAt === null && (await this.store.endRun(r.id, 'off', this.now()))?.endedHow === 'off') ended++;
    if (ended > 0) this.changed();
    this.d.logger.info('brain.reviewer_set', `podium: ${a.name} turned their Reviewer ${body.reviewer ? 'on' : 'off'}`, { person_id: a.personId, reviewer: body.reviewer, ended });
    return { reviewer: body.reviewer, ended };
  }

  // ---- a run: the console -----------------------------------------------------------------------------------------------

  /** The page that starts a run for one project: which of the person's live sessions there can do it, what a run may read and how much of it there is, and the run that is open. */
  async preview(a: Actor, projectId: number): Promise<{
    project: { id: number; name: string }; reviewer: boolean; brainOn: boolean; run: RunView | null; sessions: { id: string; name: string; eligible: boolean; why: string | null }[];
    estimate: { project: number; own: number; total: number; reads: number; tokens: number }; limits: RunView['limits'];
  }> {
    const scope = await this.requests.scopeOf(a, projectId, false, true);
    const brain = this.fleet.brainFor(a.toucher);
    const count = async (kind: 'project' | 'personal'): Promise<number> => (await brain.listReadable(a.reader, { sort: 'changed', kind, project: projectId }, { page: 1, pageSize: 1 })).total;
    const [project, own, reviewer, chars] = await Promise.all([count('project'), count('personal'), this.store.reviewerOn(a.personId), brain.readableBodyChars(a.reader, projectId)]);
    const total = project + own;
    const reads = Math.min(total, REVIEW_MEMORIES_MAX);
    // About the input of a run (#1727): the bodies' characters over 4, to the nearest thousand, scaled to what one run reads when there is more than it reads.
    const tokens = total === 0 ? 0 : Math.round((chars * reads) / total / 4000) * 1000;
    const rows = await this.fleet.db.getSessions(this.fleet.liveIds());
    const sessions: { id: string; name: string; eligible: boolean; why: string | null }[] = [];
    for (const row of rows.filter((r) => r.owner_id === a.personId).sort((x, y) => x.name.localeCompare(y.name) || (x.id < y.id ? -1 : 1))) {
      if ((await this.fleet.storage.projects.projectOfSession(row.id))?.projectId !== projectId) continue;
      const grant = await this.fleet.brain.decide(row.id, row.owner_id);
      const why = !grant.ok ? grant.error : grant.access === 'readwrite' ? null : 'This session is set to Read in My reporters: a review run needs Read and write.';
      sessions.push({ id: row.id, name: row.name, eligible: why === null, why });
    }
    const open = (await this.store.runsOf(a.personId, this.now())).find((r) => r.endedAt === null && r.projectId === projectId);
    return {
      project: scope.project, reviewer, brainOn: this.fleet.brain.adminOn(), run: open ? await this.runView(open) : null, sessions,
      estimate: { project, own, total, reads, tokens }, limits: { memories: REVIEW_MEMORIES_MAX, proposals: REVIEW_PROPOSALS_MAX, minutes: REVIEW_RUN_MS / 60_000 },
    };
  }

  /** The starter confirms: a run for one project, bound to one live session of theirs. The Admin's Brain flag, their Reviewer switch and the session's reporter at Read and write all have to allow it. */
  async start(a: Actor, body: unknown): Promise<RunView> {
    if (!isObject(body)) throw invalid('The run is a JSON object');
    const projectId = body.projectId;
    const sessionId = body.sessionId;
    if (typeof projectId !== 'number' || !Number.isSafeInteger(projectId) || projectId < 1) throw invalid('projectId is the project to review');
    if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 255) throw invalid('sessionId is the session that will do the run');
    await this.requests.scopeOf(a, projectId, false, true);
    if (!this.fleet.brain.adminOn()) throw new Refused(403, 'brain-off', BRAIN_OFF_WORDS);
    if (!(await this.store.reviewerOn(a.personId))) throw new Refused(403, 'reviewer-off', 'Your Reviewer switch is off. Turn it on in Settings to start a run.');
    const row = await this.fleet.db.getSession(sessionId);
    if (!row || row.owner_id !== a.personId || !this.fleet.isLive(row.id)) throw new Refused(404, 'not-found', 'No such session');
    if ((await this.fleet.storage.projects.projectOfSession(row.id))?.projectId !== projectId) throw new Refused(422, 'no-project', 'This session did not start in this project.');
    const grant = await this.fleet.brain.decide(row.id, row.owner_id);
    if (!grant.ok) throw new Refused(grant.status, grant.code, grant.error);
    if (grant.access !== 'readwrite') throw new Refused(403, 'read-only', 'This session is set to Read in My reporters: a review run needs Read and write.');
    try {
      const run = await this.store.startRun({ starterId: a.personId, starterName: a.name, sessionId: row.id, projectId }, this.now());
      this.d.logger.info('brain.review_started', `podium: ${a.name} started a review run`, { person_id: a.personId, project_id: projectId, session_id: row.id, run_id: run.id });
      this.changed();
      return this.runView(run);
    } catch (err) {
      if (err instanceof ReviewError && err.code === 'already-running') throw new Refused(409, 'already-running', 'A run is already open for this session or in this project. End it first.');
      throw err;
    }
  }

  /** The starter ends their run. Another person's run, and one that is not there, are the same answer. */
  async end(a: Actor, runId: string): Promise<RunView> {
    const run = await this.store.getRun(runId, this.now());
    if (!run || run.starterId !== a.personId) throw new Refused(404, 'not-found', 'No such run');
    const ended = (await this.store.endRun(run.id, 'starter', this.now()))!;
    this.changed();
    this.d.logger.info('brain.review_ended', `podium: ${a.name} ended a review run`, { person_id: a.personId, project_id: run.projectId, run_id: run.id, how: ended.endedHow });
    return this.runView(ended);
  }

  /** The person's own runs, the open ones first. */
  async runs(a: Actor, projectId: number | null): Promise<RunView[]> {
    const rows = (await this.store.runsOf(a.personId, this.now())).filter((r) => projectId === null || r.projectId === projectId);
    return Promise.all(rows.map((r) => this.runView(r)));
  }

  // ---- a proposal: the console ----------------------------------------------------------------------------------------------

  /**
   * The proposals of the person's own runs, of the projects they are a member of (`scope=mine`, the default), or the proposals about a project's memories that its maintainers read (`scope=maintain`, with a `projectId`
   * the person maintains): every starter's, project memories only, never a personal memory's. Newest first and paged. `open` is what waits (open and stale), `decided` the rest.
   */
  async list(a: Actor, q: Record<string, unknown>): Promise<{ total: number; page: number; pageSize: number; rows: ProposalView[]; counts: { open: number; decided: number } }> {
    const one = (v: unknown): string => (typeof v === 'string' ? v : '');
    const state = one(q.state) || 'open';
    if (state !== 'open' && state !== 'decided' && state !== 'all') throw invalid('state is open, decided or all');
    const scope = one(q.scope) || 'mine';
    if (scope !== 'mine' && scope !== 'maintain') throw invalid('scope is mine or maintain');
    const runId = one(q.runId);
    if (runId !== '' && !MEMORY_ID.test(runId)) throw invalid('runId is a run');
    const project = one(q.projectId) === '' ? null : Number(q.projectId);
    if (project !== null && (!Number.isSafeInteger(project) || project < 1)) throw invalid('projectId is a project');
    // A dismissed proposal and one asked again (#1727) are in no list and no count.
    const open_: ReviewState[] = ['open', 'stale'];
    const decided_: ReviewState[] = ['approved', 'requested', 'rejected', 'expired'];
    const states = (s: 'open' | 'decided' | 'all'): ReviewState[] => (s === 'open' ? open_ : s === 'decided' ? decided_ : [...open_, ...decided_]);
    let base: Omit<ProposalQuery, 'states'>;
    if (scope === 'mine') base = { starterId: a.personId, projectIds: project === null ? a.reader.memberOf : a.reader.memberOf.filter((p) => p === project), ...(runId === '' ? {} : { runId }) };
    else {
      if (project === null) throw invalid('A maintainer reads the proposals of one project: projectId is required');
      await this.maintained(a, project);
      base = { projectIds: [project], memoryKind: 'project', ...(runId === '' ? {} : { runId }) };
    }
    const page = Number(q.page);
    const size = Number(q.pageSize);
    const [rows, open, done] = await Promise.all([
      this.store.listProposals({ ...base, states: states(state) }, { page: Number.isSafeInteger(page) ? page : 1, pageSize: [25, 50, 100].includes(size) ? size : 25 }),
      this.store.listProposals({ ...base, states: states('open') }, { page: 1, pageSize: 1 }),
      this.store.listProposals({ ...base, states: states('decided') }, { page: 1, pageSize: 1 }),
    ]);
    return { total: rows.total, page: rows.page, pageSize: rows.pageSize, rows: await this.proposalViews(a, rows.rows), counts: { open: open.total, decided: done.total } };
  }

  /** The person maintains this project: a maintainer's read of its proposals is the read of its requests, recorded in the Admin log for an Admin who is a member, and refused to anyone else (an Admin who is not a member too). */
  private async maintained(a: Actor, projectId: number): Promise<void> {
    const scope = await this.requests.scopeOf(a, projectId, false, true);
    if (scope.role !== 'maintainer') throw new Refused(403, 'not-a-maintainer', 'Only a maintainer of this project reads the proposals about its memories and decides the flags among them.');
  }

  /** One proposal of the person's own, with the new text it proposes (an edit) and the memory's current text to read it against. Reading it is the person reading their own run's words and a memory they may read. */
  async detail(a: Actor, id: string): Promise<{ proposal: ProposalView; proposed: BrainContentIn | null; current: { version: string; content: Pick<BrainContentIn, 'type' | 'name' | 'description' | 'body' | 'tags'> } | null; target: { id: string; name: string } | null; linkNames: Record<string, string> }> {
    const p = await this.reach(a, id, true);
    const [view] = await this.proposalViews(a, [p]);
    const brain = this.fleet.brainFor(a.toucher);
    const header = await brain.memoryHeader(p.memoryId);
    let current: { version: string; content: Pick<BrainContentIn, 'type' | 'name' | 'description' | 'body' | 'tags'> } | null = null;
    if (header && alive(header) && (await this.readable(a, header))) {
      const opened = await brain.memoryView(p.memoryId);
      if (opened?.current) current = { version: opened.current.id, content: { type: opened.current.content.type, name: opened.current.content.name, description: opened.current.content.description, body: opened.current.content.body, tags: opened.current.content.tags } };
    }
    let target: { id: string; name: string } | null = null;
    if (p.targetMemory !== null) {
      const t = await brain.memoryHeader(p.targetMemory);
      if (t && alive(t) && (await this.readable(a, t))) target = { id: t.id, name: (await brain.memoryView(t.id))?.current?.content.name ?? '' };
    }
    // The names of what the current text links to (#1850), read under the person's own access: a link to a memory they may not read, or one that is gone, has no name.
    const linked = [...new Set([...(current?.content.body ?? '').matchAll(/\[\[id:([0-9a-f-]+)\]\]/g)].map((m) => m[1]!))];
    const linkNames: Record<string, string> = {};
    for (let i = 0; i < linked.length; i += NAMES_AT_ONCE) for (const m of await this.fleet.brainSearch.summaries(a.reader, linked.slice(i, i + NAMES_AT_ONCE))) linkNames[m.id] = m.name;
    return { proposal: view!, proposed: p.content, current, target, linkNames };
  }

  /**
   * A proposal the person may reach: one of their own runs in a project they are a member of, or one about a project memory of a project they maintain (the maintainers' read, recorded for an Admin who is a member). Another
   * person's personal-memory proposal, another project's, a project the person left and one that is not there are the same answer.
   */
  private async reach(a: Actor, id: string, withContent = false): Promise<ReviewProposal> {
    const p = MEMORY_ID.test(id) ? await this.store.getProposal(id, { withContent }) : undefined;
    if (!p) throw noProposal();
    if (p.starterId === a.personId && a.reader.memberOf.includes(p.projectId)) return p;
    if (p.memoryKind === 'project' && (a.reader.maintainerOf ?? []).includes(p.projectId)) {
      await this.maintained(a, p.projectId);
      return p;
    }
    throw noProposal();
  }

  /** Whether the person may read this memory in the run's project: their own personal memory, or a project memory of a project they are a member of that flags have not hidden from them. */
  private async readable(a: Actor, h: MemoryRow): Promise<boolean> {
    if (h.kind === 'personal') return h.ownerId === a.personId;
    if (h.projectId === null || !a.reader.memberOf.includes(h.projectId)) return false;
    return !(await this.fleet.brainFor(a.toucher).isHidden(h.id)) || (a.reader.maintainerOf ?? []).includes(h.projectId);
  }

  /**
   * Rejects a proposal (a reason of 1 to 200 characters, which an out-of-date one can be rejected with too) or approves it. The starter decides a proposal about their own memory, and an approval makes it at once: a new version that
   * names the run and the approver, the memory in the trash, a `supersedes` edge or the flag. A maintainer of the project decides a flag proposal about a project memory (an approval is their own flag, with #1404's notices); the
   * other proposals about a project memory are requests already and are decided there (`already-decided` here).
   * A proposal against a version that changed since is `stale-proposal` and changes nothing. An out-of-date one can instead be dismissed or asked again (#1727), by the same people as a rejection and with no reason: a proposal
   * that is not out of date is `not-stale`.
   */
  async decide(a: Actor, id: string, body: unknown): Promise<{ proposal: ProposalView; applied: { memoryId: string; version: string | null } | null; requestId: string | null }> {
    if (!isObject(body)) throw invalid('The decision is a JSON object');
    const outcome = OUTCOMES.get(body.outcome);
    if (outcome === undefined) throw invalid('outcome is approve, reject, dismiss or again');
    const reason = textField(body, 'reason')?.trim();
    if ((outcome === 'dismissed' || outcome === 'again') && reason !== undefined) throw invalid('Only a rejection has a reason');
    if (outcome === 'rejected' && (reason === undefined || reason.length < 1 || reason.length > DECISION_REASON_MAX)) throw invalid(`A rejection has a reason of 1 to ${DECISION_REASON_MAX} characters`);
    if (outcome === 'approved' && reason !== undefined && reason !== '') throw invalid('Only a rejection has a reason');
    if (reason && secretPatternNames(reason).length > 0) throw new Refused(422, 'secret-found', `Nothing was decided: the reason looks like it holds a secret (${secretPatternNames(reason).join(', ')}). Remove it and send again.`);
    const p = await this.reach(a, id, true);
    // A project memory's flag is the maintainers' to decide, the starter's own run included unless they maintain the project.
    if (p.memoryKind === 'project' && !(a.reader.maintainerOf ?? []).includes(p.projectId)) throw new Refused(403, 'not-a-maintainer', 'Only a maintainer of this project decides a proposal about its memories.');
    if (outcome === 'rejected') {
      const done = await this.settle(p.id, 'rejected', a, { reason: reason! });
      return { proposal: (await this.proposalViews(a, [done]))[0]!, applied: null, requestId: null };
    }
    if (outcome === 'dismissed' || outcome === 'again') {
      if (p.state !== 'open' && p.state !== 'stale') throw decided();
      if (!(await this.staleOf(this.fleet.brainFor(a.toucher), p))) throw new Refused(409, 'not-stale', NOT_STALE_WORDS);
      const done = await this.settle(p.id, outcome, a);
      return { proposal: (await this.proposalViews(a, [done]))[0]!, applied: null, requestId: null };
    }
    if (p.state === 'stale') throw stale();
    if (p.state !== 'open') throw decided();
    const brain = this.fleet.brainFor(a.toucher);
    if (await this.staleOf(brain, p)) {
      await this.settle(p.id, 'stale', a).catch(() => undefined);
      throw stale();
    }
    const header = (await brain.memoryHeader(p.memoryId))!;
    if (!(await this.readable(a, header))) throw noProposal();
    try {
      const out = header.kind === 'personal' ? await this.applyPersonal(a, brain, p) : await this.applyProjectFlag(a, p);
      const done = await this.settle(p.id, 'approved', a);
      return { proposal: (await this.proposalViews(a, [done]))[0]!, applied: out.applied, requestId: null };
    } catch (err) {
      // Two approvals at once: the second finds the memory already changed, which is not its own failure.
      if ((await this.store.getProposal(p.id))?.state !== 'open') throw decided();
      if (err instanceof BrainError && err.code === 'version-mismatch') {
        await this.settle(p.id, 'stale', a).catch(() => undefined);
        throw stale();
      }
      throw err;
    }
  }

  /** Ends a proposal, once: one that was decided meanwhile is `already-decided`. */
  private async settle(id: string, outcome: DecideOutcome, a: Actor, o: { reason?: string; requestId?: string } = {}): Promise<ReviewProposal> {
    try {
      const done = await this.store.decideProposal(id, outcome, a.personId, this.now(), o);
      this.changed();
      return done;
    } catch (err) {
      if (err instanceof ReviewError && err.code === 'already-decided') throw decided();
      throw err;
    }
  }

  private reviewActor(p: ReviewProposal): BrainActor {
    return { kind: 'review', id: p.runId, name: p.agent?.name ?? 'review run' };
  }

  /** A personal memory's change, by its owner's approval. */
  private async applyPersonal(a: Actor, brain: AuditedBrain, p: ReviewProposal): Promise<{ applied: { memoryId: string; version: string | null } | null; requestId: null }> {
    const now = this.now();
    if (p.change === 'flag') {
      await this.fleet.brainWeights.flag({ ...a.toucher, personId: a.personId }, a.reader, p.memoryId, p.reason ?? undefined);
      return { applied: { memoryId: p.memoryId, version: p.baseVersion }, requestId: null };
    }
    if (p.change === 'edit') {
      const saved = await brain.saveMemory(p.memoryId, { version: p.baseVersion, content: p.content!, author: this.reviewActor(p), approvedBy: a.author }, now, await brain.brainLimits());
      return { applied: { memoryId: p.memoryId, version: saved.memory.versionId }, requestId: null };
    }
    if (p.change === 'merge') {
      await brain.addEdge({ kind: 'supersedes', fromId: p.targetMemory!, toId: p.memoryId, by: a.author }, now);
      return { applied: { memoryId: p.memoryId, version: p.baseVersion }, requestId: null };
    }
    // Recently deleted names the review and the reason it gave, and the approver stays in the proposal's own record (#1679).
    const trashed = await brain.trashMemory(p.memoryId, this.reviewActor(p), now, p.baseVersion, p.reason || undefined);
    return { applied: { memoryId: p.memoryId, version: trashed.versionId }, requestId: null };
  }

  /** A flag proposal about a project memory, approved by a maintainer: their own flag, with the notices of the project's flags. */
  private async applyProjectFlag(a: Actor, p: ReviewProposal): Promise<{ applied: { memoryId: string; version: string | null } | null }> {
    const out = await this.fleet.brainWeights.flag({ ...a.toucher, personId: a.personId }, a.reader, p.memoryId, p.reason ?? undefined);
    await this.requests.flagged(a, p.memoryId, out);
    return { applied: { memoryId: p.memoryId, version: p.baseVersion } };
  }

  /**
   * The request a project memory's edit, delete or merge becomes the moment it is proposed (SPEC 13.6): the starter's own request to the maintainers, from their agent, saying it comes from a review run. A link is made from
   * the memory that replaces the other, so a merge names the target's own version.
   */
  private async requestFor(a: Actor, p: ReviewProposal): Promise<string> {
    const why = `From review run ${p.runId.slice(0, 8)}: ${p.reason ?? ''}`.slice(0, 500);
    let body: Record<string, unknown>;
    if (p.change === 'edit') body = { action: 'update', memoryId: p.memoryId, version: p.baseVersion, type: p.content!.type, name: p.content!.name, description: p.content!.description, body: p.content!.body, tags: p.content!.tags, resources: p.content!.resources, reason: why };
    else if (p.change === 'delete') body = { action: 'remove', memoryId: p.memoryId, version: p.baseVersion, reason: why };
    else {
      const target = await this.fleet.brainFor(a.toucher).memoryHeader(p.targetMemory!);
      if (!target) throw stale();
      body = { action: 'link', memoryId: p.targetMemory!, version: target.versionId, targetMemory: p.memoryId, linkKind: 'supersedes', reason: why };
    }
    const out = await this.requests.submit(a, p.projectId, body).catch((err: unknown) => {
      throw err instanceof Refused && err.code === 'stale-request' ? new Refused(409, 'version-mismatch', STALE_WORDS) : err;
    });
    return out.request.id;
  }

  // ---- the agent's door ---------------------------------------------------------------------------------------------------

  /**
   * What an agent's review call is judged by, after the brain's own gate: the run bound to this session, which must be open, started by this session's person, who must still have the Reviewer switch on and still be a member
   * of its project. A run that fails the last two ends. `no-run` for any other session, and for none.
   */
  async runFor(a: Actor): Promise<ReviewRun> {
    const sessionId = a.toucher.sessionId!;
    const run = await this.store.runOfSession(sessionId, this.now());
    if (!run || run.starterId !== a.personId) throw await this.noRunOf(a.personId, sessionId);
    if (!(await this.store.reviewerOn(a.personId))) {
      await this.store.endRun(run.id, 'off', this.now());
      this.changed();
      throw noRun(REVIEWER_OFF_WORDS);
    }
    if (a.reader.projectId !== run.projectId || !a.reader.memberOf.includes(run.projectId)) {
      await this.store.endRun(run.id, 'left', this.now());
      this.changed();
      throw noRun(LEFT_WORDS);
    }
    await this.store.noteAgent(run.id, { id: a.agent!.id, name: a.agent!.name });
    return run;
  }

  /** Ids of the runs the brain's gate ended. */
  private readonly gateOff = new Set<string>();

  /** The refusal for a session with no open run: how its last run ended, or, for a session that never had one, how to start one. Only the person's own runs are read. */
  private async noRunOf(personId: number, sessionId: string): Promise<Refused> {
    const last = (await this.store.runsOf(personId, this.now(), 200)).find((r) => r.sessionId === sessionId && r.endedHow !== null);
    if (!last) return noRun();
    return noRun(this.gateOff.has(last.id) ? GATE_OFF_WORDS : ENDED_WORDS[last.endedHow!]);
  }

  /** The session's run ends because its brain or reporter went off (the gate refused), or the session ended. */
  async endSessionRun(sessionId: string, how: 'off' | 'session'): Promise<void> {
    const ended = await this.store.endRunOfSession(sessionId, how, this.now());
    if (!ended) return;
    if (how === 'off') {
      this.gateOff.add(ended.id);
      if (this.gateOff.size > GATE_OFF_MAX) this.gateOff.delete(this.gateOff.values().next().value as string);
    }
    this.changed();
  }

  /**
   * `podium_brain_review_queue`: the next memories the run may look at, oldest unreviewed first, each with why it is queued. The run reads this project's memories and the starter's own of this project and no one else's. Each
   * memory is shown once per run and counted against the 500; an empty answer with `done` means there is nothing more (or the 500 are used). A memory a person asked the review to look at again (#1727) comes first, even if
   * the run was shown it or nothing else queues it, and only once: showing it makes its proposal `dismissed`. One the run may not read, or that the 500 leave no room for, stays asked.
   */
  async queue(a: Actor, run: ReviewRun, raw: unknown): Promise<{ items: QueueItem[]; done: boolean; left: { memories: number; proposals: number }; expiresAt: number }> {
    if (this.fleet.brainSearch.status().state !== 'ready') throw new IndexingError();
    const asked = Number(raw);
    const limit = Number.isSafeInteger(asked) && asked >= 1 ? Math.min(asked, QUEUE_PAGE_MAX) : QUEUE_PAGE_DEFAULT;
    const seen = new Set(await this.store.readsOf(run.id));
    const again = await this.askedAgain(a, run);
    const all = await this.candidates(a, run, [...again.keys()]);
    const byId = new Map(all.map((c) => [c.memoryId, c]));
    const first = [...again.keys()].flatMap((id) => byId.get(id) ?? []).map((c) => ({ ...c, reasons: ['asked-again' as const, ...c.reasons] }));
    const pool = all.filter((c) => !again.has(c.memoryId) && !seen.has(c.memoryId) && c.reasons.length > 0);
    const reviewed = new Map<string, number>();
    const ids = [...first, ...pool].map((c) => c.memoryId);
    for (let i = 0; i < ids.length; i += 200) for (const r of await this.store.lastReviewed(ids.slice(i, i + 200))) reviewed.set(r.memoryId, r.t);
    const withReviewed = (c: Candidate): Candidate => ({ ...c, lastReviewed: reviewed.get(c.memoryId) ?? null });
    const queued = [
      ...first.map(withReviewed),
      ...pool.map(withReviewed).sort((x, y) => (x.lastReviewed ?? 0) - (y.lastReviewed ?? 0) || x.updatedAt - y.updatedAt || (x.memoryId < y.memoryId ? -1 : x.memoryId > y.memoryId ? 1 : 0)),
    ];
    // A memory that was never shown to any run is `new` only while it is young; the order above puts what no run has seen first. One asked again that this run was shown is counted already.
    const page = queued.slice(0, limit);
    const counted = new Set(await this.store.noteReads(run.id, page.filter((c) => !seen.has(c.memoryId)).map((c) => c.memoryId), this.now()));
    const shown = page.filter((c) => seen.has(c.memoryId) || counted.has(c.memoryId));
    for (const c of shown) for (const p of again.get(c.memoryId) ?? []) await this.useUp(a, p);
    const items = shown.map(({ weight: _w, ...item }) => item);
    const fresh = await this.store.getRun(run.id, this.now());
    const left = { memories: Math.max(0, REVIEW_MEMORIES_MAX - (fresh?.reads ?? run.reads)), proposals: Math.max(0, REVIEW_PROPOSALS_MAX - (fresh?.proposals ?? run.proposals)) };
    return { items, done: items.length === 0 || left.memories === 0, left, expiresAt: run.startedAt + REVIEW_RUN_MS };
  }

  /**
   * The memories a person asked a review to look at again (#1727) that this run's starter may be shown, the longest asked first, each with its proposals: a project memory's for any run of its project, a personal memory's for its
   * owner's runs alone. Whether the memory may still be read is `candidates`'.
   */
  private async askedAgain(a: Actor, run: ReviewRun): Promise<Map<string, ReviewProposal[]>> {
    const rows: ReviewProposal[] = [];
    for (let page = 1; ; page++) {
      const got = await this.store.listProposals({ projectId: run.projectId, states: ['again'] }, { page, pageSize: 100 });
      rows.push(...got.rows);
      if (page * got.pageSize >= got.total) break;
    }
    const out = new Map<string, ReviewProposal[]>();
    const mine = rows.filter((p) => p.memoryKind === 'project' || p.starterId === a.personId);
    for (const p of mine.sort((x, y) => x.decidedAt! - y.decidedAt! || (x.id < y.id ? -1 : 1))) out.set(p.memoryId, [...(out.get(p.memoryId) ?? []), p]);
    return out;
  }

  /** A proposal asked again whose memory was shown to a run is done with. One another run used up meanwhile is left. */
  private async useUp(a: Actor, p: ReviewProposal): Promise<void> {
    try {
      await this.store.decideProposal(p.id, 'dismissed', p.decidedBy ?? a.personId, this.now());
    } catch (err) {
      if (!(err instanceof ReviewError && err.code === 'already-decided')) throw err;
    }
  }

  /**
   * The memories a run may look at, with the reasons each is queued for: the project's and the starter's own of this project, the oldest changed first, at most 1,000 of each, and those of `also` that the run may read and the
   * scan did not reach.
   */
  private async candidates(a: Actor, run: ReviewRun, also: string[]): Promise<Candidate[]> {
    const brain = this.fleet.brainFor(a.toucher);
    const index = this.fleet.brainSearch.index;
    const now = this.now();
    // A maintainer of the project is shown the memories flags have hidden from the members too: those are the ones that need a look.
    const maintains = await this.fleet.storage.projects.maintainerOf(run.projectId, a.personId);
    const reader: BrainReader = { personId: a.personId, projectId: run.projectId, memberOf: [run.projectId], ...(maintains ? { maintainerOf: [run.projectId] } : {}) };
    const all: Candidate[] = [];
    const add = (m: ListedMemory): void => {
      if (m.kind === 'personal' && m.ownerId !== a.personId) return;
      const weight = index.weightAt(m.id, now);
      const superseded = index.supersededBy(m.id).some((from) => index.weightAt(from, now) > weight);
      const reasons: QueueReason[] = [];
      if (m.state === 'flagged' || m.flaggers > 0) reasons.push('flagged');
      if (weight < 0) reasons.push('downvoted');
      if (superseded) reasons.push('superseded');
      if ((m.checkedAt ?? m.updatedAt) < now - UNCHECKED_DAYS * DAY_MS) reasons.push('not-checked');
      all.push({
        memoryId: m.id, kind: kindOf(m), type: m.type, name: m.name, description: m.description, version: m.versionId!, reasons, flagged: m.state === 'flagged', updatedAt: m.updatedAt, checkedAt: m.checkedAt, lastReviewed: null, weight,
      });
    };
    for (const kind of ['project', 'personal'] as const) {
      const q: ReadableList = { sort: 'changed', kind, project: run.projectId, states: ['active', 'flagged'] };
      const total = (await brain.listReadable(reader, q, { page: 1, pageSize: 1 })).total;
      const pages = Math.ceil(total / SCAN_PAGE);
      // The oldest first: the list is newest first, so its last pages are read, the last first.
      for (let page = pages; page >= 1 && page > pages - SCAN_PER_SOURCE / SCAN_PAGE; page--) {
        const rows = (await brain.listReadable(reader, q, { page, pageSize: SCAN_PAGE })).rows;
        for (const m of [...rows].reverse()) add(m);
      }
    }
    const got = new Set(all.map((c) => c.memoryId));
    const missed = also.filter((id) => !got.has(id));
    for (let i = 0; i < missed.length; i += SCAN_PAGE) {
      const q: ReadableList = { sort: 'changed', project: run.projectId, states: ['active', 'flagged'], ids: missed.slice(i, i + SCAN_PAGE) };
      for (const m of (await brain.listReadable(reader, q, { page: 1, pageSize: SCAN_PAGE })).rows) add(m);
    }
    // Two memories of one name, in either source, are possible duplicates of each other.
    const names = new Map<string, number>();
    for (const c of all) names.set(nameKey(c.name), (names.get(nameKey(c.name)) ?? 0) + 1);
    for (const c of all) if ((names.get(nameKey(c.name)) ?? 0) > 1) c.reasons.push('duplicate');
    // Young and never shown to a run: new.
    const unseen = new Set(all.map((c) => c.memoryId));
    for (let i = 0; i < all.length; i += 200) for (const r of await this.store.lastReviewed(all.slice(i, i + 200).map((c) => c.memoryId))) unseen.delete(r.memoryId);
    for (const c of all) if (unseen.has(c.memoryId) && c.updatedAt >= now - NEW_DAYS * DAY_MS && !c.reasons.includes('flagged')) c.reasons.unshift('new');
    return all;
  }

  /**
   * `podium_brain_review_propose`: a proposal against one memory, at the version the reviewer saw. It changes nothing. `flag` (a reason, a note), `edit` (the new text, merged over the memory's own), `merge` (this memory into
   * `target`, as a `supersedes` edge) or `delete` (a reason). The memory must be one the run may read, and the texts are checked as any save is, secrets included.
   */
  async propose(a: Actor, run: ReviewRun, body: unknown): Promise<{ proposal: ProposalView; run: { open: boolean; endedHow: string | null; left: { proposals: number } } }> {
    if (!isObject(body)) throw invalid('The proposal is a JSON object');
    const memoryId = body.memoryId;
    if (typeof memoryId !== 'string' || !MEMORY_ID.test(memoryId)) throw new Refused(404, 'not-found', 'No such memory');
    const change = body.change;
    if (typeof change !== 'string' || !(REVIEW_CHANGES as readonly string[]).includes(change)) throw invalid('change is flag, edit, merge or delete');
    const version = textField(body, 'version');
    if (version === undefined || version === '') throw invalid('A proposal names the version of the memory it was made against');
    const reason = textField(body, 'reason')?.trim() ?? '';
    const note = textField(body, 'note')?.trim() ?? '';
    if (reason.length < 1 || reason.length > REVIEW_REASON_MAX) throw invalid(`reason is 1 to ${REVIEW_REASON_MAX} characters`);
    if (note.length > REVIEW_NOTE_MAX) throw invalid(`note is at most ${REVIEW_NOTE_MAX} characters`);
    if (change !== 'flag' && note !== '') throw invalid('Only a flag has a note');
    for (const t of [reason, note]) {
      const found = secretPatternNames(t);
      if (found.length > 0) throw new Refused(422, 'secret-found', `Nothing was proposed: the text looks like it holds a secret (${found.join(', ')}). Remove it and send again.`);
    }
    const brain = this.fleet.brainFor(a.toucher);
    const header = await brain.memoryHeader(memoryId);
    if (!header || !(await this.inRun(a, run, header))) throw noMemory();
    if (header.versionId !== version) throw new Refused(409, 'version-mismatch', 'The memory changed since this version: open it again and propose against the new one.');
    const view = await brain.memoryView(memoryId);
    if (!view?.current) throw noMemory();
    let content: BrainContentIn | null = null;
    let target: string | null = null;
    if (change === 'edit') {
      content = mergedContent(fieldsOf(body), view.current.content);
      checkContent(content, await brain.brainLimits(), view.current.content);
    } else if (change === 'merge') {
      const t = body.target;
      if (typeof t !== 'string' || !MEMORY_ID.test(t) || t === memoryId) throw invalid('target is the other memory this one is merged into');
      const other = await brain.memoryHeader(t);
      if (!other || !(await this.inRun(a, run, other)) || other.kind !== header.kind) throw noMemory();
      target = t;
    }
    try {
      const saved = await this.store.propose({
        runId: run.id, memoryId, memoryKind: kindOf(header), memoryName: view.current.content.name, baseVersion: version, change: change as ReviewChange, reason, ...(note === '' ? {} : { note }), ...(content ? { content } : {}),
        ...(target ? { targetMemory: target } : {}), agent: { id: a.agent!.id, name: a.agent!.name },
      }, this.now());
      this.changed();
      let made = saved;
      // A project memory's edit, delete or merge is a request to its maintainers from the moment it is proposed; a flag waits for a maintainer, and a personal memory's proposal for its owner, the starter.
      if (header.kind === 'project' && change !== 'flag') {
        try {
          made = await this.settle(saved.id, 'requested', a, { requestId: await this.requestFor(a, saved) });
        } catch (err) {
          await this.settle(saved.id, 'stale', a).catch(() => undefined);
          throw err;
        }
      }
      const after = await this.store.getRun(run.id, this.now());
      return {
        proposal: (await this.proposalViews(a, [made]))[0]!,
        run: { open: after?.endedAt === null, endedHow: after?.endedHow ?? null, left: { proposals: Math.max(0, REVIEW_PROPOSALS_MAX - (after?.proposals ?? 0)) } },
      };
    } catch (err) {
      if (err instanceof ReviewError && err.code === 'no-run') throw await this.noRunOf(a.personId, run.sessionId);
      throw err;
    }
  }

  /** Whether a memory is one this run may read and propose about: a living memory of the run's project, or the starter's own personal memory of it. Another person's personal memory is not found. */
  private async inRun(a: Actor, run: ReviewRun, h: MemoryRow): Promise<boolean> {
    if (!alive(h) || h.projectId !== run.projectId) return false;
    if (h.kind === 'personal') return h.ownerId === a.personId;
    return !(await this.fleet.brainFor(a.toucher).isHidden(h.id)) || (await this.fleet.storage.projects.maintainerOf(run.projectId, a.personId));
  }

  /** The reviewer says the run is done. */
  async finish(a: Actor, run: ReviewRun): Promise<RunView> {
    const ended = (await this.store.endRun(run.id, 'reviewer', this.now()))!;
    this.changed();
    return this.runView(ended);
  }

  runViewOf(r: ReviewRun): Promise<RunView> {
    return this.runView(r);
  }
}
