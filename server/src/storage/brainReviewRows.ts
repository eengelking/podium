// The reviewer's data (#1407, SPEC 13.6, 13.9 and 13.11): a person's Reviewer switch, a run bound to one session, the memories a run has been shown, and the review log of proposals. Nothing in this file touches a database;
// `brainReviewStore.ts` holds the store over the queries each adapter writes. A proposal changes nothing: only an approval, made by the route over the memory store, does.
import type { BrainContentIn } from './brainRows.js';
import type { Paged, PageIn } from './rows.js';


/** The most memories a run is shown, the most proposals it makes and how long it lasts (SPEC 13.9). Fixed, not settings. */
export const REVIEW_MEMORIES_MAX = 500;
export const REVIEW_PROPOSALS_MAX = 200;
export const REVIEW_RUN_MS = 2 * 60 * 60 * 1000;
/** A proposal and its outcome are kept this long after it was decided (SPEC 13.9). An open one is ended as `expired` after as long. */
export const REVIEW_KEEP_DAYS = 90;
/** The most characters of a proposal's reason and of its note. */
export const REVIEW_REASON_MAX = 200;
export const REVIEW_NOTE_MAX = 1_000;

export const REVIEW_CHANGES = ['flag', 'edit', 'merge', 'delete'] as const;
export type ReviewChange = (typeof REVIEW_CHANGES)[number];

/**
 * `open` waits for its approver. `approved` was applied. `requested` is a proposal to edit, delete or merge a project memory: it became a request to the project's maintainers (`requestId`) when it was made, and the request holds what
 * happens next. `rejected` was refused. `stale` was made against a version that has changed since (or a memory that is gone): it cannot be approved, only rejected, dismissed or asked again. `expired` lapsed unanswered.
 * `dismissed` (#1727) is an out-of-date proposal removed with no reason. `again` is one whose memory a person asked the review to look at again: a run that may read the memory is shown it first, and the proposal then becomes
 * `dismissed`. Neither is in the console's lists.
 */
export const REVIEW_STATES = ['open', 'approved', 'requested', 'rejected', 'stale', 'expired', 'dismissed', 'again'] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export type DecideOutcome = Exclude<ReviewState, 'open' | 'expired'>;

/** How a run ended: the reviewer said so, its starter did, 200 proposals, 2 hours, its session ended, the Reviewer switch or the reporter's mode went off, or its starter left the project. */
const REVIEW_ENDS = ['reviewer', 'starter', 'proposals', 'time', 'session', 'off', 'left'] as const;
export type ReviewEnd = (typeof REVIEW_ENDS)[number];

export type ReviewErrorCode = 'invalid' | 'not-found' | 'no-run' | 'already-running' | 'already-decided';

export class ReviewError extends Error {
  constructor(readonly code: ReviewErrorCode, message: string) {
    super(message);
  }
}

export interface ReviewAgent {
  id: string;
  name: string;
}

export interface ReviewRun {
  id: string;
  starterId: number;
  starterName: string;
  sessionId: string;
  projectId: number;
  startedAt: number;
  endedAt: number | null;
  endedHow: ReviewEnd | null;
  /** The agent that is doing the run, as the first call of its tools named it; null until then. */
  agent: ReviewAgent | null;
  /** How many memories the run has been shown, and how many proposals it has made. */
  reads: number;
  proposals: number;
}

interface NewRun {
  starterId: number;
  starterName: string;
  sessionId: string;
  projectId: number;
}

export interface ReviewProposal {
  id: string;
  runId: string;
  starterId: number;
  projectId: number;
  memoryId: string;
  /** The person who started the run, by the name they had. */
  starterName: string;
  /** `project` or `personal`: a project memory's proposal is read by the project's maintainers too; a personal memory's by its starter alone. */
  memoryKind: 'project' | 'personal';
  /** The memory's name when the proposal was made; null once the memory's text was purged. */
  memoryName: string | null;
  /** The version the proposal is against. An approval is refused when it is no longer current. */
  baseVersion: string;
  change: ReviewChange;
  /** What the reviewer typed: null once the memory was purged. */
  reason: string | null;
  note: string | null;
  /** An edit's new text, while the proposal is open and the caller asked for it; gone once it is decided or the memory was purged. */
  content: BrainContentIn | null;
  /** A merge's other end: the memory this one is merged into. */
  targetMemory: string | null;
  state: ReviewState;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: number | null;
  /** What the approver typed when rejecting. */
  decisionReason: string | null;
  /** The request an approved proposal about a project memory became. */
  requestId: string | null;
  agent: ReviewAgent | null;
}

