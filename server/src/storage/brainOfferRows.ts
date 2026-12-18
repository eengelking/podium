// A memory offered to one member (#1405, SPEC 13.3, 13.9 and 13.11): an offer is bound to the version the sender picked and holds a copy of its text for its life, and a person can block a sender. Nothing in this file touches a
// database; `brainOfferStore.ts` holds the store over the queries each adapter writes. An offer is read by its recipient alone, and no tool and no search finds it. Accepting makes a new personal memory: that is the route's,
// over the memory store, in one transaction with `decide`.
import type { BrainContentIn } from './brainRows.js';
import type { Paged, PageIn } from './rows.js';

/** The most open offers one sender holds, and how long an offer waits (SPEC 13.9). Fixed, not settings. */
export const OFFERS_OPEN_MAX = 20;
export const OFFER_DAYS = 30;
/** An answered or expired offer keeps its row, without its text, this long (SPEC 13.9). */
export const OFFER_KEEP_DAYS = 30;

/**
 * `open` waits for its recipient. `blocked` is an offer to someone who had blocked the sender: the sender is told it was sent, and it goes nowhere (SPEC 13.11), so it holds no text and shows to the sender as waiting until it
 * expires. `accepted` and `declined` were answered. `expired` lapsed unanswered. `voided` was cut short: the memory was purged or the recipient stopped being a member of the project.
 */
const OFFER_STATES = ['open', 'blocked', 'accepted', 'declined', 'expired', 'voided'] as const;
export type OfferState = (typeof OFFER_STATES)[number];

type OfferErrorCode = 'invalid' | 'not-found' | 'over-limit' | 'already-decided';

export class OfferError extends Error {
  constructor(readonly code: OfferErrorCode, message: string) {
    super(message);
  }
}

export interface Offer {
  id: string;
  /** The sender's personal memory, and the version of it the offer is bound to. */
  memoryId: string;
  versionId: string;
  projectId: number;
  senderId: number;
  senderName: string;
  recipientId: number;
  recipientName: string;
  state: OfferState;
  createdAt: number;
  expiresAt: number;
  /** When it was accepted, declined, expired or voided; null while it waits. */
  answeredAt: number | null;
  /** The copy of the version's text: for an `open` offer, and null once it was answered, expired, voided, purged, or when it never was readable (`blocked`). */
  content: BrainContentIn | null;
}

export interface NewOffer {
  memoryId: string;
  versionId: string;
  projectId: number;
  senderId: number;
  senderName: string;
  recipientId: number;
  recipientName: string;
  content: BrainContentIn;
  /** The recipient had blocked the sender: the offer is stored with no text and goes nowhere. */
  blocked?: boolean;
}

/** A person's block of one sender. */
export interface OfferBlock {
  personId: number;
  blockedId: number;
  blockedName: string;
  createdAt: number;
}

/** What the retention did: the offers that lapsed while they waited in someone's inbox (so those people can be given a line in their log; an offer to someone who had blocked the sender was never shown to them, so it is not named), and how many answered rows went. */
export interface OfferSweep {
  expired: { id: string; recipientId: number; projectId: number }[];
  removed: number;
}

export interface BrainOffersApi {
  /**
   * Stores an offer, open, to expire 30 days on. Rejects with `over-limit` when the sender already holds 20 that wait (a `blocked` one counts, so the sender cannot tell) and `invalid`. The caller has checked that the memory is
   * the sender's own personal memory at that version and that the recipient is a member of the project.
   */
  createOffer(input: NewOffer, now: number): Promise<Offer>;
  /** One offer with its text, or undefined. An offer past its 30 days that the sweep has not reached yet is still returned, as it is; `received` and `decide` are the ones that treat it as lapsed. */
  getOffer(id: string): Promise<Offer | undefined>;
  /** The offers that wait for this person, newest first and then by id: `open` ones that have not lapsed. */
  received(recipientId: number, now: number, page?: Partial<PageIn>): Promise<Paged<Offer>>;
  /** The offers this person sent, newest first and then by id: every one that still has a row (a withdrawn offer has none). */
  sent(senderId: number, page?: Partial<PageIn>): Promise<Paged<Offer>>;
  /**
   * Answers an open offer that has not lapsed, once, and removes its text. Rejects with `not-found` and `already-decided` (it was answered, lapsed, voided or is not the recipient's to answer: the caller checked who
   * the person is). The row's `content` is returned as it was before, so the caller has the text to make the copy from.
   */
  decide(id: string, outcome: 'accepted' | 'declined', now: number): Promise<Offer>;
  /**
   * The sender takes an offer back while it waits (`open` or `blocked`): its row is removed. The check of the state and the removal are one step, so an answer that lands at the same moment either wins (the row stays, and this
   * resolves `closed`) or loses (the row goes and the answer is refused). `none` for an offer that is not this sender's or is not there.
   */
  withdraw(id: string, senderId: number): Promise<'withdrawn' | 'closed' | 'none'>;
  /** Voids this person's open offers in a project that is not one of `projectIds` (they stopped being a member), removing their text. Resolves with the ids it voided, in the order of their making, so the caller can take back the notice of each. */
  voidOutside(recipientId: number, projectIds: number[], now: number): Promise<string[]>;
  /** Blocks a sender for this person, and declines the offers of that sender that wait for them. Blocking again changes nothing. Resolves with how many offers it declined. */
  block(personId: number, blockedId: number, blockedName: string, now: number): Promise<number>;
  /** Unblocks. False when the sender was not blocked. */
  unblock(personId: number, blockedId: number): Promise<boolean>;
  /** The senders this person blocked, by name then id. */
  blocks(personId: number): Promise<OfferBlock[]>;
  isBlocked(personId: number, blockedId: number): Promise<boolean>;
  /** Retention (SPEC 13.9): an offer that waited 30 days lapses as `expired` with its text gone, and an answered or lapsed one goes 30 days after it was answered. */
  sweep(now: number): Promise<OfferSweep>;
}
