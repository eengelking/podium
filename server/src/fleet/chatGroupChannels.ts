// Chat's group channels (#1489, DECISIONS 88): the private channel of an Admin group of two or more people, its own audience in its own tables and read only here. Nothing
// in this file reads a public channel, My group, a Direct Message or a conversation, and none of those files names this one (`chatSeparation.test.ts` holds both). A
// group channel is addressed by the id it shares with its group, `gch:<id>`, and never by a name.
//
// Who may use it: a current member of the group (a person whose token is not revoked), by the store's own check each time. A stranger, a revoked person, a person who
// left, an archived channel and a channel that does not exist are all answered "no such conversation", so nothing says which. An Admin who is not a member gets
// the same answer here: reading as an Admin is #1490. An Admin may stop a channel that has agents in it, and the members are told; there is no clear.
//
// What happens to a mention is kept in the store with the message (#1525), never in memory: its state follows the delivery, a message held by a pause is released on resume, and the call-in of an
// agent is read back from the stored mention, so a restart loses none of it. Only a delivery that is queued and not yet taken is followed in memory, as the delivery itself is.
import { nameKey } from '../storage/rows.js';
import { lockedByDelivery } from '../storage/chatRows.js';
import type { ChannelFlags, ChannelMessage, ChannelPostInput, ChannelThreadPage, GroupChannelItem, GroupChannelPage, MentionState, ReplyCounts } from '../storage/types.js';
import { AGENT_THREAD_REPLIES, chatFrame, checkedRoot, groupsThatFit, rootOf, withReplies } from './chatThreads.js';
import type { LiveOrchestrator } from './peerTypes.js';
import { groupChannelSubject, type AdminReads, type ReadSubject, type Told } from './chatAdminReads.js';
import { messageView, sameMentions, storedAddresses, type ChannelMessageView } from './chatChannels.js';
import { approvalWords, changeRefusal, copiesOf, heldIn, outcomePatch, sentWords, type AcrossUpdate, type ChangeRefusal, type ChangeWords, type ChatCore, type ChatLimits } from './chatCore.js';
import { parseMentions, type ParsedMention } from './chatMentions.js';
import type { ChatPins, PinPlace } from './chatPins.js';
import { changedAt, fail, gchGlobalScope, gchPersonScope, groupChannelAddress, groupChannelOfThread, groupChannelThreadOf, newestOf, noConversation, type AdminReading, type ChatViewer, type Fail, type PersonRef } from './chatTypes.js';

const HOUR_MS = 3_600_000;
/** A read for an agent is cut at about this many characters; the cursor gets the rest. */
const AGENT_READ_CHARS = 30_000;
/** The longest id a reply or an edit may name. */
const MAX_ID = 64;
/**
 * The mention states in which the agent was in fact called: it has the message or is working on it. `done` is the public channels' state for an agent that answered; nothing in a group channel
 * moves an agent's mention to it (an agent's reply leaves its mention as it is, because that move would set the mention's time again and keep the call-in past the hour, DECISIONS 69), and it is
 * listed so that the rule reads the same as the public one.
 */
const CALLED: MentionState[] = ['waiting', 'working', 'done'];
const NOT_CALLED = 'You were not called into this channel in the last hour.';
const NO_SUCH_AGENT = 'There is no such agent of yours running.';

/** What a group channel says when the store refuses to change a message. */
const WORDS: ChangeWords = { notFound: 'There is no such message in this channel.', notYours: 'Only the person who wrote a message can change it.', deleted: 'This message has already been deleted.' };

/** A person or an agent a message may name, worked out: what to store, the person it gives a mention badge, and the agent to hand it to. */
type Planned = { input: NonNullable<ChannelPostInput['mentions']>[number]; bump: number | null; deliver: LiveOrchestrator | null };

/** Who an @ in a group channel can mean, and the address of each (#1157). */
type Reach = { members: (PersonRef & { key: string })[]; agents: LiveOrchestrator[]; known: string[] };

/** What a mention's state is set to. */
type Patch = { state: MentionState; why?: string | null };

/**
 * A delivery handed to an agent for a channel and not yet taken (#1525): where its mention is, so the mention follows it, and whose it is, so access is checked again before the agent takes it.
 * `messageId` is null until the message is stored, and an outcome that comes first waits in `early`. `after` is what `recheck` decided when it discarded the delivery.
 */
interface Pending {
  id: number;
  sessionId: string;
  ownerId: number;
  index: number;
  messageId: string | null;
  early: Patch | null;
  after: Patch | null;
}

/** The flags that bind an agent of one person in a channel: the Admin's for everyone, and the person's own for their agents. */
export interface GroupChannelState {
  paused: boolean;
  /** The Admin's name while an Admin paused it for everyone; only an Admin can then resume it. */
  pausedByAdmin: string | null;
  pausedForEveryone: boolean;
  disconnected: boolean;
  disconnectedForEveryone: boolean;
}

interface GroupChannelAgentView {
  sessionId: string;
  name: string;
  /** The agent's person, as its session was last stored: display text. */
  owner: string | null;
  mine: boolean;
  /** Whether its owner is a current member now, so it has access. */
  active: boolean;
  live: boolean;
}

export interface GroupChannelInfo extends GroupChannelState {
  /** `gch:<id>`: how a channel is addressed everywhere, by an agent too. */
  id: string;
  groupId: number;
  name: string;
  thread: string;
  unread: number;
  mentions: number;
  agents: GroupChannelAgentView[];
  /** The current members of the group, as people (a name, and whether it is the viewer): what the members panel lists beside the agents (#1492). */
  people: { name: string; you: boolean }[];
  /** The Admins reading it now, whom its members see named in a red notice (#1490). Hidden once `until` has passed. */
  adminReading: AdminReading[];
  can: { pause: boolean; disconnect: boolean; stopEveryone: boolean };
}

/** A group channel an Admin is not a member of (#1490): what the Admin's list shows of it, never any message. Reading it asks first and tells its members. */
export interface GroupChannelOther {
  id: string;
  groupId: number;
  name: string;
  /** Its current members: the people the read would tell. Zero means the other Admins are told. */
  members: number;
  adminReading: AdminReading[];
}

type GroupChannelItemView =
  | { kind: 'message'; message: ChannelMessageView }
  | { kind: 'line'; line: { id: number; t: number; action: 'added' | 'removed' | 'revoked' | 'restored' | 'archived' | 'unarchived' | 'renamed'; person: string | null; by: string; from?: string; to?: string } };

/** What a message that is not the viewer's, or that an agent has, says when it cannot be changed. */
const lockedWords = (m: ChannelMessage): string => sentWords([...new Set(m.mentions.filter((x) => lockedByDelivery([x])).map((x) => x.typed.split('@')[0] || 'the agent'))]);

export class GroupChannelChat {
  /** Deliveries handed to an agent for a channel and not yet taken, by delivery id. Memory only, as the queued delivery itself is. */
  private readonly pending = new Map<string, Pending>();
  /**
   * Copies another member's owner was asked about whose channel message is not stored yet, by copy id, with any answer that came in that time (#1525). The answers are recorded once the message is
   * stored, as `Pending.early` is for a delivery. Memory only, and only for the moment between the ask and the store.
   */
  private readonly unstored = new Map<string, AcrossUpdate[]>();

  constructor(
    private readonly core: ChatCore,
    private readonly reads: AdminReads,
    private readonly pins: ChatPins,
  ) {
    core.hearAcross((u) => this.core.also(this.heard(u)));
  }

