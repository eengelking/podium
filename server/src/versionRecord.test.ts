// The record of which version last migrated the data (#1392). `podiumctl backup` reads it, so a stale one is worse than none.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverBuild, serverNightly } from './fleet/build.js';
import { serverVersion } from './fleet/compat.js';
import type { Logger } from './logging/logger.js';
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

/** A port nothing listens on. */
async function freePort() {
  const holder = net.createServer();
  await new Promise<void>((r) => holder.listen(0, '127.0.0.1', r));
  const port = (holder.address() as net.AddressInfo).port;
  await new Promise((r) => holder.close(r));
  return port;
}

describe('the entry point', () => {
  it('leaves no record when the Activity history, opened after the main database, cannot be opened', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'activity.sqlite'), 'this is not a database, so opening it fails'.repeat(50));
    fs.writeFileSync(path.join(dir, VERSION_FILE), '{"version":"0.0.1"}');
    const env = { ...process.env, PORT: String(await freePort()), HOST: '127.0.0.1', PODIUM_DB: path.join(dir, 'podium.sqlite'), PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS_PORT: String(await freePort()) };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: path.resolve(__dirname, '..'), env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    // Either it stops, which is what should happen, or it says it is listening.
    const ended = await new Promise<'exited' | 'listening'>((resolve) => {
      child.on('exit', () => resolve('exited'));
      child.stdout.on('data', () => out.includes('Podium server listening') && resolve('listening'));
    });
    child.kill('SIGKILL');
    expect(ended, out).toBe('exited');
    expect(out).toContain('not a database');
    expect(fs.existsSync(path.join(dir, VERSION_FILE))).toBe(false);
  });

  it('writes the record into the data folder', async () => {
    const dir = tmp();
    const port = await freePort();
    const file = path.join(dir, 'podium.sqlite');
    const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PODIUM_DB: file, PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS_PORT: String(await freePort()) };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: path.resolve(__dirname, '..'), env });
    try {
      let out = '';
      await new Promise<void>((resolve, reject) => {
        const seen = (d: Buffer) => {
          out += d;
          if (out.includes('Podium server listening')) resolve();
        };
        child.stdout.on('data', seen);
        child.stderr.on('data', seen);
        child.on('exit', () => reject(new Error(out)));
      });
      expect(read(dir)).toEqual({ version: serverVersion(), build: serverBuild(), nightly: serverNightly(), database: { kind: 'sqlite', label: file } });
    } finally {
      const gone = new Promise((r) => child.on('exit', r));
      child.kill('SIGKILL');
      await gone;
    }
  });
});
