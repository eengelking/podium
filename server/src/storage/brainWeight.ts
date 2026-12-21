// The weight of a memory, apart from any database (#1400, SPEC 13.4 "Weight"): the Admin's amounts and half-life with their ranges, how a part fades, and what a vote leaves behind when it is changed or withdrawn.
// Nothing here touches a database. `brainStore.ts` applies it inside the transactions of the store.
import { DAY_MS } from './brainRows.js';

/** What a vote says. `up` adds the amount of an upvote, `not-relevant` the Admin's "not relevant" amount (a down vote that counts for less, #1675), `wrong`, `outdated` and `unsafe` the one amount of a downvote; `unsafe` also flags the memory. */
export const VOTE_REASONS = ['up', 'wrong', 'outdated', 'unsafe', 'not-relevant'] as const;
export type VoteReason = (typeof VOTE_REASONS)[number];
/** What is counted once for one person and one memory in one UTC day: an agent opening the body (a use), or a person finding a memory they opened not relevant. */
export const USE_KINDS = ['use', 'not-relevant'] as const;
export type UseKind = (typeof USE_KINDS)[number];
/** What happened to a vote, in the history: cast, changed or withdrawn. */
export type VoteEvent = 'cast' | 'changed' | 'withdrawn';

/** The Admin's amounts and half-life (SPEC 13.4 and 13.9). A change applies from then on. */
export interface WeightSettings {
  /** What a use adds. */
  use: number;
  /** What an upvote adds. */
  up: number;
  /** What "not relevant", after opening the memory, adds. */
  notRelevant: number;
  /** What a vote that it is wrong, outdated or unsafe adds. */
  down: number;
  /** What uses alone can add. The use part is capped at this when it is written. */
  useCap: number;
  /** The days after which a part has faded to half. */
  halfLifeDays: number;
}

export const DEFAULT_WEIGHT_SETTINGS: WeightSettings = { use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 };

/** The whole numbers each setting takes. An upvote and a use never take weight away, and the other amounts never add it. */
export const WEIGHT_RANGES: Record<keyof WeightSettings, { min: number; max: number }> = {
  use: { min: 0, max: 10 },
  up: { min: 0, max: 20 },
  notRelevant: { min: -10, max: 0 },
  down: { min: -20, max: 0 },
  useCap: { min: 1, max: 100 },
  halfLifeDays: { min: 1, max: 3650 },
};

export const WEIGHT_KEYS = Object.keys(DEFAULT_WEIGHT_SETTINGS) as (keyof WeightSettings)[];

const LABELS: Record<keyof WeightSettings, string> = {
  use: 'What a use adds',
  up: 'What an upvote adds',
  notRelevant: 'What "not relevant" adds',
  down: 'What a downvote adds',
  useCap: 'What uses alone can add',
  halfLifeDays: 'The weight half-life',
};

/** The refusal for one setting's value, or null when it is acceptable. */
export function weightSettingError(key: keyof WeightSettings, v: unknown): string | null {
  const { min, max } = WEIGHT_RANGES[key];
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? null : `${LABELS[key]} must be a whole number from ${min} to ${max}`;
}

/**
 * What the store keeps of the settings: the settings, and, while a change of the half-life is still being applied to the stored weights, the half-life they were faded under and the moment it changed.
 * A weight last faded before `until` is faded to `until` under the old half-life and from there under the new one, so a change that is applied in batches is the same as one made in a single step.
 */
export interface WeightState extends WeightSettings {
  fade: { until: number; halfLifeDays: number } | null;
}

/** The state a saved value stands for: a field that is missing or out of range takes its default, and a fade that is not whole is dropped. */
export function weightStateOf(saved: unknown): WeightState {
  const o = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {};
  const out: WeightState = { ...DEFAULT_WEIGHT_SETTINGS, fade: null };
  for (const k of WEIGHT_KEYS) if (weightSettingError(k, o[k]) === null) out[k] = o[k] as number;
  const f = o.fade as { until?: unknown; halfLifeDays?: unknown } | null | undefined;
  if (f && Number.isSafeInteger(f.until) && weightSettingError('halfLifeDays', f.halfLifeDays) === null) out.fade = { until: f.until as number, halfLifeDays: f.halfLifeDays as number };
  return out;
}

export const settingsOf = (s: WeightState): WeightSettings => ({ use: s.use, up: s.up, notRelevant: s.notRelevant, down: s.down, useCap: s.useCap, halfLifeDays: s.halfLifeDays });

/** What a vote of this reason adds. */
export const voteAmount = (s: WeightSettings, reason: VoteReason): number => (reason === 'up' ? s.up : reason === 'not-relevant' ? s.notRelevant : s.down);

/** What a use of this kind adds. */
export const useAmount = (s: WeightSettings, kind: UseKind): number => (kind === 'use' ? s.use : s.notRelevant);

