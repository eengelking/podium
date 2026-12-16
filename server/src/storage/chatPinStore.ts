// The pins of Chat and the notices of a pin removed (#1036). The rules are once, here, for every adapter: an adapter writes `ChatPinDb`, one plain query for each method below, and
// `chatPinStoreOver` builds the store from it. Nothing here names a database, and nothing here reads a message: a pin is an id, a thread, who and when, and a notice holds no text.
// A pinned message is kept by the retention sweeps and refused a delete in each adapter's own message statements, since those are the statements that remove a message.
// A pin is tied to the memory it made or the request it waits on (#1515), by id. An unpin gives the message a fresh retention period, and a pin whose message goes with its conversation is kept as a release
// until the server has released its memory and told the pinner.
import { chunksOf } from './batches.js';
import { ID_MAX } from './rows.js';
import type { ChatPin, ChatPinLink, ChatPinNotice, ChatPinNoticeKind, ChatPinRelease, ChatPinsApi } from './types.js';

export interface DbPin {
  message_id: string;
  thread: string;
  pinned_by_id: number | null;
  pinned_by_name: string;
  pinned_at: number;
  memory_id: string | null;
  request_id: string | null;
  shared: number;
}

export interface DbPinNotice {
  id: number;
  kind: string;
  thread: string;
  message_id: string;
  by_id: number | null;
  by_name: string;
  by_admin: number;
  person_id: number | null;
  created_at: number;
}

export interface DbPinRelease {
  message_id: string;
  thread: string;
  memory_id: string | null;
  request_id: string | null;
  pinned_by_id: number | null;
  pinned_by_name: string;
}

/**
 * The queries the store needs. Every list of pins is ordered `pinned_at DESC, seq DESC`: `seq` is the insertion number the insert gives (`MAX(seq) + 1`), so two pins at one time read the same on every
 * database. A notice's id is its insertion number too, and the lists of notices end on it.
 */
export interface ChatPinDb {
  tx<T>(fn: () => Promise<T>): Promise<T>;
  pin(messageId: string): Promise<DbPin | undefined>;
  /** Inserts a pin numbered `MAX(seq) + 1`. */
  insertPin(r: DbPin): Promise<void>;
  deletePin(messageId: string): Promise<number>;
  /** The message ids of these that are pinned, in no promised order (the store puts them in the order asked). */
  pinnedOf(messageIds: readonly string[]): Promise<string[]>;
  newest(thread: string, limit: number, offset: number): Promise<DbPin[]>;
  countThread(thread: string): Promise<number>;
  deleteThread(thread: string): Promise<number>;
  /** The pin that waits on a request. */
  pinOfRequest(requestId: string): Promise<DbPin | undefined>;
  /** Sets the memory and the request of a pin; how many rows it changed. */
  setLink(messageId: string, memoryId: string | null, requestId: string | null): Promise<number>;
  /** The pins a person placed, oldest first (`pinned_at`, then `seq`). */
  pinsBy(personId: number, limit: number): Promise<DbPin[]>;
  /** Each person with a pin, by id: the name of their newest pin and how many. */
  pinnerRows(limit: number): Promise<{ pinned_by_id: number; name: string; n: number }[]>;
  /** Moves these pins to another person; how many. */
  setPinner(messageIds: readonly string[], id: number | null, name: string): Promise<number>;
  /** Records (or moves on) when a message was unpinned. */
  upsertUnpin(messageId: string, at: number): Promise<void>;
  /** When these messages were last unpinned, in no promised order. */
  unpinRows(messageIds: readonly string[]): Promise<{ message_id: string; unpinned_at: number }[]>;
  deleteUnpinsBefore(olderThan: number): Promise<number>;
  /** The releases, by message id. */
  releaseRows(limit: number): Promise<DbPinRelease[]>;
  deleteReleases(messageIds: readonly string[]): Promise<number>;
  nextNoticeId(): Promise<number>;
  insertNotice(r: DbPinNotice): Promise<void>;
  /** The person's notices from one batch of threads (or none) and those naming them, at `since` or later, never removed by them, not acknowledged; newest first, ending on the id. */
  owed(personId: number, threads: readonly string[], since: number, limit: number): Promise<DbPinNotice[]>;
  noticeExists(id: number): Promise<boolean>;
  acked(id: number, personId: number): Promise<boolean>;
  insertAck(id: number, personId: number, at: number): Promise<void>;
  /** Removes the acknowledgements of the notices written before the time, then the notices; returns how many notices. */
  deleteNoticesBefore(olderThan: number): Promise<number>;
}

