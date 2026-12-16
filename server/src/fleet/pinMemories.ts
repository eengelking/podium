// A pin makes a memory (#1515, SPEC 13.2, DECISIONS 82). Pinning a message in a place of the person's own makes their personal memory of it; in a conversation with other people, a personal memory its members read in
// the console; in a channel, the pinner picks a project, whose maintainers get a request to add it, or Just me. The memory carries the message's id as its source, and the pin holds it: it is not trashed, deleted or
// purged with its person until the pin goes. Only the pinner or an Admin unpins. The pinner chooses whether the memory stays; a pinner who does not maintain the project keeps the project memory and may ask its
// maintainers to remove it; an Admin's unpin removes only the pin. A pin whose chat is removed, and a request that ends without a memory, release the pin and tell the pinner.
//
// The memory's text is the message's, read through the place's own store; nothing here answers a message's text to anyone. Every change to a memory goes through the audited store, so the memory log has who and when.
import { BrainError, type BrainActor, type DecidedRequest } from '../storage/brainRows.js';
import type { ChatPin, ChatPinLink, ChatPinTell } from '../storage/types.js';
import { CODE_STATUS } from './brainCall.js';
import { Refused, isObject } from './brainMemoryRoutes.js';
import { BrainRequests, consoleActorOf, type Actor } from './brainRequests.js';
import type { PinMemoryHooks, PinMessage, PinPlace, UnpinOutcome } from './chatPins.js';
import { conversationOfThread } from './chatConversations.js';
import { GROUP, channelOfThread, fail, groupChannelOfThread, noConversation, publicThread, type ChatScope, type ChatViewer, type Fail } from './chatTypes.js';
import type { PeerDeps } from './peerRoutes.js';
import { secretPatternNames } from './secretPatterns.js';

/** A memory's name is the message's first line, cut; its description the start of the text (the maintainer's decision on #1515). */
const NAME_MAX = 120;
const DESCRIPTION_MAX = 300;
/** The releases one housekeeping run settles. The rest wait for the next. */
const RELEASE_BATCH = 100;
const SERVER: { id: null; name: string } = { id: null, name: 'Podium' };
/** The Admins told of an assignment are read this many to a page, at most this many pages (2,000 people). */
const ADMIN_PAGE = 100;
const ADMIN_PAGES = 20;
/** The Assign dialog's search: at most this many people a search answers, and the longest search it reads. */
const RECIPIENT_PAGE = 20;
const RECIPIENT_QUERY_MAX = 100;
const CHOICES = ['keep', 'delete', 'ask'] as const;
type Choice = (typeof CHOICES)[number];

/** What the unpin dialog is shown (#1515): what the pin holds, and for the pinner the counts of what the memory holds besides its text. Never any text. */
export interface PinMemoryInfo {
  holds: 'personal' | 'project' | 'request' | 'nothing';
  /** The project of a project memory or a request, by name. */
  project: string | null;
  /** Whether the viewer maintains that project, so Delete removes the project memory rather than asking. */
  maintainer: boolean;
  /** The memory is read by the members of the conversation (a personal memory pinned with other people). */
  shared: boolean;
  /** Only the pinner is shown these; an Admin who is not the pinner removes only the pin. */
  counts: { versions: number; resources: number; links: number; references: number } | null;
  /** Whether the memory holds anything besides its first version's text: when it holds nothing, an unpin is immediate and the memory goes to the trash. */
  related: boolean;
  /** Who placed the pin, by id and the name shown when they did: the dialog names them, and says whether it is the viewer's own. */
  pinnedBy: { id: number | null; name: string };
}

/** A person who left with pins standing (#1515): deleted, or no longer able to read a conversation they pinned in. Counts only. */
export interface DepartedPinner {
  personId: number;
  name: string;
  why: 'deleted' | 'left';
  pins: number;
  memories: number;
  /** The places the pins are in that the Admin asking reads, by name (#1647: where a pin is, is content); `elsewhere` counts the others. */
  places: PinPlaceName[];
  elsewhere: number;
}

/** A place pins are in, by its name and kind (#1515). */
export interface PinPlaceName {
  name: string;
  kind: 'public' | 'group' | 'conversation';
}

