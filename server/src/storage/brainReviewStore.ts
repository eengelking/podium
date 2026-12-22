// The reviewer's store (#1407, SPEC 13.6, 13.9 and 13.11), once for every adapter. An adapter writes `BrainReviewDb`, one plain query for each method below, and `brainReviewStoreOver` builds the store from it. Nothing here names a
// database. The rules (one open run for a session, the 500 memories and 200 proposals and 2 hours of a run, a proposal that is decided once, the retention) are the same code on every adapter; the order of rows is named on each query.
// A proposal changes no memory: applying an approval is the route's, over the memory store. The text a proposal holds (an edit's new text, the reason and the note, the memory's name) is blanked by `blankProposalsOf` of the
// memory store's own queries when the memory is purged, in the same transaction.
import { randomId, type BrainContentIn } from './brainRows.js';
import { pageIn } from './projectRows.js';
import {
  REVIEW_CHANGES, REVIEW_KEEP_DAYS, REVIEW_MEMORIES_MAX, REVIEW_NOTE_MAX, REVIEW_PROPOSALS_MAX, REVIEW_REASON_MAX, REVIEW_RUN_MS, REVIEW_STATES, ReviewError,
  type BrainReviewApi, type ReviewAgent, type ReviewChange, type ReviewEnd, type ReviewProposal, type ReviewRun, type ReviewState,
} from './brainReviewRows.js';
import type { Paged, PageIn } from './rows.js';

const DAY_MS = 86_400_000;

export interface DbRun {
  id: string;
  starter_id: number;
  starter_name: string;
  session_id: string;
  project_id: number;
  started_at: number;
  ended_at: number | null;
  ended_how: string | null;
  agent_id: string | null;
  agent_name: string | null;
}
export interface DbProposal {
  id: string;
  run_id: string;
  starter_id: number;
  starter_name: string;
  project_id: number;
  memory_id: string;
  memory_kind: string;
  memory_name: string | null;
  base_version: string;
  change_kind: string;
  reason: string | null;
  note: string | null;
  content_json: string | null;
  target_memory: string | null;
  state: string;
  created_at: number;
  decided_at: number | null;
  decided_by: number | null;
  decision_reason: string | null;
  request_id: string | null;
  agent_id: string | null;
  agent_name: string | null;
}
/** A list of proposals: by the person who started the run, a project, a run or a memory, in the states given (any when none). */
export interface DbProposalFilter {
  starter_id?: number;
  project_id?: number;
  project_ids?: number[];
  run_id?: string;
  memory_id?: string;
  memory_kind?: string;
  states: string[];
}

/** The queries the reviewer's store needs. The order of rows is the one named. */
export interface BrainReviewDb {
  /** One transaction; a call made inside one that is open joins it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Whether the person's Reviewer switch is on: undefined for a person who never set it. */
  reviewerRow(personId: number): Promise<{ enabled: number } | undefined>;
  upsertReviewer(personId: number, enabled: number, now: number): Promise<void>;
  insertRun(r: DbRun): Promise<void>;
  runRow(id: string): Promise<DbRun | undefined>;
  /** The runs of a session that are not ended, the later started first. */
  openRunsOfSession(sessionId: string): Promise<DbRun[]>;
  /** The runs of a person, the later started first, then by id. */
  runRowsOf(personId: number, limit: number): Promise<DbRun[]>;
  /** Ends a run that is open. Resolves with how many were ended (0 or 1). */
  endRunRow(id: string, how: string, at: number): Promise<number>;
  /** Names the agent of a run that has none. */
  setRunAgent(id: string, agent: ReviewAgent): Promise<void>;
  /** The open runs of a person in one project. */
  openRunsIn(personId: number, projectId: number): Promise<DbRun[]>;
  countReads(runId: string): Promise<number>;
  /** The memory ids a run was shown, by when then id. */
  readIds(runId: string): Promise<string[]>;
  /** Counts a memory as shown to a run; true when it was not counted before. */
  insertRead(runId: string, memoryId: string, t: number): Promise<boolean>;
  /** The last time each of these memories was shown to any run, by memory id; a memory never shown has no row. At most 200 ids. */
  lastReadRows(memoryIds: string[]): Promise<{ memory_id: string; t: number }[]>;
  countProposalsOf(runId: string): Promise<number>;
  insertProposal(p: DbProposal): Promise<void>;
  proposalRow(id: string): Promise<DbProposal | undefined>;
  /** Newest first, then by id. */
  proposalRows(f: DbProposalFilter, limit: number, offset: number): Promise<DbProposal[]>;
  countProposalRows(f: DbProposalFilter): Promise<number>;
  /**
   * Ends a proposal: sets its state and decision and removes an edit's text. An open one takes any state, a stale one also `rejected`, `dismissed` or `again`, and one asked again only `dismissed` (the run that is shown the
   * memory uses it up). Resolves with how many were ended (0 or 1).
   */
  decideProposalRow(id: string, d: { state: string; at: number; by: number; reason: string | null; request_id: string | null }): Promise<number>;
  /** Ends the open proposals created before `before` as expired with their text gone. Resolves with how many. */
  expireProposalsBefore(before: number, now: number): Promise<number>;
  /** Removes the proposals decided or lapsed before `before`. Resolves with how many. */
  deleteProposalsBefore(before: number): Promise<number>;
  /** Ends the open runs that began at or before `startedBefore` as `time`, each at the moment its `ms` ran out. Resolves with how many. */
  endRunsStartedBefore(startedBefore: number, ms: number): Promise<number>;
  /** Removes the runs that ended before `before` and have no proposal. Resolves with how many. */
  deleteRunsBefore(before: number): Promise<number>;
}

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};
const invalid = (m: string): ReviewError => new ReviewError('invalid', m);
const noRun = (): ReviewError => new ReviewError('no-run', 'There is no open run for this session');