/** The most notices one read returns. */
const PIN_NOTICES_MAX = 200;
/** The most pins one read of a thread returns. */
const PINS_PAGE_MAX = 100;
/** The most pins one read of a person's returns. */
const PINS_HELD_MAX = 500;
/** The most releases one read returns. */
const RELEASES_MAX = 500;
/** The most pinners one read returns. */
const PINNERS_MAX = 1000;
const NAME_MAX = 200;
const NOTICE_KINDS: readonly ChatPinNoticeKind[] = ['removed', 'released', 'request-ended', 'assigned'];

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};

const checkKey = (what: string, v: string): void => {
  if (typeof v !== 'string' || v.length === 0) throw new RangeError(`A pin needs a ${what}`);
  if (v.length > ID_MAX) throw new RangeError(`A pin's ${what} is at most ${ID_MAX} characters`);
};

const checkLinkId = (what: string, v: string | null): void => {
  if (v !== null) checkKey(what, v);
};

const limitOf = (n: number): number => Math.max(1, Math.min(Math.trunc(Number.isFinite(n) ? n : 1), PINS_PAGE_MAX));

const toPin = (r: DbPin): ChatPin => ({
  messageId: r.message_id,
  thread: r.thread,
  pinnedById: r.pinned_by_id === null ? null : Number(r.pinned_by_id),
  pinnedByName: r.pinned_by_name,
  pinnedAt: Number(r.pinned_at),
  memoryId: r.memory_id ?? null,
  requestId: r.request_id ?? null,
  shared: Number(r.shared) === 1,
});

const toNotice = (r: DbPinNotice): ChatPinNotice => ({
  id: Number(r.id),
  kind: (NOTICE_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ChatPinNoticeKind) : 'removed',
  thread: r.thread,
  messageId: r.message_id,
  byId: r.by_id === null ? null : Number(r.by_id),
  byName: r.by_name,
  byAdmin: Number(r.by_admin) === 1,
  personId: r.person_id === null ? null : Number(r.person_id),
  createdAt: Number(r.created_at),
});

const toRelease = (r: DbPinRelease): ChatPinRelease => ({
  messageId: r.message_id,
  thread: r.thread,
  memoryId: r.memory_id ?? null,
  requestId: r.request_id ?? null,
  pinnedById: r.pinned_by_id === null ? null : Number(r.pinned_by_id),
  pinnedByName: r.pinned_by_name,
});

/** Newest first, then the higher id: the one order every read of notices returns. */
const byNewest = (a: ChatPinNotice, b: ChatPinNotice): number => b.createdAt - a.createdAt || b.id - a.id;