/** A person a departed person's pins may go to (#1515): by id and name, and whether they read every conversation the pins are in. */
export interface PinRecipient {
  id: number;
  name: string;
  canRead: boolean;
  /** The places of the pins this person cannot read, by name, among those the Admin asking reads; `cannotElsewhere` counts the others. */
  cannot: string[];
  cannotElsewhere: number;
}

/** The text of a message as a memory: the first line as its name, the start as its description, the whole as its body. */
export function memoryText(text: string): { name: string; description: string; body: string } {
  const body = text.trim();
  const first = body.split('\n').find((l) => l.trim() !== '')?.trim() ?? body;
  return { name: first.slice(0, NAME_MAX), description: body.replace(/\s+/g, ' ').slice(0, DESCRIPTION_MAX), body };
}

/** A refusal of the brain or of a request, as Chat answers it. Anything else is the server's own failure. */
function asFail(err: unknown): Fail {
  if (err instanceof Refused) return fail(err.status, err.message, err.code);
  if (err instanceof BrainError) return fail(CODE_STATUS[err.code], err.message, err.code);
  throw err;
}

/**
 * The settling of an unpin runs after the pin is gone, so a refusal then (a memory that moved on, a request the maintainers refuse) cannot undo the unpin or fail it: the memory stays as it is, which is `pin-only`.
 * Anything that is not a refusal is the server's own failure.
 */
function refusalKept(fn: () => Promise<UnpinOutcome>): () => Promise<UnpinOutcome> {
  return async () => {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof Refused || err instanceof BrainError) return 'pin-only';
      throw err;
    }
  };
}

export class PinMemories implements PinMemoryHooks {
  constructor(private readonly d: PeerDeps) {}

  private get fleet(): PeerDeps['fleet'] {
    return this.d.fleet;
  }
  private get pins() {
    return this.fleet.chat.pins.records;
  }
  private requests(): BrainRequests {
    return new BrainRequests(this.d);
  }

  /** The signed-in person as the requests and the memory log name them. */
  private async actor(viewer: ChatViewer, personId: number): Promise<Actor> {
    const mine = await this.fleet.storage.projects.projectsOf(personId);
    return consoleActorOf({
      id: personId, name: viewer.name, viewer,
      reader: { personId, projectId: null, memberOf: mine.map((p) => p.id), console: true, maintainerOf: mine.filter((p) => p.maintainer).map((p) => p.id) },
      author: { kind: 'person', id: String(personId), name: viewer.name },
    });
  }

  /** The project of the pinner's own session that wrote the message, and none for a message a person wrote or another person's agent (the maintainer's decision on #1515: otherwise a Global memory). */
  private async sessionProject(personId: number, session: string | null): Promise<number | null> {
    if (session === null) return null;
    const row = await this.fleet.db.getSession(session);
    if (!row || row.owner_id !== personId) return null;
    return (await this.fleet.storage.projects.projectOfSession(session))?.projectId ?? null;
  }

  async made(viewer: ChatViewer, place: PinPlace<unknown>, messageId: string, message: PinMessage, body: unknown): Promise<{ link: ChatPinLink; undo: () => Promise<void> } | Fail> {
    const personId = viewer.personId!;
    const words = memoryText(message.text);
    if (words.body === '') return fail(409, 'This message has no text to keep as a memory, so it cannot be pinned.', 'empty');
    // A secret is never made a memory: nothing is pinned, and the person is told which kind it looks like, never the text.
    const secrets = secretPatternNames(message.text);
    if (secrets.length > 0) return fail(422, `Nothing was pinned: the message looks like it holds a secret (${secrets.join(', ')}). Pinning makes it a memory, so remove the secret first.`, 'secret-found');
    const now = this.fleet.now();
    const choice = isObject(body) ? body.memory : undefined;
    try {
      if (place.kind === 'channel') {
        if (choice === undefined || choice === null) return fail(400, 'Choose a project first, or Just me.', 'choose-project');
        if (choice !== 'me') {
          if (typeof choice !== 'number' || !Number.isSafeInteger(choice) || choice < 1) return fail(400, 'memory is a project id, or "me" for Just me.', 'choose-project');
          const a = await this.actor(viewer, personId);
          // A maintainer's pin makes the project memory at once, as their own change would; anyone else's is a request.
          if ((a.reader.maintainerOf ?? []).includes(choice)) return await this.madeAsMaintainer(a, choice, place.thread, messageId, words, now);
          const sent = await this.requests().submit(a, choice, { action: 'add', type: 'reference', ...words });
          return { link: { memoryId: null, requestId: sent.request.id, shared: false }, undo: async () => void (await this.requests().withdraw(a, sent.request.id)) };
        }
      }
      const projectId = await this.sessionProject(personId, message.authorSession);
      const shareThread = place.kind === 'shared' ? place.thread : null;
      const author: BrainActor = { kind: 'person', id: String(personId), name: viewer.name };
      const brain = this.fleet.brainFor({ personId });
      const view = await brain.createMemory({
        kind: 'personal', ownerId: personId, projectId, content: { type: projectId === null ? 'user' : 'reference', ...words, tags: [], resources: [] }, author,
        chat: { messageId, thread: place.thread, at: now, shareThread },
      }, now);
      return {
        link: { memoryId: view.id, requestId: null, shared: shareThread !== null },
        undo: async () => {
          await brain.unpinMemory(view.id, messageId, now);
          await brain.trashMemory(view.id, author, now);
        },
      };
    } catch (err) {
      return asFail(err);
    }
  }