/** The part of the value that is left after `from` to `to` under a half-life of `days`. Time that runs backwards fades nothing. */
const fadeBy = (from: number, to: number, days: number): number => 0.5 ** (Math.max(0, to - from) / (days * DAY_MS));

/** A value last faded at `at`, faded to `now`. A half-life change that is still being applied counts: see `WeightState`. */
export function fadeTo(value: number, at: number, now: number, s: WeightState): number {
  if (s.fade && at < s.fade.until) {
    const stop = Math.max(at, Math.min(s.fade.until, now));
    return value * fadeBy(at, stop, s.fade.halfLifeDays) * fadeBy(stop, now, s.halfLifeDays);
  }
  return value * fadeBy(at, now, s.halfLifeDays);
}

/** A weight as the store keeps it: the use part, the vote part and when both were last faded to. */
export interface StoredWeight {
  use: number;
  vote: number;
  at: number;
}

/** The weight at `at`: `min(use part, cap) + vote part`, each faded (SPEC 13.4). Never below what the parts say, so a memory that nobody touches drifts to 0. */
export function weightAt(w: StoredWeight, at: number, s: WeightState): number {
  return Math.min(fadeTo(w.use, w.at, at, s), s.useCap) + fadeTo(w.vote, w.at, at, s);
}

/** The weight with a change of half-life that is still being applied taken in: faded to the moment of the change under the old half-life, so that the index fades it from there under the new one. */
export function settledWeight(w: StoredWeight, s: WeightState): StoredWeight {
  if (!s.fade || w.at >= s.fade.until) return w;
  return { use: fadeTo(w.use, w.at, s.fade.until, s), vote: fadeTo(w.vote, w.at, s.fade.until, s), at: s.fade.until };
}

/**
 * The weight after an event of `amount`: both parts faded to `now`, the amount added to the use part (capped when it is written) or the vote part, and `at` set to `now`.
 * `takeBack` is what is left of a vote that this event replaces or withdraws, taken from the vote part before the new amount is added.
 */
export function addToWeight(w: StoredWeight, part: 'use' | 'vote', amount: number, takeBack: number, now: number, s: WeightState): StoredWeight {
  const use = fadeTo(w.use, w.at, now, s);
  const vote = fadeTo(w.vote, w.at, now, s);
  return part === 'use' ? { use: Math.min(use + amount, s.useCap), vote: vote - takeBack, at: now } : { use, vote: vote - takeBack + amount, at: now };
}

/** The UTC day a time is in, counted from the epoch. */
export const dayOf = (t: number): number => Math.floor(t / DAY_MS);

/** What `castVote` did: a new vote, a vote changed to another reason, or the same vote again (nothing). `flagged` is true when the vote flagged the memory (`unsafe`). `weight` is the memory's weight at the time. */
export interface VoteResult {
  event: VoteEvent | 'unchanged';
  flagged: boolean;
  weight: number;
  /** Whether this vote added its person's flag (an unsafe vote is its person's flag, even when the memory was flagged by someone else already), which `flagged` does not say: that is only true when the memory's state changed. */
  flagAdded: boolean;
  /** Whether this vote, changed away from unsafe, took back the flag that its unsafe vote had made (#1675). */
  flagWithdrawn: boolean;
  /** How many different people have flagged the memory now (an unsafe vote is its person's flag), whether that hides it, and whether this vote is the flag that did (#1404). */
  flaggers: number;
  hidden: boolean;
  becameHidden: boolean;
}

/** What `recordUse` did: `counted` is false when the person's use of the memory was counted already on this UTC day. */
export interface UseResult {
  counted: boolean;
  weight: number;
}

/** A person's own vote on a memory. `agentId` is the agent that cast it for them, and '' for the person themselves. */
export interface OwnVote {
  reason: VoteReason;
  amount: number;
  t: number;
  agentId: string;
}

/** The history of a memory's weight (SPEC 13.4): each vote event and the count of uses and "not relevant" for each day. It holds no voter and no reader. */
export interface WeightHistory {
  /** The vote id pairs a withdrawal with the vote it ends, and leads to no person. */
  events: { voteId: string; event: VoteEvent; reason: VoteReason; amount: number; t: number }[];
  days: { day: number; kind: UseKind; n: number }[];
}

/** What the index is told of a change of weight: the memories whose weight was set, and the settings when they changed. */
export interface WeightChange {
  ids: string[];
  settings?: WeightSettings;
}

/** What `setWeightSettings` answers. */
/** `more` is true when a limit on the batches stopped the fade of the stored weights before it was done: the settings are saved and a sweep goes on with it. */
export type WeightSettingsResult = { ok: true; before: WeightSettings; settings: WeightSettings; more: boolean } | { ok: false; error: string };
