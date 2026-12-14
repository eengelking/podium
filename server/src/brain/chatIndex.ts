// The first implementation of `ChatIndex` (#1036, board D13 and P1): the words of Chat's messages in MiniSearch's `SearchableMap`, a radix tree that stores words and finds them by prefix, one tree for each part.
// With `memoryIndex.ts` this is one of the two files that import a search library, and `memoryIndex.test.ts` fails any other that does. A part is one conversation, so a search reads whole parts and nothing else:
// which longer words a query word stands for, and every count, are worked out over the searched parts only, and a conversation the reader cannot read changes nothing they see. It stores no access rule;
// `ChatSearch` works out the parts from `Storage` for every query and re-checks every hit through `Storage`.
import SearchableMap from 'minisearch/SearchableMap';
import { byCodeUnit } from '../storage/brainRows.js';
import { CHAT_MAX_EXPANSIONS, CHAT_MAX_QUERY_WORDS, CHAT_MIN_PREFIX, type ChatHit, type ChatIndex, type ChatIndexLimits, type ChatIndexQuery, type ChatIndexStats, type IndexedChatMessage } from './chatIndexTypes.js';
import { tokenize } from './memoryIndex.js';

/**
 * The defaults of the two budgets. A message is at most 20,000 characters (the highest the Admin may allow), and the default allows 4,000, so the cap cuts only the longest. Four million pairs is about the words
 * of the 90 days Chat keeps by default for a busy server, and a few hundred megabytes at most.
 */
export const DEFAULT_CHAT_LIMITS: ChatIndexLimits = { textChars: 8_000, postings: 4_000_000 };

const codePoints = (word: string): number => [...word].length;

interface Entry {
  id: string;
  part: Part;
  rev: number;
  at: number;
  author: string | null;
  issues: string[];
  milestones: string[];
  /** The words it is held under, so removing it needs no text. */
  words: string[];
  capped: boolean;
  trimmed: boolean;
}

/** One conversation's messages and their words. */
class Part {
  readonly words = new SearchableMap<Set<Entry>>();
  readonly entries = new Map<string, Entry>();
  postings = 0;
  capped = 0;
  trimmed = 0;

  constructor(readonly key: string) {}

  /** The stored words a query word matches, with the messages holding each: itself, and from three characters every word it begins. */
  *matching(word: string): Generator<[string, Set<Entry>]> {
    if (codePoints(word) < CHAT_MIN_PREFIX) {
      const held = this.words.get(word);
      if (held) yield [word, held];
      return;
    }
    yield* this.words.atPrefix(word);
  }
}

export class SearchableMapChatIndex implements ChatIndex {
  private readonly parts = new Map<string, Part>();
  private readonly entries = new Map<string, Entry>();
  private postings = 0;

  constructor(private readonly limits: ChatIndexLimits = DEFAULT_CHAT_LIMITS) {}

  put(m: IndexedChatMessage, o?: { force?: boolean }): boolean {
    const was = this.entries.get(m.id);
    if (was && !o?.force && m.rev <= was.rev) return false;
    if (was) this.drop(was);
    const capped = m.text.length > this.limits.textChars;
    let words = [...new Set(tokenize(capped ? m.text.slice(0, this.limits.textChars) : m.text))];
    // Past the budget the message is held with no words: the filters still find it, and the figure says how many are.
    const trimmed = this.postings + words.length > this.limits.postings;
    if (trimmed) words = [];
    let part = this.parts.get(m.part);
    if (!part) {
      part = new Part(m.part);
      this.parts.set(m.part, part);
    }
    const entry: Entry = { id: m.id, part, rev: m.rev, at: m.at, author: m.author, issues: [...m.issues], milestones: [...m.milestones], words, capped: capped && !trimmed, trimmed };
    for (const word of words) part.words.fetch(word, () => new Set()).add(entry);
    part.entries.set(m.id, entry);
    part.postings += words.length;
    if (entry.capped) part.capped += 1;
    if (trimmed) part.trimmed += 1;
    this.entries.set(m.id, entry);
    this.postings += words.length;
    return true;
  }