export function chatPinStoreOver(db: ChatPinDb): ChatPinsApi {
  return {
    async pin(thread, messageId, by, at, link?: ChatPinLink) {
      checkKey('thread', thread);
      checkKey('message id', messageId);
      checkTime(at);
      checkLinkId('memory id', link?.memoryId ?? null);
      checkLinkId('request id', link?.requestId ?? null);
      return db.tx(async () => {
        const there = await db.pin(messageId);
        if (there) return { pinned: false, pin: toPin(there) };
        const row: DbPin = {
          message_id: messageId, thread, pinned_by_id: by.id, pinned_by_name: by.name.slice(0, NAME_MAX), pinned_at: at,
          memory_id: link?.memoryId ?? null, request_id: link?.requestId ?? null, shared: link?.shared ? 1 : 0,
        };
        await db.insertPin(row);
        return { pinned: true, pin: toPin(row) };
      });
    },
    async unpin(messageId, notice, unpinnedAt) {
      if (notice) checkTime(notice.at);
      if (unpinnedAt !== undefined) checkTime(unpinnedAt);
      return db.tx(async () => {
        const there = await db.pin(messageId);
        if (!there) return null;
        await db.deletePin(messageId);
        const at = notice?.at ?? unpinnedAt;
        if (at !== undefined) await db.upsertUnpin(messageId, at);
        if (!notice) return { pin: toPin(there), notice: null };
        const row: DbPinNotice = {
          id: await db.nextNoticeId(),
          kind: 'removed',
          thread: there.thread,
          message_id: messageId,
          by_id: notice.by.id,
          by_name: notice.by.name.slice(0, NAME_MAX),
          by_admin: notice.byAdmin ? 1 : 0,
          person_id: notice.personId,
          created_at: notice.at,
        };
        await db.insertNotice(row);
        return { pin: toPin(there), notice: toNotice(row) };
      });
    },
    async get(messageId) {
      const r = await db.pin(messageId);
      return r ? toPin(r) : null;
    },
    async byRequest(requestId) {
      if (typeof requestId !== 'string' || requestId === '' || requestId.length > ID_MAX) return null;
      const r = await db.pinOfRequest(requestId);
      return r ? toPin(r) : null;
    },
    async link(messageId, link) {
      checkKey('message id', messageId);
      checkLinkId('memory id', link.memoryId);
      checkLinkId('request id', link.requestId);
      return (await db.setLink(messageId, link.memoryId, link.requestId)) > 0;
    },
    async pinners() {
      return (await db.pinnerRows(PINNERS_MAX)).map((r) => ({ personId: Number(r.pinned_by_id), name: r.name, pins: Number(r.n) }));
    },
    async heldBy(personId) {
      return (await db.pinsBy(personId, PINS_HELD_MAX)).map(toPin);
    },
    async reassign(messageIds, to) {
      const asked = [...new Set(messageIds)];
      if (asked.length === 0) return 0;
      return db.tx(async () => {
        let n = 0;
        for (const part of chunksOf(asked)) n += await db.setPinner(part, to.id, to.name.slice(0, NAME_MAX));
        return n;
      });
    },
    async unpinnedOf(messageIds) {
      const asked = [...new Set(messageIds)];
      const at = new Map<string, number>();
      for (const part of chunksOf(asked)) for (const r of await db.unpinRows(part)) at.set(r.message_id, Number(r.unpinned_at));
      return asked.flatMap((id) => (at.has(id) ? [{ messageId: id, at: at.get(id)! }] : []));
    },
    async tell(t) {
      checkTime(t.at);
      checkKey('thread', t.thread);
      checkKey('message id', t.messageId);
      if (!NOTICE_KINDS.includes(t.kind)) throw new RangeError('A notice of a pin is of a known kind');
      const people = [...new Set(t.personIds)];
      if (people.length === 0) return [];
      return db.tx(async () => {
        const ids: number[] = [];
        for (const personId of people) {
          const id = await db.nextNoticeId();
          await db.insertNotice({ id, kind: t.kind, thread: t.thread, message_id: t.messageId, by_id: t.by.id, by_name: t.by.name.slice(0, NAME_MAX), by_admin: t.byAdmin ? 1 : 0, person_id: personId, created_at: t.at });
          ids.push(id);
        }
        return ids;
      });
    },
    async releases(limit) {
      return (await db.releaseRows(Math.max(1, Math.min(Math.trunc(Number.isFinite(limit) ? limit : 1), RELEASES_MAX)))).map(toRelease);
    },
    async clearReleases(messageIds) {
      let n = 0;
      for (const part of chunksOf([...new Set(messageIds)])) n += await db.deleteReleases(part);
      return n;
    },
    purgeUnpins(olderThan) {
      checkTime(olderThan);
      return db.deleteUnpinsBefore(olderThan);
    },
    async isPinnedMany(messageIds) {
      const asked = [...new Set(messageIds)];
      const pinned = new Set<string>();
      for (const part of chunksOf(asked)) for (const id of await db.pinnedOf(part)) pinned.add(id);
      return asked.filter((id) => pinned.has(id));
    },
    async forThread(thread, limit) {
      return (await db.newest(thread, limitOf(limit), 0)).map(toPin);
    },
    async pageFor(thread, page) {
      const offset = Math.max(0, Math.trunc(Number.isFinite(page.offset) ? page.offset : 0));
      const total = await db.countThread(thread);
      return { rows: (await db.newest(thread, limitOf(page.limit), offset)).map(toPin), total };
    },
    removeThread: (thread) => db.deleteThread(thread),
    async noticesOwed(personId, threads, since) {
      checkTime(since);
      // The threads go in batches, so a statement binds a bounded number of values; the first batch (or an empty one) also reads the notices that name the person.
      const parts = threads.length ? chunksOf([...new Set(threads)]) : [[]];
      const found = new Map<number, ChatPinNotice>();
      for (const part of parts) for (const r of await db.owed(personId, part, since, PIN_NOTICES_MAX)) found.set(Number(r.id), toNotice(r));
      return [...found.values()].sort(byNewest).slice(0, PIN_NOTICES_MAX);
    },
    ack(noticeId, personId, at) {
      checkTime(at);
      return db.tx(async () => {
        if (!(await db.noticeExists(noticeId)) || (await db.acked(noticeId, personId))) return false;
        await db.insertAck(noticeId, personId, at);
        return true;
      });
    },
    purgeNotices(olderThan) {
      checkTime(olderThan);
      return db.tx(() => db.deleteNoticesBefore(olderThan));
    },
  };
}
