// The MariaDB side of the check before start (#1624, SPEC 7.2): one connection of its own, made the way every connection of the adapter
// is made, one `SELECT 1`, and which failures the server waits out. The policy (how long, how often, what is logged) is `../reach.ts`.
import * as mariadb from 'mariadb';
import { DatabaseNotReady, REACH_CONNECT_TIMEOUT_MS } from '../reach.js';
import { connectionConfig, parseTarget } from './conn.js';

/**
 * Failures the server waits out: the connection refused, cut or timed out, the host name not resolved yet or not routed yet (Node's
 * codes, which the driver keeps), and the driver's own timeout and closed-socket errors. MariaDB opens its port only once it has started,
 * so a server that is starting refuses the connection. Everything else stops it at once: ER_ACCESS_DENIED_ERROR (a wrong password, an
 * unknown user, a user that must use TLS), ER_BAD_DB_ERROR and ER_DBACCESS_DENIED_ERROR (no such database, or none this user may use),
 * ER_SERVER_SSL_DISABLED (TLS asked for and refused), a certificate that does not verify.
 */
const WAIT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH',
  'ER_CONNECTION_TIMEOUT', 'ER_SOCKET_TIMEOUT', 'ER_SOCKET_UNEXPECTED_CLOSE',
]);

/** Whether a failure to connect is worth waiting for. */
export function mariaVerdict(err: unknown): 'wait' | 'stop' {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && WAIT_CODES.has(code) ? 'wait' : 'stop';
}

/** The driver's or the server's words, with the error's code after them. */
function reasonOf(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  const message = typeof e?.message === 'string' && e.message ? e.message : String(err);
  return typeof e?.code === 'string' && !message.includes(e.code) ? `${message} (${e.code})` : message;
}

/** Connects to the database `target` names, asks it `SELECT 1` and disconnects; throws a `DatabaseNotReady` that says whether to wait. */
export async function reachMariaDb(target: string, timeoutMs: number = REACH_CONNECT_TIMEOUT_MS): Promise<void> {
  let c: mariadb.Connection | undefined;
  try {
    c = await mariadb.createConnection({ ...connectionConfig(parseTarget(`mariadb://${target}`)), connectTimeout: timeoutMs });
    c.on('error', () => undefined); // a drop after the check is not the check's
    await c.query('SELECT 1');
  } catch (err) {
    throw new DatabaseNotReady(mariaVerdict(err), reasonOf(err));
  } finally {
    await c?.end().catch(() => c?.destroy());
  }
}
