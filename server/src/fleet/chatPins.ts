// The pins of Chat (#1036): pinning and unpinning a message, the Pinned list and its strip, and the notices of a pin removed, for every audience. This file reads no audience's store: each audience's own
// service works out the place (`PinPlace`), which says whether the viewer may read it, finds a message by id through its own store and builds its own views, so a pin never reads a message of another
// audience and no route answers the text of two (#1034). The pin store holds ids, names and times, never a message's text.
//
// Who may: anyone who reads a conversation as one of its people may pin in it (a group channel's current members, a conversation's members, a public channel's every signed-in person). The pinner and an
// Admin may unpin. An Admin who is not one of its people unpins only inside a live Admin read of it, the read that already tells its people (#1490), and never pins. The admin secret names no person, so it
// neither pins nor unpins. Every change raises the `chat` signal of the place's scope, with no text, so open panels follow it live.
import type { DecidedRequest } from '../storage/brainRows.js';
import type { ChatPin, ChatPinLink, ChatPinNotice, ChatPinNoticeInput, ChatPinsApi } from '../storage/types.js';
import type { AdminReads, ReadSubject } from './chatAdminReads.js';
import type { ChatCore } from './chatCore.js';
import { replyNotPinnable } from './chatThreads.js';
import { fail, noConversation, type ChatScope, type ChatViewer, type Fail } from './chatTypes.js';

/** The longest id a pin route may name; a message id is far shorter. */
const MAX_ID = 64;
/** How long a notice of a pin removed is shown and kept: it is read back this far, and the hourly housekeeping removes the older ones. */
export const PIN_NOTICE_KEEP_MS = 7 * 86_400_000;
/** The Rows per page choices of the Pinned list, and the default. */
export const PIN_PAGE_SIZES: readonly number[] = [25, 50, 100];
export const PIN_PAGE_DEFAULT = 50;
/** The strip at the top of a conversation: its newest pins, 3 unless asked otherwise, at most 100. */
export const PIN_STRIP_DEFAULT = 3;
export const PIN_STRIP_MAX = 100;

const SECRET_WORDS = 'The admin secret has no pins of its own. Sign in with your own name and token.';
const NOT_READING = 'An Admin who is not in this conversation works on its pins only while reading it. Open the conversation first: its people are told.';

/** What a pin holds (#1515): a memory of the pinner's, one shared with the members of a conversation, a request that waits on a project's maintainers, or nothing (a pin made before #1515). Never the memory itself. */
type PinMemoryState = 'memory' | 'shared' | 'request' | null;
const memoryStateOf = (p: ChatPin): PinMemoryState => (p.requestId !== null ? 'request' : p.memoryId === null ? null : p.shared ? 'shared' : 'memory');

/** A pinned message as a message's view carries it: who pinned it, by id and the name shown at the time, when, and what the pin holds. Never any text. */
export interface PinMark {
  byId: number | null;
  byName: string;
  at: number;
  memory: PinMemoryState;
  /** The project of a project memory or of the request the pin waits on, by its shown name, which is not private content (13.3); null otherwise. */
  project: string | null;
  /** For a shared memory, how many people are in the conversation now and read it (the board's "Shared memory, 2 people"); null otherwise. Everyone who sees the mark reads the conversation. */
  people: number | null;
}

/** One row of the Pinned list or the strip: the pin and the message as the audience's own read shows it, or null when the message is no longer there. */
export interface PinItem<V> {
  messageId: string;
  pinnedBy: { id: number | null; name: string };
  pinnedAt: number;
  memory: PinMemoryState;
  project: string | null;
  people: number | null;
  message: V | null;
}

/**
 * Where a pin is, as an audience's service hands it over: its thread (the read-state key), the scope its signal goes to, its words for a notice, and whether the viewer reads it as one of its people
 * (`member`) or as an Admin who is not (`admin`). `shared` says that everyone who reads it is told when a pin is removed (a channel, a conversation); a place of one person's own (My group, a Direct
 * Message) tells no one when its pinner unpins. `message` and `views` read through the audience's own store.
 */
