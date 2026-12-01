// An Admin reading the words of a request between a person's own reporters (#1389, PROJECT.md "An Admin Never Reads in Silence"): a held message's text or an agent's
// reason. This is the vocabulary of those reads: the thread each is recorded under in `chat_admin_reads`, what a record keeps in `detail` (names and ids, never any of
// the words), the exact sentences the person is shown, and the callouts a reporter session gets.
import type { AdminReadRow } from '../storage/types.js';
import type { AdminNotice } from './chatAdminNotices.js';

/** Every thread of these records starts with this. One thread per request, so its words never merge with a conversation's reading. */
export const REQUEST_PREFIX = 'request:';
/** The prefix of one person's records (`people.id`). */
export const requestPrefix = (ownerId: number): string => `${REQUEST_PREFIX}${ownerId}:`;
export const requestThread = (ownerId: number, requestId: string): string => `${requestPrefix(ownerId)}${requestId}`;

/** What was read: a held message between two sessions, or why an agent asked for a right. Names and session ids only, never the words. */
export type RequestSubject =
  | { what: 'message'; from: string; to: string; sessions: [from: string, to: string] }
  | { what: 'reason'; from: string; to: string; level: 'see' | 'send' };

/** One record as the person's console shows it. `doing` and `did` are the words after the Admin's name, the same ones the reporter callout uses. */
export interface RequestReadRecord {
  /** The callout's id too, so a session shows a read once, live or later. */
  id: string;
  requestId: string;
  admin: string;
  startedAt: number;
  lastSeenAt: number;
  /** Read in the last 30 seconds, until `until`. */
  live: boolean;
  until: number;
  unseen: boolean;
  what: 'message' | 'reason';
  from: string;
  to: string;
  level: 'see' | 'send' | null;
  /** The held message's two session ids, so a conversation view finds its records; null for a reason. */
  sessions: [string, string] | null;
  doing: string;
  did: string;
}

/** A session name longer than this is cut, in a held message's words only, so the longest line fits the reporter's 300 characters. */
const NAME_CUT = 60;
const cut = (name: string): string => (name.length > NAME_CUT ? `${name.slice(0, NAME_CUT - 1)}…` : name);

const held = (s: RequestSubject): string => `a held message in your Podium conversation between ${cut(s.from)} and ${cut(s.to)}`;
const levelWords = { see: 'see', send: 'send to' } as const;

/** "reading ...": after "Dana (an Admin) is " or "Dana and Alex (Admins) are ". */
const doingWords = (s: RequestSubject): string => (s.what === 'message' ? `reading ${held(s)}` : `reading why ${s.from} asks to ${levelWords[s.level]} ${s.to}`);
/** "read ...": after "Dana (an Admin) ", before the date. */
const didWords = (s: RequestSubject): string => (s.what === 'message' ? `read ${held(s)}` : `read why ${s.from} asked to ${levelWords[s.level]} ${s.to}`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number): string => String(n).padStart(2, '0');
/** `Nov 30 at 14:02 UTC`. The server does not know the person's time zone, so it says which one it used. */
function utcStamp(at: number): string {
  const d = new Date(at);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} at ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
}

/** A short stable code for an id: the same record gives the same code on every report, so a reporter shows its callout once. */
export function codeOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

export const encodeSubject = (s: RequestSubject): string => JSON.stringify(s);

/** One record, from its row: `live` while it was read in the last `liveMs`. */
export function requestRecord(row: AdminReadRow & { thread: string }, now: number, liveMs: number, unseen: boolean): RequestReadRecord {
  const s = JSON.parse(row.detail as string) as RequestSubject;
  return {
    id: `rq-${row.startedAt.toString(36)}-${codeOf(`${row.thread}|${row.admin}`)}`,
    requestId: row.thread.slice(row.thread.lastIndexOf(':') + 1),
    admin: row.admin,
    startedAt: row.startedAt,
    lastSeenAt: row.lastSeenAt,
    live: now - row.lastSeenAt < liveMs,
    until: row.lastSeenAt + liveMs,
    unseen,
    what: s.what,
    from: s.from,
    to: s.to,
    level: s.what === 'reason' ? s.level : null,
    sessions: s.what === 'message' ? s.sessions : null,
    doing: doingWords(s),
    did: didWords(s),
  };
}

/** The sentence of one record: present while the read is live, past with its date after. */
const requestLine =(r: RequestReadRecord): string => (r.live ? `${r.admin} (an Admin) is ${r.doing}.` : `${r.admin} (an Admin) ${r.did} on ${utcStamp(r.startedAt)}.`);

/** The fewest lines that name an Admin and still count the reads left over. */
const FEWEST_LINES = 2;

/**
 * The callouts of a person's reads, at most `room` of them and never fewer than two where there are two reads, because a count alone names no Admin: when they do
 * not all fit, the live ones and then the newest are kept, and the last line says how many more wait on My reporters, so none is silently dropped. The lines are
 * oldest first, as every `adminNotices` list is, so a board that drops its earliest line drops the oldest read first.
 */
export function requestNotices(records: RequestReadRecord[], room: number): AdminNotice[] {
  const ordered = [...records].sort((a, b) => Number(b.live) - Number(a.live) || b.startedAt - a.startedAt || a.id.localeCompare(b.id));
  const lines = Math.max(room, FEWEST_LINES);
  const shown = ordered.length > lines ? ordered.slice(0, lines - 1) : ordered;
  const rest = ordered.slice(shown.length);
  const out = [...shown].sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id)).map((r) => ({ id: r.id, at: r.startedAt, text: requestLine(r) }));
  if (rest.length) {
    out.push({
      id: `rq-more-${rest.length}-${codeOf(rest.map((r) => r.id).join('|'))}`,
      at: rest[0]!.startedAt,
      // Two or more, always: with one over, it would have fitted in place of this line.
      text: `${rest.length} more Admin reads are waiting for you on My reporters.`,
    });
  }
  return out;
}
