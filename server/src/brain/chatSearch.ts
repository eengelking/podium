// Chat's search (#1036, board D8 to D13, P1, Q7): the in-process index of `chatIndex.ts`, fed from `Storage`, with no full-text search in any database and no search SQL in any adapter. There is one search for each
// audience (`searchPublic`, `searchGroupChannels`, `searchConversations`, `searchDirect`, `searchMyGroup`), so a route answers one audience and a Direct Message's text never comes back with a channel's (#1034).
//
// For every query the reader's parts are worked out from `Storage` (the public channels that exist, the group channels the person is a current member of and that are not archived, the conversations they are in
// now, their own Direct Messages and My group), only those parts are searched, and every count is over them alone (P1). Each hit of the page is then read again through `Storage`: a message that is gone or is a
// tombstone, or whose conversation the reader can no longer read, is not returned. Pinned messages come first, looked up through `Storage` at query time, then the newest, with the id breaking a tie.
//
// The index is derived data, read from the stores a part at a time: a part is read the first time a search needs it, then kept up by the stores' writes (`watchChatStore`, `watchPeerStore`) and compared with
// the store every 10 minutes. Query text is never logged, and nothing here logs a message.
import { silentLogger, type Logger } from '../logging/logger.js';
import { GENERAL, channelOfThread, channelThread, dmThread, groupChannelOfThread, groupChannelThreadOf, groupThread, publicThread } from '../fleet/chatTypes.js';
import type { MessageRow } from '../fleet/peerTypes.js';
import { chunksOf } from '../storage/batches.js';
import type { ChannelMessage, ChatStoreApi, ConversationMessage, PeerStoreApi, PeopleStoreApi, ReplyCounts } from '../storage/types.js';
import { SearchableMapChatIndex } from './chatIndex.js';
import { chatReferences, normalIssue, normalMilestone, type ChatHit, type ChatIndex, type ChatIndexStats, type IndexedChatMessage } from './chatIndexTypes.js';

/** How often each part held is compared with the store. */
const CHECK_EVERY_MS = 10 * 60_000;
/** Messages read from a store in one step. */
const READ_PAGE = 200;
/** What a page of results holds by default and at most (the Rows per page choices are 25, 50 and 100). */
const CHAT_PAGE_DEFAULT = 50;
const CHAT_PAGE_MAX = 100;
/** The furthest a page may start. */
const OFFSET_MAX = 10_000;
/** The longest query read: the rest is cut. */
const QUERY_CHARS_MAX = 1_000;
/** The most group channels an Admin may pick for one search. */
export const PICKED_MAX = 200;
/** A page whose hits the store put right is searched again, at most this many times in all. */
const ROUNDS = 3;
const ID_MAX = 128;

export type ChatSearchAudience = 'public' | 'gchannel' | 'conversation' | 'direct' | 'mygroup';

/** Who searches: a person by `people.id`, and whether they are an Admin. The admin secret (`personId` null) has no Chat to search and is refused. */
export interface ChatSearchReader {
  personId: number | null;
  admin: boolean;
}

export interface ChatSearchRequest {
  /** What the person typed. Never logged, never in a URL. */
  query: string;
  /** One conversation by its thread (`public`, `public:<name>`, `gch:<id>`, `convo:<id>`, `dm:<a>|<b>`, `group:<id>`), never by a name. It must be of the audience searched. */
  conversation?: string;
  /** Who wrote it: a person by `people.id` or an agent by session id, never by a name. */
  author?: { kind: 'person'; id: number } | { kind: 'agent'; sessionId: string };
  /** Written at or after, in ms. */
  from?: number;
  /** Written at or before, in ms. */
  to?: number;
  /** An issue, `#1521` or `1521`. */
  issue?: string;
  /** A milestone, `v1.8` or `1.8`. */
  milestone?: string;
  offset?: number;
  limit?: number;
}

/** A result: the message as its store has it now, after the check. */
export interface ChatSearchItem {
  id: string;
  audience: ChatSearchAudience;
  /** The thread to open it in (the read-state key). */
  thread: string;
  at: number;
  pinned: boolean;
  authorKind: 'person' | 'agent' | 'reporter';
  /** `person:<id>`, `agent:<session id>` or `reporter:<key>`; null when the message carries no id. */
  author: string | null;
  authorName: string;
  text: string;
  editedAt: number | null;
  /** The id of the root this message replies to in a thread (#1608), or null for a message of the main chat: the console opens the thread of a reply from it. */
  threadOf: string | null;
}

interface ChatSearchPage {
  audience: ChatSearchAudience;
  items: ChatSearchItem[];
  /** How many results there are in all, counted over the reader's own conversations only. */
  total: number;
  offset: number;
  limit: number;
}

export type ChatSearchOutcome = { ok: true; page: ChatSearchPage } | { ok: false; status: number; code: string; error: string };

