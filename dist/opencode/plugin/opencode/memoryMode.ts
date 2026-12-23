// `memory` mode in OpenCode (#1431, SPEC 13.12, 13.5, DECISIONS 82): the brain is the session's memory. OpenCode 2.2.5 has none of its own, so there is nothing to hide and nobody to ask. What was tried live (SPEC 13.5):
//
//  - The `context` hook runs before every request of the agent loop, child sessions included, and what it adds is not stored. The load goes there as a message of its own, outside the instructions (an instruction entry is
//    presented as instructions). The text is built once for a load and given again, byte for byte, on every request, or the provider's cache is lost. A load that lands late is in the next request.
//  - The `prompt` hook runs for the person's prompt and for a child session's task prompt, which is told apart by its `parentID` and never searched. Changing the prompt there is stored and shown as the person's own words, so
//    the matches are a synthetic message (`resume: false`), which reaches the model before the prompt, is stored, so the same from request to request, and is not shown in the terminal.
//  - No hook has a time limit, so every wait here has the reporter's own (core `raceDeadline`), and a stopped server never holds a turn past the budget.
//
// The load, its budget, the secret check, the search and the status words are core's (`brainMemory.ts`, `brainMemorySession.ts`), the same as in Claude Code.
import type { MemoryIo } from '../core/brainMemory.ts';
import { searchable } from '../core/brainMemory.ts';
import { MemorySession, type MemorySessionHost } from '../core/brainMemorySession.ts';

/** The most levels of subagents looked through to find a session's root. A longer chain is not searched or loaded for. */
const DEPTH_MAX = 8;
/** How long OpenCode may take to say whose child a session is. */
export const LOOKUP_MS = 1_000;

export interface OpenCodeMemoryHost {
  /** The machine's `brain` option is `memory`. The server judges the rest. */
  enabled(): boolean;
  /** The root session is known to the reporter and is live. */
  wanted(rootId: string): boolean;
  reported(rootId: string): boolean;
  /** Makes a report of the root now, waiting for the session to be known when it was just made. */
  report(rootId: string): Promise<void>;
  /** One call to Podium for the root (through the offline copy), or null when there is none. */
  call(rootId: string): MemoryIo['call'] | null;
  sleep(ms: number): Promise<unknown>;
  unreachable(rootId: string): boolean;
  markUnreachable(rootId: string): void;
  /** The status words may have changed. */
  changed(): void;
  now(): number;
  /** Whose child a session is: its parent's id, null for a root, undefined when OpenCode could not say. */
  parentOf(sessionId: string): Promise<string | null | undefined>;
  /** Adds a message to a session that the model reads before the prompt and the person is not shown (`session.synthetic`, `resume: false`). */
  synthetic(sessionId: string, text: string): Promise<void>;
  /** Whether the reporter itself submitted the prompt with this message id (a message or notice from Podium): not the person's words. */
  submitted(messageId: string): boolean;
}

/** One root session's load. A child session reads the root's. */
class RootMemory extends MemorySession {
  /** The text the load gives the model, always the same one for a load; null while there is none. */
  async block(): Promise<string | null> {
    const loaded = await this.ensure();
    return loaded?.kind === 'memory' ? loaded.block : null;
  }

  /** The matches of one prompt as the text to attach, or null for none. */
  async search(text: string): Promise<string | null> {
    // The person's prompt begins a turn, and its budget.
    this.windowAt = this.host.now();
    const loaded = await this.ensure();
    const id = this.host.sessionId();
    const call = this.host.call();
    if (loaded?.kind !== 'memory' || !id || !call) return null;
    return this.searchWith(id, call, loaded, text);
  }
}

/** A user message made like the ones the request already has: they are instances of the host's own class, which a plain object is not. */
export function userMessage(sample: unknown, text: string): unknown {
  const body = { role: 'user', content: [{ type: 'text', text }] };
  const Ctor = (sample as { constructor?: unknown } | null | undefined)?.constructor;
  if (typeof Ctor === 'function' && Ctor !== Object) {
    try {
      return new (Ctor as new (input: unknown) => unknown)(body);
    } catch {
      // Not a class that takes this: the plain shape is what is left.
    }
  }
  return body;
}

