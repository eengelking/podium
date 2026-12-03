// TLS is always on (#683, DECISIONS 87): the real entry point, started with no PODIUM_TLS and with a leftover PODIUM_TLS=off, makes its CA
// and opens the reporter port both times. And when it cannot make the certificate it logs why and exits non-zero, with no console on HTTP.
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SERVER_DIR = path.resolve(__dirname, '..');

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const canConnect = (port: number) =>
  new Promise<boolean>((resolve) => {
    const c = net.connect(port, '127.0.0.1', () => (c.destroy(), resolve(true)));
    c.on('error', () => resolve(false));
  });

async function start(extra: Record<string, string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-tlson-'));
  const port = await freePort();
  const tlsPort = await freePort();
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(port), HOST: '127.0.0.1', PODIUM_DB: path.join(dir, 'podium.sqlite'), PODIUM_DATA_DIR: dir, PODIUM_TOKEN: '', PODIUM_TLS_PORT: String(tlsPort), PODIUM_TLS: undefined, ...extra };
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER_DIR, env: env as NodeJS.ProcessEnv });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  return { dir, port, tlsPort, child, exited, out: () => out };
}

describe('TLS is always on', () => {
  it.each([
    ['no PODIUM_TLS', {}],
    ['a leftover PODIUM_TLS=off', { PODIUM_TLS: 'off' }],
  ])('makes the CA and opens the reporter port with %s', async (_name, extra) => {
    const s = await start(extra);
    try {
      for (let i = 0; i < 150 && !s.out().includes('Podium fleet console'); i++) await sleep(100);
      expect(s.out()).toContain('Podium HTTPS listening');
      expect(fs.existsSync(path.join(s.dir, 'tls', 'ca.crt'))).toBe(true);
      expect(await canConnect(s.tlsPort)).toBe(true);
      expect(await canConnect(s.port)).toBe(true);
    } finally {
      s.child.kill('SIGKILL');
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('logs that openssl is missing and how to install it, exits non-zero and never opens the console, when openssl is not on PATH', async () => {
    const s = await start({ PATH: '/nonexistent' });
    try {
      expect(await s.exited).toBe(1);
      expect(s.out()).toMatch(/openssl is not installed/);
      expect(s.out()).toMatch(/will not start/);
      expect(s.out()).not.toContain('Podium fleet console');
      expect(await canConnect(s.port)).toBe(false);
    } finally {
      s.child.kill('SIGKILL');
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  }, 30_000);

  it('logs the cause and exits non-zero when the CA folder cannot be made', async () => {
    const s = await start({});
    s.child.kill('SIGKILL');
    await s.exited;
    const blocked = path.join(s.dir, 'blocked');
    fs.writeFileSync(blocked, 'a file where the data folder should be');
    const t = await start({ PODIUM_DATA_DIR: blocked });
    try {
      expect(await t.exited).toBe(1);
      expect(t.out()).toMatch(/TLS is not started/);
      expect(t.out()).toMatch(/will not start/);
      expect(await canConnect(t.port)).toBe(false);
    } finally {
      fs.rmSync(s.dir, { recursive: true, force: true });
      fs.rmSync(t.dir, { recursive: true, force: true });
    }
  }, 30_000);
});
