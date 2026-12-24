// The brain's rate limits (#1398, SPEC 13.7): sliding windows in memory, per key. A call over a limit is answered `429` with `Retry-After` and counts nothing, so a caller that waits that long is let in.
// Nothing is stored: a restart forgets the counts. The numbers are the defaults of 13.9; the Admin's setting that lowers them comes with Admin > Memories.

export interface Rate {
  max: number;
  ms: number;
}

/** Tool calls per session. */
export const CALL_RATES: readonly Rate[] = [{ max: 60, ms: 60_000 }];
/** Calls of a sync per session (#1408): a sync reads one version for each file it writes or merges, so a first sync of a few hundred files must not be held to a model's 60 tool calls a minute. */
export const SYNC_RATES: readonly Rate[] = [{ max: 600, ms: 60_000 }];
/** Saves per session: a minute and an hour. */
export const SAVE_RATES: readonly Rate[] = [
  { max: 20, ms: 60_000 },
  { max: 200, ms: 3_600_000 },
];
/** Flags per person, a day (any 24 hours). An agent's `unsafe` vote flags the memory, so it is one of them. */
export const FLAG_RATES: readonly Rate[] = [{ max: 20, ms: 86_400_000 }];

/** The most keys held, so a flood of sessions cannot grow the map without end; the one used longest ago is forgotten first. */
const MAX_KEYS = 5000;

export class RateWindows {
  /** The times of the calls let in, oldest first, per key. */
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly now: () => number,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  /** Counts one call of `key` and answers 0, or counts nothing and answers the whole seconds to wait until every rate has room. */
  take(key: string, rates: readonly Rate[]): number {
    const now = this.now();
    const longest = Math.max(...rates.map((r) => r.ms));
    const kept = (this.hits.get(key) ?? []).filter((t) => t > now - longest);
    let waitMs = 0;
    for (const r of rates) {
      const inside = kept.filter((t) => t > now - r.ms);
      if (inside.length >= r.max) waitMs = Math.max(waitMs, inside[inside.length - r.max]! + r.ms - now);
    }
    if (waitMs === 0) kept.push(now);
    this.hits.delete(key); // re-insert, so the first key is the one used longest ago
    this.hits.set(key, kept);
    if (this.hits.size > this.maxKeys) this.hits.delete(this.hits.keys().next().value as string);
    return Math.ceil(waitMs / 1000);
  }

  /** Takes back the newest call counted for `key`, for one that was let in and then did nothing of what the limit counts. */
  giveBack(key: string): void {
    this.hits.get(key)?.pop();
  }
}
