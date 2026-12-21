#!/usr/bin/env -S npx tsx
// Measures the brain at the limits of SPEC 13.9 on every database (#1412): the index's rebuild time and size, a first import of 300 files, a session-start sync, the session-start load, a per-prompt search, the size of the
// offline copy, and how long another request waits while each of those runs. It goes through the real `Storage` that `openStorage` returns and the server's own services (`Fleet`, `BrainSync`, `BrainSearch`), so the
// numbers are the ones a server has; it writes no SQL and imports no driver. The routes add only validation and the harness's own limits on a body, so the services are called without HTTP.
//
// It takes the databases' servers from the test server variables (`PODIUM_TEST_PG`, `PODIUM_TEST_MARIADB`) that `scripts/db-servers.sh` sets, makes a database of its own on each with `scripts/throwaway-db.mjs`, and drops it.
// Run it as `scripts/db-servers.sh --cwd . -- node --expose-gc --import tsx scripts/brain-limits-measure.ts` (the heap figures need --expose-gc).
import { performance } from 'node:perf_hooks';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync } from 'node:fs';
import { openStorage } from '../server/src/storage/index.ts';
import type { Storage } from '../server/src/storage/types.ts';
import type { BrainActor, BrainContentIn, BrainReader, MirrorFolder } from '../server/src/storage/brainRows.ts';
import { Fleet, DEFAULT_CONFIG } from '../server/src/fleet/fleet.ts';
import type { SyncCaller } from '../server/src/fleet/brainSync.ts';
import { createDatabase, dropDatabase } from './throwaway-db.mjs';

export const HELP = `brain-limits-measure: the brain at the limits of SPEC 13.9, on every database (#1412).

Usage: scripts/db-servers.sh --cwd . -- node --expose-gc --import tsx scripts/brain-limits-measure.ts [options]

  --db <kinds>         comma list of sqlite, postgres, mariadb (default: all three). A kind with a server needs its test server variable
                       (PODIUM_TEST_PG, PODIUM_TEST_MARIADB), which scripts/db-servers.sh sets; a kind asked for with none is an error, never skipped.
  --scenarios <list>   comma list of: typical, worst (default both)
                         typical  --typical memories (default 20000, the limit of one project) with a body of about 1,500 characters; one person owns 5000 of them (the limit of a person), the rest are the project's
                         worst    --worst memories (default 1000) with every field at its limit (a 10,000-character body, 10 resources of 8,000, 10 tags) and words no other memory holds
  --typical <n>        memories of the typical scenario (default 20000)
  --worst <n>          memories of the worst-case scenario (default 1000)
  --imports <n>        files of the first import (default 300)
  --import-chars <n>   characters of text of each imported file (default 50000: a 10,000 body and 5 resources of 8,000, so 300 files fill the route's 16 MB body)
  --entries <n>        files and entries of the session-start sync (default 1000, the most a call carries)
  --searches <n>       prompts to search (default 200)
  --probe-ms <n>       gap between the small writes that time the wait of other requests (default 5)
  --json <file>        also write the result as JSON
  -h, --help           this text

Each scenario runs on a database of its own, made on the server and dropped after. For every step it prints the time of the step and the wait of a small write (a mirror's upsert, one transaction) that another reporter
sends all the while: its median, 95th percentile and longest, measured from when it was due, so a blocked event loop counts. It prints a table and then one line of JSON.`;

export interface Options {
  dbs: string[];
  scenarios: ('typical' | 'worst')[];
  typical: number;
  worst: number;
  imports: number;
  importChars: number;
  entries: number;
  searches: number;
  probeMs: number;
  json: string | null;
}

export const KINDS = ['sqlite', 'postgres', 'mariadb'] as const;
export const SERVER_VARS: Record<string, string> = { postgres: 'PODIUM_TEST_PG', mariadb: 'PODIUM_TEST_MARIADB' };