/** The reads the search makes of `Storage`: Chat's stores, the Direct Messages' owner list, pages and one message, and a person. */
export interface ChatSearchStores {
  chat: ChatStoreApi;
  direct: Pick<PeerStoreApi['messages'], 'ownerConversations' | 'page' | 'threadPage' | 'replyCounts' | 'message'>;
  people: Pick<PeopleStoreApi, 'getPerson'>;
}

type ChatSearchRefusal = Extract<ChatSearchOutcome, { ok: false }>;
const refuse = (status: number, code: string, error: string): ChatSearchRefusal => ({ ok: false, status, code, error });
const invalid = (error: string): ChatSearchRefusal => refuse(400, 'invalid', error);

const convoThread = (id: string): string => `convo:${id}`;
/** A Direct Message's part: its thread and its owner, since each owner keeps their own copy of a conversation between people. */
const directPart = (thread: string, ownerId: number): string => `${thread}@${ownerId}`;

/** The audience a part or a thread is of, or null for one that is none of Chat's. */
function audienceOf(partOrThread: string): ChatSearchAudience | null {
  if (partOrThread === publicThread || partOrThread.startsWith(`${publicThread}:`)) return 'public';
  if (partOrThread.startsWith('gch:')) return 'gchannel';
  if (partOrThread.startsWith('convo:')) return 'conversation';
  if (partOrThread.startsWith('dm:')) return 'direct';
  if (partOrThread.startsWith('group:')) return 'mygroup';
  return null;
}

/** The thread a part is read under. */
function threadOfPart(part: string): string {
  return part.startsWith('dm:') ? part.slice(0, part.lastIndexOf('@')) : part;
}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** A message of any audience, as the search reads it: what the index takes and what a result shows. */
interface Read {
  indexed: IndexedChatMessage;
  item: Omit<ChatSearchItem, 'pinned'>;
}

function channelRead(part: string, m: ChannelMessage): Read | null {
  if (m.deletedAt !== null) return null;
  const author = m.authorKind === 'person' ? (m.authorId !== null ? `person:${m.authorId}` : null) : m.authorKind === 'reporter' ? `reporter:${m.authorRef}` : `agent:${m.authorRef}`;
  const authorKind = m.authorKind === 'person' ? 'person' : m.authorKind === 'reporter' ? 'reporter' : 'agent';
  return {
    indexed: { id: m.id, part, rev: m.updatedAt, at: m.createdAt, author, text: m.text, ...chatReferences(m.text, { issue: m.issue, milestone: m.milestone }) },
    item: { id: m.id, audience: audienceOf(part)!, thread: threadOfPart(part), at: m.createdAt, authorKind, author, authorName: m.authorName, text: m.text, editedAt: m.editedAt, threadOf: m.threadOf },
  };
}

function conversationRead(part: string, m: ConversationMessage): Read | null {
  if (m.deletedAt !== null) return null;
  const personRef = m.authorId ?? (/^\d{1,15}$/.test(m.authorRef) ? Number(m.authorRef) : null);
  const author = m.authorKind === 'person' ? (personRef !== null ? `person:${personRef}` : null) : `agent:${m.authorRef}`;
  return {
    indexed: { id: m.id, part, rev: m.updatedAt, at: m.createdAt, author, text: m.text, ...chatReferences(m.text) },
    item: { id: m.id, audience: 'conversation', thread: threadOfPart(part), at: m.createdAt, authorKind: m.authorKind, author, authorName: m.authorName, text: m.text, editedAt: m.editedAt, threadOf: m.threadOf },
  };
}

function directRead(part: string, m: MessageRow): Read | null {
  if (m.deletedAt !== null) return null;
  const author = m.author === 'person' ? (m.authorId !== null ? `person:${m.authorId}` : null) : `agent:${m.fromSession}`;
  return {
    indexed: { id: m.id, part, rev: Math.max(m.sentAt, m.editedAt ?? 0), at: m.sentAt, author, text: m.text, ...chatReferences(m.text) },
    item: { id: m.id, audience: 'direct', thread: threadOfPart(part), at: m.sentAt, authorKind: m.author, author, authorName: m.fromName, text: m.text, editedAt: m.editedAt, threadOf: m.threadOf },
  };
}

/** The filters of a request, checked. */
interface Filters {
  query: string;
  conversation?: string;
  author?: string;
  from?: number;
  to?: number;
  issue?: string;
  milestone?: string;
  offset: number;
  limit: number;
}

