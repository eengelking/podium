// The record of which version last migrated the data (#1392). `podiumctl backup` reads it, so a stale one is worse than none.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverBuild } from './fleet/build.js';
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
    expect(read(dir)).toEqual({ version: serverVersion(), build: serverBuild(), database: db });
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

describe('the entry point', () => {
  it('writes the record into the data folder', async () => {
    const dir = tmp();
    const holder = net.createServer();
    await new Promise<void>((r) => holder.listen(0, '127.0.0.1', r));
    const port = (holder.address() as net.AddressInfo).port;
    await new Promise((r) => holder.close(r));
    const file = path.join(dir, 'podium.sqlite');
    const env = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PODIUM_DB: file, PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS: 'off' };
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
      expect(read(dir)).toEqual({ version: serverVersion(), build: serverBuild(), database: { kind: 'sqlite', label: file } });
    } finally {
      const gone = new Promise((r) => child.on('exit', r));
      child.kill('SIGKILL');
      await gone;
    }
  });
});
