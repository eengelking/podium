// The Chat page's shared types and small helpers (#1034). Nothing here touches a database.
import { createHash } from 'node:crypto';
import type { PeerStoreApi } from '../storage/types.js';
import type { RespondStore } from './respond.js';
import { personKeyOf } from './peerTypes.js';

/**
 * The channels: General (everyone signed in), My group (a person and their own agents), and a public channel someone opened (#1035), which is named by its own
 * name. A name is never `general` or `group` (the store refuses both), so the three kinds cannot be mistaken for one another. Whether a name is a channel that exists
 * is the channel service's to say (`ChannelChat.resolve`); a value of this type has already been through it.
 */
export type ChannelId = string;
export const GENERAL = 'general';
export const GROUP = 'group';
/** General and every public channel are the public audience: everything in them is readable by every signed-in person, every reporter and every Admin. */
export const isPublicChannel = (c: ChannelId): boolean => c !== GROUP;
/** What a channel is called to a person: General, My group, or the public channel's own name. */
export const channelName = (c: ChannelId): string => (c === GENERAL ? 'General' : c === GROUP ? 'My group' : c);

/** Who is signed in to the browser: a person (`personId` set) or the admin secret (null). */
export interface ChatViewer {
  name: string;
  /** As the Admin log names the actor. */
  actor: string;
  admin: boolean;
  personId: number | null;
}

export interface Fail {
  ok: false;
  status: number;
  error: string;
  /** The refusal's code (a lowercase, hyphenated word such as `name-taken`), which a form reads to say which field is wrong (#1035, #1612). Not in every refusal. */
  code?: string;
}
export const fail = (status: number, error: string, code?: string): Fail => ({ ok: false, status, error, ...(code ? { code } : {}) });
/** A conversation that is not there, and one the viewer may not read, are answered in the same words, so nothing says which (#1051). */
export const noConversation = (): Fail => fail(404, 'There is no such conversation.');
/** A text with nothing in it, or nothing left once it is cleaned. */
export const emptyMessage = (): Fail => fail(400, 'The message is empty. Write the text to send.');
/** The admin secret has no person, so it has no messages of its own to change. */
export const noOwnMessages = (): Fail => fail(403, 'The admin secret has no messages of its own to change. Sign in with your own name.');

/** The thread names the read state keeps counts under. General's is `public`; another public channel's is `public:<name>`. */
export const publicThread = 'public';
export const channelThread = (c: ChannelId): string => (c === GENERAL ? publicThread : `${publicThread}:${c}`);
/** The channel a thread names, when it is a public channel other than General (`public:<name>`). */
export const channelOfThread = (thread: string): string | null => (thread.startsWith(`${publicThread}:`) ? thread.slice(publicThread.length + 1) : null);
/** A person's group thread: `group:` and the person's `people.id` (#1284), never a name, so a person who takes a deleted person's name has a thread of their own. */
export const groupThread = (ownerId: number): string => `group:${ownerId}`;

/** A person by `people.id` and the name shown for them (#1284). The id is who they are; the name is only text and can be anything a person is called. */
export interface PersonRef {
  id: number;
  name: string;
}

/** An Admin who is reading a thread now (#1034): since when, and until when it counts as live if the Admin reads no more. Epoch milliseconds. */
export interface AdminReading {
  admin: string;
  since: number;
  until: number;
}
/** A direct message's thread: `dm:` and its two session ids, the smaller first. */
export const dmThread = (a: string, b: string): string => `dm:${a <= b ? `${a}|${b}` : `${b}|${a}`}`;
/** The id a person has in a direct message of their own with one agent: `person:<people.id>` (#1284), never the name, so a newcomer who takes a deleted person's name is not that person. */
export const personId = (id: number): string => personKeyOf(id);
export const isPersonId = (id: string): boolean => id.startsWith('person:');

