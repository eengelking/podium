// An Admin reading a person's group or a Direct Message is recorded and the people in it are told (#1034). Reads of one thread by one Admin less than
// 30 minutes apart are one reading session, with one record unless a later read is of something else (DECISIONS 98). A reading is live while the Admin read it in the last 30 seconds.
// A record holds who, which thread and when, never any text. General is public and is never recorded.
import type { AdminReadKind, AdminReadRow, AdminStopKindName, ChatAdminReadsApi, MemoryActKindName, ReadContent } from '../storage/types.js';
import { ACTIVITY_LEASE_SLACK_MS } from './activity.js';
import { actThread } from './adminActs.js';
import { NOTICE_TTL_MS, type AdminNotice } from './chatAdminNotices.js';
import { nameKey } from '../storage/rows.js';
import { LOOP_ID, parseSessionThread, readNeedsLoop, sessionPhrase, sessionSubject, sessionThreadPrefix, type ParsedSessionThread, type SessionReadKind } from './sessionReads.js';
import type { ChatCore } from './chatCore.js';
import { REQUEST_PREFIX, codeOf, encodeSubject, requestNotices, requestPrefix, requestRecord, requestThread, type RequestReadRecord, type RequestSubject } from './requestReads.js';
import { PROJECT_READ_PREFIX, readerWho } from './projectReadWords.js';
import { PERSON_MEMORY_PREFIX, isMemoryAct, memoryActLine, memoryActThread, memoryReadWords, personOfMemoryThread } from './memoryReadWords.js';
import { adminWho } from './credentialReplacements.js';
import { groupChannelOfThread, groupThread, type AdminReading, type ChatViewer } from './chatTypes.js';

/** Reads of one thread by one Admin this close together are one reading session. */
export const SESSION_GAP_MS = 30 * 60_000;
/** A reading is live this long after the Admin's last read. The Admin's open thread pings every 15 seconds to keep it so. */
export const LIVE_MS = 30_000;
/** The readings on record are read from the store at most this often for the reports of every session (#1062); a note or a stop drops them at once. */
const RECENT_CACHE_MS = 2_000;
/** A thread with no subject (a deleted conversation) is remembered this long, so it is looked up once per window and not on every report; short, so a conversation or session that appears after is still told (#1062). */
export const NO_SUBJECT_MS = 10_000;

export type AdminReadRecord = AdminReadRow;

/** What the callout says of a look at a person's list of conversations. */
const LIST_PHRASE = 'is looking at your Podium conversation list';


/** A reporter session of the person that is told, and what the Admin stopped, in the words after "the Admin": `removed all but the pinned messages in your Podium group`. */
export interface Told {
  sessionId: string;
  about: string;
}

/**
 * Whose thread an Admin is reading: the people who are told, what the callout says, and what the Admin log says it was. `phrase` is what the Admin is doing,
 * to be read after the Admin's name: `is reading your Podium group`. It names the conversation, so a person with several open knows which.
 */
export interface ReadSubject {
  scope: 'group' | 'dm' | 'list' | 'session' | 'gch' | 'pmem';
  thread: string;
  /** The people in the thread, folded names: the group's person, or the owner and the person of a conversation. For the Admin log and the console's signals only; it is never what decides who is told. */
  owners: string[];
  /** The same people by `people.id` (#1284): the ones who are told in every live reporter session, and owed the record. A person is never found by name here, so a person who takes a deleted person's name is told of nothing. */
  people: number[];
  phrase: string;
  /** For a look at a person's list: the person's name as typed, for the Admin log. */
  person?: string;
  /** For a group channel (#1490): its name when it was read, for the Admin log. */
  channel?: string;
  /** For a group channel: it had no members, so the other Admins are the people told. */
  empty?: boolean;
  /** For a group channel: nobody could be told but the reader (no members and no other Admin), which the Admin log says. */
  unreachable?: boolean;
  /** For a group channel: the reader is the only Admin who can sign in, so no other Admin could be told (whether or not the channel has members), which the Admin log and the reader say. */
  sole?: boolean;
  /** For a group channel: the Admin searched it (#1036) rather than opened it, which the Admin log says. */
  search?: boolean;
}

/**
 * The subject of an Admin's read of a group channel (#1490): the people told are its current members when it was read (`people`, by id), or, when it has none, the other Admins.
 * `search` is the Admin's search of group channels rather than the opening of one, which tells the same people in other words.
 */
export function groupChannelSubject(id: number, channel: string, who: { names: readonly string[]; ids: readonly number[] }, how: { search?: boolean; empty?: boolean; unreachable?: boolean; sole?: boolean } = {}): ReadSubject {
  const doing = how.search ? 'is searching' : 'is reading';
  const phrase = how.empty ? `${doing} the group channel ${channel}, which has no members` : `${doing} the group channel ${channel}, which you are in`;
  return { ...readSubject('gch', `gch:${id}`, phrase, who), channel, ...(how.empty ? { empty: true } : {}), ...(how.unreachable ? { unreachable: true } : {}), ...(how.sole ? { sole: true } : {}), ...(how.search ? { search: true } : {}) };
}

/** Whose recorded session an Admin is replaying: the person told, and what the callout says. */
export type ReplaySubject = Omit<ReadSubject, 'scope'> & { scope: 'replay' };

/** The one builder of a read's subject, for every path an Admin reads a person's content by: who is told, by id (`ids`), and the names the Admin log carries (`names`, folded, each once). */
export function readSubject<S extends ReadSubject['scope'] | 'replay'>(scope: S, thread: string, phrase: string, who: { names?: readonly string[]; ids: readonly number[] }): Omit<ReadSubject, 'scope'> & { scope: S } {
  return { scope, thread, owners: [...new Set((who.names ?? []).map(nameKey))], people: [...new Set(who.ids)], phrase };
}

/** The subject of an Admin's reading of a person's group: the person is told in the console and in each of their reporter sessions. */
export const groupSubject = (ownerId: number, name?: string): ReadSubject => readSubject('group', groupThread(ownerId), 'is reading your Podium group', { names: name === undefined ? [] : [name], ids: [ownerId] });

