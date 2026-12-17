// Chat's search in the console (#1036, mockup/podium-align-chat.html sections 6 to 8): the pure part, so each rule is tested without drawing. The server answers one audience per route and never
// mixes two in one answer (#1034), so the console asks each audience's route and merges what they answer here: pinned first, then the newest, then the id, the order every route already gives.
// Paging over the merged list: to show merged rows [offset, offset + size), each route is asked for its own first offset + size rows (in steps of at most 100, what one call may ask for), and the
// merge of those prefixes is exact for that window, because no row past a route's prefix can sort before the window's last row. What was read is kept for the search, so the next page asks each
// route only for the rows it has not sent yet. A merged list is paged to MERGE_MAX rows; past that the person narrows the search. The query text is sent in a POST body only: never in a URL, a log
// line or local storage.

/** The audience a route answers, as the server names it. */
type SearchAudience ="public" | "gchannel" | "conversation" | "direct" | "mygroup";

/** A result as the server answers it: the message now, after the server checked the reader may still read it. */
export interface SearchItem {
  id: string;
  audience: SearchAudience;
  /** The thread to open it in (the read-state key): `public`, `public:<name>`, `gch:<id>`, `convo:<id>`, `dm:<a>|<b>` or `group:<id>`. */
  thread: string;
  at: number;
  pinned: boolean;
  authorKind: "person" | "agent" | "reporter";
  /** `person:<id>`, `agent:<session id>` or `reporter:<key>`; null when the message carries no id. */
  author: string | null;
  authorName: string;
  text: string;
  editedAt: number | null;
  /** The root this message replies to (#1608), or null for a message of the main chat: a hit that is a reply opens its root's thread. Absent from an older server. */
  threadOf?: string | null;
}

/** One page of one audience's results. `total` counts the reader's own conversations of that audience only. */
export interface SearchPage {
  ok: true;
  audience: SearchAudience;
  items: SearchItem[];
  total: number;
  offset: number;
  limit: number;
}

/** The route of each audience, under `/api/fleet/respond/chat/search/`. */
export type SearchRoute = "public" | "my-group" | "dm" | "conversations" | "group-channels";

const ROUTE_OF:Record<SearchAudience, SearchRoute> = {
  public: "public",
  mygroup: "my-group",
  direct: "dm",
  conversation: "conversations",
  gchannel: "group-channels",
};

/** What one call sends: the search and its filters, by id and thread, never by a name. */
export interface SearchBody {
  query: string;
  conversation?: string;
  author?: { kind: "person"; id: number } | { kind: "agent"; sessionId: string };
  from?: number;
  to?: number;
  issue?: string;
  milestone?: string;
  offset: number;
  limit: number;
  /** An Admin's search of group channels they are not in: the channels, by id. */
  picked?: number[];
  /** Sent with `picked` only after the Admin accepted the warning. */
  confirm?: true;
}

/** A conversation chosen in the Conversation filter. `other` marks a group channel an Admin is not in: searching it asks first and tells its members. */
export interface ConversationChoice {
  thread: string;
  name: string;
  audience: SearchAudience;
  other?: { groupId: number; members: number };
}

/** An author chosen in the Author filter, by id. */
export type AuthorChoice = { kind: "person"; id: number; name: string } | { kind: "agent"; sessionId: string; name: string };

/** The filters as the person set them. Dates are the date inputs' own `YYYY-MM-DD`; `link` is the issue or milestone typed. */
export interface SearchFilters {
  conversations: ConversationChoice[];
  author: AuthorChoice | null;
  from: string;
  to: string;
  link: string;
}

export const NO_FILTERS: SearchFilters = { conversations: [], author: null, from: "", to: "", link: "" };

/** The Rows per page choices and the default, as the Pinned view has them. */
export const SEARCH_SIZES = [25, 50, 100] as const;
export const SEARCH_SIZE_DEFAULT = 50;
/** The most one call may ask for (the server's limit). */
export const CALL_MAX = 100;
/** The deepest the merged list is paged. */
export const MERGE_MAX = 1000;
/** The longest query the server reads. */
const QUERY_MAX = 1000;

