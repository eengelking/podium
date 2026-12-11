// What an Admin does to a person's memories, and to a project's when the Admin is not a member, and how it is told (#1403, SPEC 13.3 and 13.13, DECISIONS 82): the thread each read is recorded under in
// `chat_admin_reads`, the thread an Admin's delete or purge is owed on, and the sentences a person is shown. Words only: an Admin, a project, and for a delete or a purge the reason the Admin typed. Never a
// memory's name, description, tag or text.
import type { MemoryActKindName } from '../storage/types.js';

/** The threads of an Admin's reads of one person's own memories start with this, then the person's `people.id`. One thread for every look at that person's list or memories. */
export const PERSON_MEMORY_PREFIX = 'pmr:';
export const personMemoryThread = (ownerId: number): string => `${PERSON_MEMORY_PREFIX}${ownerId}`;

/** The person a `pmr:<id>` thread names; null for any other thread. */
export function personOfMemoryThread(thread: string): number | null {
  const m = thread.startsWith(PERSON_MEMORY_PREFIX) ? /^\d{1,12}$/.exec(thread.slice(PERSON_MEMORY_PREFIX.length)) : null;
  return m ? Number(m[0]) : null;
}

/** What the callout and the notice say while the read is live, after "Dana (an Admin) ", and after it. */
export const MEMORY_READ_LIVE = 'is reading your memories';
export const MEMORY_READ_PAST = 'read your memories';

/** The records of an Admin's delete or purge are owed to each person told on a thread of their own (`mact:<people.id>`), apart from `act:`, which Chat's overview marks seen. */
export const MEMORY_ACT_PREFIX = 'mact:';
export const memoryActThread = (personId: number): string => `${MEMORY_ACT_PREFIX}${personId}`;
const MEMORY_ACT_KINDS: readonly MemoryActKindName[] = ['memory_deleted', 'memory_purged'];
export const isMemoryAct = (kind: string): kind is MemoryActKindName => (MEMORY_ACT_KINDS as readonly string[]).includes(kind);

/** The longest reason the Admin types. A callout, which a reporter shows in about 300 characters with the Admin's name before it, carries the words in at most WORDS_MAX, the reason cut to what is left. */
export const REASON_MAX = 300;
const WORDS_MAX = 220;

/** What the Admin did, after the Admin's name: the words the record keeps, the console shows and the reporter's callout says. `project` is set for a project's memory the Admin is not a member of. */
export function memoryActWords(kind: MemoryActKindName, reason: string, project?: string): string {
  const of = project === undefined ? 'one of your memories' : `a memory of ${project}`;
  const member = project === undefined ? '' : ', not being a member';
  const what = kind === 'memory_deleted' ? `deleted ${of}${member}` : `purged ${of}, with every copy, for an exposed secret${member}`;
  const head = `${what}. Reason: `;
  const room = Math.max(40, WORDS_MAX - head.length);
  return `${head}${reason.length > room ? `${reason.slice(0, room - 1)}…` : reason}`;
}

/** The line a person sees: the Admin and the words, ending in one full stop. */
export const memoryActLine = (who: string, words: string): string => `${who} ${words}${/[.!?…]$/.test(words) ? '' : '.'}`;