  /** Records an owner's answer on its mention; a store that fails is told to the server log, never thrown at whoever answered or posted. */
  private heard(u: AcrossUpdate): Promise<void> {
    return this.acrossUpdate(u).catch((err: unknown) => this.core.host.warn('a mention in a group channel could not be updated', err));
  }

  private get gc() {
    return this.core.store.groupChannels;
  }

  /** The live orchestrator of a session, or null. */
  private liveAgent(sessionId: string): LiveOrchestrator | null {
    return this.core.host.isLive(sessionId) ? this.core.host.peers.messages.live(sessionId) : null;
  }

  // ---- Who is in a channel ---------------------------------------------------------------------------------------------

  /** The current members of the group, by id: people whose token is not revoked. */
  async members(id: number): Promise<(PersonRef & { key: string })[]> {
    const out: (PersonRef & { key: string })[] = [];
    const people = this.core.people;
    if (!people?.membersOfGroup) return out;
    for (let page = 1; page <= 20; page++) {
      const got = await people.membersOfGroup(id, { page, pageSize: 100 });
      for (const p of got.rows) if (p.revokedAt === null) out.push({ id: p.id, name: p.name, key: nameKey(p.name) });
      if (got.rows.length < 100) break;
    }
    return out;
  }

  /** The person and the channel a request is about, or "no such conversation". The one gate of every browser route: a member, and nobody else. */
  private async member(viewer: ChatViewer, id: number): Promise<{ personId: number } | Fail> {
    return viewer.personId !== null && (await this.gc.isMember(id, viewer.personId)) ? { personId: viewer.personId } : noConversation();
  }

  private async nameOf(id: number): Promise<string> {
    return (await this.gc.get(id))?.name ?? 'the group channel';
  }

  // ---- Flags -------------------------------------------------------------------------------------------------------------

  /** The flags of a channel for the agents of one person (`personId`), or only the Admin's when it is null. */
  async flagsOf(id: number, personId: number | null, known?: Record<string, ChannelFlags>): Promise<GroupChannelState> {
    const flags = async (scope: string): Promise<ChannelFlags> => (known ? (known[scope] ?? { paused: false, disconnected: false }) : this.core.store.settings.flags(scope));
    const all = await flags(gchGlobalScope(id));
    const mine: ChannelFlags = personId !== null ? await flags(gchPersonScope(id, personId)) : { paused: false, disconnected: false };
    return { paused: all.paused || mine.paused, pausedByAdmin: all.paused ? (all.pausedByAdmin ?? null) : null, pausedForEveryone: all.paused, disconnected: all.disconnected || mine.disconnected, disconnectedForEveryone: all.disconnected };
  }

  // ---- The list and a page -----------------------------------------------------------------------------------------------

  /** The channels the viewer is a current member of. The admin secret has no person, so no channel of its own. */
  async list(viewer: ChatViewer): Promise<{ ok: true; channels: GroupChannelInfo[]; others: GroupChannelOther[] }> {
    const pid = viewer.personId;
    const mine = pid === null ? [] : await this.gc.listFor(pid);
    const others = await this.othersOf(viewer, new Set(mine.map((c) => c.id)));
    if (pid === null) return { ok: true, channels: [], others };
    const counts = new Map((await this.core.store.readState.list(pid)).map((r) => [r.thread, r]));
    const known = await this.core.store.settings.allFlags();
    const channels: GroupChannelInfo[] = [];
    const live = await this.reads.liveFor(mine.map((c) => groupChannelThreadOf(c.id)));
    for (const c of mine) {
      const thread = groupChannelThreadOf(c.id);
      const n = counts.get(thread);
      const agents = await Promise.all(
        (await this.gc.agents(c.id)).map(async (a): Promise<GroupChannelAgentView> => {
          const s = await this.core.host.sessionOf(a.sessionId);
          return { sessionId: a.sessionId, name: s?.name ?? 'an agent', owner: s?.owner ?? null, mine: a.ownerId === pid, active: a.active, live: this.core.host.isLive(a.sessionId) };
        }),
      );
      channels.push({ id: groupChannelAddress(c.id), groupId: c.id, name: c.name, thread, unread: n?.unread ?? 0, mentions: n?.mentions ?? 0, ...(await this.flagsOf(c.id, pid, known)), agents, people: (await this.members(c.id)).map((p) => ({ name: p.name, you: p.id === pid })), adminReading: live.get(thread) ?? [], can: { pause: true, disconnect: true, stopEveryone: viewer.admin } });
    }
    return { ok: true, channels, others };
  }

  /**
   * For an Admin, the group channels they are not a member of (#1490): name, how many current members it would tell and who reads it now, never a message. The list is what an Admin finds a channel to read
   * from. An archived channel is not in it. The admin secret sees them too, to be told that reading needs a named Admin.
   */
  private async othersOf(viewer: ChatViewer, mine: Set<number>): Promise<GroupChannelOther[]> {
    const people = this.core.people;
    if (!viewer.admin || !people?.listGroups) return [];
    const out: GroupChannelOther[] = [];
    for (let page = 1; page <= 20; page++) {
      const got = await people.listGroups({ page, pageSize: 100 });
      for (const g of got.rows) if (g.hasChannel && !mine.has(g.id) && (await this.gc.get(g.id))) out.push({ id: groupChannelAddress(g.id), groupId: g.id, name: g.name, members: g.activeCount, adminReading: [] });
      if (got.rows.length < 100) break;
    }
    const live = await this.reads.liveFor(out.map((c) => groupChannelThreadOf(c.groupId)));
    for (const c of out) c.adminReading = live.get(groupChannelThreadOf(c.groupId)) ?? [];
    return out;
  }

  /** The owners' names of the agents that wrote these messages, as their sessions were last stored: display text. */
  private async ownersOf(messages: ChannelMessage[]): Promise<Map<string, string | null>> {
    const refs = [...new Set(messages.filter((m) => m.authorKind !== 'person').map((m) => m.authorRef))];
    return new Map(await Promise.all(refs.map(async (ref) => [ref, (await this.core.host.sessionOf(ref))?.owner ?? null] as const)));
  }

