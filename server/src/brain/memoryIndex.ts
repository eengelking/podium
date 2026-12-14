// The first implementation of `MemoryIndex` (#1399, SPEC 13.4, DECISIONS 81): Podium's own ranking over MiniSearch's `SearchableMap`, a radix tree that stores words and finds them by prefix. This and Chat's index (`chatIndex.ts`, #1036) are
// the only files that import a search library, and `memoryIndex.test.ts` fails any other that does. MiniSearch's own scoring is not used: it cannot score one index with the statistics of another, which a search over several parts needs, and it can let a body match or
// stuffed words beat a name match (DECISIONS 81, "Checked against the library"). It stores no access rule: the parts are cut along them, a search reads whole parts, and `BrainSearch` re-checks every page through `Storage`.
import SearchableMap from 'minisearch/SearchableMap';
import type { BrainReader, IndexedMemory } from '../storage/brainRows.js';
import { byCodeUnit } from '../storage/brainRows.js';
import {
  MAX_EXPANSIONS, MAX_QUERY_WORDS, MAX_WORDS_WEIGHED, MIN_PREFIX, SUPERSEDED_FACTOR, WEIGHT_REACH,
  type Candidate, type IndexLimits, type IndexQuery, type IndexStats, type MemoryIndex, type Weight, type WeightRule,
} from './indexTypes.js';

/** The field groups, by weight. `b` is BM25's length normalization: none for the name and tags, which are short and bounded, so a long name cannot lose to a short body. */
const STREAMS = [
  /** name, tags */ { weight: 3, b: 0 },
  /** description, resource names and descriptions */ { weight: 2, b: 0.7 },
  /** body */ { weight: 1, b: 0.7 },
  /** resource content */ { weight: 0.5, b: 0.7 },
] as const;
/** BM25+: how fast repeats of a word stop adding, and what one occurrence is worth at least. */
const K = 1.2;
const FLOOR = 0.5;
/** What a stored word is worth when the query word is only its beginning. */
const PREFIX_WEIGHT = 0.375;
// A word's count in each of the four streams is packed into one small integer, seven bits each, and stops at 127.
const BITS = 7;
const CAP = 2 ** BITS - 1;
/** The longest word kept, in code points. */
const WORD_MAX = 40;
const DAY_MS = 86_400_000;

/** The defaults of the two budgets, from the measurement of #1399 (SPEC 13.4, "Cost bounds"). */
export const DEFAULT_LIMITS: IndexLimits = { textChars: 20_000, postings: 6_000_000 };
const DEFAULT_RULE: WeightRule = { halfLifeMs: 90 * DAY_MS, useCap: 10 };

/** SPEC 13.4 step 1: NFKC, lowercase, split on anything but a letter, a digit or a combining mark, each word cut at 40 code points. */
export function tokenize(text: string): string[] {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{Nd}\p{M}]+/u)
    .filter(Boolean)
    .map((word) => (word.length > WORD_MAX ? [...word].slice(0, WORD_MAX).join('') : word));
}

const codePoints = (word: string): number => [...word].length;

interface Posting {
  word: string;
  /** The memories holding the word, each with its four counts packed. */
  entries: Map<Entry, number>;
}

interface Entry {
  id: string;
  part: Part;
  rev: number;
  changed: number;
  kind: string;
  type: string;
  global: boolean;
  tags: string[];
  references: string[];
  /** The words of each stream, for the statistics. */
  lengths: number[];
  /** The postings it is in, so that removing it needs no text. */
  postings: Posting[];
  capped: boolean;
  trimmed: boolean;
}

/**
 * One part of the index, cut along an access boundary: a project's memories, one person's memories of one project, or one person's Global memories. Each keeps its number of memories and the total length of each stream, so a search
 * sums counters and walks no memory to count them.
 */
class Part {
  readonly words = new SearchableMap<Posting>();
  readonly entries = new Map<string, Entry>();
  readonly totals = STREAMS.map(() => 0);

