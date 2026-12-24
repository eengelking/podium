// The interface of the brain's search index (#1399, SPEC 13.4 and 13.11, DECISIONS 81). The index holds words and the facts that filter and rank a memory, never decides who may read one (every page it ranks is re-checked through `Storage`),
// and is derived data: it can be thrown away and built again from the store. An implementation passes `indexContract.ts`, which asserts behavior and not scores, so another library can replace the first one by passing it too.
// This file imports no search library; the one implementation that does is `memoryIndex.ts`, and a test holds that.
import type { BrainReader, BrainType, IndexedMemory } from '../storage/brainRows.js';

/** At most this many words of a query or a whole prompt are used (SPEC 13.4, "The query words"). */
export const MAX_QUERY_WORDS = 12;
/** At most this many longer words stand for one query word, besides the word itself, the ones the most memories hold (SPEC 13.4, "Cost bounds"). */
export const MAX_EXPANSIONS = 64;
/** The most distinct words of a query that are weighed when choosing among more than 12: the first ones, so that a prompt of thousands of words costs a bounded amount. */
export const MAX_WORDS_WEIGHED = 256;
/** A query word of fewer characters than this matches only itself; from this many it also matches the words it begins. */
export const MIN_PREFIX = 3;

/** What weight moves a score by at most, either way: the relevance is multiplied by `1 + WEIGHT_REACH * tanh(w / 10)` (SPEC 13.4 step 3). */
export const WEIGHT_REACH = 0.5;
/** A memory the superseded rule applies to has its score multiplied by this (SPEC 13.4 step 4). */
export const SUPERSEDED_FACTOR = 0.5;

/** A memory's weight as the store keeps it: the use part, the vote part and when both were last faded to (SPEC 13.4, "Weight"). It is kept outside the text, so a use or a vote does not index the text again. */
export interface Weight {
  use: number;
  vote: number;
  /** When the parts were last faded to, in ms. */
  at: number;
}

/** The numbers of the weight rule: the half-life of a part and what uses alone can add. They are the Admin's settings (SPEC 13.9), so an index is made with them and told when they change. */
export interface WeightRule {
  halfLifeMs: number;
  useCap: number;
}

/** What an index spends: the text of one memory it reads, and the server-wide budget (SPEC 13.4, "Cost bounds"). */
export interface IndexLimits {
  /** The most characters of a memory's body and resource content that are indexed; what is past it is not found. A memory's name, description, tags and resource names and descriptions are always indexed. */
  textChars: number;
  /** The most words of memories the index holds, counted as one for each word in each memory (a posting). A memory that would take the index past it is indexed by its name, description, tags and resource names and descriptions only. */
  postings: number;
}

export interface IndexQuery {
  reader: BrainReader;
  /** What the searcher typed, or a whole prompt. It is never logged. */
  query: string;
  /** The time the query runs at, in ms: weights are faded to it, and a cursor pins it so that fading cannot skip or repeat a result. */
  at: number;
  type?: BrainType;
  kind?: 'personal' | 'project';
  /** A personal memory with no project. */
  globalOnly?: boolean;
  /** A memory is returned only if it carries every one of these. */
  tags?: string[];
  /** A memory is returned only if it holds this reference. */
  reference?: string;
  /** Memories the session rejected: left out of this session's searches. */
  exclude?: ReadonlySet<string>;
  /** Where the page starts: after the result with this score, change time and id, in the order of the results. */
  after?: { score: number; changed: number; id: string };
  limit: number;
}

export interface Candidate {
  id: string;
  /** Relevance times the weight factor times the superseded factor. Only for ordering within one answer. */
  score: number;
  /** When the memory last changed. */
  changed: number;
}

export interface IndexStats {
  /** Memories held. */
  memories: number;
  /** Distinct (word, memory) pairs held: what the budget counts. */
  postings: number;
  /** Memories whose body and resource content were cut at the per-memory cap. */
  capped: number;
  /** Memories held by their short text only because the budget was reached. */
  trimmed: number;
}

export interface MemoryIndex {
  /**
   * Adds a memory, or replaces it when it is held and `memory.rev` is higher than the one held (so that two updates that finish out of order cannot leave the older one), or whatever the counter when `force` is true.
   * Resolves with whether the index changed. A memory that changed its part (a project or Global) leaves the old one.
   */
  put(memory: IndexedMemory, o?: { force?: boolean }): boolean;
  /** Drops a memory and its edges. Its weight stays (see `forgetWeight`). */
  remove(id: string): void;
  /** The change counter a memory was indexed at, and undefined when it is not held. */
  revOf(id: string): number | undefined;
  /** Every memory held and the counter it was indexed at, for the check against the store. */
  revs(): Map<string, number>;
  /** `from` supersedes `to` (SPEC 13.2). The same edge again is the one that exists. */
  link(fromId: string, toId: string): void;
  /** Drops every edge that has the memory at either end. */
  unlink(id: string): void;
  /** Every edge held, for the check against the store. */
  links(): { fromId: string; toId: string }[];
  /** The memories held that supersede this one, which is what a result marks. */
  supersededBy(id: string): string[];
  /** Sets or replaces a memory's weight. A trashed memory keeps its weight here so that a list sorted by it can still answer (SPEC 13.11). */
  setWeight(id: string, weight: Weight): void;
  /** Drops a memory's weight, when the memory is purged. */
  forgetWeight(id: string): void;
  /** The weight faded to `at`: `min(use part, cap) + vote part`, each part faded by its half-life. 0 for a memory with none. */
  weightAt(id: string, at: number): number;
  /** Tells the index the Admin changed the weight rule, so it fades by the new half-life from the next query. */
  setWeightRule(rule: WeightRule): void;
  /** The best `limit` results after `after`, in the order of SPEC 13.4 (score, most recently changed, id), and whether there are more. */
  search(q: IndexQuery): { candidates: Candidate[]; more: boolean };
  stats(): IndexStats;
  /** Empties the index and the weights, for a rebuild. */
  clear(): void;
}