  /**
   * A page of the channel for a current member, with its membership and archive lines merged by time. The viewer reading a thread is seeing what an Admin's stop owed
   * them, so the records come with it and are marked seen. Nobody else gets a page here, an Admin included: an Admin who is not a member reads through `adminRead`, after the warning (#1490).
   */
  async page(viewer: ChatViewer, id: number, opts: { before: string | null; limit: number }) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    return this.pageFor(viewer, id, who.personId, opts);
  }

  /** The page as `page` returns it, for a reader the store accepts: a member's id, or `'admin'` for the Admin read that `adminRead` has recorded. `seeing` is the person whose owed records are marked seen. */
  private async pageFor(viewer: ChatViewer, id: number, reader: number | 'admin', opts: { before: string | null; limit: number }) {
    let got: GroupChannelPage | null;
    try {
      got = await this.gc.page(id, reader, opts);
    } catch (err) {
      return fail(400, (err as Error).message);
    }
    if (!got) return noConversation();
    const messages = got.items.flatMap((i) => (i.kind === 'message' ? [i.message] : []));
    const owners = await this.ownersOf(messages);
    const pins = await this.pins.marks(messages.map((m) => m.id));
    const counts = await this.countsOf(id, reader, messages);
    const items: GroupChannelItemView[] = got.items.map((i) =>
      i.kind === 'message' ? { kind: 'message', message: messageView(i.message, viewer, owners, pins, counts) } : { kind: 'line', line: { id: i.line.id, t: i.line.t, action: i.line.action, person: i.line.personName, by: i.line.byName, ...(i.line.from !== null && i.line.to !== null ? { from: i.line.from, to: i.line.to } : {}) } },
    );
    const thread = groupChannelThreadOf(id);
    const adminReads = await this.reads.list(thread);
    if (viewer.personId !== null) await this.reads.seen(thread, viewer.personId);
    return { ok: true as const, channel: groupChannelAddress(id), items, older: got.older, adminReads };
  }

  /** The reply counts of the roots among these messages, one grouped read for a page (#1608), for a reader the store accepts. */
  private async countsOf(id: number, reader: number | 'admin', messages: ChannelMessage[]): Promise<ReplyCounts> {
    const roots = messages.filter((m) => m.threadOf === null).map((m) => m.id);
    return roots.length === 0 ? {} : ((await this.gc.replyCounts(id, reader, roots)) ?? {});
  }

  /**
   * The replies of one message of the channel, the thread (#1608), as `pageFor` is for a page, for a reader the store accepts. A message that is not in this channel is 404 `thread-not-found` and a reply 400
   * `thread-of-reply`. A thread carries no membership lines.
   */
  private async threadFor(viewer: ChatViewer, id: number, reader: number | 'admin', root: string, opts: { before: string | null; limit: number }) {
    const found = root.length <= MAX_ID ? await this.gc.getMessage(id, root) : null;
    const refused = checkedRoot(found);
    if (refused) return refused;
    let got: ChannelThreadPage | null;
    try {
      got = await this.gc.threadPage(id, reader, root, opts);
    } catch (err) {
      return fail(400, (err as Error).message);
    }
    if (!got) return noConversation();
    const all = [found as ChannelMessage, ...got.messages];
    const owners = await this.ownersOf(all);
    const pins = await this.pins.marks(all.map((m) => m.id));
    const counts = await this.countsOf(id, reader, [found as ChannelMessage]);
    const thread = groupChannelThreadOf(id);
    const adminReads = await this.reads.list(thread);
    if (viewer.personId !== null) await this.reads.seen(thread, viewer.personId);
    return { ok: true as const, channel: groupChannelAddress(id), root: messageView(found as ChannelMessage, viewer, owners, pins, counts), messages: got.messages.map((m) => messageView(m, viewer, owners, pins)), older: got.older, total: got.total, adminReads };
  }

  /** The replies of one message of the channel for a current member (#1608), as `page` is for the channel: nobody else gets them here, an Admin included, who reads through `adminReplies`. */
  async replies(viewer: ChatViewer, id: number, root: string, opts: { before: string | null; limit: number }) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    return this.threadFor(viewer, id, who.personId, root, opts);
  }

  /** An Admin who is not a member reads the replies of one message (#1608), through the one gate, warning, record and notice of `adminRead`: only a named Admin, only after `confirm`, recorded before it is answered. */
  adminReplies(viewer: ChatViewer, id: number, root: string, body: { confirm: unknown; before: string | null; limit: number }) {
    return this.adminRead(viewer, id, body, false, root);
  }

  // ---- An Admin's read (#1490, DECISIONS 88 rule 8) ----------------------------------------------------------------------

  /** The other people in the Administrators group who can sign in: the people told of a read of a channel that has no members. */
  private async otherAdmins(except: number | null): Promise<(PersonRef & { key: string })[]> {
    const out: (PersonRef & { key: string })[] = [];
    const people = this.core.people;
    if (!people) return out;
    for (let page = 1; page <= 20; page++) {
      const got = await people.list({ page, pageSize: 100 });
      for (const p of got.rows) if (p.revokedAt === null && p.inAdministrators && p.id !== except) out.push({ id: p.id, name: p.name, key: nameKey(p.name) });
      if (got.rows.length < 100) break;
    }
    return out;
  }

  /**
   * Whom a read of the channel tells, by id, at this moment: its current members, or, when it has none, the other Admins. Null when there is no live channel (it does not exist, or it is archived). With no
   * `reader` (a report that finds a reading nothing in memory knows, after a restart) the members only. `how.search` is the Admin's search of group channels (#1036) in place of the opening of one.
   */
  async subjectOf(id: number, reader: ChatViewer | null, how: { search?: boolean } = {}): Promise<ReadSubject | null> {
    const ch = await this.gc.get(id);
    if (!ch) return null;
    const members = await this.members(id);
    if (reader === null) return groupChannelSubject(id, ch.name, { names: members.map((p) => p.name), ids: members.map((p) => p.id) }, how);
    // Whether any other Admin can be told at all, which a sole Admin is shown and the Admin log says, with or without members.
    const others = await this.otherAdmins(reader.personId);
    const sole = others.length === 0;
    if (members.length > 0) return groupChannelSubject(id, ch.name, { names: members.map((p) => p.name), ids: members.map((p) => p.id) }, { ...how, sole });
    return groupChannelSubject(id, ch.name, { names: others.map((p) => p.name), ids: others.map((p) => p.id) }, { ...how, empty: true, unreachable: sole, sole });
  }

  /**
   * An Admin who is not a member reads the channel, after the warning (`confirm`, which only the console sends once the Admin said yes). Only a named Admin: the admin secret names no one a member could be told
   * about, so it is refused for every group channel. The read is recorded before it is answered, and a read that cannot be recorded is not made. A member who is an Admin reads as a member, with no warning.
   * `ping` keeps an open read live and answers no messages.
   */
  async adminRead(viewer: ChatViewer, id: number, body: { confirm: unknown; before: string | null; limit: number }, ping = false, root: string | null = null) {
    const read = (reader: number | 'admin') => (root === null ? this.pageFor(viewer, id, reader, body) : this.threadFor(viewer, id, reader, root, body));
    if (!viewer.admin) return noConversation();
    if (viewer.personId === null) return fail(403, 'The admin secret cannot read a group channel. Sign in with your name and token, as an Admin.', 'needs-named-admin');
    if (await this.gc.isMember(id, viewer.personId)) return ping ? { ok: true as const } : { ...(await read(viewer.personId)), read: null };
    // A ping only keeps alive a read this Admin already has live on this channel, which they confirmed through the warning. One with no live read of theirs (an Admin who was a member and was removed
    // while the page was open, or a read that ran out) is not a read to keep: it is answered as an unconfirmed one, and nothing is recorded or told.
    if (ping) {
      const live = (await this.reads.liveFor([groupChannelThreadOf(id)])).get(groupChannelThreadOf(id)) ?? [];
      if (!live.some((r) => r.admin === viewer.actor)) return fail(409, 'This read is not open any more. Read it again and confirm the warning.', 'confirm');
    } else if (body.confirm !== true) return fail(409, 'Reading a group channel asks first: it tells every member. Confirm the warning to read it.', 'confirm');
    const subject = await this.subjectOf(id, viewer);
    if (!subject) return noConversation();
    // The answer is built before the record, so the record holds what the answer holds; nothing is sent before the record is made.
    const page = ping ? null : await read('admin');
    const served = !page || 'status' in page ? [] : 'messages' in page ? [page.root, ...page.messages] : page.items.flatMap((i) => (i.kind === 'message' ? [i.message] : []));
    try {
      await this.reads.note(viewer, subject, ping, ping ? undefined : { newest: newestOf(served, (m) => changedAt(m.createdAt, m.editedAt)) });
    } catch (err) {
      this.core.host.warn('an Admin read of a group channel could not be recorded', err);
      return fail(503, 'This channel cannot be read here: the read cannot be recorded, so it was not made.', 'not-recorded');
    }
    if (!page) return { ok: true as const };
    if ('status' in page) return page;
    // Read again, so the lines of record the answer carries include this read.
    const adminReads = await this.reads.list(groupChannelThreadOf(id));
    return { ...page, adminReads, read: { channel: subject.channel as string, told: subject.people.length, empty: subject.empty === true, unreachable: subject.unreachable === true, sole: subject.sole === true } };
  }

  /**
   * An Admin asked to read these channels while orchestrator messaging is off, which is refused (DECISIONS 88, #1458). The attempt goes on record with who and which channel, never any text. Nothing is
   * read, so no member is told. A channel the Admin is a member of is not an Admin's read, and one that is not there has nobody's words.
   */
  async refusedOff(viewer: ChatViewer, ids: readonly number[]): Promise<void> {
    if (!viewer.admin) return;
    for (const id of new Set(ids)) {
      if (viewer.personId !== null && (await this.gc.isMember(id, viewer.personId))) continue;
      const channel = await this.gc.get(id);
      if (channel) this.core.onEvent({ kind: 'admin_read_refused', by: viewer.actor, id, channel: channel.name });
    }
  }

  /**
   * The Admin's search of the group channels they picked (#1036, D14, Q6; this is the warning's other half): one record and one notice for each picked channel that is live and that the Admin is not a member
   * of, made when the search runs and never once per result opened. A channel that was not picked is never recorded or searched, an archived or unknown one is left out, and one the Admin is a member of is
   * searched as a member, with no record. Returns the channels to search as an Admin, by id. Only a named Admin; nothing is searched unless every record was made.
   * `ping` keeps the search's reads live while its results are open: only the picked channels this Admin has a live read of are kept, and none at all answers `confirm`, so the console asks again.
   * `run` searches those channels and gives back its hits, which the caller holds and sends only once this has answered: the records are made from the very hits that are served, edits among them.
   */
  async noteSearch(viewer: ChatViewer, picked: readonly number[], ping = false, search?: string, run?: (channels: number[]) => Promise<readonly { thread: string; at: number; editedAt: number | null }[]>): Promise<{ ok: true; channels: number[] } | Fail> {
    if (!viewer.admin) return noConversation();
    if (viewer.personId === null) return fail(403, 'The admin secret cannot search group channels. Sign in with your name and token, as an Admin.', 'needs-named-admin');
    const mine = new Set((await this.gc.listFor(viewer.personId)).map((c) => c.id));
    const ids = [...new Set(picked)].filter((id) => !mine.has(id));
    const live = ping ? await this.reads.liveFor(ids.map(groupChannelThreadOf)) : null;
    const subjects: ReadSubject[] = [];
    for (const id of ids) {
      if (live && !(live.get(groupChannelThreadOf(id)) ?? []).some((r) => r.admin === viewer.actor)) continue;
      const s = await this.subjectOf(id, viewer, { search: true });
      if (s) subjects.push(s);
    }
    if (ping && ids.length > 0 && subjects.length === 0) return fail(409, 'This search is not open any more. Search again and confirm the warning.', 'confirm');
    const channels = subjects.map((s) => groupChannelOfThread(s.thread) as number);
    const hits = run ? await run(channels) : [];
    try {
      // A different search is a different read of the channel (DECISIONS 98); the same one, and paging its results, is not, unless a hit is newer or was edited.
      for (const s of subjects) await this.reads.note(viewer, s, ping, search === undefined ? undefined : { items: [search], newest: newestOf(hits.filter((h) => h.thread === s.thread), (h) => changedAt(h.at, h.editedAt)) });
    } catch (err) {
      this.core.host.warn('an Admin search of group channels could not be recorded', err);
      return fail(503, 'The group channels cannot be searched here: the search cannot be recorded, so it was not made.', 'not-recorded');
    }
    return { ok: true, channels };
  }

  /**
   * The Admin reads of the channels a person is a member of, for the person's lower-right notice (#1433): the ones live now, and the ones that ended and the person has not seen (a person who opens the channel sees them).
   * Never any text: the channel, the Admin and the time.
   */
  async readsOf(personId: number): Promise<{ live: { groupId: number; group: string; admin: string; since: number; until: number }[]; ended: { groupId: number; group: string; admin: string; startedAt: number; lastSeenAt: number }[] }> {
    const now = this.core.host.now();
    const mine = await this.gc.listFor(personId);
    const live = await this.reads.liveFor(mine.map((c) => groupChannelThreadOf(c.id)));
    const out: Awaited<ReturnType<GroupChannelChat['readsOf']>> = { live: [], ended: [] };
    for (const c of mine) for (const r of live.get(groupChannelThreadOf(c.id)) ?? []) out.live.push({ groupId: c.id, group: c.name, admin: r.admin, since: r.since, until: r.until });
    for (const r of await this.reads.unseenFor(personId)) {
      const id = groupChannelOfThread(r.thread);
      if (id === null || r.kind !== 'read' || r.lastSeenAt + this.reads.liveMs > now) continue;
      out.ended.push({ groupId: id, group: await this.nameOf(id), admin: r.admin, startedAt: r.startedAt, lastSeenAt: r.lastSeenAt });
    }
    return out;
  }

  /** The person closes the notice of one read that ended. True when it was theirs and unseen. */
  async seenRead(personId: number, groupId: number, admin: string, startedAt: number): Promise<boolean> {
    return (await this.reads.seenRecord(personId, groupChannelThreadOf(groupId), admin, startedAt)) > 0;
  }

  /** The records of reads of a channel, for an Admin who is not a member and has not read it: who read it and when, never any text (an Admin told of an empty channel finds the record here). Marks what they were owed as seen. */
  async adminRecords(viewer: ChatViewer, id: number) {
    if (!viewer.admin || viewer.personId === null || !(await this.gc.get(id))) return noConversation();
    const thread = groupChannelThreadOf(id);
    const adminReads = await this.reads.list(thread);
    await this.reads.seen(thread, viewer.personId);
    return { ok: true as const, adminReads };
  }

  /** Whether the viewer may mark this thread read: a member of the channel it names. */
  async owns(viewer: ChatViewer, thread: string): Promise<boolean> {
    const id = groupChannelOfThread(thread);
    return id !== null && viewer.personId !== null && (await this.gc.isMember(id, viewer.personId));
  }

  /** One message of the channel by id, for a caller that has already passed the member or agent gate; null for an id too long to be one, or none in this channel. */
  private async find(id: number, messageId: string): Promise<ChannelMessage | null> {
    return messageId.length <= MAX_ID ? this.gc.getMessage(id, messageId) : null;
  }

  // ---- Writing -----------------------------------------------------------------------------------------------------------

  /**
   * Works out each typed mention. A target is a current member or an agent joined to this channel and active: anything else is not a target, so an @ of a person who is not in
   * the channel, or of an agent that was not joined, delivers nothing and counts nothing. `@group` and `@everyone` mean nothing here.
   */
  /** Who an @ in the channel can mean: its current members and the live agents joined to it, with the address of each, which `parseMentions` reads whole when a name has a space (#1157). */
  private async reach(id: number): Promise<Reach> {
    const members = await this.members(id);
    const joined = (await this.gc.agents(id)).filter((a) => a.active);
    const agents = joined.flatMap((a) => {
      const o = this.liveAgent(a.sessionId);
      return o ? [o] : [];
    });
    return { members, agents, known: [...members.map((p) => `${p.name}@console`), ...agents.map((o) => `${o.name}@${o.machine}`)] };
  }

  private plan({ members, agents }: Reach, parsed: ParsedMention[]): Planned[] | Fail {
    const out: Planned[] = [];
    const notReached = (m: ParsedMention, why: string): Planned => ({ input: { sessionId: null, peerKey: null, typed: m.typed, state: 'not-delivered', why }, bump: null, deliver: null });
    for (const m of parsed) {
      if (m.kind === 'group' || m.kind === 'everyone') continue;
      const wantName = nameKey(m.name);
      const here = m.kind === 'address' ? agents.filter((o) => nameKey(o.name) === wantName && nameKey(o.machine) === nameKey(m.location)) : agents.filter((o) => nameKey(o.name) === wantName);
      // A numeric `#id` is an agent id and nothing else (#1284), as `podium_send` reads it.
      const matches = m.kind === 'address' && m.id ? here.filter((o) => (/^\d+$/.test(m.id as string) ? String(o.agentId) === m.id : o.sessionId.toLowerCase().startsWith((m.id as string).toLowerCase()))) : here;
      const member = members.find((p) => p.key === wantName);
      if (m.kind === 'address' && nameKey(m.location) === 'console') {
        out.push(member ? { input: { sessionId: null, peerKey: null, typed: m.typed, state: 'done', why: 'notified' }, bump: member.id, deliver: null } : notReached(m, `${m.name} is not in this channel`));
        continue;
      }
      const total = matches.length + (m.kind === 'plain' && member ? 1 : 0);
      if (m.kind === 'plain' && total === 0) continue; // an @ with a word after it that names nobody here is only text
      if (total > 1) return fail(409, `More than one agent or person in this channel is called ${m.kind === 'address' ? `${m.name}@${m.location}` : m.name}, so Podium cannot tell which you mean. Address one as name@location.`);
      const o = matches[0];
      if (o) out.push({ input: { sessionId: o.sessionId, peerKey: o.reporterKey, typed: m.typed }, bump: null, deliver: o });
      else if (member) out.push({ input: { sessionId: null, peerKey: null, typed: `${m.name}@console`, state: 'done', why: 'notified' }, bump: member.id, deliver: null });
      else out.push(notReached(m, `no agent called ${m.name} is in this channel`));
    }
    return out;
  }

  /**
   * What became of a person's message to another member's agent, told by the direct-message side about the copy its owner was asked about (#1525). The stored mention that keeps that copy's id moves,
   * in whichever channel it is: allowed is `waiting`, handed over is `working`, declined or dropped is `dropped`. That move is what calls the agent in (`calledInto`). An answer about any other message
   * finds no mention and does nothing. An answer about a copy whose message is still being stored waits for it (`unstored`).
   */
  private async acrossUpdate(u: AcrossUpdate): Promise<void> {
    if (!u.messageId) return;
    const waiting = this.unstored.get(u.messageId);
    if (waiting) {
      waiting.push(u);
      return;
    }
    const hit = await this.gc.findCopy(u.messageId);
    if (hit?.message.authorId !== u.personId) return;
    const index = hit.message.mentions.findIndex((x) => x.copyId === u.messageId && x.sessionId === u.sessionId && u.from.includes(x.state));
    if (index < 0) return;
    if (await this.gc.setMention(hit.groupId, hit.message.id, index, { state: u.state, why: u.why })) this.core.signal('group');
  }

  /**
   * Follows a delivery from the moment it is handed over until the agent takes it or it ends: the mention at `index` of the message moves with it, and while it is queued it is known to this channel, so
   * access is checked again before it is handed over (`recheck`). `messageId` is null when the message is not stored yet; `bind` sets it, and an outcome that came first is recorded then.
   */
  private follow(deliveryId: string, id: number, sessionId: string, ownerId: number, index: number, messageId: string | null): Pending {
    const p: Pending = { id, sessionId, ownerId, index, messageId, early: null, after: null };
    this.pending.set(deliveryId, p);
    this.core.watch(deliveryId, (o) => {
      if (o.kind === 'queued') return;
      this.pending.delete(deliveryId);
      // A delivery `recheck` discarded ends as it decided: held again, or not delivered with the reason.
      const patch = o.kind === 'dropped' && p.after ? p.after : outcomePatch(o);
      if (p.messageId === null) p.early = patch;
      else this.move(p, patch);
    });
    return p;
  }

  /** The message a delivery was followed for is stored: what became of the delivery before that is recorded now. */
  private bind(p: Pending, messageId: string): void {
    p.messageId = messageId;
    if (p.early) this.move(p, p.early);
  }

  /** Records what became of a followed delivery on its mention, then tells the consoles and the Admin log (ids, never text). */
  private move(p: Pending, patch: Patch | null): void {
    const messageId = p.messageId;
    if (!patch || messageId === null) return;
    this.core.also(
      this.gc
        .setMention(p.id, messageId, p.index, patch)
        .then((m) => {
          if (!m) return;
          if (patch.state !== 'held') this.core.onEvent({ kind: 'gch', what: patch.state === 'working' ? 'delivered' : 'dropped', id: p.id, by: 'server', messageId, sessionId: p.sessionId });
          this.core.signal('group');
        })
        .catch((err: unknown) => this.core.host.warn('a mention in a group channel could not be updated', err)),
    );
  }

  /**
   * Access is checked again at delivery (DECISIONS 88 rule 10): before a session's report is answered with what waits for it, a message handed to it for a channel it has since lost, because its owner
   * left or an Admin or its person stopped the channel, is discarded and never reaches it. Its mention says why: not delivered when access was lost or the channel was disconnected, and held again when
   * it was paused, so a resume hands it over.
   */
  async recheck(sessionId: string): Promise<void> {
    for (const [deliveryId, p] of [...this.pending]) {
      if (p.sessionId !== sessionId) continue;
      const flags = await this.flagsOf(p.id, p.ownerId);
      const access = await this.gc.agentHasAccess(p.id, sessionId);
      if (access && !flags.paused && !flags.disconnected) continue;
      const name = await this.nameOf(p.id);
      const agent = this.liveAgent(sessionId)?.name ?? 'the agent';
      if (!access) p.after = { state: 'not-delivered', why: `${agent} no longer has access to ${name}` };
      else if (flags.disconnected) p.after = { state: 'not-delivered', why: `${name} is disconnected for ${agent}'s person` };
      else p.after = { state: 'held', why: `${name} is paused` };
      this.pending.delete(deliveryId);
      this.core.host.respond.discard(deliveryId, 'Podium', true);
    }
  }

  /** Hands over what a pause held, in order, as its authors' messages; `only` is the person whose agents were resumed, or null for everyone's. Returns how many reached an agent. */
  private async release(id: number, only: number | null): Promise<number> {
    const name = await this.nameOf(id);
    return this.core.releaseHeld({
      held: heldIn(await this.gc.heldMentions(id, {})),
      only,
      target: (m) => (m.sessionId ? this.liveAgent(m.sessionId) : null),
      blocked: async (_m, target) => {
        // Access is checked again here too: an agent taken out, or whose person left, is not handed what was held for it.
        if (!(await this.gc.agentHasAccess(id, target.sessionId))) return { state: 'not-delivered', why: `${target.name} no longer has access to ${name}` };
        const flags = await this.flagsOf(id, target.ownerId);
        if (flags.paused) return 'wait';
        return flags.disconnected ? { state: 'not-delivered', why: `${name} is disconnected for ${target.name}'s person` } : null;
      },
      setMention: (messageId, index, patch) => this.gc.setMention(id, messageId, index, patch),
      where: `the group channel ${name}`,
      channel: groupChannelAddress(id),
      follow: (messageId, index, deliveryId, target) => void this.follow(deliveryId, id, target.sessionId, target.ownerId as number, index, messageId),
      root: (rootId) => this.find(id, rootId),
    });
  }

  /**
   * A session left the live set: what was held for it in its person's channels is dropped, since nothing can take it now. Only the live channels its person is a member of now are read, so a message
   * held for it in a channel its person has left, or one that is archived, stays `held` until a resume of that channel drops it (`release`).
   */
  async sessionLeft(sessionId: string, ownerId: number): Promise<void> {
    for (const c of await this.gc.listFor(ownerId)) {
      for (const { message, index } of heldIn(await this.gc.heldMentions(c.id, { sessionId }), sessionId)) {
        if (await this.gc.setMention(c.id, message.id, index, { state: 'dropped', why: 'the agent ended while the message was held' })) this.core.signal('group');
      }
    }
  }

  /** A member writes. Returns the stored message and anything the person should hear about (a mention that could not be delivered). */
  async send(viewer: ChatViewer, id: number, body: Record<string, unknown>) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    const pid = who.personId;
    const limits: ChatLimits = await this.core.limits();
    const checked = await this.core.screen(body.text, `person:${nameKey(viewer.name)}`, limits);
    if ('ok' in checked) return checked;
    // A reply to a message that is not in this channel is refused, as an agent's is, so a post never points at an id nothing holds.
    const replyTo = typeof body.replyTo === 'string' && body.replyTo ? body.replyTo : null;
    if (replyTo && !(await this.find(id, replyTo))) return fail(404, 'There is no such message to reply to in this channel.');
    // A reply in a thread names its root, a main-chat message of this channel (#1608).
    const named = rootOf(body);
    if ('ok' in named) return named;
    const rootMessage = named.root === null ? null : await this.find(id, named.root);
    if (named.root !== null) {
      const refused = checkedRoot(rootMessage);
      if (refused) return refused;
    }
    const text = this.core.redact(checked.raw);
    const reach = await this.reach(id);
    const planned = this.plan(reach, parseMentions(text, reach.known));
    if ('ok' in planned) return planned;
    const name = await this.nameOf(id);
    const framed = chatFrame(`the group channel ${name}`, viewer.name, text, rootMessage);
    const warnings: string[] = [];
    const inputs: NonNullable<ChannelPostInput['mentions']> = [];
    const sent: { deliveryId: string; follow: Pending }[] = [];
    const copies: string[] = [];
    const asks: string[] = [];
    for (const p of planned) {
      let input = p.input;
      const o = p.deliver;
      if (o) {
        const ownerId = o.ownerId as number;
        const flags = await this.flagsOf(id, ownerId);
        if (flags.disconnected) input = { ...input, state: 'not-delivered', why: `${name} is disconnected for ${o.name}'s person` };
        else if (ownerId !== pid) {
          // Another member's agent needs its owner's allow: the message is held with the owner, who is told (the direct-message side asks), and the agent gets it once they allow. Its owner is not
          // asked while the channel is paused for them, as in a public channel. The mention keeps the id of the copy, so the owner's answer moves it and an edit or a delete reaches the copy.
          if (flags.paused) input = { ...input, state: 'not-delivered', why: `${name} is paused for ${o.name}'s person, so ${o.name} was not sent it` };
          else {
            const asked = this.core.across ? await this.core.across(viewer, o.sessionId, text, { rate: false }) : null;
            if (asked?.ok) {
              // The owner may answer before the message below is stored; that answer waits for it.
              this.unstored.set(asked.messageId, []);
              asks.push(asked.messageId);
              if (asked.state === 'approval') copies.push(asked.messageId);
              input = asked.state === 'approval' ? { ...input, state: 'approval', why: `Waiting for ${asked.owner} to approve`, copyId: asked.messageId } : { ...input, state: 'waiting', copyId: asked.messageId };
            } else {
              const why = asked ? asked.error : 'Podium cannot hand this agent a message from another person';
              input = { ...input, state: 'not-delivered', why };
              warnings.push(`${o.name}: ${why}`);
            }
          }
        } else if (flags.paused) {
          // The sender's own agent while the channel is paused for its person: held, and handed over in order when it is resumed.
          input = { ...input, state: 'held', why: `${name} is paused` };
        } else {
          const out = this.core.deliver(o.sessionId, viewer.name, o.name, framed, 'channel', false, o.peers === true ? groupChannelAddress(id) : null, pid);
          if (out.ok) {
            // Followed from the moment it is handed over: the agent may take it while the message is still being stored.
            sent.push({ deliveryId: out.delivery.id, follow: this.follow(out.delivery.id, id, o.sessionId, ownerId, inputs.length, null) });
            input = { ...input, state: 'waiting' };
          } else {
            input = { ...input, state: 'not-delivered', why: out.error };
            warnings.push(`${o.name}: ${out.error}`);
          }
        }
      }
      inputs.push(input);
    }
    const undo = () => {
      for (const s of sent) {
        this.pending.delete(s.deliveryId);
        this.core.host.respond.discard(s.deliveryId, viewer.name, true);
      }
      for (const copy of copies) void this.core.changeAcross?.(viewer, copy, { kind: 'delete' });
      for (const copy of asks) this.unstored.delete(copy);
    };
    let message: ChannelMessage | null;
    try {
      message = await this.gc.post(id, { authorKind: 'person', authorRef: viewer.name, authorName: viewer.name, authorId: pid, text, replyTo, threadOf: named.root, issue: this.core.label(body.issue), project: this.core.label(body.project), milestone: this.core.label(body.milestone), mentions: inputs });
    } catch (err) {
      undo();
      return fail(400, (err as Error).message);
    }
    // Access ended between the check and the store (the person left): nothing was stored, so nothing is left delivered.
    if (!message) {
      undo();
      return noConversation();
    }
    for (const s of sent) this.bind(s.follow, message.id);
    for (const copy of asks) {
      const early = this.unstored.get(copy) ?? [];
      this.unstored.delete(copy);
      // In the order they came: an allow, then the hand-over.
      for (const u of early) await this.heard(u);
    }
    await this.afterPost(id, pid, new Set(planned.flatMap((p) => (p.bump === null ? [] : [p.bump]))));
    this.core.onEvent({ kind: 'gch', what: 'sent', id, by: viewer.actor, messageId: message.id });
    return { ok: true as const, message: messageView(message, viewer, await this.ownersOf([message])), warnings };
  }

  /** The counts a post changes: one more unread for every other current member, and a mention for those named. */
  private async afterPost(id: number, authorId: number | null, mentioned: Set<number>): Promise<void> {
    const others = (await this.members(id)).filter((p) => p.id !== authorId);
    await this.core.countMany(others.map((who) => ({ who, mention: mentioned.has(who.id) })), groupChannelThreadOf(id), 'group');
    this.core.signal('group');
  }

  /**
   * The author edits (`edit` is the request body) or deletes (null) their own message. The store decides who may and whether it is locked. A mention that waits for another member's approval has a copy
   * of the text with that member, changed first and put back if the row then refuses an edit, as in a public channel (`ChatCore.changeCopies`); a delete closes the request.
   */
  async change(viewer: ChatViewer, id: number, messageId: string, edit: Record<string, unknown> | null) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    const refusal = (why: ChangeRefusal, m: ChannelMessage | null): Promise<Fail> => changeRefusal(why, WORDS, () => (m ? lockedWords(m) : 'Podium has already sent this message to an agent, so it can no longer be changed.'));
    let text = '';
    if (edit !== null) {
      const checked = await this.core.screen(edit.text, `person:${nameKey(viewer.name)}`);
      if ('ok' in checked) return checked;
      const cleaned = this.core.cleaned(checked.raw);
      if (typeof cleaned !== 'string') return cleaned;
      text = cleaned;
    }
    const found = await this.find(id, messageId);
    if (!found) return refusal('not-found', null);
    // A pinned message is refused a delete before its copies are touched (#1036): a deleted copy cannot be put back, so the store's own refusal would come too late for them.
    if (edit === null && found.authorKind === 'person' && found.authorId === who.personId && found.deletedAt === null && (await this.core.store.pins.get(messageId))) return refusal('pinned', null);
    let copies: string[] = [];
    // Only the author's own live, unlocked message gets these checks; for any other the store gives its refusal below.
    if (found.authorKind === 'person' && found.authorId === who.personId && found.deletedAt === null && !lockedByDelivery(found.mentions)) {
      const reachable = copiesOf(found);
      if (reachable === null) return fail(409, approvalWords(found) as string, 'approval');
      if (edit !== null && !sameMentions(found.text, text, [...(await this.reach(id)).known, ...storedAddresses(found)])) return fail(422, 'To change who is mentioned, delete this message and send a new one.');
      copies = reachable;
    }
    const changed = await this.core.changeCopies(viewer, copies, edit !== null ? { kind: 'edit', text, old: found.text } : { kind: 'delete' });
    if (!changed.ok) return changed;
    const by = { author: who.personId, now: this.core.host.now() };
    const out = edit !== null ? await this.gc.editMessage(id, messageId, { ...by, text }) : await this.gc.deleteMessage(id, messageId, by);
    if (!out.ok) {
      // Only a race gets here. An edited copy is put back; a deleted one cannot be, so it stays withdrawn and its mention reads `dropped`, which is true of it.
      if (edit !== null) await this.core.restoreCopies(viewer, changed.done, found.text);
      return refusal(out.reason, out.reason === 'locked' ? await this.gc.getMessage(id, messageId) : null);
    }
    this.core.onEvent({ kind: 'gch', what: edit !== null ? 'edited' : 'deleted', id, by: viewer.actor, messageId });
    this.core.signal('group');
    return { ok: true as const, message: messageView(out.message, viewer, await this.ownersOf([out.message]), await this.pins.marks([out.message.id])) };
  }

  /**
   * The place a pin route is about (#1036): a group channel that is not archived, for a current member, or for an Admin who is not one, who works on it only inside the live read the warning began (#1490).
   * Anyone else is answered "no such conversation", as every other route of the channel answers. A removal is told to every current member. A message is found by id in this channel only.
   */
  async pinPlace(viewer: ChatViewer, id: number): Promise<PinPlace<ChannelMessageView> | Fail> {
    const ch = await this.gc.get(id);
    if (!ch) return noConversation();
    const member = viewer.personId !== null && (await this.gc.isMember(id, viewer.personId));
    if (!member && !viewer.admin) return noConversation();
    const got = async (ids: string[]): Promise<ChannelMessage[]> => (await Promise.all(ids.map((m) => this.find(id, m)))).filter((m): m is ChannelMessage => m !== null);
    return {
      thread: groupChannelThreadOf(id),
      scope: 'group',
      where: `the group channel ${ch.name}`,
      reader: member ? 'member' : 'admin',
      shared: true,
      kind: 'channel',
      subject: () => this.subjectOf(id, viewer),
      message: async (messageId) => {
        const m = await this.find(id, messageId);
        return m ? { deleted: m.deletedAt !== null, text: m.text, authorSession: m.authorKind === 'person' ? null : m.authorRef, threadOf: m.threadOf } : null;
      },
      views: async (ids, marks) => {
        const ms = await got(ids);
        const owners = await this.ownersOf(ms);
        const counts = await this.countsOf(id, member && viewer.personId !== null ? viewer.personId : 'admin', ms);
        return new Map(ms.map((m) => [m.id, messageView(m, viewer, owners, marks, counts)]));
      },
    };
  }

  // ---- Agents ------------------------------------------------------------------------------------------------------------

  /** A member joins one of their own running agents to the channel. Only the agent's own person adds it. */
  async joinAgent(viewer: ChatViewer, id: number, sessionId: unknown) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    const s = typeof sessionId === 'string' && sessionId ? await this.core.host.sessionOf(sessionId) : null;
    if (typeof sessionId !== 'string' || !s || s.ownerId !== who.personId || !this.core.host.isLive(sessionId)) return fail(404, NO_SUCH_AGENT);
    const out = await this.gc.joinAgent(id, sessionId, who.personId, this.core.host.now());
    if (out === 'refused') return fail(409, 'That agent is already in this channel, added by another person.');
    if (out === 'joined') {
      this.core.onEvent({ kind: 'gch', what: 'agent_joined', id, by: viewer.actor, sessionId });
      this.core.signal('group');
    }
    return { ok: true as const, joined: out === 'joined' };
  }

  /** The agent's person takes it out. */
  async leaveAgent(viewer: ChatViewer, id: number, sessionId: string) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    if (!(await this.gc.leaveAgent(id, sessionId, who.personId))) return fail(404, 'That agent is not in this channel, or is not yours.');
    this.core.onEvent({ kind: 'gch', what: 'agent_left', id, by: viewer.actor, sessionId });
    this.core.signal('group');
    return { ok: true as const };
  }

  /** The channels this agent is in with access, by id, for the list it asks for: nothing of any channel it is not in. */
  async channelsOfAgent(o: LiveOrchestrator): Promise<{ id: string; name: string }[]> {
    if (o.ownerId === null) return [];
    const out: { id: string; name: string }[] = [];
    for (const c of await this.gc.listFor(o.ownerId)) if (await this.gc.agentHasAccess(c.id, o.sessionId)) out.push({ id: groupChannelAddress(c.id), name: c.name });
    return out;
  }

  /** The person the agent belongs to when it is joined to this channel and its person is a current member; otherwise "no such conversation". */
  private async agentGate(o: LiveOrchestrator, id: number): Promise<{ personId: number } | Fail> {
    return o.ownerId !== null && (await this.gc.agentHasAccess(id, o.sessionId)) ? { personId: o.ownerId } : noConversation();
  }

  private async stopWords(id: number, personId: number, what: 'read' | 'post'): Promise<Fail | null> {
    const flags = await this.flagsOf(id, personId);
    const name = await this.nameOf(id);
    if (flags.disconnected) return fail(403, `${name} is disconnected for your agents. ${flags.disconnectedForEveryone ? 'An Admin reconnects it.' : 'Your person reconnects it.'}`);
    if (what === 'post' && flags.paused) return fail(409, `${name} is paused${flags.pausedForEveryone ? ' for everyone' : ' for your agents'}, so nothing can be posted until it is resumed.`);
    return null;
  }

  /**
   * Whether the agent was called into the channel since `since`: a stored mention of it that was handed over (`waiting` or `working`; see `CALLED` for `done`) and moved to that state in that time (#1525). The time is the
   * mention's own, so a message of another member's that its owner allowed calls the agent in from the allow, and one held by a pause from its release. It is read from the store, so a restart loses
   * no call-in, and it is checked again at every read and post. A mention in the agent's own message is its own word and calls no one in; a deleted message has no mentions.
   */
  private async calledInto(id: number, o: LiveOrchestrator, since: number): Promise<boolean> {
    const found = await this.gc.mentionsSince(id, { sessionId: o.sessionId, states: CALLED, since });
    return found.some((m) => !(m.authorKind === 'orchestrator' && m.authorRef === o.sessionId));
  }

  /**
   * What an agent may read of a channel: the last hour of it, and only when it is in the channel, its person is a member and it was called in (a message that mentions it and was
   * handed over, in that hour). The newest that fit in about 30,000 characters, oldest first, and the cursor for the ones before them still inside the hour. Reading changes nothing.
   */
  async agentRead(o: LiveOrchestrator, id: number, before: string | null): Promise<{ messages: ChannelMessage[]; older: string | null } | Fail> {
    const who = await this.agentGate(o, id);
    if ('status' in who) return who;
    const stopped = await this.stopWords(id, who.personId, 'read');
    if (stopped) return stopped;
    const since = this.core.host.now() - HOUR_MS;
    try {
      if (!(await this.calledInto(id, o, since))) return fail(403, NOT_CALLED);
      const inHour = async (cursor: string | null, limit: number): Promise<{ items: GroupChannelItem[]; older: string | null } | null> => {
        const page = await this.gc.page(id, who.personId, { before: cursor, limit });
        if (!page) return null;
        const items = page.items.filter((x) => stamp(x) >= since);
        let older = items.length < page.items.length ? null : page.older;
        if (older) {
          const next = (await this.gc.page(id, who.personId, { before: older, limit: 1 }))?.items[0];
          if (!next || stamp(next) < since) older = null;
        }
        return { items, older };
      };
      let page = await inHour(before, 50);
      if (!page) return noConversation();
      // Each root's replies come right after it, oldest first, and a root with its replies counts as one for the cap (#1608). The replies of a root that is not on this page are not read here.
      const io = {
        counts: async (ids: string[]) => (await this.gc.replyCounts(id, who.personId, ids)) ?? {},
        replies: async (root: string) => (await this.gc.threadPage(id, who.personId, root, { limit: AGENT_THREAD_REPLIES }))?.messages ?? [],
      };
      const grouped = async (p: { items: GroupChannelItem[] }): Promise<ChannelMessage[][]> => withReplies(p.items.flatMap((x) => (x.kind === 'message' ? [x.message] : [])), io);
      let groups = await grouped(page);
      // A membership line counts nothing, as before: the cap is over the messages, and a page cut to fewer is read again from its start so the cursor is the one of what is kept.
      const keep = groupsThatFit(groups, AGENT_READ_CHARS);
      if (keep < groups.length) {
        // The messages of the page, newest `keep` of them, with the lines among them: re-read as many items as reach back to the oldest kept root.
        const oldest = groups[groups.length - keep]![0]!;
        const count = page.items.length - page.items.findIndex((x) => x.kind === 'message' && x.message.id === oldest.id);
        page = (await inHour(before, count)) ?? page;
        groups = await grouped(page);
      }
      return { messages: groups.flat(), older: page.older };
    } catch (err) {
      return fail(400, (err as Error).message);
    }
  }

  /**
   * An agent posts (its main loop, with its person's token): only into a channel it is in and was called into in the last hour, and the flags bind it. It does not call another agent in. Unlike a public
   * channel, its reply does not move the mention that called it in to `done`: that would set the mention's time again, and an agent that kept answering would keep itself called in past the hour.
   */
  async agentPost(o: LiveOrchestrator, id: number, body: Record<string, unknown>): Promise<{ ok: true; message: ChannelMessage } | Fail> {
    const who = await this.agentGate(o, id);
    if ('status' in who) return who;
    const stopped = await this.stopWords(id, who.personId, 'post');
    if (stopped) return stopped;
    const limits = await this.core.limits();
    // The rate limit comes before the lookup below, so an agent that was not called in cannot make it as often as it likes.
    const checked = await this.core.screen(body.text, `agent:${o.sessionId}`, limits);
    if ('ok' in checked) return checked;
    if (!(await this.calledInto(id, o, this.core.host.now() - HOUR_MS))) return fail(403, NOT_CALLED);
    const replyTo = typeof body.replyTo === 'string' && body.replyTo ? body.replyTo : null;
    if (replyTo && !(await this.find(id, replyTo))) return fail(404, 'There is no such message to reply to in this channel.');
    const message = await this.gc.post(id, { authorKind: 'orchestrator', authorRef: o.sessionId, authorName: o.name, text: this.core.redact(checked.raw), replyTo });
    // Its person left between the checks and the store.
    if (!message) return noConversation();
    await this.afterPost(id, null, new Set());
    this.core.onEvent({ kind: 'gch', what: 'sent', id, by: o.name, messageId: message.id, sessionId: o.sessionId });
    return { ok: true, message };
  }

  // ---- The stop buttons --------------------------------------------------------------------------------------------------

  /** Who is told of an Admin's stop, in the console (by id) and in each of their live reporter sessions. */
  private async toldOf(id: number, by: ChatViewer, name: string): Promise<{ people: number[]; tells: Told[] }> {
    const people = (await this.members(id)).map((p) => p.id).filter((p) => p !== by.personId);
    return { people, tells: people.flatMap((p) => this.reads.sessionsOf(p)).map((sessionId) => ({ sessionId, about: `the group channel ${name}` })) };
  }

  /**
   * Pause (or resume) or disconnect (or reconnect) a channel. A member does it for their own agents. An Admin does it for everyone in it, and only for a channel that has agents or that
   * they are in; the members are told in the console and in `podium-reporter`, and the Admin log is written, before it is done. There is no clear. A resume hands over what the pause held, in order
   * (`delivered` says how many), to the agents it resumed: everyone's for an Admin's, the member's own for a member's.
   */
  private async stop(viewer: ChatViewer, id: number, flag: 'paused' | 'disconnected', on: boolean, everyone: boolean) {
    const ch = await this.gc.get(id);
    if (!ch) return noConversation();
    const member = viewer.personId !== null && (await this.gc.isMember(id, viewer.personId));
    if (everyone) {
      if (!viewer.admin) return member ? fail(403, `Only an Admin can ${flag === 'paused' ? 'pause' : 'disconnect'} this channel for everyone.`) : noConversation();
      if (!member && (await this.gc.agents(id)).length === 0) return noConversation();
    } else if (!member) return noConversation();
    const key = everyone ? gchGlobalScope(id) : gchPersonScope(id, viewer.personId as number);
    const before = await this.core.store.settings.flags(key);
    // An Admin's stop is on the channel's own key and only an Admin may set or lift it (checked above), so a member's resume of their own agents never lifts it.
    const kind = flag === 'paused' ? (on ? 'paused' : 'resumed') : on ? 'disconnected' : 'reconnected';
    if (everyone && before[flag] !== on) {
      const told = await this.toldOf(id, viewer, ch.name);
      await this.reads.stopped(viewer, groupChannelThreadOf(id), kind, told.tells, told.people);
    }
    this.core.onEvent({ kind: 'gch', what: kind, id, by: viewer.actor, everyone });
    await this.core.store.settings.setFlags(key, flag === 'paused' ? { paused: on, ...(on && viewer.admin && everyone ? { pausedByAdmin: viewer.actor } : {}) } : { disconnected: on });
    const delivered = flag === 'paused' && !on && before.paused ? await this.release(id, everyone ? null : viewer.personId) : 0;
    this.core.signal('group');
    return { ok: true as const, ...(flag === 'paused' ? { delivered } : {}), ...(await this.flagsOf(id, viewer.personId)) };
  }

  setPaused(viewer: ChatViewer, id: number, paused: boolean, everyone: boolean) {
    return this.stop(viewer, id, 'paused', paused, everyone);
  }

  setDisconnected(viewer: ChatViewer, id: number, disconnected: boolean, everyone: boolean) {
    return this.stop(viewer, id, 'disconnected', disconnected, everyone);
  }
}

/** The time of an item of a page: a message's, or a line's. */
const stamp = (i: GroupChannelItem): number => (i.kind === 'message' ? i.message.createdAt : i.line.t);
