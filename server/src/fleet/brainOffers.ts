// A memory offered to one member (#1405, SPEC 13.3, 13.7, 13.9, 13.11 and 13.13, DECISIONS 82). The console's one door; no tool offers, accepts, declines or returns an offer, and no search finds one. The rules, in one place:
// - only a person starts an offer, from the console, for one of their own personal memories that belongs to a project they are a member of, to another member of that project. A Global memory is not offered, and an offer
//   across projects is not made. The offer is bound to the version the sender picked, and holds a copy of its text for its life, which is read by its recipient alone: an Admin's read of it is refused, and so is the admin secret.
// - the recipient reads the whole text, then accepts (a new personal memory of theirs, with `source` the memory and the version, its author the sender and the recipient its approver), declines or ignores it. Nobody else is told
//   how an offer ended: the sender sees it waiting, or closed, and nothing else, and no line of the sender's own log says it was answered or lapsed.
// - the sender holds at most 20 that wait and takes one back until it is answered. It lapses after 30 days, and is voided when the recipient stops being a member of its project or when its memory is purged.
// - a recipient blocks a sender. An offer to someone who blocked the sender is accepted by the route and goes nowhere, so the block is not revealed.
// - the recipient is told when an offer arrives, in the console and in `podium-reporter`, in words that hold no memory text (the notices of #1404 are the pattern).
// Every refusal is a `Refused`, a `BrainError` or an `OfferError`; the route answers it with its code.
import { BrainError, type BrainContent, type BrainContentIn, type NewLogEntry, type TagCount } from '../storage/brainRows.js';
import { OFFERS_OPEN_MAX, OfferError, type Offer } from '../storage/brainOfferRows.js';
import type { Paged } from '../storage/rows.js';
import { MAX_PAGE_SIZE } from '../storage/rows.js';
import { Refused, checkContent, fieldsOf, invalid, isObject } from './brainMemoryRoutes.js';
import { noticeWords } from './projectNotices.js';
import type { Actor } from './brainRequests.js';
import type { PeerDeps } from './peerRoutes.js';

const BRAIN_OFF_WORDS = 'The brain is off: the Podium Admin has not turned it on.';
const alive = (m: { state: string }): boolean => m.state === 'active' || m.state === 'flagged';
const noOffer = (): Refused => new Refused(404, 'not-found', 'No such offer');
const noMemory = (): BrainError => new BrainError('not-found', 'No such memory');

/** One offer in the recipient's Inbox list: who, where and what it is, and never its text. */
export interface OfferSummary {
  id: string;
  from: { id: number; name: string };
  projectId: number;
  project: string;
  at: number;
  /** When it lapses, 30 days after it was made. */
  expiresAt: number;
  type: BrainContent['type'];
  name: string;
  description: string;
  tags: string[];
}

/** One offer opened by its recipient: the whole text, which another person wrote. */
export interface OfferDetail extends OfferSummary {
  body: string;
  resources: { name: string; description: string; content: string }[];
  /** The version of the sender's memory it is bound to. */
  versionId: string;
}

/** One offer in the sender's list. It says only whether it waits or is closed, never how it ended, and holds no text. `memoryName` is the name of the sender's own memory and `versionAt` the time of the version that was offered, both read from the memory and the same way whatever became of the offer: empty and null once the memory is purged. */
export interface SentOffer {
  id: string;
  memoryId: string;
  memoryName: string;
  versionAt: number | null;
  projectId: number;
  project: string;
  to: { id: number; name: string };
  at: number;
  expiresAt: number;
  state: 'waiting' | 'closed';
}

export interface MemberPick {
  id: number;
  name: string;
}

const toIn = (c: BrainContent): BrainContentIn => ({ ...c, tags: [...c.tags], resources: c.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) });

export class BrainOfferService {
  constructor(private readonly d: PeerDeps) {}

  private get fleet(): PeerDeps['fleet'] {
    return this.d.fleet;
  }
  private get store(): PeerDeps['fleet']['storage']['brainOffers'] {
    return this.fleet.storage.brainOffers;
  }
  private now(): number {
    return this.fleet.now();
  }