/** The thread an Admin's replay of a person's recorded session is recorded under (#1075). */
export const replayThread = (sessionId: string): string => `replay:${sessionId}`;

/** What the callout says of a replay of a recorded session. */
const replayPhrase = (name: string): string => `is replaying your recorded Podium session ${name}`;

/** The thread an Admin's look at a person's list of conversations is recorded under: the person's `people.id` (#1284). */
export const listThread = (ownerId: number): string => `list:${ownerId}`;

/** The subject of an Admin's look at a person's list of conversations; with the person's name (as typed) when the Admin log is to name them. */
export const listSubject = (ownerId: number, name?: string): ReadSubject => ({ ...readSubject('list', listThread(ownerId), LIST_PHRASE, { names: name === undefined ? [] : [name], ids: [ownerId] }), ...(name === undefined ? {} : { person: name }) });

/** The person a `group:<id>` or `list:<id>` thread names, or null for any other thread and for one that still holds a name the upgrade left alone. */
const personOfThread = (thread: string, prefix: string): number | null => {
  const rest = thread.startsWith(prefix) ? thread.slice(prefix.length) : '';
  return /^\d+$/.test(rest) ? Number(rest) : null;
};

const rowKey = (r: AdminReadRow & { thread: string }): string => `${r.thread}\n${r.admin}\n${r.startedAt}`;

/** The kinds of an Admin's stop that a reporter shows from the record (#1328), an Admin's removal of a person's pin (#1036), and an Admin's assignment of a departed person's pins (#1515). */
const STOP_KINDS: ReadonlySet<AdminReadKind> = new Set<AdminReadKind>(['links_paused', 'links_resumed', 'link_removed', 'channel_edited', 'channel_removed', 'pin_removed', 'pins_assigned']);

/** The owed stops and the held notices in the order they happened, a stop first when both are at one moment (a stable sort). */
const later = (stops: AdminNotice[], held: AdminNotice[]): AdminNotice[] => [...stops, ...held].sort((a, b) => a.at - b.at);

/** What one read included (`ReadContent` without the live window, which is this service's). */
export type ReadMark = Omit<ReadContent, 'liveMs'>;

/** Adds a live record to the Admins reading one thing: one entry for each Admin, however many records of theirs are live (#1458). */
function addReader(list: AdminReading[], r: AdminReadRow, liveMs: number): void {
  const until = r.lastSeenAt + liveMs;
  const mine = list.find((x) => nameKey(x.admin) === nameKey(r.admin));
  if (!mine) return void list.push({ admin: r.admin, since: r.startedAt, until });
  mine.since = Math.min(mine.since, r.startedAt);
  mine.until = Math.max(mine.until, until);
}

/** A session shows at most this many owed stops at once (#1328), the newest. */
const MAX_STOPS = 64;

/** A thread that records a read of a session's content: a replay (#1075), an ask or stored Activity (#1073, #1074), or a group channel its person is in (#1490). A session peer messaging does not know is told of these. */
const isSessionRead = (thread: string): boolean => thread.startsWith('replay:') || thread.startsWith(PROJECT_READ_PREFIX) || thread.startsWith(PERSON_MEMORY_PREFIX) || parseSessionThread(thread) !== null || groupChannelOfThread(thread) !== null;

export class AdminReads {
  /** What a thread's callout says, from the last time it was noted or looked up, so a report costs no scan of the conversations. */
  private readonly known = new Map<string, { subject: ReadSubject | ReplaySubject | null; at: number }>();
  /** The readings of the last few minutes as the store gave them, and when: what every session's report reads, so a report costs no store read (#1062). Dropped by every write. */
  private recentCache: { at: number; rows: (AdminReadRow & { thread: string })[] } | null = null;
  /** Counts the writes, so a read of the store that began before one is not kept (#1062). */
  private writes = 0;
  /** What each person is owed (stops, #1328, and reads of requests, #1389) as the store gave it, and when. Dropped by every write and every look, so it is held up to `NOTICE_TTL_MS`. */
  private readonly owedCache = new Map<number, { at: number; rows: (AdminReadRow & { thread: string })[] }>();
  /** Replaced by the Chat service: what a direct-message thread's callout says, from the conversation. Null when there is none. */
  resolve: (thread: string) => Promise<ReadSubject | null> = async () => null;
  /** Replaced by the fleet (#1433): what a read of a project's memories, or of a session shown them, says and whom it tells, from the project's maintainers now. Null when there is none. */
  resolveProject: (thread: string) => Promise<ReadSubject | null> = async () => null;
  /** Set by the fleet (#1433): called after an Admin's read of a person's session is recorded, to tell the maintainers of the projects that session was shown memories of. A failure is the caller's. */
  onSessionRead: ((viewer: ChatViewer, kind: SessionReadKind | 'replay', session: { id: string; name: string; owner: string | null; owner_id: number | null }, mark?: ReadMark) => Promise<void>) | null = null;
  /**
   * Set by the fleet (#1406): called after an Admin's read of the messages of these sessions is recorded (a conversation between a person's orchestrators, or a Chat conversation with agents), to tell the
   * maintainers of the projects those sessions were shown memories of. `ping` keeps a read the Admin already has. A failure is the caller's, so the read is not made.
   */
  onConversationRead: ((viewer: ChatViewer, sessionIds: readonly string[], ping: boolean, mark?: ReadMark) => Promise<void>) | null = null;
  /** Replaced by the Chat service: whom a group channel's read tells, from its members now. Used only for a reading no `note` has set in this process (after a restart); a `note` records the members at the time of the read (#1490). */
  resolveChannel: (id: number) => Promise<ReadSubject | null> = async () => null;

  /** When a replay was last read or noted, and whether the records have been scanned for one since this server started. */
  private replayAt = 0;
  private replayScanned = false;
  /** The record (by its start) whose Admin log line a read has written, per thread and Admin, so a ping that began the reading does not leave the read quiet (#1166). */
  private readonly lined = new Map<string, number>();

