// The load of one session in `memory` mode, once for every harness (#1430, #1431, SPEC 13.12): the load is asked for once, inside the first turn's one budget, a hook waits for it only for what is left of that budget, a Podium that
// was not reached is remembered, a load that did not take is asked for again after a while, and the status words follow the last answer. A harness adds where the text goes (Claude Code's context block, OpenCode's context hook) and
// what it does about its own memory; it gives this class the few things only it can do (a report, a call, a clock).
import { GRACE_MS, LOAD_DEADLINE_MS, SEARCH_DEADLINE_MS, brainStatus, loadMemory, raceDeadline, searchPrompt, type LoadOutcome, type MemoryIo } from './brainMemory.ts';

/**
 * One budget for the memory work of a turn, from the prompt to the model's request: the load's deadline. Every hook and every call (the report, the load, the search) takes its wait from what is left of it, so the hold is
 * bounded by it however many hooks wait, and not by a deadline for each. A stopped server is remembered (`unreachable`), and while it is the report and the calls are not tried again: the offline copy answers at once.
 */
export const BUDGET_MS = LOAD_DEADLINE_MS;
/** The time one report of the session may take before the load goes on without it (the session must be known to Podium before a load can name it). */
export const REPORT_DEADLINE_MS = 2_000;
/** A load that did not take (an outage, a session not yet reported) is asked for again by the next prompt after this long; one that did stands until the harness builds its context again or the session ends. */
export const RETRY_MS = 30_000;

/** How long Podium is remembered as not reached by memory mode's own calls (the load and the search): they are not tried and the offline copy answers at once. */
export const UNREACHABLE_MS = 30_000;

export interface MemorySessionHost {
  /** The machine's `brain` option is `memory` and the session is live. The server judges the rest. */
  wanted(): boolean;
  /** The session's id, or null when there is none yet. */
  sessionId(): string | null;
  /** Whether the session has reported to Podium, so that a call can name it. */
  reported(): boolean;
  /** Makes a report now. It may take as long as a report does; the load waits for it no longer than `REPORT_DEADLINE_MS`. */
  report(): Promise<void>;
  /** One call to Podium (through the offline copy), or null when there is none. */
  call(): MemoryIo['call'] | null;
  sleep(ms: number): Promise<unknown>;
  /** Whether Podium was not reached a moment ago, so that nothing is tried again for a while (the host keeps it for 30 seconds). */
  unreachable(): boolean | Promise<boolean>;
  /** Podium was not reached: remember it. */
  markUnreachable(): void | Promise<void>;
  /** The status words changed. */
  changed(): void;
  now(): number;
}

export interface Held {
  sessionId: string;
  /** The load in flight or done. */
  load: Promise<LoadOutcome>;
  at: number;
  outcome: LoadOutcome | null;
  /** When this load began: every hook waits for it only for what is left of its deadline, so a first turn is held once and not once for each hook. */
  startedAt: number;
}

export type LiveState = { kind: 'live' } | { kind: 'offline'; at: number | null } | null;

export class MemorySession<H extends MemorySessionHost = MemorySessionHost> {
  protected held: Held | null = null;
  protected live: LiveState = null;
  /** When this turn's budget began: the person's prompt, or the first thing asked when none came first. */
  protected windowAt: number | null = null;

  constructor(protected readonly host: H) {}

  /** The status words, or null when this session does not use the brain as its memory. */
  status(): string | null {
    return brainStatus(this.live);
  }

  /** The harness builds its context again (`/compact`, `/clear`, a new session): the next load is a fresh one. */
  reset(): void {
    this.held = null;
    this.live = null;
    this.windowAt = null;
    this.host.changed();
  }

  /** What is left of the turn's budget. */
  protected remaining(): number {
    return Math.max(0, BUDGET_MS - (this.host.now() - (this.windowAt ?? this.host.now())));
  }

  /** Called once for each load, when its answer is in. A harness whose engine keeps what it was given while the load was missing says it must ask again. */
  protected landed(_out: LoadOutcome): void {}

  /** The load for this session, started at most once at a time and bounded; null when the brain is not the memory of this session. */
  protected async ensure(): Promise<LoadOutcome | null> {
    const id = this.host.sessionId();
    if (!id || !this.host.wanted()) return null;
    const now = this.host.now();
    this.windowAt ??= now;
    const h = this.held;
    if (!h || h.sessionId !== id || (h.outcome !== null && h.outcome.kind !== 'memory' && now - h.at >= RETRY_MS)) {
      // A load begun again is a new piece of work with a budget of its own.
      this.windowAt = now;
      this.held = this.start(id, now);
    }
    const held = this.held!;
    // A hook waits for the load for what is left of its deadline. The load goes on after that, and when it lands a later prompt carries it.
    const out = await raceDeadline(held.load, this.remaining(), (ms) => this.host.sleep(ms));
    return out === 'timeout' ? null : out;
  }

  private start(sessionId: string, now: number): Held {
    const held: Held = { sessionId, at: now, startedAt: now, outcome: null, load: Promise.resolve({ kind: 'unavailable' }) };
    held.load = (async (): Promise<LoadOutcome> => {
      const call = this.host.call();
      if (!call) return { kind: 'unavailable' };
      // Podium must know the session before a call can name it: a first report is made now, inside its own short deadline.
      // Not tried while Podium is remembered as down, and not for longer than the budget leaves.
      if (!this.host.reported() && !(await this.host.unreachable())) {
        await raceDeadline(this.host.report(), Math.min(REPORT_DEADLINE_MS, Math.max(0, this.remaining() - 2 * GRACE_MS)), (ms) => this.host.sleep(ms));
        if (!this.host.reported()) await this.host.markUnreachable();
      }
      // The call gives up before the hook does, and the offline copy answers in the time between.
      return loadMemory({ sessionId, call, sleep: (ms) => this.host.sleep(ms) }, undefined, Math.max(0, this.remaining() - 2 * GRACE_MS));
    })()
      .catch((): LoadOutcome => ({ kind: 'unavailable' }))
      .then((out) => {
        held.outcome = out;
        held.at = this.host.now();
        // Only what was answered is claimed: a load that was not has no brain to name.
        this.live = out.kind === 'memory' ? (out.offlineAt === null ? { kind: 'live' } : { kind: 'offline', at: out.offlineAt }) : null;
        this.host.changed();
        this.landed(out);
        return out;
      });
    return held;
  }

  /**
   * The search for a prompt, with what is left of the turn's budget, and the status words that follow its answer: live when Podium answered, the copy and its date when the copy did, and nothing when no one did or the brain
   * is off now (a refusal also drops the load, so the next prompt asks again). The text to attach, or null for none.
   */
  protected async searchWith(sessionId: string, call: MemoryIo['call'], loaded: { ids: string[] }, text: string): Promise<string | null> {
    const found = await searchPrompt({ sessionId, call, sleep: (ms) => this.host.sleep(ms) }, text, loaded.ids, Math.min(SEARCH_DEADLINE_MS, Math.max(0, this.remaining() - 2 * GRACE_MS)));
    if (found.refused) {
      this.held = null;
      this.setLive(null);
    } else if (found.offlineAt !== null) this.setLive({ kind: 'offline', at: found.offlineAt });
    else this.setLive(found.live ? { kind: 'live' } : null);
    return found.text;
  }

  protected setLive(next: LiveState): void {
    this.live = next;
    this.host.changed();
  }
}