/** The scope keys of a channel's flags in `settings`: General for everyone, General for one person's agents, and a group. */
const GLOBAL_SCOPE = 'public:global';
const personScope = (personId: number): string => `public:person:${personId}`;
export const groupScope = (ownerId: number): string => `group:${ownerId}`;
/** The same two flags of a public channel other than General (#1035): its own keys, so pausing one never touches General or another. General keeps its keys. A person is named by `people.id` (#1284). */
export const channelGlobalScope = (c: ChannelId): string => (c === GENERAL ? GLOBAL_SCOPE : `channel:${c}:global`);
export const channelPersonScope = (c: ChannelId, personId: number): string => (c === GENERAL ? personScope(personId) : `channel:${c}:person:${personId}`);
/** The prefix every flag scope of one public channel starts with, to forget them when it is removed. */
export const channelScopePrefix = (c: ChannelId): string => `channel:${c}:`;

/**
 * A group channel (#1489, DECISIONS 88) is its own audience, not a `ChannelId`: it is named by the id it shares with its group, `gch:<id>`, and never by a name, so a name
 * can never resolve to General, a public channel, My group or another group's channel. This is the whole of its address; `isPublicChannel` knows nothing of it.
 */
export const groupChannelAddress = (id: number): string => `gch:${id}`;
/** The group channel an address (`gch:5`) or a bare id (`5`) names, or null for anything else: a name, a zero, a longer number, a different prefix. */
export function groupChannelIdOf(raw: unknown): number | null {
  const m = typeof raw === 'string' ? /^(?:gch:)?([1-9]\d{0,9})$/.exec(raw) : null;
  return m ? Number(m[1]) : null;
}
/** A group channel's thread, the key of its read counts: the same string as its address. */
export const groupChannelThreadOf = (id: number): string => groupChannelAddress(id);
/** The group channel a thread names, or null for any other thread. */
export const groupChannelOfThread = (thread: string): number | null => (thread.startsWith('gch:') ? groupChannelIdOf(thread) : null);
/** The scope keys of a group channel's flags in `settings`: the Admin's for everyone in it, and one person's for their own agents. */
export const gchGlobalScope = (id: number): string => `gch:${id}:global`;
export const gchPersonScope = (id: number, personId: number): string => `gch:${id}:person:${personId}`;

/** A short mark of some content, so a read record can tell one thing from another and never holds the words. */
export const contentHash = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 32);

/** When a message's words last changed: an edit counts as newer content (DECISIONS 98). */
export const changedAt = (writtenAt: number, editedAt: number | null): number => Math.max(writtenAt, editedAt ?? 0);
/** The time of the newest of these, or undefined for none: what an Admin's read of them included (DECISIONS 98). */
export const newestOf = <T>(rows: readonly T[], at: (row: T) => number): number | undefined => (rows.length ? rows.reduce((n, r) => Math.max(n, at(r)), 0) : undefined);

