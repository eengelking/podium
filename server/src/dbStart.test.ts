// Reaching the database at start (#1624, SPEC 7.2), through the real entry point. An install without the password-file setting starts as it
// did; the setting with a SQLite database, a password given two ways and a file that cannot be read stop the server before it opens a port.
// On each adapter with a test server: the password from a file opens the server, a wrong one stops it at once with the database's reason, and
// a database that comes up late (a stand-in that starts listening while the server waits) is waited for. No output ever holds a password.
import { afterAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { contractAdapterFor, registerStorageKind, testedStorageKinds } from './storage/index.js';
import { closedPort, forwarder } from './storage/contractReach.js';
import { DatabaseNotReady } from './storage/reach.js';
import { databaseAtStart } from './dbStart.js';
import type { Logger } from './logging/logger.js';

const SERVER_DIR = path.resolve(__dirname, '..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-dbstart-'));
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

/** Free ports, each held while the next is picked so they differ. */
async function freePorts(n: number): Promise<number[]> {
  const servers = await Promise.all(Array.from({ length: n }, () => new Promise<net.Server>((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => resolve(s));
  })));
  const ports = servers.map((s) => (s.address() as net.AddressInfo).port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fileWith = (text: string): string => {
  const file = path.join(work, randomBytes(6).toString('hex'));
  fs.writeFileSync(file, `${text}\n`, { mode: 0o600 });
  return file;
};

async function start(extra: Record<string, string | undefined>) {
  const dir = fs.mkdtempSync(path.join(work, 'run-'));
  const [port, tlsPort] = await freePorts(2);
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PODIUM_DB: path.join(dir, 'podium.sqlite'), PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS_PORT: String(tlsPort), PODIUM_DB_PASSWORD_FILE: undefined, ...extra };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER_DIR, env: env as NodeJS.ProcessEnv });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  let closed = false;
  child.on('close', () => (closed = true));
  /** Waits for the console line, or for the server to exit; true when the console opened. */
  const opened = async (ms = 25_000): Promise<boolean> => {
    for (let i = 0; i < ms / 100 && !closed && !out.includes('Podium fleet console'); i++) await sleep(100);
    return out.includes('Podium fleet console');
  };
  return { port, child, exited, out: () => out, opened, stop: () => child.kill('SIGKILL') };
}

/** The adapters whose test server is configured, with their targets. A kind with no server (a file) has none. */
const withServers = (await Promise.all(testedStorageKinds().map(async (kind) => {
  const a = await contractAdapterFor(kind);
  return { kind, t: a.available() ? a.reach() : null };
}))).flatMap(({ kind, t }) => (t ? [{ kind, t }] : []));

const canConnect = (port: number) =>
  new Promise<boolean>((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => (c.destroy(), resolve(true)));
    c.on('error', () => resolve(false));
  });

describe('databaseAtStart', () => {
  const logged = () => {
    const lines: string[] = [];
    const logger = { info: (e: string, m: string) => lines.push(`${e} ${m}`), warn: (e: string, m: string) => lines.push(`${e} ${m}`), error: (e: string, m: string) => lines.push(`${e} ${m}`) } as unknown as Logger;
    return { lines, logger };
  };
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => { t += ms; } };
  };

  it('returns a file database at once, with nothing logged', async () => {
    const { lines, logger } = logged();
    expect(await databaseAtStart({ PODIUM_DB: path.join(work, 'x.sqlite') } as NodeJS.ProcessEnv, logger, { clock: clock() })).toMatchObject({ kind: 'sqlite', label: path.join(work, 'x.sqlite') });
    expect(lines).toEqual([]);
  });

  it('logs one line when it starts waiting and one when the database answers, by its label and never its password', async () => {
    let tries = 0;
    const seen: string[] = [];
    const remove = registerStorageKind('startcheck', {
      fileBased: false,
      load: async () => { throw new Error('not opened here'); },
      label: (target) => target.replace(/^.*@/, ''),
      password: { of: (target) => /^[^:@]*:([^@]*)@/.exec(target)?.[1] ?? '', with: (target) => target },
      reach: async () => async (target) => {
        seen.push(target);
        if (++tries < 3) throw new DatabaseNotReady('wait', 'connect ECONNREFUSED for u:hunter2-pw@db');
      },
    });
    try {
      const { lines, logger } = logged();
      const t = await databaseAtStart({ PODIUM_DB: 'startcheck://u:hunter2-pw@db:1/podium' } as NodeJS.ProcessEnv, logger, { clock: clock() });
      expect(t.label).toBe('db:1/podium');
      expect(seen).toEqual(['u:hunter2-pw@db:1/podium', 'u:hunter2-pw@db:1/podium', 'u:hunter2-pw@db:1/podium']);
      expect(lines).toEqual([
        'db.waiting podium: waiting for the database db:1/podium to answer: connect ECONNREFUSED for u:***@db',
        'db.answered podium: the database db:1/podium answered after 2 s',
      ]);
    } finally {
      remove();
    }
  });

  it('throws, without logging, when the settings are refused', async () => {
    const { lines, logger } = logged();
    await expect(databaseAtStart({ PODIUM_DB: path.join(work, 'x.sqlite'), PODIUM_DB_PASSWORD_FILE: fileWith('pw') } as NodeJS.ProcessEnv, logger)).rejects.toThrow(/takes no password/);
    expect(lines).toEqual([]);
  });
});