  /** Each Admin's visit to one loop's live Activity feed: when it began, and until when a fetch still belongs to it. */
  private readonly visits = new Map<string, { from: number; until: number }>();

  /** How long a reading is live after the Admin's last read: `LIVE_MS`, or a test server's shorter window (#1623). Every path that tells of a read uses this one. */
  readonly liveMs: number;

  constructor(private readonly core: ChatCore) {
    this.liveMs = core.host.readLiveMs ?? LIVE_MS;
  }

  private get store(): ChatAdminReadsApi {
    return this.core.store.adminReads;
  }

  /**
   * What an Admin's fetch of a loop's live Activity, at `everySeconds`, is part of: their visit, an item of the read record (DECISIONS 98). A visit lasts while their fetches keep their own viewer
   * lease (the interval and `ACTIVITY_LEASE_SLACK_MS`), which is kept here for each Admin because the feed's lease is shared by every viewer. A fetch after it ran out begins another visit, an
   * item the record does not hold, so the person is told again though nothing changed. A ping renews no visit, and a restart, which drops every lease, ends them all.
   */
  liveVisit(viewer: ChatViewer, sessionId: string, loop: string, everySeconds: number): ReadMark {
    const now = this.core.host.now();
    for (const [key, v] of this.visits) if (now > v.until) this.visits.delete(key);
    const key = `${sessionId}|${loop}|${viewer.personId ?? nameKey(viewer.actor)}`;
    const visit = this.visits.get(key) ?? { from: now, until: now };
    visit.until = Math.max(visit.until, now + everySeconds * 1000 + ACTIVITY_LEASE_SLACK_MS);
    this.visits.set(key, visit);
    return { items: [`visit:${sessionId}:${loop}:${visit.from}`] };
  }

  /**
   * The readings last read in the last `NOTICE_TTL_MS`, from memory for `RECENT_CACHE_MS`, and the threads and subjects not touched in that long are forgotten
   * with it. Every write this class makes calls `changed`, so a reading it notes is never missed.
   */
  private async recentRows(): Promise<(AdminReadRow & { thread: string })[]> {
    const now = this.core.host.now();
    const since = now - NOTICE_TTL_MS;
    const c = this.recentCache;
    if (c && now >= c.at && now - c.at < RECENT_CACHE_MS) return c.rows.filter((r) => r.lastSeenAt > since);
    const writes = this.writes;
    const rows = await this.store.recent(since);
    if (writes === this.writes) this.recentCache = { at: now, rows };
    for (const [thread, k] of this.known) if (now - k.at >= NOTICE_TTL_MS) this.known.delete(thread);
    return rows;
  }

  /** The records changed: the next report reads them again. */
  private changed(): void {
    this.writes++;
    this.recentCache = null;
    this.owedCache.clear();
  }

  /**
   * `viewer`, an Admin, read (or pinged) a thread that is not theirs. Records it first (a failure stops the read, so nothing is read without a record), writes
   * `chat_admin_read` to the Admin log once per record, and tells the people in it on the stream when a reading starts or comes back, and at every ping (`ping`),
   * so their console keeps the Admin on screen for as long as the Admin reads. A plain read while it is still live does not signal: the Admin's own console reads again
   * on a signal, so a signal on every read would make it read, and signal, without end (#1051). The record is owed to the people in the thread until they have
   * seen it. Their reporter sessions are told from the record whenever a session reports (`noticesFor`), not once here.
   */
  async note(viewer: ChatViewer, s: ReadSubject, ping = false, mark?: ReadMark): Promise<void> {
    if (s.scope === 'session') throw new Error('a session read is noted with noteSession');
    if (s.scope === 'pmem') throw new Error('a read of a project is noted with noteProject');
    const got = await this.store.touch(s.thread, viewer.actor, viewer.personId, SESSION_GAP_MS, s.people, this.content(mark));
    this.changed();
    this.known.set(s.thread, { subject: s, at: this.core.host.now() });
    if (got.started) {
      if (s.scope === 'list') this.core.onEvent({ kind: 'admin_browse', by: viewer.actor, person: s.person ?? s.owners[0] ?? '' });
      else this.core.onEvent({ kind: 'admin_read', by: viewer.actor, scope: s.scope, thread: s.thread, owners: s.owners, ...(s.channel === undefined ? {} : { channel: s.channel }), ...(s.empty ? { empty: true } : {}), ...(s.unreachable ? { unreachable: true } : {}), ...(s.sole ? { sole: true } : {}), ...(s.search ? { search: true } : {}) });
    }
    // A read repeated after it stopped being live is live again and no console holds an end for it, so it signals like a start (#1458). The Admin's own read on that signal is inside `liveMs`, so it does not loop.
    const resumed = got.previousSeenAt !== null && this.core.host.now() - got.previousSeenAt > this.liveMs;
    if (got.started || resumed || ping) this.core.signal(s.scope === 'dm' ? 'dm' : 'group');
  }

  /**
   * `note` for a conversation whose messages are read (#1406): a conversation between a person's orchestrators, or a Chat conversation with agents. `sessionIds` are the sessions in it, whose projects' maintainers are
   * told as well, once the people are. A person's end (`person:<id>`) is no session and has no record.
   */
  async noteConversation(viewer: ChatViewer, s: ReadSubject, sessionIds: readonly string[], ping = false, mark?: ReadMark): Promise<void> {
    await this.note(viewer, s, ping, mark);
    // A project's record is one for each session, so the conversation is an item of it: another one of the session is a read of something else (DECISIONS 98).
    await this.onConversationRead?.(viewer, sessionIds, ping, mark && { ...mark, items: [...(mark.items ?? []), s.thread] });
  }

