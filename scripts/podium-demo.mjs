#!/usr/bin/env node
// A throwaway Podium server filled with invented data (#1614), for recording a demo video and for retaking the screenshots of the
// docs home page's carousel. It starts the built server on free loopback ports with a temporary database, makes the demo's people,
// writes their usage history (scripts/podium-seed-history.ts), seeds the live fleet (scripts/podium-demo-seed.mjs), then either keeps
// the sessions reporting until stopped or, with --shots, saves one picture of each of the eight views (scripts/page-shot.mjs) and exits.
// It takes no --url on purpose: it can only fill the server it started itself, never one somebody uses.
import { spawn as nodeSpawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { client } from './e2e-seed.mjs';
import { findChrome, run as shootPage } from './page-shot.mjs';
import { CHANNEL, ME, RENAMES, seedFleet, seedPeople } from './podium-demo-seed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HISTORY_DAYS = 60;
const BEAT_MS = 8000;

export const HELP = `Usage: node scripts/podium-demo.mjs [--shots <folder>] [--port <port>]

Starts a throwaway Podium server, fills it with invented people, sessions, chat, usage history and memories, prints how to sign in,
and keeps the sessions reporting (the figures creep up) until Ctrl-C. The server and its data are removed when it stops.
Needs the built server and UI: npm run build.

  --shots DIR   save a 1440 px picture of each of the eight views into DIR, then stop (needs Chrome or Chromium)
  --port PORT   the console's port (default: a free one)
  --chrome PATH Chrome's path, for --shots
  -h, --help    show this help

The views: ${'Fleet, Kanban board, Chat, Admin > Reporting > Usage, Admin > Memory projects, My usage, My memories, My reporters'}.
Sign in as ${ME} with the token it prints; open Admin with the name Admin and the secret it prints. Both are made for this run only.`;

export function parseArgs(argv) {
  const o = { shots: '', port: 0, chrome: '', help: false };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '-h' || k === '--help') return { ...o, help: true };
    if (!['--shots', '--port', '--chrome'].includes(k)) return { error: `unknown option ${k}` };
    const v = argv[++i];
    if (v === undefined || v.startsWith('--')) return { error: `${k} needs a value` };
    if (k === '--port') {
      o.port = /^\d+$/.test(v) ? Number(v) : 0;
      if (o.port < 1 || o.port > 65535) return { error: '--port must be a port number' };
    } else o[k.slice(2)] = v;
  }
  return o;
}

/** The server's environment: nothing of the caller's PODIUM_ settings, so the demo never opens a database or a folder of theirs. */
export function serverEnv(env, { port, tlsPort, dir, secret }) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith('PODIUM_')));
  return { ...clean, PORT: String(port), PODIUM_TLS_PORT: String(tlsPort), HOST: '127.0.0.1', PODIUM_TOKEN: secret, PODIUM_DB: path.join(dir, 'podium.sqlite'), PODIUM_DATA_DIR: dir };
}

/** Script a page runs before its picture: waits for `ready` to hold (and fails the picture if it never does, so an empty view is never saved). */
export function readyScript(ready, before = '') {
  return `(async () => {
    const until = async (f, what) => { for (let i = 0; i < 100; i++) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error('never showed: ' + what); };
    // Only the page's own content counts: the header names the person and the notices name the projects before any data has loaded.
    const page = () => document.querySelector('main')?.innerText ?? '';
    const has = (text) => page().toLowerCase().includes(text.toLowerCase());
    ${before}
    await until(() => ${ready}, ${JSON.stringify(ready)});
    // The notices of the seeding (a group joined, a request sent) pop up over the page: each is closed with its own X, as a person would.
    for (let i = 0; i < 40; i++) {
      const x = document.querySelector('.cnote button[aria-label^="Close"], .cnote button[aria-label^="Dismiss"]');
      if (!x) break;
      x.click();
      await new Promise((r) => setTimeout(r, 100));
    }
    await document.fonts.ready;
    return true;
  })()`;
}

