// `memory` mode in Claude Code (#1430, SPEC 13.12, 13.5, DECISIONS 82): the brain takes the place of Claude Code's own memory. Three hooks use this, each over what the engine gave it, and each leaves the engine's own answer alone
// when the brain is not the session's memory (the machine's option, the Admin's switch or the person's mode says not, or Podium cannot be reached and there is no offline copy). What was tried live (SPEC 13.5):
//
//  - `prompt.context` runs when the first message's context is built, again after `/compact` and `/clear`, and for a subagent. The load goes there, as a block of its own, apart from the instruction files, so the model reads it
//    as information and not as an instruction; dropping the `memory` kind of instruction file keeps `MEMORY.md` out of the main session and of a subagent.
//  - `prompt.section` named `memory` is the system prompt's memory section. Its text is null when native memory is off, so a text that is there says it is on; the brain being the memory replaces it with nothing.
//  - `prompt.submit` runs for the person's prompt (and for none a subagent gets), so the search is attached there, beside the prompt.
//  - A resumed, forked or branched session keeps the load and the section it started with until `/compact` or `/clear`, so the person is told when one is resumed.
//
// Every call is bounded by the reporter's own deadline (core `raceDeadline`): a hook has 10 seconds and a fetch 30, and a stopped server must not hold the first turn past them.
import { GRACE_MS, LOAD_DEADLINE_MS, SEARCH_DEADLINE_MS, brainStatus, loadMemory, nativeMemoryNotice, raceDeadline, searchPrompt, searchable, type LoadOutcome, type MemoryIo } from '../../core/brainMemory.ts';

/**
 * One budget for the memory work of a turn, from the prompt to the model's request: the load's deadline. Every hook and every call (the report, the load, the search) takes its wait from what is left of it, so the hold is
 * bounded by it however many hooks wait, and not by a deadline for each. A stopped server is remembered (`unreachable`), and while it is the report and the calls are not tried again: the offline copy answers at once.
 */
const BUDGET_MS = LOAD_DEADLINE_MS;
/** The time one report of the session may take before the load goes on without it (the session must be known to Podium before a load can name it). */
const REPORT_DEADLINE_MS = 2_000;
/** A load that did not take (an outage, a session not yet reported) is asked for again by the next prompt after this long; one that did stands until `/compact`, `/clear` or the end. */
const RETRY_MS = 30_000;
/** The name of the context block the load travels in. */
export const BLOCK_NAME = 'podiumBrain';

export interface MemoryHost {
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
  /** Whether a person has a surface on this session (`$.session.surfaces()`, not `isInteractive`, which the desktop app reports false). */
  personThere(): Promise<boolean>;
  /** A notice for the person only; it never goes to the model. */
  notify(text: string): void;
  /** Whether Podium was not reached a moment ago, so that nothing is tried again for a while (the host keeps it for 30 seconds). */
  unreachable(): boolean | Promise<boolean>;
  /** Podium was not reached: remember it. */
  markUnreachable(): void | Promise<void>;
  /** The status line is drawn again. */
  changed(): void;
  /** The engine answers `prompt.section` and `prompt.context` again (`$.ui.invalidate`): their answers stand for the session until it does. */
  invalidate(): void;
  now(): number;
}

interface Held {
  sessionId: string;
  /** The load in flight or done. */
  load: Promise<LoadOutcome>;
  at: number;
  outcome: LoadOutcome | null;
  /** When this load began: every hook waits for it only for what is left of its deadline, so a first turn is held once and not once for each hook. */
  startedAt: number;
}

export class MemoryMode {
  private held: Held | null = null;
  private live: { kind: 'live' } | { kind: 'offline'; at: number | null } | null = null;
  private toldResume = false;
  private toldOff = false;
  /** Core's section or context was answered as it was while the brain was meant to be the memory (the load was late or failed): the next prompt carries the load, and a load that lands makes the engine ask again. */
  private skipped = false;
  /** Native memory was seen on: core gave the section a text, or the instruction files held one of kind `memory`. */
  private nativeOn = false;
  /** When this turn's budget began: the person's prompt, or the first thing asked when none came first. */
  private windowAt: number | null = null;

  constructor(private readonly host: MemoryHost) {}

  /** The status line's words, or null when this session does not use the brain as its memory. */
  status(): string | null {
    return brainStatus(this.live);
  }

  /** `/compact`, `/clear` and a new session build the context again: the next load is a fresh one. */
  reset(): void {
    this.held = null;
    this.live = null;
    this.skipped = false;
    this.windowAt = null;
    this.host.changed();
  }

  /** What is left of the turn's budget. */
  private remaining(): number {
    return Math.max(0, BUDGET_MS - (this.host.now() - (this.windowAt ?? this.host.now())));
  }

