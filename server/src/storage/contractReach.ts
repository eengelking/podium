// The check before start and the password file (#1624, SPEC 7.2), on every adapter. A kind with a server is reached through the registry,
// as the server reaches it, with its password in a file: it answers; a wrong password, an unknown user, an unknown database and a refused
// TLS connection stop the check at once with the database's own reason and no password; a port where nothing listens is waited out up to
// the limit; and a database that comes up late (a stand-in that starts listening on that port while the check waits) is reached. A kind
// with no server (a file) has nothing to wait for and refuses a password file. The clock is a stand-in, so nothing here waits in real time.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { ContractAdapter, ReachTargets } from './contractAdapter.js';
import { dataDir, kindReaches, openStorage, reachStorage, storageTarget } from './index.js';
import { DatabaseUnreachable, type ReachClock } from './reach.js';
import { session } from './contract.js';

/**
 * The `ReachTargets` of a test server reached by a `scheme://user:password@host:port/database` URL. `tlsParam` is the query that asks for
 * TLS. A test server that accepts TLS is put behind a stand-in whose first reply `noTls` rewrites to say the server has none.
 */
export function urlReachTargets(scheme: string, adminUrl: string, tlsParam: string, database: () => Promise<{ url: string; drop(): Promise<void> }>, noTls?: (greeting: Buffer) => Buffer): ReachTargets {
  const strip = (url: string): string => {
    const u = new URL(url);
    u.password = '';
    return u.toString().slice(`${scheme}://`.length);
  };
  const edit = (change: (u: URL) => void): string => {
    const u = new URL(adminUrl);
    change(u);
    return strip(u.toString());
  };
  const admin = new URL(adminUrl);
  const server = { host: admin.hostname.replace(/^\[(.*)\]$/, '$1'), port: Number(admin.port) };
  return {
    target: strip(adminUrl),
    password: decodeURIComponent(admin.password),
    server,
    at: (host, port) => edit((u) => { u.hostname = host; u.port = String(port); }),
    otherUser: (user) => edit((u) => { u.username = user; }),
    otherDatabase: (name) => edit((u) => { u.pathname = `/${name}`; }),
    tlsRefused: async () => {
      if (!noTls) return { target: edit((u) => { u.search = tlsParam; }), close: async () => undefined };
      const port = await closedPort();
      const standIn = await forwarder(port, server, noTls);
      return { target: edit((u) => { u.hostname = '127.0.0.1'; u.port = String(port); u.search = tlsParam; }), close: () => standIn.close() };
    },
    database: async () => {
      const db = await database();
      return { target: strip(db.url), drop: () => db.drop() };
    },
  };
}

/** A clock whose `sleep` moves time on at once; `onSleep` runs at each sleep, with how many there have been. */
function fakeClock(onSleep: (n: number) => void | Promise<void> = () => undefined): ReachClock & { sleeps: number } {
  let t = 0;
  const clock = {
    sleeps: 0,
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
      clock.sleeps++;
      await onSleep(clock.sleeps);
    },
  };
  return clock;
}

/** A port on this machine where nothing listens, found by listening and closing. */
export async function closedPort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

/**
 * A stand-in that listens on `port` and passes every connection through to `to`, with the server's first reply passed through `first` when
 * given. From the first piece the client sends that `hold` returns true for, nothing more the client sends reaches the server.
 */
