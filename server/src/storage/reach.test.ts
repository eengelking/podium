// The wait for the database at start (#1624, SPEC 7.2), on a stand-in clock and a stand-in check: no database and no real waiting.
import { describe, expect, it } from 'vitest';
import { DatabaseNotReady, DatabaseUnreachable, REACH_INTERVAL_MS, REACH_LIMIT_MS, waitUntilReachable, withoutSecrets, type ReachClock } from './reach.js';

function clock(): ReachClock & { slept: number[] } {
  let t = 1_000;
  const c = { slept: [] as number[], now: () => t, sleep: async (ms: number) => { c.slept.push(ms); t += ms; } };
  return c;
}

/** A check that fails with each of `failures` in turn, then answers. */
function probe(...failures: unknown[]): { run: () => Promise<void>; tries: () => number } {
  let n = 0;
  return {
    run: async () => {
      const f = failures[n++];
      if (f !== undefined) throw f;
    },
    tries: () => n,
  };
}

const notYet = (why = 'connect ECONNREFUSED 10.0.0.5:5432') => new DatabaseNotReady('wait', why);

describe('waiting for the database at start', () => {
  it('waits 60 s in all, one second between tries', () => {
    expect(REACH_LIMIT_MS).toBe(60_000);
    expect(REACH_INTERVAL_MS).toBe(1_000);
  });

  it('returns at once, and logs nothing, when the database answers the first time', async () => {
    const c = clock();
    const p = probe();
    const lines: string[] = [];
    await waitUntilReachable(p.run, 'db:5432/podium', [], { clock: c, log: { waiting: () => lines.push('waiting'), answered: () => lines.push('answered') } });
    expect(p.tries()).toBe(1);
    expect(c.slept).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('tries again while the database cannot be reached yet, and logs one line when it starts waiting and one when it answers', async () => {
    const c = clock();
    const p = probe(notYet(), notYet('getaddrinfo ENOTFOUND db'), notYet('the database system is starting up (57P03)'));
    const lines: string[] = [];
    await waitUntilReachable(p.run, 'db:5432/podium', [], { clock: c, log: { waiting: (r) => lines.push(`waiting: ${r}`), answered: (ms) => lines.push(`answered after ${ms}`) } });
    expect(p.tries()).toBe(4);
    expect(c.slept).toEqual([1_000, 1_000, 1_000]);
    expect(lines).toEqual(['waiting: connect ECONNREFUSED 10.0.0.5:5432', 'answered after 3000']);
  });

  it('gives up at the limit with the last reason, naming the database by its label', async () => {
    const c = clock();
    const p = probe(...Array.from({ length: 100 }, (_, i) => notYet(`refused ${i}`)));
    const err = await waitUntilReachable(p.run, 'db:5432/podium', [], { clock: c, limitMs: 2_500, intervalMs: 1_000 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DatabaseUnreachable);
    expect((err as DatabaseUnreachable).code).toBe('DB_UNREACHABLE');
    // Tries at 0, 1 and 2 s, then a last pause cut to what is left of the limit, and a last try at 2.5 s.
    expect(c.slept).toEqual([1_000, 1_000, 500]);
    expect(p.tries()).toBe(4);
    expect((err as Error).message).toBe('the database db:5432/podium did not answer within 3 s: refused 3');
  });

  it.each([
    ['a wrong password', 'password authentication failed for user "podium" (28P01)'],
    ['an unknown database', 'database "nope" does not exist (3D000)'],
    ['a refused TLS connection', 'The server does not support SSL connections'],
  ])('stops at once on %s, with the database\'s own reason', async (_what, reason) => {
    const c = clock();
    const p = probe(new DatabaseNotReady('stop', reason));
    const err = await waitUntilReachable(p.run, 'db:5432/podium', [], { clock: c }).catch((e: unknown) => e);
    expect((err as DatabaseUnreachable).code).toBe('DB_REFUSED');
    expect((err as Error).message).toBe(`the database db:5432/podium refused the connection, and waiting will not change that: ${reason}`);
    expect(p.tries()).toBe(1);
    expect(c.slept).toEqual([]);
  });

  it('stops at once on a failure no adapter has classified, after it has waited for others', async () => {
    const c = clock();
    const p = probe(notYet(), new Error('something else'));
    const err = await waitUntilReachable(p.run, 'db/podium', [], { clock: c }).catch((e: unknown) => e);
    expect((err as DatabaseUnreachable).code).toBe('DB_REFUSED');
    expect((err as Error).message).toMatch(/: something else$/);
    expect(p.tries()).toBe(2);
  });

  it('never puts a password in a message or a log line, written plain or URL-encoded', async () => {
    const secret = 'p@ss:w/rd%41';
    for (const verdict of ['wait', 'stop'] as const) {
      const lines: string[] = [];
      const p = probe(new DatabaseNotReady(verdict, `failed for postgres://u:${secret}@h/d and postgres://u:${encodeURIComponent(secret)}@h/d`), ...Array.from({ length: 5 }, () => new DatabaseNotReady(verdict, `again ${secret}`)));
      const err = await waitUntilReachable(p.run, 'h/d', [secret], { clock: clock(), limitMs: 2_000, log: { waiting: (r) => lines.push(r) } }).catch((e: unknown) => e);
      const text = `${(err as Error).message}\n${lines.join('\n')}`;
      expect(text).not.toContain(secret);
      expect(text).not.toContain(encodeURIComponent(secret));
      expect(text).toContain('***');
    }
  });
});

describe('withoutSecrets', () => {
  it('replaces every occurrence of each secret and of its encoded form, and leaves the rest', () => {
    expect(withoutSecrets('a s3cret b s3cret', ['s3cret'])).toBe('a *** b ***');
    expect(withoutSecrets('x a%2Fb y a/b', ['a/b'])).toBe('x *** y ***');
    expect(withoutSecrets('nothing here', ['', 'zzz'])).toBe('nothing here');
  });
});