  /**
   * An Admin who is not a member of a project read its memories, its log, or a session that was shown them (#1433): recorded first, on the project's own thread, owed to `s.people` (the maintainers, or with none the
   * members and the other Admins). Never any text. Returns whether the read began (or came back after a lapse), so the route can wake the consoles. A `ping` only keeps a read the Admin already has, and records nothing new.
   */
  async noteProject(viewer: ChatViewer, s: ReadSubject, ping = false, mark?: ReadMark): Promise<{ changed: boolean; started: boolean }> {
    if (ping) {
      const kept = await this.store.extend(s.thread, viewer.actor, viewer.personId, this.core.host.now() - this.liveMs);
      if (kept) this.changed();
      return { changed: false, started: false };
    }
    const got = await this.store.touch(s.thread, viewer.actor, viewer.personId, SESSION_GAP_MS, s.people, this.content(mark));
    this.changed();
    this.known.set(s.thread, { subject: s, at: this.core.host.now() });
    this.replayAt = this.core.host.now();
    const resumed = got.previousSeenAt !== null && this.core.host.now() - got.previousSeenAt > this.liveMs;
    return { changed: got.started || resumed, started: got.started };
  }

  /**
   * An Admin's reads of projects the person is told of (#1433): live now, and ended and not yet closed, by thread, Admin and start. The person is one of those the record is owed to.
   */
  projectReadsOf(personId: number): Promise<{ live: (AdminReadRow & { thread: string })[]; ended: (AdminReadRow & { thread: string })[] }> {
    return this.readsOf(personId, PROJECT_READ_PREFIX);
  }

  /** An Admin's reads of a person's own memories that the person is told of (#1403): live now, and ended and not yet closed. */
  memoryReadsOf(personId: number): Promise<{ live: (AdminReadRow & { thread: string })[]; ended: (AdminReadRow & { thread: string })[] }> {
    return this.readsOf(personId, PERSON_MEMORY_PREFIX);
  }

  private async readsOf(personId: number, prefix: string): Promise<{ live: (AdminReadRow & { thread: string })[]; ended: (AdminReadRow & { thread: string })[] }> {
    const now = this.core.host.now();
    const mine = (await this.owedTo(personId)).filter((r) => r.thread.startsWith(prefix) && r.kind === 'read');
    const live = (await this.store.recent(now - this.liveMs)).filter((r) => r.thread.startsWith(prefix));
    const keys = new Set(mine.map(rowKey));
    const liveMine = live.filter((r) => keys.has(rowKey(r)));
    const liveKeys = new Set(liveMine.map(rowKey));
    // A read of something else begins another record while the first is still live (DECISIONS 98): one Admin reading one thread is one live notice, the latest record's.
    const latest = new Map<string, AdminReadRow & { thread: string }>();
    for (const r of liveMine) {
      const key = `${r.thread}\n${nameKey(r.admin)}`;
      if (r.startedAt >= (latest.get(key)?.startedAt ?? 0)) latest.set(key, r);
    }
    return { live: [...latest.values()], ended: mine.filter((r) => !liveKeys.has(rowKey(r)) && r.lastSeenAt + this.liveMs <= now) };
  }

  /**
   * `viewer`, an Admin, opened or paged a replay of a recorded session that belongs to someone else (#1075). Records it first, like `note`, so a replay is never
   * opened without a record; a replay of the Admin's own or of a session nobody owns tells no one and records nothing. Paging back inside one replay is
   * the same record (reads of one thread by one Admin less than 30 minutes apart are one session). The Admin log line is the route's (`recording_read`), so this
   * writes no Chat event. Returns whether a person was told, so the route can wake that person's console.
   */
  async noteReplay(viewer: ChatViewer, session: { id: string; name: string; owner: string | null; owner_id: number | null }, mark?: ReadMark): Promise<boolean> {
    // Whose a session is, is its owner's id (#1284): one with none (the admin secret's, or whose person was deleted) has no person to tell.
    if (!viewer.admin || (session.owner_id !== null && session.owner_id === viewer.personId)) return false;
    // A session with no owner, or whose person was deleted, has no one to tell, but the maintainers of the projects it was shown memories of are told all the same (#1406).
    if (session.owner === null || session.owner_id === null) {
      await this.onSessionRead?.(viewer, 'replay', session, mark);
      return false;
    }
    const subject = readSubject('replay', replayThread(session.id), replayPhrase(session.name), { names: [session.owner], ids: [session.owner_id] });
    await this.store.touch(subject.thread, viewer.actor, viewer.personId, SESSION_GAP_MS, subject.people, this.content(mark));
    this.changed();
    this.known.set(subject.thread, { subject, at: this.core.host.now() });
    this.replayAt = this.core.host.now();
    await this.onSessionRead?.(viewer, 'replay', session, mark);
    return true;
  }

  /** What a read included, as the store takes it: with how long a read is live here. A ping and a read with nothing to mark give none. */
  private content(mark: ReadMark | undefined): ReadContent | undefined {
    return mark && { ...mark, liveMs: this.liveMs };
  }

  /**
   * The Admins replaying `person`'s recorded sessions now (#1075), by session id: those whose last read was in the last 30 seconds. Only the person's own
   * sessions, so what the person's console reads names nobody else's. Never any text.
   */
  async replayersOf(personId: number): Promise<Map<string, AdminReading[]>> {
    const now = this.core.host.now();
    const out = new Map<string, AdminReading[]>();
    for (const r of await this.store.recent(now - this.liveMs)) {
      if (!r.thread.startsWith('replay:')) continue;
      const subject = await this.subjectOf(r.thread);
      if (!subject || !subject.people.includes(personId)) continue;
      const id = r.thread.slice('replay:'.length);
      const list = out.get(id) ?? [];
      addReader(list, r, this.liveMs);
      out.set(id, list);
    }
    return out;
  }

