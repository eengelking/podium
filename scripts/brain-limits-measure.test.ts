// The measurement of the brain at the limits (#1412): its options, its generators, its statistics and the probe that times another request's wait, and one tiny run of the whole measurement on every adapter.
// The real numbers are in SPEC 13.9; nothing here asserts a time, because a wall-clock limit would fail on a slower machine.
import { afterAll, describe, expect, it, vi } from 'vitest';
import { contractAdapterFor, testedStorageKinds } from '../server/src/storage/index.js';
import type { ContractAdapter } from '../server/src/storage/contractAdapter.js';
import { onlyKinds } from '../server/src/storage/serverGate.js';
import { HELP, KINDS, Words, contentOf, freshDatabase, importContent, main, measureScenario, parseArgs, rng, runKind, stats, table, withProbe, word, type ScenarioResult, type Sizes } from './brain-limits-measure.ts';

const TINY: Sizes = { typical: 12, worst: 4, imports: 3, importChars: 600, entries: 5, searches: 4, probeMs: 1 };

describe('brain-limits-measure options', () => {
  it('has defaults for every database and both scenarios, and says what it measures in --help', () => {
    const o = parseArgs([]);
    expect(o).toMatchObject({ dbs: [...KINDS], scenarios: ['typical', 'worst'], typical: 20_000, worst: 1000, imports: 300, entries: 1000, json: null });
    expect(parseArgs(['--help'])).toBe('help');
    expect(parseArgs(['-h'])).toBe('help');
    expect(HELP).toMatch(/--db <kinds>/);
    expect(HELP).toMatch(/small write/);
  });

  it('takes each option, and refuses what it does not know, a kind that is none and a number that is not whole', () => {
    expect(parseArgs(['--db', 'sqlite,mariadb', '--scenarios', 'worst', '--typical', '5', '--worst', '6', '--imports', '7', '--import-chars', '200', '--entries', '8', '--searches', '9', '--probe-ms', '0', '--json', 'x.json'])).toEqual({
      dbs: ['sqlite', 'mariadb'], scenarios: ['worst'], typical: 5, worst: 6, imports: 7, importChars: 200, entries: 8, searches: 9, probeMs: 0, json: 'x.json',
    });
    expect(() => parseArgs(['--nope'])).toThrow(/unknown option --nope/);
    expect(() => parseArgs(['--db', 'oracle'])).toThrow(/not one of/);
    expect(() => parseArgs(['--db', ''])).toThrow(/names no database/);
    expect(() => parseArgs(['--scenarios', 'huge'])).toThrow(/not typical or worst/);
    expect(() => parseArgs(['--scenarios', ''])).toThrow(/names none/);
    expect(() => parseArgs(['--typical', '1.5'])).toThrow(/whole number/);
    expect(() => parseArgs(['--import-chars', '5'])).toThrow(/at least 100/);
  });

  it('prints its help and exits 0, refuses a bad option with 2, and refuses a kind whose test server is not set instead of skipping it', async () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      expect(await main(['--help'], {})).toBe(0);
      expect(out).toHaveBeenCalledWith(HELP);
      expect(await main(['--bogus'], {})).toBe(2);
      expect(await main(['--db', 'postgres,mariadb'], {})).toBe(2);
      expect(String(err.mock.calls.at(-1)?.[0])).toMatch(/no test server for postgres, mariadb: PODIUM_TEST_PG, PODIUM_TEST_MARIADB is not set/);
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
  });
});