export interface PinPlace<V> {
  thread: string;
  scope: ChatScope;
  /** The place as a person told of it reads it after "in": `General`, `the channel ops`, `your Podium group`. Names only. */
  where: string;
  reader: 'member' | 'admin';
  shared: boolean;
  /** Whom an Admin's read of it tells; null when there is no one (a public channel, or a place that is gone). */
  subject: () => Promise<ReadSubject | null>;
  /**
   * Whose memory a pin here makes (#1515): `own` for a place of the person's own (My group, a Direct Message between their own agents, a conversation of them and their own agents), a personal memory; `shared` for a
   * conversation with another person or another person's agent, a personal memory its members read; `channel` for General, a public channel or a group channel, where the pinner picks a project or Just me.
   */
  kind: 'own' | 'shared' | 'channel';
  /** The message by id in this place: whether it is a tombstone, its text and the session that wrote it (null for a person), or null when it is not in this place. The text is read only to make the pinner's memory. */
  message: (id: string) => Promise<PinMessage | null>;
  /** The views of these messages by id, each carrying its pin; a message that is gone is left out. */
  views: (ids: string[], marks: ReadonlyMap<string, PinMark>) => Promise<Map<string, V>>;
}

/** A message of a place, as a pin reads it. */
export interface PinMessage {
  deleted: boolean;
  text: string;
  authorSession: string | null;
  /** The root this message replies to in a thread (#1608), or null for a message of the main chat. A reply is not pinned on its own: its thread is pinned by its root. */
  threadOf: string | null;
}

/** What an unpin did to the memory of the pin (#1515): kept, deleted (to the trash), asked the maintainers to remove, or the request it waited on withdrawn. */
export type UnpinOutcome = 'kept' | 'deleted' | 'asked' | 'withdrawn' | 'pin-only';

/** The memory side of a pin (#1515), which `PinMemories` implements. Kept apart so the pins are tested alone and the memory rules once, there. */
export interface PinMemoryHooks {
  /** Before a pin: makes the pinner's memory or sends the request, and says what the pin holds and how to take it back if the pin does not take; or refuses, and nothing is pinned. */
  made(viewer: ChatViewer, place: PinPlace<unknown>, messageId: string, message: PinMessage, body: unknown): Promise<{ link: ChatPinLink; undo: () => Promise<void> } | Fail>;
  /** Before an unpin: checks the choice for the memory and frees it from the pin, then `done` settles it once the pin is gone; or refuses, and the pin stays. */
  unpinning(viewer: ChatViewer, pin: ChatPin, own: boolean, body: unknown): Promise<{ done: () => Promise<UnpinOutcome> } | Fail>;
  /** A request ended: the pin that waits on it holds the memory it made, or is released. */
  requestEnded(r: DecidedRequest): Promise<void>;
  /** Housekeeping: the pins whose chat went are released. Resolves with how many. */
  drainReleases(): Promise<number>;
  /** The project each of these pins names on its chip, by message id: a project memory's, or the request's it waits on. A pin with neither is left out. */
  projectsOf(pins: readonly ChatPin[]): Promise<Map<string, string>>;
}

/** The pin as the routes answer it. */
export interface PinView {
  messageId: string;
  pinnedBy: { id: number | null; name: string };
  pinnedAt: number;
  memory: PinMemoryState;
  project: string | null;
  people: number | null;
}

/** What a pin's chip names, by message id: the project, and for a shared memory the people who read it. */
interface Labels {
  projects: ReadonlyMap<string, string>;
  people: ReadonlyMap<string, number>;
}
const markOf = (p: ChatPin, l: Labels): PinMark => ({ byId: p.pinnedById, byName: p.pinnedByName, at: p.pinnedAt, memory: memoryStateOf(p), project: l.projects.get(p.messageId) ?? null, people: l.people.get(p.messageId) ?? null });
const viewOf = (p: ChatPin, l: Labels): PinView => ({
  messageId: p.messageId, pinnedBy: { id: p.pinnedById, name: p.pinnedByName }, pinnedAt: p.pinnedAt, memory: memoryStateOf(p), project: l.projects.get(p.messageId) ?? null, people: l.people.get(p.messageId) ?? null,
});

