// The index over MiniSearch's `SearchableMap` (#1399, SPEC 13.4): the contract every index passes, and what only this implementation promises: its cost bounds (64 longer words per query word, the cap on one memory's text, the
// server-wide budget), its tokenizer, and that no file but it imports a search library.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { BrainReader, IndexedMemory } from '../storage/brainRows.js';
import { indexContract } from './indexContract.js';
import { MAX_EXPANSIONS, type IndexQuery } from './indexTypes.js';
import { DEFAULT_LIMITS, SearchableMapIndex, partKeyOf, tokenize } from './memoryIndex.js';

indexContract('SearchableMap', () => new SearchableMapIndex());

const T = 1_800_000_000_000;
const ME: BrainReader = { personId: 1, projectId: 7, memberOf: [7] };
const mem = (id: string, f: Partial<IndexedMemory> = {}): IndexedMemory => ({
  id, kind: 'project', ownerId: null, projectId: 7, type: 'project', state: 'active', rev: 1, updatedAt: T, name: 'x', description: '', body: '', tags: [], references: [], resources: [], ...f,
});
const q = (query: string, f: Partial<IndexQuery> = {}): IndexQuery => ({ reader: ME, query, at: T, limit: 1000, ...f });
const ids = (index: SearchableMapIndex, query: string): string[] => index.search(q(query)).candidates.map((c) => c.id);

describe('the tokenizer', () => {
  it('normalizes with NFKC, lowercases, splits on anything but a letter, a digit or a combining mark, and cuts a word at 40 code points', () => {
    expect(tokenize('Hello, World-wide_web 42x')).toEqual(['hello', 'world', 'wide', 'web', '42x']);
    expect(tokenize('ＦＵＬＬ')).toEqual(['full']);
    // NFKC composes a letter and its combining mark; a mark that has no composed form stays inside its word.
    expect(tokenize('école')).toEqual(['école']);
    expect(tokenize('x⃗y z')).toEqual(['x⃗y', 'z']);
    expect(tokenize('😀 日本語 ñ')).toEqual(['日本語', 'ñ']);
    expect(tokenize('a'.repeat(50))).toEqual(['a'.repeat(40)]);
    expect(tokenize('😀'.repeat(3) + 'b'.repeat(50))).toEqual(['b'.repeat(40)]);
    expect(tokenize('')).toEqual([]);
  });

  it('names the part a memory belongs to', () => {
    expect(partKeyOf({ kind: 'project', ownerId: null, projectId: 7 })).toBe('p:7');
    expect(partKeyOf({ kind: 'personal', ownerId: 1, projectId: 7 })).toBe('u:1:7');
    expect(partKeyOf({ kind: 'personal', ownerId: 1, projectId: null })).toBe('g:1');
  });
});