  /** A maintainer's channel pin: the project memory is made now, and the pin holds it. Undone by removing it again. */
  private async madeAsMaintainer(a: Actor, projectId: number, thread: string, messageId: string, words: ReturnType<typeof memoryText>, now: number): Promise<{ link: ChatPinLink; undo: () => Promise<void> }> {
    const made = await this.requests().apply(a, projectId, { action: 'add', type: 'reference', ...words });
    const memoryId = made.memoryId!;
    const brain = this.fleet.brainFor(a.toucher);
    await brain.attachPin(memoryId, { messageId, thread, at: now }, now);
    return {
      link: { memoryId, requestId: null, shared: false },
      undo: async () => {
        await brain.unpinMemory(memoryId, messageId, now);
        await this.requests().apply(a, projectId, { action: 'remove', memoryId, version: made.version });
      },
    };
  }

  async unpinning(viewer: ChatViewer, pin: ChatPin, own: boolean, body: unknown): Promise<{ done: () => Promise<UnpinOutcome> } | Fail> {
    const personId = viewer.personId!;
    const raw = isObject(body) ? body.memory : undefined;
    if (raw !== undefined && !(CHOICES as readonly unknown[]).includes(raw)) return fail(400, 'memory is keep, delete or ask.', 'bad-choice');
    const choice = raw as Choice | undefined;
    const brain = this.fleet.brainFor({ personId });
    const now = this.fleet.now();
    try {
      // An Admin's unpin of another person's pin removes only the pin: the memory stays, and a request stays open for its maintainers.
      if (!own) {
        if (pin.memoryId !== null) await brain.unpinMemory(pin.memoryId, pin.messageId, now);
        return { done: async () => 'pin-only' };
      }
      if (pin.requestId !== null) {
        const a = await this.actor(viewer, personId);
        return {
          done: async () => {
            try {
              await this.requests().withdraw(a, pin.requestId!);
              return 'withdrawn';
            } catch (err) {
              // Decided already, by another hand: the pin goes and the decision stands.
              if (err instanceof Refused || err instanceof BrainError) return 'pin-only';
              throw err;
            }
          },
        };
      }
      const header = pin.memoryId === null ? undefined : await brain.memoryHeader(pin.memoryId);
      if (!header || header.state === 'deleted') return { done: async () => 'pin-only' };
      const author: BrainActor = { kind: 'person', id: String(personId), name: viewer.name };
      if (header.kind === 'personal') {
        if (choice === 'ask') return fail(400, 'A personal memory is yours: keep it or delete it.', 'bad-choice');
        let deleting = choice === 'delete';
        if (choice === undefined) {
          const counts = await brain.relatedCounts(header.id);
          if (counts && related(counts)) return fail(409, 'This memory holds more than the message. Choose whether to keep it.', 'choose-memory');
          deleting = true;
        }
        await brain.unpinMemory(header.id, pin.messageId, now);
        return {
          done: refusalKept(async () => {
            if (!deleting) return 'kept';
            await brain.trashMemory(header.id, author, now);
            return 'deleted';
          }),
        };
      }
      const a = await this.actor(viewer, personId);
      const projectId = header.projectId!;
      const maintains = (a.reader.maintainerOf ?? []).includes(projectId);
      if (choice === 'delete' && !maintains) return fail(403, 'Only a maintainer of this project deletes its memories. Ask the maintainers to remove it instead.', 'not-a-maintainer');
      await brain.unpinMemory(header.id, pin.messageId, now);
      return {
        done: refusalKept(async () => {
          if (choice === 'delete') {
            await this.requests().apply(a, projectId, { action: 'remove', memoryId: header.id, version: header.versionId });
            return 'deleted';
          }
          if (choice === 'ask') {
            await this.requests().submit(a, projectId, { action: 'remove', memoryId: header.id, version: header.versionId, reason: 'The pin that made it was removed.' });
            return 'asked';
          }
          return 'kept';
        }),
      };
    } catch (err) {
      return asFail(err);
    }
  }

