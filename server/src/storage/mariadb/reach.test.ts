// Which MariaDB failures the check before start waits out (#1624, SPEC 7.2). The errors are shaped as the `mariadb` driver throws them (it
// keeps Node's code for a socket error); the real server's answers (a wrong password, an unknown user or database, a refused TLS
// connection, a closed port, a late start) are the contract's `contractReach.ts` cases, run on this adapter by `adapters.test.ts`.
import { describe, expect, it } from 'vitest';
import net from 'node:net';
import { DatabaseNotReady } from '../reach.js';
import { mariaVerdict, reachMariaDb } from './reach.js';

/** A port on this machine where nothing listens. */
async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

describe('mariadb: the reason the check gives', () => {
  it('names each address it tried when a name has several (localhost: ::1 and 127.0.0.1), and never the password', async () => {
    const port = await closedPort();
    const err = await reachMariaDb(`podium:pw-never-shown@localhost:${port}/podium`, 2_000).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DatabaseNotReady);
    const { verdict, reason } = err as DatabaseNotReady;
    expect(verdict).toBe('wait');
    // Node refuses each address of the name, and the error it throws for all of them has an empty message of its own.
    expect(reason).not.toMatch(/AggregateError/);
    expect(reason).toContain(`ECONNREFUSED 127.0.0.1:${port}`);
    expect(reason).not.toContain('pw-never-shown');
  });
});

const err = (code: string, errno: number, message: string) => Object.assign(new Error(message), { code, errno, sqlState: 'HY000', fatal: true });

describe('mariadb: which failures the check before start waits out', () => {
  it.each([
    ['the connection is refused', err('ECONNREFUSED', -61, 'connect ECONNREFUSED 10.0.0.5:3306')],
    ['the connection is cut', err('ECONNRESET', -54, 'read ECONNRESET')],
    ['the host name does not resolve yet', err('ENOTFOUND', -3008, 'getaddrinfo ENOTFOUND db')],
    ['the name server does not answer yet', err('EAI_AGAIN', -3001, 'getaddrinfo EAI_AGAIN db')],
    ['the host is not routed yet', err('EHOSTUNREACH', -65, 'connect EHOSTUNREACH 10.0.0.5:3306')],
    ['the connect times out', err('ER_CONNECTION_TIMEOUT', 45012, 'Connection timeout: failed to create socket after 5001ms')],
    ['the socket times out', err('ER_SOCKET_TIMEOUT', 45026, 'socket timeout')],
    ['the server closes the socket during the handshake', err('ER_SOCKET_UNEXPECTED_CLOSE', 45009, 'socket has unexpectedly been closed')],
  ])('waits when %s', (_what, e) => {
    expect(mariaVerdict(e)).toBe('wait');
  });

  it.each([
    ['a wrong password or an unknown user', err('ER_ACCESS_DENIED_ERROR', 1045, "Access denied for user 'podium'@'10.0.0.6' (using password: YES)")],
    ['an unknown database', err('ER_BAD_DB_ERROR', 1049, "Unknown database 'nope'")],
    ['a database the user may not use', err('ER_DBACCESS_DENIED_ERROR', 1044, "Access denied for user 'podium'@'%' to database 'other'")],
    ['a server that refuses TLS', err('ER_SERVER_SSL_DISABLED', 45023, 'Trying to connect with ssl, but ssl not enabled in the server')],
    ['a certificate that does not verify', err('ER_SELF_SIGNED', 45056, 'self-signed certificate')],
    ['something else', new Error('something else')],
    ['a value that is not an error', 'odd'],
  ])('stops at once on %s', (_what, e) => {
    expect(mariaVerdict(e)).toBe('stop');
  });
});
