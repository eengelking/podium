// The pure part of the group channels (#1486, DECISIONS 88), shared by every adapter: neither adapter imports the other. Nothing here touches a
// database. A group channel is its own audience with its own tables (`gchannels`, `gchannel_messages`, `gchannel_agents`), none of them named
// `group_*` (My group's name) and none of them a row of `public_messages` or a conversation table.
import { BAD_CURSOR } from './peerText.js';
import { toChannelMessage, type DbChannelRow } from './chatRows.js';
import { nameBeforeArchive } from './channelDeleteRows.js';
import type { ARCHIVED_CHANNEL_SORTS, ArchivedChannelRow, ChannelDeleteDetail, ChannelDeleteRequest, GroupNotice, NoticeKind, NoticeSeverity } from './rows.js';
import type { ChannelChange, ChannelMessage, ChannelPostInput, ChannelThreadPage, GroupChannel, GroupChannelAgent, GroupChannelItem, GroupChannelLine, GroupChannelPage, MentionState } from './types.js';

/** The key of a group channel's read counts and flags: `gch:<group id>`. The id is the group's, which never changes, so a rename, an archive or an unarchive never moves it. */
export const groupChannelThread = (groupId: number): string => `gch:${groupId}`;

/** The columns of a channel message, in the one order every adapter selects them. */
export const GCH_COLS = 'id, author_kind, author_ref, author_name, text, created_at, issue, project, milestone, reply_to, thread_of, mentions_json, seq, author_id, edited_at, deleted_at';

/** The `group_changes` actions that are lines of a channel: a membership added or removed, and the archive, the unarchive and the rename of the group, which have no person. */
export const CHANNEL_LINE_ACTIONS = ['added', 'removed', 'revoked', 'restored', 'archived', 'unarchived', 'renamed'] as const;

/** The actions a person is told of (#1488): every line of a channel but the rename. */
export type NoticeAction = GroupNotice['action'];

/** The severity of a notice: the person who was removed is told at `critical`, a person added or restored at `info`, and anything else (someone removed or revoked, an archive, an unarchive) at `warning`. */
export const noticeSeverity = (action: NoticeAction, kind: NoticeKind): NoticeSeverity => {
  if (kind === 'removed' || action === 'deleted') return 'critical';
  return action === 'added' || action === 'restored' || action === 'delete_approved' || action === 'delete_expired' ? 'info' : 'warning';
};

/**
 * The `group_changes` actions of a permanent delete (#1496): a request, an approval, a refusal, a lapse and the delete itself. They are events for the Admins, never lines of a channel, so they are not in `CHANNEL_LINE_ACTIONS`
 * and the delete leaves them. Each may carry a `detail` of counts.
 */
const CHANNEL_DELETE_ACTIONS = ['delete_requested', 'delete_approved', 'delete_refused', 'delete_expired', 'deleted'] as const;
export const isDeleteAction = (action: NoticeAction): boolean => (CHANNEL_DELETE_ACTIONS as readonly string[]).includes(action);

/** One person told of one change, and why. */
export interface Told {
  personId: number;
  kind: NoticeKind;
}

/**
 * Who is told of one change (#1488), from what the adapter read: the ids of the current members of the group (not revoked, and never a person who is not in the group), and of the active Admins. The person who
 * acted is never told. The person removed or revoked is told as `removed` when they are not the one acting; a person who is `gone` (deleted) is told nothing and is not counted among the members. An archive and
 * an unarchive tell every member and, as `admin`, every Admin who is not a member. A member is listed once. The result is in person id order, so every adapter writes the same rows in the same order.
 */
export function toldFor(x: { action: NoticeAction; subject: number | null; by: number | null; gone: boolean; members: readonly number[]; admins: readonly number[]; maintainers?: readonly number[] }): Told[] {
  const skip = (id: number): boolean => id === x.by || (x.gone && id === x.subject);
  const told = new Map<number, NoticeKind>();
  // A permanent delete tells every Admin and no member of the channel (#1496): the person who acted knows, and the people who were in it are not told.
  if (isDeleteAction(x.action)) {
    for (const id of x.admins) if (!skip(id)) told.set(id, 'admin');
    return [...told].map(([personId, kind]) => ({ personId, kind })).sort((a, b) => a.personId - b.personId);
  }
  for (const id of x.members) if (!skip(id)) told.set(id, 'member');
  if ((x.action === 'removed' || x.action === 'revoked') && x.subject !== null && !skip(x.subject)) told.set(x.subject, 'removed');
  // An archive and an unarchive also tell the maintainers of the projects the group gives access to (#1433), then every Admin; a person who is a member and a maintainer and an Admin is told once, as the first.
  if (x.action === 'archived' || x.action === 'unarchived') {
    for (const id of x.maintainers ?? []) if (!skip(id) && !told.has(id)) told.set(id, 'maintainer');
    for (const id of x.admins) if (!skip(id) && !told.has(id)) told.set(id, 'admin');
  }
  return [...told].map(([personId, kind]) => ({ personId, kind })).sort((a, b) => a.personId - b.personId);
}