const wholeIn = (v: unknown, min: number, max: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

function filtersOf(audience: ChatSearchAudience, req: ChatSearchRequest): Filters | ChatSearchRefusal {
  if (typeof req.query !== 'string') return invalid('query must be a string.');
  const f: Filters = { query: req.query.slice(0, QUERY_CHARS_MAX), offset: req.offset ?? 0, limit: req.limit ?? CHAT_PAGE_DEFAULT };
  if (!wholeIn(f.offset, 0, OFFSET_MAX)) return invalid(`offset must be a whole number from 0 to ${OFFSET_MAX}.`);
  if (!wholeIn(f.limit, 1, CHAT_PAGE_MAX)) return invalid(`limit must be a whole number from 1 to ${CHAT_PAGE_MAX}.`);
  if (req.conversation !== undefined) {
    if (typeof req.conversation !== 'string' || req.conversation.length > 300 || audienceOf(req.conversation) !== audience || req.conversation.includes('@')) return invalid('conversation must be a thread of the conversations searched.');
    f.conversation = req.conversation;
  }
  if (req.author !== undefined) {
    const a = req.author;
    if (a?.kind === 'person' && wholeIn(a.id, 1, Number.MAX_SAFE_INTEGER)) f.author = `person:${a.id}`;
    else if (a?.kind === 'agent' && typeof a.sessionId === 'string' && a.sessionId.length > 0 && a.sessionId.length <= ID_MAX) f.author = `agent:${a.sessionId}`;
    else return invalid('author must be a person by id or an agent by session id.');
  }
  for (const key of ['from', 'to'] as const) {
    const v = req[key];
    if (v === undefined) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) return invalid(`${key} must be a time in ms.`);
    f[key] = v;
  }
  if (f.from !== undefined && f.to !== undefined && f.from > f.to) return invalid('from must not be after to.');
  if (req.issue !== undefined) {
    const issue = typeof req.issue === 'string' ? normalIssue(req.issue) : null;
    if (issue === null) return invalid('issue must be an issue number, such as #1521.');
    f.issue = issue;
  }
  if (req.milestone !== undefined) {
    const milestone = typeof req.milestone === 'string' ? normalMilestone(req.milestone) : null;
    if (milestone === null) return invalid('milestone must be a version, such as v1.8.');
    f.milestone = milestone;
  }
  return f;
}

/** Whether a request asks for anything: words, or a filter. An empty request answers no results rather than every message. */
const asksForAnything = (f: Filters): boolean =>
  f.query.trim().length > 0 || f.conversation !== undefined || f.author !== undefined || f.from !== undefined || f.to !== undefined || f.issue !== undefined || f.milestone !== undefined;

/**
 * Whether a request is well formed and asks for anything, read from the request alone: what a route checks before it records an Admin's search of group channels (#1036), so a request that would be
 * refused, or that would read nothing, records nothing and tells no one. `empty` is a request with no words and no filter, which answers no results.
 */
export function checkSearchRequest(audience: ChatSearchAudience, req: ChatSearchRequest): { ok: true; empty: boolean } | ChatSearchRefusal {
  const f = filtersOf(audience, req);
  return 'ok' in f ? f : { ok: true, empty: !asksForAnything(f) };
}