  /** Open consoles read their lists again (the stream's `brain` counter, which carries nothing else). */
  private changed(): void {
    void this.fleet.brainChanged([]).catch(() => undefined);
  }

  private brainOn(): void {
    if (!this.fleet.brain.adminOn()) throw new Refused(403, 'brain-off', BRAIN_OFF_WORDS);
  }

  private async projectName(id: number): Promise<string> {
    return (await this.fleet.storage.projects.get(id))?.name ?? '';
  }

  /** A line in the memory log, with no text. Personal: it shows in the log of `ownerId` only. */
  private async note(act: NewLogEntry['act'], a: Actor, memoryId: string | null, ownerId: number, projectId: number): Promise<void> {
    // The offer is made by the time the name is read, so a failed read leaves the line without it.
    const memoryName = memoryId === null ? '' : await this.fleet.memoryLog.detail(async () => (await this.fleet.brainFor(a.toucher).memoryLabel(memoryId, '')).name, '');
    this.fleet.memoryLog.note({ t: this.now(), act, memoryId, ownerId, projectId: null, personId: a.personId, agentId: null, agentName: null, sessionId: null, loaded: null, ...(memoryName === '' ? {} : { memoryName }) });
  }

  /** Offers to this person in a project they have left are voided first, so they are never read or accepted after that. */
  private async fresh(a: Actor): Promise<void> {
    const voided = await this.store.voidOutside(a.personId, a.reader.memberOf, this.now());
    // The notice of an offer that can no longer be opened goes with it (a purged memory's offers lose theirs with the memory, in the store).
    for (const id of voided) await this.fleet.projectNotices.withdraw(`offer:${id}`);
    if (voided.length > 0) this.changed();
  }

  /** An offer that waits for this person, with its text; or the refusal that says there is none. */
  private async waiting(a: Actor, id: string): Promise<Offer & { content: BrainContentIn }> {
    await this.fresh(a);
    const o = await this.store.getOffer(id);
    if (!o || o.recipientId !== a.personId || o.state !== 'open' || o.content === null || o.expiresAt <= this.now()) throw noOffer();
    return o as Offer & { content: BrainContentIn };
  }

  // ---- the sender -------------------------------------------------------------------------------------------------------