/** A row of `group_change_told` joined to its `group_changes` line, with the name of the person of the change now (null for none). */
export interface DbNotice {
  change_id: number;
  group_id: number;
  group_name: string;
  action: string;
  person_id: number;
  person_name: string | null;
  by_id: number | null;
  by_name: string;
  t: number;
  kind: string;
  /** The JSON counts of a permanent delete's line (#1496); null for every other line. */
  detail: string | null;
  /** How many channels the group has (0 or 1): a group of fewer than two people has none (#1433). */
  has_channel: number;
}

export const toGroupNotice = (r: DbNotice): GroupNotice => {
  const kind = r.kind as NoticeKind;
  const action = r.action as NoticeAction;
  return {
    changeId: Number(r.change_id), groupId: Number(r.group_id), groupName: r.group_name, action,
    personId: Number(r.person_id) === NO_PERSON ? null : Number(r.person_id), personName: r.person_name,
    byId: r.by_id == null ? null : Number(r.by_id), byName: r.by_name, t: Number(r.t), kind, severity: noticeSeverity(action, kind), hasChannel: Number(r.has_channel) > 0,
    ...(r.detail == null ? {} : { detail: JSON.parse(r.detail) as ChannelDeleteDetail }),
  };
};

/** The person a line of the archive or the unarchive names: nobody. */
export const NO_PERSON = 0;

export interface DbGroupChannel {
  id: number;
  name: string;
  created_at: number;
  unarchived_at: number | null;
}

export const toGroupChannel = (r: DbGroupChannel): GroupChannel => ({ id: Number(r.id), name: r.name, createdAt: Number(r.created_at), unarchivedAt: r.unarchived_at == null ? null : Number(r.unarchived_at) });

/** The people of an archived channel who get access again (a token not revoked), and its messages not deleted by their author, for the channel `c`. */
const ARCHIVED_PEOPLE = '(SELECT COUNT(*) FROM person_groups a JOIN people p ON p.id = a.person_id WHERE a.group_id = g.id AND p.revoked_at IS NULL)';
const ARCHIVED_MESSAGES = '(SELECT COUNT(*) FROM gchannel_messages m WHERE m.channel_id = g.id AND m.deleted_at IS NULL)';
/** The columns of an `ArchivedChannelRow` (#1511), from `ARCHIVED_FROM`. */
export const ARCHIVED_COLS = `g.id AS id, g.name AS name, c.name AS grp, COALESCE(c.archived_at, g.archived_at) AS archived_at, c.archived_by_id AS by_id, c.archived_by_name AS by_name, ${ARCHIVED_PEOPLE} AS n_people, ${ARCHIVED_MESSAGES} AS n_messages`;
/**
 * An archived group, with its archived channel when it has one (#1433): a group of fewer than two people has no channel, is archived all the same and is listed and unarchived like the others. A group
 * deleted for good (`deleted_at`) is not listed; its channel is gone.
 */
export const ARCHIVED_FROM = 'groups g LEFT JOIN gchannels c ON c.id = g.id';
export const ARCHIVED_WHERE = 'g.archived_at IS NOT NULL AND g.deleted_at IS NULL AND (c.id IS NULL OR c.archived_at IS NOT NULL)';
/** What each sort orders on; the rows then follow in the archived name and the id, so every adapter answers in one order. */
export const ARCHIVED_BY: Record<(typeof ARCHIVED_CHANNEL_SORTS)[number], string> = {
  at: 'COALESCE(c.archived_at, g.archived_at)',
  name: 'g.name_lower',
  group: 'COALESCE(c.name, g.name)',
  people: ARCHIVED_PEOPLE,
  messages: ARCHIVED_MESSAGES,
};

export interface DbArchivedChannel {
  id: number;
  name: string;
  /** The channel's own name, which is the group's name to restore; null for a group with no channel. */
  grp: string | null;
  archived_at: number;
  by_id: number | null;
  by_name: string | null;
  n_people: number;
  n_messages: number;
}

