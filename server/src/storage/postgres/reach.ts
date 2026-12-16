// The PostgreSQL side of the check before start (#1624, SPEC 7.2): one connection of its own, one `SELECT 1`, and which failures the
// server waits out. The policy (how long, how often, what is logged) is `../reach.ts`, the same for every kind.
import pg from 'pg';
import { answerWithin, DatabaseNotReady, driverReason, REACH_CONNECT_TIMEOUT_MS } from '../reach.js';
import { withoutSettings } from './conn.js';

/**
 * Failures the server waits out: the connection refused, cut or timed out, the host name not resolved yet or not routed yet (Node's
 * codes), and 57P03, which the server sends while it starts up or shuts down. Everything else stops it at once: 28P01 and 28000 (a wrong
 * password, an unknown user, a pg_hba rule that refuses it, a server that demands TLS), 3D000 (no such database), a server that refuses
 * TLS, a certificate that does not verify.
 */
const WAIT_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', '57P03']);
/** `pg` throws these with no code: its own connect timeout, and a server that closed the connection before it was set up. */
const WAIT_MESSAGES = [/^timeout expired$/, /^Connection terminated/];

/** Whether a failure to connect is worth waiting for. */
export function pgVerdict(err: unknown): 'wait' | 'stop' {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (typeof e?.code === 'string' && WAIT_CODES.has(e.code)) return 'wait';
  if (typeof e?.code !== 'string' && typeof e?.message === 'string' && WAIT_MESSAGES.some((re) => re.test(e.message as string))) return 'wait';
  return 'stop';
}

/**
 * Connects to the database `target` names, asks it `SELECT 1` and disconnects; throws a `DatabaseNotReady` that says whether to wait. The
 * connect and the answer each have `timeoutMs`. A `SELECT 1` left unanswered is still active, so `end` drops the connection.
 */
export async function reachPostgres(target: string, timeoutMs: number = REACH_CONNECT_TIMEOUT_MS): Promise<void> {
  const c = new pg.Client({ connectionString: withoutSettings(`postgres://${target}`), connectionTimeoutMillis: timeoutMs, application_name: 'podium-reach' });
  c.on('error', () => undefined); // a drop after the check is not the check's
  try {
    await c.connect();
    await answerWithin(c.query('SELECT 1'), timeoutMs);
  } catch (err) {
    throw err instanceof DatabaseNotReady ? err : new DatabaseNotReady(pgVerdict(err), driverReason(err));
  } finally {
    await c.end().catch(() => undefined);
  }
}
