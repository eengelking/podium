#!/usr/bin/env node
// The options a test session of podium-reporter runs with, set in full, and a check of what the server saw (#931).
//
// A script that starts a Claude Code session with `--plugin-dir` writes a `--settings` file with `pluginConfigs`. An option it
// leaves out falls through to the person's own ~/.claude/settings.json, so a test would depend on their setup. `options` writes
// every option the mod has (from plugin.json, so a new option is never missed), and `check` compares what the server was told.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HELP = `Usage: node scripts/podium-session-options.mjs options [key=value ...]
       node scripts/podium-session-options.mjs check --url <server> --expect '<options json>' [--secret <admin secret>]

options  prints a JSON object holding EVERY option of the Claude Code mod (plugin/claudecode/.claude-plugin/plugin.json) at its
         default, with each key=value given overriding it (true and false are booleans, a number is a number). Put it under
         pluginConfigs["podium-reporter"].options in the --settings file of a session started with --plugin-dir. The key is
         "podium-reporter" for a --plugin-dir load and "podium-reporter@eengelking-marketplace" for the installed copy.
check    reads /api/fleet/state and fails (exit 1) when a live session shows one of activityFeed, activityOutput,
         backgroundOutput, fileDiff, fileDiffPreload or respond.level different from the --expect object. Those are the options the
         server is told per session; peers, sessionRecording, fullPrompts and explainFailures are not on the wall's state, so a
         script sets them explicitly and the session's own /podium status shows peers. --secret signs in as the Admin when the
         state needs it. Needs at least one session to have reported.`;

const OBSERVED = ['activityFeed', 'activityOutput', 'backgroundOutput', 'fileDiff', 'fileDiffPreload'];

/** The value of one `key=value` argument: true and false become booleans, a number a number, anything else stays text. */
export function parseValue(v) {
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
}

/** Every option of the mod at its default, with the overrides (`key=value` words) applied. An unknown key is an error. */
export function buildOptions(manifest, overrides) {
  const defs = manifest.options ?? manifest.userConfig ?? {};
  const out = Object.fromEntries(Object.entries(defs).map(([k, v]) => [k, v.default]));
  for (const word of overrides) {
    const i = word.indexOf('=');
    const key = word.slice(0, i);
    if (i < 1 || !(key in out)) throw new Error(`not an option of the mod: ${word}`);
    out[key] = parseValue(word.slice(i + 1));
  }
  return out;
}

/** The Claude Code sessions in a /api/fleet/state body: the objects that carry the per-session option fields. An OpenCode window is set by environment variables, not by this settings file, so it is not compared. */
export function sessionsOf(state) {
  const list = Array.isArray(state?.sessions) ? state.sessions : [];
  return list.filter((s) => s && typeof s === 'object' && 'activityFeed' in s && (s.harness === undefined || s.harness === 'claude-code'));
}

/** One line per session option that differs from the expected one; empty when every session agrees. A null (not told yet) is skipped. */
export function mismatches(sessions, expected) {
  const out = [];
  // The reporter sends fileDiffPreload as fileDiff AND the preload option (plugin/claudecode/hooks/report.ts), so that is what a session shows.
  const want = { ...expected, fileDiffPreload: expected.fileDiff === true && expected.fileDiffPreload !== false };
  for (const s of sessions) {
    for (const k of OBSERVED) {
      if (s[k] !== null && s[k] !== undefined && k in want && s[k] !== want[k]) out.push(`${s.name ?? s.id}: ${k} is ${s[k]}, the script set ${want[k]}`);
    }
    const level = s.respond?.level;
    if (level !== undefined && 'respond' in expected && level !== expected.respond) out.push(`${s.name ?? s.id}: respond is ${level}, the script set ${expected.respond}`);
  }
  return out;
}

export async function check(args) {
  const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
  const url = flag('--url');
  const expect = flag('--expect');
  if (!url || !expect) throw new Error('check needs --url and --expect');
  const expected = JSON.parse(expect);
  const headers = {};
  const secret = flag('--secret');
  if (secret) {
    const r = await fetch(`${url}/api/admin/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Podium-Admin': '1', Origin: url }, body: JSON.stringify({ name: 'Admin', token: secret }) });
    if (!r.ok) throw new Error(`the Admin unlock was refused (${r.status}): is the secret file current?`);
    const cookie = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    if (cookie) headers.Cookie = cookie;
  }
  const res = await fetch(`${url}/api/fleet/state`, { headers });
  if (!res.ok) throw new Error(`/api/fleet/state answered ${res.status}`);
  const sessions = sessionsOf(await res.json());
  if (sessions.length === 0) throw new Error('no session has reported yet: nothing to check');
  const bad = mismatches(sessions, expected);
  if (bad.length) {
    console.error(`OPTIONS CHECK FAILED: a session runs with an option the script did not set:\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`options check passed for ${sessions.length} session(s)`);
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === 'options') {
    const manifest = JSON.parse(readFileSync(new URL('../plugin/claudecode/.claude-plugin/plugin.json', import.meta.url), 'utf8'));
    console.log(JSON.stringify(buildOptions(manifest, rest)));
  } else if (cmd === 'check') {
    await check(rest);
  } else {
    console.log(HELP);
    process.exit(cmd === '--help' || cmd === '-h' ? 0 : 1);
  }
}

// Compared as paths, not as URL text: a checkout path with a space or a link would otherwise make this false, and the script would do nothing and exit 0.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