describe('brain-limits-measure text', () => {
  it('repeats: the same seed gives the same numbers, and a word is at least 4 characters', () => {
    const a = rng(5);
    const b = rng(5);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
    expect(word(0).length).toBeGreaterThanOrEqual(4);
    expect(word(123_456)).not.toBe(word(123_457));
  });

  it('makes text of exactly the length asked for, with words no other text holds when asked', () => {
    const w = new Words();
    expect(w.text(1000, false)).toHaveLength(1000);
    expect(w.text(300, true)).toHaveLength(300);
    const x = new Set(w.text(2000, true).split(' '));
    const y = new Set(w.text(2000, true).split(' ').slice(1, -1));
    expect([...y].filter((t) => x.has(t))).toEqual([]);
    expect(w.pick()).toMatch(/^[a-z]{4,}$/);
  });

  it('makes a memory at the limits of 13.9 for the worst case and an ordinary one otherwise', () => {
    const w = new Words();
    const worst = contentOf(w, true, 1);
    expect(worst).toMatchObject({ type: 'feedback' });
    expect([worst.name.length, worst.description.length, worst.body.length, worst.tags.length, worst.resources.length]).toEqual([120, 300, 10_000, 10, 10]);
    expect(worst.resources.every((r) => r.content.length === 8000)).toBe(true);
    const plain = contentOf(w, false, 0);
    expect([plain.body.length, plain.tags.length, plain.resources.length]).toEqual([1500, 2, 0]);
  });

  it('makes an import file of the characters asked for, a body of at most 10,000 and resources of at most 8,000', () => {
    const w = new Words();
    const f = importContent(w, 50_000);
    expect(f.body).toHaveLength(10_000);
    expect(f.resources.map((r) => r.content.length)).toEqual([8000, 8000, 8000, 8000, 8000]);
    const small = importContent(w, 300);
    expect(small.body).toHaveLength(300);
    expect(small.resources).toEqual([]);
  });
});

describe('brain-limits-measure statistics', () => {
  it('takes the median, the 95th percentile and the longest, and none for none', () => {
    expect(stats([])).toEqual({ n: 0, p50: 0, p95: 0, max: 0 });
    expect(stats([5, 1, 3, 2, 4])).toEqual({ n: 5, p50: 3, p95: 5, max: 5 });
    expect(stats(Array.from({ length: 100 }, (_, i) => i + 1))).toEqual({ n: 100, p50: 51, p95: 96, max: 100 });
  });

  it('counts a probe from when it was due, returns the work\'s value, and sends the probe over and over while the work runs', async () => {
    let sent = 0;
    // The work ends when the probe has been sent three times, so the count does not depend on how long a timer takes on a loaded machine.
    const r = await withProbe(async () => void sent++, 1, () => new Promise<string>((done) => {
      const tick = (): void => (sent >= 3 ? done('done') : void setTimeout(tick, 1));
      tick();
    }));
    expect(r.value).toBe('done');
    expect(sent).toBeGreaterThanOrEqual(3);
    expect(r.wait.n).toBeGreaterThan(2);
    expect(r.ms).toBeGreaterThan(0);
  });

  it('counts the time a blocked process could not send the probe, and stops the probe when the work fails', async () => {
    const blocked = await withProbe(async () => undefined, 1, async () => {
      const until = performance.now() + 30;
      while (performance.now() < until) { /* a synchronous write holds the process */ }
    });
    expect(blocked.wait.max).toBeGreaterThan(10);
    let sent = 0;
    await expect(withProbe(async () => void sent++, 1, async () => { throw new Error('refused'); })).rejects.toThrow('refused');
    const after = sent;
    await new Promise((done) => setTimeout(done, 20));
    expect(sent).toBe(after);
  });
});

describe('brain-limits-measure report', () => {
  it('prints each scenario as a table of steps with their wait, and leaves a step with no probe blank', () => {
    const wait = { n: 3, p50: 1, p95: 2, max: 3 };
    const result: ScenarioResult = {
      kind: 'sqlite', scenario: 'typical', memories: 10, seedMs: 1500, index: { buildMs: 40, rebuildMs: 30, postings: 99, capped: 0, heapMb: null }, idleWait: wait,
      steps: [{ name: 'load', ms: 4, wait, detail: { items: 2 } }, { name: 'offline copy', ms: 0, wait: { n: 0, p50: 0, p95: 0, max: 0 }, detail: { bytes: 7 } }],
    };
    const text = table([result]);
    expect(text).toContain('sqlite - typical: 10 memories, written in 1.5 s');
    expect(text).toContain('heap n/a MB');
    expect(text).toMatch(/load\s+4\s+1 \/ 2 \/ 3\s+items=2/);
    expect(text).toMatch(/offline copy\s+bytes=7/);
  });
});