  /** A thread's subject, from memory or the conversation; null when it has none (the conversation is gone, or the thread is not one that is read-recorded). */
  private async subjectOf(thread: string): Promise<ReadSubject | ReplaySubject | null> {
    const now = this.core.host.now();
    const hit = this.known.get(thread);
    if (hit && now - hit.at < (hit.subject ? NOTICE_TTL_MS : NO_SUBJECT_MS)) return hit.subject;
    let subject: ReadSubject | ReplaySubject | null = null;
    // A group's or a list's person is the id in the thread's name (#1284). A thread that still holds a name (an old record the upgrade could not tie to a person) has no one to tell.
    const group = personOfThread(thread, 'group:');
    const list = personOfThread(thread, 'list:');
    const channel = groupChannelOfThread(thread);
    if (channel !== null) subject = await this.resolveChannel(channel);
    else if (group !== null) subject = groupSubject(group);
    else if (list !== null) subject = listSubject(list);
    else if (thread.startsWith('dm:') || thread.startsWith('convo:')) subject = await this.resolve(thread);
    else if (thread.startsWith(PROJECT_READ_PREFIX)) subject = await this.resolveProject(thread);
    else if (personOfMemoryThread(thread) !== null) subject = readSubject('pmem', thread, memoryReadWords(thread, true), { ids: [personOfMemoryThread(thread)!] });
    else if (thread.startsWith('replay:')) {
      const row = await this.core.host.sessionOf(thread.slice('replay:'.length));
      if (row && row.owner !== null && row.ownerId !== null) subject = readSubject('replay', thread, replayPhrase(row.name), { names: [row.owner], ids: [row.ownerId] });
    } else {
      // A session read (an ask, stored Activity): whose it is comes from the stored session, so a session peer messaging does not know is still told.
      const parsed = parseSessionThread(thread);
      const row = parsed ? await this.core.host.sessionOf(parsed.sessionId) : null;
      if (parsed && row && row.owner !== null && row.ownerId !== null) subject = readSubject('session', thread, sessionPhrase(parsed.kind, row.name), { names: [row.owner], ids: [row.ownerId] });
    }
    this.known.set(thread, { subject, at: now });
    return subject;
  }