export class ChatPins {
  constructor(
    private readonly core: ChatCore,
    private readonly reads: AdminReads,
  ) {}

  private get store() {
    return this.core.store.pins;
  }

  /** The pins among these messages, by message id: the marker a page shows on each, and what turns its Delete off. One read for the page, and one more for each that is pinned. */
  async marks(ids: readonly string[]): Promise<Map<string, PinMark>> {
    const out = new Map<string, PinMark>();
    if (ids.length === 0) return out;
    const pins: ChatPin[] = [];
    for (const id of await this.store.isPinnedMany(ids)) {
      const p = await this.store.get(id);
      if (p) pins.push(p);
    }
    const names = await this.projectNames(pins);
    for (const p of pins) out.set(p.messageId, markOf(p, names));
    return out;
  }

  /**
   * An Admin who is not one of a place's people works on it only inside a live read of it, the one opening the conversation began (and that told its people). The read is noted again, so it stays live
   * and on record, and is never quiet. A place the viewer reads as one of its people passes.
   * It is noted as a read and not as a ping, so it does not signal: the console reads the pins and the messages again on every `chat` signal, and a signal here made it read, and signal, without end, each
   * signal dropping the read before it (#1616). Its people were signalled when the read began and are again at each of the open page's pings.
   * The memory service calls it too, for what a pin holds (#1647).
   */
  async adminGate(viewer: ChatViewer, place: PinPlace<unknown>): Promise<Fail | null> {
    if (place.reader === 'member') return null;
    const live = (await this.reads.liveFor([place.thread])).get(place.thread) ?? [];
    if (!live.some((r) => r.admin === viewer.actor)) return fail(409, NOT_READING, 'not-reading');
    const subject = await place.subject();
    if (!subject) return noConversation();
    await this.reads.note(viewer, subject);
    return null;
  }

  /** The service that makes a pin's memory or request and settles it at an unpin (#1515); none in a test of the pins alone, where a pin is only a pin. */
  private memories: PinMemoryHooks | null = null;

  /** Gives the pins the service that ties each to a memory (#1515). Set once, when the routes are mounted. */
  useMemories(hooks: PinMemoryHooks): void {
    this.memories = hooks;
  }

  /** The audience that counts the people of a conversation, for a shared pin's chip (#1515); the pins name no audience's store, so the conversations hand it over. */
  private people: ((conversationId: string) => Promise<number>) | null = null;

  /** Set once, by the conversations, when Chat is made. */
  countPeopleWith(count: (conversationId: string) => Promise<number>): void {
    this.people = count;
  }

  /** The memory service, for the request routes that end a request a pin waits on and for the housekeeping that releases pins; null in a test of the pins alone. */
  get memoryService(): PinMemoryHooks | null {
    return this.memories;
  }

  /** The pin store itself, for the memory service: ids, names and times, never a message's text. */
  get records(): ChatPinsApi {
    return this.store;
  }

  /**
   * What each pin's chip names (#1515), by message id: the project, from the memory service (none without it, or for a pin that holds no project); and for a memory shared in a conversation, how many people
   * are in it now, read once per conversation.
   */
  private async projectNames(pins: readonly ChatPin[]): Promise<Labels> {
    const projects = this.memories && pins.length > 0 ? await this.memories.projectsOf(pins) : new Map<string, string>();
    const people = new Map<string, number>();
    const counted = new Map<string, number>();
    for (const p of pins) {
      const convo = memoryStateOf(p) === 'shared' && p.thread.startsWith('convo:') ? p.thread.slice('convo:'.length) : null;
      if (convo === null || this.people === null) continue;
      let n = counted.get(convo);
      if (n === undefined) {
        n = await this.people(convo);
        counted.set(convo, n);
      }
      people.set(p.messageId, n);
    }
    return { projects, people };
  }

  /** Tells the open panels of a scope that its pins changed (a release, a request ended): the signal, with no text. */
  signal(scope: ChatScope): void {
    this.core.signal(scope);
  }

