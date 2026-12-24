// The record of which version last migrated the data (#1392). `podiumctl backup` reads it, so a stale one is worse than none.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverBuild, serverNightly } from './fleet/build.js';
import { serverVersion } from './fleet/compat.js';
import type { Logger } from './logging/logger.js';
import { freePorts } from './tlsTesting.js';
import { openWithVersionRecord, VERSION_FILE } from './versionRecord.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-version-'));
  dirs.push(d);
  return d;
}
const logger = () => ({ error: vi.fn() }) as unknown as Logger;
const db = { kind: 'postgres', label: 'db.lan:5432/podium' };
const read = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, VERSION_FILE), 'utf8')) as unknown;

describe('openWithVersionRecord', () => {
  it('writes the version, build and database once the storage has opened, and leaves no temporary file', async () => {
    const dir = path.join(tmp(), 'data'); // a database on the network may name a folder that is not there yet
    const log = logger();
    await expect(openWithVersionRecord(dir, db, log, async () => 'storage')).resolves.toBe('storage');
    expect(read(dir)).toEqual({ version: serverVersion(), build: serverBuild(), nightly: serverNightly(), database: db });
    expect(fs.readdirSync(dir)).toEqual([VERSION_FILE]);
    expect(log.error).not.toHaveBeenCalled();
  });

  it('removes an old record before the storage opens, so a failed upgrade leaves none', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, VERSION_FILE), '{"version":"0.0.1"}');
    const open = openWithVersionRecord(dir, db, logger(), async () => {
      expect(fs.existsSync(path.join(dir, VERSION_FILE))).toBe(false);
      throw new Error('step 3 failed');
    });
    await expect(open).rejects.toThrow('step 3 failed');
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it('logs an error and still returns the storage when the record cannot be written', async () => {
    const dir = path.join(tmp(), 'a-file');
    fs.writeFileSync(dir, 'x');
    const log = logger();
    await expect(openWithVersionRecord(dir, db, log, async () => 'storage')).resolves.toBe('storage');
    expect(log.error).toHaveBeenCalledWith('version_record.failed', expect.stringContaining('podiumctl backup'), expect.objectContaining({ dir }));
  });

  it('leaves no partial record when the rename fails', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, VERSION_FILE, 'in-the-way'), { recursive: true });
    const log = logger();
    await openWithVersionRecord(dir, db, log, async () => 'storage');
    expect(log.error).toHaveBeenCalled();
    expect(fs.readdirSync(dir)).toEqual([VERSION_FILE]);
    expect(fs.statSync(path.join(dir, VERSION_FILE)).isDirectory()).toBe(true);
  });

  it('writes nothing for a database in memory', async () => {
    const dir = tmp();
    await openWithVersionRecord(dir, { kind: 'sqlite', label: ':memory:' }, logger(), async () => 'storage');
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});

/**
 * The real entry point on a data folder. `listening` is true once the server says it listens and false if it ends first (#1632); `out()`
 * then holds everything it wrote, because `close` comes after the output streams end. `closed` is made before anything can end the server,
 * so `stop` returns for one that is already gone.
 */
async function startServer(dir: string) {
  const [port, tlsPort] = await freePorts(2);
  const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PODIUM_DB: path.join(dir, 'podium.sqlite'), PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS_PORT: String(tlsPort) };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: path.resolve(__dirname, '..'), env });
  let out = '';
  const closed = new Promise<void>((r) => child.on('close', () => r()));
  const listening = new Promise<boolean>((resolve) => {
    const seen = (d: Buffer) => {
      out += d;
      if (out.includes('Podium server listening')) resolve(true);
    };
    child.stdout.on('data', seen);
    child.stderr.on('data', seen);
    void closed.then(() => resolve(false));
  });
  const stop = async () => {
    child.kill('SIGKILL');
    await closed;
  };
  return { listening, out: () => out, stop };
}

describe('the entry point', () => {
  it('leaves no record when the Activity history, opened after the main database, cannot be opened', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'activity.sqlite'), 'this is not a database, so opening it fails'.repeat(50));
    fs.writeFileSync(path.join(dir, VERSION_FILE), '{"version":"0.0.1"}');
    const s = await startServer(dir);
    try {
      expect(await s.listening, s.out()).toBe(false);
      expect(s.out()).toContain('not a database');
      expect(fs.existsSync(path.join(dir, VERSION_FILE))).toBe(false);
    } finally {
      await s.stop();
    }
  });

  it('writes the record into the data folder', async () => {
    const dir = tmp();
    const s = await startServer(dir);
    try {
      expect(await s.listening, s.out()).toBe(true);
      expect(read(dir)).toEqual({ version: serverVersion(), build: serverBuild(), nightly: serverNightly(), database: { kind: 'sqlite', label: path.join(dir, 'podium.sqlite') } });
    } finally {
      await s.stop();
    }
  });
});
