// The ranking of SPEC 13.4 in the smallest form that can be checked and measured (#1387, DECISIONS 81). It is a proof, not the
// MemoryIndex (#1399). The only part of MiniSearch it uses is the documented export `minisearch/SearchableMap`, a radix tree that
// finds stored words by prefix. scripts/minisearch-check.mjs asserts its behavior and scripts/brain-ranking-bench.mjs measures it.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

/** The fields by weight. `b` is BM25's length normalization: none for the name and tags, which are short and bounded. */
export const STREAMS = [
  { fields: ["name", "tags"], weight: 3, b: 0 },
  { fields: ["description", "resourceNames"], weight: 2, b: 0.7 },
  { fields: ["body"], weight: 1, b: 0.7 },
  { fields: ["resourceContent"], weight: 0.5, b: 0.7 },
];
/** BM25+: how fast repeats of a word stop adding, and what one occurrence is worth at least. */
export const K = 1.2;
export const FLOOR = 0.5;
/** What a stored word is worth when the query word is only its beginning. */
export const PREFIX_WEIGHT = 0.375;
export const MAX_QUERY_WORDS = 12;
/** The most longer words one query word stands for. */
export const MAX_EXPANSIONS = 64;
// A word's count in each of the four streams is packed into one small integer, seven bits each, and stops at 127.
const BITS = 7;
export const CAP = 2 ** BITS - 1;

/** SPEC 13.4 step 1: NFKC, lowercase, split on anything but a letter, a digit or a combining mark, cut at 40 code points. */
export function tokenize(text) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .split(/[^\p{L}\p{Nd}\p{M}]+/u)
    .filter(Boolean)
    .map((word) => (word.length > 40 ? [...word].slice(0, 40).join("") : word));
}

/**
 * One part of the index, cut along an access boundary: a project's memories, one person's memories of one project, or one person's
 * Global memories. A search reads whole parts, so each part keeps its own counters and no memory is walked to count them.
 */
export class Part {
  constructor(SearchableMap) {
    this.words = new SearchableMap();
    this.entries = new Map();
    this.totals = STREAMS.map(() => 0);
  }

  add(memory) {
    if (this.entries.has(memory.id)) throw new Error(`already indexed: ${memory.id}`);
    const counts = new Map();
    const lengths = STREAMS.map(({ fields }, stream) => {
      const found = fields.flatMap((field) => tokenize([memory[field]].flat().join(" ")));
      for (const word of found) {
        const packed = counts.get(word) ?? 0;
        counts.set(word, ((packed >> (BITS * stream)) & CAP) < CAP ? packed + (1 << (BITS * stream)) : packed);
      }
      return found.length;
    });
    // The entry keeps the postings it is in, so removing it needs no text.
    const entry = { id: memory.id, changed: memory.changed ?? 0, tags: [memory.tags ?? []].flat(), lengths, postings: [] };
    for (const [word, packed] of counts) {
      const posting = this.words.fetch(word, () => ({ word, entries: new Map() }));
      posting.entries.set(entry, packed);
      entry.postings.push(posting);
    }
    lengths.forEach((length, stream) => (this.totals[stream] += length));
    this.entries.set(memory.id, entry);
  }

  remove(id) {
    const entry = this.entries.get(id);
    if (!entry) return;
    for (const posting of entry.postings) {
      posting.entries.delete(entry);
      if (posting.entries.size === 0) this.words.delete(posting.word);
    }
    entry.lengths.forEach((length, stream) => (this.totals[stream] -= length));
    this.entries.delete(id);
  }

  /** The stored words a query word matches: itself, and from 3 characters every word it begins. */
  *matching(word) {
    if ([...word].length < 3) {
      const posting = this.words.get(word);
      if (posting) yield posting;
      return;
    }
    for (const [, posting] of this.words.atPrefix(word)) yield posting;
  }
}

/** BM25+ for each stream on its own, times the stream's weight, summed. The rarity of the word is applied by the caller. */
function acrossStreams(packed, lengths, averages) {
  let sum = 0;
  for (let stream = 0; stream < STREAMS.length; stream += 1) {
    const count = (packed >> (BITS * stream)) & CAP;
    if (!count) continue;
    const { weight, b } = STREAMS[stream];
    const norm = 1 - b + (b * lengths[stream]) / averages[stream];
    sum += weight * (FLOOR + (count * (K + 1)) / (count + K * norm));
  }
  return sum;
}

/** How many memories of the parts hold the word itself. */
const holding = (parts, word) => parts.reduce((sum, part) => sum + (part.words.get(word)?.entries.size ?? 0), 0);

/**
 * The query words a search uses, from a query or a whole prompt: repeats and words that match nothing dropped. Up to 12 words are
 * all used. Only when there are more are words that most memories hold passed over, when others remain, and of the rest the 12
 * that the fewest memories hold are taken.
 */