  /** Takes an entry out of its part and its words. A part left with no message goes. */
  private drop(entry: Entry): void {
    const part = entry.part;
    for (const word of entry.words) {
      const held = part.words.get(word);
      held?.delete(entry);
      if (held?.size === 0) part.words.delete(word);
    }
    part.entries.delete(entry.id);
    part.postings -= entry.words.length;
    if (entry.capped) part.capped -= 1;
    if (entry.trimmed) part.trimmed -= 1;
    this.entries.delete(entry.id);
    this.postings -= entry.words.length;
    if (part.entries.size === 0) this.parts.delete(part.key);
  }

  remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry) this.drop(entry);
  }

  removePart(key: string): number {
    const part = this.parts.get(key);
    if (!part) return 0;
    const n = part.entries.size;
    for (const entry of [...part.entries.values()]) this.drop(entry);
    return n;
  }

  revOf(id: string): number | undefined {
    return this.entries.get(id)?.rev;
  }

  revs(key: string): Map<string, number> {
    return new Map([...(this.parts.get(key)?.entries.values() ?? [])].map((e) => [e.id, e.rev]));
  }

  stats(keys?: readonly string[]): ChatIndexStats {
    if (!keys) {
      let capped = 0;
      let trimmed = 0;
      for (const part of this.parts.values()) (capped += part.capped), (trimmed += part.trimmed);
      return { messages: this.entries.size, postings: this.postings, capped, trimmed };
    }
    const out: ChatIndexStats = { messages: 0, postings: 0, capped: 0, trimmed: 0 };
    for (const part of this.partsOf(keys)) {
      out.messages += part.entries.size;
      out.postings += part.postings;
      out.capped += part.capped;
      out.trimmed += part.trimmed;
    }
    return out;
  }

  clear(): void {
    this.parts.clear();
    this.entries.clear();
    this.postings = 0;
  }

  private partsOf(keys: readonly string[]): Part[] {
    return [...new Set(keys)].flatMap((key) => this.parts.get(key) ?? []);
  }

  /**
   * The messages of the parts that hold a query word: the word itself, and at most `CHAT_MAX_EXPANSIONS` longer words it begins, the ones the most messages of these parts hold (then by the word, so the choice is
   * total). Only the searched parts count, so the choice is the same whatever else the index holds.
   */
  private holding(parts: Part[], word: string): Set<Entry> {
    const found = new Map<string, Set<Entry>[]>();
    for (const part of parts) {
      for (const [stored, held] of part.matching(word)) {
        const list = found.get(stored);
        if (list) list.push(held);
        else found.set(stored, [held]);
      }
    }
    const longer = [...found.keys()].filter((stored) => stored !== word);
    if (longer.length > CHAT_MAX_EXPANSIONS) {
      const count = (stored: string): number => found.get(stored)!.reduce((sum, held) => sum + held.size, 0);
      longer.sort((a, b) => count(b) - count(a) || byCodeUnit(a, b));
      for (const dropped of longer.slice(CHAT_MAX_EXPANSIONS)) found.delete(dropped);
    }
    const out = new Set<Entry>();
    for (const list of found.values()) for (const held of list) for (const entry of held) out.add(entry);
    return out;
  }

  private passes(e: Entry, q: ChatIndexQuery): boolean {
    if (q.author !== undefined && e.author !== q.author) return false;
    if (q.from !== undefined && e.at < q.from) return false;
    if (q.to !== undefined && e.at > q.to) return false;
    if (q.issue !== undefined && !e.issues.includes(q.issue)) return false;
    return q.milestone === undefined || e.milestones.includes(q.milestone);
  }

  search(q: ChatIndexQuery): ChatHit[] {
    const parts = this.partsOf(q.parts);
    const words = [...new Set(tokenize(q.query))].slice(0, CHAT_MAX_QUERY_WORDS);
    let matched: Iterable<Entry>;
    if (words.length === 0) matched = parts.flatMap((part) => [...part.entries.values()]);
    else {
      // Every word must be held: the smallest set first, and each next one only narrows it.
      const sets = words.map((word) => this.holding(parts, word)).sort((a, b) => a.size - b.size);
      matched = [...sets[0]!].filter((entry) => sets.every((set) => set.has(entry)));
    }
    const hits: ChatHit[] = [];
    for (const entry of matched) if (this.passes(entry, q)) hits.push({ id: entry.id, part: entry.part.key, at: entry.at });
    return hits.sort((a, b) => b.at - a.at || byCodeUnit(a.id, b.id));
  }
}