  /**
   * Pins a message of the place. `pinned` is false when it was already pinned, and `pin` is then the pin that stands. With the memory service, the pin makes the pinner's memory or sends the request to a project's
   * maintainers first (`body.memory` says which in a channel), so a refused memory (a secret in the text, a limit) pins nothing.
   */
  async pin(viewer: ChatViewer, place: PinPlace<unknown>, messageId: string, body: unknown = {}): Promise<{ ok: true; pinned: boolean; pin: PinView } | Fail> {
    if (viewer.personId === null) return fail(403, SECRET_WORDS, 'needs-person');
    if (place.reader !== 'member') return fail(403, 'An Admin who is not in this conversation can unpin a message, not pin one.', 'not-a-member');
    // The message must be in this place, read through its own store (decision 10): an id of another conversation is not found here, so it says nothing of where it is.
    const m = messageId.length <= MAX_ID ? await place.message(messageId) : null;
    if (!m) return fail(404, 'There is no such message in this conversation.', 'not-found');
    if (m.deleted) return fail(409, 'This message has been deleted, so it cannot be pinned.', 'message-deleted');
    if (m.threadOf !== null) return replyNotPinnable();
    const there = await this.store.get(messageId);
    if (there) return { ok: true, pinned: false, pin: viewOf(there, await this.projectNames([there])) };
    const made = this.memories ? await this.memories.made(viewer, place, messageId, m, body) : null;
    if (made && 'status' in made) return made;
    // A pin that cannot be stored takes back the memory or request made for it: a memory held by a pin that does not exist could never be trashed or deleted.
    const got = await this.store.pin(place.thread, messageId, { id: viewer.personId, name: viewer.name }, this.core.host.now(), made?.link).catch(async (err: unknown) => {
      await made?.undo().catch(() => undefined);
      throw err;
    });
    // Another hand pinned it between the look and the pin: the memory or request made for this one is taken back.
    if (!got.pinned) await made?.undo();
    if (got.pinned) {
      this.core.onEvent({ kind: 'pinned', by: viewer.actor, thread: place.thread, messageId });
      this.core.signal(place.scope);
    }
    return { ok: true, pinned: got.pinned, pin: viewOf(got.pin, await this.projectNames([got.pin])) };
  }

  /**
   * Unpins a message of the place: its pinner, or an Admin. The notice is written in the same store call: an Admin's removal of another person's pin names that person (shown to them as a warning, naming the
   * Admin, and in their reporter sessions), and a pin removed in a channel or a conversation is told to everyone in it but the one who removed it. A person who unpins their own pin in a place of their own tells no
   * one. An Admin's removal is recorded on the person's record before it is made, so none goes unrecorded; when the store then finds the pin already gone, the record stays and is marked seen for the
   * person, so they are told of no removal that did not happen.
   */
  async unpin(viewer: ChatViewer, place: PinPlace<unknown>, messageId: string, body: unknown = {}): Promise<{ ok: true; notice: number | null; told: number; memory: UnpinOutcome | null } | Fail> {
    if (viewer.personId === null) return fail(403, SECRET_WORDS, 'needs-person');
    const pin = messageId.length <= MAX_ID ? await this.store.get(messageId) : null;
    if (!pin || pin.thread !== place.thread) return fail(404, 'This message is not pinned here.', 'not-pinned');
    const own = pin.pinnedById === viewer.personId;
    if (!own && !viewer.admin) return fail(403, 'Only the person who pinned a message, or an Admin, can unpin it.', 'not-yours');
    const gate = await this.adminGate(viewer, place);
    if (gate) return gate;
    // What happens to the memory is checked before anything changes, so a choice the person may not make removes no pin (#1515). An Admin's unpin removes only the pin.
    const settle = this.memories && (pin.memoryId !== null || pin.requestId !== null) ? await this.memories.unpinning(viewer, pin, own, body) : null;
    if (settle && 'status' in settle) return settle;
    const at = this.core.host.now();
    const by = { id: viewer.personId, name: viewer.name };
    const byAdmin = !own;
    const notice: ChatPinNoticeInput | null = byAdmin ? { by, byAdmin: true, personId: pin.pinnedById, at } : place.shared ? { by, byAdmin: false, personId: null, at } : null;
    // The person whose pin an Admin removed is told in podium-reporter from the record (`owedStops`), owed until they have seen it, so a person with no live session now loses nothing.
    const what = `removed your pin of a message in ${place.where}${pin.memoryId !== null ? '. The message is no longer pinned. Your memory stays active' : ''}`;
    const stop = byAdmin && pin.pinnedById !== null ? await this.reads.stopRecorded({ name: viewer.actor, id: viewer.personId }, pin.pinnedById, 'pin_removed', what) : null;
    const told = stop?.told ?? 0;
    // The message gets a fresh retention period from now (#1515).
    const out = await this.store.unpin(messageId, notice, at);
    if (!out) {
      // The pin went by another hand after the look: nothing was removed, so no notice was written, and the record stays but is no longer owed to the pinner.
      if (stop?.record && pin.pinnedById !== null) await this.reads.stopWithdrawn(pin.pinnedById, stop.record);
      return fail(404, 'This message is not pinned here.', 'not-pinned');
    }
    const memory = settle ? await settle.done() : null;
    this.core.onEvent({ kind: 'unpinned', by: viewer.actor, thread: place.thread, messageId, pinner: pin.pinnedByName, byAdmin, told });
    this.core.signal(place.scope);
    return { ok: true, notice: out.notice?.id ?? null, told, memory };
  }