const idOf = (v: unknown, what: string): void => {
  if (typeof v !== 'string' || v.length < 1 || v.length > 255) throw invalid(`${what} is 1 to 255 characters`);
};

const agentOf = (id: string | null, name: string | null): ReviewAgent | null => (id === null ? null : { id, name: name ?? '' });

function contentOf(json: string | null): BrainContentIn | null {
  if (json === null) return null;
  try {
    return JSON.parse(json) as BrainContentIn;
  } catch {
    return null;
  }
}

function proposalOf(r: DbProposal, withContent: boolean): ReviewProposal {
  return {
    id: r.id, runId: r.run_id, starterId: Number(r.starter_id), starterName: r.starter_name, projectId: Number(r.project_id), memoryId: r.memory_id, memoryKind: r.memory_kind === 'project' ? 'project' : 'personal', memoryName: r.memory_name, baseVersion: r.base_version, change: r.change_kind as ReviewChange,
    reason: r.reason, note: r.note, content: withContent ? contentOf(r.content_json) : null, targetMemory: r.target_memory, state: r.state as ReviewState, createdAt: Number(r.created_at),
    decidedAt: r.decided_at === null ? null : Number(r.decided_at), decidedBy: r.decided_by === null ? null : Number(r.decided_by), decisionReason: r.decision_reason, requestId: r.request_id, agent: agentOf(r.agent_id, r.agent_name),
  };
}

