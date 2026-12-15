// Which PostgreSQL failures the check before start waits out (#1624, SPEC 7.2). The errors are shaped as `pg` throws them; the real server's
// answers (a wrong password, an unknown user or database, a refused TLS connection, a closed port, a late start) are the contract's
// `contractReach.ts` cases, run on this adapter by `adapters.test.ts`.
import { describe, expect, it } from 'vitest';
import { pgVerdict } from './reach.js';

const sys = (code: string, message = `connect ${code} 10.0.0.5:5432`) => Object.assign(new Error(message), { code });
const db = (code: string, message: string) => Object.assign(new Error(message), { code, severity: 'FATAL' });

describe('postgres: which failures the check before start waits out', () => {
  it.each([
    ['the connection is refused', sys('ECONNREFUSED')],
    ['the connection is cut', sys('ECONNRESET')],
    ['the host name does not resolve yet', sys('ENOTFOUND', 'getaddrinfo ENOTFOUND db')],
    ['the name server does not answer yet', sys('EAI_AGAIN', 'getaddrinfo EAI_AGAIN db')],
    ['the host is not routed yet', sys('EHOSTUNREACH')],
    ['the connect times out (the system)', sys('ETIMEDOUT')],
    ['the connect times out (pg)', new Error('timeout expired')],
    ['the server closes before the connection is set up', new Error('Connection terminated unexpectedly')],
    ['the database is starting up', db('57P03', 'the database system is starting up')],
  ])('waits when %s', (_what, err) => {
    expect(pgVerdict(err)).toBe('wait');
  });

  it.each([
    ['a wrong password', db('28P01', 'password authentication failed for user "podium"')],
    ['an unknown user or a pg_hba rule that refuses it', db('28000', 'no pg_hba.conf entry for host "10.0.0.6", user "nobody", database "podium", no encryption')],
    ['an unknown database', db('3D000', 'database "nope" does not exist')],
    ['a server that refuses TLS', new Error('The server does not support SSL connections')],
    ['a certificate that does not verify', sys('DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate')],
    ['too many connections', db('53300', 'sorry, too many clients already')],
    ['something else', new Error('something else')],
    ['a value that is not an error', 'odd'],
    ['a database error whose text looks like a timeout', db('XX000', 'timeout expired')],
  ])('stops at once on %s', (_what, err) => {
    expect(pgVerdict(err)).toBe('stop');
  });
});