  /** One page of the place's pins, newest first, each with its message as the audience reads it. An Admin who is not one of its people reads it only inside a live read of it. */
  async list<V>(viewer: ChatViewer, place: PinPlace<V>, q: { page: number; size: number }): Promise<{ ok: true; items: PinItem<V>[]; total: number; page: number; size: number } | Fail> {
    const got = await this.read(viewer, place, (q.page - 1) * q.size, q.size);
    return 'status' in got ? got : { ok: true, items: got.items, total: got.total, page: q.page, size: q.size };
  }

  /** The strip at the top of a conversation: its newest `limit` pins, with how many it has for "Show all". The same rules as `list`. */
  async strip<V>(viewer: ChatViewer, place: PinPlace<V>, limit: number): Promise<{ ok: true; items: PinItem<V>[]; total: number } | Fail> {
    const got = await this.read(viewer, place, 0, limit);
    return 'status' in got ? got : { ok: true, items: got.items, total: got.total };
  }

  private async read<V>(viewer: ChatViewer, place: PinPlace<V>, offset: number, limit: number): Promise<{ items: PinItem<V>[]; total: number } | Fail> {
    const gate = await this.adminGate(viewer, place);
    if (gate) return gate;
    const got = await this.store.pageFor(place.thread, { offset, limit });
    const names = await this.projectNames(got.rows);
    const marks = new Map(got.rows.map((p) => [p.messageId, markOf(p, names)]));
    const views = await place.views(got.rows.map((p) => p.messageId), marks);
    return { items: got.rows.map((p) => ({ ...viewOf(p, names), message: views.get(p.messageId) ?? null })), total: got.total };
  }

  /** The notices of a pin removed that the person is owed: those of the threads they can read now, and those naming them. Never one they removed themself. */
  owed(personId: number, threads: readonly string[]): Promise<ChatPinNotice[]> {
    return this.store.noticesOwed(personId, threads, this.core.host.now() - PIN_NOTICE_KEEP_MS);
  }

  /**
   * The person closes a notice. False when there is no such notice, it was already closed, or it is not owed to them (not of the `threads` they can read now and not naming them), so an id of
   * someone else's notice answers the same as one that does not exist and cannot be probed.
   */
  async acknowledge(personId: number, noticeId: number, threads: readonly string[]): Promise<boolean> {
    if (!(await this.owed(personId, threads)).some((n) => n.id === noticeId)) return false;
    const done = await this.store.ack(noticeId, personId, this.core.host.now());
    // The person's other open consoles drop it too.
    if (done) this.core.signal('group');
    return done;
  }

  /** Housekeeping: the notices older than they are shown go, with their acknowledgements. */
  purgeNotices(now: number): Promise<number> {
    return this.store.purgeNotices(now - PIN_NOTICE_KEEP_MS);
  }
}