export function brainReviewStoreOver(db: BrainReviewDb): BrainReviewApi {
  /** A run as the API gives it, with its counts. */
  async function runOf(r: DbRun): Promise<ReviewRun> {
    const [reads, proposals] = await Promise.all([db.countReads(r.id), db.countProposalsOf(r.id)]);
    return {
      id: r.id, starterId: Number(r.starter_id), starterName: r.starter_name, sessionId: r.session_id, projectId: Number(r.project_id), startedAt: Number(r.started_at),
      endedAt: r.ended_at === null ? null : Number(r.ended_at), endedHow: r.ended_how as ReviewEnd | null, agent: agentOf(r.agent_id, r.agent_name), reads, proposals,
    };
  }

  /** A run that is open and past its two hours is over: it ends as `time` at the moment its time ran out. Returns the row as it is after that. */
  async function settle(r: DbRun, now: number): Promise<DbRun> {
    if (r.ended_at === null && now - Number(r.started_at) >= REVIEW_RUN_MS) {
      const at = Number(r.started_at) + REVIEW_RUN_MS;
      await db.endRunRow(r.id, 'time', at);
      return { ...r, ended_at: at, ended_how: 'time' };
    }
    return r;
  }

  const openOf = async (rows: DbRun[], now: number): Promise<DbRun[]> => {
    const open: DbRun[] = [];
    for (const r of rows) if ((await settle(r, now)).ended_at === null) open.push(r);
    return open;
  };

  return {
    async reviewerOn(personId) {
      return (await db.reviewerRow(personId))?.enabled === 1;
    },
    async setReviewer(personId, on, now) {
      checkTime(now);
      await db.upsertReviewer(personId, on ? 1 : 0, now);
    },

    async startRun(input, now) {
      checkTime(now);
      idOf(input.sessionId, 'A session id');
      if (!Number.isSafeInteger(input.starterId) || !Number.isSafeInteger(input.projectId) || input.projectId < 1) throw invalid('A run names a person and a project');
      const made = await db.tx(async () => {
        if ((await openOf(await db.openRunsOfSession(input.sessionId), now)).length > 0) throw new ReviewError('already-running', 'This session already has a run');
        if ((await openOf(await db.openRunsIn(input.starterId, input.projectId), now)).length > 0) throw new ReviewError('already-running', 'You already have a run open in this project');
        const row: DbRun = { id: randomId(), starter_id: input.starterId, starter_name: input.starterName.slice(0, 255), session_id: input.sessionId, project_id: input.projectId, started_at: now, ended_at: null, ended_how: null, agent_id: null, agent_name: null };
        await db.insertRun(row);
        return row;
      });
      return runOf(made);
    },
    async getRun(id, now) {
      checkTime(now);
      const r = await db.runRow(id);
      return r ? runOf(await settle(r, now)) : undefined;
    },
    async runOfSession(sessionId, now) {
      checkTime(now);
      const [first] = await openOf(await db.openRunsOfSession(sessionId), now);
      return first ? runOf(first) : undefined;
    },
    async runsOf(personId, now, limit = 50) {
      checkTime(now);
      const rows = await db.runRowsOf(personId, Math.min(Math.max(1, Math.trunc(limit)), 200));
      const settled: DbRun[] = [];
      for (const r of rows) settled.push(await settle(r, now));
      // The open ones first, each group the later started first as the query gave them (a sort that keeps the order of equals).
      return Promise.all([...settled.filter((r) => r.ended_at === null), ...settled.filter((r) => r.ended_at !== null)].map(runOf));
    },
    async endRun(id, how, now) {
      checkTime(now);
      const r = await db.runRow(id);
      if (!r) return undefined;
      const settled = await settle(r, now);
      if (settled.ended_at === null) await db.endRunRow(id, how, now);
      return runOf((await db.runRow(id)) ?? settled);
    },
    async endRunOfSession(sessionId, how, now) {
      checkTime(now);
      const [first] = await openOf(await db.openRunsOfSession(sessionId), now);
      return first ? this.endRun(first.id, how, now) : undefined;
    },
    async noteAgent(runId, agent) {
      idOf(agent.id, 'An agent id');
      const r = await db.runRow(runId);
      if (r && r.agent_id === null) await db.setRunAgent(runId, { id: agent.id.slice(0, 255), name: agent.name.slice(0, 255) });
    },

    readsOf: (runId) => db.readIds(runId),
    async noteReads(runId, memoryIds, now) {
      checkTime(now);
      if (memoryIds.length > REVIEW_MEMORIES_MAX) throw invalid(`A call names at most ${REVIEW_MEMORIES_MAX} memories`);
      return db.tx(async () => {
        const r = await db.runRow(runId);
        if (!r || (await settle(r, now)).ended_at !== null) throw noRun();
        let room = REVIEW_MEMORIES_MAX - (await db.countReads(runId));
        const counted: string[] = [];
        for (const id of memoryIds) {
          if (room <= 0) break;
          if (await db.insertRead(runId, id, now)) {
            counted.push(id);
            room--;
          }
        }
        return counted;
      });
    },
    async lastReviewed(memoryIds) {
      if (memoryIds.length > 200) throw invalid('At most 200 memories');
      if (memoryIds.length === 0) return [];
      return (await db.lastReadRows(memoryIds)).map((r) => ({ memoryId: r.memory_id, t: Number(r.t) }));
    },

    async propose(input, now) {
      checkTime(now);
      if (!(REVIEW_CHANGES as readonly string[]).includes(input.change)) throw invalid('A change is flag, edit, merge or delete');
      idOf(input.memoryId, 'A memory id');
      idOf(input.baseVersion, 'A version');
      if (input.memoryKind !== 'project' && input.memoryKind !== 'personal') throw invalid('A memory is a project memory or a personal one');
      const reason = input.reason.trim();
      if (reason.length < 1 || reason.length > REVIEW_REASON_MAX) throw invalid(`A reason is 1 to ${REVIEW_REASON_MAX} characters`);
      const note = input.note?.trim() ? input.note.trim() : null;
      if (note !== null && note.length > REVIEW_NOTE_MAX) throw invalid(`A note is at most ${REVIEW_NOTE_MAX} characters`);
      if (input.change === 'edit' ? !input.content : input.content) throw invalid('Only an edit carries new text, and an edit must');
      if (input.change === 'merge' ? !input.targetMemory : input.targetMemory) throw invalid('Only a merge names the memory it is merged into, and a merge must');
      const out = await db.tx(async () => {
        const run = await db.runRow(input.runId);
        if (!run || (await settle(run, now)).ended_at !== null) throw noRun();
        // The 200th proposal ends the run in its own transaction, so a run that is open has fewer.
        const n = await db.countProposalsOf(run.id);
        const row: DbProposal = {
          id: randomId(), run_id: run.id, starter_id: run.starter_id, starter_name: run.starter_name, project_id: run.project_id, memory_id: input.memoryId, memory_kind: input.memoryKind, memory_name: input.memoryName.slice(0, 1_200), base_version: input.baseVersion, change_kind: input.change,
          reason, note, content_json: input.content ? JSON.stringify(input.content) : null, target_memory: input.targetMemory ?? null, state: 'open', created_at: now, decided_at: null, decided_by: null, decision_reason: null,
          request_id: null, agent_id: input.agent?.id.slice(0, 255) ?? null, agent_name: input.agent?.name.slice(0, 255) ?? null,
        };
        await db.insertProposal(row);
        if (n + 1 >= REVIEW_PROPOSALS_MAX) await db.endRunRow(run.id, 'proposals', now);
        return row;
      });
      return proposalOf(out, true);
    },
    async getProposal(id, o) {
      const r = await db.proposalRow(id);
      return r ? proposalOf(r, o?.withContent === true) : undefined;
    },
    async listProposals(q, page, o): Promise<Paged<ReviewProposal>> {
      const p: PageIn = pageIn(page ?? {});
      const f = { ...(q.starterId === undefined ? {} : { starter_id: q.starterId }), ...(q.projectId === undefined ? {} : { project_id: q.projectId }), ...(q.projectIds === undefined ? {} : { project_ids: q.projectIds }), ...(q.runId === undefined ? {} : { run_id: q.runId }), ...(q.memoryId === undefined ? {} : { memory_id: q.memoryId }), ...(q.memoryKind === undefined ? {} : { memory_kind: q.memoryKind }), states: q.states ?? [] };
      if (f.project_ids?.length === 0) return { total: 0, page: p.page, pageSize: p.pageSize, rows: [] };
      if (f.starter_id === undefined && f.project_id === undefined && f.project_ids === undefined && f.run_id === undefined && f.memory_id === undefined) throw invalid('A list names a person, a project, a run or a memory');
      for (const s of f.states) if (!(REVIEW_STATES as readonly string[]).includes(s)) throw invalid('Not a state of a proposal');
      const [rows, total] = await Promise.all([db.proposalRows(f, p.pageSize, (p.page - 1) * p.pageSize), db.countProposalRows(f)]);
      return { total, page: p.page, pageSize: p.pageSize, rows: rows.map((r) => proposalOf(r, o?.withContent === true)) };
    },
    async decideProposal(id, outcome, by, now, o) {
      checkTime(now);
      let reason: string | null = null;
      if (outcome === 'rejected') {
        reason = (o?.reason ?? '').trim();
        if (reason.length < 1 || reason.length > REVIEW_REASON_MAX) throw invalid(`A rejection has a reason of 1 to ${REVIEW_REASON_MAX} characters`);
      } else if (o?.reason !== undefined) throw invalid('Only a rejection has a reason');
      if ((outcome === 'requested') !== (o?.requestId !== undefined)) throw invalid('A proposal that became a request names it, and no other does');
      const out = await db.tx(async () => {
        const r = await db.proposalRow(id);
        if (!r) throw new ReviewError('not-found', 'No such proposal');
        const n = await db.decideProposalRow(id, { state: outcome, at: now, by, reason, request_id: o?.requestId ?? null });
        if (n === 0) throw new ReviewError('already-decided', 'This proposal was decided already');
        return (await db.proposalRow(id))!;
      });
      return proposalOf(out, false);
    },

    async sweep(now) {
      checkTime(now);
      const before = now - REVIEW_KEEP_DAYS * DAY_MS;
      const ended = await db.endRunsStartedBefore(now - REVIEW_RUN_MS, REVIEW_RUN_MS);
      const expired = await db.expireProposalsBefore(before, now);
      const proposals = await db.deleteProposalsBefore(before);
      const runs = await db.deleteRunsBefore(before);
      return { ended, expired, proposals, runs };
    },
  };
}
