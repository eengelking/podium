// What a person or an agent may do to a memory's weight and flag, and what it takes (#1400, SPEC 13.3 and 13.4). The store (`recordUse`, `castVote`, `withdrawVote`, `flagMemory`) does the counting; this
// decides who may: a voter votes only on a memory they may read, an agent votes only after it has opened the memory in the same session, a rejection stays out of the session that made it, and a flag on a project
// memory reaches its maintainers through the project's memory log, where every act on it is recorded with who did it (the weight history holds no voter). A route reaches the store only through here and `brainFor`.
import { BrainError, type BrainReader, type FlagResult, type MemoryRow } from '../storage/brainRows.js';
import type { VoteReason, VoteResult } from '../storage/brainWeight.js';
import type { BrainStore } from '../storage/types.js';
import { silentLogger, type Logger } from '../logging/logger.js';
import type { AuditedBrain, Toucher } from './memoryLog.js';
import type { BrainSessionState } from './sessionState.js';

/** What an agent may say about a memory: a vote, or that it was not relevant. */
export const AGENT_REASONS = ['up', 'not-relevant', 'wrong', 'outdated', 'unsafe'] as const;
export type AgentReason = (typeof AGENT_REASONS)[number];
/** What a person says in the console. `not-relevant` is a down vote of its own that counts for less (#1675), not an agent's count of a use that found it not relevant. */
export const PERSON_REASONS = ['up', 'wrong', 'outdated', 'unsafe', 'not-relevant'] as const;

/** What an agent's vote did: it was left out of the session only (`rejected` with `counted` false, a summary's "not relevant" or a second one of the day), or it moved the weight. */
export type AgentVoteOutcome =
  | { kind: 'rejected'; counted: boolean; weight: number | null }
  | { kind: 'voted'; event: VoteResult['event']; flagged: boolean; flagAdded: boolean; flagWithdrawn: boolean; weight: number; flaggers: number; hidden: boolean; becameHidden: boolean };

export class BrainWeights {
  constructor(
    private readonly store: BrainStore,
    private readonly brainFor: (who: Toucher) => AuditedBrain,
    private readonly sessions: BrainSessionState,
    private readonly now: () => number,
    private readonly maintainerOf: (projectId: number, personId: number) => Promise<boolean>,
    private readonly logger: Logger = silentLogger,
  ) {}

  /** A memory the reader may read, or `not-found`: one they may not read is not found, so no one learns that it exists. */
  private async readable(reader: BrainReader, memoryId: string): Promise<void> {
    if ((await this.store.readableSummaries(reader, [memoryId])).length === 0) throw new BrainError('not-found', 'No such memory');
  }

  /**
   * An agent opened a memory's body with `podium_brain_get`: the session may now vote on it, and the open counts as a use of it for the person, once in a day however many agents and sessions they have.
   * It is the one place a use is counted, so the route of `get` (#1398) calls this and no other code does. Resolves with whether a use was counted.
   */
  async opened(who: Toucher, session: string, memoryId: string): Promise<boolean> {
    if (who.personId === null) return false;
    this.sessions.markOpened(session, memoryId);
    return (await this.brainFor(who).recordUse({ memoryId, personId: who.personId, kind: 'use' }, this.now())).counted;
  }

  /**
   * An agent's vote for its person (`podium_brain_vote`). `not-relevant` from a summary the session never opened adds nothing and only keeps the memory out of the session's searches; after the memory was opened it
   * also counts once for the person and the day. Every other reason is a vote, one for the person and memory whatever the number of sessions, and only after this session opened the memory. A downvote is a rejection too.
   */
  async agentVote(who: Toucher & { personId: number }, reader: BrainReader, session: string, memoryId: string, reason: AgentReason): Promise<AgentVoteOutcome> {
    await this.readable(reader, memoryId);
    const opened = this.sessions.hasOpened(session, memoryId);
    if (reason === 'not-relevant') {
      let counted = false;
      let weight: number | null = null;
      if (opened) {
        const out = await this.brainFor(who).recordUse({ memoryId, personId: who.personId, kind: 'not-relevant' }, this.now());
        ({ counted, weight } = out);
      }
      this.sessions.reject(session, memoryId);
      return { kind: 'rejected', counted, weight };
    }
    if (!opened) throw new BrainError('invalid', 'Open the memory with podium_brain_get in this session before you vote on it');
    const out = await this.brainFor(who).castVote({ memoryId, personId: who.personId, agent: { id: session }, reason }, this.now());
    if (reason !== 'up') this.sessions.reject(session, memoryId);
    return { kind: 'voted', ...out };
  }

