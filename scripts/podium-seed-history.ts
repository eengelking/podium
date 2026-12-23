#!/usr/bin/env -S npx tsx
// Seeds about 45 days of daily rollups into a throwaway Podium database, so a person running the simulator can look at
// Admin > Reporting, the Spend projection and the long-period reports (#484, #483) without waiting for weeks of history.
//
// It writes the same rows the server's hourly retention writes (usage_daily, sessions_daily, failures_daily, fleet_daily, and the
// tool counts of #720: tools_daily, tool_sessions_daily, harness_versions_daily, what each tool did (#721): tool_stats_daily, and the session time, agents, people and hours
// of #722: session_time_daily, agents_daily, person_sessions_daily, hour_peaks_daily, the answers sent from Podium (#725: answers_daily, from part way through, as a database upgraded
// then would hold them), and what sessions cost and how they ended (#723): cost_daily, tool_cost_daily,
// for Claude Code and OpenCode),
// plus a few people, groups, reporters and Admin log entries, through the server's own migrations. Every random choice
// comes from a seeded generator, so one seed and one "today" always give the same rows.
//
// It only writes to a database passed with --db. It refuses the server's real database (the default one, $PODIUM_DB, the
// one in podiumctl's config, or anything in their folders): seed history belongs in a file you can throw away.
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/src/storage/sqlite/db.ts';
import { PeopleStore } from '../server/src/storage/sqlite/people.ts';
import { Pricing } from '../server/src/fleet/pricing.ts';
import { addDays, localDay } from '../server/src/fleet/rollups.ts';
import { timeBucket } from '../plugin/core/protocol.ts';
import { Rng } from './podium-sim.ts';

const HELP = `podium-seed-history: write about 45 days of Admin > Reporting history into a throwaway Podium database.

Usage: npx tsx scripts/podium-seed-history.ts --db <throwaway.db> [options]

Options:
  --db PATH     The SQLite file to write (required; made and migrated if it is not there). It must not be the
                server's real database: the default data/podium.sqlite, $PODIUM_DB, the one in podiumctl's
                config (~/.podium) and anything in those folders are refused.
  --days N      Days of history to write, ending yesterday (default 45, 14 to 395)
  --seed N      Random seed; the same seed gives the same rows (default 1)
  --rename A=B  Write B where the seed has the person or project A (repeatable)
  --no-reporters  Add no reporters, so a person's My reporters shows only what really reports
  --no-harness-findings  Let the newest harness versions send everything, so the header warns of nothing
  --today DAY   Treat DAY (YYYY-MM-DD) as today, for a repeatable run (default: today)
  -h, --help    Show this help

What it writes: people Ed, Priya, Marcus, Tomoko, Sam and Lena in groups backend and platform (Sam was active on only 2 days,
so his projection says "Not enough history"; Lena never reported), one model with no price (its cost is null), failures
across classes and tools, a few agent-heavy days, a spread of reporter and engine versions, and Admin log entries.
Then run the server on that file, for example:
  PODIUM_DB=<throwaway.db> PORT=4391 npm run dev -w server
and the simulator against it: npm run podium:sim -- --open --url http://127.0.0.1:4391`;

export interface SeedOptions {
  days: number;
  seed: number;
  /** `YYYY-MM-DD` of today; history ends the day before. */
  today: string;
  /** Names written in place of the seed's own, for people and projects (the demo of #1614 signs in as another name). */
  rename?: Readonly<Record<string, string>>;
  /** False leaves the reporters table alone, so My reporters shows only what reports for real. */
  reporters?: boolean;
  /** False has every harness version send everything, so no harness-update warning shows. */
  harnessFindings?: boolean;
}

export interface SeedResult {
  days: number;
  usage: number;
  sessions: number;
  failures: number;
  people: number;
  adminLog: number;
}

