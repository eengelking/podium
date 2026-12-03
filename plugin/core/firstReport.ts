// A session's first report is held a moment for the repository's origin (#1396). The server decides a session's project once, at its first report, from
// the origin that report carries, so a reporter whose place read has not answered yet waits for it, but never longer than the cap: a slow or stuck git
// can delay the report, never hide the session. The hold is the reporter's own wait. It is never a hook's return or the agent's turn. Pure: the timer is the host's.

/** The most a first report waits for its place read. */
export const FIRST_REPORT_HOLD_MS = 2000;

/** The host's timer, so a test can drive the cap by hand. */
export interface HoldTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const GLOBAL_TIMERS: HoldTimers = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

/**
 * Resolves when `answered` settles (answer or failure) or after the cap, whichever is first. Never rejects. With nothing to wait for, it resolves at once.
 * The timer is cleared when the read answers first, so nothing is left running.
 */
export function holdForPlace(answered: Promise<unknown> | null | undefined, timers: HoldTimers = GLOBAL_TIMERS, capMs: number = FIRST_REPORT_HOLD_MS): Promise<void> {
  if (!answered) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = timers.set(resolve, capMs);
    const done = (): void => {
      timers.clear(timer);
      resolve();
    };
    answered.then(done, done);
  });
}