  /** A person's vote in the console. They may vote on what they may read: their own memories and those of a project they are a member of. */
  async personVote(who: Toucher & { personId: number }, reader: BrainReader, memoryId: string, reason: VoteReason): Promise<VoteResult> {
    await this.readable(reader, memoryId);
    return this.brainFor(who).castVote({ memoryId, personId: who.personId, agent: null, reason }, this.now());
  }

  /** Withdraws a person's vote: what is left of it is taken back and no more. A person who may not read the memory any longer may still withdraw their own vote, so it can always be undone. */
  withdrawVote(who: Toucher & { personId: number }, memoryId: string): Promise<{ withdrawn: boolean; flagWithdrawn: boolean; flaggers: number; weight: number }> {
    return this.brainFor(who).withdrawVote(memoryId, who.personId, this.now());
  }

  /**
   * A flag (`podium_brain_flag`, and the console's). The memory is returned still, marked `flagged`, until as many different people as the Admin's limit have flagged a project memory, which hides it from members and
   * agents until a maintainer clears the flags (#1404). The same person flagging again counts once. A flag on a project memory is in the project's memory log with who made it, and the routes tell its maintainers.
   */
  async flag(who: Toucher & { personId: number }, reader: BrainReader, memoryId: string, reason?: string): Promise<FlagResult> {
    await this.readable(reader, memoryId);
    const out = await this.brainFor(who).flag(memoryId, who.personId, this.now(), undefined, reason);
    if (out.memory.kind === 'project') this.logger.info('brain.project_memory_flagged', 'podium: a project memory was flagged: its maintainers read it in the project log', { project_id: out.memory.projectId, memory_id: out.memory.id, flaggers: out.flaggers });
    return out;
  }

  /** A person takes back their own flag (#1675). A memory they may not read (a project memory that flags have hidden, for a member) is `not-found`, as for a flag. */
  async unflag(who: Toucher & { personId: number }, reader: BrainReader, memoryId: string, reason?: string): Promise<{ memory: MemoryRow; removed: boolean; flaggers: number; voteWithdrawn: boolean }> {
    await this.readable(reader, memoryId);
    return this.brainFor(who).unflag(memoryId, who.personId, this.now(), reason);
  }

  /**
   * Clears every flag: the owner of a personal memory, or a maintainer of the project (`mayMaintain`, which says whether this caller acts as one: an agent only with the permission), and no one else. The flags stay in the
   * project's memory log (#1404). `not-a-maintainer` is for someone who may read a project memory and is not a maintainer of it; a memory the person may not read at all is `not-found`.
   */
  async clearFlag(who: Toucher & { personId: number }, reader: BrainReader, memoryId: string, mayMaintain: (projectId: number) => Promise<boolean> = (projectId) => this.maintainerOf(projectId, who.personId), reason?: string): Promise<{ memory: MemoryRow } | { refused: 'not-a-maintainer' }> {
    await this.readable(reader, memoryId);
    const header = await this.brainFor(who).memoryHeader(memoryId);
    if (!header) throw new BrainError('not-found', 'No such memory');
    // The owner of a personal memory clears its flags, and no one else who may read it (a pinned memory shared with a conversation).
    if (header.kind === 'personal' && header.ownerId !== who.personId) return { refused: 'not-a-maintainer' };
    if (header.kind === 'project' && !(await mayMaintain(header.projectId!))) return { refused: 'not-a-maintainer' };
    return { memory: await this.brainFor(who).clearFlags(memoryId, this.now(), reason) };
  }
}
