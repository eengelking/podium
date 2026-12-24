// The default text output is what the server printed before #140 (the maintainer's decision on #140): the new
// lifecycle and Admin events show in text only at debug. A refused credential is the exception (#602): it prints
// at warn, once for a retry. This runs the real entry point, sends a report over HTTP (refused: a reporter uses a
// certificate, #683), a DELETE with a wrong token and one with the right one, and stops the server, then compares every
// line it printed.
import { describe, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixtureReport } from '../fleet/testing.js';
import { REPORTER_NEEDS_CERTIFICATE } from '../tlsHttp.js';
import { freePorts } from '../tlsTesting.js';

const SERVER_DIR = path.resolve(__dirname, '..', '..');
const TOKEN = 'text-output-secret-0123456789';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the default text output', () => {
  it('is the same lines as before the logger, for startup, reports, refusals, sweeps and shutdown', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-text-'));
    const db = path.join(dir, 'podium.sqlite');
    const [port, tlsPort] = await freePorts(2);
    const env = {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      PODIUM_DB: db,
      PODIUM_TOKEN: TOKEN,
      // TLS is always on (#683); its own lines are filtered out below, since these are the HTTP server's, and its port must be free.
      PODIUM_TLS_PORT: String(tlsPort),
      PODIUM_TLS: 'off', // a leftover setting, which is not read
      // A session goes stale and is dropped within the test; an ended one leaves at once.
      STALE_AFTER_MS: '300',
      DROP_AFTER_MS: '300',
      LINGER_MS: '0',
      PODIUM_LOG_LEVEL: '',
      PODIUM_LOG_FORMAT: '',
      PODIUM_LOG_SHIP_URL: '',
      PODIUM_LOG_SHIP_HEADERS: '',
      PODIUM_LOG_SHIP_BUFFER: '',
    };
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: SERVER_DIR, env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    // 'close' comes after the child's output streams end, so `out` then holds everything it wrote.
    let gone = false;
    const exited = new Promise<number | null>((r) => child.on('close', (code) => {
      gone = true;
      r(code);
    }));
    try {
      // Wait for the console line, or stop at once if the server exits (#1632), so a start that failed shows the server's own reason.
      for (let i = 0; i < 100 && !gone && !out.includes('Podium fleet console'); i++) await sleep(100);
      expect(out).toContain('Podium fleet console');
      const base = `http://127.0.0.1:${port}/api/fleet`;
      const send = (method: string, route: string, token = TOKEN, body?: unknown) =>
        fetch(`${base}${route}`, { method, headers: { 'Content-Type': 'application/json', 'X-Podium-Token': token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      // A reporter has no token path (#683): over HTTP its report is refused with the words that say what to do, from every address.
      const r = fixtureReport();
      const refused = await send('POST', '/report', TOKEN, r);
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: string }).error).toMatch(/reporter config/);
      // The operator's DELETE still takes a token, and a wrong one is the refused credential of #602: one line for a retry.
      expect((await send('DELETE', '/sessions/nope', 'wrong-token')).status).toBe(401);
      expect((await send('DELETE', '/sessions/nope', 'wrong-token')).status).toBe(401); // a retry, folded into the line above
      expect((await send('DELETE', '/sessions/nope')).status).toBe(404);
      child.kill('SIGTERM');
      expect(await exited).toBe(0);
    } finally {
      child.kill('SIGKILL');
      fs.rmSync(dir, { recursive: true, force: true });
    }
    // Node's own warning about node:sqlite is not the server's output.
    const lines = out.split('\n').filter((l) => l && !l.startsWith('(node:') && !l.startsWith('(Use `node') && !/^(Podium HTTPS listening|podium: made a )/.test(l));
    expect(lines).toEqual([
      `Podium server listening on http://127.0.0.1:${port}`,
      `Podium fleet console: http://127.0.0.1:${port}/#/  (database ${db})`,
      `podium: refused POST /api/fleet/report from 127.0.0.1 over HTTP: ${REPORTER_NEEDS_CERTIFICATE}`,
      'podium: refused DELETE /api/fleet/sessions/:id from 127.0.0.1: wrong token',
      'Received SIGTERM, shutting down',
    ]);
  }, 30_000);
});