export function parseArgs(argv: string[]): Options | 'help' {
  const o: Options = { dbs: [...KINDS], scenarios: ['typical', 'worst'], typical: 20_000, worst: 1000, imports: 300, importChars: 50_000, entries: 1000, searches: 200, probeMs: 5, json: null };
  const num = (flag: string, v: string | undefined, min = 1): number => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`${flag} needs a whole number of at least ${min}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const v = argv[i + 1];
    if (a === '-h' || a === '--help') return 'help';
    if (a === '--db') o.dbs = (v ?? '').split(',').filter(Boolean);
    else if (a === '--scenarios') o.scenarios = (v ?? '').split(',').filter(Boolean) as Options['scenarios'];
    else if (a === '--typical') o.typical = num(a, v);
    else if (a === '--worst') o.worst = num(a, v);
    else if (a === '--imports') o.imports = num(a, v);
    else if (a === '--import-chars') o.importChars = num(a, v, 100);
    else if (a === '--entries') o.entries = num(a, v);
    else if (a === '--searches') o.searches = num(a, v);
    else if (a === '--probe-ms') o.probeMs = num(a, v, 0);
    else if (a === '--json') o.json = v ?? null;
    else throw new Error(`unknown option ${a}: see --help`);
    i++;
  }
  for (const k of o.dbs) if (!(KINDS as readonly string[]).includes(k)) throw new Error(`--db: ${k} is not one of ${KINDS.join(', ')}`);
  if (o.dbs.length === 0) throw new Error('--db names no database');
  for (const s of o.scenarios) if (s !== 'typical' && s !== 'worst') throw new Error(`--scenarios: ${s} is not typical or worst`);
  if (o.scenarios.length === 0) throw new Error('--scenarios names none');
  return o;
}

// ---- generated text ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** A small deterministic generator, so a run repeats. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}

const SYLL = ['ba', 'ke', 'to', 'ri', 'su', 'mo', 'la', 'ne', 'di', 'pa', 'gu', 'fe', 'ho', 'za', 'vi', 'ce'];
export function word(n: number): string {
  let s = '';
  let x = n;
  do {
    s += SYLL[x % 16]!;
    x = Math.floor(x / 16);
  } while (x > 0);
  return s.length < 4 ? `${s}xe` : s;
}

export class Words {
  private readonly rand = rng(20_261_217);
  private fresh = 1_000_000;
  private readonly dict = Array.from({ length: 5000 }, (_, i) => word(i * 7 + 3));
  /** Text of exactly `chars` characters: words from the dictionary, or, with `unique`, words no other text holds (the worst case for the index). */
  text(chars: number, unique: boolean): string {
    const out: string[] = [];
    let n = 0;
    while (n < chars) {
      const w = unique ? word(this.fresh++) : this.dict[Math.floor(this.rand() ** 2 * this.dict.length)]!;
      out.push(w);
      n += w.length + 1;
    }
    return out.join(' ').slice(0, chars);
  }
  pick(): string {
    return this.dict[Math.floor(this.rand() * this.dict.length)]!;
  }
}

/** The content of one memory at the limits of 13.9 (`worst`), or of an ordinary one. */
export function contentOf(w: Words, worst: boolean, i: number): BrainContentIn {
  const types = ['user', 'feedback', 'project', 'reference'] as const;
  return {
    type: types[i % 4]!,
    name: w.text(worst ? 120 : 40, worst),
    description: w.text(worst ? 300 : 100, worst),
    body: w.text(worst ? 10_000 : 1500, worst),
    tags: worst ? Array.from({ length: 10 }, () => w.pick()) : [w.pick(), w.pick()],
    resources: worst ? Array.from({ length: 10 }, () => ({ name: w.text(60, true), description: w.text(100, true), content: w.text(8000, true) })) : [],
  };
}

/** A file of an import: a body of at most 10,000 characters and resources of at most 8,000 to make up `chars`. */
export function importContent(w: Words, chars: number): BrainContentIn {
  const body = Math.min(10_000, chars);
  let left = chars - body;
  const resources: BrainContentIn['resources'] = [];
  while (left > 0 && resources.length < 10) {
    const n = Math.min(8000, left);
    resources.push({ name: w.text(60, true), description: w.text(100, true), content: w.text(n, true) });
    left -= n;
  }
  return { type: 'feedback', name: w.text(120, true), description: w.text(300, true), body: w.text(body, true), tags: [w.pick(), w.pick()], resources };
}

// ---- statistics -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface Stats {
  n: number;
  p50: number;
  p95: number;
  max: number;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export function stats(values: number[]): Stats {
  if (values.length === 0) return { n: 0, p50: 0, p95: 0, max: 0 };
  const v = [...values].sort((a, b) => a - b);
  const at = (p: number): number => v[Math.min(v.length - 1, Math.floor(v.length * p))]!;
  return { n: v.length, p50: r1(at(0.5)), p95: r1(at(0.95)), max: r1(v[v.length - 1]!) };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const turn = (): Promise<void> => new Promise((r) => setImmediate(r));

/** What one step took, and the wait of the small write another reporter sent while it ran. */
export interface Step {
  name: string;
  ms: number;
  wait: Stats;
  detail: Record<string, number | string | null>;
}

/**
 * Runs `work` while `probe` (a small write) is sent over and over, `gapMs` apart, and returns the time of `work` and the wait of each probe. The wait is counted from when the probe was due to when it finished, so a
 * process that cannot answer for a while (a long synchronous write) shows as waiting too.
 */
export async function withProbe<T>(probe: () => Promise<void>, gapMs: number, work: () => Promise<T>): Promise<{ value: T; ms: number; wait: Stats }> {
  let stop = false;
  const waits: number[] = [];
  const loop = (async () => {
    while (!stop) {
      const due = performance.now() + gapMs;
      await sleep(gapMs);
      // A process that was blocked until the work ended (a synchronous write) never got to send the probe: its lateness is the wait.
      if (stop) {
        if (performance.now() - due > gapMs + 2) waits.push(performance.now() - due);
        return;
      }
      await probe();
      waits.push(performance.now() - due);
    }
  })();
  const began = performance.now();
  try {
    const value = await work();
    const ms = performance.now() - began;
    stop = true;
    await loop;
    return { value, ms, wait: stats(waits) };
  } catch (err) {
    stop = true;
    await loop.catch(() => undefined);
    throw err;
  }
}

// ---- the scenario -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export interface ScenarioResult {
  kind: string;
  scenario: string;
  memories: number;
  seedMs: number;
  index: { buildMs: number; rebuildMs: number; postings: number; capped: number; heapMb: number | null };
  idleWait: Stats;
  steps: Step[];
}

const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const FOLDER = (reporterKey: string, folderId: string): MirrorFolder => ({ reporterKey, harness: 'claude-code', folderId });

const gc = (): void => (globalThis as { gc?: () => void }).gc?.();

export interface Sizes {
  typical: number;
  worst: number;
  imports: number;
  importChars: number;
  entries: number;
  searches: number;
  probeMs: number;
}

/** Fills the store, then measures each step on it. `storage` is empty and is the caller's to close. */
export async function measureScenario(storage: Storage, kind: string, scenario: 'typical' | 'worst', o: Sizes, log: (s: string) => void = () => undefined): Promise<ScenarioResult> {
  const worst = scenario === 'worst';
  const total = worst ? o.worst : o.typical;
  const words = new Words();
  let clock = Date.now();
  const now = (): number => clock;
  const fleet = new Fleet(storage, { ...DEFAULT_CONFIG, home: '/measure', dbPath: ':memory:' }, now, undefined, { authOn: true });
  await fleet.init();
  const people = storage.people;
  const crew = await people.createGroup('Crew');
  const ed = (await people.createPerson('Ed', [crew.id])).person;
  const probe = (await people.createPerson('Probe', [crew.id])).person;
  const alpha = await storage.projects.create('alpha', now());
  await storage.projects.assignGroup(alpha.id, crew.id, now());
  // Sam syncs one folder of `entries` memories in the project beta (a sync call carries at most that many entries).
  const sam = (await people.createPerson('Sam', [crew.id])).person;
  const beta = await storage.projects.create('beta', now());
  await storage.projects.assignGroup(beta.id, crew.id, now());

  // The data. Ed owns half of the memories, up to 5000 (the limit of a person); the project holds the rest, up to 20000 (the limit of a project).
  const owned = Math.min(Math.ceil(total / 2), 5000);
  const began = performance.now();
  for (let i = 0; i < total; i++) {
    const content = contentOf(words, worst, i);
    await (i < owned
      ? storage.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: alpha.id, content, author: AGENT }, now())
      : storage.brain.createMemory({ kind: 'project', projectId: alpha.id, content, author: AGENT }, now()));
    clock++;
    if ((i + 1) % 2500 === 0) log(`  ${kind} ${scenario}: ${i + 1} of ${total} memories written`);
  }
  for (let i = 0; i < o.entries; i++) {
    await storage.brain.createMemory({ kind: 'personal', ownerId: sam.id, projectId: beta.id, content: contentOf(words, worst, i), author: AGENT }, now());
    clock++;
  }
  const seedMs = performance.now() - began;

  // The index: the first build (the server's start-up), then a second one, whose heap is read after a collection.
  gc();
  const heap0 = process.memoryUsage().heapUsed;
  const t0 = performance.now();
  await fleet.brainSearch.start();
  const buildMs = performance.now() - t0;
  gc();
  const heapMb = (globalThis as { gc?: unknown }).gc ? Math.round((process.memoryUsage().heapUsed - heap0) / 1e6) : null;
  const status = fleet.brainSearch.status();

  // The small write another reporter sends: one transaction, upserting one mirror of a memory of its own.
  const own = await storage.brain.createMemory({ kind: 'personal', ownerId: probe.id, projectId: null, content: contentOf(words, false, 0), author: AGENT }, now());
  const probeFolder = FOLDER('probe-box', 'probe-folder');
  const ping = async (): Promise<void> => void (await storage.brain.setMirrors(probeFolder, [{ memoryId: own.id, baseVersion: own.versionId! }], probe.id, now()));
  const steps: Step[] = [];
  const idle = await withProbe(ping, o.probeMs, () => sleep(1000));
  const rebuild = await withProbe(ping, o.probeMs, () => fleet.brainSearch.rebuild());
  const rebuildMs = rebuild.ms;
  steps.push({ name: 'index rebuild', ms: r1(rebuild.ms), wait: rebuild.wait, detail: { postings: fleet.brainSearch.status().postings } });
  const step = async <T>(name: string, work: () => Promise<T>, detail: (v: T) => Step['detail'] = () => ({})): Promise<T> => {
    const r = await withProbe(ping, o.probeMs, work);
    steps.push({ name, ms: r1(r.ms), wait: r.wait, detail: detail(r.value) });
    log(`  ${kind} ${scenario}: ${name} ${r1(r.ms)} ms, wait of a small write ${r.wait.p50} / ${r.wait.p95} / ${r.wait.max} ms`);
    return r.value;
  };

  const reader: BrainReader = { personId: ed.id, projectId: alpha.id, memberOf: [alpha.id], console: false };
  const key = 'sam-box';
  const syncReader: BrainReader = { personId: sam.id, projectId: beta.id, memberOf: [beta.id], console: false };
  await storage.brainAccess.setSyncDirection(sam.id, key, 'both', now());
  await storage.brainAccess.setAccess(sam.id, key, 'readwrite', now());
  const sessionId = 's-measure';
  const caller = (): SyncCaller => ({
    reader: syncReader,
    grant: { ok: true, mode: 'sync', reporterKey: key, personId: sam.id, access: 'readwrite' },
    author: { kind: 'agent', id: '7', name: 'worker' },
    brain: fleet.brainFor({ personId: sam.id, agent: { id: '7', name: 'worker' }, sessionId }),
  });

  // Per-prompt search: a prompt of 1 to 12 words, through the route's own path (the index, the store's re-check and the memory log's entry).
  const prompts = Array.from({ length: o.searches }, (_, s) => Array.from({ length: 1 + (s % 12) }, () => words.pick().slice(0, 3 + (s % 3))).join(' '));
  const times: number[] = [];
  await step(
    'search',
    async () => {
      for (const q of prompts) {
        const t = performance.now();
        await fleet.searchBrain({ personId: ed.id, sessionId }, { id: sessionId, ownerId: ed.id }, reader, { query: q, limit: 5 });
        times.push(performance.now() - t);
        await turn(); // each prompt is a request of its own: the process answers what else is waiting between them
      }
    },
    () => ({ perPromptMedianMs: stats(times).p50, perPromptP95Ms: stats(times).p95, perPromptMaxMs: stats(times).max, prompts: times.length }),
  );

  // Session-start load: the three lists of `brainLoadRoute.ts`, the log entry, and the offline copy built from what it returns (the 200 summaries, and the body of each opened, without resources).
  const loaded = await step(
    'load',
    async () => {
      const brain = fleet.brainFor({ personId: ed.id, sessionId });
      const weightOf = (id: string): number => fleet.brainSearch.index.weightAt(id, now());
      const page = { page: 1, pageSize: 100 };
      const lists = await Promise.all([
        brain.listReadable(reader, { sort: 'weight', kind: 'personal', project: alpha.id }, page, weightOf),
        brain.listReadable(reader, { sort: 'weight', kind: 'project', project: alpha.id }, page, weightOf),
        brain.listReadable(reader, { sort: 'weight', kind: 'personal', project: null }, page, weightOf),
      ]);
      const rows = lists.flatMap((l) => l.rows).slice(0, 200);
      brain.sessionLoaded({ sessionId, ownerId: ed.id, projectId: alpha.id, loaded: rows.map((r) => r.id), shown: rows.filter((r) => r.kind === 'project').map((r) => ({ id: r.id, projectId: alpha.id })), now: now() });
      return rows;
    },
    (rows) => ({ items: rows.length, summaryBytes: JSON.stringify(rows.map((m) => ({ id: m.id, kind: m.kind, type: m.type, name: m.name, description: m.description, tags: m.tags }))).length }),
  );
  const copyEntries: Record<string, unknown> = {};
  for (const m of loaded) {
    const view = await storage.brain.memoryView(m.id);
    copyEntries[m.id] = { id: m.id, kind: m.kind, name: m.name, description: m.description, tags: m.tags, type: m.type, weight: 1, cachedAt: now(), full: { body: view?.current?.content.body ?? '', resources: [], version: view?.versionId ?? '', updatedAt: now(), checkedAt: null, links: [], supersededBy: [] } };
  }
  const copyBytes = JSON.stringify({ v: 1, contactAt: now(), entries: copyEntries }).length;
  steps.push({ name: 'offline copy', ms: 0, wait: { n: 0, p50: 0, p95: 0, max: 0 }, detail: { entries: loaded.length, bytes: copyBytes, capBytes: 3 * 1024 * 1024 } });

  // Session-start sync: Sam's folder is mirrored for `entries` of his memories, and the reporter plans with every one of them unchanged.
  const set = (await storage.brain.syncSet(sam.id, beta.id, false)).slice(0, o.entries);
  const syncFolder = FOLDER(key, 'folder-1');
  await step(
    'sync confirm (mirror the folder)',
    () => fleet.brainSync.confirm(caller(), { harness: syncFolder.harness, folderId: syncFolder.folderId, entries: set.map((s) => ({ memoryId: s.memoryId, version: s.versionId })), dropped: [], trashed: [] }, now()),
    (a) => ({ mirrors: a.mirrors }),
  );
  await step(
    'sync plan (nothing changed)',
    () =>
      fleet.brainSync.plan(caller(), {
        harness: syncFolder.harness, folderId: syncFolder.folderId, lastChange: null, includeGlobal: false, folder: { exists: true, readable: true, managedFiles: set.length },
        entries: set.map((s) => ({ memoryId: s.memoryId, baseVersion: s.versionId, hash: s.hash })), files: [], released: [],
      }),
    (a) => ({ entries: a.entries.length, status: a.status }),
  );

  // A first import: the list of files a reporter sends (stored whole for the person to approve), the approval, and the memories made from it. In `sync` mode the reporter pushes each approved file; in `memory` mode the
  // server makes them (`applyImport`). Both are measured: the push is one new memory a call, as the reporter makes it.
  const files = Array.from({ length: o.imports }, (_, i) => ({ name: `memory-${i}.md`, memoryId: null, scan: null, content: { ...importContent(words, o.importChars), tags: ['import'] } }));
  const up = await step(
    `import list of ${o.imports} files`,
    () => fleet.brainSync.uploadList(caller(), { harness: 'claude-code', folderId: 'import-folder', kind: 'import', label: 'import', files }, now()),
    (a) => ({ files: a.files, textMb: r1((files.length * o.importChars) / 1e6) }),
  );
  const importLimits = await storage.brain.brainLimits();
  const approved = await step('approve all', () => fleet.brainSync.approve(sam.id, up.id, { positions: 'all' }, { name: 'sam', limits: importLimits, keepLeft: false }), (n) => ({ approved: n }));
  expectCount(approved, o.imports);
  await step(
    `make ${o.imports} memories from the approved list`,
    () => fleet.brainSync.applyImport({ personId: sam.id, author: AGENT, brain: fleet.brainFor({ personId: sam.id, agent: { id: '7', name: 'worker' }, sessionId }) }, up.id, now()),
    (a) => ({ made: a.made, skipped: a.skipped }),
  );
  await step(
    `push ${o.imports} new memories, one call each`,
    async () => {
      for (const f of files) {
        await fleet.brainSync.push(caller(), { memoryId: null, global: true, record: { ...f.content, type: 'feedback', resources: f.content.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) } }, now());
        clock++;
        await turn();
      }
    },
    () => ({ pushes: files.length }),
  );

  fleet.brainSearch.stop();
  await fleet.close();
  return { kind, scenario, memories: total, seedMs: Math.round(seedMs), index: { buildMs: Math.round(buildMs), rebuildMs: Math.round(rebuildMs), postings: status.postings, capped: status.capped, heapMb }, idleWait: idle.wait, steps };
}

function expectCount(got: number, want: number): void {
  if (got !== want) throw new Error(`the import list approved ${got} files, not ${want}`);
}

// ---- running on a database -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** The value of PODIUM_DB for a fresh, empty database of `kind`, and what removes it. */
export async function freshDatabase(kind: string, env: NodeJS.ProcessEnv = process.env): Promise<{ db: string; drop: () => Promise<void> }> {
  if (kind === 'sqlite') {
    const dir = mkdtempSync(path.join(tmpdir(), 'brain-limits-'));
    return { db: path.join(dir, 'podium.sqlite'), drop: async () => void rmSync(dir, { recursive: true, force: true }) };
  }
  const v = SERVER_VARS[kind];
  const server = v ? env[v] : undefined;
  if (!v || !server) throw new Error(`${kind} needs its test server: ${v ?? 'a server variable'} is not set (scripts/db-servers.sh sets it)`);
  const url = await createDatabase(server, 'brain');
  return { db: url, drop: () => dropDatabase(url) };
}

export async function runKind(kind: string, scenario: 'typical' | 'worst', o: Sizes, env: NodeJS.ProcessEnv = process.env, log: (s: string) => void = () => undefined): Promise<ScenarioResult> {
  const fresh = await freshDatabase(kind, env);
  try {
    const storage = await openStorage({ ...env, PODIUM_DB: fresh.db });
    try {
      return await measureScenario(storage, kind, scenario, o, log);
    } finally {
      await storage.close();
    }
  } finally {
    await fresh.drop();
  }
}

// ---- the report -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

export function table(results: ScenarioResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push('', `${r.kind} - ${r.scenario}: ${r.memories} memories, written in ${(r.seedMs / 1000).toFixed(1)} s; index built in ${r.index.buildMs} ms (second build ${r.index.rebuildMs} ms), ${r.index.postings} postings, ${r.index.capped} memories over the cap, heap ${r.index.heapMb ?? 'n/a'} MB`);
    lines.push(`  wait of a small write while nothing runs: ${r.idleWait.p50} / ${r.idleWait.p95} / ${r.idleWait.max} ms (median / 95th / longest of ${r.idleWait.n})`);
    const rows = r.steps.map((s) => [s.name, s.ms ? String(s.ms) : '', s.wait.n ? `${s.wait.p50} / ${s.wait.p95} / ${s.wait.max}` : '', Object.entries(s.detail).map(([k, v]) => `${k}=${v}`).join(' ')]);
    const head = ['step', 'ms', 'wait ms (50 / 95 / max)', 'detail'];
    const w = head.map((h, c) => Math.max(h.length, ...rows.map((x) => x[c]!.length)));
    const fmt = (x: string[]): string => `  ${x.map((cell, c) => cell.padEnd(w[c]!)).join('  ')}`;
    lines.push(fmt(head), fmt(w.map((n) => '-'.repeat(n))), ...rows.map(fmt));
  }
  return lines.join('\n');
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let o: Options | 'help';
  try {
    o = parseArgs(argv);
  } catch (err) {
    console.error(`brain-limits-measure: ${(err as Error).message}`);
    return 2;
  }
  if (o === 'help') {
    console.log(HELP);
    return 0;
  }
  const missing = o.dbs.filter((k) => k !== 'sqlite' && !env[SERVER_VARS[k]!]);
  if (missing.length > 0) {
    console.error(`brain-limits-measure: no test server for ${missing.join(', ')}: ${missing.map((k) => SERVER_VARS[k]).join(', ')} is not set. Start them with scripts/db-servers.sh, or leave the kind out with --db.`);
    return 2;
  }
  const results: ScenarioResult[] = [];
  for (const kind of o.dbs) for (const scenario of o.scenarios) results.push(await runKind(kind, scenario, o, env, (s) => console.error(s)));
  console.log(table(results));
  const json = JSON.stringify({ at: new Date().toISOString(), node: process.version, results });
  console.log(`\n${json}`);
  if (o.json) writeFileSync(o.json, `${json}\n`);
  return 0;
}

const isMain = ((): boolean => {
  try {
    return process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();
if (isMain) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => {
  console.error(`brain-limits-measure: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