export class OpenCodeMemory {
  private readonly roots = new Map<string, RootMemory>();
  /** What was learned of whose child a session is: its parent, or null for a root. A failed look is never kept. */
  private readonly parents = new Map<string, string | null>();
  /** The root that was answered last: the status words are its. */
  private last: string | null = null;

  constructor(private readonly host: OpenCodeMemoryHost) {}

  /** The status words of the last answer, or null when the brain is not in use. */
  status(): string | null {
    const id = this.last;
    return id && this.host.wanted(id) ? (this.roots.get(id)?.status() ?? null) : null;
  }

  /** A root that ended or was dropped leaves no words and no state. */
  forget(rootId: string): void {
    this.roots.delete(rootId);
    // Every descendant goes, not only the direct children: a grandchild's entry names its own parent, so the sweep repeats until nothing more is under the root.
    const gone = new Set<string>([rootId]);
    for (let more = true; more; ) {
      more = false;
      for (const [id, parent] of this.parents) {
        if (!gone.has(id) && parent !== null && gone.has(parent)) {
          gone.add(id);
          more = true;
        }
      }
    }
    for (const id of gone) this.parents.delete(id);
    if (this.last === rootId) this.last = null;
  }

  private async parent(sessionId: string): Promise<string | null | undefined> {
    if (this.parents.has(sessionId)) return this.parents.get(sessionId);
    const got = await Promise.race([this.host.parentOf(sessionId).catch(() => undefined), this.host.sleep(LOOKUP_MS).then(() => undefined, () => undefined)]);
    // Only an answer is kept: a look that failed is made again.
    if (got !== undefined) this.parents.set(sessionId, got);
    return got;
  }

  /** The root of a session (itself for a root), or null when OpenCode could not say. */
  private async rootOf(sessionId: string): Promise<string | null> {
    let id = sessionId;
    for (let depth = 0; depth < DEPTH_MAX; depth++) {
      const parent = await this.parent(id);
      if (parent === undefined) return null;
      if (parent === null) return id;
      id = parent;
    }
    return null;
  }

  private of(rootId: string): RootMemory {
    let m = this.roots.get(rootId);
    if (!m) {
      const h = this.host;
      const host: MemorySessionHost = {
        wanted: () => h.wanted(rootId),
        sessionId: () => rootId,
        reported: () => h.reported(rootId),
        report: () => h.report(rootId),
        call: () => h.call(rootId),
        sleep: (ms) => h.sleep(ms),
        unreachable: () => h.unreachable(rootId),
        markUnreachable: () => h.markUnreachable(rootId),
        changed: () => {
          this.last = rootId;
          h.changed();
        },
        now: () => h.now(),
      };
      m = new RootMemory(host);
      this.roots.set(rootId, m);
    }
    return m;
  }

  /**
   * The `context` hook, before a request: the load is put in front of the messages as a message of its own. Nothing is changed when the brain is not this session's memory, when the load is not here yet (a later request has
   * it) and when OpenCode cannot say whose session this is.
   */
  async context(c: { sessionID: string; messages: unknown[] }): Promise<void> {
    if (!this.host.enabled()) return;
    const root = await this.rootOf(c.sessionID);
    if (!root) return;
    const block = await this.of(root).block();
    if (block) c.messages.unshift(userMessage(c.messages[0], block));
  }

  /**
   * The `prompt` hook, for the person's own prompt of a root session: the secret check, the search (at most 5 summaries that are not in the load) and the matches as a synthetic message. A child session's task prompt, a prompt
   * the reporter submitted, a command and a session whose parent could not be told are not searched. A search that fails or is late attaches nothing and never holds the prompt.
   */
  async prompt(p: { sessionID: string; messageID: string; text: string }): Promise<void> {
    if (!this.host.enabled() || this.host.submitted(p.messageID) || p.text.trimStart().startsWith('/') || !searchable({ text: p.text })) return;
    // `session.created` can come after this hook, so the child is told by OpenCode's own word and not by what the reporter has seen.
    if ((await this.parent(p.sessionID)) !== null) return;
    const matches = await this.of(p.sessionID).search(p.text);
    if (matches) await Promise.race([this.host.synthetic(p.sessionID, matches).catch(() => undefined), this.host.sleep(LOOKUP_MS).then(() => undefined, () => undefined)]);
  }
}