/** The eight views of the carousel, in its order: the address, what to do on the page, and what must be on it. */
export const VIEWS = [
  {
    id: '1-fleet',
    hash: '#/',
    // Both side panes closed, so the wall holds more cards and the KPI tiles fit one row.
    before: `for (const side of ['left', 'right']) (await until(() => document.querySelector('button[aria-label="Collapse the ' + side + ' pane"]'), 'the ' + side + ' pane tab')).click();`,
    ready: "has('invoice-v2') && has('push-notifications') && has('checkout-flow')",
  },
  { id: '2-kanban', hash: '#/board', ready: "has('Porting the invoice endpoints') && has('Handling a declined card')" },
  {
    id: '3-chat',
    hash: '#/chat',
    before: `(await until(() => document.querySelector('[data-testid="chat-row-c:${CHANNEL.name}"] button.ch-row'), 'the channel')).click();`,
    ready: "has('Full suite passed on release/2.4') && has('Refund fix merged')",
  },
  {
    id: '4-admin-usage',
    hash: '#/admin',
    before: `(await until(() => [...document.querySelectorAll('nav[aria-label="Admin sections"] [role=group][aria-label="Reporting"] *')].find((e) => ['A', 'BUTTON'].includes(e.tagName) && e.textContent.trim() === 'Usage'), 'the Usage page')).click();`,
    ready: "/[1-9][0-9,]*\\s+sessions started/.test(page())",
  },
  { id: '5-admin-memory-projects', hash: '#/admin/projects', ready: "has('billing-api') && has('infra-notes') && has('web-portal')" },
  { id: '6-my-usage', hash: '#/me/usage', ready: "/[1-9][0-9,]*\\s+sessions started/.test(page())" },
  { id: '7-my-memories', hash: '#/me/memories', ready: "document.querySelector('[data-testid=overview-needs]') && has('billing-api')" },
  { id: '8-my-reporters', hash: '#/me/reporters', ready: "has('studio-mac') && has('ci-runner') && has('build-box')" },
];

export const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/**
 * Throws when something already listens on the console's port: the demo would otherwise find that server healthy and try to
 * unlock its Admin, while its own server failed to start.
 */
export function portFree(port) {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on('error', () => reject(new Error(`port ${port} is in use; give another with --port`)));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve()));
  });
}

/** The cookies a browser would hold after unlocking Admin and signing in as `person`. */
export async function browserCookies(origin, secret, person) {
  const cookies = [];
  for (const [url, header, body] of [
    ['/api/admin/unlock', 'X-Podium-Admin', { name: 'Admin', token: secret }],
    ['/api/fleet/respond/sign-in', 'X-Podium-Respond', { name: person.name, token: person.token }],
  ]) {
    const res = await fetch(new URL(url, origin), { method: 'POST', headers: { 'Content-Type': 'application/json', [header]: '1' }, body: JSON.stringify(body) });
    if (!res.ok) throw new Error(`${url}: ${res.status}`);
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0];
      const at = pair.indexOf('=');
      if (pair.slice(at + 1)) cookies.push({ name: pair.slice(0, at), value: pair.slice(at + 1), url: origin });
    }
  }
  return cookies;
}

export async function takeShots(origin, cookies, folder, chromePath, { shoot = shootPage, log = console.log } = {}) {
  mkdirSync(folder, { recursive: true });
  for (const v of VIEWS) {
    const out = path.resolve(folder, `${v.id}.png`);
    await shoot({ url: `${origin}/${v.hash}`, width: 1440, height: 900, wait: 1500, evalJs: readyScript(v.ready, v.before), out, cookies, viewportOnly: true }, chromePath);
    log(`shot ${out}`);
  }
}