  /** The people an offer in a project can go to: its other members, by name. Only a member of the project may ask. */
  async members(a: Actor, projectId: number): Promise<{ project: { id: number; name: string }; members: MemberPick[] }> {
    if (!a.reader.memberOf.includes(projectId)) throw new Refused(403, 'not-a-member', 'You are not a member of this project.');
    const { projects, people } = this.fleet.storage;
    const seen = new Map<number, string>();
    for (const groupId of await projects.assignedGroupIds(projectId)) {
      for (let page = 1; ; page++) {
        const got = await people.membersOfGroup(groupId, { page, pageSize: MAX_PAGE_SIZE });
        for (const m of got.rows) if (m.revokedAt === null && m.id !== a.personId) seen.set(m.id, m.name);
        if (page * got.pageSize >= got.total) break;
      }
    }
    const members = [...seen].map(([id, name]) => ({ id, name })).sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.id - y.id));
    return { project: { id: projectId, name: await this.projectName(projectId) }, members };
  }

  /**
   * Offers one of the person's own personal memories at the version they picked. The body names the person (`to`) and the version (`version`), which must be the current one. A recipient who blocked the sender is answered as
   * any other is, and nothing reaches them. The text is checked as a save is: a secret pattern refuses it.
   */
  async offer(a: Actor, memoryId: string, body: unknown): Promise<SentOffer> {
    this.brainOn();
    if (!isObject(body)) throw invalid('the body names the person (to) and the version (version)');
    if (typeof body.to !== 'number' || !Number.isSafeInteger(body.to) || body.to < 1) throw invalid('to is the id of a member of the project');
    if (typeof body.version !== 'string' || body.version === '') throw invalid('version is the version of the memory you are offering');
    const brain = this.fleet.brainFor(a.toucher);
    const header = await brain.memoryHeader(memoryId);
    if (!header || header.kind !== 'personal' || header.ownerId !== a.personId || !alive(header)) throw noMemory();
    if (header.projectId === null) throw invalid('A Global memory cannot be offered, because it is about you. Move it to a project first.');
    if (!a.reader.memberOf.includes(header.projectId)) throw new Refused(403, 'not-a-member', 'You are not a member of this memory\'s project.');
    if (body.to === a.personId) throw invalid('An offer goes to another person');
    const to = await this.fleet.storage.people.getPerson(body.to);
    if (!to || to.revokedAt !== null || !(await this.fleet.storage.projects.memberOf(header.projectId, to.id))) throw new Refused(403, 'not-a-member', 'The person is not a member of this memory\'s project, so it cannot be offered to them.');
    if (header.versionId !== body.version) throw new Refused(409, 'version-mismatch', 'The memory changed after you picked its version. Open it again and offer the version you mean.');
    const view = await brain.memoryView(memoryId);
    if (!view?.current || view.versionId !== body.version) throw noMemory();
    const content = toIn(view.current.content);
    // The same checks a save makes: the limits and the secret patterns.
    checkContent(content, await brain.brainLimits());
    const blocked = await this.store.isBlocked(to.id, a.personId);
    const made = await this.store.createOffer({
      memoryId, versionId: view.versionId!, projectId: header.projectId, senderId: a.personId, senderName: a.name, recipientId: to.id, recipientName: to.name, content, ...(blocked ? { blocked: true } : {}),
    }, this.now());
    await this.note('offer', a, memoryId, a.personId, header.projectId);
    // The offer is stored by now and counts toward the limit, so a notice that cannot be sent is logged and never fails it: the sender is not told, and the recipient finds it in the Inbox.
    if (!blocked) {
      try {
        const project = await this.projectName(header.projectId);
        await this.fleet.projectNotices.tell([to.id], { ...noticeWords.offerNew(a.name, project, { label: 'Open the Inbox', page: 'offer', projectId: header.projectId, offerId: made.id }, `offer:${made.id}`), memoryId });
      } catch (err) {
        this.d.logger.warn('brain.offer_notice_failed', `podium: the notice of an offer could not be sent: ${err instanceof Error ? err.message : String(err)}`, { person_id: a.personId, to: to.id, project_id: header.projectId });
      }
    }
    this.changed();
    this.d.logger.info('brain.offer_made', `podium: ${a.name} offered a memory to ${to.name}`, { person_id: a.personId, to: to.id, project_id: header.projectId });
    return this.sentView(made, await this.projectName(header.projectId), { name: content.name, versionAt: view.current.t });
  }

  private sentView(o: Offer, project: string, label: { name: string; versionAt: number | null }): SentOffer {
    return {
      id: o.id, memoryId: o.memoryId, memoryName: label.name, versionAt: label.versionAt, projectId: o.projectId, project, to: { id: o.recipientId, name: o.recipientName }, at: o.createdAt, expiresAt: o.expiresAt,
      state: (o.state === 'open' || o.state === 'blocked') && o.expiresAt > this.now() ? 'waiting' : 'closed',
    };
  }

  /**
   * The name of the sender's own memory and the time of the version the offer is bound to, from the memory and never from the offer: the offer's copy is gone once it was answered and was never made for one a person blocked, so
   * what is read from it would show how the offer ended. A trashed memory keeps its name; a purged one has none, and so is shown by its project.
   */
  private async memoryLabel(a: Actor, memoryId: string, versionId: string): Promise<{ name: string; versionAt: number | null }> {
    // A name and a time only, not an open: a list of the sender's offers is not an open of each memory, so it writes no line of the log.
    const brain = this.fleet.brainFor(a.toucher);
    const header = await brain.memoryHeader(memoryId);
    return header && header.kind === 'personal' && header.ownerId === a.personId ? brain.memoryLabel(memoryId, versionId) : { name: '', versionAt: null };
  }

  /** What the person sent, newest first. How an offer ended is not in it: `closed` is an answer, a lapse or a purge, and Podium does not say which. */
  async sent(a: Actor, query: Record<string, unknown>): Promise<Paged<SentOffer> & { limit: number }> {
    const got = await this.store.sent(a.personId, { page: Number(query.page), pageSize: Number(query.pageSize) });
    const names = new Map<number, string>();
    const memories = new Map<string, { name: string; versionAt: number | null }>();
    const rows: SentOffer[] = [];
    for (const o of got.rows) {
      if (!names.has(o.projectId)) names.set(o.projectId, await this.projectName(o.projectId));
      const key = `${o.memoryId}/${o.versionId}`;
      if (!memories.has(key)) memories.set(key, await this.memoryLabel(a, o.memoryId, o.versionId));
      rows.push(this.sentView(o, names.get(o.projectId)!, memories.get(key)!));
    }
    return { ...got, rows, limit: OFFERS_OPEN_MAX };
  }

  /** The sender takes an offer back while it waits: it is gone for the recipient, and the notice of it with it. */
  async withdraw(a: Actor, id: string): Promise<void> {
    const o = await this.store.getOffer(id);
    if (!o || o.senderId !== a.personId) throw noOffer();
    // The state is checked and the offer removed in one store call, so an answer that lands between the two cannot be undone by this one.
    const out = await this.store.withdraw(id, a.personId);
    if (out === 'none') throw noOffer();
    if (out === 'closed') throw new OfferError('already-decided', 'This offer is closed, so it cannot be withdrawn');
    await this.fleet.projectNotices.withdraw(`offer:${id}`);
    await this.note('offer-withdraw', a, o.memoryId, a.personId, o.projectId);
    this.changed();
  }

  // ---- the recipient ----------------------------------------------------------------------------------------------------

  private async summaryOf(o: Offer, names: Map<number, string>): Promise<OfferSummary> {
    if (!names.has(o.projectId)) names.set(o.projectId, await this.projectName(o.projectId));
    const c = o.content;
    return {
      id: o.id, from: { id: o.senderId, name: o.senderName }, projectId: o.projectId, project: names.get(o.projectId)!, at: o.createdAt, expiresAt: o.expiresAt,
      type: c?.type ?? 'reference', name: c?.name ?? '', description: c?.description ?? '', tags: c?.tags ?? [],
    };
  }

  /** The tags the person's own memories and their projects' carry, with how many memories hold each: what the tag editor offers while an offer is edited before saving. Names and counts only, from a store method under the access rules. */
  async tags(a: Actor): Promise<TagCount[]> {
    return this.fleet.brainSearch.tags(a.reader);
  }

  /** The Inbox: the offers that wait for the person, newest first, with what each is and not its text. */
  async inbox(a: Actor, query: Record<string, unknown>): Promise<Paged<OfferSummary>> {
    await this.fresh(a);
    const got = await this.store.received(a.personId, this.now(), { page: Number(query.page), pageSize: Number(query.pageSize) });
    const names = new Map<number, string>();
    const rows: OfferSummary[] = [];
    for (const o of got.rows) rows.push(await this.summaryOf(o, names));
    return { ...got, rows };
  }

  /** One offer, whole: the text of another person, shown under a warning, to the person it was offered to and to no one else. */
  async detail(a: Actor, id: string): Promise<OfferDetail> {
    const o = await this.waiting(a, id);
    return { ...(await this.summaryOf(o, new Map())), body: o.content.body, resources: o.content.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })), versionId: o.versionId };
  }

  /**
   * Accepts an offer: a new personal memory of the person's, in the offer's project (or in another project they are a member of, or Global for a user or feedback memory, when the body's `project` says so), from the text of the offer (the description, tags and text may be changed first, with the same checks a save makes). Its `source` is the
   * sender's memory and the version, its author is the sender and its approver the person. The answer and the copy are one step: a copy that cannot be made leaves the offer waiting.
   */
  async accept(a: Actor, id: string, body: unknown): Promise<{ memory: { id: string; projectId: number | null; versionId: string } }> {
    this.brainOn();
    const o = await this.waiting(a, id);
    const given = isObject(body) ? body : {};
    const f = fieldsOf(given);
    const into = this.copyProject(a, o.projectId, given.project, o.content.type);
    if (f.type !== undefined || f.name !== undefined || f.resources !== undefined || f.links.length > 0) throw invalid('Only the description, the tags and the text can be changed before saving an offer');
    const content: BrainContentIn = { ...o.content, description: f.description ?? o.content.description, body: f.body ?? o.content.body, tags: f.tags ?? o.content.tags };
    const brain = this.fleet.brainFor(a.toucher);
    checkContent(content, await brain.brainLimits());
    const now = this.now();
    const made = await this.fleet.storage.tx(async () => {
      await this.store.decide(id, 'accepted', now);
      return brain.createMemory({
        kind: 'personal', ownerId: a.personId, projectId: into, content, author: { kind: 'person', id: String(o.senderId), name: o.senderName }, approvedBy: a.author, source: { memoryId: o.memoryId, versionId: o.versionId },
      }, now);
    });
    await this.fleet.projectNotices.withdraw(`offer:${id}`);
    await this.note('offer-accept', a, made.id, a.personId, o.projectId);
    this.changed();
    return { memory: { id: made.id, projectId: into, versionId: made.versionId! } };
  }

  /**
   * The project the copy is made in: the offer's own unless the person chose another (the body's `project`, an id of a project they are a member of, or null for Global, which only a user or feedback memory is, as a move of a memory is).
   */
  private copyProject(a: Actor, offered: number, chosen: unknown, type: string): number | null {
    if (chosen === undefined) return offered;
    if (chosen === null) {
      if (type !== 'user' && type !== 'feedback') throw invalid('A Global memory is of type user or feedback');
      return null;
    }
    if (typeof chosen !== 'number' || !Number.isSafeInteger(chosen) || chosen < 1) throw invalid('project is a project id, or null for Global');
    if (!a.reader.memberOf.includes(chosen)) throw new Refused(403, 'not-a-member', 'You are not a member of this project.');
    return chosen;
  }

  /** Declines an offer: it leaves the Inbox and nothing is saved. */
  async decline(a: Actor, id: string): Promise<void> {
    const o = await this.waiting(a, id);
    await this.store.decide(id, 'declined', this.now());
    await this.fleet.projectNotices.withdraw(`offer:${id}`);
    await this.note('offer-decline', a, null, a.personId, o.projectId);
    this.changed();
  }

  /** Blocks the sender of an offer: what they offered that waits is declined, and nothing they offer reaches the person again. The sender is not told. */
  async block(a: Actor, id: string): Promise<{ blocked: { personId: number; name: string } }> {
    const o = await this.waiting(a, id);
    const waiting: string[] = [];
    for (let page = 1; ; page++) {
      const got = await this.store.received(a.personId, this.now(), { page, pageSize: MAX_PAGE_SIZE });
      for (const r of got.rows) if (r.senderId === o.senderId) waiting.push(r.id);
      if (page * got.pageSize >= got.total) break;
    }
    await this.store.block(a.personId, o.senderId, o.senderName, this.now());
    for (const w of waiting) await this.fleet.projectNotices.withdraw(`offer:${w}`);
    await this.note('offer-block', a, null, a.personId, o.projectId);
    this.changed();
    return { blocked: { personId: o.senderId, name: o.senderName } };
  }

  /** The senders the person blocked, by name. */
  async blocks(a: Actor): Promise<{ personId: number; name: string; at: number }[]> {
    return (await this.store.blocks(a.personId)).map((b) => ({ personId: b.blockedId, name: b.blockedName, at: b.createdAt }));
  }

  /** Unblocks a sender. Offers they made while blocked went nowhere and stay there. */
  async unblock(a: Actor, personId: number): Promise<void> {
    if (!(await this.store.unblock(a.personId, personId))) throw new Refused(404, 'not-found', 'That person is not blocked');
    this.changed();
  }
}
