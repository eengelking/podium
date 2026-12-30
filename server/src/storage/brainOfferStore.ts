// The store of the offers of a memory to one member (#1405, SPEC 13.3, 13.9 and 13.11), once for every adapter. An adapter writes `BrainOffersDb`, one plain query for each method below, and `brainOffersStoreOver` builds the store from
// it. Nothing here names a database. The rules (20 open offers, 30 days, an offer answered once, text gone with the answer) are the same code on every adapter; the order of rows is named on each query.
// An offer's text is blanked, in the same transaction, by `blankOffersOf` of the memory store's own queries when the memory is purged.
import { byCodeUnit, randomId, type BrainContentIn } from './brainRows.js';
import { pageIn } from './projectRows.js';
import { OFFER_DAYS, OFFER_KEEP_DAYS, OFFERS_OPEN_MAX, OfferError, type BrainOffersApi, type Offer, type OfferBlock, type OfferState } from './brainOfferRows.js';
import type { Paged, PageIn } from './rows.js';

const DAY_MS = 86_400_000;

export interface DbOffer {
  id: string;
  memory_id: string;
  version_id: string;
  project_id: number;
  sender_id: number;
  sender_name: string;
  recipient_id: number;
  recipient_name: string;
  content_json: string | null;
  state: string;
  created_at: number;
  expires_at: number;
  answered_at: number | null;
}
export interface DbOfferBlock {
  person_id: number;
  blocked_id: number;
  blocked_name: string;
  created_at: number;
}

/** The queries the offers' store needs. The order of rows is the one named. */
export interface BrainOffersDb {
  /** One transaction; a call made inside one that is open joins it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  insertOffer(o: DbOffer): Promise<void>;
  offerRow(id: string): Promise<DbOffer | undefined>;
  /** How many offers of this sender wait (`open` or `blocked`) and have not lapsed at `now`. */
  countWaiting(senderId: number, now: number): Promise<number>;
  /** The `open` offers of a recipient that have not lapsed at `now`, newest first, then by id. */
  receivedRows(recipientId: number, now: number, limit: number, offset: number): Promise<DbOffer[]>;
  countReceived(recipientId: number, now: number): Promise<number>;
  /** Every offer of a sender, newest first, then by id. */
  sentRows(senderId: number, limit: number, offset: number): Promise<DbOffer[]>;
  countSent(senderId: number): Promise<number>;
  /** Answers an offer that is `open` and has not lapsed at `now`: sets its state and time and removes its text. Resolves with how many (0 or 1). */
  answerRow(id: string, state: string, at: number): Promise<number>;
  /** Deletes the offer of this sender while it waits (`open` or `blocked`). Resolves with how many (0 or 1). */
  deleteWaitingRow(id: string, senderId: number): Promise<number>;
  /** The `open` offers of a recipient in a project that is not one of these: their ids, oldest first, then by id. */
  openIdsOutside(recipientId: number, projectIds: number[]): Promise<string[]>;
  /** Voids those offers, removing their text. Resolves with how many. */
  voidOutsideRows(recipientId: number, projectIds: number[], at: number): Promise<number>;
  /** Declines the `open` offers of one sender to one recipient, removing their text. Resolves with how many. */
  declineFrom(recipientId: number, senderId: number, at: number): Promise<number>;
  /** Records a block; true when it was not there before. */
  insertBlock(b: DbOfferBlock): Promise<boolean>;
  deleteBlock(personId: number, blockedId: number): Promise<number>;
  /** A person's blocks, by when and then id of the blocked person; the store puts them in the order of the names, so no database compares text. */
  blockRows(personId: number): Promise<DbOfferBlock[]>;
  blockRow(personId: number, blockedId: number): Promise<DbOfferBlock | undefined>;
  /** The `open` and `blocked` offers that lapsed at or before `now`: their id, recipient, project and state, oldest first. */
  lapsedRows(now: number, limit: number): Promise<{ id: string; recipient_id: number; project_id: number; state: string }[]>;
  /** Lapses these offers as `expired` at `at`, removing their text. */
  expireRows(ids: string[], at: number): Promise<void>;
  /** Removes the offers that are no longer waiting and were answered or lapsed before `before` (`answered_at`, and for a voided one the time it would have lapsed). Resolves with how many. */
  deleteAnsweredBefore(before: number): Promise<number>;
}

const SWEEP_BATCH = 200;

const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};
const invalid = (m: string): OfferError => new OfferError('invalid', m);
const checkId = (v: unknown, what: string): void => {
  if (typeof v !== 'string' || v.length < 1 || v.length > 255) throw invalid(`${what} is 1 to 255 characters`);
};
const checkPerson = (v: unknown, what: string): void => {
  if (!Number.isSafeInteger(v) || (v as number) < 1) throw invalid(`${what} is a person`);
};

function contentOf(json: string | null): BrainContentIn | null {
  if (json === null) return null;
  try {
    return JSON.parse(json) as BrainContentIn;
  } catch {
    return null;
  }
}

const offerOf = (r: DbOffer): Offer => ({
  id: r.id, memoryId: r.memory_id, versionId: r.version_id, projectId: Number(r.project_id), senderId: Number(r.sender_id), senderName: r.sender_name, recipientId: Number(r.recipient_id), recipientName: r.recipient_name,
  state: r.state as OfferState, createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), answeredAt: r.answered_at === null ? null : Number(r.answered_at), content: contentOf(r.content_json),
});

