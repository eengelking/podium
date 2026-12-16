// `memory` mode in Claude Code (#1430, SPEC 13.12, 13.5, DECISIONS 82): the brain takes the place of Claude Code's own memory. Three hooks use this, each over what the engine gave it, and each leaves the engine's own answer alone
// when the brain is not the session's memory (the machine's option, the Admin's switch or the person's mode says not, or Podium cannot be reached and there is no offline copy). What was tried live (SPEC 13.5):
//
//  - `prompt.context` runs when the first message's context is built, again after `/compact` and `/clear`, and for a subagent. The load goes there, as a block of its own, apart from the instruction files, so the model reads it
//    as information and not as an instruction; dropping the `memory` kind of instruction file keeps `MEMORY.md` out of the main session and of a subagent.
//  - `prompt.section` named `memory` is the system prompt's memory section. Its text is null when native memory is off, so a text that is there says it is on; the brain being the memory replaces it with nothing.
//  - `prompt.submit` runs for the person's prompt (and for none a subagent gets), so the search is attached there, beside the prompt.
//  - A resumed, forked or branched session keeps the load and the section it started with until `/compact` or `/clear`, so the person is told when one is resumed.
//
// Every call is bounded by the reporter's own deadline (core `raceDeadline`): a hook has 10 seconds and a fetch 30, and a stopped server must not hold the first turn past them. The load, its budget and the status words are
// `core/brainMemorySession.ts`, the same for OpenCode (#1431).
import { nativeMemoryNotice, searchable, type LoadOutcome } from '../../core/brainMemory.ts';
import { MemorySession, type MemorySessionHost } from '../../core/brainMemorySession.ts';

/** The name of the context block the load travels in. */
export const BLOCK_NAME = 'podiumBrain';

export interface MemoryHost extends MemorySessionHost {
  /** Whether a person has a surface on this session (`$.session.surfaces()`, not `isInteractive`, which the desktop app reports false). */
  personThere(): Promise<boolean>;
  /** A notice for the person only; it never goes to the model. */
  notify(text: string): void;
  /** Lists the memory files of this session's folder for the person to approve, once (#1411, SPEC 13.12): the person asked for it in the console and Podium said so in the load. Resolves when it is done. It never writes a file. */
  listFiles(): Promise<void>;
  /** The engine answers `prompt.section` and `prompt.context` again (`$.ui.invalidate`): their answers stand for the session until it does. */
  invalidate(): void;
}

export class MemoryMode extends MemorySession<MemoryHost> {
  private toldResume = false;
  private toldOff = false;
  /** The memory files were listed for this session (or asked to be): once for a session, and a new context (`/compact`, `/clear`) does not list again. An ask the listing could not end (the server was not reached) waits for the next session. */
  private listed = false;
  /** Core's section or context was answered as it was while the brain was meant to be the memory (the load was late or failed): the next prompt carries the load, and a load that lands makes the engine ask again. */
  private skipped = false;
  /** Native memory was seen on: core gave the section a text, or the instruction files held one of kind `memory`. */
  private nativeOn = false;

  /** `/compact`, `/clear` and a new session build the context again: the next load is a fresh one. */
  override reset(): void {
    this.skipped = false;
    super.reset();
  }

  /** The engine keeps the answers it was given while this load was missing: ask again, so Claude Code's memory is hidden and the block is in the context. */
  protected override landed(out: LoadOutcome): void {
    if (out.kind === 'memory' && this.skipped) this.host.invalidate();
    // The person asked, in the console, for this machine's memory files to be listed once: it is done in the background, once for the session, and the person is told what it did (SPEC 13.12, #1411).
    if (out.kind === 'memory' && out.importAsked && !this.listed) {
      this.listed = true;
      void this.host.listFiles().catch(() => undefined);
    }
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
    const found = await this.searchWith(id, call, loaded, e.text);
    if (found) extra.push(found);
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

  /** Native memory is on while the brain is the memory: ask the person, once for the session, who can turn it off for good (the model cannot, and is never told). */
  private async askToTurnOff(): Promise<void> {
    // Once for the session, not once per load: a `/compact` or `/clear` starts a new load, and the person is not told again.
    if (!this.held || this.toldOff) return;
    this.toldOff = true;
    if (await this.host.personThere().catch(() => false)) this.host.notify(nativeMemoryNotice());
  }
}