export class ChatSearch {
  /** The parts read into the index, and kept up from then on. */
  private readonly loaded = new Set<string>();
  /** Parts a write changed in a way that is not one message (a clear, a purge): read again before the next search of them. */
  private readonly stale = new Set<string>();
  /** The reads of a part in progress, so two searches of one part read it once. */
  private readonly syncs = new Map<string, Promise<void>>();
  /** Reads and updates run one after another, so that two that finish out of order cannot leave the older one. */
  private queue: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly stores: ChatSearchStores,
    private readonly logger: Logger = silentLogger,
    readonly index: ChatIndex = new SearchableMapChatIndex(),
  ) {}

  /** Starts the check of every part held against the store, every 10 minutes. Nothing is read until a search needs it. */
  start(): void {
    this.timer ??= setInterval(() => void this.check().catch(() => undefined), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** What the whole index holds, for the server's own figures. Never shown to a reader: a reader's figures are their own parts' (`total`). */
  status(): ChatIndexStats & { parts: number } {
    return { ...this.index.stats(), parts: this.loaded.size };
  }

  // ---- What the stores tell it ------------------------------------------------------------------------------------------------

  /** A message of `thread` was posted, edited or deleted: it is read again through `Storage` in every part of that thread held (a Direct Message's thread has one part for each owner). */
  noteMessage(thread: string, messageId: string): Promise<void> {
    const parts = this.loadedOf(thread);
    if (parts.length === 0) return Promise.resolve();
    return this.serial(async () => {
      for (const part of parts) await this.refreshOne(part, messageId);
    }).catch((err: unknown) => {
      for (const part of parts) this.stale.add(part);
      this.logger.warn('chat.search_update_failed', 'podium: a Chat message could not be read again for the search index', { reason: (err as Error).message });
    });
  }

  /** Many messages of `thread` changed at once (Remove all messages): its parts are read again before the next search of them. */
  noteThread(thread: string): void {
    for (const part of this.loadedOf(thread)) this.stale.add(part);
  }

  /** An agent session wrote a Direct Message and only its own end is known: every Direct Message part held that it is in is read again before the next search of it. */
  noteSession(sessionId: string): void {
    for (const part of this.loaded) {
      if (audienceOf(part) !== 'direct') continue;
      const ends = threadOfPart(part).slice('dm:'.length).split('|');
      if (ends.includes(sessionId)) this.stale.add(part);
    }
  }

  /** Many messages of an audience changed at once (the retention sweep, a person deleted): every part of it held is read again before the next search of it. */
  noteAudience(audience: ChatSearchAudience): void {
    for (const part of this.loaded) if (audienceOf(part) === audience) this.stale.add(part);
  }

  /** A conversation is gone (a channel removed, a conversation or a Direct Message deleted, a group channel archived): its parts leave the index. */
  noteRemoved(thread: string): Promise<void> {
    const parts = this.loadedOf(thread);
    return this.serial(async () => {
      for (const part of parts) this.forget(part);
    });
  }

  private loadedOf(thread: string): string[] {
    if (!thread.startsWith('dm:')) return this.loaded.has(thread) ? [thread] : [];
    return [...this.loaded].filter((part) => part.startsWith(`${thread}@`));
  }

  private forget(part: string): void {
    this.index.removePart(part);
    this.loaded.delete(part);
    this.stale.delete(part);
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---- Reading from the stores ------------------------------------------------------------------------------------------------

  /** Every message of a part, tombstones left out, read a page at a time; null when its conversation no longer exists (or a group channel is archived). */
  private async readPart(part: string): Promise<Read[] | null> {
    const { chat, direct } = this.stores;
    const out: Read[] = [];
    const audience = audienceOf(part);
    // A reply is not on the pages of the main chat (#1608), so the replies of every root are read through its thread: one grouped count for each batch of roots, then a page at a time of each thread that has some.
    type Pager<M> = (before: string | null) => Promise<{ items: M[]; older: string | null } | null>;
    interface Threads<M> {
      counts: (roots: string[]) => Promise<ReplyCounts | null>;
      page: (root: string) => Pager<M>;
    }
    const each = async <M extends { id: string }>(page: Pager<M>, read: (m: M) => Read | null, threads: Threads<M>): Promise<Read[] | null> => {
      const roots: string[] = [];
      const take = (items: M[]): void => {
        for (const m of items) {
          const r = read(m);
          if (r) out.push(r);
        }
      };
      for (let before: string | null = null; ; ) {
        const p = await page(before);
        if (p === null) return null;
        take(p.items);
        for (const m of p.items) roots.push(m.id);
        if (p.older === null) break;
        before = p.older;
        await turn();
      }
      for (const batch of chunksOf(roots)) {
        const counts = await threads.counts(batch);
        if (counts === null) return null;
        // order-insensitive: each thread is read whole and the index orders what it holds.
        for (const root of Object.keys(counts)) {
          for (let before: string | null = null; ; ) {
            const p: Awaited<ReturnType<Pager<M>>> = await threads.page(root)(before);
            if (p === null) return null;
            take(p.items);
            if (p.older === null) break;
            before = p.older;
            await turn();
          }
        }
      }
      return out;
    };
    if (audience === 'public') {
      const name = channelOfThread(part);
      if (name !== null && (await chat.channels.get(name))?.name !== name) return null;
      const key = name ?? GENERAL;
      return each(async (before) => {
        const p = await chat.public.page(key, { before, limit: READ_PAGE });
        return { items: p.messages, older: p.older };
      }, (m) => channelRead(part, m), {
        counts: (roots) => chat.public.replyCounts(key, roots),
        page: (root) => async (before) => {
          const p = await chat.public.threadPage(key, root, { before, limit: READ_PAGE });
          return { items: p.messages, older: p.older };
        },
      });
    }
    if (audience === 'mygroup') {
      const ownerId = Number(part.slice('group:'.length));
      return each(async (before) => {
        const p = await chat.group.page({ ownerId }, { before, limit: READ_PAGE });
        return { items: p.messages, older: p.older };
      }, (m) => channelRead(part, m), {
        counts: (roots) => chat.group.replyCounts({ ownerId }, roots),
        page: (root) => async (before) => {
          const p = await chat.group.threadPage({ ownerId }, root, { before, limit: READ_PAGE });
          return { items: p.messages, older: p.older };
        },
      });
    }
    if (audience === 'gchannel') {
      const id = groupChannelOfThread(part);
      if (id === null) return null;
      // The index reads as the server, not as anyone: nothing it holds is shown to a person until they pass the member check (or an Admin's search of the channels they picked) below.
      return each(async (before) => {
        const p = await chat.groupChannels.page(id, 'admin', { before, limit: READ_PAGE });
        return p && { items: p.items.flatMap((i) => (i.kind === 'message' ? [i.message] : [])), older: p.older };
      }, (m) => channelRead(part, m), {
        counts: (roots) => chat.groupChannels.replyCounts(id, 'admin', roots),
        page: (root) => async (before) => {
          const p = await chat.groupChannels.threadPage(id, 'admin', root, { before, limit: READ_PAGE });
          return p && { items: p.messages, older: p.older };
        },
      });
    }
    if (audience === 'conversation') {
      const id = part.slice('convo:'.length);
      if ((await chat.conversations.get(id)) === null) return null;
      return each(async (before) => {
        const p = await chat.conversations.page(id, { before, limit: READ_PAGE });
        return { items: p.messages, older: p.older };
      }, (m) => conversationRead(part, m), {
        counts: (roots) => chat.conversations.replyCounts(id, roots),
        page: (root) => async (before) => {
          const p = await chat.conversations.threadPage(id, root, { before, limit: READ_PAGE });
          return { items: p.messages, older: p.older };
        },
      });
    }
    if (audience === 'direct') {
      const at = part.lastIndexOf('@');
      const ownerId = Number(part.slice(at + 1));
      const [a, b] = part.slice('dm:'.length, at).split('|') as [string, string];
      return each(async (before) => {
        const p = await direct.page(ownerId, a, b, { before, limit: READ_PAGE });
        return { items: p.messages, older: p.older };
      }, (m) => directRead(part, m), {
        counts: (roots) => direct.replyCounts(ownerId, a, b, roots),
        page: (root) => async (before) => {
          const p = await direct.threadPage(ownerId, a, b, root, { before, limit: READ_PAGE });
          return { items: p.messages, older: p.older };
        },
      });
    }
    return null;
  }

  /** One message of a part as its store has it now; null when it is gone, is a tombstone, or is not of that part. */
  private async readOne(part: string, id: string): Promise<Read | null> {
    if (id.length > ID_MAX) return null;
    const { chat, direct } = this.stores;
    switch (audienceOf(part)) {
      case 'public': {
        const m = await chat.public.getMessage(channelOfThread(part) ?? GENERAL, id);
        return m && channelRead(part, m);
      }
      case 'mygroup': {
        const m = await chat.group.getMessage({ ownerId: Number(part.slice('group:'.length)) }, id);
        return m && channelRead(part, m);
      }
      case 'gchannel': {
        const gid = groupChannelOfThread(part);
        const m = gid === null ? null : await chat.groupChannels.getMessage(gid, id);
        return m && channelRead(part, m);
      }
      case 'conversation': {
        const m = await chat.conversations.getMessage(part.slice('convo:'.length), id);
        return m && conversationRead(part, m);
      }
      case 'direct': {
        const m = await direct.message(id);
        const ownerId = Number(part.slice(part.lastIndexOf('@') + 1));
        return m && m.ownerId === ownerId && dmThread(m.fromSession, m.toSession) === threadOfPart(part) ? directRead(part, m) : null;
      }
      default:
        return null;
    }
  }

  private async refreshOne(part: string, id: string): Promise<void> {
    const r = await this.readOne(part, id);
    if (r) this.index.put(r.indexed);
    else if (this.index.revOf(id) !== undefined) this.index.remove(id);
  }

  /** Reads a part again and puts the index right: changed messages put, ones the store no longer has taken out. A part that no longer exists leaves the index. Resolves with what it changed. */
  private async sync(part: string): Promise<{ mismatched: number; extra: number; removed: boolean }> {
    this.loaded.add(part);
    this.stale.delete(part);
    let reads: Read[] | null;
    try {
      reads = await this.readPart(part);
    } catch (err) {
      this.stale.add(part);
      throw err;
    }
    if (reads === null) {
      this.forget(part);
      return { mismatched: 0, extra: 0, removed: true };
    }
    const held = this.index.revs(part);
    let mismatched = 0;
    for (const r of reads) {
      if (held.get(r.indexed.id) !== r.indexed.rev) {
        mismatched += 1;
        this.index.put(r.indexed, { force: true });
      }
      held.delete(r.indexed.id);
    }
    for (const id of held.keys()) this.index.remove(id);
    return { mismatched, extra: held.size, removed: false };
  }

  /** The parts read into the index before a search: each one not held yet, or marked stale. */
  private async ensure(parts: readonly string[]): Promise<void> {
    for (const part of parts) {
      // A read in progress is waited for first: a part is marked held when its read begins, but holds no message until the read ends, so a search must not take it for ready.
      let pending = this.syncs.get(part);
      if (!pending) {
        if (this.loaded.has(part) && !this.stale.has(part)) continue;
        pending = this.serial(async () => void (await this.sync(part))).finally(() => this.syncs.delete(part));
        this.syncs.set(part, pending);
      }
      await pending;
    }
  }

  /**
   * Compares every part held with its store and puts it right, one part at a time. Resolves with the counts, which are also logged, never a message. A part whose conversation is gone leaves the index; one never
   * searched is never read.
   */
  async check(): Promise<{ parts: number; mismatched: number; extra: number; removed: number }> {
    const out = { parts: 0, mismatched: 0, extra: 0, removed: 0 };
    for (const part of [...this.loaded]) {
      const r = await this.serial(() => this.sync(part));
      out.parts += 1;
      out.mismatched += r.mismatched;
      out.extra += r.extra;
      if (r.removed) out.removed += 1;
      await turn();
    }
    if (out.mismatched + out.extra + out.removed > 0) this.logger.info('chat.index_checked', 'podium: the Chat search index was put right against the store', { mismatched: out.mismatched, extra: out.extra, removed: out.removed });
    return out;
  }

  // ---- Who may read what ------------------------------------------------------------------------------------------------------

  /** The person searching, refused when it is the admin secret, nobody or a person whose token is revoked. */
  private async person(reader: ChatSearchReader): Promise<number | ChatSearchOutcome> {
    if (reader.personId === null) return refuse(403, 'needs-person', 'The admin secret has no Chat of its own to search. Sign in with your name and token.');
    const p = await this.stores.people.getPerson(reader.personId);
    if (!p || p.revokedAt !== null) return refuse(403, 'not-allowed', 'You cannot search Chat: your token is not active.');
    return reader.personId;
  }

  /** The reader's parts of an audience, worked out from `Storage` now. `picked` is the group channels an Admin chose to search, of which the live ones are added. */
  private async partsOf(audience: ChatSearchAudience, personId: number, picked: readonly number[]): Promise<string[]> {
    const { chat, direct } = this.stores;
    switch (audience) {
      case 'public':
        return [publicThread, ...(await chat.channels.list()).map((c) => channelThread(c.name))];
      case 'gchannel': {
        const ids = new Set((await chat.groupChannels.listFor(personId)).map((c) => c.id));
        for (const id of picked) if (!ids.has(id) && (await chat.groupChannels.get(id)) !== null) ids.add(id);
        return [...ids].map(groupChannelThreadOf);
      }
      case 'conversation':
        return (await chat.conversations.listFor({ kind: 'person', ref: String(personId) })).map((c) => convoThread(c.id));
      case 'direct':
        // A conversation's rows are its owner's (`ownerId`), which is not the reader when a person writes to another person's agent: the Chat page reads those rows for both of them, and so does this.
        // One whose owner is no longer anyone (a person since deleted) belongs to nobody, so no one searches it.
        return (await direct.ownerConversations(personId, { includeHidden: true })).flatMap((c) => (c.ownerId === null ? [] : [directPart(dmThread(c.a.sessionId, c.b.sessionId), c.ownerId)]));
      case 'mygroup':
        return [groupThread(personId)];
    }
  }

  /** Whether the reader may still read a part, asked of `Storage` again for the page's check. */
  private async mayRead(part: string, personId: number, picked: ReadonlySet<number>): Promise<boolean> {
    const { chat } = this.stores;
    switch (audienceOf(part)) {
      case 'public': {
        const name = channelOfThread(part);
        return name === null || (await chat.channels.get(name))?.name === name;
      }
      case 'gchannel': {
        const id = groupChannelOfThread(part);
        if (id === null) return false;
        return (await chat.groupChannels.isMember(id, personId)) || (picked.has(id) && (await chat.groupChannels.get(id)) !== null);
      }
      case 'conversation': {
        const c = await chat.conversations.get(part.slice('convo:'.length));
        return c !== null && c.members.some((m) => m.leftAt === null && m.kind === 'person' && m.ref === String(personId));
      }
      case 'direct': {
        // Still one of the reader's conversations, with the same owner: the reader is its owner or the person who writes in it, as the Chat page decides.
        const at = part.lastIndexOf('@');
        const owner = Number(part.slice(at + 1));
        const pair = part.slice('dm:'.length, at);
        return (await this.stores.direct.ownerConversations(personId, { includeHidden: true, pairs: [pair] })).some((c) => c.ownerId === owner && dmThread(c.a.sessionId, c.b.sessionId) === threadOfPart(part));
      }
      case 'mygroup':
        return part === groupThread(personId);
      default:
        return false;
    }
  }

  // ---- The searches -----------------------------------------------------------------------------------------------------------

  /** General and the public channels, which every signed-in person reads. */
  searchPublic(reader: ChatSearchReader, req: ChatSearchRequest): Promise<ChatSearchOutcome> {
    return this.run('public', reader, req, []);
  }

  /**
   * The group channels the person is a current member of and that are not archived. `pickedByAdmin` is the group channels an Admin who is not a member chose to search (D14), which are searched too while they are
   * live, and only those: the warning, the members' notice and the log are the route's to make first. It is refused for the admin secret (D16) and for a person who is not an Admin.
   */
  searchGroupChannels(reader: ChatSearchReader, req: ChatSearchRequest, opts: { pickedByAdmin?: readonly number[] } = {}): Promise<ChatSearchOutcome> {
    const picked = opts.pickedByAdmin;
    if (picked !== undefined) {
      if (reader.personId === null) return Promise.resolve(refuse(403, 'needs-named-admin', 'The admin secret cannot search group channels. Sign in with your name and token, as an Admin.'));
      if (!reader.admin) return Promise.resolve(refuse(403, 'not-admin', 'Only an Admin can search group channels they are not a member of.'));
      if (!Array.isArray(picked) || picked.length > PICKED_MAX || !picked.every((id) => wholeIn(id, 1, Number.MAX_SAFE_INTEGER))) return Promise.resolve(invalid(`Pick at most ${PICKED_MAX} group channels, by id.`));
    }
    return this.run('gchannel', reader, req, picked ?? []);
  }

  /** The conversations of people and agents the person is in now. */
  searchConversations(reader: ChatSearchReader, req: ChatSearchRequest): Promise<ChatSearchOutcome> {
    return this.run('conversation', reader, req, []);
  }

  /** The person's own Direct Messages, hidden ones too. */
  searchDirect(reader: ChatSearchReader, req: ChatSearchRequest): Promise<ChatSearchOutcome> {
    return this.run('direct', reader, req, []);
  }

  /** My group: the person and their own orchestrators. */
  searchMyGroup(reader: ChatSearchReader, req: ChatSearchRequest): Promise<ChatSearchOutcome> {
    return this.run('mygroup', reader, req, []);
  }

  private async run(audience: ChatSearchAudience, reader: ChatSearchReader, req: ChatSearchRequest, picked: readonly number[]): Promise<ChatSearchOutcome> {
    const f = filtersOf(audience, req);
    if ('ok' in f) return f;
    const personId = await this.person(reader);
    if (typeof personId !== 'number') return personId;
    const empty: ChatSearchOutcome = { ok: true, page: { audience, items: [], total: 0, offset: f.offset, limit: f.limit } };
    if (!asksForAnything(f)) return empty;
    const allowed = await this.partsOf(audience, personId, picked);
    const parts = f.conversation === undefined ? allowed : allowed.filter((p) => threadOfPart(p) === f.conversation);
    if (parts.length === 0) return empty;
    await this.ensure(parts);
    const access = new Map<string, Promise<boolean>>();
    const pickedSet = new Set(picked);
    const may = (part: string): Promise<boolean> => {
      let known = access.get(part);
      if (!known) access.set(part, (known = this.mayRead(part, personId, pickedSet)));
      return known;
    };
    const q = { parts, query: f.query, author: f.author, from: f.from, to: f.to, issue: f.issue, milestone: f.milestone };
    for (let round = 1; ; round++) {
      const hits = this.index.search(q);
      const pinned = new Set(hits.length > 0 ? await this.stores.chat.pins.isPinnedMany(hits.map((h) => h.id)) : []);
      // Pinned first, then the rest; each newest first, then by id, as the index gave them.
      const ordered = [...hits.filter((h) => pinned.has(h.id)), ...hits.filter((h) => !pinned.has(h.id))];
      const checked = await this.checkPage(ordered.slice(f.offset, f.offset + f.limit), pinned, may);
      if (checked.changed === 0 || round === ROUNDS) {
        if (checked.refused > 0) this.logger.warn('chat.search_refused', 'podium: the store refused hits the Chat search index returned', { refused: checked.refused });
        return { ok: true, page: { audience, items: checked.items, total: ordered.length - checked.refused, offset: f.offset, limit: f.limit } };
      }
      // The store had a newer version of a hit, or no longer had one: the index is right now, so the page is searched again.
    }
  }

  /**
   * Reads each hit of a page again through `Storage`: a message gone or deleted leaves the index, a newer version replaces the one held, and a message whose conversation the reader can no longer read is refused.
   * `changed` counts what the index had wrong.
   */
  private async checkPage(page: ChatHit[], pinned: ReadonlySet<string>, may: (part: string) => Promise<boolean>): Promise<{ items: ChatSearchItem[]; changed: number; refused: number }> {
    const items: ChatSearchItem[] = [];
    let changed = 0;
    let refused = 0;
    for (const hit of page) {
      if (!(await may(hit.part))) {
        refused += 1;
        continue;
      }
      const held = this.index.revOf(hit.id);
      const r = await this.readOne(hit.part, hit.id);
      if (r === null) {
        this.index.remove(hit.id);
        changed += 1;
        continue;
      }
      if (r.indexed.rev !== held) {
        this.index.put(r.indexed, { force: true });
        changed += 1;
        continue;
      }
      items.push({ ...r.item, pinned: pinned.has(hit.id) });
    }
    return { items, changed, refused };
  }
}

// ---- Feeding the index from the stores' writes ------------------------------------------------------------------------------------

type Hook = (result: unknown, args: unknown[]) => void;

/** A store whose named async methods tell the search once they have resolved. Every other member is the store's own. The hooks only mark or queue work, so a write never waits for the index. */
function watched<T extends object>(target: T, hooks: Record<string, Hook>, subs: Record<string, object> = {}): T {
  return new Proxy(target, {
    get(t, key) {
      if (typeof key === 'string' && Object.hasOwn(subs, key)) return subs[key];
      const value = Reflect.get(t, key, t) as unknown;
      if (typeof value !== 'function') return value;
      const fn = (value as (...a: unknown[]) => unknown).bind(t);
      const hook = typeof key === 'string' && Object.hasOwn(hooks, key) ? hooks[key] : undefined;
      if (!hook) return fn;
      return (...args: unknown[]) =>
        (fn(...args) as Promise<unknown>).then((result) => {
          hook(result, args);
          return result;
        });
    },
  });
}

const idOf = (r: unknown): string | null => (r && typeof r === 'object' && 'id' in r && typeof r.id === 'string' ? r.id : null);
/** The message of a change that succeeded (`{ ok: true, message }`), or null. */
const changedRow = (r: unknown): unknown => (r && typeof r === 'object' && 'ok' in r && r.ok && 'message' in r ? r.message : null);
const changedId = (r: unknown): string | null => idOf(changedRow(r));

/**
 * Chat's stores as the server uses them, telling the search of every write that changes what it finds: a post, an edit or a delete of one message, Remove all messages, the retention sweep, a channel or a
 * conversation removed, a person deleted. Reads pass through untouched.
 */
export function watchChatStore(store: ChatStoreApi, search: ChatSearch): ChatStoreApi {
  const one = (thread: string, id: string | null): void => {
    if (id) void search.noteMessage(thread, id);
  };
  const pub = watched(store.public, {
    post: (r, [c]) => one(channelThread(c as string), idOf(r)),
    editMessage: (r, [c]) => one(channelThread(c as string), changedId(r)),
    deleteMessage: (r, [c]) => one(channelThread(c as string), changedId(r)),
    clear: (_r, [c]) => search.noteThread(channelThread(c as string)),
    purge: () => search.noteAudience('public'),
  });
  const owner = (scope: unknown): string => groupThread((scope as { ownerId: number }).ownerId);
  const group = watched(store.group, {
    post: (r, [s]) => one(owner(s), idOf(r)),
    editMessage: (r, [s]) => one(owner(s), changedId(r)),
    deleteMessage: (r, [s]) => one(owner(s), changedId(r)),
    clear: (_r, [s]) => search.noteThread(owner(s)),
    purge: () => search.noteAudience('mygroup'),
  });
  const gch = (id: unknown): string => groupChannelThreadOf(id as number);
  const groupChannels = watched(store.groupChannels, {
    post: (r, [id]) => one(gch(id), idOf(r)),
    editMessage: (r, [id]) => one(gch(id), changedId(r)),
    deleteMessage: (r, [id]) => one(gch(id), changedId(r)),
    purge: () => search.noteAudience('gchannel'),
  });
  const conversations = watched(store.conversations, {
    post: (r, [id]) => one(convoThread(id as string), idOf(r)),
    editMessage: (r, [id]) => one(convoThread(id as string), changedId(r)),
    deleteMessage: (r, [id]) => one(convoThread(id as string), changedId(r)),
    remove: (_r, [id]) => void search.noteRemoved(convoThread(id as string)),
    leave: (r, [id]) => {
      if (r && typeof r === 'object' && 'deleted' in r && r.deleted) void search.noteRemoved(convoThread(id as string));
    },
    removePerson: () => search.noteAudience('conversation'),
    purge: () => search.noteAudience('conversation'),
  });
  const channels = watched(store.channels, { remove: (_r, [name]) => void search.noteRemoved(channelThread(name as string)) });
  return watched(store, {}, { public: pub, group, groupChannels, conversations, channels });
}

/**
 * The messaging store as the server uses it, telling the search when a Direct Message may have changed. A write of one message, and a delete of one conversation, mark only the conversation it touched as
 * stale (every owner's part of it); an agent's send, whose answer names only its own end, marks the conversations that agent is in. The sweeps and a session deleted mark every Direct Message held. A marked
 * one is read again before the next search of it.
 */
export function watchPeerStore(store: PeerStoreApi, search: ChatSearch): PeerStoreApi {
  const all = (): void => search.noteAudience('direct');
  const ofRow = (r: unknown): void => {
    const m = r && typeof r === 'object' && 'fromSession' in r ? (r as MessageRow) : null;
    if (m) search.noteThread(dmThread(m.fromSession, m.toSession));
  };
  const messages = watched(store.messages, {
    send: (r, [from]) => {
      if (r && typeof r === 'object' && 'ok' in r && r.ok) search.noteSession(from as string);
    },
    sendFromPerson: ofRow,
    sendAcross: ofRow,
    editMessage: (r) => ofRow(changedRow(r)),
    deleteMessage: (r) => ofRow(changedRow(r)),
    deleteConversation: (_r, [, a, b]) => search.noteThread(dmThread(a as string, b as string)),
    purgeHidden: all,
  });
  return watched(store, { retain: all, deleted: all }, { messages });
}