/** Runs `file` with node and waits for it; its output is shown. */
export const step = (args, env, { spawn = nodeSpawn, root = ROOT } = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, env, stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${args.join(' ')} exited ${code}`))));
  });

/** What the run reaches outside itself, so a test can stand in for the built server, Chrome, the clock and the signals. */
const DEPS = {
  root: ROOT,
  spawn: nodeSpawn,
  exists: existsSync,
  findChrome,
  shoot: shootPage,
  client,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  every: (fn, ms) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
  onSignal: (sig, fn) => process.on(sig, fn),
  exit: (code) => process.exit(code),
  killAfterMs: 5000,
  log: console.log,
  error: console.error,
};

export async function main(o, deps = {}) {
  const { root, spawn, exists, findChrome: chromeAt, shoot, client: clientOf, sleep, every, onSignal, exit, killAfterMs, log: say, error } = { ...DEPS, ...deps };
  const serverJs = path.join(root, 'server', 'dist', 'index.js');
  if (!exists(serverJs) || !exists(path.join(root, 'frontend', 'dist', 'index.html'))) throw new Error('build first: npm run build');
  const chromePath = o.shots ? chromeAt(process.platform, exists, o.chrome) : '';
  if (o.shots && !chromePath) throw new Error('Chrome or Chromium was not found; give its path with --chrome');

  if (o.port) await portFree(o.port);
  const dir = mkdtempSync(path.join(tmpdir(), 'podium-demo-'));
  const port = o.port || (await freePort());
  const secret = randomBytes(24).toString('hex');
  const env = serverEnv(process.env, { port, tlsPort: await freePort(), dir, secret });
  const origin = `http://127.0.0.1:${port}`;
  let server;
  let stopBeating;
  let stopping;
  // Every caller waits for the one clean-up: a second Ctrl-C, or a failure it causes, must not exit before the data is removed.
  const stop = () => (stopping ??= cleanUp());
  const cleanUp = async () => {
    stopBeating?.();
    if (server && server.exitCode === null && server.signalCode === null) {
      const gone = new Promise((r) => server.once('exit', r));
      server.kill('SIGTERM');
      const kill = setTimeout(() => server.kill('SIGKILL'), killAfterMs);
      await gone;
      clearTimeout(kill);
    }
    rmSync(dir, { recursive: true, force: true });
  };
  for (const sig of ['SIGINT', 'SIGTERM']) onSignal(sig, () => void stop().finally(() => exit(0)));

  try {
    let output = '';
    server = spawn(process.execPath, [serverJs], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const keep = (chunk) => (output = (output + chunk).slice(-4000));
    server.stdout.on('data', keep);
    server.stderr.on('data', keep);
    for (let i = 0; ; i++) {
      if (server.exitCode !== null || i > 120) throw new Error(`the server did not start:\n${output}`);
      if (await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)) break;
      await sleep(250);
    }

    const admin = clientOf(origin);
    const { people, groups } = await seedPeople(admin, secret);
    const renames = Object.entries(RENAMES).flatMap(([from, to]) => ['--rename', `${from}=${to}`]);
    await step([path.join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(root, 'scripts', 'podium-seed-history.ts'), '--db', env.PODIUM_DB, '--days', String(HISTORY_DAYS), '--no-reporters', '--no-harness-findings', ...renames], process.env, { spawn, root });
    const fleet = await seedFleet({ origin, admin, people, groups });
    let beats = 0;
    stopBeating = every(() => void fleet.beat(++beats).catch((err) => error(`report failed: ${err.message}`)), BEAT_MS);

    if (o.shots) {
      // A few signs of life first, so the figures that need two reports (tokens a minute, the sparklines) are drawn.
      for (let i = 0; i < 6; i++) {
        await sleep(2000);
        await fleet.beat(++beats);
      }
      await takeShots(origin, await browserCookies(origin, secret, { name: ME, token: people[ME].token }), o.shots, chromePath, { shoot, log: say });
      await stop();
      return;
    }
    say(`\nConsole:      ${origin}/\nSign in as:   ${ME}\nTheir token:  ${people[ME].token}\nAdmin secret: ${secret}   (name: Admin)\n\nThe sessions report every ${BEAT_MS / 1000} seconds. Stop with Ctrl-C.`);
  } catch (err) {
    await stop();
    throw err;
  }
}

/** Runs the command line. Returns the exit code of a refusal or a failure, 0 for the help, and nothing once the demo has run or is running. */
export async function cli(argv, deps = {}) {
  const { log, error } = { ...DEPS, ...deps };
  const o = parseArgs(argv);
  if (o.error) {
    error(`podium-demo: ${o.error}\n\n${HELP}`);
    return 2;
  }
  if (o.help) {
    log(HELP);
    return 0;
  }
  try {
    await main(o, deps);
  } catch (err) {
    error(`podium-demo: ${String(err instanceof Error ? err.message : err)}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const code = await cli(process.argv.slice(2));
  if (code !== undefined) process.exit(code);
}