/** The row of one archived channel; the request to delete it is read apart (`request`), because the adapter reads it with its own queries. A group with no channel has no recorded archiver, so its archiver is none and its messages 0. */
export const toArchivedChannel = (r: DbArchivedChannel, request: ChannelDeleteRequest | null = null): ArchivedChannelRow => ({
  id: Number(r.id), name: r.name, group: r.grp ?? nameBeforeArchive(r.name, Number(r.archived_at)), archivedAt: Number(r.archived_at), archivedById: r.by_id == null ? null : Number(r.by_id), archivedByName: r.by_name ?? '',
  people: Number(r.n_people), messages: Number(r.n_messages), request,
});

export interface DbGroupChannelAgent {
  session_id: string;
  owner_id: number;
  added_at: number;
  active: number;
}

export const toGroupChannelAgent = (r: DbGroupChannelAgent): GroupChannelAgent => ({ sessionId: r.session_id, ownerId: Number(r.owner_id), addedAt: Number(r.added_at), active: Number(r.active) === 1 });

/** One `group_changes` row of a group, with the name of its person now (null for none). */
export interface DbLine {
  id: number;
  t: number;
  action: string;
  person_id: number;
  person_name: string | null;
  group_name: string;
  by_id: number | null;
  by_name: string;
}

/** A rename line keeps both names in its `group_name`, `<old> <new>`: a group name has no space, so the two are never confused. Any other line has neither. */
export const renameNames = (old: string, now: string): string => `${old} ${now}`;
const renamedFrom = (r: DbLine): { from: string | null; to: string | null } => {
  if (r.action !== 'renamed') return { from: null, to: null };
  const [from, to] = r.group_name.split(' ');
  return { from: from ?? null, to: to ?? null };
};

const toLine = (r: DbLine): GroupChannelLine => ({
  id: Number(r.id),
  t: Number(r.t),
  action: r.action as GroupChannelLine['action'],
  personId: Number(r.person_id) === NO_PERSON ? null : Number(r.person_id),
  personName: r.person_name,
  byId: r.by_id == null ? null : Number(r.by_id),
  byName: r.by_name,
  ...renamedFrom(r),
});

/**
 * A place in a channel: the time, then a line before a message at the same time (`rank` 0 and 1), then the line's id or the message's insertion number. The cursor of a page is the place of its oldest item,
 * and a page back starts strictly before it, so an item that has since been removed cannot break it.
 */
export interface Place {
  t: number;
  rank: 0 | 1;
  n: number;
}

const encodePlace = (p: Place): string => `${p.t}.${p.rank}.${p.n}`;

export function decodePlace(cursor: string): Place {
  const m = /^(\d{1,16})\.([01])\.(\d{1,16})$/.exec(cursor);
  if (!m) throw new Error(BAD_CURSOR);
  return { t: Number(m[1]), rank: Number(m[2]) as 0 | 1, n: Number(m[3]) };
}

/** The condition and values that keep the messages strictly older than the cursor (none for the newest page). A line at the same time is older than a message, so a message is older than a cursor only before its time, or at it by insertion number when the cursor is a message. */
export function messagesBefore(c: Place | null): { sql: string; args: number[] } {
  if (!c) return { sql: '1 = 1', args: [] };
  return c.rank === 0 ? { sql: 'created_at < ?', args: [c.t] } : { sql: '(created_at < ? OR (created_at = ? AND seq < ?))', args: [c.t, c.t, c.n] };
}

/** The same for the lines: a line is older than a message at its time, and by id than another line. */
export function linesBefore(c: Place | null): { sql: string; args: number[] } {
  if (!c) return { sql: '1 = 1', args: [] };
  return c.rank === 1 ? { sql: 't <= ?', args: [c.t] } : { sql: '(t < ? OR (t = ? AND id < ?))', args: [c.t, c.t, c.n] };
}

const newestFirst = (a: Place, b: Place): number => b.t - a.t || b.rank - a.rank || b.n - a.n;

/**
 * One page from the two kinds of row: `messages` and `lines` are each the newest rows before the cursor, newest first, up to `limit + 1` of each. The newest `limit` of both together are kept, oldest first; the extra
 * row only says there is an older page.
 */
