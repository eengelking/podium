// What the server remembers of one session's use of the brain, in memory only (#1400, SPEC 13.4 "Weight"): the memories the session opened (an agent votes only on one it has opened) and the memories it rejected (a rejection
// stays out of the session that made it, so the same miss does not come back). Nothing here is stored: it goes when the session ends or the server stops, which is the rule ("dropped when the session ends").

/** The most memories one session holds in each list, so a session cannot make the server hold an unbounded set. The oldest are dropped first. */
export const SESSION_MEMORIES_MAX = 2000;

class Recent {
  /** A `Set` keeps the order of insertion, so the first is the oldest. */
  private readonly ids = new Set<string>();

  add(id: string): void {
    this.ids.delete(id);
    this.ids.add(id);
    if (this.ids.size > SESSION_MEMORIES_MAX) this.ids.delete(this.ids.values().next().value as string);
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  list(): string[] {
    return [...this.ids];
  }
}

export class BrainSessionState {
  private readonly opened = new Map<string, Recent>();
  private readonly rejected = new Map<string, Recent>();

  private of(map: Map<string, Recent>, session: string): Recent {
    let r = map.get(session);
    if (!r) map.set(session, (r = new Recent()));
    return r;
  }

  /** The session opened this memory's body with `podium_brain_get`. */
  markOpened(session: string, memoryId: string): void {
    this.of(this.opened, session).add(memoryId);
  }

  hasOpened(session: string, memoryId: string): boolean {
    return this.opened.get(session)?.has(memoryId) ?? false;
  }

  /** The session rejected this memory, from a summary or after opening it: it stays out of that session's later searches. */
  reject(session: string, memoryId: string): void {
    this.of(this.rejected, session).add(memoryId);
  }

  /** The memories the session rejected, which its searches leave out. */
  rejectedOf(session: string): ReadonlySet<string> {
    return new Set(this.rejected.get(session)?.list() ?? []);
  }

  /** The session ended: nothing of it is kept. */
  forget(session: string): void {
    this.opened.delete(session);
    this.rejected.delete(session);
  }

  /** How many sessions hold anything, for a test. */
  size(): number {
    return new Set([...this.opened.keys(), ...this.rejected.keys()]).size;
  }
}
