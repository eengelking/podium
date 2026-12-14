// The interface of Chat's search index (#1036, board D13 and P1). The index holds the words of the messages and the facts a search filters on, and never decides who may read a message: it is cut into parts along the
// conversations (one part for each channel, group channel, conversation, My group and each owner's Direct Message), a search reads only the parts it is given, and the service works those out from `Storage` for every
// query and re-checks every hit through `Storage` before it answers. The index is derived data: it can be thrown away and read again from the stores. An implementation passes `chatIndexContract.ts`, which asserts
// behavior, so another library can replace the first one by passing it too.
// This file imports no search library; the one implementation that does is `chatIndex.ts`, and a test holds that.

/** At most this many words of a query are used; a message must hold every one of them. */
export const CHAT_MAX_QUERY_WORDS = 12;
/** At most this many longer words stand for one query word, besides the word itself: the ones the most messages of the searched parts hold. */
export const CHAT_MAX_EXPANSIONS = 64;
/** A query word of fewer characters than this matches only itself; from this many it also matches the words it begins. */
export const CHAT_MIN_PREFIX = 3;

/** One message as the index holds it. A tombstone (a message its author deleted) is never put: the service removes it. */
export interface IndexedChatMessage {
  /** The message's id, unique across every audience (`pub_`, `grp_`, `gch`'s, `cmg_` or a Direct Message's). */
  id: string;
  /** The part it belongs to: the thread it is read under (`public`, `public:<name>`, `group:<id>`, `gch:<id>`, `convo:<id>`), or for a Direct Message its thread and its owner (`dm:<a>|<b>@<people.id>`). */
  part: string;
  /** Its change counter: a later version replaces an earlier one, and an older one that arrives late is ignored. */
  rev: number;
  /** When it was written, in ms: the order of results and the From and To filters. */
  at: number;
  /** Who wrote it, by id and never by name: `person:<people.id>`, `agent:<session id>` or `reporter:<key>`, or null when no id is known. */
  author: string | null;
  text: string;
  /** The issues it names (`#1521` in its text or its issue field), each as its number with no `#`. */
  issues: string[];
  /** The milestones it names (`v1.8` in its text or its milestone field), each as the version with no `v`. */
  milestones: string[];
}

/** What an index spends: the text of one message it reads, and the server-wide budget. */
export interface ChatIndexLimits {
  /** The most characters of a message that are indexed; what is past it is not found. */
  textChars: number;
  /** The most (word, message) pairs the index holds. A message that would take it past them is held with no words: it is found by the filters alone. */
  postings: number;
}

export interface ChatIndexQuery {
  /** The parts to search: the reader's, as the service worked them out from `Storage` for this query. Nothing outside them is matched, counted or ranked. */
  parts: readonly string[];
  /** What the searcher typed. It is never logged. Empty matches every message of the parts that passes the filters. */
  query: string;
  /** `person:<id>`, `agent:<session id>` or `reporter:<key>`. */
  author?: string;
  /** Written at or after this time, in ms. */
  from?: number;
  /** Written at or before this time, in ms. */
  to?: number;
  /** An issue number with no `#`. */
  issue?: string;
  /** A version with no `v`. */
  milestone?: string;
}

export interface ChatHit {
  id: string;
  part: string;
  at: number;
}

export interface ChatIndexStats {
  /** Messages held. */
  messages: number;
  /** (word, message) pairs held: what the budget counts. */
  postings: number;
  /** Messages whose text was cut at the per-message cap. */
  capped: number;
  /** Messages held with no words because the budget was reached. */
  trimmed: number;
}

export interface ChatIndex {
  /** Adds a message, or replaces it when its `rev` is higher than the one held (or whatever the counter when `force`). Returns whether the index changed. A message that moved to another part leaves the old one. */
  put(message: IndexedChatMessage, o?: { force?: boolean }): boolean;
  /** Drops a message. */
  remove(id: string): void;
  /** Drops every message of a part. Returns how many. */
  removePart(part: string): number;
  /** The counter a message was indexed at, or undefined when it is not held. */
  revOf(id: string): number | undefined;
  /** Every message of a part and the counter it was indexed at, for the check against the store. */
  revs(part: string): Map<string, number>;
  /** Every message of the parts that holds each query word (itself, or from three characters a longer word it begins) and passes the filters: newest first, then by id, so the order is total. */
  search(q: ChatIndexQuery): ChatHit[];
  /** What the index holds: all of it, or only the parts given, so a figure shown to a reader never counts a conversation they cannot read. */
  stats(parts?: readonly string[]): ChatIndexStats;
  /** Empties the index. */
  clear(): void;
}

const ISSUE_IN_TEXT = /(?<![\w&/#])#(\d{1,7})(?!\w)|\/(?:issues|pull)\/(\d{1,7})(?!\w)/g;
const MILESTONE_IN_TEXT = /(?<![\w.])v(\d{1,3}(?:\.\d{1,3}){1,2})(?!\w|\.\d)/gi;

/** An issue as a filter or a field gives it (`#1521` or `1521`), as its number; null when it is not one. */
export function normalIssue(raw: string): string | null {
  const m = /^#?(\d{1,7})$/.exec(raw.trim());
  return m ? String(Number(m[1])) : null;
}

/** A milestone as a filter or a field gives it (`v1.8`, `V1.8` or `1.8`), as the version with no `v`; null when it is not one. */
export function normalMilestone(raw: string): string | null {
  const m = /^v?(\d{1,3}(?:\.\d{1,3}){1,2})$/i.exec(raw.trim());
  return m ? m[1]!.split('.').map(Number).join('.') : null;
}

/**
 * The issues and milestones a message names (Q7): `#1521` or a link to `/issues/1521` in its text, `v1.8` or `v1.8.2` in its text (a patch release names its minor too, so `v1.8.2` is found under `v1.8`), and the
 * issue and milestone fields a channel message carries. Each once, in the order found.
 */
export function chatReferences(text: string, fields: { issue?: string | null; milestone?: string | null } = {}): { issues: string[]; milestones: string[] } {
  const issues = new Set<string>();
  const milestones = new Set<string>();
  for (const m of text.matchAll(ISSUE_IN_TEXT)) issues.add(String(Number(m[1] ?? m[2])));
  for (const m of text.matchAll(MILESTONE_IN_TEXT)) {
    const v = normalMilestone(m[1]!)!;
    milestones.add(v);
    const parts = v.split('.');
    if (parts.length === 3) milestones.add(parts.slice(0, 2).join('.'));
  }
  const issue = fields.issue ? normalIssue(fields.issue) : null;
  if (issue) issues.add(issue);
  const milestone = fields.milestone ? normalMilestone(fields.milestone) : null;
  if (milestone) milestones.add(milestone);
  return { issues: [...issues], milestones: [...milestones] };
}