  /** What the unpin dialog is shown for a pin: what it holds, and for the pinner the counts. Only the pinner and an Admin are answered; anyone else finds no pin. */
  async info(viewer: ChatViewer, messageId: string): Promise<PinMemoryInfo | Fail> {
    if (viewer.personId === null) return fail(403, 'The admin secret has no pins of its own. Sign in with your own name and token.', 'needs-person');
    const pin = messageId.length <= 64 ? await this.pins.get(messageId) : null;
    const own = pin?.pinnedById === viewer.personId;
    const notPinned = fail(404, 'This message is not pinned here.', 'not-pinned');
    if (!pin || (!own && !viewer.admin)) return notPinned;
    // What a pin holds is content (#1647): an Admin who is not its pinner is answered only as a member of its conversation, or inside a live read of it that told its people and is noted again. Anyone else is
    // told nothing, not even that it is pinned.
    if (!own && (await this.adminRead(viewer, pin.thread))) return notPinned;
    const brain = this.fleet.brainFor({ personId: viewer.personId });
    const none: PinMemoryInfo = { holds: 'nothing', project: null, maintainer: false, shared: false, counts: null, related: false, pinnedBy: { id: pin.pinnedById, name: pin.pinnedByName } };
    const mine = await this.fleet.storage.projects.projectsOf(viewer.personId);
    const projectName = async (id: number | null): Promise<string | null> => (id === null ? null : ((await this.fleet.storage.projects.get(id))?.name ?? null));
    if (pin.requestId !== null) {
      const r = await brain.getRequest(pin.requestId);
      return r ? { ...none, holds: 'request', project: await projectName(r.projectId), maintainer: mine.some((p) => p.id === r.projectId && p.maintainer) } : none;
    }
    const header = pin.memoryId === null ? undefined : await brain.memoryHeader(pin.memoryId);
    if (!header || header.state === 'deleted') return none;
    const counts = own ? ((await brain.relatedCounts(header.id)) ?? null) : null;
    return {
      ...none, holds: header.kind === 'project' ? 'project' : 'personal', project: await projectName(header.projectId), maintainer: mine.some((p) => p.id === header.projectId && p.maintainer),
      shared: header.shareThread !== null, counts, related: counts !== null && related(counts),
    };
  }

  /**
   * An Admin's read of a pin by its thread alone (#1647): nothing to check in General or a public channel, which every signed-in person reads; elsewhere the place as its audience builds it for this viewer,
   * then the pins' own Admin gate (a member passes; anyone else needs a live read, which is noted again). A refusal when the place is gone or not this Admin's to read.
   */
  private async adminRead(viewer: ChatViewer, thread: string): Promise<Fail | null> {
    if (thread === publicThread || channelOfThread(thread) !== null) return null;
    const place = await this.placeOf(viewer, thread);
    return 'status' in place ? place : this.fleet.chat.pins.adminGate(viewer, place);
  }

  /** The place of a thread, as each audience's pin routes build it for this viewer; a refusal for a thread no audience knows. */
  private async placeOf(viewer: ChatViewer, thread: string): Promise<PinPlace<unknown> | Fail> {
    const chat = this.fleet.chat;
    const gch = groupChannelOfThread(thread);
    if (gch !== null) return chat.groupChannels.pinPlace(viewer, gch);
    const convo = conversationOfThread(thread);
    if (convo !== null) return chat.conversations.pinPlace(viewer, convo);
    if (thread.startsWith(`${GROUP}:`)) {
      const owner = await this.d.people?.getPerson(Number(thread.slice(GROUP.length + 1)));
      return owner ? chat.channels.pinPlace(viewer, GROUP, { id: owner.id, name: owner.name }) : noConversation();
    }
    if (thread.startsWith('dm:')) {
      const [a = '', b = ''] = thread.slice('dm:'.length).split('|');
      return chat.direct.pinPlace(viewer, a, b);
    }
    return noConversation();
  }