export function chooseWords(parts, query) {
  const size = parts.reduce((sum, part) => sum + part.entries.size, 0);
  const found = [...new Set(tokenize(query))].filter((word) => parts.some((part) => !part.matching(word).next().done));
  // A query that fits keeps every word: leaving one out is a way of choosing among too many, never of dropping.
  if (found.length <= MAX_QUERY_WORDS) return found;
  const held = new Map(found.map((word) => [word, holding(parts, word)]));
  const telling = found.filter((word) => held.get(word) <= size / 2);
  // The sort is stable, so words held equally often keep the order of the query.
  return (telling.length ? telling : found).sort((a, b) => held.get(a) - held.get(b)).slice(0, MAX_QUERY_WORDS);
}

/** The stored words one query word stands for, with their postings: itself, and at most `cap` longer words, the commonest first. */
export function expansions(parts, word, cap = MAX_EXPANSIONS) {
  const found = new Map();
  for (const part of parts) {
    for (const posting of part.matching(word)) {
      if (!found.has(posting.word)) found.set(posting.word, []);
      found.get(posting.word).push(posting);
    }
  }
  const longer = [...found.keys()].filter((stored) => stored !== word);
  if (longer.length > cap) {
    const held = new Map(longer.map((stored) => [stored, found.get(stored).reduce((sum, posting) => sum + posting.entries.size, 0)]));
    longer.sort((a, b) => held.get(b) - held.get(a) || byId(a, b));
    for (const dropped of longer.slice(cap)) found.delete(dropped);
  }
  return found;
}

/** For one query word, what each memory's best matching stored word is worth. */
function bestMatches(parts, word, averages, cap) {
  const best = new Map();
  for (const [stored, postings] of expansions(parts, word, cap)) {
    const exactness = stored === word ? 1 : PREFIX_WEIGHT;
    for (const posting of postings) {
      for (const [entry, packed] of posting.entries) {
        const value = exactness * acrossStreams(packed, entry.lengths, averages);
        if (value > (best.get(entry) ?? 0)) best.set(entry, value);
      }
    }
  }
  return best;
}

/**
 * The relevance of the memories in `parts` to `query`, unsorted. The caller passes the parts this search may read and no other, and
 * the statistics are the sums of their counters. `filter` is the searcher's own choice and changes no score. With no query word
 * every memory scores 1.
 */
export function search(parts, query, { filter = () => true, cap = MAX_EXPANSIONS } = {}) {
  const size = parts.reduce((sum, part) => sum + part.entries.size, 0);
  const averages = STREAMS.map((_, stream) => parts.reduce((sum, part) => sum + part.totals[stream], 0) / (size || 1) || 1);
  const scores = new Map();
  if (!tokenize(query).length) for (const part of parts) for (const entry of part.entries.values()) scores.set(entry, 1);
  for (const word of chooseWords(parts, query)) {
    const best = bestMatches(parts, word, averages, cap);
    // One rarity for the query word: how many memories hold any stored word it matches, in any field.
    const rarity = Math.log(1 + (size - best.size + 0.5) / (best.size + 0.5));
    for (const [entry, value] of best) scores.set(entry, (scores.get(entry) ?? 0) + rarity * value);
  }
  return [...scores].filter(([entry]) => filter(entry)).map(([entry, score]) => ({ id: entry.id, score, changed: entry.changed, tags: entry.tags }));
}

// ---------------------------------------------------------------- shared by the check and the measurement

/** The copy of MiniSearch installed in `folder`, loaded by its documented export names, or null when there is none. */
export function loadLibrary(folder) {
  const root = folder ? join(resolve(folder), "node_modules", "minisearch") : "";
  if (!folder || !existsSync(join(root, "package.json"))) return null;
  const require = createRequire(join(resolve(folder), "from-here.js"));
  return { root, MiniSearch: require("minisearch"), SearchableMap: require("minisearch/SearchableMap") };
}

/** The options that give the MiniSearch class the same tokenizer, fields and weights, for comparison with its own ranking. */
export function libraryOptions() {
  const weights = STREAMS.flatMap(({ fields, weight }) => fields.map((field) => [field, weight]));
  return {
    fields: weights.map(([field]) => field),
    storeFields: ["tags", "changed"],
    tokenize,
    processTerm: (term) => term,
    searchOptions: { boost: Object.fromEntries(weights), prefix: (term) => [...term].length >= 3 },
  };
}

/** A memory with every field present, which MiniSearch's averages need. */
export const memory = (id, fields = {}) => ({ id, name: "", tags: "", description: "", resourceNames: "", body: "", resourceContent: "", changed: 0, ...fields });

/** A fixed pseudo-random source (mulberry32), so that a run builds the same fixtures every time. */
export function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Ids in code unit order, the same on every machine. */
export function byId(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