describe('brain-limits-measure database', () => {
  it('makes a SQLite file of its own and removes it, and refuses a server kind with no test server', async () => {
    const fresh = await freshDatabase('sqlite', {});
    expect(fresh.db).toMatch(/podium\.sqlite$/);
    await fresh.drop();
    await expect(freshDatabase('postgres', {})).rejects.toThrow(/PODIUM_TEST_PG is not set/);
    await expect(freshDatabase('oracle', {})).rejects.toThrow(/server variable is not set/);
  });

  it('runs the whole measurement on a database of its own on SQLite', async () => {
    const r = await runKind('sqlite', 'worst', TINY, {});
    expect(r.kind).toBe('sqlite');
    expect(r.steps.map((s) => s.name)).toContain('search');
  }, 60_000);
});

/** One tiny run of the whole measurement on each registered adapter, through the same `Storage` the server uses. */
// Each CI job starts only its own database server and names it in PODIUM_TEST_ONLY, while `npm run test:db` starts all of them: so this runs on the adapters whose server the run configures, as
// adapters.test.ts does. The global setup fails a run that leaves a server out by accident, and a guard in adapters.test.ts fails a test that opens every kind without asking.
const all: ContractAdapter[] = await Promise.all(testedStorageKinds().map((k) => contractAdapterFor(k)));
const limit = onlyKinds(process.env);
const running = all.filter((a) => a.available() && (!limit || limit.includes(a.name)));

describe('brain-limits-measure on every adapter', () => {
  afterAll(async () => {
    for (const a of all) await a.dispose();
  });
  it('runs on SQLite in every run', () => {
    expect(running.map((a) => a.name)).toContain('sqlite');
  });
  for (const adapter of running) {
    const kind = adapter.name;
    for (const scenario of ['typical', 'worst'] as const) {
      it(`measures every step on ${kind}, the ${scenario} scenario`, async () => {
        const storage = await adapter.open();
        try {
          const r = await measureScenario(storage, kind, scenario, TINY);
          const names = r.steps.map((s) => s.name);
          expect(names).toEqual(['index rebuild', 'search', 'load', 'offline copy', 'sync confirm (mirror the folder)', 'sync plan (nothing changed)', `import list of ${TINY.imports} files`, 'approve all', `make ${TINY.imports} memories from the approved list`, `push ${TINY.imports} new memories, one call each`]);
          const by = Object.fromEntries(r.steps.map((s) => [s.name, s]));
          expect(r.memories).toBe(scenario === 'typical' ? TINY.typical : TINY.worst);
          expect(r.index.postings).toBeGreaterThan(0);
          expect(by['search']!.detail).toMatchObject({ prompts: TINY.searches });
          expect(Number(by['load']!.detail.items)).toBeGreaterThan(0);
          expect(Number(by['offline copy']!.detail.bytes)).toBeGreaterThan(0);
          expect(by['sync confirm (mirror the folder)']!.detail).toEqual({ mirrors: TINY.entries });
          expect(by['sync plan (nothing changed)']!.detail).toMatchObject({ entries: TINY.entries, status: 'ok' });
          expect(by[`import list of ${TINY.imports} files`]!.detail).toMatchObject({ files: TINY.imports });
          expect(by['approve all']!.detail).toEqual({ approved: TINY.imports });
          expect(by[`make ${TINY.imports} memories from the approved list`]!.detail).toEqual({ made: TINY.imports, skipped: 0 });
          expect(by[`push ${TINY.imports} new memories, one call each`]!.detail).toEqual({ pushes: TINY.imports });
          expect(table([r])).toContain(`${kind} - ${scenario}`);
        } finally {
          await storage.close();
        }
      }, 120_000);
    }
  }
});