  /**
   * The project each pin names on its chip (#1515, the accepted board's "garden-api memory" and "Waiting for garden-api"): a project memory's, or the request's it waits on, by the shown name. A project's name
   * is not private content (13.3), so everyone who reads the conversation may see it. A personal memory names none. Each project is read once per call.
   */
  async projectsOf(pins: readonly ChatPin[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const brain = this.fleet.brainFor({ personId: null });
    const names = new Map<number, string | null>();
    const nameOf = async (id: number): Promise<string | null> => {
      if (!names.has(id)) names.set(id, (await this.fleet.storage.projects.get(id))?.name ?? null);
      return names.get(id) ?? null;
    };
    for (const p of pins) {
      let projectId: number | null = null;
      if (p.requestId !== null) projectId = (await brain.getRequest(p.requestId))?.projectId ?? null;
      else if (p.memoryId !== null) {
        const header = await brain.memoryHeader(p.memoryId);
        if (header?.kind === 'project') projectId = header.projectId;
      }
      const name = projectId === null ? null : await nameOf(projectId);
      if (name !== null) out.set(p.messageId, name);
    }
    return out;
  }

  /**
   * A request a pin waits on ended (#1515): approved, the memory it made is held by the pin from now on; rejected, out of date or withdrawn by its maintainers' hand, the pin is released and the pinner told (the
   * reason is in the request's own outcome notice). Nothing for a request no pin waits on.
   */
  async requestEnded(r: DecidedRequest): Promise<void> {
    // Called after the decision is committed: a failure here cannot undo it, so it is logged, and the caller goes on to tell the requester.
    try {
      await this.settleRequest(r);
    } catch (err) {
      this.d.logger.error('chat.pin_request_end_failed', `podium: the pin waiting on a decided request could not be settled: ${(err as Error).message}`, { reason: (err as Error).message });
    }
  }

  private async settleRequest(r: DecidedRequest): Promise<void> {
    const pin = await this.pins.byRequest(r.id);
    if (!pin) return;
    const now = this.fleet.now();
    if (r.state === 'approved' && r.applied) {
      await this.fleet.brainFor({ personId: null }).attachPin(r.applied.id, { messageId: pin.messageId, thread: pin.thread, at: pin.pinnedAt }, now);
      await this.pins.link(pin.messageId, { memoryId: r.applied.id, requestId: null });
      this.fleet.chat.pins.signal(scopeOfThread(pin.thread));
      return;
    }
    if (r.state === 'open') return;
    await this.pins.unpin(pin.messageId, undefined, now);
    if (pin.pinnedById !== null && r.state !== 'withdrawn') await this.tell({ kind: 'request-ended', thread: pin.thread, messageId: pin.messageId, by: SERVER, byAdmin: false, personIds: [pin.pinnedById], at: now });
    this.fleet.chat.pins.signal(scopeOfThread(pin.thread));
  }

  /** Housekeeping (#1515): the pins whose chat went are released, a batch at a time. The memory stays, marked "chat removed"; the pinner is told. */
  async drainReleases(): Promise<number> {
    const rows = await this.pins.releases(RELEASE_BATCH);
    if (rows.length === 0) return 0;
    const now = this.fleet.now();
    const brain = this.fleet.brainFor({ personId: null });
    for (const r of rows) {
      if (r.memoryId !== null) {
        try {
          await brain.releaseChatSource(r.memoryId, now);
        } catch (err) {
          // A memory purged since (a secret) has nothing to mark.
          if (!(err instanceof BrainError && err.code === 'not-found')) throw err;
        }
      }
      if (r.pinnedById !== null) await this.tell({ kind: 'released', thread: r.thread, messageId: r.messageId, by: SERVER, byAdmin: false, personIds: [r.pinnedById], at: now });
      // Cleared as soon as it is done, so a failure later in the batch does not tell this pinner a second time.
      await this.pins.clearReleases([r.messageId]);
    }
    return rows.length;
  }

  /** The people who left with pins standing: deleted, or no longer able to read a conversation or group channel they pinned in. Counts only, for Admin > People. */
  async departed(admin?: ChatViewer): Promise<DepartedPinner[]> {
    const out: DepartedPinner[] = [];
    // The admin secret reads no conversation of its own, so it is told how many places, and none by name.
    const adminId = admin?.personId ?? null;
    const reads = new Set(adminId === null ? [] : await this.fleet.chat.readableThreads(adminId));
    for (const p of await this.pins.pinners()) {
      const person = await this.d.people?.getPerson(p.personId);
      const held = await this.pins.heldBy(p.personId);
      const gone = person ? await this.unreadable(p.personId, held) : held;
      if (gone.length === 0) continue;
      const where = await this.placesSeen(gone, reads, adminId ?? 0);
      out.push({ personId: p.personId, name: person?.name ?? p.name, why: person ? 'left' : 'deleted', pins: gone.length, memories: gone.filter((x) => x.memoryId !== null).length, ...where });
    }
    return out;
  }

  /** A departed person and the pins of theirs that an Admin may give away: all of a deleted person's, and those a person who is still here can no longer read. Null when they have none. */
  private async goneOf(fromId: number): Promise<{ from: DepartedPinner; gone: ChatPin[] } | null> {
    const from = (await this.departed()).find((p) => p.personId === fromId);
    if (!from) return null;
    const held = await this.pins.heldBy(fromId);
    return { from, gone: from.why === 'deleted' ? held : await this.unreadable(fromId, held) };
  }

  /** The other people in the Administrators group whose access stands, by id: those told of an assignment besides the person given the pins. Read a page at a time, as Admin > People lists them. */
  private async otherAdmins(except: number): Promise<number[]> {
    const out: number[] = [];
    const people = this.d.people;
    if (!people) return out;
    for (let page = 1; page <= ADMIN_PAGES; page++) {
      const got = await people.list({ page, pageSize: ADMIN_PAGE });
      for (const p of got.rows) if (p.revokedAt === null && p.inAdministrators && p.id !== except) out.push(p.id);
      if (got.rows.length < ADMIN_PAGE) break;
    }
    return out;
  }

  /**
   * Admin > People, the Assign dialog: the people whose names match `q` that a departed person's pins may go to, searched over everyone and not only the page in view. Each says whether they read every
   * conversation the pins are in; one who does not is listed, off, with the reason (the board's A21). Names only, never any text. Revoked people and the departed person are left out.
   */
  async recipients(admin: ChatViewer, fromId: number, q: string): Promise<{ people: PinRecipient[]; total: number } | Fail> {
    if (admin.personId === null || !admin.admin) return fail(403, 'Only an Admin sees who may take the pins of a person who left.', 'not-admin');
    const found = await this.goneOf(fromId);
    if (!found) return fail(404, 'This person has no pins left to give.', 'not-found');
    const people = this.d.people;
    if (!people) return { people: [], total: 0 };
    const got = await people.list({ q: q.trim().slice(0, RECIPIENT_QUERY_MAX), page: 1, pageSize: RECIPIENT_PAGE, sort: 'name', dir: 'asc' });
    const reads = new Set(await this.fleet.chat.readableThreads(admin.personId));
    const out: PinRecipient[] = [];
    for (const p of got.rows) {
      if (p.id === fromId || p.revokedAt !== null) continue;
      const shut = await this.unreadable(p.id, found.gone);
      const seen = await this.placesSeen(shut, reads, admin.personId);
      out.push({ id: p.id, name: p.name, canRead: shut.length === 0, cannot: seen.places.map((x) => x.name), cannotElsewhere: seen.elsewhere });
    }
    return { people: out, total: got.total };
  }

  /** The places of these pins, once each: by name those the Admin reads, and how many others (#1647: an Admin is not told where a pin is in a conversation they do not read). */
  private async placesSeen(pins: readonly ChatPin[], reads: ReadonlySet<string>, adminId: number): Promise<{ places: PinPlaceName[]; elsewhere: number }> {
    const threads = [...new Set(pins.map((p) => p.thread))];
    const seen = threads.filter((t) => reads.has(t));
    return { places: await Promise.all(seen.map((t) => this.fleet.chat.pinPlaceName(t, adminId))), elsewhere: threads.length - seen.length };
  }

  /** The pins of these that the person can no longer read: those of a conversation or a group channel they are not in now. A public channel is everyone's, and My group and a Direct Message are their own. */
  private async unreadable(personId: number, held: ChatPin[]): Promise<ChatPin[]> {
    const can = new Set(await this.fleet.chat.readableThreads(personId));
    return held.filter((p) => (p.thread.startsWith('convo:') || p.thread.startsWith('gch:')) && !can.has(p.thread));
  }

  /**
   * An Admin gives a departed person's pins to another person (#1515): each pin, and each personal memory a pin holds, becomes theirs; a project memory stays the project's. The person given them is told in the console,
   * and the Admin log has who, whose, to whom and how many, never any text. Resolves with how many pins moved.
   */
  async assign(admin: ChatViewer, fromId: number, toId: number): Promise<{ pins: number; memories: number } | Fail> {
    if (admin.personId === null || !admin.admin) return fail(403, 'Only an Admin signed in with their own name gives a person\'s pins to another.', 'not-admin');
    const to = await this.d.people?.getPerson(toId);
    if (!to) return fail(404, 'There is no such person to give the pins to.', 'not-found');
    if (to.revokedAt !== null) return fail(409, `${to.name}'s access is revoked, so they cannot take the pins. Choose someone else.`, 'revoked');
    const found = await this.goneOf(fromId);
    if (!found) return fail(404, 'This person has no pins left to give.', 'not-found');
    const { from, gone } = found;
    // A pin goes only to someone who reads where it is (the board's A21): a pin they could not read would lock a message they never see.
    if ((await this.unreadable(toId, gone)).length > 0) return fail(409, `${to.name} cannot read every conversation these pins are in. Choose someone who can.`, 'cannot-read');
    const now = this.fleet.now();
    const brain = this.fleet.brainFor({ personId: admin.personId });
    let memories = 0;
    for (const p of gone) {
      if (p.memoryId === null) continue;
      const header = await brain.memoryHeader(p.memoryId);
      if (header?.kind !== 'personal' || header.state === 'deleted') continue;
      await brain.assignMemory(p.memoryId, toId, now);
      memories++;
    }
    const n = await this.pins.reassign(gone.map((p) => p.messageId), { id: toId, name: to.name });
    // Every Admin and the person given the pins are told (the board's D33): in the lower-right notice, and in podium-reporter from the record, for the person only and never the model. No text.
    const admins = await this.otherAdmins(admin.personId);
    const told = [toId, ...admins.filter((id) => id !== toId)];
    if (gone[0]) await this.tell({ kind: 'assigned', thread: gone[0].thread, messageId: gone[0].messageId, by: { id: admin.personId, name: admin.name }, byAdmin: true, personIds: told, at: now });
    const pinsWords = `${n} pin${n === 1 ? '' : 's'}`;
    const who = { name: admin.actor, id: admin.personId };
    await this.fleet.chat.adminReads.stopRecorded(who, toId, 'pins_assigned', `gave you ${pinsWords} of ${from.name}, who left, and their memories. They are in My memories`);
    for (const id of admins) if (id !== toId) await this.fleet.chat.adminReads.stopRecorded(who, id, 'pins_assigned', `gave ${pinsWords} of ${from.name}, who left, and their memories to ${to.name}`);
    try {
      await this.fleet.storage.people.log('pins_assigned', `${admin.actor} gave ${n} pin${n === 1 ? '' : 's'} and ${memories} memor${memories === 1 ? 'y' : 'ies'} of ${from.name} to ${to.name}`, 'podium', now, admin.actor);
    } catch (err) {
      this.d.logger.error('chat.pins_assign_not_logged', `podium: an Admin's assignment of pins could not be put in the Admin log: ${(err as Error).message}`, { reason: (err as Error).message });
    }
    return { pins: n, memories };
  }

  private async tell(t: ChatPinTell): Promise<void> {
    await this.pins.tell(t);
    this.fleet.chat.pins.signal(scopeOfThread(t.thread));
  }
}

/** The Chat signal scope of a thread: the public channels, the groups and group channels, and the conversations. */
function scopeOfThread(thread: string): ChatScope {
  if (thread.startsWith('public')) return 'public';
  return thread.startsWith('group:') || thread.startsWith('gch:') ? 'group' : 'dm';
}

/** Whether a memory holds anything besides its first version's text: more versions, a resource, a link or a reference. */
function related(c: { versions: number; resources: number; links: number; references: number }): boolean {
  return c.versions > 1 || c.resources > 0 || c.links > 0 || c.references > 0;
}