  /**
   * The callouts for a session's person from the readings now on record (#1051): every Admin who read a thread of that person in the last few minutes, whichever
   * session of the person asks and whenever it started. The id comes from the record, so a reporter shows each once however many reports carry it, and a
   * restart of the server loses none. The Admin's stops are held in `core.notices` and come after.
   */
  async noticesFor(sessionId: string): Promise<AdminNotice[]> {
    const live = this.core.host.peers.messages.live(sessionId);
    const held = this.core.notices.for(sessionId);
    // A session that peers do not know costs nothing on its report unless a read of a session's content (a replay, an ask, stored Activity) is on record: once one scan
    // has found none, or only old ones, it is skipped until the next one is noted. A restart scans once more, so a read from the minutes before it is not lost (#1075).
    const scanned = !live && this.replayScanned && this.core.host.now() - this.replayAt >= NOTICE_TTL_MS;
    // A read of a session's content is recorded whether or not peer messaging is on, so a session that peers do not know still hears of it, from the stored session's owner.
    // The person is the session's owner id (#1284), never its owner name: a person who takes a deleted person's name is told of nothing the earlier person was read for, and a session with no owner id (the admin secret's, or whose person was deleted) has no one to tell.
    // An Admin's stop owed to the person (#1328) is shown by every session peers know (a person's reporter mod reported it and it has not ended, whatever its messaging option), from one read
    // of what the person is owed. A session they do not know gets it too, but only while the skip below does not apply.
    if (scanned) return held;
    const person = live ? live.ownerId : ((await this.core.host.sessionOf(sessionId))?.ownerId ?? null);
    if (person === null) return held;
    const stops = [...(await this.owedStops(person)), ...(await this.owedMemoryActs(person))];
    const out: AdminNotice[] = [];
    const recent = await this.recentRows();
    for (const r of recent) if (isSessionRead(r.thread) || r.thread.startsWith(REQUEST_PREFIX)) this.replayAt = Math.max(this.replayAt, r.lastSeenAt);
    this.replayScanned = true;
    for (const r of recent) {
      if (r.thread.startsWith(REQUEST_PREFIX) || (!live && !isSessionRead(r.thread))) continue;
      const subject = await this.subjectOf(r.thread);
      if (!subject) continue;
      if (!subject.people.includes(person)) {
        // A read of a channel that had no members is owed to the other Admins, who are not its members, and after a restart the subject is rebuilt from members only. The record itself still names them (#1490), so they are told from it.
        if (groupChannelOfThread(r.thread) === null || subject.people.length > 0 || !(await this.owedTo(person)).some((o) => rowKey(o) === rowKey(r))) continue;
        const empty = groupChannelSubject(0, subject.channel ?? '', { names: [], ids: [] }, { empty: true });
        out.push({ id: `rd-${r.startedAt.toString(36)}-${codeOf(`${r.thread}|${nameKey(r.admin)}`)}`, at: r.startedAt, text: `${this.whoIs(r.admin)} ${empty.phrase}.` });
        continue;
      }
      out.push({ id: `rd-${r.startedAt.toString(36)}-${codeOf(`${r.thread}|${nameKey(r.admin)}`)}`, at: r.startedAt, text: `${r.thread.startsWith(PROJECT_READ_PREFIX) ? readerWho(r.admin) : this.whoIs(r.admin)} ${subject.phrase}.` });
    }
    const rest = [...out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)), ...later(stops, held)];
    // Every read of a request has its own line after the others (#1686); a long reply is put in order for an older reporter by the route (`noticeFold.ts`).
    return [...rest, ...requestNotices(await this.requestReadsToTell(person, recent))];
  }

  /**
   * The reads of requests a person's session is to hear of (#1389): the ones from the last few minutes, and every one the person has not seen yet, for as long as it is
   * owed (90 days), whether or not messaging is still on. Present while the read is live, past with its date after, under one id.
   */
  private async requestReadsToTell(person: number, recent: (AdminReadRow & { thread: string })[]): Promise<RequestReadRecord[]> {
    const prefix = requestPrefix(person);
    const rows = new Map<string, AdminReadRow & { thread: string }>();
    // The recent rows win: they carry the latest time a ping kept the read live.
    for (const r of [...(await this.owedTo(person)), ...recent]) if (r.thread.startsWith(prefix)) rows.set(rowKey(r), r);
    const now = this.core.host.now();
    return [...rows.values()].map((r) => requestRecord(r, now, this.liveMs, true));
  }

  /** What the person (`people.id`) is owed and has not seen, from the store once for every session's report. */
  private async owedTo(person: number): Promise<(AdminReadRow & { thread: string })[]> {
    const now = this.core.host.now();
    const hit = this.owedCache.get(person);
    if (hit && now >= hit.at && now - hit.at < NOTICE_TTL_MS) return hit.rows;
    this.owedCache.delete(person);
    const writes = this.writes;
    const rows = await this.store.unseenFor(person);
    if (writes === this.writes) this.owedCache.set(person, { at: now, rows });
    return rows;
  }

  /**
   * An Admin is about to be given the words of a request between a person's own reporters (#1389). Records it first, as a record of its own for every confirmed
   * read, so nothing is read without one. Wakes the consoles' Chat and returns how many live sessions of the person will be told now. `subject` holds names only.
   */
  async noteRequest(viewer: ChatViewer, ownerId: number, requestId: string, subject: RequestSubject): Promise<number> {
    await this.store.mark(requestThread(ownerId, requestId), viewer.actor, viewer.personId, 'read', [ownerId], encodeSubject(subject));
    this.changed();
    this.replayAt = this.core.host.now();
    this.core.signal('dm');
    return this.sessionsOf(ownerId).length;
  }

  /** The Admin still has the words open: their latest read of the request stays live. False when that read has ended (or there is none), and nothing is recorded. */
  async pingRequest(viewer: ChatViewer, ownerId: number, requestId: string): Promise<boolean> {
    const kept = await this.store.extend(requestThread(ownerId, requestId), viewer.actor, viewer.personId, this.core.host.now() - this.liveMs);
    if (kept) this.changed();
    return kept;
  }

  /** The person's own records of reads of their requests, newest first; with `sessions`, those of a held message between these two. Looking is not seeing (`seenRequests`). */
  async requestRecordsOf(personId: number, sessions?: [string, string]): Promise<RequestReadRecord[]> {
    const rows = await this.store.under(requestPrefix(personId));
    if (!rows.length) return [];
    const unseen = new Set((await this.store.unseenFor(personId)).map(rowKey));
    const now = this.core.host.now();
    const all = rows.map((r) => requestRecord(r, now, this.liveMs, unseen.has(rowKey(r))));
    return sessions ? all.filter((r) => r.sessions !== null && sessions.every((id) => r.sessions!.includes(id))) : all;
  }

  /** The person's console drew the lines of these records (by id): each is seen on its own, so a line not drawn yet stays owed. Returns how many were not seen before. */
  async seenRequests(personId: number, ids: ReadonlySet<string>): Promise<number> {
    const rows = await this.store.under(requestPrefix(personId));
    const now = this.core.host.now();
    let seen = 0;
    for (const r of rows) if (ids.has(requestRecord(r, now, this.liveMs, true).id)) seen += await this.store.seenRecord(r.thread, r.admin, r.startedAt, personId);
    if (seen) this.changed();
    return seen;
  }

  /**
   * The Admin's stops on the person's links or public channels they have not seen (#1328), as callouts, oldest first. The id comes from the record, so a reporter
   * shows each once across its sessions and a restart. Read from the store once per person for every session's report, not once per report: only this class writes or sees these records, and every write and look drops the cache, so the wait is only a bound.
   */
  private async owedStops(person: number): Promise<AdminNotice[]> {
    const thread = actThread(person);
    // The same words said again replace the earlier callout, and a session shows at most MAX_STOPS, newest last, as the held notices do.
    const byText = new Map<string, AdminNotice>();
    for (const r of [...(await this.owedTo(person))].reverse()) {
      if (r.thread !== thread || !STOP_KINDS.has(r.kind) || !r.detail) continue;
      const text = `${this.whoIs(r.admin)} ${r.detail}.`;
      byText.delete(text);
      byText.set(text, { id: `st-${r.startedAt.toString(36)}-${codeOf(`${r.kind}|${nameKey(r.admin)}`)}`, at: r.startedAt, text });
    }
    return [...byText.values()].slice(-MAX_STOPS);
  }

  /**
   * An Admin's deletes and purges of memories that the person is told of (#1403), oldest first, as callouts: the id comes from the record, so a reporter shows each once however many sessions report and a restart loses none.
   * They are kept on the person's `mact:` thread, owed until the person has seen them (`memoryActsOf`), whether or not a session of theirs is live.
   */
  private async owedMemoryActs(person: number): Promise<AdminNotice[]> {
    const out: AdminNotice[] = [];
    for (const r of await this.memoryActsOf(person)) out.push({ id: `ma-${r.startedAt.toString(36)}-${codeOf(`${r.kind}|${nameKey(r.admin)}`)}`, at: r.startedAt, text: memoryActLine(adminWho(r.admin), r.detail!) });
    return out.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id)).slice(-MAX_STOPS);
  }

  /** Every record of the threads that start with `prefix`, newest first: for the Admin's record of what was read, deleted and purged (#1403). */
  recordsUnder(prefix: string): Promise<(AdminReadRow & { thread: string })[]> {
    return this.store.under(prefix);
  }

  /** The Admin's deletes and purges the person has not seen yet (#1403), newest first, from the one read of what they are owed. */
  async memoryActsOf(personId: number): Promise<(AdminReadRow & { thread: string })[]> {
    const thread = memoryActThread(personId);
    return (await this.owedTo(personId)).filter((r) => r.thread === thread && isMemoryAct(r.kind) && !!r.detail);
  }

  /**
   * An Admin deleted or purged a memory (#1403): kept on the `mact:` thread of each of `people` with its words, owed until they have seen it, and shown in their reporter sessions from that record. The Admin's own id is skipped.
   * Recorded first, so a failure stops the delete and none goes unrecorded. Returns how many live reporter sessions of those people show it now.
   */
  async memoryActOwed(admin: { name: string; id: number | null }, people: readonly number[], kind: MemoryActKindName, words: string): Promise<number> {
    const told = [...new Set(people)].filter((p) => admin.id === null || admin.id !== p);
    for (const p of told) await this.store.mark(memoryActThread(p), admin.name, admin.id, kind, [p], words);
    this.changed();
    return new Set(told.flatMap((p) => this.sessionsOf(p))).size;
  }

  /**
   * `viewer`, an Admin, opened or paged content of a session that belongs to someone else (#1073, #1074): `kind` says what (an ask, or one loop's stored Activity,
   * which needs `loop`). Records it first, like `note`, so nothing is read without a record: a failure here stops the read. A read of the Admin's own session,
   * of a session nobody owns or the shared Admin name owns, or by a viewer who is not an Admin, tells no one and records nothing. Reads of one thread by
   * one Admin less than 30 minutes apart are one record; a ping keeps a read that stays open live and wakes no console, because a console re-reads when the end it holds passes. The Admin log line is the route's own, so this writes none.
   * Returns whether a person is told and whether the read just began, so the route can wake that person's console. A route that serves the read passes
   * `serving`, and `logDue` is then true once for each record: the first read of it, even when a ping began it, so the Admin log line is never missed (#1166).
   */
  async noteSession(viewer: ChatViewer, kind: SessionReadKind, session: { id: string; name: string; owner: string | null; owner_id: number | null }, loop?: string, serving = false, mark?: ReadMark): Promise<{ told: boolean; changed: boolean; logDue: boolean }> {
    const none = { told: false, changed: false, logDue: false };
    if (!viewer.admin || (session.owner_id !== null && session.owner_id === viewer.personId)) return none;
    if (readNeedsLoop(kind) && !(loop && LOOP_ID.test(loop))) throw new Error(`a ${kind} read needs a loop id`);
    // A project's record is one for each session and not for each loop, so the loop is an item of it: another loop is a read of something else (DECISIONS 98).
    const forProjects = mark && loop ? { ...mark, items: [...(mark.items ?? []), `loop:${loop}`] } : mark;
    // A session with no owner, or whose person was deleted, has no one to tell, but the maintainers of the projects it was shown memories of are told all the same (#1406). Nothing else is recorded for it.
    if (session.owner === null || session.owner_id === null) {
      await this.onSessionRead?.(viewer, kind, session, forProjects);
      return none;
    }
    const s = sessionSubject(kind, { id: session.id, name: session.name, owner: session.owner }, loop);
    const got = await this.store.touch(s.thread, viewer.actor, viewer.personId, SESSION_GAP_MS, [session.owner_id], this.content(mark));
    this.changed();
    this.replayAt = this.core.host.now();
    await this.onSessionRead?.(viewer, kind, session, forProjects);
    this.known.set(s.thread, { subject: readSubject('session', s.thread, s.phrase, { names: [s.owner], ids: [session.owner_id] }), at: this.core.host.now() });
    // a read that lapsed (no ping for `liveMs`) and resumes is live again, which no console holds an end for, so it wakes them like a start
    const resumed = got.previousSeenAt !== null && this.core.host.now() - got.previousSeenAt > this.liveMs;
    let logDue = false;
    if (serving) {
      const key = `${s.thread}\n${nameKey(viewer.actor)}`;
      logDue = this.lined.get(key) !== got.record.startedAt;
      if (logDue) this.lined.set(key, got.record.startedAt); // forgotten at a restart, a record can at worst write its line once more, never none
    }
    return { told: true, changed: got.started || resumed, logDue };
  }

  /**
   * The Admins reading `person`'s own sessions now (those whose last read was in the last 30 seconds), by kind and then session id. Content-free, and only the
   * person's own sessions, so what a person's console reads names nobody else's. An Admin reading several loops of one session is one reader of it.
   */
  async sessionReadersOf(personId: number): Promise<Record<string, Record<string, AdminReading[]>>> {
    const out: Record<string, Record<string, AdminReading[]>> = {};
    for (const r of await this.store.recent(this.core.host.now() - this.liveMs)) {
      const parsed = parseSessionThread(r.thread);
      if (!parsed) continue;
      const subject = await this.subjectOf(r.thread);
      if (!subject || !subject.people.includes(personId)) continue;
      const bySession = (out[parsed.kind] ??= {});
      addReader((bySession[parsed.sessionId] ??= []), r, this.liveMs);
    }
    return out;
  }

  /**
   * The records of `kind` reads of one session (every loop), oldest first, and the Admins reading it now. `ownerId` is the person opening them: what is owed to
   * them there is seen. Never any text; the records name the Admin and the time.
   */
  async sessionRecordsOf(kind: SessionReadKind, sessionId: string, ownerId: number): Promise<{ records: AdminReadRow[]; reading: AdminReading[] }> {
    const prefix = sessionThreadPrefix(kind, sessionId);
    const threads = (await this.store.threads(prefix)).filter((t) => {
      const p: ParsedSessionThread | null = parseSessionThread(t);
      return p !== null && p.kind === kind && p.sessionId === sessionId;
    });
    const records: AdminReadRow[] = [];
    for (const t of threads) {
      records.push(...(await this.store.list(t)));
      await this.store.seen(t, ownerId);
      this.changed();
    }
    records.sort((a, b) => a.startedAt - b.startedAt || a.admin.localeCompare(b.admin));
    const live = await this.sessionReadersOf(ownerId);
    return { records, reading: live[kind]?.[sessionId] ?? [] };
  }

  /** How a callout names an Admin. */
  who(viewer: ChatViewer): string {
    return this.whoIs(viewer.actor);
  }

  whoIs(admin: string): string {
    return `${admin} (an Admin)`;
  }

  /** Shows a person's reporter session a callout, for the person only. Content-free. */
  tell(sessionId: string, text: string): void {
    this.core.notices.push(sessionId, text);
  }

  /**
   * An Admin paused, resumed or removed links of a person's reporters (#1077), or edited or removed a public channel the person opened (#1035): the stop is
   * kept on the person's `act:` thread with its words (`paused all messaging links of your reporter box-a`), owed to them until they have seen it (#1328).
   * Their reporter sessions are shown it from that record (`noticesFor`), so a person with no live session now, or a restart of the server, loses nothing.
   * Recorded first, so a failure stops the stop's callout being lost silently: the caller logs it. Nothing for the Admin's own things. Content-free: who,
   * what and when, the words naming a reporter or a channel and never any message text. Returns how many live sessions of the person will show it now.
   */
  async stopOwed(admin: { name: string; id: number | null }, ownerId: number, kind: AdminStopKindName, what: string): Promise<number> {
    return (await this.stopRecorded(admin, ownerId, kind, what)).told;
  }

  /** `stopOwed`, with the record it wrote (null when nothing was owed), so a stop that turns out to have done nothing can be withdrawn from the person (`stopWithdrawn`). */
  async stopRecorded(admin: { name: string; id: number | null }, ownerId: number, kind: AdminStopKindName, what: string): Promise<{ told: number; record: AdminReadRow | null }> {
    if (admin.id !== null && admin.id === ownerId) return { told: 0, record: null };
    const record = await this.store.mark(actThread(ownerId), admin.name, admin.id, kind, [ownerId], what);
    this.changed();
    return { told: this.sessionsOf(ownerId).length, record };
  }

  /**
   * A stop recorded first (`stopRecorded`) found nothing to stop (another hand got there between the look and the act): the record stays, as every Admin's record does, and is marked seen for the
   * person, so neither their Chat overview nor their reporter sessions tell them of a stop that did not happen.
   */
  async stopWithdrawn(ownerId: number, record: AdminReadRow): Promise<void> {
    await this.store.seenRecord(actThread(ownerId), record.admin, record.startedAt, ownerId);
    this.changed();
  }

  /** The live reporter sessions of the person (`people.id`, #1284), or of everyone when it is null. A session is a person's by its owner id, never by its owner name. */
  sessionsOf(ownerId: number | null): string[] {
    const out: string[] = [];
    for (const id of this.core.host.liveIds()) {
      const o = this.core.host.peers.messages.live(id);
      if (o && (ownerId === null || o.ownerId === ownerId)) out.push(id);
    }
    return out;
  }

  /**
   * An Admin is about to stop something of a person's: remove all of a thread's messages, or pause or resume it. Called before the stop is done, so a failure
   * to record it stops the stop and none goes unrecorded. It stays on the thread's record, owed to `people` until they have seen it, and their sessions are
   * told now.
   */
  async stopped(viewer: ChatViewer, thread: string, kind: Exclude<AdminReadKind, 'read'>, tells: Told[], people: number[]): Promise<void> {
    await this.store.mark(thread, viewer.actor, viewer.personId, kind, people);
    this.changed();
    const verb = kind === 'cleared' ? 'removed all but the pinned messages in' : kind;
    for (const t of tells) this.tell(t.sessionId, `${this.who(viewer)} ${verb} ${t.about}.`);
  }

  /** Records an Admin's act on a person's things (#1078) on `thread`, owed to `people` until they have seen it. */
  async record(thread: string, admin: string, adminId: number | null, kind: Exclude<AdminReadKind, 'read'>, people: number[]): Promise<AdminReadRow> {
    const row = await this.store.mark(thread, admin, adminId, kind, people);
    this.changed();
    return row;
  }

  /** The records the person (`people.id`) is owed and has not seen, of every thread, newest first. */
  unseenFor(personId: number): Promise<(AdminReadRow & { thread: string })[]> {
    return this.store.unseenFor(personId);
  }

  /** The person has seen one record (#1433): the notice of an Admin's read of a group channel, closed. The thread's other records stay owed. Returns how many it marked. */
  async seenRecord(personId: number, thread: string, admin: string, startedAt: number): Promise<number> {
    const n = await this.store.seenRecord(thread, admin, startedAt, personId);
    if (n) this.changed();
    return n;
  }

  /** The thread's records, oldest first. */
  list(thread: string): Promise<AdminReadRecord[]> {
    return this.store.list(thread);
  }

  /** The Admins reading each of these threads now, by thread. Never one whose time has passed. */
  async liveFor(threads: string[]): Promise<Map<string, AdminReading[]>> {
    const now = this.core.host.now();
    const out = new Map<string, AdminReading[]>();
    for (const r of await this.store.live(threads, now - this.liveMs)) {
      const list = out.get(r.thread) ?? [];
      addReader(list, r, this.liveMs);
      out.set(r.thread, list);
    }
    return out;
  }

  /** The Direct Message threads an Admin is reading now (#1063): a small read of the records, so the caller loads only those conversations. */
  async liveDmThreads(): Promise<string[]> {
    const now = this.core.host.now();
    return [...new Set((await this.store.recent(now - this.liveMs)).map((r) => r.thread).filter((t) => t.startsWith('dm:')))];
  }

  /**
   * `person` has loaded the thread's records (their own thread, or their overview for a look at their list): what is owed to them there is seen. The
   * smallest meaning of "seen" that is true: Podium sent the record to that person's console. Records of a conversation they can no longer open are
   * never seen, so they stay.
   */
  async seen(thread: string, personId: number): Promise<number> {
    const n = await this.store.seen(thread, personId);
    this.changed();
    return n;
  }

  /**
   * The thread's conversation is deleted: the records nobody is still owed a look at go with it. One that a person has not seen stays, so a writer deleting a
   * conversation cannot erase what its owner was never shown (#1051). Remove all messages does not call this, because it must not erase the evidence.
   */
  async forget(thread: string): Promise<number> {
    const n = await this.store.forget(thread);
    this.changed();
    this.known.delete(thread);
    return n;
  }

  /** A thread is gone for good (its conversation or channel was deleted): every person's counts for it go, and so do the records nobody is still owed (`forget`). */
  async drop(thread: string): Promise<void> {
    await this.core.store.readState.forget(thread);
    await this.forget(thread);
  }

  /**
   * Retention: the records last read before `olderThan` go, and so do those of a conversation that no longer exists (`dmThreads` are the ones that do), except
   * a record a person has not seen yet (#1051). The purge of a hidden conversation's messages never reaches the records.
   */
  async maintain(olderThan: number, dmThreads: Set<string>): Promise<number> {
    let removed = await this.store.purge(olderThan);
    for (const t of await this.store.threads('dm:')) if (!dmThreads.has(t)) removed += await this.store.forget(t);
    this.changed();
    return removed;
  }
}