  constructor(readonly key: string, readonly owner: number | null) {}

  /** The stored words a query word matches: itself, and from 3 characters every word it begins. */
  *matching(word: string): Generator<Posting> {
    if (codePoints(word) < MIN_PREFIX) {
      const posting = this.words.get(word);
      if (posting) yield posting;
      return;
    }
    for (const [, posting] of this.words.atPrefix(word)) yield posting;
  }
}

/** The part a memory belongs to: the project's, a person's own of a project, or a person's Global ones. */
export function partKeyOf(m: { kind: string; ownerId: number | null; projectId: number | null }): string {
  if (m.kind === 'project') return `p:${m.projectId}`;
  return m.projectId === null ? `g:${m.ownerId}` : `u:${m.ownerId}:${m.projectId}`;
}

interface Text {
  streams: string[];
  capped: boolean;
}

/** The text of each stream. `short` leaves the body and the resources' content out. The body and the content together are cut at `cap` characters, the body first and the resources in their order. */
function textOf(m: IndexedMemory, cap: number, short: boolean): Text {
  const streams = [[m.name, ...m.tags].join(' '), [m.description, ...m.resources.flatMap((r) => [r.name, r.description])].join(' '), '', ''];
  if (short) return { streams, capped: false };
  let room = cap;
  let capped = false;
  const take = (text: string): string => {
    if (text.length > room) capped = true;
    const out = text.length <= room ? text : text.slice(0, room);
    room -= out.length;
    return out;
  };
  streams[2] = take(m.body);
  streams[3] = m.resources.map((r) => take(r.content)).join(' ');
  return { streams, capped };
}

/** A word's four counts packed in one integer, for each word of the streams, and the number of words of each stream. */
function countWords(streams: string[]): { counts: Map<string, number>; lengths: number[] } {
  const counts = new Map<string, number>();
  const lengths = streams.map((text, stream) => {
    const words = tokenize(text);
    for (const word of words) {
      const packed = counts.get(word) ?? 0;
      counts.set(word, ((packed >> (BITS * stream)) & CAP) < CAP ? packed + (1 << (BITS * stream)) : packed);
    }
    return words.length;
  });
  return { counts, lengths };
}

/** BM25+ for each stream on its own, times the stream's weight, summed. The rarity of the word is applied by the caller. */
function acrossStreams(packed: number, lengths: number[], averages: number[]): number {
  let sum = 0;
  for (let stream = 0; stream < STREAMS.length; stream += 1) {
    const count = (packed >> (BITS * stream)) & CAP;
    if (count === 0) continue;
    const { weight, b } = STREAMS[stream]!;
    const norm = 1 - b + (b * lengths[stream]!) / averages[stream]!;
    sum += weight * (FLOOR + (count * (K + 1)) / (count + K * norm));
  }
  return sum;
}

export class SearchableMapIndex implements MemoryIndex {
  private readonly parts = new Map<string, Part>();
  private readonly entries = new Map<string, Entry>();
  /** Each person's own parts, by person, so the console can read their own of every project. */
  private readonly ownParts = new Map<number, Set<string>>();
  private readonly supersedes = new Map<string, Set<string>>();
  private readonly supersededByIds = new Map<string, Set<string>>();
  private readonly weights = new Map<string, Weight>();
  private postings = 0;
  private cappedCount = 0;
  private trimmedCount = 0;

  constructor(private readonly limits: IndexLimits = DEFAULT_LIMITS, private rule: WeightRule = DEFAULT_RULE) {}

