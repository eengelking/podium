// The check before start (#1624, SPEC 7.2 "Reaching the database at start"): before the server migrates or opens a port, it connects to a
// database on the network and checks that it answers. While the database cannot be reached yet it tries again, up to a limit; a failure
// that waiting cannot fix stops it at once. The policy is here, the same for every kind; each adapter only connects and says which of the
// two a failure of its driver is (`DatabaseNotReady`). A kind whose target is a file has nothing to wait for and is never asked.

/** How long the server waits for its database at start, in all. The same wait `podiumctl start` gives a database it runs. */
export const REACH_LIMIT_MS = 60_000;
/** The pause between two tries. */
export const REACH_INTERVAL_MS = 1_000;
/** How long one try may take to connect before it counts as a timeout, which is waited out like a refusal. */
export const REACH_CONNECT_TIMEOUT_MS = 5_000;

/**
 * What an adapter's check throws: `wait` when the database cannot be reached yet (the connection is refused or cut, the name does not
 * resolve, the connection times out, the database says it is starting up), `stop` when waiting cannot fix it (a wrong password, an
 * unknown user or database, a refused TLS connection, and anything else). `reason` is the database's or the driver's own words.
 */
export class DatabaseNotReady extends Error {
  constructor(
    readonly verdict: 'wait' | 'stop',
    readonly reason: string,
  ) {
    super(reason);
    this.name = 'DatabaseNotReady';
  }
}

/** Why the server will not start: the message names the database by its label and never holds a password. */
export class DatabaseUnreachable extends Error {
  constructor(
    message: string,
    readonly code: 'DB_REFUSED' | 'DB_UNREACHABLE',
  ) {
    super(message);
    this.name = 'DatabaseUnreachable';
  }
}

/**
 * The driver's or the database's words, with the error's code after them when the words do not hold it. Node's connect to a name with
 * several addresses (localhost is ::1 and 127.0.0.1) fails with an AggregateError whose own message is empty: its reason is then each
 * inner error's, which names its address and port.
 */
export function driverReason(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown; errors?: unknown } | null;
  let message = typeof e?.message === 'string' ? e.message : '';
  if (!message && Array.isArray(e?.errors) && e.errors.length > 0) message = e.errors.map(driverReason).join('; ');
  if (!message) message = String(err);
  return typeof e?.code === 'string' && !message.includes(e.code) ? `${message} (${e.code})` : message;
}

/**
 * `work`'s answer, or a `DatabaseNotReady` that says wait when none has come within `ms`: a database that accepts the connection and never
 * answers would otherwise hold the check past its limit. `abandon` runs first, to drop the connection the answer would have come on.
 */
export async function answerWithin<T>(work: Promise<T>, ms: number, abandon: () => void = () => undefined): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      abandon();
      reject(new DatabaseNotReady('wait', `the database accepted the connection and did not answer within ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

export interface ReachClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

const realClock: ReachClock = { now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * The lines the server logs while it waits, each given a reason already cleared of every secret. Giving up is not here: it is the
 * `DatabaseUnreachable` thrown, which the server logs as its one line before it exits.
 */
interface ReachLog {
  /** The first try failed with a reason waiting can fix: the server waits. Called once. */
  waiting?(reason: string): void;
  /** The database answered after the server waited. Not called when it answered at the first try. */
  answered?(waitedMs: number): void;
}

export interface ReachOptions {
  limitMs?: number;
  intervalMs?: number;
  /** How long one try may take to connect, and then to be answered; the adapter's own default (REACH_CONNECT_TIMEOUT_MS) when not given. */
  tryMs?: number;
  clock?: ReachClock;
  log?: ReachLog;
}

/**
 * `text` with each secret written as `***`, and each of their URL-encoded forms. A database's error carries no password, but an error
 * the driver builds may quote the address it was given, so nothing reaches a log or a message without passing here.
 */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s) continue;
    for (const form of new Set([s, encodeURIComponent(s)])) out = out.split(form).join('***');
  }
  return out;
}

const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;

/**
 * Runs `probe` until it resolves. A `DatabaseNotReady` that says `wait` is tried again after `intervalMs`, until `limitMs` have passed since
 * the first try; anything else stops at once. Throws a `DatabaseUnreachable` whose message names `label` and gives the last reason.
 */
export async function waitUntilReachable(probe: () => Promise<void>, label: string, secrets: readonly string[], opts: ReachOptions = {}): Promise<void> {
  const limitMs = opts.limitMs ?? REACH_LIMIT_MS;
  const intervalMs = opts.intervalMs ?? REACH_INTERVAL_MS;
  const clock = opts.clock ?? realClock;
  const log = opts.log ?? {};
  const started = clock.now();
  let waiting = false;
  for (;;) {
    try {
      await probe();
      if (waiting) log.answered?.(clock.now() - started);
      return;
    } catch (err) {
      const verdict = err instanceof DatabaseNotReady ? err.verdict : 'stop';
      const reason = withoutSecrets(err instanceof DatabaseNotReady ? err.reason : String((err as Error)?.message ?? err), secrets);
      const waited = clock.now() - started;
      if (verdict === 'stop') throw new DatabaseUnreachable(`the database ${label} refused the connection, and waiting will not change that: ${reason}`, 'DB_REFUSED');
      if (waited >= limitMs) throw new DatabaseUnreachable(`the database ${label} did not answer within ${seconds(limitMs)}: ${reason}`, 'DB_UNREACHABLE');
      if (!waiting) {
        waiting = true;
        log.waiting?.(reason);
      }
      await clock.sleep(Math.min(intervalMs, limitMs - waited));
    }
  }
}
