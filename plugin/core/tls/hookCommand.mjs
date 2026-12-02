// The command a Claude Code settings hook runs to report a session that never loaded the mod (#686, DECISIONS 85, SPEC 5.10). It reads
// the hook's event from stdin, finds the person's reporter config file the way the reporter does, renews the certificate when it is due,
// and posts the event to the Podium server over mutual TLS. It is built on the reporter's own client (client.mjs), so the connection,
// the lock and the renewal are the ones the mod uses.
//
// It must never get in the session's way. It prints nothing on stdout (a hook's stdout can become context for the model), says what went
// wrong in one line on stderr (Claude Code shows that only in verbose mode or the transcript), keeps to a time budget, and always exits 0. It never prints a key, a certificate or a CA.
//
// `scripts/podium-hook.mjs` is this file and what it imports, bundled into one file by `scripts/build-podium-hook.mjs`, so a person can
// save one file and run it with `node`. A test fails when that file is not what the build produces.
import { readFile, readdir, access } from 'node:fs/promises';
import { createTlsClient } from './client.mjs';
import { findConfig, readEnv } from './findConfig.ts';

export const HOOK_PATH = '/api/fleet/hook';
/**
 * The whole command, renewal included, stays inside this. A synchronous hook (UserPromptSubmit, Stop) holds the person's turn while it
 * runs, and the curl hook this replaces gave up after 2 seconds. A renewal that does not finish in time is dropped and the event goes
 * with the old certificate, or is skipped.
 */
export const BUDGET_MS = 3000;
/** An event is a small JSON object; a larger input is not one. */
const MAX_EVENT_BYTES = 2 * 1024 * 1024;

const USAGE = `Usage: node podium-hook.mjs < event.json

A Claude Code settings hook command: posts the hook event on stdin to your Podium server over mutual TLS, as the person in your
reporter config file. Add it to the "command" of each hook in ~/.claude/settings.json, for example
  "command": "node /path/to/podium-hook.mjs"

It finds the config file the way the reporter does: PODIUM_REPORTER_CONFIG, then the context in PODIUM_REPORTER_CONTEXT or the current
one in ~/.podium/contexts.json, then the newest ~/.podium/reporter-config-*.pem. It renews the certificate when 30 days are left,
prints nothing on stdout, says what went wrong on stderr, and always exits 0 so a stopped server never blocks a session.
`;

/** A PEM block, or the start of one that was cut off. */
const PEM = /-----BEGIN [A-Z ]*-----[\s\S]*?(?:-----END [A-Z ]*-----|$)/g;
const scrub = (text) => String(text).replace(PEM, '[removed]');

/** A config source over node:fs and the environment values `env` holds. */
function nodeSource(env, home) {
  const values = { ...env, HOME: env.HOME || home };
  return {
    env: { get: async (name) => values[name] },
    fs: {
      read: (p) => readFile(p, 'utf8'),
      list: async (p = '.') => (await readdir(p, { withFileTypes: true })).map((d) => ({ name: d.name, kind: d.isFile() ? 'file' : d.isDirectory() ? 'dir' : 'other' })),
      exists: (p) => access(p).then(() => true, () => false),
    },
  };
}

const withoutTrailingSlashes = (url) => {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47) end--;
  return url.slice(0, end);
};

/**
 * Posts `body` (the hook's event) to the server named in the person's reporter config. Always resolves 0. `err(text)` hears what went
 * wrong, one line each; `createClient` is for tests.
 */
export async function runHook({ body, env = process.env, home = '', err = () => {}, createClient = createTlsClient, budgetMs = BUDGET_MS }) {
  const say = (text) => err(`podium-hook: ${scrub(text)}\n`);
  const describe = (e) => `${e?.code ? `${e.code}: ` : ''}${e?.message ?? e}`;
  let client = null;
  const post = async () => {
    const source = nodeSource(env, home);
    const found = await findConfig(source, await readEnv(source), null);
    if (found.contextProblem) say(found.contextProblem.text);
    if (found.problem) return say(found.problem.text);
    if (!found.found) return say(found.homeNote ?? 'no reporter config file found. Ask an Admin for one, or set PODIUM_REPORTER_CONFIG to its path.');
    client = createClient({ configPath: found.found.path, serverUrl: withoutTrailingSlashes(found.found.headers.server), log: say, env });
    // A certificate with 30 days or fewer left is renewed first, so this event goes with the new one.
    client.start();
    await client.settled();
    const res = await client.request('POST', HOOK_PATH, { headers: { 'content-type': 'application/json' }, body });
    if (!res.ok) say(`the server answered ${res.status}`);
  };
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => {
      say(`gave up after ${Math.round(budgetMs / 1000) || 1} seconds; the event was not delivered`);
      resolve();
    }, budgetMs);
  });
  try {
    await Promise.race([post().catch((e) => say(describe(e))), limit]);
  } finally {
    clearTimeout(timer);
    try {
      client?.stop();
    } catch {
      // nothing to stop
    }
  }
  return 0;
}

/** The text of `stdin`, or null when it is larger than an event can be. */
async function readEvent(stdin) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > MAX_EVENT_BYTES) return null;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** What `node podium-hook.mjs` does. Returns the exit code, which is always 0. */
export async function main({ argv = [], stdin = process.stdin, env = process.env, home = env.HOME || env.USERPROFILE || '', out = (t) => process.stdout.write(t), err = (t) => process.stderr.write(t) } = {}) {
  if (argv.includes('-h') || argv.includes('--help')) {
    out(USAGE);
    return 0;
  }
  if (stdin.isTTY) {
    err(USAGE);
    return 0;
  }
  const body = await readEvent(stdin);
  if (body === null) {
    err('podium-hook: the event is too large to be a hook event; nothing was sent\n');
    return 0;
  }
  if (!body.trim()) {
    err('podium-hook: no event on stdin; nothing was sent\n');
    return 0;
  }
  return runHook({ body, env, home, err });
}