export interface NewProposal {
  runId: string;
  memoryId: string;
  memoryKind: 'project' | 'personal';
  memoryName: string;
  baseVersion: string;
  change: ReviewChange;
  reason: string;
  note?: string | null;
  content?: BrainContentIn | null;
  targetMemory?: string | null;
  agent?: ReviewAgent | null;
}

export interface ProposalQuery {
  starterId?: number;
  projectId?: number;
  /** Only these projects (a person who has left one reads none of its proposals); none given is every project. */
  projectIds?: number[];
  runId?: string;
  memoryId?: string;
  /** Only proposals about a project's memories, or only a person's own. */
  memoryKind?: 'project' | 'personal';
  /** Every state when empty. */
  states?: ReviewState[];
}

export interface BrainReviewApi {
  /** Whether a person's Reviewer switch is on: off until they turn it on. */
  reviewerOn(personId: number): Promise<boolean>;
  setReviewer(personId: number, on: boolean, now: number): Promise<void>;
  /**
   * Starts a run for one session of its starter in one project. A run that is over its time is ended first. Rejects with `already-running` (a run of this session or of this person in this project is open) and `invalid`.
   * Whether the starter may (a member, a live session of theirs, the switches) is the route's.
   */
  startRun(input: NewRun, now: number): Promise<ReviewRun>;
  /** One run, with its counts; a run over its time is ended as `time` first. Undefined when there is none. */
  getRun(id: string, now: number): Promise<ReviewRun | undefined>;
  /** The open run bound to this session, or undefined; one over its time is ended as `time` and is none. This is how a review call is judged: no other session has a run. */
  runOfSession(sessionId: string, now: number): Promise<ReviewRun | undefined>;
  /** A person's runs, the open ones first, then the later started first, at most `limit` (50 by default). */
  runsOf(personId: number, now: number, limit?: number): Promise<ReviewRun[]>;
  /** Ends an open run, once: ending an ended run changes nothing. Undefined for a run that is not there. */
  endRun(id: string, how: ReviewEnd, now: number): Promise<ReviewRun | undefined>;
  /** Ends the open run of a session, if there is one (its session ended). */
  endRunOfSession(sessionId: string, how: ReviewEnd, now: number): Promise<ReviewRun | undefined>;
  /** Names the agent doing a run, once: the first call that names one stands. */
  noteAgent(runId: string, agent: ReviewAgent): Promise<void>;
  /** The memories a run was shown, in the order shown (by when, then id). */
  readsOf(runId: string): Promise<string[]>;
  /** Counts memories as shown to a run, at most up to 500 in all; resolves with the ids that were counted now (not the ones counted before or over the cap). `no-run` for a run that is over. */
  noteReads(runId: string, memoryIds: string[], now: number): Promise<string[]>;
  /** When each of these memories was last shown to any run, for the queue's order; a memory never shown is not in the list. */
  lastReviewed(memoryIds: string[]): Promise<{ memoryId: string; t: number }[]>;
  /**
   * Records a proposal against a version of a memory, open, in a run that is open. Rejects with `no-run` (the run is over, which includes a run that this call would find over its time) and `invalid`. The 200th proposal
   * ends the run as `proposals`, so the next call is `no-run`. The same memory again by the same run replaces nothing: it is another proposal.
   */
  propose(input: NewProposal, now: number): Promise<ReviewProposal>;
  /** One proposal, with an edit's new text only when `withContent` is set; undefined when there is none. */
  getProposal(id: string, o?: { withContent?: boolean }): Promise<ReviewProposal | undefined>;
  /** The proposals of a person's runs, a project, a run or a memory, newest first and then by id; an edit's text only when `withContent` is set. */
  listProposals(q: ProposalQuery, page?: Partial<PageIn>, o?: { withContent?: boolean }): Promise<Paged<ReviewProposal>>;
  /**
   * Ends an open proposal, once, and removes an edit's new text. `approved` was applied, `requested` became the request `o.requestId`, `rejected` carries `o.reason`, `stale` is a proposal that cannot be approved any more.
   * A stale one can still be `rejected`, `dismissed` or asked `again`, and one asked again can be `dismissed` once. Rejects with `already-decided` for any other change, `not-found` and `invalid`.
   */
  decideProposal(id: string, outcome: DecideOutcome, by: number, now: number, o?: { reason?: string; requestId?: string }): Promise<ReviewProposal>;
  /** Retention (SPEC 13.9): an open run past its two hours ends as `time`, an open proposal older than 90 days ends as `expired` with its text gone, a decided one is removed 90 days after it was decided, and an ended run with no proposal left is removed. Resolves with the counts. */
  sweep(now: number): Promise<{ ended: number; expired: number; proposals: number; runs: number }>;
}