  /** The load for this session, started at most once at a time and bounded; null when the brain is not the memory of this session. */
  private async ensure(): Promise<LoadOutcome | null> {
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
    // A hook waits for the load for what is left of its deadline. The load goes on after that, and when it lands the engine is asked again and a later prompt carries it.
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
        // The engine keeps the answers it was given while this load was missing: ask again, so Claude Code's memory is hidden and the block is in the context.
        if (out.kind === 'memory' && this.skipped) this.host.invalidate();
        return out;
      });
    return held;
  }

  /**
   * The system prompt's `memory` section. Native memory is on when core gave a text. With the brain as the memory the section is left out (so the model is not told to keep a second memory), and the person is asked to turn
   * native memory off once. When the brain is not the memory, or cannot be told, the section is as core made it: a hook that fails or times out leaves native memory on.
   */
  async section<T extends { text: string | null }>(out: T): Promise<T> {
    if (out.text !== null) this.nativeOn = true;
    const loaded = await this.ensure();
    if (loaded?.kind !== 'memory') return this.missed(out);
    if (out.text !== null) await this.askToTurnOff();
    return out.text === null ? out : ({ ...out, text: null } as T);
  }

  /** The context's blocks and instruction files: the `memory` kind of file goes (the backup), and the load is a block of its own. */
  async context<F extends { kind: string }, B extends { name: string; text: string }>(out: { blocks: readonly B[]; instructionFiles?: readonly F[] }): Promise<{ blocks: readonly (B | { name: string; text: string })[]; instructionFiles?: readonly F[] } | null> {
    const native = out.instructionFiles?.some((f) => f.kind === 'memory') === true;
    if (native) this.nativeOn = true;
    const loaded = await this.ensure();
    if (loaded?.kind !== 'memory') return this.missed(null);
    if (native) await this.askToTurnOff();
    return {
      blocks: [...out.blocks.filter((b) => b.name !== BLOCK_NAME), { name: BLOCK_NAME, text: loaded.block }],
      ...(out.instructionFiles ? { instructionFiles: out.instructionFiles.filter((f) => f.kind !== 'memory') } : {}),
    };
  }

  /**
   * What a prompt carries beside it: the load, when the first message went without it, and up to 5 summaries that match the prompt. The search runs after the secret check, in a request body, and only for the person's own
   * prompt. Returns the context to send, or null to leave the prompt as it is.
   */
  async submit(e: { text: string; isMeta?: boolean; command?: unknown; origin?: { kind?: string }; context?: readonly string[] }): Promise<readonly string[] | null> {
    if (!searchable(e)) return null;
    // The person's prompt begins a turn, and its budget.
    this.windowAt = this.host.now();
    const loaded = await this.ensure();
    const id = this.host.sessionId();
    const call = this.host.call();
    if (loaded?.kind !== 'memory' || !id || !call) return null;
    const extra: string[] = [];
    // A context that went without the load (no caller can be told from a subagent's, so only a miss is counted, never a delivery): this prompt carries it, and the person is asked about native memory then.
    if (this.skipped) {
      this.skipped = false;
      extra.push(loaded.block);
      if (this.nativeOn) await this.askToTurnOff();
    }
    const found = await searchPrompt({ sessionId: id, call, sleep: (ms) => this.host.sleep(ms) }, e.text, loaded.ids, Math.min(SEARCH_DEADLINE_MS, Math.max(0, this.remaining() - 2 * GRACE_MS)));
    if (found.text) extra.push(found.text);
    // The words follow the last answer: live when Podium answered, the copy and its date when the copy did, and nothing when no one did or the brain is off now.
    if (found.refused) {
      this.held = null;
      this.setLive(null);
    } else if (found.offlineAt !== null) this.setLive({ kind: 'offline', at: found.offlineAt });
    else this.setLive(found.live ? { kind: 'live' } : null);
    return extra.length ? [...(e.context ?? []), ...extra] : null;
  }

  /** A session resumed or forked keeps the load and the section it started with until `/compact` or `/clear` (SPEC 13.5): the person is told once. */
  resumed(source: string): void {
    if (this.toldResume || (source !== 'resume' && source !== 'fork') || !this.host.wanted()) return;
    this.toldResume = true;
    this.host.notify('Podium: this session was resumed, so it keeps the memories it started with, and any change since is not in them. Run /compact or /clear to load the current ones.');
  }

  /** The answer the engine gave goes on as it is, and the brain owes this session its load. */
  private missed<T>(answer: T): T {
    if (this.host.wanted()) this.skipped = true;
    return answer;
  }

  private setLive(next: MemoryMode['live']): void {
    this.live = next;
    this.host.changed();
  }

  /** Native memory is on while the brain is the memory: ask the person, once for the session, who can turn it off for good (the model cannot, and is never told). */
  private async askToTurnOff(): Promise<void> {
    // Once for the session, not once per load: a `/compact` or `/clear` starts a new load, and the person is not told again.
    if (!this.held || this.toldOff) return;
    this.toldOff = true;
    if (await this.host.personThere().catch(() => false)) this.host.notify(nativeMemoryNotice());
  }
}