/** An issue (`#1521`, `1521`) or a milestone (`v1.8`, `1.8`), read from what was typed; `bad` when it is neither; nothing when the field is empty. */
export function linkOf(typed: string): { issue: string } | { milestone: string } | { bad: true } | null {
  const t = typed.trim();
  if (!t) return null;
  // The same shapes the server accepts (chatIndexTypes.ts normalIssue, normalMilestone): a milestone has a dot, so `1521` is an issue and `1.8` a milestone.
  if (/^#?\d{1,7}$/.test(t)) return { issue: `#${t.replace(/^#/, "")}` };
  if (/^v?\d{1,3}(\.\d{1,3}){1,2}$/i.test(t)) return { milestone: `v${t.replace(/^v/i, "")}` };
  return { bad: true };
}

/** A date input's day as the start or the end of that day in the browser's time, in ms; null for an empty or unreadable one. */
export function dayMs(day: string, end: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return null;
  const d = end ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999) : new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

/** The filters checked: what is sent, and in words what is wrong with a field that is not sent. */
export interface AppliedFilters {
  author?: SearchBody["author"];
  from?: number;
  to?: number;
  issue?: string;
  milestone?: string;
  errors: { dates?: string; link?: string };
}

export function applied(f: SearchFilters): AppliedFilters {
  const out: AppliedFilters = { errors: {} };
  if (f.author) out.author = f.author.kind === "person" ? { kind: "person", id: f.author.id } : { kind: "agent", sessionId: f.author.sessionId };
  const from = dayMs(f.from, false);
  const to = dayMs(f.to, true);
  if (from !== null && to !== null && from > to) out.errors.dates = "From is after To. Choose a From date on or before the To date.";
  else {
    if (from !== null) out.from = from;
    if (to !== null) out.to = to;
  }
  const link = linkOf(f.link);
  if (link && "bad" in link) out.errors.link = "Type an issue such as #1521 or a milestone such as v1.8.";
  else if (link) Object.assign(out, link);
  return out;
}

/** Whether a search asks for anything: words, or a filter. A search with neither is the start page, and nothing is sent. */
export function asksForAnything(query: string, f: SearchFilters, a: AppliedFilters): boolean {
  return query.trim().length > 0 || f.conversations.length > 0 || a.author !== undefined || a.from !== undefined || a.to !== undefined || a.issue !== undefined || a.milestone !== undefined;
}

/** One route asked as part of a search: its route and what it adds to every call (a conversation, an Admin's picked channel). */
export interface SearchSource {
  key: string;
  route: SearchRoute;
  conversation?: string;
  picked?: number[];
}

/**
 * The routes a search asks. With no conversation chosen, every audience the person reads; with some, the route of each, narrowed to it. An Admin's picked group channel is a source of its own,
 * narrowed to that channel, so its results are that channel's and nothing else's.
 */
export function sourcesOf(f: SearchFilters): SearchSource[] {
  if (f.conversations.length === 0) {
    return (["public", "my-group", "dm", "conversations", "group-channels"] as const).map((route) => ({ key: route, route }));
  }
  return f.conversations.map((c) =>
    c.other ? { key: `picked:${c.other.groupId}`, route: "group-channels" as const, conversation: c.thread, picked: [c.other.groupId] } : { key: `in:${c.thread}`, route: ROUTE_OF[c.audience], conversation: c.thread },
  );
}

/** The group channels an Admin picked that they are not in, by id. */
export const pickedOf = (f: SearchFilters): number[] => f.conversations.flatMap((c) => (c.other ? [c.other.groupId] : []));

/** What one call to a source sends. */
export function bodyOf(query: string, a: AppliedFilters, s: SearchSource, offset: number, limit: number): SearchBody {
  const b: SearchBody = { query: query.slice(0, QUERY_MAX), offset, limit };
  if (s.conversation !== undefined) b.conversation = s.conversation;
  if (a.author) b.author = a.author;
  if (a.from !== undefined) b.from = a.from;
  if (a.to !== undefined) b.to = a.to;
  if (a.issue !== undefined) b.issue = a.issue;
  if (a.milestone !== undefined) b.milestone = a.milestone;
  if (s.picked) {
    b.picked = s.picked;
    b.confirm = true;
  }
  return b;
}

/** Compares ids as the server does, by UTF-16 code unit, never by locale. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The order of the merged list, the one every route gives within its own: pinned first, then the newest, then the id. */
export function compareHits(a: SearchItem, b: SearchItem): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  return b.at - a.at || byCodeUnit(a.id, b.id);
}