/** Something that happened in Chat that the Admin log records: ids and who, never text. */
export type ChatEvent =
  // A group channel (#1489): ids and who, never text. `what` is the action; `everyone` is an Admin's stop for the whole channel. `delivered` and `dropped` are what became of a message handed to an agent (#1525).
  | { kind: 'gch'; what: 'sent' | 'edited' | 'deleted' | 'agent_joined' | 'agent_left' | 'paused' | 'resumed' | 'disconnected' | 'reconnected' | 'delivered' | 'dropped'; id: number; by: string; messageId?: string; sessionId?: string; everyone?: boolean }
  | { kind: 'sent' | 'delivered' | 'dropped'; channel: ChannelId; owner: string | null; by: string; messageId: string; sessionId: string | null; why?: string }
  | { kind: 'paused' | 'resumed' | 'disconnected' | 'reconnected' | 'cleared'; channel: ChannelId; owner: string | null; by: string; everyone: boolean; count: number }
  | { kind: 'dm_sent'; owner: string; by: string; messageId: string; sessionId: string }
  | { kind: 'across'; owner: string; person: string; by: string; messageId: string; sessionId: string; approval: boolean }
  | { kind: 'message_edited' | 'message_deleted'; scope: 'channel' | 'dm'; channel: ChannelId | null; owner: string | null; by: string; messageId: string }
  | { kind: 'dm_deleted'; owner: string; by: string; a: string; b: string; count: number }
  // A Direct Message concluded because an agent in it ended (#1283); nobody did it, so there is no `by`.
  | { kind: 'dm_concluded'; owner: string; a: string; b: string; count: number }
  // `gch` (#1490): `channel` is the group channel's name when it was read, `owners` the people told, `empty` that it had no members (so the other Admins are told) and `unreachable` that there was no one to tell at all.
  | { kind: 'admin_read'; by: string; scope: 'group' | 'dm' | 'gch'; thread: string; owners: string[]; channel?: string; empty?: true; unreachable?: true; sole?: true; search?: true }
  // `owners` are the names the Admin log shows; who is told is found by id (#1284).
  | { kind: 'admin_browse'; by: string; person: string }
  // An Admin's read of a group channel refused while orchestrator messaging is off (DECISIONS 88, #1458): the channel by id and the name it has now.
  | { kind: 'admin_read_refused'; by: string; id: number; channel: string }
  | { kind: 'conversation_opened'; by: string; conversation: string; members: number }
  | { kind: 'conversation_sent'; by: string; conversation: string; messageId: string }
  | { kind: 'conversation_message_edited' | 'conversation_message_deleted'; by: string; conversation: string; messageId: string }
  | { kind: 'conversation_members_added'; by: string; conversation: string; count: number }
  | { kind: 'conversation_left'; by: string; conversation: string; deleted: boolean }
  | { kind: 'purged'; channelMessages: number; groupChannelMessages: number; directMessages: number }
  // A pin (#1036): the thread and the message id, never its text. `pinner` is the name of the person whose pin was removed, `byAdmin` that an Admin removed another person's, and `told` how many of that
  // person's live reporter sessions show it now.
  | { kind: 'pinned'; by: string; thread: string; messageId: string }
  | { kind: 'unpinned'; by: string; thread: string; messageId: string; pinner: string; byAdmin: boolean; told: number }
  | { kind: 'channel_opened' | 'channel_edited' | 'channel_removed'; channel: ChannelId; by: string; messages?: number; /** An Admin's edit or removal of a channel somebody else opened (#1328): who opened it, and how many of their live reporter sessions show the notice now. */ opener?: string; told?: number; unrecorded?: true };

/** What Chat tells the host changed, and so the whole of what the stream carries: a change counter and a coarse scope, no name, count or id (#1034). */
export type ChatScope = 'public' | 'group' | 'dm';
export interface ChatSignal {
  scope: ChatScope;
  rev: number;
}
/** The scope a channel's change belongs to: a public channel (General included) is public, My group is a group. */
export const scopeOf = (c: ChannelId): ChatScope => (isPublicChannel(c) ? 'public' : 'group');

/** What the Chat service needs of the fleet. The fleet implements it. */
export interface ChatHost {
  readonly now: () => number;
  readonly peers: PeerStoreApi;
  readonly respond: RespondStore;
  respondFlagsOn(): boolean;
  featureOn(id: string): boolean;
  isLive(sessionId: string): boolean;
  /** A session's name and owner as last stored (a session that has ended is still known), or null when it is not. */
  /** A stored session's name and owner: `owner` is display text, and who owns it is `ownerId` (#1284), null for the admin secret's session or one whose person was deleted. */
  /** `ended` is true for a session that finished (#1283); a lost heartbeat is not that, because a report may undo it. */
  sessionOf(sessionId: string): Promise<{ name: string; owner: string | null; ownerId: number | null; ended?: boolean } | null>;
  liveIds(): string[];
  /** The admin secret and anything else that must never be stored or sent on. */
  secrets(): string[];
  /** How long an Admin's read stays live after its last ping when a test server shortens it (#1623); unset, it is `LIVE_MS`. */
  readonly readLiveMs?: number;
  /** Tells open consoles that Chat changed (content-free). */
  signal(s: ChatSignal): void;
  warn(what: string, err: unknown): void;
}
