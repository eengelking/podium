// Chat's group channels (#1489, DECISIONS 88): the private channel of an Admin group of two or more people, its own audience in its own tables and read only here. Nothing
// in this file reads a public channel, My group, a Direct Message or a conversation, and none of those files names this one (`chatSeparation.test.ts` holds both). A
// group channel is addressed by the id it shares with its group, `gch:<id>`, and never by a name.
//
// Who may use it: a current member of the group (a person whose token is not revoked), by the store's own check each time. A stranger, a revoked person, a person who
// left, an archived channel and a channel that does not exist are all answered "no such conversation", so nothing says which. An Admin who is not a member gets
// the same answer here: reading as an Admin is #1490. An Admin may stop a channel that has agents in it, and the members are told; there is no clear.
import { nameKey } from '../storage/rows.js';
import { lockedByDelivery } from '../storage/chatRows.js';
import type { ChannelFlags, ChannelMessage, ChannelPostInput, GroupChannelItem, GroupChannelPage, MentionState } from '../storage/types.js';
import type { LiveOrchestrator } from './peerTypes.js';
import type { AdminReads, Told } from './chatAdminReads.js';
import { messageView, sameMentions, type ChannelMessageView } from './chatChannels.js';
import { changeRefusal, sentWords, type AcrossUpdate, type ChangeRefusal, type ChangeWords, type ChatCore, type ChatLimits } from './chatCore.js';
import { parseMentions, type ParsedMention } from './chatMentions.js';
import { fail, gchGlobalScope, gchPersonScope, groupChannelAddress, groupChannelOfThread, groupChannelThreadOf, noConversation, type ChatViewer, type Fail, type PersonRef } from './chatTypes.js';

const HOUR_MS = 3_600_000;
/** A read for an agent is cut at about this many characters; the cursor gets the rest. */
const AGENT_READ_CHARS = 30_000;
/** How many pages of 100 are searched for the call into a channel, or for a message by id. */
const SEARCH_PAGES = 30;
const SEARCH_PAGE = 100;
/** The longest id a reply or an edit may name. */
const MAX_ID = 64;
/** The mention states in which the agent was in fact called: it has the message, is working on it or answered it. */
const CALLED: ReadonlySet<MentionState> = new Set<MentionState>(['waiting', 'working', 'done']);
const NOT_CALLED = 'You were not called into this channel in the last hour.';
const NO_SUCH_AGENT = 'There is no such agent of yours running.';

/** What a group channel says when the store refuses to change a message. */
const WORDS: ChangeWords = { notFound: 'There is no such message in this channel.', notYours: 'Only the person who wrote a message can change it.', deleted: 'This message has already been deleted.' };

/** A person or an agent a message may name, worked out: what to store, the person it gives a mention badge, and the agent to hand it to. */
type Planned = { input: NonNullable<ChannelPostInput['mentions']>[number]; bump: number | null; deliver: LiveOrchestrator | null };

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
  can: { pause: boolean; disconnect: boolean; stopEveryone: boolean };
}

type GroupChannelItemView =
  | { kind: 'message'; message: ChannelMessageView }
  | { kind: 'line'; line: { id: number; t: number; action: 'added' | 'removed' | 'archived' | 'unarchived'; person: string | null; by: string } };

/** What a message that is not the viewer's, or that an agent has, says when it cannot be changed. */
const lockedWords = (m: ChannelMessage): string => sentWords([...new Set(m.mentions.filter((x) => lockedByDelivery([x])).map((x) => x.typed.split('@')[0] || 'the agent'))]);

export class GroupChannelChat {
  /** When an agent was last called into a channel by a message of another member's that its owner allowed: `<id>|<session>`. Memory only; the stored mention carries the rest. */
  private readonly called = new Map<string, number>();
  /** The asks made to an agent's owner for a message in a channel, until the owner answers: by the id of the copy held with the owner, so only an answer about that message counts. */
  private readonly asked = new Map<string, { id: number; at: number }>();
  /** Deliveries handed to an agent for a channel and not yet taken, so access is checked again when the agent's next report would take them. */
  private readonly pending = new Map<string, { id: number; sessionId: string; ownerId: number }>();