/** What is known of one source in a search: the rows read so far, how far the server's list was asked (a page may hold fewer rows than asked, when a hit was refused), and its total. */
export interface SourceRead {
  items: SearchItem[];
  next: number;
  total: number | null;
  error: unknown;
}

export const freshRead = (): SourceRead => ({ items: [], next: 0, total: null, error: null });

/** How many rows of a source the window ending at `end` needs, and whether they are all read. */
const needOf =(r: SourceRead, end: number): number => (r.total === null ? end : Math.min(end, r.total));
export const complete = (r: SourceRead, end: number): boolean => r.error === null && r.total !== null && r.next >= needOf(r, end);

/** The next call a source needs for the window ending at `end`, or null when it has what it needs. */
export function nextCall(r: SourceRead, end: number): { offset: number; limit: number } | null {
  if (r.error !== null || complete(r, end)) return null;
  const limit = Math.min(CALL_MAX, Math.max(1, needOf(r, end) - r.next));
  return { offset: r.next, limit };
}

/** A source's read with one page added. */
export function withPage(r: SourceRead, asked: { offset: number; limit: number }, page: SearchPage): SourceRead {
  const seen = new Set(r.items.map((i) => i.id));
  // A page that came back empty while the total says more (hits refused or gone) ends the source there, so the read cannot ask forever.
  const next = page.items.length === 0 ? Math.max(asked.offset + asked.limit, page.total) : asked.offset + asked.limit;
  return { items: [...r.items, ...page.items.filter((i) => !seen.has(i.id))], next, total: page.total, error: null };
}

/** The merged window [offset, offset + size) of every source's rows, with the total over every source that answered. */
export function mergedPage(reads: readonly SourceRead[], offset: number, size: number): { items: SearchItem[]; total: number } {
  const all = reads.flatMap((r) => (r.error === null ? r.items : [])).sort(compareHits);
  const total = reads.reduce((n, r) => n + (r.error === null ? (r.total ?? 0) : 0), 0);
  return { items: all.slice(offset, offset + size), total };
}