describe('the cost bounds (SPEC 13.4)', () => {
  it('lets a query word stand for itself and at most 64 longer words, the ones the most memories hold', () => {
    const index = new SearchableMapIndex();
    // 100 longer words begin with `wor`. 64 of them are held by two memories, 36 by one: only the 64 commonest count.
    for (let i = 0; i < 100; i++) {
      const word = `wor${String(i).padStart(3, '0')}`;
      index.put(mem(`a-${i}`, { name: 'x', body: word }));
      if (i < MAX_EXPANSIONS) index.put(mem(`b-${i}`, { name: 'x', body: word }));
    }
    index.put(mem('plain', { body: 'wor' }));
    const found = ids(index, 'wor');
    expect(found).toContain('plain');
    expect(found.filter((id) => id.startsWith('a-'))).toHaveLength(MAX_EXPANSIONS);
    expect(found.filter((id) => id.startsWith('b-'))).toHaveLength(MAX_EXPANSIONS);
    expect(found.some((id) => id === 'a-99')).toBe(false);
    // The word itself is never dropped by the cap.
    index.put(mem('exact-only', { body: 'wor099 wor099' }));
    expect(ids(index, 'wor099')).toContain('exact-only');
  });

  it('cuts the indexed text of one memory at its cap, the body first and the resources in their order, and keeps the name and the summaries whole', () => {
    const index = new SearchableMapIndex({ textChars: 40, postings: 1000 });
    const resources = [
      { name: 'first resource', description: 'about the first', content: 'insidefirst' },
      { name: 'second resource', description: 'about the second', content: 'insidesecond ' + 'filler '.repeat(20) + 'beyondthecap' },
      { name: 'third resource', description: 'about the third', content: 'insidethird' },
    ];
    // The body is 33 characters, so 7 are left for the resources' content, and the first resource takes them.
    index.put(mem('m', { name: 'the name', description: 'the description', body: 'bodystart ' + 'pad '.repeat(4) + 'bodyend', resources }));
    expect(index.stats()).toMatchObject({ memories: 1, capped: 1, trimmed: 0 });
    expect(ids(index, 'name')).toEqual(['m']);
    expect(ids(index, 'description')).toEqual(['m']);
    // A resource's name and description are found whatever the cap.
    expect(ids(index, 'third')).toEqual(['m']);
    expect(ids(index, 'about')).toEqual(['m']);
    expect(ids(index, 'bodyend')).toEqual(['m']);
    expect(ids(index, 'insidef')).toEqual(['m']);
    expect(ids(index, 'insidefirst')).toEqual([]);
    expect(ids(index, 'insidesecond')).toEqual([]);
    expect(ids(index, 'insidethird')).toEqual([]);
    expect(ids(index, 'beyondthecap')).toEqual([]);
    // A memory inside the cap is not marked capped.
    const roomy = new SearchableMapIndex();
    roomy.put(mem('m', { body: 'short' }));
    expect(roomy.stats().capped).toBe(0);
    expect(DEFAULT_LIMITS.textChars).toBeGreaterThan(10_000);
  });

  it('holds a memory by its short text once the server-wide budget is reached, finds it by its name still, and counts it', () => {
    const index = new SearchableMapIndex({ textChars: 10_000, postings: 20 });
    index.put(mem('first', { name: 'alpha', body: Array.from({ length: 15 }, (_, i) => `word${i}`).join(' ') }));
    expect(index.stats()).toMatchObject({ memories: 1, trimmed: 0 });
    const before = index.stats().postings;
    index.put(mem('second', { name: 'bravo', description: 'summary text', body: Array.from({ length: 30 }, (_, i) => `other${i}`).join(' ') }));
    expect(index.stats()).toMatchObject({ memories: 2, trimmed: 1 });
    expect(index.stats().postings - before).toBeLessThan(10);
    expect(ids(index, 'bravo')).toEqual(['second']);
    expect(ids(index, 'summary')).toEqual(['second']);
    expect(ids(index, 'other3')).toEqual([]);
    // Dropping the trimmed memory takes it out of the count, and so does replacing it.
    index.remove('second');
    expect(index.stats().trimmed).toBe(0);
    expect(index.stats().postings).toBe(before);
  });

  it('counts a word at most 127 times, so a memory of one repeated word cannot grow a score without bound', () => {
    const index = new SearchableMapIndex();
    for (let i = 0; i < 10; i++) index.put(mem(`f-${i}`, { name: `filler ${i}` }));
    index.put(mem('a', { name: 'x', body: 'spam '.repeat(127) }));
    index.put(mem('b', { name: 'x', body: 'spam '.repeat(5000) }));
    const scores = new Map(index.search(q('spam')).candidates.map((c) => [c.id, c.score]));
    expect(scores.get('b')!).toBeGreaterThan(0);
    expect(scores.get('b')!).toBeLessThan(scores.get('a')! * 1.5);
  });

  it('answers when the query is thousands of words long, weighing a bounded number of them', () => {
    const index = new SearchableMapIndex();
    for (let i = 0; i < 50; i++) index.put(mem(`m-${i}`, { name: `topic${i}`, body: `unique${i} common` }));
    const prompt = Array.from({ length: 3000 }, (_, i) => `unique${i % 60}`).join(' ');
    const result = index.search(q(prompt));
    expect(result.candidates.length).toBeGreaterThan(0);
  });
});

describe('the search library is imported by one file (#1399)', () => {
  const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const ROOT = path.join(SRC, '..', '..');
  const LIBRARIES = /\b(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](?:minisearch|lunr|fuse\.js|flexsearch|@orama\/orama|orama|elasticlunr|fast-fuzzy|flexsearch)(?:\/[^'"]*)?['"]/;
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return ['node_modules', 'dist', 'dist-dev', '.build-test', 'worktrees', '.git', 'coverage'].includes(e.name) ? [] : files(p);
      return /\.(?:ts|tsx|mjs|js|cjs)$/.test(e.name) ? [p] : [];
    });

  it('has no source file but memoryIndex.ts and chatIndex.ts (#1036) that imports a search library, in the server, the plugins, the frontend or the scripts', () => {
    const roots = ['server/src', 'plugin', 'frontend/src', 'scripts'].map((r) => path.join(ROOT, r));
    const offenders = roots
      .flatMap(files)
      .filter((f) => !f.endsWith('searchLibrary.guard.test.ts') && !f.endsWith(`${path.sep}memoryIndex.test.ts`))
      .filter((f) => LIBRARIES.test(readFileSync(f, 'utf8')))
      .map((f) => path.relative(ROOT, f).split(path.sep).join('/'))
      .sort();
    expect(offenders).toEqual(['server/src/brain/chatIndex.ts', 'server/src/brain/memoryIndex.ts']);
  });

  it('knows a search library import when it sees one', () => {
    for (const line of ["import M from 'minisearch';", "import S from 'minisearch/SearchableMap';", "const x = require('lunr');", "await import('fuse.js')", "import { create } from '@orama/orama';"]) expect(LIBRARIES.test(line), line).toBe(true);
    for (const line of ["import { x } from './minisearch.js';", "const a = 'minisearch is mentioned';", '// from "lunr" in a comment is still seen, which is fine']) expect(LIBRARIES.test(line), line).toBe(line.startsWith('//'));
  });
});

describe('the weight rule (#1399)', () => {
  it('fades by the half-life it was given, and by a new one from the next query', () => {
    const index = new SearchableMapIndex();
    const T = 1_800_000_000_000;
    index.setWeight('m1', { use: 0, vote: 10, at: T });
    const slow = index.weightAt('m1', T + 30 * 86_400_000);
    index.setWeightRule({ halfLifeMs: 86_400_000, useCap: 10 });
    const fast = index.weightAt('m1', T + 30 * 86_400_000);
    expect(slow).toBeGreaterThan(7);
    expect(fast).toBeLessThan(0.001);
  });
});
