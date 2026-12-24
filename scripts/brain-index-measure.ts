#!/usr/bin/env -S npx tsx
// Measures the brain's search index (#1399, SPEC 13.4 and 13.9): the memory it takes, the time to build it and the time of a search, with generated text at the limits of 13.9.
// It builds the real `SearchableMapIndex` of `server/src/brain/memoryIndex.ts` with no database, so it touches nothing but its own process. Run it with `--expose-gc` through node for exact heap figures
// (`node --expose-gc --import tsx scripts/brain-index-measure.ts`); without it the heap figures include garbage still waiting to be collected.
import { performance } from 'node:perf_hooks';
import { DEFAULT_LIMITS, SearchableMapIndex } from '../server/src/brain/memoryIndex.ts';
import type { IndexedMemory } from '../server/src/storage/brainRows.ts';

const HELP = `brain-index-measure: size, build time and search time of the brain's search index with generated text (#1399).

Usage: node --expose-gc --import tsx scripts/brain-index-measure.ts [options]

  --scenario <name>    typical | fields | resources | unique (default: typical)
                         typical    a name, a description, a body of about 1,500 characters and two tags, words from a 5,000-word dictionary
                         fields     every field at its limit of 13.9 (120, 300, a 10,000-character body, 10 tags), no resources, words from the dictionary
                         resources  fields, and 10 resources of 8,000 characters at their limit
                         unique     resources, with words that never repeat in any memory (the worst case for the index)
  --memories <n>       how many memories (default 25000; the limits of 13.9 allow far more)
  --text-chars <n>     the cap on a memory's indexed body and resource text (default: the index's own)
  --postings <n>       the server-wide budget in postings (default: the index's own)
  --searches <n>       searches to time (default 200)
  --help               this text

It prints one line of JSON: memories, postings, capped, trimmed, build milliseconds, heap bytes per memory and in all (when --expose-gc is given), and the median and 95th percentile of the searches.`;

function args(): Map<string, string> {
  const out = new Map<string, string>();
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i++) {
    if (a[i] === '--help' || a[i] === '-h') {
      console.log(HELP);
      process.exit(0);
    }
    if (a[i]!.startsWith('--')) out.set(a[i]!.slice(2), a[i + 1] ?? '');
  }
  return out;
}
const opt = args();
const scenario = opt.get('scenario') ?? 'typical';
if (!['typical', 'fields', 'resources', 'unique'].includes(scenario)) {
  console.error(`unknown scenario ${scenario}: see --help`);
  process.exit(2);
}
const N = Number(opt.get('memories') ?? 25_000);
const SEARCHES = Number(opt.get('searches') ?? 200);

/** A small deterministic generator, so a run repeats. */
let seed = 20_261_207;
const rand = (): number => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed / 2 ** 32;
};

const SYLL = ['ba', 'ke', 'to', 'ri', 'su', 'mo', 'la', 'ne', 'di', 'pa', 'gu', 'fe', 'ho', 'za', 'vi', 'ce'];
const word = (n: number): string => {
  let s = '';
  let x = n;
  do {
    s += SYLL[x % 16]!;
    x = Math.floor(x / 16);
  } while (x > 0);
  return s.length < 4 ? s + 'xe' : s;
};
const DICT = Array.from({ length: 5000 }, (_, i) => word(i * 7 + 3));
let unique = 1_000_000;
const words = (count: number, fresh: boolean): string => Array.from({ length: count }, () => (fresh ? word(unique++) : DICT[Math.floor(rand() ** 2 * DICT.length)]!)).join(' ');
/** Text of about `chars` characters, as words joined by a space. */
const text = (chars: number, fresh: boolean): string => words(Math.ceil(chars / 7), fresh).slice(0, chars);

function memory(i: number): IndexedMemory {
  const fresh = scenario === 'unique';
  const big = scenario !== 'typical';
  return {
    id: `m${i}`,
    kind: 'personal',
    ownerId: 1 + (i % 50),
    projectId: 1 + (i % 20),
    type: 'feedback',
    state: 'active',
    rev: 1,
    updatedAt: 1_800_000_000_000 + i,
    name: text(big ? 120 : 40, fresh),
    description: text(big ? 300 : 100, fresh),
    body: text(big ? 10_000 : 1500, fresh),
    tags: big ? Array.from({ length: 10 }, () => DICT[Math.floor(rand() * DICT.length)]!) : [DICT[i % 100]!, DICT[(i * 3) % 100]!],
    references: [],
    resources: scenario === 'resources' || fresh ? Array.from({ length: 10 }, () => ({ name: text(60, fresh), description: text(100, fresh), content: text(8000, fresh) })) : [],
  };
}

const gc = (globalThis as { gc?: () => void }).gc;
gc?.();
const before = process.memoryUsage().heapUsed;
const limits = { ...DEFAULT_LIMITS, ...(opt.get('text-chars') ? { textChars: Number(opt.get('text-chars')) } : {}), ...(opt.get('postings') ? { postings: Number(opt.get('postings')) } : {}) };
const index = new SearchableMapIndex(limits);
const began = performance.now();
for (let i = 0; i < N; i++) index.put(memory(i));
const buildMs = performance.now() - began;
gc?.();
const heap = gc ? process.memoryUsage().heapUsed - before : null;

const reader = { personId: 1, projectId: 1, memberOf: [1], console: true };
const times: number[] = [];
for (let s = 0; s < SEARCHES; s++) {
  const query = Array.from({ length: 1 + (s % 12) }, () => DICT[Math.floor(rand() ** 2 * DICT.length)]!.slice(0, 3 + (s % 3))).join(' ');
  const t = performance.now();
  index.search({ reader, query, at: 1_800_000_100_000, limit: 10 });
  times.push(performance.now() - t);
}
times.sort((a, b) => a - b);
const pct = (p: number): number => Math.round(times[Math.min(times.length - 1, Math.floor(times.length * p))]! * 10) / 10;
console.log(
  JSON.stringify({
    scenario,
    ...index.stats(),
    buildMs: Math.round(buildMs),
    heapBytes: heap,
    heapBytesPerMemory: heap === null ? null : Math.round(heap / Math.max(1, N)),
    searchMsMedian: pct(0.5),
    searchMsP95: pct(0.95),
  }),
);