/** The issues and milestones a message names, read the way the server reads them for the filter (Q7, chatIndexTypes.ts): `#1521` or an issue link, and `v1.8`. Each once, issues first. */
export function refsOf(text: string): string[] {
  const out: string[] = [];
  const add = (ref: string) => void (out.includes(ref) || out.push(ref));
  for (const m of text.matchAll(/(?<![\w&/#])#(\d{1,7})(?!\w)|\/(?:issues|pull)\/(\d{1,7})(?!\w)/g)) add(`#${m[1] ?? m[2]}`);
  for (const m of text.matchAll(/(?<![\w.])v(\d{1,3}(?:\.\d{1,3}){1,2})(?!\w|\.\d)/gi)) add(`v${m[1]}`);
  return out;
}

/** The words of a query, lower case, as the parts to mark in a result. */
export function wordsOf(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length > 0))];
}

/** A piece of a result's text: marked when it is one of the words searched for. */
export interface TextPiece {
  text: string;
  hit: boolean;
}

/** How long a result's text is shown before it is cut to the part around the words. */
const EXCERPT_CHARS = 320;

/** Greek's final sigma, the one letter whose lower case depends on where it stands, is folded to the other sigma on both sides of a match. */
const foldSigma = (s: string): string => s.replace(/ς/g, "σ");

/**
 * A text in lower case, one character at a time, with where each of its code units came from in the text (`at`, one past the end last). A character's lower case can be longer than it ("İ" is "i̇"), so an
 * index into the lower case is never used on the text itself: it goes through `at`.
 */
function lowerMap(text: string): { low: string; at: number[] } {
  let low = "";
  const at: number[] = [];
  for (let i = 0; i < text.length; ) {
    const ch = String.fromCodePoint(text.codePointAt(i)!);
    const l = foldSigma(ch.toLowerCase());
    for (let k = 0; k < l.length; k++) at.push(i);
    low += l;
    i += ch.length;
  }
  at.push(text.length);
  return { low, at };
}

/** Where a word found at `j` of the lower case starts and ends in the text, or null when it starts or ends inside one character's lower case. */
function spanOf(at: readonly number[], j: number, length: number): { start: number; end: number } | null {
  const k = j + length;
  if ((j > 0 && at[j - 1] === at[j]) || at[k - 1] === at[k]) return null;
  return { start: at[j]!, end: at[k]! };
}

/** The first of the words that the lower case has at `j`, as its span in the text; null for none. */
function wordAt(low: string, at: readonly number[], j: number, words: readonly string[]): { start: number; end: number } | null {
  for (const w of words) {
    if (!low.startsWith(w, j)) continue;
    const span = spanOf(at, j, w.length);
    if (span) return span;
  }
  return null;
}

/**
 * A result's text as pieces, the words searched for marked, cut to the part around the first word found when it is long (with an ellipsis at each cut). Every piece is drawn as a text node. The words are
 * found in the lower case and marked where they are in the text, which is not the same index when a letter's lower case is longer than it.
 */
export function excerptOf(text: string, words: readonly string[]): { pieces: TextPiece[]; cut: boolean } {
  // An empty word would be found everywhere and mark nothing.
  const folded = words.map(foldSigma).filter((w) => w.length > 0);
  let start = 0;
  let end = text.length;
  if (text.length > EXCERPT_CHARS) {
    const { low, at } = lowerMap(text);
    const first = folded.reduce((best, w) => {
      const j = low.indexOf(w);
      return j >= 0 && (best < 0 || at[j]! < best) ? at[j]! : best;
    }, -1);
    start = Math.max(0, (first < 0 ? 0 : first) - 80);
    end = Math.min(text.length, start + EXCERPT_CHARS);
    start = Math.max(0, end - EXCERPT_CHARS);
  }
  const body = text.slice(start, end);
  const pieces: TextPiece[] = [];
  const { low, at } = lowerMap(body);
  let j = 0;
  let from = 0;
  while (j < low.length) {
    const i = at[j]!;
    // A word is marked only where one begins: not inside another word.
    const span = i === 0 || !/[\p{L}\p{N}_]/u.test(body[i - 1]!) ? wordAt(low, at, j, folded) : null;
    if (span) {
      if (from < span.start) pieces.push({ text: body.slice(from, span.start), hit: false });
      pieces.push({ text: body.slice(span.start, span.end), hit: true });
      from = span.end;
      j = at.indexOf(span.end, j);
    } else j += 1;
  }
  if (from < body.length) pieces.push({ text: body.slice(from), hit: false });
  if (start > 0) pieces.unshift({ text: "… ", hit: false });
  if (end < text.length) pieces.push({ text: " …", hit: false });
  return { pieces, cut: start > 0 || end < text.length };
}

/** What kind of conversation a thread is, in words. */
export function kindOf(thread: string): string {
  if (thread === "public" || thread.startsWith("public:")) return "Public channel";
  if (thread.startsWith("gch:")) return "Group channel";
  if (thread.startsWith("group:")) return "My group";
  if (thread.startsWith("convo:")) return "Conversation";
  if (thread.startsWith("dm:")) return "Direct message";
  return "Conversation";
}

/** The refusal code a route answered with, from its body's `reason`. */
export function reasonOf(err: unknown): string | null {
  const body = (err as { body?: Record<string, unknown> } | null)?.body;
  return body && typeof body.reason === "string" ? body.reason : null;
}