const blockOf = (r: DbOfferBlock): OfferBlock => ({ personId: Number(r.person_id), blockedId: Number(r.blocked_id), blockedName: r.blocked_name, createdAt: Number(r.created_at) });

export function brainOffersStoreOver(db: BrainOffersDb): BrainOffersApi {
  const paged = async (rows: Promise<DbOffer[]>, total: Promise<number>, p: PageIn): Promise<Paged<Offer>> => {
    const [list, n] = await Promise.all([rows, total]);
    return { total: n, page: p.page, pageSize: p.pageSize, rows: list.map(offerOf) };
  };

  return {
    async createOffer(input, now) {
      checkTime(now);
      checkId(input.memoryId, 'A memory id');
      checkId(input.versionId, 'A version id');
      checkPerson(input.senderId, 'The sender');
      checkPerson(input.recipientId, 'The recipient');
      if (!Number.isSafeInteger(input.projectId) || input.projectId < 1) throw invalid('An offer names a project');
      if (input.senderId === input.recipientId) throw invalid('An offer goes to another person');
      const row: DbOffer = {
        id: randomId(), memory_id: input.memoryId, version_id: input.versionId, project_id: input.projectId, sender_id: input.senderId, sender_name: input.senderName.slice(0, 255), recipient_id: input.recipientId,
        recipient_name: input.recipientName.slice(0, 255), content_json: input.blocked === true ? null : JSON.stringify(input.content), state: input.blocked === true ? 'blocked' : 'open', created_at: now, expires_at: now + OFFER_DAYS * DAY_MS, answered_at: null,
      };
      await db.tx(async () => {
        if ((await db.countWaiting(input.senderId, now)) >= OFFERS_OPEN_MAX) throw new OfferError('over-limit', `You can have ${OFFERS_OPEN_MAX} offers waiting at a time`);
        await db.insertOffer(row);
      });
      return offerOf(row);
    },
    async getOffer(id) {
      const r = await db.offerRow(id);
      return r ? offerOf(r) : undefined;
    },
    async received(recipientId, now, page) {
      checkTime(now);
      const p = pageIn(page ?? {});
      return paged(db.receivedRows(recipientId, now, p.pageSize, (p.page - 1) * p.pageSize), db.countReceived(recipientId, now), p);
    },
    async sent(senderId, page) {
      const p = pageIn(page ?? {});
      return paged(db.sentRows(senderId, p.pageSize, (p.page - 1) * p.pageSize), db.countSent(senderId), p);
    },
    async decide(id, outcome, now) {
      checkTime(now);
      if (outcome !== 'accepted' && outcome !== 'declined') throw invalid('An offer is accepted or declined');
      return db.tx(async () => {
        const before = await db.offerRow(id);
        if (!before) throw new OfferError('not-found', 'No such offer');
        if ((await db.answerRow(id, outcome, now)) === 0) throw new OfferError('already-decided', 'This offer was answered, lapsed or withdrawn already');
        return offerOf(before);
      });
    },
    async withdraw(id, senderId) {
      return db.tx(async () => {
        if ((await db.deleteWaitingRow(id, senderId)) > 0) return 'withdrawn';
        const row = await db.offerRow(id);
        return row && Number(row.sender_id) === senderId ? 'closed' : 'none';
      });
    },
    async voidOutside(recipientId, projectIds, now) {
      checkTime(now);
      return db.tx(async () => {
        const ids = await db.openIdsOutside(recipientId, projectIds);
        if (ids.length > 0) await db.voidOutsideRows(recipientId, projectIds, now);
        return ids;
      });
    },
    async block(personId, blockedId, blockedName, now) {
      checkTime(now);
      checkPerson(personId, 'The person');
      checkPerson(blockedId, 'The sender');
      if (personId === blockedId) throw invalid('You cannot block yourself');
      return db.tx(async () => {
        await db.insertBlock({ person_id: personId, blocked_id: blockedId, blocked_name: blockedName.slice(0, 255), created_at: now });
        return db.declineFrom(personId, blockedId, now);
      });
    },
    async unblock(personId, blockedId) {
      return (await db.deleteBlock(personId, blockedId)) > 0;
    },
    async blocks(personId) {
      return (await db.blockRows(personId)).map(blockOf).sort((a, b) => byCodeUnit(a.blockedName, b.blockedName) || a.blockedId - b.blockedId);
    },
    async isBlocked(personId, blockedId) {
      return (await db.blockRow(personId, blockedId)) !== undefined;
    },
    async sweep(now) {
      checkTime(now);
      const expired: { id: string; recipientId: number; projectId: number }[] = [];
      for (;;) {
        // Read and lapsed in one transaction, so that no answer lands between.
        const lapsed = await db.tx(async () => {
          const rows = await db.lapsedRows(now, SWEEP_BATCH);
          if (rows.length > 0) await db.expireRows(rows.map((l) => l.id), now);
          return rows;
        });
        for (const l of lapsed) if (l.state === 'open') expired.push({ id: l.id, recipientId: Number(l.recipient_id), projectId: Number(l.project_id) });
        if (lapsed.length < SWEEP_BATCH) break;
      }
      const removed = await db.deleteAnsweredBefore(now - OFFER_KEEP_DAYS * DAY_MS);
      return { expired, removed };
    },
  };
}