  constructor(
    private readonly core: ChatCore,
    private readonly reads: AdminReads,
  ) {
    core.hearAcross((u) => this.acrossUpdate(u));
  }

  private get gc() {
    return this.core.store.groupChannels;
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
  async list(viewer: ChatViewer): Promise<{ ok: true; channels: GroupChannelInfo[] }> {
    const pid = viewer.personId;
    if (pid === null) return { ok: true, channels: [] };
    const counts = new Map((await this.core.store.readState.list(pid)).map((r) => [r.thread, r]));
    const known = await this.core.store.settings.allFlags();
    const channels: GroupChannelInfo[] = [];
    for (const c of await this.gc.listFor(pid)) {
      const thread = groupChannelThreadOf(c.id);
      const n = counts.get(thread);
      const agents = await Promise.all(
        (await this.gc.agents(c.id)).map(async (a): Promise<GroupChannelAgentView> => {
          const s = await this.core.host.sessionOf(a.sessionId);
          return { sessionId: a.sessionId, name: s?.name ?? 'an agent', owner: s?.owner ?? null, mine: a.ownerId === pid, active: a.active, live: this.core.host.isLive(a.sessionId) };
        }),
      );
      channels.push({ id: groupChannelAddress(c.id), groupId: c.id, name: c.name, thread, unread: n?.unread ?? 0, mentions: n?.mentions ?? 0, ...(await this.flagsOf(c.id, pid, known)), agents, people: (await this.members(c.id)).map((p) => ({ name: p.name, you: p.id === pid })), can: { pause: true, disconnect: true, stopEveryone: viewer.admin } });
    }
    return { ok: true, channels };
  }

  /** The owners' names of the agents that wrote these messages, as their sessions were last stored: display text. */
  private async ownersOf(messages: ChannelMessage[]): Promise<Map<string, string | null>> {
    const refs = [...new Set(messages.filter((m) => m.authorKind !== 'person').map((m) => m.authorRef))];
    return new Map(await Promise.all(refs.map(async (ref) => [ref, (await this.core.host.sessionOf(ref))?.owner ?? null] as const)));
  }

  /**
   * A page of the channel for a current member, with its membership and archive lines merged by time. The viewer reading a thread is seeing what an Admin's stop owed
   * them, so the records come with it and are marked seen. Nobody else gets a page here, an Admin included (#1490 adds that read).
   */
  async page(viewer: ChatViewer, id: number, opts: { before: string | null; limit: number }) {
    const who = await this.member(viewer, id);
    if ('status' in who) return who;
    let got: GroupChannelPage | null;
    try {
      got = await this.gc.page(id, who.personId, opts);
    } catch (err) {
      return fail(400, (err as Error).message);
    }
    if (!got) return noConversation();
    const owners = await this.ownersOf(got.items.flatMap((i) => (i.kind === 'message' ? [i.message] : [])));
    const items: GroupChannelItemView[] = got.items.map((i) =>
      i.kind === 'message' ? { kind: 'message', message: messageView(i.message, viewer, owners) } : { kind: 'line', line: { id: i.line.id, t: i.line.t, action: i.line.action, person: i.line.personName, by: i.line.byName } },
    );
    const thread = groupChannelThreadOf(id);
    const adminReads = await this.reads.list(thread);
    await this.reads.seen(thread, who.personId);
    return { ok: true as const, channel: groupChannelAddress(id), items, older: got.older, adminReads };
  }

  /** Whether the viewer may mark this thread read: a member of the channel it names. */
  async owns(viewer: ChatViewer, thread: string): Promise<boolean> {
    const id = groupChannelOfThread(thread);
    return id !== null && viewer.personId !== null && (await this.gc.isMember(id, viewer.personId));
  }

  /** One message of a channel by id, looking back through the newest pages as `personId`; null when it is not there. */
  private async find(id: number, personId: number, messageId: string): Promise<ChannelMessage | null> {
    let before: string | null = null;
    for (let i = 0; i < SEARCH_PAGES; i++) {
      const page = await this.gc.page(id, personId, { before, limit: SEARCH_PAGE });
      if (!page) return null;
      const hit = page.items.flatMap((x) => (x.kind === 'message' ? [x.message] : [])).find((m) => m.id === messageId);
      if (hit) return hit;
      if (!page.older) return null;
      before = page.older;
    }
    return null;
  }

  // ---- Writing -----------------------------------------------------------------------------------------------------------

  /**
   * Works out each typed mention. A target is a current member or an agent joined to this channel and active: anything else is not a target, so an @ of a person who is not in
   * the channel, or of an agent that was not joined, delivers nothing and counts nothing. `@group` and `@everyone` mean nothing here.
   */
  private async plan(id: number, parsed: ParsedMention[]): Promise<Planned[] | Fail> {
    const members = await this.members(id);
    const joined = (await this.gc.agents(id)).filter((a) => a.active);
    const agents = joined.flatMap((a) => {
      const o = this.core.host.isLive(a.sessionId) ? this.core.host.peers.messages.live(a.sessionId) : null;
      return o ? [o] : [];
    });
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

  /** Remembers that an agent's owner was asked about a message in a channel, until the owner answers. Entries older than the one-hour window are forgotten. */
  private noteAsk(copyId: string, id: number): void {
    const now = this.core.host.now();
    // The called map is only ever read for the last hour, so older entries are dropped here and it does not grow for the life of the server.
    for (const [key, at] of this.called) if (now - at >= HOUR_MS) this.called.delete(key);
    for (const [key, e] of this.asked) if (now - e.at >= HOUR_MS) this.asked.delete(key);
    this.asked.set(copyId, { id, at: now });
  }

  /** What became of a person's message to another person's agent: once the owner allowed that message, the agent is called into the channel it was asked about. An answer about any other message does nothing here. */
  private acrossUpdate(u: AcrossUpdate): void {
    const e = u.messageId ? this.asked.get(u.messageId) : undefined;
    if (!e) return;
    if (CALLED.has(u.state)) this.called.set(`${e.id}|${u.sessionId}`, this.core.host.now());
    if (CALLED.has(u.state) || u.state === 'not-delivered' || u.state === 'dropped') this.asked.delete(u.messageId as string);
  }

  /** Follows a delivery until the agent takes it or it ends, so a queued one is known to this channel and access can be checked again before it is handed over. */
  private track(deliveryId: string, id: number, sessionId: string, ownerId: number): void {
    this.pending.set(deliveryId, { id, sessionId, ownerId });
    this.core.watch(deliveryId, (o) => {
      if (o.kind !== 'queued') this.pending.delete(deliveryId);
    });
  }

  /**
   * Access is checked again at delivery (DECISIONS 88 rule 10): before a session's report is answered with what waits for it, a message handed to it for a channel it has since lost,
   * because its owner left or an Admin or its person stopped the channel, is discarded and never reaches it.
   */
  async recheck(sessionId: string): Promise<void> {
    for (const [deliveryId, p] of [...this.pending]) {
      if (p.sessionId !== sessionId) continue;
      const flags = await this.flagsOf(p.id, p.ownerId);
      if ((await this.gc.agentHasAccess(p.id, sessionId)) && !flags.paused && !flags.disconnected) continue;
      this.pending.delete(deliveryId);
      this.core.host.respond.discard(deliveryId, 'Podium', true);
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
    if (replyTo && (replyTo.length > MAX_ID || !(await this.find(id, pid, replyTo)))) return fail(404, 'There is no such message to reply to in this channel.');
    const text = this.core.redact(checked.raw);
    const planned = await this.plan(id, parseMentions(text));
    if ('ok' in planned) return planned;
    const name = await this.nameOf(id);
    const framed = `From Podium Chat, the group channel ${name}, ${viewer.name} wrote:\n${text}`;
    const warnings: string[] = [];
    const inputs: NonNullable<ChannelPostInput['mentions']> = [];
    const sent: { deliveryId: string; sessionId: string; ownerId: number }[] = [];
    const copies: string[] = [];
    for (const p of planned) {
      let input = p.input;
      const o = p.deliver;
      if (o) {
        const ownerId = o.ownerId as number;
        const flags = await this.flagsOf(id, ownerId);
        if (flags.disconnected) input = { ...input, state: 'not-delivered', why: `${name} is disconnected for ${o.name}'s person` };
        else if (flags.paused) input = { ...input, state: 'not-delivered', why: `${name} is paused for ${o.name}'s person, so ${o.name} was not sent it` };
        else if (ownerId !== pid) {
          // Another member's agent needs its owner's allow: the message is held with the owner, who is told (the direct-message side asks), and the agent gets it once they allow.
          const asked = this.core.across ? await this.core.across(viewer, o.sessionId, text, { rate: false }) : null;
          if (asked?.ok) {
            if (asked.state === 'approval') {
              this.noteAsk(asked.messageId, id);
              copies.push(asked.messageId);
              input = { ...input, state: 'approval', why: `Waiting for ${asked.owner} to approve`, copyId: asked.messageId };
            } else {
              this.called.set(`${id}|${o.sessionId}`, this.core.host.now());
              input = { ...input, state: 'waiting' };
            }
          } else {
            const why = asked ? asked.error : "Podium cannot hand this agent a message from another person";
            input = { ...input, state: 'not-delivered', why };
            warnings.push(`${o.name}: ${why}`);
          }
        } else {
          const out = this.core.deliver(o.sessionId, viewer.name, o.name, framed, 'channel', false, o.peers === true ? groupChannelAddress(id) : null, pid);
          if (out.ok) {
            sent.push({ deliveryId: out.delivery.id, sessionId: o.sessionId, ownerId });
            // Followed from the moment it is handed over: the agent may take it while the message is still being stored.
            this.track(out.delivery.id, id, o.sessionId, ownerId);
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
    };
    let message: ChannelMessage | null;
    try {
      message = await this.gc.post(id, { authorKind: 'person', authorRef: viewer.name, authorName: viewer.name, authorId: pid, text, replyTo, issue: this.core.label(body.issue), project: this.core.label(body.project), milestone: this.core.label(body.milestone), mentions: inputs });
    } catch (err) {
      undo();
      return fail(400, (err as Error).message);
    }
    // Access ended between the check and the store (the person left): nothing was stored, so nothing is left delivered.
    if (!message) {
      undo();
      return noConversation();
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

  /** The author edits (`edit` is the request body) or deletes (null) their own message. The store decides who may and whether it is locked. */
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
    const found = messageId.length <= MAX_ID ? await this.find(id, who.personId, messageId) : null;
    if (!found) return refusal('not-found', null);
    if (found.authorKind === 'person' && found.authorId === who.personId && found.deletedAt === null && !lockedByDelivery(found.mentions)) {
      // A message that waits for another person's approval has a copy with them, which this channel does not change: it cannot be changed until they answer.
      const waiting = found.mentions.find((x) => x.state === 'approval');
      if (waiting) return fail(409, `This message is waiting for ${/^Waiting for (.+) to approve$/.exec(waiting.why ?? '')?.[1] ?? 'another person'} to approve, so it cannot be changed now.`, 'approval');
      if (edit !== null && !sameMentions(found.text, text)) return fail(422, 'To change who is mentioned, delete this message and send a new one.');
    }
    const by = { author: who.personId, now: this.core.host.now() };
    const out = edit !== null ? await this.gc.editMessage(id, messageId, { ...by, text }) : await this.gc.deleteMessage(id, messageId, by);
    if (!out.ok) return refusal(out.reason, out.reason === 'locked' ? found : null);
    this.core.onEvent({ kind: 'gch', what: edit !== null ? 'edited' : 'deleted', id, by: viewer.actor, messageId });
    this.core.signal('group');
    return { ok: true as const, message: messageView(out.message, viewer, await this.ownersOf([out.message])) };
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

  /** Whether a delivered mention of this agent is in the channel's messages since `since`, or its owner allowed a message in it that long ago. */
  private async calledInto(id: number, o: LiveOrchestrator, personId: number, since: number): Promise<boolean> {
    if ((this.called.get(`${id}|${o.sessionId}`) ?? 0) >= since) return true;
    let cursor: string | null = null;
    for (let i = 0; i < SEARCH_PAGES; i++) {
      const page: GroupChannelPage | null = await this.gc.page(id, personId, { before: cursor, limit: SEARCH_PAGE });
      if (!page) return false;
      const messages = page.items.flatMap((x) => (x.kind === 'message' ? [x.message] : []));
      // A mention in the agent's own message is its own word and calls no one in.
      const own = (m: ChannelMessage): boolean => m.authorKind === 'orchestrator' && m.authorRef === o.sessionId;
      if (messages.some((m) => m.deletedAt === null && !own(m) && m.createdAt >= since && m.mentions.some((x) => CALLED.has(x.state) && x.sessionId === o.sessionId))) return true;
      const oldest = page.items[0];
      if (!page.older || !oldest || stamp(oldest) < since) return false;
      cursor = page.older;
    }
    return false;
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
      if (!(await this.calledInto(id, o, who.personId, since))) return fail(403, NOT_CALLED);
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
      let used = 0;
      let keep = 0;
      for (let i = page.items.length - 1; i >= 0; i--) {
        const x = page.items[i] as GroupChannelItem;
        used += x.kind === 'message' ? x.message.text.length : 0;
        if (used > AGENT_READ_CHARS && keep > 0) break;
        keep++;
      }
      if (keep < page.items.length) page = (await inHour(before, keep)) ?? page;
      return { messages: page.items.flatMap((x) => (x.kind === 'message' ? [x.message] : [])), older: page.older };
    } catch (err) {
      return fail(400, (err as Error).message);
    }
  }

  /** An agent posts (its main loop, with its person's token): only into a channel it is in and was called into in the last hour, and the flags bind it. It does not call another agent in. */
  async agentPost(o: LiveOrchestrator, id: number, body: Record<string, unknown>): Promise<{ ok: true; message: ChannelMessage } | Fail> {
    const who = await this.agentGate(o, id);
    if ('status' in who) return who;
    const stopped = await this.stopWords(id, who.personId, 'post');
    if (stopped) return stopped;
    const limits = await this.core.limits();
    // The rate limit comes before the lookup below, so an agent that was not called in cannot make it as often as it likes.
    const checked = await this.core.screen(body.text, `agent:${o.sessionId}`, limits);
    if ('ok' in checked) return checked;
    if (!(await this.calledInto(id, o, who.personId, this.core.host.now() - HOUR_MS))) return fail(403, NOT_CALLED);
    const replyTo = typeof body.replyTo === 'string' && body.replyTo ? body.replyTo : null;
    if (replyTo && (replyTo.length > MAX_ID || !(await this.find(id, who.personId, replyTo)))) return fail(404, 'There is no such message to reply to in this channel.');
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
   * they are in; the members are told in the console and in `podium-reporter`, and the Admin log is written, before it is done. There is no clear.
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
    this.core.signal('group');
    return { ok: true as const, ...(await this.flagsOf(id, viewer.personId)) };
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