export function mergePage(messages: readonly DbChannelRow[], lines: readonly DbLine[], limit: number, toMessage: (r: DbChannelRow) => GroupChannelItem & { kind: 'message' }): GroupChannelPage {
  const all = [
    ...messages.map((r) => ({ place: { t: Number(r.created_at), rank: 1 as const, n: Number(r.seq) }, item: toMessage(r) as GroupChannelItem })),
    ...lines.map((r) => ({ place: { t: Number(r.t), rank: 0 as const, n: Number(r.id) }, item: { kind: 'line' as const, line: toLine(r) } as GroupChannelItem })),
  ].sort((a, b) => newestFirst(a.place, b.place));
  const kept = all.slice(0, limit).reverse();
  const oldest = kept[0];
  return { items: kept.map((k) => k.item), older: all.length > limit && oldest ? encodePlace(oldest.place) : null };
}

/** One page of a thread (#1608) from the replies read newest first, `limit + 1` of them: the cursor is the place of the oldest reply kept, in the form `page` gives, so a thread pages as the channel does. A thread holds no lines. */
export function threadPlacePage(newestFirst: readonly DbChannelRow[], limit: number, total: number): ChannelThreadPage {
  const kept = newestFirst.slice(0, limit).reverse();
  const oldest = kept[0];
  return { messages: kept.map(toChannelMessage), older: newestFirst.length > limit && oldest ? encodePlace({ t: Number(oldest.created_at), rank: 1, n: Number(oldest.seq) }) : null, total };
}

/** Why the author of a message cannot be stored or changed: who they are in the channel. A person is their `people.id`; an agent is its session; a reporter is never in a group channel. */
type GroupAuthor = { kind: 'person'; personId: number } | { kind: 'agent'; sessionId: string } | { kind: 'none' };

export function authorOf(input: ChannelPostInput): GroupAuthor {
  if (input.authorKind === 'person') return input.authorId == null ? { kind: 'none' } : { kind: 'person', personId: input.authorId };
  if (input.authorKind === 'orchestrator' || input.authorKind === 'subagent') return { kind: 'agent', sessionId: input.authorRef };
  return { kind: 'none' };
}

/** A message row with the channel it is in, for the one read across channels (`findCopy`). */
export type DbChannelRowIn = DbChannelRow & { channel_id: number };

/**
 * The `LIKE` pattern that cuts the rows down to the ones that can hold a mention with this copy id (#1525): a candidate filter, and `holdsCopy` decides. Every adapter runs it with a backslash as the
 * escape character, so the `_` of an id (a copy id is `pm_` and hex) is written `\_` and matches only itself. An id with any character other than a letter, a digit, `_`, `.`, `:`, `@` or `-` (a `%`,
 * a quote, a backslash) is not put in the pattern at all: it widens to every row with a copy.
 */
export const copyLike = (copyId: string): string => (/^[\w.:@-]+$/.test(copyId) ? `%"copyId":"${copyId.replaceAll('_', '\\_')}"%` : '%"copyId":"%');

/** Whether a message has a mention that keeps this copy id. */
const holdsCopy = (m: ChannelMessage, copyId: string): boolean => m.mentions.some((x) => x.copyId === copyId);

/** What `setMention` changes in one mention. */
export type MentionPatch = { state: MentionState; why?: string | null; copyId?: string | null };

/** The first of the candidate rows (already oldest first) that really holds the copy, with its channel; null when none does. */
export function firstCopy(rows: readonly DbChannelRowIn[], copyId: string): { groupId: number; message: ChannelMessage } | null {
  for (const r of rows) {
    const message = toChannelMessage(r);
    if (holdsCopy(message, copyId)) return { groupId: Number(r.channel_id), message };
  }
  return null;
}

/**
 * Whether a message has a mention of `sessionId` in one of `states` that moved there at or after `since` (#1525). The time is filtered here and not in SQL, because it is the mention's `stateAt` inside
 * `mentions_json`, not the message's `created_at`: a message allowed or released long after it was posted still calls the agent in. So `mentionsSince` reads every row of the channel that mentions
 * the session, which Chat retention bounds.
 */
export const mentionedSince = (m: ChannelMessage, f: { sessionId: string; states: readonly MentionState[]; since: number }): boolean =>
  m.mentions.some((x) => x.sessionId === f.sessionId && f.states.includes(x.state) && x.stateAt >= f.since);

/** What an edit or a delete finds when the author is not a current member, or the channel is not live: no such message. */
export const NOT_FOUND: Extract<ChannelChange, { ok: false }> = { ok: false, reason: 'not-found' };