export async function forwarder(port: number, to: { host: string; port: number }, first?: (reply: Buffer) => Buffer, hold?: (sent: Buffer) => boolean): Promise<{ close(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const s = net.createServer((client) => {
    const up = net.connect(to.port, to.host);
    for (const x of [client, up]) {
      sockets.add(x);
      x.on('error', () => undefined);
      x.on('close', () => sockets.delete(x));
    }
    if (!hold) client.pipe(up);
    else {
      let held = false;
      client.on('data', (sent: Buffer) => {
        held ||= hold(sent);
        if (!held) up.write(sent);
      });
    }
    if (!first) up.pipe(client);
    else {
      up.once('data', (reply: Buffer) => {
        client.write(first(reply));
        up.pipe(client);
      });
    }
  });
  await new Promise<void>((r) => s.listen(port, '127.0.0.1', r));
  return {
    close: async () => {
      for (const x of sockets) x.destroy();
      await new Promise((r) => s.close(r));
    },
  };
}

export function reachCases({ adapters }: { adapters: ContractAdapter[] }): void {
  describe('the check before start and the password file (#1624)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-reach-'));
    /** A password file holding `text`, the way podiumctl writes one: the password and a newline. */
    const fileWith = (text: string): string => {
      const file = path.join(dir, randomBytes(6).toString('hex'));
      fs.writeFileSync(file, `${text}\n`, { mode: 0o600 });
      return file;
    };
    const targetOf = (kind: string, target: string, file: string) => storageTarget({ PODIUM_DB: `${kind}://${target}`, PODIUM_DB_PASSWORD_FILE: file } as NodeJS.ProcessEnv);
    /** The check over `target` with the password in `file`, on a stand-in clock: what it threw (or null), and how often it slept. */
    const check = async (kind: string, target: string, file: string, onSleep?: (n: number) => void | Promise<void>, limitMs = 3_000) => {
      const clock = fakeClock(onSleep);
      const lines: string[] = [];
      const err = await reachStorage(targetOf(kind, target, file), { clock, limitMs, intervalMs: 1_000, log: { waiting: (r) => lines.push(`waiting: ${r}`), answered: () => lines.push('answered') } }).then(
        () => null,
        (e: unknown) => e,
      );
      return { err, sleeps: clock.sleeps, lines };
    };

    for (const a of adapters) {
      describe(a.name, () => {
        const t = a.reach();
        if (!t) {
          it('has no server to wait for, and refuses a password file', async () => {
            expect(kindReaches(a.name)).toBe(false);
            // Only a kind whose target is a file may go without the check: its data folder is the file's.
            expect(dataDir({ PODIUM_DB: `${a.name}://${path.join(dir, 'x')}` } as NodeJS.ProcessEnv)).toBe(dir);
            await expect(reachStorage({ kind: a.name, target: 'unused', label: 'unused', secrets: [] }, { clock: fakeClock(() => { throw new Error('waited'); }) })).resolves.toBeUndefined();
            expect(() => targetOf(a.name, path.join(dir, 'x'), fileWith('secret-pw'))).toThrow(/PODIUM_DB_PASSWORD_FILE is set, and PODIUM_DB names .*which takes no password/);
          });
          return;
        }
        const stoppedAtOnce = (r: { err: unknown; sleeps: number }, why: RegExp, secrets: string[]) => {
          expect(r.err, 'the check stopped').toBeInstanceOf(DatabaseUnreachable);
          expect((r.err as DatabaseUnreachable).code).toBe('DB_REFUSED');
          expect(r.sleeps, 'it did not wait').toBe(0);
          const text = (r.err as Error).message;
          expect(text).toMatch(why);
          for (const s of secrets) expect(text).not.toContain(s);
        };

        it('answers, with the password read from a file and none in the URL', async () => {
          expect(kindReaches(a.name)).toBe(true);
          const r = await check(a.name, t.target, fileWith(t.password));
          expect(r.err).toBeNull();
          expect(r.sleeps).toBe(0);
          expect(r.lines).toEqual([]);
        });

        it('stops at once on a wrong password, with the database\'s reason and never a password', async () => {
          const wrong = `wrong-${randomBytes(8).toString('hex')}`;
          const r = await check(a.name, t.target, fileWith(wrong));
          stoppedAtOnce(r, /refused the connection, and waiting will not change that: .*(password|denied)/i, [wrong, t.password]);
        });

        it('stops at once on an unknown user', async () => {
          const r = await check(a.name, t.otherUser(`nobody_${randomBytes(4).toString('hex')}`), fileWith(t.password));
          stoppedAtOnce(r, /refused the connection.*(password|denied|does not exist)/i, [t.password]);
        });

        it('stops at once on an unknown database', async () => {
          const name = `podium_none_${randomBytes(4).toString('hex')}`;
          const r = await check(a.name, t.otherDatabase(name), fileWith(t.password));
          stoppedAtOnce(r, new RegExp(`refused the connection.*${name}`), [t.password]);
        });

        it('stops at once when TLS is refused', async () => {
          const tls = await t.tlsRefused();
          try {
            const r = await check(a.name, tls.target, fileWith(t.password));
            stoppedAtOnce(r, /refused the connection.*(SSL|TLS)/i, [t.password]);
          } finally {
            await tls.close();
          }
        });

        it('waits while nothing listens, and gives up at the limit with the last reason', async () => {
          const port = await closedPort();
          const r = await check(a.name, t.at('127.0.0.1', port), fileWith(t.password));
          expect(r.err).toBeInstanceOf(DatabaseUnreachable);
          expect((r.err as DatabaseUnreachable).code).toBe('DB_UNREACHABLE');
          expect((r.err as Error).message).toMatch(new RegExp(`the database 127\\.0\\.0\\.1:${port}/\\S+ did not answer within 3 s: .*ECONNREFUSED`));
          expect((r.err as Error).message).not.toContain(t.password);
          expect(r.sleeps, 'one try at 0 s, 1, 2 and 3 s, and a pause between each').toBe(3);
          expect(r.lines).toHaveLength(1);
          expect(r.lines[0]).toMatch(/^waiting: .*ECONNREFUSED/);
        });

        it('waits for a database that comes up late, and opens on it', async () => {
          const port = await closedPort();
          let up: { close(): Promise<void> } | null = null;
          try {
            // Nothing listens at the first two tries; the stand-in starts at the second pause, so the third try is answered.
            const r = await check(a.name, t.at('127.0.0.1', port), fileWith(t.password), async (n) => { if (n === 2) up = await forwarder(port, t.server); }, 30_000);
            expect(r.err).toBeNull();
            expect(r.sleeps).toBe(2);
            expect(r.lines).toHaveLength(2);
            expect(r.lines[0]).toMatch(/^waiting: .*ECONNREFUSED/);
            expect(r.lines[1]).toBe('answered');
          } finally {
            await (up as { close(): Promise<void> } | null)?.close();
          }
        });

        it('gives up, and does not hang, on a database that accepts the connection and never answers the check', async () => {
          const port = await closedPort();
          // The stand-in passes the connection and the sign-in through, and keeps the check's query: the database never answers it.
          const standIn = await forwarder(port, t.server, undefined, (sent) => sent.includes('SELECT 1'));
          try {
            const clock = fakeClock();
            const err = await reachStorage(targetOf(a.name, t.at('127.0.0.1', port), fileWith(t.password)), { clock, limitMs: 1_000, intervalMs: 1_000, tryMs: 2_000 }).then(
              () => null,
              (e: unknown) => e,
            );
            expect(err).toBeInstanceOf(DatabaseUnreachable);
            expect((err as DatabaseUnreachable).code).toBe('DB_UNREACHABLE');
            expect((err as Error).message).toMatch(new RegExp(`the database 127\\.0\\.0\\.1:${port}/\\S+ did not answer within 1 s: the database accepted the connection and did not answer within 2000 ms$`));
            expect((err as Error).message).not.toContain(t.password);
            expect(clock.sleeps, 'it waited, as for a database that is not ready yet').toBe(1);
          } finally {
            await standIn.close();
          }
        });

        it('opens a storage with the password from a file', async () => {
          const db = await t.database();
          try {
            const s = await openStorage({ PODIUM_DB: `${a.name}://${db.target}`, PODIUM_DB_PASSWORD_FILE: fileWith(t.password) } as NodeJS.ProcessEnv);
            try {
              await s.fleet.upsertSession(session({ id: 'from-a-file' }));
              expect((await s.fleet.getSession('from-a-file'))?.id).toBe('from-a-file');
            } finally {
              await s.close();
            }
          } finally {
            await db.drop();
          }
        });
      });
    }
  });
}