  put(m: IndexedMemory, o?: { force?: boolean }): boolean {
    // The weight is kept beside the words and is set whatever the counter says: it is read again from the store with the text, and the store's value is the latest one.
    if (m.weight) this.weights.set(m.id, { ...m.weight });
    const was = this.entries.get(m.id);
    if (was && !o?.force && m.rev <= was.rev) return false;
    if (was) this.drop(was);
    // Whole text first. When it would take the index past its budget, the memory is held by its short text, which is bounded by the fields' own limits.
    let text = textOf(m, this.limits.textChars, false);
    let counted = countWords(text.streams);
    let trimmed = false;
    if (this.postings + counted.counts.size > this.limits.postings) {
      text = textOf(m, this.limits.textChars, true);
      counted = countWords(text.streams);
      trimmed = true;
    }
    const key = partKeyOf(m);
    let part = this.parts.get(key);
    if (!part) {
      part = new Part(key, m.kind === 'personal' ? m.ownerId : null);
      this.parts.set(key, part);
      if (part.owner !== null) this.ownParts.set(part.owner, (this.ownParts.get(part.owner) ?? new Set()).add(key));
    }
    const entry: Entry = {
      id: m.id, part, rev: m.rev, changed: m.updatedAt, kind: m.kind, type: m.type, global: m.kind === 'personal' && m.projectId === null, tags: m.tags, references: m.references.map((r) => r.value),
      lengths: counted.lengths, postings: [], capped: text.capped, trimmed,
    };
    for (const [word, packed] of counted.counts) {
      const posting = part.words.fetch(word, () => ({ word, entries: new Map() }));
      posting.entries.set(entry, packed);
      entry.postings.push(posting);
    }
    counted.lengths.forEach((length, stream) => (part.totals[stream]! += length));
    part.entries.set(m.id, entry);
    this.entries.set(m.id, entry);
    this.postings += entry.postings.length;
    if (entry.capped) this.cappedCount += 1;
    if (entry.trimmed) this.trimmedCount += 1;
    return true;
  }

  /** Takes an entry out of its part, its words and the totals. A part left with no memory goes. */
  private drop(entry: Entry): void {
    const part = entry.part;
    for (const posting of entry.postings) {
      posting.entries.delete(entry);
      if (posting.entries.size === 0) part.words.delete(posting.word);
    }
    entry.lengths.forEach((length, stream) => (part.totals[stream]! -= length));
    part.entries.delete(entry.id);
    this.entries.delete(entry.id);
    this.postings -= entry.postings.length;
    if (entry.capped) this.cappedCount -= 1;
    if (entry.trimmed) this.trimmedCount -= 1;
    if (part.entries.size === 0) {
      this.parts.delete(part.key);
      if (part.owner !== null) {
        const own = this.ownParts.get(part.owner);
        own?.delete(part.key);
        if (own?.size === 0) this.ownParts.delete(part.owner);
      }
    }
  }

  remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry) this.drop(entry);
    this.unlink(id);
  }

  revOf(id: string): number | undefined {
    return this.entries.get(id)?.rev;
  }

  revs(): Map<string, number> {
    return new Map([...this.entries].map(([id, e]) => [id, e.rev]));
  }

  link(fromId: string, toId: string): void {
    this.supersedes.set(fromId, (this.supersedes.get(fromId) ?? new Set()).add(toId));
    this.supersededByIds.set(toId, (this.supersededByIds.get(toId) ?? new Set()).add(fromId));
  }

  unlink(id: string): void {
    for (const to of this.supersedes.get(id) ?? []) this.supersededByIds.get(to)?.delete(id);
    for (const from of this.supersededByIds.get(id) ?? []) this.supersedes.get(from)?.delete(id);
    this.supersedes.delete(id);
    this.supersededByIds.delete(id);
  }

  links(): { fromId: string; toId: string }[] {
    return [...this.supersedes].flatMap(([fromId, tos]) => [...tos].map((toId) => ({ fromId, toId })));
  }

  supersededBy(id: string): string[] {
    return [...(this.supersededByIds.get(id) ?? [])].filter((from) => this.supersedesHere(from, id)).sort(byCodeUnit);
  }

  private isSuperseded(id: string): boolean {
    for (const from of this.supersededByIds.get(id) ?? []) if (this.supersedesHere(from, id)) return true;
    return false;
  }

  /** Whether `from` is held and in the same part as `to`: an edge from a memory that is not in the index, or in another part, does not count (SPEC 13.4). */
  private supersedesHere(from: string, to: string): boolean {
    const a = this.entries.get(from);
    const b = this.entries.get(to);
    return a !== undefined && b !== undefined && a.part === b.part;
  }

  setWeight(id: string, weight: Weight): void {
    this.weights.set(id, { ...weight });
  }

  forgetWeight(id: string): void {
    this.weights.delete(id);
  }

  weightAt(id: string, at: number): number {
    const w = this.weights.get(id);
    if (!w) return 0;
    const fade = 0.5 ** (Math.max(0, at - w.at) / this.rule.halfLifeMs);
    return Math.min(w.use * fade, this.rule.useCap) + w.vote * fade;
  }

  setWeightRule(rule: WeightRule): void {
    this.rule = { ...rule };
  }

  stats(): IndexStats {
    return { memories: this.entries.size, postings: this.postings, capped: this.cappedCount, trimmed: this.trimmedCount };
  }

  clear(): void {
    this.parts.clear();
    this.entries.clear();
    this.ownParts.clear();
    this.supersedes.clear();
    this.supersededByIds.clear();
    this.weights.clear();
    this.postings = 0;
    this.cappedCount = 0;
    this.trimmedCount = 0;
  }

  /** The parts a reader may read, whole and no others (SPEC 13.4, "Several parts, one order"). */
  private partsOf(r: BrainReader): Part[] {
    const keys = new Set<string>();
    for (const project of r.memberOf) keys.add(`p:${project}`);
    if (r.console) for (const key of this.ownParts.get(r.personId) ?? []) keys.add(key);
    else {
      keys.add(`g:${r.personId}`);
      if (r.projectId !== null) keys.add(`u:${r.personId}:${r.projectId}`);
    }
    // A session reads only the project it works in, whatever the list says.
    return [...keys].filter((key) => r.console || !key.startsWith('p:') || key === `p:${r.projectId}`).flatMap((key) => this.parts.get(key) ?? []);
  }

  /** How many memories of the parts hold the word, or a word it begins, counting the most any one stored word is held by in each part. A query word that is only the beginning of longer words is held by the memories of the commonest of them. */
  private held(parts: Part[], word: string): number {
    let total = 0;
    for (const part of parts) {
      let most = 0;
      for (const posting of part.matching(word)) most = Math.max(most, posting.entries.size);
      total += most;
    }
    return total;
  }

  /**
   * The query words a search uses, from a query or a whole prompt: repeats and words that match nothing dropped. Up to 12 words are all used. Only when there are more are words that most memories hold passed over,
   * when others remain, and of the rest the 12 that the fewest memories hold are taken, a tie going to the earlier word. A word is held by the memories of the commonest stored word it matches (SPEC 13.4).
   */
  private chooseWords(parts: Part[], words: string[], size: number): string[] {
    const found = [...new Set(words)].filter((word) => parts.some((part) => !part.matching(word).next().done));
    // A query that fits keeps every word: leaving one out is a way of choosing among too many, never of dropping.
    if (found.length <= MAX_QUERY_WORDS) return found;
    const weighed = found.slice(0, MAX_WORDS_WEIGHED);
    const held = new Map(weighed.map((word) => [word, this.held(parts, word)]));
    const telling = weighed.filter((word) => held.get(word)! <= size / 2);
    // The sort is stable, so words held equally often keep the order of the query.
    return (telling.length > 0 ? telling : weighed).sort((a, b) => held.get(a)! - held.get(b)!).slice(0, MAX_QUERY_WORDS);
  }

  /** The stored words one query word stands for, with their postings: itself, and at most `MAX_EXPANSIONS` longer words, the commonest first. */
  private expansions(parts: Part[], word: string): Map<string, Posting[]> {
    const found = new Map<string, Posting[]>();
    for (const part of parts) {
      for (const posting of part.matching(word)) {
        const list = found.get(posting.word);
        if (list) list.push(posting);
        else found.set(posting.word, [posting]);
      }
    }
    const longer = [...found.keys()].filter((stored) => stored !== word);
    if (longer.length > MAX_EXPANSIONS) {
      const held = new Map(longer.map((stored) => [stored, found.get(stored)!.reduce((sum, posting) => sum + posting.entries.size, 0)]));
      longer.sort((a, b) => held.get(b)! - held.get(a)! || byCodeUnit(a, b));
      for (const dropped of longer.slice(MAX_EXPANSIONS)) found.delete(dropped);
    }
    return found;
  }

  /** For one query word, what each memory's best matching stored word is worth: the exact word in full and a longer one at 0.375, never their sum. */
  private bestMatches(parts: Part[], word: string, averages: number[]): Map<Entry, number> {
    const best = new Map<Entry, number>();
    for (const [stored, postings] of this.expansions(parts, word)) {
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

  /** The relevance of every memory of the parts to the words, unsorted, scored on the statistics of the parts together. With no query word every memory has a relevance of 1. */
  private relevance(parts: Part[], words: string[]): Map<Entry, number> {
    const size = parts.reduce((sum, part) => sum + part.entries.size, 0);
    const scores = new Map<Entry, number>();
    if (words.length === 0) {
      for (const part of parts) for (const entry of part.entries.values()) scores.set(entry, 1);
      return scores;
    }
    const averages = STREAMS.map((_, stream) => parts.reduce((sum, part) => sum + part.totals[stream]!, 0) / (size || 1) || 1);
    for (const word of this.chooseWords(parts, words, size)) {
      const best = this.bestMatches(parts, word, averages);
      // One rarity for the query word: how many memories hold any stored word it matches, in any field.
      const rarity = Math.log(1 + (size - best.size + 0.5) / (best.size + 0.5));
      for (const [entry, value] of best) scores.set(entry, (scores.get(entry) ?? 0) + rarity * value);
    }
    return scores;
  }

  /** The searcher's own choices and the session's rejections: filters over readable memories that change no score. */
  private passes(e: Entry, q: IndexQuery): boolean {
    if (q.exclude?.has(e.id)) return false;
    if (q.type !== undefined && e.type !== q.type) return false;
    if (q.kind !== undefined && e.kind !== q.kind) return false;
    if (q.globalOnly && !e.global) return false;
    if (q.tags && !q.tags.every((tag) => e.tags.includes(tag))) return false;
    return q.reference === undefined || e.references.includes(q.reference);
  }

  search(q: IndexQuery): { candidates: Candidate[]; more: boolean } {
    const parts = this.partsOf(q.reader);
    const relevance = this.relevance(parts, tokenize(q.query));
    const all: Candidate[] = [];
    for (const [entry, relevant] of relevance) {
      if (!this.passes(entry, q)) continue;
      const factor = 1 + WEIGHT_REACH * Math.tanh(this.weightAt(entry.id, q.at) / 10);
      all.push({ id: entry.id, score: relevant * factor * (this.isSuperseded(entry.id) ? SUPERSEDED_FACTOR : 1), changed: entry.changed });
    }
    all.sort(order);
    const from = q.after ? all.findIndex((c) => order(q.after!, c) < 0) : 0;
    const rest = from < 0 ? [] : all.slice(from);
    return { candidates: rest.slice(0, q.limit), more: rest.length > q.limit };
  }
}

/** The order of results: score, highest first, then most recently changed, then id, so it is total. */
function order(a: { score: number; changed: number; id: string }, b: { score: number; changed: number; id: string }): number {
  return b.score - a.score || b.changed - a.changed || byCodeUnit(a.id, b.id);
}