const GROUPS = { backend: ['Priya', 'Marcus', 'Ed'], platform: ['Tomoko', 'Sam'] } as const;
const PEOPLE = ['Ed', 'Priya', 'Marcus', 'Tomoko', 'Sam', 'Lena'] as const;
/** Who works how much: the chance of a session slot on a weekday. Sam is handled apart, Lena never reports. */
const PACE: Record<string, number> = { Ed: 0.9, Priya: 0.8, Marcus: 0.6, Tomoko: 0.45 };
const MODELS = [
  { name: 'claude-opus-5-5', weight: 4 },
  { name: 'claude-sonnet-5-5', weight: 4 },
  { name: 'claude-haiku-4-5', weight: 2 },
  { name: 'local-llama-3', weight: 1 }, // a model nobody priced: its cost stays out
] as const;
const PROJECTS = ['claude-dashboard', 'billing-api', 'infra-notes', 'mobile-app'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PLANS = ['TaskCreate', 'TodoWrite', 'podium_plan', 'none'];
const OUTCOMES = ['completed', 'completed', 'completed', 'interrupted', 'error', 'cleared'];
const FAILURES: { cls: string; tool: string }[] = [
  { cls: 'Tool error', tool: 'Bash' },
  { cls: 'Tool error', tool: 'Edit' },
  { cls: 'Blocked by permission', tool: 'Bash' },
  { cls: 'Blocked by permission', tool: 'WebFetch' },
  { cls: 'Model API error', tool: '' },
  { cls: 'Context window exhausted', tool: '' },
  { cls: 'Aborted', tool: 'Task' },
];
/** The reporter version a day runs, as people upgrade: [first day offset from the start as a share of the span, version]. */
const REPORTER_RELEASES: [number, string][] = [[0, '1.1.0'], [0.35, '1.2.0'], [0.7, '1.2.2']];
const ENGINE_VERSIONS = ['2.1.288', '2.1.296', '2.1.301'];
const OPENCODE_VERSIONS = ['1.3.9', '1.4.2'];
/** The tools a seeded session calls, and how often (a share of its calls); an MCP server's tools carry `mcp__server__tool`. */
/** For the tool counts of #721: how often a tool fails and asks first, and how long it takes (a usual length in milliseconds and how wide the spread is). */
const TOOL_BEHAVIOUR: Record<string, { fail: number; ask: number; median: number; spread: number }> = {
  Bash: { fail: 0.036, ask: 0.108, median: 1800, spread: 1.6 },
  Edit: { fail: 0.016, ask: 0.08, median: 60, spread: 1.1 },
  Write: { fail: 0.006, ask: 0.095, median: 50, spread: 1.1 },
  Read: { fail: 0.004, ask: 0, median: 40, spread: 1 },
  Grep: { fail: 0.004, ask: 0, median: 120, spread: 1.2 },
  Agent: { fail: 0.008, ask: 0, median: 38_000, spread: 1.4 },
  mcp__github__search_code: { fail: 0.011, ask: 0.03, median: 900, spread: 0.9 },
  mcp__github__get_file: { fail: 0.018, ask: 0.03, median: 800, spread: 0.9 },
  mcp__playwright__navigate: { fail: 0.034, ask: 0.07, median: 1100, spread: 1.2 },
  mcp__playwright__click: { fail: 0.038, ask: 0.07, median: 700, spread: 1.2 },
  default: { fail: 0.008, ask: 0.01, median: 300, spread: 1.2 },
};
const TOOLS: [string, number][] = [['Bash', 25], ['Read', 21], ['Edit', 16], ['Grep', 10], ['Write', 5], ['Agent', 3], ['mcp__github__search_code', 6], ['mcp__github__get_file', 3], ['mcp__playwright__navigate', 3], ['mcp__playwright__click', 2], ['WebFetch', 2], ['TodoWrite', 4]];

/** The agent types a seeded session launches, and how often. OpenCode names its own. */
const AGENT_TYPES: Record<string, [string, number][]> = {
  'claude-code': [['general-purpose', 46], ['Explore', 34], ['Plan', 10], ['code-reviewer', 6], ['statusline-setup', 4]],
  opencode: [['general', 60], ['explore', 30], ['build', 10]],
};
/** How busy each hour of the day is, as a share of the day's busiest (hours 0 to 23), so the seeded peaks rise at mid-morning and after lunch. */
const HOUR_CURVE = [0, 0, 0, 0, 0, 0.1, 0.2, 0.45, 0.8, 0.95, 1, 0.9, 0.55, 0.8, 1, 0.85, 0.7, 0.5, 0.3, 0.2, 0.2, 0.1, 0.1, 0];
/** From this share of the span on, the seeded sessions have their waiting recorded: it is kept only from the upgrade, so the first part has none. */
const WAIT_FROM = 0.4;

/** Paths the server's real database could live at: seeding any of them is refused. */
export function protectedFolders(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): { files: string[]; folders: string[] } {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const podiumHome = env.PODIUMCTL_HOME || path.join(home, '.podium');
  const files = [path.join(repo, 'data', 'podium.sqlite'), path.join(podiumHome, 'data', 'podium.sqlite')];
  if (env.PODIUM_DB) files.push(path.resolve(env.PODIUM_DB));
  try {
    const line = readFileSync(path.join(podiumHome, 'config.env'), 'utf8').split('\n').find((l) => l.startsWith('PODIUM_DB='));
    if (line) files.push(path.resolve(line.slice('PODIUM_DB='.length).trim().replace(/^["']|["']$/g, '')));
  } catch {
    // no podiumctl config: nothing more to protect
  }
  return { files, folders: [path.join(repo, 'data'), podiumHome] };
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    // the file is not there yet: resolve its folder instead, so a link in the way is still followed
    try {
      return path.join(realpathSync(path.dirname(p)), path.basename(p));
    } catch {
      return p;
    }
  }
};

/** Why `db` may not be seeded, or null when it is a file of its own to write. */
export function refusal(db: string | undefined, env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string | null {
  if (!db) return 'give the throwaway database with --db PATH: it never seeds a database it was not told to';
  if (db === ':memory:') return 'a memory database would be gone at once; give a file with --db PATH';
  const target = real(path.resolve(db));
  const base = target.replace(/-(wal|shm)$/, '');
  const { files, folders } = protectedFolders(env, home);
  if (files.some((f) => real(f) === base)) return `${db} is the server's real database; seed a throwaway file instead`;
  if (folders.some((d) => base.startsWith(`${real(d)}${path.sep}`))) return `${db} is in the folder of the server's real data (${folders.find((d) => base.startsWith(`${real(d)}${path.sep}`))}); seed a file somewhere else`;
  if (existsSync(target) && statSync(target).isDirectory()) return `${db} is a folder; give a file`;
  return null;
}

const isWeekend = (day: string): boolean => {
  const dow = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))).getDay();
  return dow === 0 || dow === 6;
};

interface Cost { sessions: number; agents: number; cost: number; unpriced: number; tokIn: number; tokOut: number; tokCr: number; tokCw: number }

/** Writes the history into an open database through the server's own tables and returns what it wrote. */
export function seedHistory(file: string, opt: SeedOptions): SeedResult {
  const rng = new Rng(opt.seed);
  const db = openDb(file);
  const people = new PeopleStore(db);
  const pricing = new Pricing({});
  const SRC = 'seed-history';
  const as = (name: string): string => opt.rename?.[name] ?? name;
  const first = addDays(opt.today, -opt.days);
  const dayList = Array.from({ length: opt.days }, (_, i) => addDays(first, i));
  const startMs = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 9).getTime();

  db.exec('BEGIN');
  try {
    // People and groups, made the way Admin makes them, only when they are not there yet.
    const groupIds = new Map<string, number>();
    for (const g of Object.keys(GROUPS)) {
      const have = people.allGroups().find((x) => x.name === g);
      groupIds.set(g, have ? have.id : people.createGroup(g, startMs(first)).id);
    }
    const groupOf = (name: string): string => Object.entries(GROUPS).find(([, m]) => (m as readonly string[]).includes(name))?.[0] ?? '';
    for (const name of PEOPLE) {
      const exists = db.prepare('SELECT 1 AS x FROM people WHERE name_lower = ?').get(as(name).toLowerCase());
      if (!exists) people.createPerson(as(name), groupIds.get(groupOf(name)) ?? null, startMs(first));
    }

    // A person's own figures (My usage) are found by their id, not their name (#1284).
    const ids = new Map(PEOPLE.map((name) => [name as string, people.findByName(as(name))!.id]));
    const idOf = (name: string): number => ids.get(name)!;

    for (const t of ['usage_daily', 'sessions_daily', 'failures_daily', 'fleet_daily', 'tools_daily', 'tool_sessions_daily', 'harness_versions_daily', 'tool_stats_daily', 'session_time_daily', 'agents_daily', 'person_sessions_daily', 'hour_peaks_daily', 'cost_daily', 'tool_cost_daily', 'feature_versions_daily', 'skills_daily', 'person_places_daily', 'answers_daily']) db.prepare(`DELETE FROM ${t} WHERE day >= ? AND day <= ?`).run(first, addDays(opt.today, -1));
    const putUsage = db.prepare('INSERT INTO usage_daily (day, owner, group_name, model, project, sessions, agents, cost_usd, unpriced_sessions, tok_in, tok_out, tok_cr, tok_cw, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const putSessions = db.prepare('INSERT INTO sessions_daily (day, outcome, model, effort, plan, sessions, duration_s, max_duration_s, agents, blowouts, max_context_pct) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const putFailure = db.prepare('INSERT INTO failures_daily (day, owner, class, tool, count, owner_id) VALUES (?, ?, ?, ?, ?, ?)');
    const putTool = db.prepare('INSERT INTO tools_daily (day, harness, tool, calls) VALUES (?, ?, ?, ?)');
    const putSize = db.prepare('INSERT INTO tool_sessions_daily (day, harness, bucket, sessions) VALUES (?, ?, ?, ?)');
    const putStat = db.prepare('INSERT INTO tool_stats_daily (day, harness, tool, failed, asked, allowed, denied, podium, times_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const putHarnessVersion = db.prepare('INSERT INTO harness_versions_daily (day, harness, version, reporters) VALUES (?, ?, ?, ?)');
    const putTime = db.prepare('INSERT INTO session_time_daily (day, harness, sessions, duration_s, max_duration_s, tracked_sessions, tracked_s, permission_s, permission_n, question_s, question_n, plan_s, plan_n) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const putAgent = db.prepare('INSERT INTO agents_daily (day, harness, type, depth, agents) VALUES (?, ?, ?, ?, ?)');
    const putPerson = db.prepare('INSERT INTO person_sessions_daily (day, owner, group_name, harness, sessions, owner_id) VALUES (?, ?, ?, ?, ?, ?)');
    const putCost = db.prepare('INSERT INTO cost_daily (day, harness, model, effort, sessions, priced_sessions, calls, priced_calls, cost_usd, call_cost_usd, tok_in, tok_out, tok_cr, tok_cw, ended_low, ended_mid, ended_high, ended_unknown, compacted, cleared) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const putToolCost = db.prepare('INSERT INTO tool_cost_daily (day, harness, tool, sessions, priced_sessions, cost_usd, calls) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const putHour = db.prepare('INSERT INTO hour_peaks_daily (day, harness, hour, peak) VALUES (?, ?, ?, ?)');
    const putFeature = db.prepare('INSERT INTO feature_versions_daily (day, harness, version, feature, sessions) VALUES (?, ?, ?, ?, ?)');
    const putSkill = db.prepare('INSERT INTO skills_daily (day, owner, harness, skill, sessions, owner_id) VALUES (?, ?, ?, ?, ?, ?)');
    const putPlace = db.prepare('INSERT INTO person_places_daily (day, owner, group_name, harness, project, branch, sessions, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    // The tool counts draw from their own stream, so adding them moved none of the rows seeded before them. So do the session times (#722).
    const toolRng = new Rng(opt.seed + 720);
    // What each tool did (#721) draws from a stream of its own too, so it moved none of the rows seeded before it.
    const statRng = new Rng(opt.seed + 721);
    const timeRng = new Rng(opt.seed + 722);
    const putAnswer = db.prepare('INSERT INTO answers_daily (day, harness, kind, bucket, count) VALUES (?, ?, ?, ?, ?)');
    // The answers sent from Podium (#725) draw from a stream of their own, and begin 60% of the way in, so the first weeks show a dash.
    const answerRng = new Rng(opt.seed + 725);
    const answersFrom = addDays(opt.today, -Math.round(opt.days * 0.6));
    const putFleet = db.prepare('INSERT INTO fleet_daily (day, active_people, active_reporters, sessions_started, peak_live_sessions, reporter_versions_json, engine_versions_json) VALUES (?, ?, ?, ?, ?, ?, ?)');

    // Two agent-heavy days, and the two days Sam works (both in the last two weeks, so the projection's window sees 2 of 14).
    const heavy = new Set([addDays(opt.today, -Math.round(opt.days * 0.6)), addDays(opt.today, -Math.round(opt.days * 0.25))]);
    const samDays = new Set([addDays(opt.today, -4), addDays(opt.today, -9)]);
    const counts = { usage: 0, sessions: 0, failures: 0 };
    const lastSeen = new Map<string, number>();

    dayList.forEach((day, di) => {
      const usage = new Map<string, Cost & { owner: string; model: string; project: string }>();
      const sess = new Map<string, { outcome: string; model: string; effort: string; plan: string; sessions: number; dur: number; maxDur: number; agents: number; blow: number; ctx: number }>();
      const fail = new Map<string, { owner: string; cls: string; tool: string; n: number }>();
      const active = new Set<string>();
      const toolCalls = new Map<string, number>();
      // What sessions cost and how they ended, by harness, model and effort, and by the tools they called (#723).
      interface CostAcc { harness: string; model: string; effort: string; sessions: number; priced: number; calls: number; pricedCalls: number; usd: number; tokIn: number; tokOut: number; tokCr: number; tokCw: number; low: number; mid: number; high: number; unknown: number; compacted: number; cleared: number }
      const costRows = new Map<string, CostAcc>();
      const toolCostRows = new Map<string, { harness: string; tool: string; sessions: number; priced: number; usd: number; calls: number }>();
      const costRng = new Rng(opt.seed + 723);
      const sizes = new Map<string, number>();
      interface Time { sessions: number; dur: number; maxDur: number; tracked: number; trackedS: number; perm: number; permN: number; ask: number; askN: number; plan: number; planN: number }
      const times = new Map<string, Time>();
      const agentRows = new Map<string, number>();
      const personRows = new Map<string, { owner: string; harness: string; n: number }>();
      let started = 0;
      const weekend = isWeekend(day);
      for (const owner of PEOPLE) {
        const works = owner === 'Sam' ? samDays.has(day) : owner === 'Lena' ? false : rng.next() < (PACE[owner] ?? 0.5) * (weekend ? 0.2 : 1);
        if (!works) continue;
        active.add(owner);
        const n = owner === 'Sam' ? 2 : 1 + Math.floor(rng.next() * 4);
        for (let i = 0; i < n; i++) {
          started += 1;
          const pick = rng.next() * MODELS.reduce((s, m) => s + m.weight, 0);
          let acc = 0;
          const model = (MODELS.find((m) => (acc += m.weight) > pick) ?? MODELS[0]).name;
          const project = PROJECTS[Math.floor(rng.next() * PROJECTS.length)]!;
          const agents = heavy.has(day) ? 8 + Math.floor(rng.next() * 8) : Math.floor(rng.next() * 4);
          const tokIn = Math.round((40_000 + rng.next() * 400_000) * (1 + agents / 4));
          const tokOut = Math.round(tokIn * (0.04 + rng.next() * 0.08));
          const tokCr = Math.round(tokIn * (2 + rng.next() * 6));
          const tokCw = Math.round(tokIn * 0.3);
          const usd = pricing.costOf([{ model, tier: 'std', tokens: { input: tokIn, output: tokOut, cacheRead: tokCr, cacheWrite: tokCw, cacheWrite1h: 0 } }]);
          const uk = `${owner}\u0000${model}\u0000${project}`;
          const u = usage.get(uk) ?? { owner, model, project, sessions: 0, agents: 0, cost: 0, unpriced: 0, tokIn: 0, tokOut: 0, tokCr: 0, tokCw: 0 };
          u.sessions += 1;
          u.agents += agents;
          if (usd === null) u.unpriced += 1;
          else u.cost += usd;
          u.tokIn += tokIn;
          u.tokOut += tokOut;
          u.tokCr += tokCr;
          u.tokCw += tokCw;
          usage.set(uk, u);

          const outcome = OUTCOMES[Math.floor(rng.next() * OUTCOMES.length)]!;
          const effort = EFFORTS[Math.floor(rng.next() * EFFORTS.length)]!;
          const plan = PLANS[Math.floor(rng.next() * PLANS.length)]!;
          const dur = Math.round(300 + rng.next() * 5400 * (1 + agents / 6));
          const blow = rng.next() < 0.12 ? 1 : 0;
          const ctx = Math.round((35 + rng.next() * 60) * 10) / 10;
          const sk = `${outcome}\u0000${model}\u0000${effort}\u0000${plan}`;
          const s = sess.get(sk) ?? { outcome, model, effort, plan, sessions: 0, dur: 0, maxDur: 0, agents: 0, blow: 0, ctx: 0 };
          s.sessions += 1;
          s.dur += dur;
          s.maxDur = Math.max(s.maxDur, dur);
          s.agents += agents;
          s.blow += blow;
          s.ctx = Math.max(s.ctx, ctx);
          sess.set(sk, s);

          // One in four sessions runs under OpenCode. Calls grow with the agents and the length of the session.
          const harness = toolRng.next() < 0.25 ? 'opencode' : 'claude-code';
          const calls = Math.round((5 + toolRng.next() * 90) * (1 + agents / 3) * (toolRng.next() < 0.08 ? 4 : 1));
          const weightTotal = TOOLS.reduce((s, [, w]) => s + w, 0);
          const mine = new Map<string, number>();
          for (let c = 0; c < calls; c++) {
            let at = toolRng.next() * weightTotal;
            const [tool] = TOOLS.find(([, w]) => (at -= w) < 0) ?? TOOLS[0]!;
            // OpenCode has no Agent tool here, and no Playwright server
            const name = harness === 'opencode' && (tool === 'Agent' || tool.startsWith('mcp__playwright')) ? 'Bash' : tool;
            toolCalls.set(`${harness}\u0000${name}`, (toolCalls.get(`${harness}\u0000${name}`) ?? 0) + 1);
            mine.set(name, (mine.get(name) ?? 0) + 1);
          }
          const bucket = calls <= 100 ? calls : calls <= 1000 ? Math.ceil(calls / 10) * 10 : Math.ceil(calls / 100) * 100;
          sizes.set(`${harness}\u0000${bucket}`, (sizes.get(`${harness}\u0000${bucket}`) ?? 0) + 1);

          // What it cost and how it ended (#723). One in six was compacted on its own, one in twenty continued after /clear, and OpenCode reports no effort.
          const ck = `${harness}\u0000${model}\u0000${harness === 'opencode' ? '' : effort}`;
          const c = costRows.get(ck) ?? { harness, model, effort: harness === 'opencode' ? '' : effort, sessions: 0, priced: 0, calls: 0, pricedCalls: 0, usd: 0, tokIn: 0, tokOut: 0, tokCr: 0, tokCw: 0, low: 0, mid: 0, high: 0, unknown: 0, compacted: 0, cleared: 0 };
          c.sessions += 1;
          c.calls += calls;
          if (usd !== null) {
            c.priced += 1;
            c.pricedCalls += calls;
            c.usd += usd;
          }
          c.tokIn += tokIn;
          c.tokOut += tokOut;
          c.tokCr += tokCr;
          c.tokCw += tokCw;
          if (ctx < 50) c.low += 1;
          else if (ctx <= 80) c.mid += 1;
          else c.high += 1;
          if (ctx > 80 && costRng.next() < 0.5) c.compacted += 1;
          else if (costRng.next() < 1 / 12) c.compacted += 1;
          if (costRng.next() < 0.05) c.cleared += 1;
          costRows.set(ck, c);
          for (const [tool, n] of mine) {
            const tk = `${harness}\u0000${tool}`;
            const t = toolCostRows.get(tk) ?? { harness, tool, sessions: 0, priced: 0, usd: 0, calls: 0 };
            t.sessions += 1;
            t.calls += n;
            if (usd !== null) {
              t.priced += 1;
              t.usd += usd;
            }
            toolCostRows.set(tk, t);
          }

          // How long it ran and waited on a person (recorded only from the upgrade), the agents it launched and how deep, and who ran it (#722).
          const t = times.get(harness) ?? { sessions: 0, dur: 0, maxDur: 0, tracked: 0, trackedS: 0, perm: 0, permN: 0, ask: 0, askN: 0, plan: 0, planN: 0 };
          t.sessions += 1;
          t.dur += dur;
          t.maxDur = Math.max(t.maxDur, dur);
          if (di / Math.max(1, dayList.length - 1) >= WAIT_FROM) {
            const wait = Math.round(dur * (0.08 + timeRng.next() * 0.3));
            const perm = Math.round(wait * 0.56);
            const ask = Math.round(wait * 0.34);
            t.tracked += 1;
            t.trackedS += dur;
            t.perm += perm;
            t.permN += Math.max(1, Math.round(perm / 175));
            t.ask += ask;
            t.askN += ask > 0 ? Math.max(1, Math.round(ask / 360)) : 0;
            t.plan += wait - perm - ask;
            t.planN += wait - perm - ask > 0 ? 1 : 0;
          }
          times.set(harness, t);
          const kinds = AGENT_TYPES[harness]!;
          const kindTotal = kinds.reduce((sum, [, w]) => sum + w, 0);
          for (let a = 0; a < agents; a++) {
            let r = timeRng.next() * kindTotal;
            const [type] = kinds.find(([, w]) => (r -= w) < 0) ?? kinds[0]!;
            const d = timeRng.next();
            const depth = d < 0.93 ? 1 : d < 0.99 ? 2 : 3 + (timeRng.next() < 0.2 ? 1 : 0);
            const ak = `${harness}\u0000${type}\u0000${depth}`;
            agentRows.set(ak, (agentRows.get(ak) ?? 0) + 1);
          }
          const pk = `${owner}\u0000${harness}`;
          const pr = personRows.get(pk) ?? { owner, harness, n: 0 };
          pr.n += 1;
          personRows.set(pk, pr);

          if (outcome === 'error' || rng.next() < 0.1) {
            const f = FAILURES[Math.floor(rng.next() * FAILURES.length)]!;
            const fk = `${owner}\u0000${f.cls}\u0000${f.tool}`;
            const row = fail.get(fk) ?? { owner, cls: f.cls, tool: f.tool, n: 0 };
            row.n += 1;
            fail.set(fk, row);
          }
        }
        lastSeen.set(owner, startMs(day) + 3_600_000);
      }
      for (const u of usage.values()) {
        putUsage.run(day, as(u.owner), groupOf(u.owner), u.model, as(u.project), u.sessions, u.agents, Math.round(u.cost * 1e6) / 1e6, u.unpriced, u.tokIn, u.tokOut, u.tokCr, u.tokCw, idOf(u.owner));
        counts.usage += 1;
      }
      for (const s of sess.values()) {
        putSessions.run(day, s.outcome, s.model, s.effort, s.plan, s.sessions, s.dur, s.maxDur, s.agents, s.blow, s.ctx);
        counts.sessions += 1;
      }
      for (const f of fail.values()) {
        putFailure.run(day, as(f.owner), f.cls, f.tool, f.n, idOf(f.owner));
        counts.failures += 1;
      }
      // Reporters: one per active person, plus Ed's second machine; versions move up as the span goes on.
      const share = di / Math.max(1, dayList.length - 1);
      const rv: Record<string, number> = {};
      const ev: Record<string, number> = {};
      const reporters = active.size + (active.has('Ed') ? 1 : 0);
      for (let r = 0; r < reporters; r++) {
        const ahead = share >= (REPORTER_RELEASES[2]![0] + (r % 3) * 0.05) ? 2 : share >= REPORTER_RELEASES[1]![0] + (r % 2) * 0.1 ? 1 : 0;
        const v = REPORTER_RELEASES[ahead]![1];
        rv[v] = (rv[v] ?? 0) + 1;
        const e = ENGINE_VERSIONS[Math.min(2, ahead + (r % 2))]!;
        ev[e] = (ev[e] ?? 0) + 1;
      }
      for (const [k, n] of toolCalls) {
        const [harness, tool] = k.split('\u0000') as [string, string];
        putTool.run(day, harness, tool, n);
      }
      for (const [k, n] of toolCalls) {
        const [harness, tool] = k.split('\u0000') as [string, string];
        const how = TOOL_BEHAVIOUR[tool] ?? TOOL_BEHAVIOUR.default!;
        const times = new Map<number, number>();
        let failed = 0;
        let asked = 0;
        let allowed = 0;
        let denied = 0;
        let podium = 0;
        for (let c = 0; c < n; c++) {
          if (statRng.next() < how.fail) failed += 1;
          if (statRng.next() < how.ask) {
            asked += 1;
            const answer = statRng.next();
            if (answer < 0.88) allowed += 1;
            else if (answer < 0.97) denied += 1;
            if (statRng.next() < 0.2) podium += 1;
          }
          // a length from a long-tailed spread around the tool's usual one
          const ms = how.median * Math.exp(how.spread * (statRng.next() + statRng.next() + statRng.next() - 1.5) * 1.6);
          const b = timeBucket(ms);
          times.set(b, (times.get(b) ?? 0) + 1);
        }
        const timesJson = JSON.stringify(Object.fromEntries([...times].sort((x, y) => x[0] - y[0]).map(([b, c]) => [String(b), c])));
        putStat.run(day, harness, tool, failed, asked, allowed, denied, Math.min(podium, allowed + denied), timesJson);
      }
      for (const [k, n] of sizes) {
        const [harness, bucket] = k.split('\u0000') as [string, string];
        putSize.run(day, harness, Number(bucket), n);
      }
      // Claude Code's versions are the engine versions above; one reporter in four runs OpenCode, which moves from 1.3.9 to 1.4.2 two thirds in.
      const hv = new Map<string, number>();
      for (const [v, n] of Object.entries(ev)) hv.set(`claude-code\u0000${v}`, n);
      const opencode = Math.min(reporters, Math.max(active.size > 0 ? 1 : 0, Math.round(reporters / 4)));
      if (opencode > 0) hv.set(`opencode\u0000${OPENCODE_VERSIONS[share >= 0.66 ? 1 : 0]}`, opencode);
      for (const [k, n] of hv) {
        const [harness, version] = k.split('\u0000') as [string, string];
        putHarnessVersion.run(day, harness, version, n);
      }
      // What each version of a harness sent (#724): the newest Claude Code engine no longer runs the tool.check hook, and the newest OpenCode stopped sending a tool, so Harness updates has something to say.
      for (const [k, n] of hv) {
        const [harness, version] = k.split('\u0000') as [string, string];
        const sessions = n * 4;
        const newest = opt.harnessFindings !== false && (harness === 'claude-code' ? version === ENGINE_VERSIONS[2] : version === OPENCODE_VERSIONS[1]);
        putFeature.run(day, harness, version, 'signals', sessions);
        putFeature.run(day, harness, version, 'tools', sessions);
        for (const f of harness === 'claude-code' ? ['hook:session.start', 'hook:tool.call', 'field:tool.call.tool_use_id', 'hook:tool.check'] : ['hook:session.created', 'hook:session.tool.called']) {
          putFeature.run(day, harness, version, f, newest && f === 'hook:tool.check' ? 0 : sessions);
        }
        putFeature.run(day, harness, version, 'tool:Bash', sessions);
        if (harness === 'opencode') putFeature.run(day, harness, version, 'tool:WebFetch', newest ? Math.round(sessions * 0.02) : Math.round(sessions * 0.3));
      }
      // The skills each person used and where they worked (#724).
      [...active].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).forEach((owner, i) => {
        putSkill.run(day, as(owner), 'claude-code', 'code-review', 1 + (i % 3), idOf(owner));
        if (i % 2 === 0) putSkill.run(day, as(owner), 'claude-code', 'simplify', 1, idOf(owner));
        if (i % 4 === 0) putSkill.run(day, as(owner), 'opencode', 'code-review', 1, idOf(owner));
        const project = PROJECTS[i % PROJECTS.length]!;
        putPlace.run(day, as(owner), groupOf(owner), 'claude-code', as(project), di % 3 === 0 ? 'main' : `feature-${(di + i) % 5}`, 1 + (i % 2), idOf(owner));
        if (i % 3 === 0) putPlace.run(day, as(owner), groupOf(owner), 'opencode', as(PROJECTS[(i + 1) % PROJECTS.length]!), 'main', 1, idOf(owner));
      });
      for (const [harness, t] of times) putTime.run(day, harness, t.sessions, t.dur, t.maxDur, t.tracked, t.trackedS, t.perm, t.permN, t.ask, t.askN, t.plan, t.planN);
      for (const [k, n] of agentRows) {
        const [harness, type, depth] = k.split('\u0000') as [string, string, string];
        putAgent.run(day, harness, type, Number(depth), n);
      }
      for (const c of costRows.values()) putCost.run(day, c.harness, c.model, c.effort, c.sessions, c.priced, c.calls, c.pricedCalls, Math.round(c.usd * 1e6) / 1e6, Math.round(c.usd * 1e6) / 1e6, c.tokIn, c.tokOut, c.tokCr, c.tokCw, c.low, c.mid, c.high, c.unknown, c.compacted, c.cleared);
      for (const t of toolCostRows.values()) putToolCost.run(day, t.harness, t.tool, t.sessions, t.priced, Math.round(t.usd * 1e6) / 1e6, t.calls);
      for (const p of personRows.values()) putPerson.run(day, as(p.owner), groupOf(p.owner), p.harness, p.n, idOf(p.owner));
      // The most sessions live at once in each hour: the day's busiest follows its sessions, the hours follow the curve, and OpenCode is a share of it.
      if (started > 0) {
        const top = Math.max(1, Math.min(9, Math.round(started / 2 + timeRng.next() * 2)));
        HOUR_CURVE.forEach((c, hour) => {
          const all = Math.round(top * c);
          if (all <= 0) return;
          putHour.run(day, '', hour, all);
          const oc = Math.round(all * 0.3);
          putHour.run(day, 'claude-code', hour, Math.max(1, all - oc));
          if (oc > 0) putHour.run(day, 'opencode', hour, oc);
        });
      }
      // Answers sent from Podium: per kind, how many and how long each had waited (a permission in seconds, a question or a plan in minutes), and the messages, which have no wait.
      if (day >= answersFrom) {
        putAnswer.run(day, '', 'none', -1, 0);
        const typical = { permission: [1.4, 15_000], question: [0.5, 100_000], plan: [0.2, 180_000] } as const;
        for (const [harness, t] of times) {
          for (const kind of ['permission', 'question', 'plan'] as const) {
            const [per, ms] = typical[kind];
            const classes = new Map<number, number>();
            const n = Math.round(t.sessions * per * (0.6 + answerRng.next() * 0.8));
            for (let i = 0; i < n; i++) {
              const b = timeBucket(ms * (0.2 + answerRng.next() * answerRng.next() * 5));
              classes.set(b, (classes.get(b) ?? 0) + 1);
            }
            for (const [b, c] of [...classes].sort(([x], [y]) => x - y)) putAnswer.run(day, harness, kind, b, c);
          }
          const messages = Math.round(t.sessions * 0.3 * (0.5 + answerRng.next()));
          if (messages > 0) putAnswer.run(day, harness, 'message', -1, messages);
        }
      }
      putFleet.run(day, active.size, reporters, started, started === 0 ? 0 : Math.max(1, Math.min(8, Math.round(started / 2 + rng.next() * 2))), JSON.stringify(rv), JSON.stringify(ev));
    });

    // Reporters and the last time each person reported, so the People and groups page has something to say.
    const lastDay = addDays(opt.today, -1);
    db.prepare('DELETE FROM reporters WHERE key LIKE ?').run('seed-%');
    const putReporter = db.prepare("INSERT INTO reporters (key, kind, machine_id, owner, reporter_version, engine_version, first_seen_at, last_seen_at) VALUES (?, 'mod', ?, ?, ?, ?, ?, ?)");
    (opt.reporters === false ? [] : [['Ed', 'mbp', '1.2.2'], ['Ed', 'studio', '1.2.0'], ['Priya', 'laptop', '1.2.2'], ['Marcus', 'dev-box', '1.2.0'], ['Tomoko', 'thinkpad', '1.1.0'], ['Sam', 'chromebook', '1.1.0']]).forEach(([owner, machine, version]) => {
      putReporter.run(`seed-${machine}`, `seed-${machine}`, as(owner!), version, ENGINE_VERSIONS[2], startMs(first), lastSeen.get(owner!) ?? startMs(lastDay));
    });
    for (const [name, t] of lastSeen) db.prepare('UPDATE people SET last_report_at = ? WHERE name = ?').run(t, as(name));

    // The Admin log: who did what, spread over the span, written the way Admin writes it.
    db.prepare('DELETE FROM admin_log WHERE source = ?').run(SRC);
    const entries: [string, string][] = [
      ['unlock', 'Admin unlocked'], ['group_created', 'Created group backend'], ['group_created', 'Created group platform'], ['person_created', 'Created person Priya'],
      ['person_created', 'Created person Marcus'], ['person_created', 'Created person Tomoko'], ['person_created', 'Created person Sam'], ['person_created', 'Created person Lena'],
      ['person_group_set', 'Moved Tomoko to platform'], ['model_price_changed', 'Set the price of local-llama-3'], ['setting_changed', 'Turned the wall notice about stale sessions off'],
      ['token_rotated', 'Rotated the token of Marcus'], ['unlock', 'Admin unlocked'], ['unlock_failed', 'A wrong admin secret was tried'], ['reporter_removed', 'Removed the reporter chromebook'],
      ['person_revoked', 'Revoked the token of Sam'], ['unlock', 'Admin unlocked'], ['setting_changed', 'Turned Respond from Podium on'],
    ];
    entries.forEach(([kind, detail], i) => {
      const day = dayList[Math.min(dayList.length - 1, Math.floor((i / entries.length) * dayList.length))]!;
      people.log(kind, Object.entries(opt.rename ?? {}).reduce((d, [a, b]) => d.replaceAll(new RegExp(`\\b${a}\\b`, 'g'), b), detail), SRC, startMs(day) + i * 60_000, 'Admin');
    });

    db.exec('COMMIT');
    db.close();
    return { days: opt.days, usage: counts.usage, sessions: counts.sessions, failures: counts.failures, people: PEOPLE.length, adminLog: entries.length };
  } catch (err) {
    db.exec('ROLLBACK');
    db.close();
    throw err;
  }
}

export interface Args {
  db?: string;
  days: number;
  seed: number;
  today: string;
  rename?: Record<string, string>;
  reporters?: boolean;
  harnessFindings?: boolean;
}

export function parseArgs(argv: string[], now: number = Date.now()): Args | 'help' {
  const a: Args = { days: 45, seed: 1, today: localDay(now) };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = (): string => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${k} needs a value (see --help)`);
      return x;
    };
    switch (k) {
      case '-h':
      case '--help':
        return 'help';
      case '--db':
        a.db = v();
        break;
      case '--days':
        a.days = Number(v());
        if (!Number.isInteger(a.days) || a.days < 14 || a.days > 395) throw new Error('--days must be a whole number from 14 to 395');
        break;
      case '--seed':
        a.seed = Number(v());
        if (!Number.isInteger(a.seed) || a.seed < 0) throw new Error('--seed must be a whole number');
        break;
      case '--rename': {
        const [from, to, ...rest] = v().split('=');
        if (!from || !to || rest.length) throw new Error('--rename takes OLD=NEW');
        // A name the seed has not got would change nothing, and one it already has would merge two sets of figures.
        const names: readonly string[] = [...PEOPLE, ...PROJECTS];
        if (!names.includes(from)) throw new Error(`--rename: the seed has no "${from}"; it has ${names.join(', ')}`);
        if (names.some((n) => n.toLowerCase() === to.toLowerCase()) || Object.values(a.rename ?? {}).some((n) => n.toLowerCase() === to.toLowerCase())) throw new Error(`--rename: "${to}" is already taken`);
        a.rename = { ...a.rename, [from]: to };
        break;
      }
      case '--no-reporters':
        a.reporters = false;
        break;
      case '--no-harness-findings':
        a.harnessFindings = false;
        break;
      case '--today':
        a.today = v();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(a.today) || localDay(new Date(Number(a.today.slice(0, 4)), Number(a.today.slice(5, 7)) - 1, Number(a.today.slice(8, 10))).getTime()) !== a.today) throw new Error('--today must be a day as YYYY-MM-DD');
        break;
      default:
        throw new Error(`unknown option ${k} (see --help)`);
    }
  }
  return a;
}

/** Runs the command line; returns the exit code. */
export function main(argv: string[], log: (line: string) => void = console.log, err: (line: string) => void = console.error): number {
  let args: Args | 'help';
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(`podium-seed-history: ${(e as Error).message}`);
    return 2;
  }
  if (args === 'help') {
    log(HELP);
    return 0;
  }
  const why = refusal(args.db);
  if (why) {
    err(`podium-seed-history: refusing: ${why}`);
    return 2;
  }
  const r = seedHistory(path.resolve(args.db!), args);
  log(`podium-seed-history: wrote ${r.days} days (${args.today} is read live) to ${path.resolve(args.db!)}: ${r.usage} usage rows, ${r.sessions} session rows, ${r.failures} failure rows, ${r.people} people, ${r.adminLog} Admin log entries`);
  log(`Run a server on it: PODIUM_DB=${path.resolve(args.db!)} PORT=4391 npm run dev -w server   (then npm run podium:sim -- --open --url http://127.0.0.1:4391)`);
  return 0;
}

const isMain = (() => {
  try {
    return process.argv[1]?.endsWith('podium-seed-history.ts') === true && import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch {
    return false;
  }
})();
if (isMain) process.exit(main(process.argv.slice(2)));

