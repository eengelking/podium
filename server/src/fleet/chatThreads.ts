// Threads in Chat (#1608): the replies to one message, the root, on every audience. What the audiences share lives here: how a post names its root, the refusals, the words an agent is handed with a
// reply, and how an agent's read puts each root's replies after it. Nothing here reads a store or names an audience: each service finds the root through its own store and passes it in.
import type { ChannelMessage, ReplyCounts } from '../storage/types.js';
import { fail, type Fail } from './chatTypes.js';

/** The longest id a post may name as its root; a message id is far shorter. */
const MAX_ID = 64;
/** How much of the root's text an agent is handed with a reply, in characters; a longer one is cut and says so. */
const ROOT_EXCERPT = 280;
/** The most replies of one root an agent's read returns: a thread longer than this shows its newest, and the cursor of the main page is not touched. */
export const AGENT_THREAD_REPLIES = 100;

/** The refusal codes of a thread. They are stable: the console reads them. */
const THREAD_CODES = {
  /** `threadOf` is not a string of a sane length. */
  invalid: 'invalid-thread',
  /** The root is not a message of this place (another channel, group, conversation or Direct Message, or none at all). */
  notFound: 'thread-not-found',
  /** The root is itself a reply: a thread is one level deep (#1601 may change that). */
  ofReply: 'thread-of-reply',
  /** A reply is pinned only through its root. */
  notPinnable: 'reply-not-pinnable',
} as const;

/** The root a post names: null for a message of the main chat, the id for a reply, or the refusal for a `threadOf` that is not an id. */
export function rootOf(body: Record<string, unknown>): { root: string | null } | Fail {
  const raw = body.threadOf;
  if (raw === undefined || raw === null || raw === '') return { root: null };
  if (typeof raw !== 'string' || raw.length > MAX_ID) return fail(400, 'threadOf must be the id of the message the thread is about.', THREAD_CODES.invalid);
  return { root: raw };
}

/** The refusal for a root that is not in this place. Another place's id and an id nothing holds are the same answer, so it says nothing of where a message is. */
export const noRoot = (): Fail => fail(404, 'There is no such message to start a thread on in this place.', THREAD_CODES.notFound);

/** The refusal for a root that is itself a reply: a reply to a reply is not built. */
const rootIsReply = (): Fail => fail(400, 'That message is a reply in a thread, and a thread has one level. Reply to the message the thread is about.', THREAD_CODES.ofReply);

/** The refusal for pinning a reply: the pin of a thread is its root's. */
export const replyNotPinnable = (): Fail => fail(400, 'A reply cannot be pinned on its own. Pin the message the thread is about, and its thread goes with it.', THREAD_CODES.notPinnable);

/** What `rootOf`'s id found: the message in this place, or the refusal. A tombstone is a root, and its thread still reads under it. */
export function checkedRoot(found: { threadOf: string | null } | null): Fail | null {
  if (!found) return noRoot();
  return found.threadOf === null ? null : rootIsReply();
}

/** The part of a root an agent is handed with a reply to it. */
export interface RootWords {
  authorName: string;
  text: string;
  deletedAt: number | null;
}

/** The root's text cut to a sensible length for an agent; `deleted` for a root its author took back. */
export function excerptOf(root: RootWords): string {
  if (root.deletedAt !== null) return '(deleted)';
  const flat = root.text.replace(/\s+/g, ' ').trim();
  return flat.length > ROOT_EXCERPT ? `${flat.slice(0, ROOT_EXCERPT)}... (cut)` : flat;
}

/** The words that say a text was written in a thread, and on whose message and which. */
const inThread = (root: RootWords): string => `in a thread on ${root.authorName}'s message "${excerptOf(root)}"`;

/** What an agent is handed for a message written in Chat: `From Podium Chat, <where>, <author> wrote:`, with the thread when it is a reply (decision b of #1608). */
export const chatFrame = (where: string, author: string, text: string, root: RootWords | null): string => `From Podium Chat, ${where}, ${author} wrote${root ? ` ${inThread(root)}` : ''}:\n${text}`;

/** The text a conversation or a Direct Message hands an agent: the text, and for a reply the thread it is in before it. */
export const threadedText = (text: string, root: RootWords | null): string => (root ? `Written ${inThread(root)}:\n${text}` : text);

/** What an agent's read of a channel asks of its store to put replies after their roots. */
export interface ThreadReads {
  /** The reply counts of these roots, one grouped read. */
  counts: (ids: string[]) => Promise<ReplyCounts>;
  /** The newest replies of one root, oldest first, at most `AGENT_THREAD_REPLIES`. */
  replies: (root: string) => Promise<ChannelMessage[]>;
}

/** Each root of a page with its replies after it, oldest first: `[root, ...replies]`. A root with none is alone. Replies whose root is not on the page are not here: an agent reads a thread through its root. */
export async function withReplies(roots: ChannelMessage[], io: ThreadReads): Promise<ChannelMessage[][]> {
  if (roots.length === 0) return [];
  const counts = await io.counts(roots.map((m) => m.id));
  return Promise.all(roots.map(async (m) => (counts[m.id] ? [m, ...(await io.replies(m.id))] : [m])));
}

/** How many of the newest groups fit in `max` characters of text (at least one), for the agent's cap: the same rule a main page is cut by, counting a root with all its replies as one. */
export function groupsThatFit(groups: ChannelMessage[][], max: number): number {
  let used = 0;
  let keep = 0;
  for (let i = groups.length - 1; i >= 0; i--) {
    used += groups[i]!.reduce((n, m) => n + m.text.length, 0);
    if (used > max && keep > 0) break;
    keep++;
  }
  return keep;
}