describe('reaching the database at start', () => {
  it('starts an install without the password-file setting as before', async () => {
    const s = await start({});
    try {
      expect(await s.opened(), s.out()).toBe(true);
      expect(s.out()).not.toMatch(/db\.waiting|waiting for the database|PODIUM_DB_PASSWORD_FILE/);
    } finally {
      s.stop();
    }
  }, 40_000);

  it.each([
    ['the setting with a SQLite database', () => ({ PODIUM_DB_PASSWORD_FILE: fileWith('s3cret-sqlite') }), /PODIUM_DB_PASSWORD_FILE is set, and PODIUM_DB names a SQLite file .* which takes no password/, 's3cret-sqlite'],
    ['a password in the URL and the setting too', () => ({ PODIUM_DB: 'postgres://podium:in-the-url-pw@127.0.0.1:1/podium', PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: fileWith('in-the-file-pw') }), /PODIUM_DB holds a password and PODIUM_DB_PASSWORD_FILE is set too/, 'in-the-url-pw'],
    ['a password file that is missing', () => ({ PODIUM_DB: 'mariadb://podium@127.0.0.1:1/podium', PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: path.join(work, 'no-such-file') }), /PODIUM_DB_PASSWORD_FILE: the file .*no-such-file cannot be read \(ENOENT\)/, null],
    ['a password file that is empty', () => ({ PODIUM_DB: 'postgres://podium@127.0.0.1:1/podium', PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: fileWith('') }), /PODIUM_DB_PASSWORD_FILE: the file .* is empty/, null],
  ])('stops before it opens a port on %s, and says why', async (_what, vars, why, secret) => {
    const s = await start(vars());
    try {
      expect(await s.exited, s.out()).toBe(1);
      expect(s.out()).toMatch(why);
      expect(s.out()).toMatch(/Podium will not start/);
      expect(s.out()).not.toContain('Podium fleet console');
      if (secret) expect(s.out()).not.toContain(secret);
      expect(s.out()).not.toContain('in-the-file-pw');
      expect(await canConnect(s.port)).toBe(false);
    } finally {
      s.stop();
    }
  }, 40_000);

  for (const { kind, t } of withServers) {
    describe(kind, () => {
      it('starts with the password from a file and none in the URL', async () => {
        const db = await t.database();
        const s = await start({ PODIUM_DB: `${kind}://${db.target}`, PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: fileWith(t.password) });
        try {
          expect(await s.opened(), s.out()).toBe(true);
          expect(s.out()).not.toContain(t.password);
        } finally {
          s.stop();
          await s.exited;
          await db.drop();
        }
      }, 60_000);

      it('stops at once on a wrong password in the file, with the database\'s reason and no password', async () => {
        const wrong = `wrong-${randomBytes(8).toString('hex')}`;
        const s = await start({ PODIUM_DB: `${kind}://${t.target}`, PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: fileWith(wrong) });
        try {
          expect(await s.exited, s.out()).toBe(1);
          expect(s.out()).toMatch(/refused the connection, and waiting will not change that: .*(password|denied)/i);
          expect(s.out()).not.toMatch(/waiting for the database/);
          expect(s.out()).not.toContain(wrong);
          expect(s.out()).not.toContain(t.password);
        } finally {
          s.stop();
        }
      }, 40_000);

      it('waits for a database that comes up late, then starts', async () => {
        const db = await t.database();
        const late = await closedPort();
        const there = new URL(`${kind}://${db.target}`);
        there.hostname = '127.0.0.1';
        there.port = String(late);
        const s = await start({ PODIUM_DB: there.toString(), PODIUM_DATA_DIR: work, PODIUM_DB_PASSWORD_FILE: fileWith(t.password) });
        let up: { close(): Promise<void> } | null = null;
        try {
          // Nothing listens until the server says it waits; then the stand-in passes connections through to the test server.
          for (let i = 0; i < 250 && !s.out().includes('waiting for the database'); i++) await sleep(100);
          expect(s.out(), 'the server waits').toMatch(/waiting for the database 127\.0\.0\.1:\d+\/\S+ to answer: .*ECONNREFUSED/);
          up = await forwarder(late, t.server);
          expect(await s.opened(), s.out()).toBe(true);
          expect(s.out()).toMatch(/the database 127\.0\.0\.1:\d+\/\S+ answered after/);
          expect(s.out()).not.toContain(t.password);
        } finally {
          s.stop();
          await s.exited;
          await (up as { close(): Promise<void> } | null)?.close();
          await db.drop();
        }
      }, 60_000);
    });
  }
});
