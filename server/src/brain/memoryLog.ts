// The memory log's write path and the one door a route reaches a memory through (#1427, SPEC 13.13, DECISIONS 82). Anyone who touches a memory is on record: who, when, which memory and what act, never any text.
//
// Two parts. `MemoryLog` takes an entry in memory and writes entries in batches of one transaction, a moment later, so a session start that loads many memories never waits for the database queue and the queue
// is never held for more than one batch. `auditedBrain` is the store a route is given: each of its methods that returns a memory's text or changes a memory notes the entry for it, so a route cannot touch a memory
// and leave none. `BRAIN_METHODS` names, for every method of `BrainStore`, which of four things it is. It is typed by the store's own keys, so a method added to the store does not compile until someone says which it is,
// and `memoryLog.test.ts` and `brainGuard.test.ts` fail a method or a route that reaches a memory another way (DoD of #1427).
import { BrainError, LOG_LOADED_MAX, type BrainRequest, type LogRequest, type MemoryAct, type MemoryRow, type MemoryView, type NewLogEntry, type NewShown, type SaveMemory, type VersionRow } from '../storage/brainRows.js';
import type { BrainStore } from '../storage/types.js';
import { silentLogger, type Logger } from '../logging/logger.js';

/**
 * What each method of the store is, to the log:
 * - `logged`: it returns a memory's text (a full open, a version, the proposed text of a request) or changes a memory, a link or a request. The audited store notes an entry for it.
 * - `metadata`: it returns no text of a memory (ids, states, counts, the log itself) and changes no memory. `readableSummaries` is `internal`: it is what a search is made of, which `Fleet.searchBrain` logs as one `search` entry.
 * - `internal`: it feeds the search index or the log's own write, and only the server's own services call it. A route is not given it.
 * - `system`: retention and a person's purge, which no person or agent does, so no one is on record for them (the tombstone says why it was made). A route is not given it.
 */
export type BrainMethodClass = 'logged' | 'metadata' | 'internal' | 'system';

export const BRAIN_METHODS = {
  createMemory: 'logged',
  saveMemory: 'logged',
  memoryView: 'logged',
  listMemories: 'metadata',
  memoryLabel: 'metadata',
  listReadable: 'metadata',
  readableBodyChars: 'metadata',
  pinMemory: 'logged',
  memoryVersions: 'logged',
  versionNumber: 'metadata',
  memoryVersion: 'logged',
  trashMemory: 'logged',
  attachPin: 'logged',
  unpinMemory: 'logged',
  releaseChatSource: 'logged',
  assignMemory: 'logged',
  relatedCounts: 'metadata',
  markChecked: 'logged',
  restoreMemory: 'logged',
  flagMemory: 'logged',
  moveMemory: 'logged',
  markUsed: 'metadata',
  purgeExposedSecret: 'logged',
  purgePerson: 'system',
  sweepBrain: 'system',
  projectMemoryCount: 'metadata',
  projectRequestCount: 'metadata',
  projectMemoryStates: 'metadata',
  changeKnown: 'metadata',
  addEdge: 'logged',
  removeEdge: 'logged',
  edgesOf: 'metadata',
  openRequest: 'logged',
  requestsFor: 'logged',
  decideRequest: 'logged',
  listRequests: 'logged',
  getRequest: 'logged',
  markOutcomeSeen: 'metadata',
  unseenOutcomes: 'metadata',
  actProject: 'logged',
  flag: 'logged',
  clearFlags: 'logged',
  unflag: 'logged',
  flaggerCount: 'metadata',
  flaggers: 'metadata',
  flaggersOf: 'metadata',
  raiseProjectNotice: 'metadata',
  projectNoticesOwed: 'metadata',
  acknowledgeProjectNotice: 'metadata',
  takeBackProjectNotices: 'metadata',
  sweepProjectNotices: 'system',
  isHidden: 'metadata',
  recordQuery: 'metadata',
  queryCount: 'metadata',
  listQueries: 'metadata',
  onChange: 'internal',
  indexBatch: 'internal',
  indexedMemory: 'internal',
  indexRevs: 'internal',
  supersedesEdges: 'internal',
  readableSummaries: 'internal',
  tagCounts: 'metadata',
  tagTable: 'metadata',
  ownTagged: 'metadata',
  memoryHeader: 'metadata',
  edge: 'metadata',
  appendLog: 'internal',
  appendLogOnce: 'internal',
  requestLog: 'metadata',
  projectLog: 'metadata',
  personLog: 'metadata',
  memoryLog: 'metadata',
  projectsShown: 'internal',
  recordShown: 'internal',
  dropMissingShown: 'system',
  recordUse: 'logged',
  castVote: 'logged',
  withdrawVote: 'logged',
  voteOf: 'metadata',
  weightHistory: 'metadata',
  // `recordVisit` and `visitOf` are `metadata` though one writes: it writes only the person's own stored last-visit time (`brain_visits`), never a memory, a version or the memory log, and returns no text.
  recordVisit: 'metadata',
  visitOf: 'metadata',
  versionAuthors: 'metadata',
  usesOfOwner: 'metadata',
  votesOnOwner: 'metadata',
  weightsOf: 'internal',
  onWeight: 'internal',
  weightSettings: 'system',
  setWeightSettings: 'system',
  brainLimits: 'metadata',
  setBrainLimits: 'system',
  personMemoryCounts: 'metadata',
  // Sync (#1408): a mirror, a count of trashes and a conflict's row hold no text. What stores or returns the text of a person's own file (an upload, a conflict's local side) and changes no memory is the sync service's own;
  // settling a conflict changes the memory, so it is on record as a change.
  latestChange: 'metadata',
  syncSet: 'metadata',
  memoryOfVersion: 'metadata',
  setMirrors: 'metadata',
  mirrorsOf: 'metadata',
  removeMirrors: 'metadata',
  noteSyncTrash: 'metadata',
  syncTrashes: 'metadata',
  saveSyncUpload: 'internal',
  syncUpload: 'internal',
  syncUploadsOf: 'internal',
  approveSyncUpload: 'metadata',
  // A person's Review change to a file of their own upload, and what their approval left out (#1678): only the sync service holds them.
  editSyncUploadItem: 'internal',
  noteFirstSync: 'internal',
  settleSyncUpload: 'internal',
  noteSyncUploadSent: 'internal',
  syncUploadEdit: 'internal',
  deleteSyncUpload: 'metadata',
  openConflict: 'internal',
  conflictsOf: 'metadata',
  openConflictsOf: 'metadata',
  clearImportAsk: 'metadata',
  importAsksOf: 'metadata',
  importAskOf: 'metadata',
  askImport: 'metadata',
  clearMergeNotice: 'metadata',
  mergeNoticesOf: 'metadata',
  noteMergeNotice: 'metadata',
  syncIndexSize: 'metadata',
  relinkSyncFolder: 'metadata',
  setSyncFolder: 'metadata',
  syncFolder: 'metadata',
  syncFoldersOf: 'metadata',
  noteSyncFolder: 'metadata',
  resolveConflict: 'logged',
} as const satisfies Record<keyof BrainStore, BrainMethodClass>;

/** The names of the store's methods of one class. */
export type Of<C extends BrainMethodClass> = { [K in keyof BrainStore]: (typeof BRAIN_METHODS)[K] extends C ? K : never }[keyof BrainStore];

/** Who touches: the person (null for none), and the agent and session when an agent acts for them. */
export interface Toucher {
  personId: number | null;
  agent?: { id: string; name: string } | null;
  sessionId?: string | null;
}

/** A project memory a session was shown, with the project it belongs to as it is shown. */
type ShownItem = NewShown['items'][number];

/** The ids a memory's texts link to (`[[id:…]]`, SPEC 13.2), each once. */
export const linkIdsIn = (texts: readonly string[]): string[] => [...new Set(texts.flatMap((t) => [...t.matchAll(/\[\[id:([0-9a-f-]+)\]\]/g)].map((m) => m[1]!)))];

/** What a route is given in place of the store: the methods that touch a memory, each writing its entry, and those that return no text. */
export type AuditedBrain = Omit<Pick<BrainStore, Of<'logged'> | Of<'metadata'>>, 'clearFlags' | 'unflag'> & {
  /** The store's own, with the reason the person gave for clearing, which the `unflag` entry keeps (DECISIONS 95). */
  clearFlags(memoryId: string, now: number, reason?: string): ReturnType<BrainStore['clearFlags']>;
  unflag(memoryId: string, personId: number, now: number, reason?: string): ReturnType<BrainStore['unflag']>;
  /** A maintainer opened a request that is out of date: the log notes it once, with them as who noticed (#1680). */
  outOfDate(request: BrainRequest): Promise<void>;
  /** The one entry of a session for what it was loaded with at its start: the ids, never the text. `ownerId` is the person whose session it was. */
  sessionLoaded(a: { sessionId: string; ownerId: number; projectId: number | null; loaded: string[]; shown: ShownItem[]; now: number }): void;
  /**
   * The one entry of a memory search: the ids it returned (the page, at most `LOG_LOADED_MAX`), never the query, a filter or any text. It is written for every search, with no hits too. `ownerId` is the searcher,
   * whose own log holds the ids (a personal memory is only ever returned to its owner); a project's log gets the count and no ids. `Fleet.searchBrain` is the one door a route searches through.
   * An Admin's search of a project's memories (#1587) has no owner, so no person's own log shows it, and `query` is the words searched for: the one entry of the log that holds any, for the project's maintainers.
   */
  searched(a: { sessionId: string | null; ownerId: number | null; projectId: number | null; returned: string[]; shown: ShownItem[]; now: number; query?: string }): void;
  /**
   * A save that keeps what it does not name (#1398): `build` is given the current version to make the save from, and what it returns is saved. One touch, so one `change` entry and no `open`:
   * the current text is for building the save and is never answered to anyone. A `build` that throws saves and records nothing.
   */
  changeMemory(id: string, build: (current: VersionRow) => SaveMemory, now: number): ReturnType<BrainStore['saveMemory']>;
  /**
   * These requests with their proposed text, as a list shows its page: the ids are the rows on the page. One `open` entry for each memory they are about, once, and one for the project of a request to add. A request that
   * is gone is left out.
   */
  requestsWithText(ids: string[]): Promise<BrainRequest[]>;
  /** The ids of the memories one memory's current text and resources link to (#1850): ids and no text, so it is no touch of the memory. An Admin's page asks it before the yes, to say whose names a read would show. */
  linkedIds(id: string): Promise<string[]>;
};

const DEFAULT_DELAY_MS = 250;
const DEFAULT_BATCH = 200;
/** The most entries held in memory while the database cannot be written. Past it the oldest are dropped, which is said in the log, because a server that cannot write must not also run out of memory. */
const DEFAULT_MAX_HELD = 50_000;
const RETRY_AFTER_MS = 5_000;
/** The most sessions remembered as incomplete; past it the oldest is forgotten and the log says so. */
const INCOMPLETE_MAX = 10_000;
/** A batch the database keeps refusing is dropped after this many tries in a row, so one entry it cannot take does not block the rest. */
const MAX_ATTEMPTS = 5;

export interface MemoryLogOptions {
  /** How long an entry waits for others before it is written. */
  delayMs?: number;
  /** The most entries one transaction writes. */
  batch?: number;
  maxHeld?: number;
}

/** Entries are noted at once and written in batches, in the order they were noted. */
export class MemoryLog {
  private held: NewLogEntry[] = [];
  /** What sessions were shown (#1406), written with the log in the same flush and the same way, but kept apart: a shown entry is never lost to a log entry the store refuses. */
  private heldShown: NewShown[] = [];
  /** Failed attempts in a row at the shown entries at the front. */
  private shownFailures = 0;
  /** The sessions whose entries were dropped unwritten, in the order they were marked. */
  private readonly incomplete = new Set<string>();
  private timer: NodeJS.Timeout | null = null;
  /** The last flush that is running or waiting, which the next one follows; null when none is. A flush never rejects. */
  private tail: Promise<void> | null = null;
  /** Counts flushes, so the one that ends last can tell it is the last without comparing promises. */
  private flushes = 0;
  private stopped = false;
  /** Set after a failed write until the wait ends, so that notes of a full batch do not try again at once. */
  private backoff = false;
  /** Failed attempts in a row at the batch at the front. */
  private failures = 0;
  private readonly delayMs: number;
  private readonly batch: number;
  private readonly maxHeld: number;

  constructor(
    private readonly store: Pick<BrainStore, 'appendLog' | 'recordShown'>,
    private readonly logger: Logger = silentLogger,
    readonly now: () => number = Date.now,
    o: MemoryLogOptions = {},
  ) {
    this.delayMs = o.delayMs ?? DEFAULT_DELAY_MS;
    this.batch = Math.max(1, o.batch ?? DEFAULT_BATCH);
    this.maxHeld = Math.max(this.batch, o.maxHeld ?? DEFAULT_MAX_HELD);
  }

  /** Notes an entry. It never waits for the database and never throws. */
  note(entry: NewLogEntry): void {
    this.held.push(entry);
    if (this.held.length > this.maxHeld) {
      const dropped = this.held.length - this.maxHeld;
      this.held.splice(0, dropped);
      this.logger.error('brain.log_dropped', `podium: the memory log could not be written and held too many entries, so ${dropped} of the oldest were dropped`, { dropped });
    }
    // While a retry waits, the wait is kept: a database that just refused a write is not asked again for every entry.
    if (!this.backoff) this.arm(this.held.length >= this.batch ? 0 : this.delayMs);
  }

  /**
   * A read that an entry is made from. The touch is made by the time it is read, so a failure never fails the caller: it is logged and the entry goes without that part.
   */
  async detail<T>(read: () => Promise<T>, without: T): Promise<T> {
    try {
      return await read();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.logger.error('brain.log_detail_failed', `podium: a memory log entry was noted without a name or a version, which could not be read: ${reason}`, { reason });
      return without;
    }
  }

  /**
   * Notes that a session was shown these project memories (#1406): the record an Admin's read of the session is checked against. It never waits for the database and never throws. Past `maxHeld` entries the
   * oldest are dropped and the log says so, as for the memory log.
   */
  noteShown(entry: NewShown): void {
    if (entry.items.length === 0) return;
    this.heldShown.push(entry);
    if (this.heldShown.length > this.maxHeld) {
      const dropped = this.heldShown.length - this.maxHeld;
      this.markIncomplete(this.heldShown.splice(0, dropped));
      this.logger.error('brain.shown_dropped', `podium: the record of what sessions were shown could not be written and held too many entries, so ${dropped} of the oldest were dropped`, { dropped });
    }
    if (!this.backoff) this.arm(this.delayMs);
  }

  /** Remembers that what these sessions were shown is not all in the record, so a read of one is refused rather than made on a record that may be missing something. */
  private markIncomplete(entries: NewShown[]): void {
    for (const e of entries) {
      this.incomplete.delete(e.sessionId);
      this.incomplete.add(e.sessionId);
    }
    if (this.incomplete.size > INCOMPLETE_MAX) {
      const oldest = this.incomplete.values().next().value as string;
      this.incomplete.delete(oldest);
      this.logger.error('brain.shown_incomplete_full', 'podium: too many sessions have an incomplete record of what they were shown, so the oldest is forgotten', { held: this.incomplete.size });
    }
  }

  /** True when entries of what this session was shown were dropped without being written (the database kept refusing them, or too many waited): the record may be missing a memory, until the session is forgotten. */
  shownIncomplete(sessionId: string): boolean {
    return this.incomplete.has(sessionId);
  }

  /** The session is gone: its record is removed, so it has nothing left to be incomplete about. */
  forgetShown(sessionId: string): void {
    this.incomplete.delete(sessionId);
  }

  /** How many entries wait to be written. */
  pending(): number {
    return this.held.length;
  }

  /** How many entries of what this session was shown wait to be written: what a read of the session must not miss. */
  pendingShown(sessionId: string): number {
    return this.heldShown.filter((e) => e.sessionId === sessionId).length;
  }

  /**
   * Writes what is held and resolves when it is written, or when the database refused it (which is logged, and tried again later). It never rejects. A read of the log calls this first so that it sees what was just done.
   * When no flush is running the first write is asked of the store before this returns.
   */
  flush(): Promise<void> {
    const run = this.tail === null ? this.drain() : this.tail.then(() => this.drain());
    const mine = ++this.flushes;
    const tail = run.then(() => {
      if (this.flushes === mine) this.tail = null;
    });
    this.tail = tail;
    return tail;
  }

  /** Stops the timer and writes what is held, starting the write before it returns, so a caller that stops it and then closes the storage (which waits for what is queued) loses nothing. A write that fails after this is not tried again. */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    void this.flush();
  }

  private arm(ms: number): void {
    if (this.stopped || (this.timer && ms > 0)) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.backoff = false;
      void this.flush();
    }, ms);
    this.timer.unref?.();
  }

  /** Never rejects. The log is written first and what sessions were shown after it; a failure of the first does not keep the second from being tried. */
  private async drain(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.backoff = false;
    await this.drainLog();
    await this.drainShown();
  }

  /** Never rejects: a failure is logged, kept for the next try, and dropped after `MAX_ATTEMPTS`. */
  private async drainShown(): Promise<void> {
    while (this.heldShown.length > 0) {
      const take = this.heldShown.splice(0, this.batch);
      try {
        await this.store.recordShown(take);
        this.shownFailures = 0;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        if (err instanceof BrainError) {
          // An entry the store refuses is a bug in the one that made it, and the entries beside it are good: they are written one at a time, and only the one refused is dropped.
          let i = 0;
          for (; i < take.length; i++) {
            if (take.length === 1) break;
            try {
              await this.store.recordShown([take[i]!]);
            } catch (again) {
              if (again instanceof BrainError) {
                this.logger.error('brain.shown_refused', `podium: the record of what sessions were shown refused an entry and dropped it: ${again.message}`, { dropped: 1 });
                continue;
              }
              this.heldShown.unshift(...take.slice(i));
              this.logger.error('brain.shown_failed', `podium: the record of what sessions were shown could not be written, ${this.heldShown.length} entries wait: ${again instanceof Error ? again.message : String(again)}`, { held: this.heldShown.length, reason: again instanceof Error ? again.message : String(again) });
              if (!this.stopped) {
                this.backoff = true;
                this.arm(RETRY_AFTER_MS);
              }
              return;
            }
          }
          if (take.length === 1) this.logger.error('brain.shown_refused', `podium: the record of what sessions were shown refused an entry and dropped it: ${reason}`, { dropped: 1 });
          this.shownFailures = 0;
          continue;
        }
        this.shownFailures += 1;
        if (this.shownFailures >= MAX_ATTEMPTS) {
          this.logger.error('brain.shown_dropped', `podium: the record of what sessions were shown could not be written in ${this.shownFailures} tries and ${take.length} entries were dropped: ${reason}`, { dropped: take.length, attempts: this.shownFailures });
          this.markIncomplete(take);
          this.shownFailures = 0;
          continue;
        }
        this.heldShown.unshift(...take);
        this.logger.error('brain.shown_failed', `podium: the record of what sessions were shown could not be written, ${this.heldShown.length} entries wait: ${reason}`, { held: this.heldShown.length, reason });
        if (!this.stopped) {
          this.backoff = true;
          this.arm(RETRY_AFTER_MS);
        }
        return;
      }
    }
  }

  /** Never rejects: a failure is logged, kept for the next try, and dropped after `MAX_ATTEMPTS`. */
  private async drainLog(): Promise<void> {
    while (this.held.length > 0) {
      const take = this.held.splice(0, this.batch);
      try {
        await this.store.appendLog(take);
        this.failures = 0;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        const acts = [...new Set(take.map((e) => e.act))].join(',');
        if (err instanceof BrainError) {
          // An entry the store refuses is a bug in the one that made it, and trying it again would block every entry behind it. Entries hold no text, so the log line can say what they were.
          this.logger.error('brain.log_refused', `podium: the memory log refused ${take.length} entries and dropped them: ${reason}`, { dropped: take.length, acts });
          this.failures = 0;
          continue;
        }
        this.failures += 1;
        if (this.failures >= MAX_ATTEMPTS) {
          this.logger.error('brain.log_dropped', `podium: the memory log could not write ${take.length} entries in ${this.failures} tries and dropped them: ${reason}`, { dropped: take.length, attempts: this.failures, acts });
          this.failures = 0;
          continue;
        }
        this.held.unshift(...take);
        this.logger.error('brain.log_failed', `podium: the memory log could not be written, ${this.held.length} entries wait: ${reason}`, { held: this.held.length, reason });
        if (!this.stopped) {
          this.backoff = true;
          this.arm(RETRY_AFTER_MS);
        }
        return;
      }
    }
  }
}

/** The entry for a touch of a memory: personal memories show in their owner's log only, and a project's in the project's, so a project's maintainers never see that a person's own memory was touched. */
function entryOf(who: Toucher, act: MemoryAct, t: number, memory: { id: string | null; kind: 'personal' | 'project'; ownerId: number | null; projectId: number | null }): NewLogEntry {
  return {
    t, act, memoryId: memory.id, ownerId: memory.kind === 'personal' ? memory.ownerId : null, projectId: memory.kind === 'project' ? memory.projectId : null,
    personId: who.personId, agentId: who.agent?.id ?? null, agentName: who.agent?.name ?? null, sessionId: who.sessionId ?? null, loaded: null,
  };
}

/** The entry of a `session-load` or a `search`: it names no one memory, and lists the ids in `loaded`. */
function unscoped(who: Toucher, act: 'session-load' | 'search', t: number, ownerId: number | null, projectId: number | null, sessionId: string | null, ids: string[], query?: string): NewLogEntry {
  return { t, act, memoryId: null, ownerId, projectId, personId: who.personId, agentId: who.agent?.id ?? null, agentName: who.agent?.name ?? null, sessionId, loaded: ids.slice(0, LOG_LOADED_MAX), ...(query === undefined ? {} : { query }) };
}

/**
 * The store a route is given (#1427). Every method of `BrainStore` that `BRAIN_METHODS` calls `logged` or `metadata` is here and the rest are not, so a route reaches a memory only through a method that
 * leaves its entry. An entry is noted only when the call succeeded: a refused call touched nothing. A call that finds no memory leaves none.
 */
export function auditedBrain(store: BrainStore, log: MemoryLog, who: Toucher): AuditedBrain {
  /** A session was shown these project memories: the record an Admin's read of the session is checked against (#1406). A person's own memory is never named in it. */
  const noteShown = (sessionId: string, t: number, items: ShownItem[]): void => log.noteShown({ sessionId, t, items });
  /** The memory's name now, which the entry keeps (#1680); none for a memory with no text left. */
  const nameOf = async (memory: MemoryRow): Promise<string | undefined> => (memory as Partial<MemoryView>).current?.content.name ?? log.detail(async () => (await store.memoryLabel(memory.id, memory.versionId ?? '')).name || undefined, undefined);
  /** How many versions the memory has, which is the number of the one it has now. */
  const numberOf = (id: string): Promise<number | undefined> => log.detail(() => store.versionNumber(id), undefined);
  const note = async (act: MemoryAct, t: number, memory: MemoryRow | undefined, more: Partial<NewLogEntry> = {}): Promise<void> => {
    if (!memory) return;
    const memoryName = await nameOf(memory);
    log.note({ ...entryOf(who, act, t, memory), ...(memoryName === undefined ? {} : { memoryName }), ...more });
    // An agent opening a project memory is shown it, under the project it belongs to now.
    if (act === 'open' && who.sessionId && memory.kind === 'project' && memory.projectId !== null) noteShown(who.sessionId, t, [{ id: memory.id, projectId: memory.projectId }]);
  };
  /** The entry for a memory known by its id, which the call did not return. */
  const noteById = async (act: MemoryAct, t: number, id: string): Promise<void> => note(act, t, await store.memoryHeader(id));
  /** The entry of a request, with what the log says of it (#1680, SPEC 13.13): under its memory, or in the project for a request to add that has made none. */
  const requestEntry = async (act: MemoryAct, t: number, request: BrainRequest, memory: MemoryRow | undefined, outcome: LogRequest['outcome'], toVersion: number | null): Promise<NewLogEntry> => {
    const { memoryId: about, baseVersion } = request;
    const base = request.action === 'add' || about === null || baseVersion === null ? undefined : await log.detail(() => store.versionNumber(about, baseVersion), undefined);
    const memoryName = (memory && (await nameOf(memory))) ?? request.memoryName ?? undefined;
    return {
      ...entryOf(who, act, t, memory ?? { id: null, kind: 'project', ownerId: null, projectId: request.projectId }), requestId: request.id, ...(memoryName === undefined ? {} : { memoryName }),
      request: { action: request.action, outcome, sender: request.requesterName, fromVersion: base ?? null, toVersion, reason: outcome === 'rejected' ? request.decisionReason : null },
    };
  };
  /** The memories (and projects, for a request to add) a list of requests has made its `open` entry for through this store, so reading a memory's versions for the same page does not write a second one. */
  const listed = new Set<string>();
  /** The proposed text of these requests was read: an entry for each memory they are about, once, and one for the project of a request to add. */
  const noteRequestsRead = async (requests: BrainRequest[]): Promise<void> => {
    for (const r of requests) {
      if (r.content === null) continue;
      const key = r.memoryId ?? `project:${r.projectId}`;
      if (listed.has(key)) continue;
      listed.add(key);
      if (r.memoryId !== null) await noteById('open', log.now(), r.memoryId);
      else log.note({ ...entryOf(who, 'open', log.now(), { id: null, kind: 'project', ownerId: null, projectId: r.projectId }), ...(r.memoryName === null ? {} : { memoryName: r.memoryName }), requestId: r.id });
    }
  };
  const logged: Omit<Pick<BrainStore, Of<'logged'>>, 'clearFlags' | 'unflag'> & Pick<AuditedBrain, 'clearFlags' | 'unflag'> = {
    async createMemory(input, now, limits) {
      const view = await store.createMemory(input, now, limits);
      await note('create', now, view, { version: 1 });
      return view;
    },
    async saveMemory(id, input, now, limits) {
      const out = await store.saveMemory(id, input, now, limits);
      if (out.changed) await note('change', now, out.memory, { version: await numberOf(id) });
      return out;
    },
    async memoryView(id) {
      const view = await store.memoryView(id);
      await note('open', log.now(), view);
      return view;
    },
    async memoryVersions(id) {
      const versions = await store.memoryVersions(id);
      if (versions.length > 0 && !listed.has(id)) {
        listed.add(id);
        await noteById('open', log.now(), id);
      }
      return versions;
    },
    async memoryVersion(versionId) {
      const version = await store.memoryVersion(versionId);
      if (version) await noteById('open', log.now(), version.memoryId);
      return version;
    },
    async trashMemory(id, by, now, version, reason) {
      const was = await store.memoryHeader(id);
      const row = await store.trashMemory(id, by, now, version, reason);
      // Trashing what is in the trash changes nothing: the first delete is the one on record.
      if (was?.state !== 'trashed') await note('delete', now, row);
      return row;
    },
    // A chat pin and its memory (#1515): each change of what holds the memory, or who owns it, is on record, and a call that changed nothing is not.
    async attachPin(id, source, now) {
      const was = await store.memoryHeader(id);
      const row = await store.attachPin(id, source, now);
      if (was?.pinMessage !== row.pinMessage) await note('pin', now, row);
      return row;
    },
    async unpinMemory(id, messageId, now) {
      const was = await store.memoryHeader(id);
      const row = await store.unpinMemory(id, messageId, now);
      if (was?.pinMessage !== row.pinMessage) await note('unpin', now, row);
      return row;
    },
    async releaseChatSource(id, now) {
      const was = await store.memoryHeader(id);
      const row = await store.releaseChatSource(id, now);
      if (was?.sourceRemovedAt !== row.sourceRemovedAt || was?.pinMessage !== row.pinMessage) await note('pin-release', now, row);
      return row;
    },
    async assignMemory(id, toPersonId, now) {
      const was = await store.memoryHeader(id);
      const row = await store.assignMemory(id, toPersonId, now);
      // In the log of the person it was given to, which is where it is from now on.
      if (was?.ownerId !== row.ownerId) await note('pin-assign', now, row);
      return row;
    },
    async markChecked(id, by, now) {
      const row = await store.markChecked(id, by, now);
      // The acts of SPEC 13.13 have none for a check: it changes what the memory says about itself, so it is a `change`.
      await note('change', now, row);
      return row;
    },
    async pinMemory(id, pinned, now) {
      const was = await store.memoryHeader(id);
      const row = await store.pinMemory(id, pinned, now);
      // A pin changes what the memory says about itself, like a check, so it is a `change`; pinning what is pinned already or unpinning what is not touched nothing.
      if ((was?.pinnedAt ?? null) !== (row.pinnedAt ?? null)) await note('change', now, row);
      return row;
    },
    async resolveConflict(id, choice, by, now, limits) {
      const was = await store.memoryHeader(id);
      const out = await store.resolveConflict(id, choice, by, now, limits);
      await note('change', now, out.memory, was?.id === out.memory.id && was.versionId !== out.memory.versionId ? { version: await numberOf(out.memory.id) } : {});
      return out;
    },
    async restoreMemory(id, now, limits) {
      const row = await store.restoreMemory(id, now, limits);
      await note('change', now, row);
      return row;
    },
    async flagMemory(id, flagged, now) {
      const row = await store.flagMemory(id, flagged, now);
      await note('flag', now, row);
      return row;
    },
    async moveMemory(id, projectId, now) {
      const row = await store.moveMemory(id, projectId, now);
      await note('change', now, row);
      return row;
    },
    async purgeExposedSecret(id, by, now, reason) {
      const out = await store.purgeExposedSecret(id, by, now, reason);
      await noteById('purge', now, id);
      return out;
    },
    async addEdge(e, now) {
      const edge = await store.addEdge(e, now);
      await Promise.all([noteById('link', now, edge.fromId), noteById('link', now, edge.toId)]);
      return edge;
    },
    async removeEdge(id) {
      const edge = await store.edge(id);
      const removed = await store.removeEdge(id);
      if (removed && edge) await Promise.all([noteById('link', log.now(), edge.fromId), noteById('link', log.now(), edge.toId)]);
      return removed;
    },
    async recordUse(a, now) {
      const out = await store.recordUse(a, now);
      // A use is the open that made it, which has its entry. A person finding a memory not relevant is a vote of its own, and one that was counted is on record.
      if (out.counted && a.kind === 'not-relevant') await noteById('vote', now, a.memoryId);
      return out;
    },
    async castVote(a, now) {
      const out = await store.castVote(a, now);
      // A vote that changed nothing touched nothing. One that flagged the memory is two acts, a vote and a flag: who voted is in the memory log and in no other table.
      if (out.event !== 'unchanged') await noteById('vote', now, a.memoryId);
      if (out.flagAdded) await noteById('flag', now, a.memoryId);
      return out;
    },
    async withdrawVote(memoryId, personId, now) {
      const out = await store.withdrawVote(memoryId, personId, now);
      if (out.withdrawn) await noteById('vote', now, memoryId);
      return out;
    },
    async openRequest(input, now, limits) {
      const request = await store.openRequest(input, now, limits);
      const header = request.memoryId === null ? undefined : await store.memoryHeader(request.memoryId);
      // A request to add names no memory yet: it shows in the project's log.
      log.note(await requestEntry('request', now, request, header, 'sent', null));
      return request;
    },
    async requestsFor(memoryId) {
      const requests = await store.requestsFor(memoryId);
      if (requests.length > 0) await noteById('open', log.now(), memoryId);
      return requests;
    },
    async listRequests(q, page, o) {
      const out = await store.listRequests(q, page, o);
      // Proposed text read is a read of the memory it is about; a request to add is about none, and shows in its project.
      if (o?.withContent) await noteRequestsRead(out.rows);
      return out;
    },
    async getRequest(id, o) {
      const request = await store.getRequest(id, o);
      if (o?.withContent && request) await noteRequestsRead([request]);
      return request;
    },
    async actProject(act, by, now, limits) {
      const out = await store.actProject(act, by, now, limits);
      if (out.changed && act.action === 'link') {
        if (out.edge) await Promise.all([noteById('link', now, out.edge.fromId), noteById('link', now, out.edge.toId)]);
      } else if (out.changed) {
        const made = out.memory ?? undefined;
        await note(act.action === 'add' ? 'create' : act.action === 'update' ? 'change' : 'delete', now, made, made && act.action !== 'remove' ? { version: await numberOf(made.id) } : {});
      }
      return out;
    },
    async flag(memoryId, personId, now, limits, reason) {
      const out = await store.flag(memoryId, personId, now, limits, reason);
      // The same person flagging again touched nothing.
      if (out.added) await note('flag', now, out.memory);
      return out;
    },
    async clearFlags(memoryId, now, reason) {
      const row = await store.clearFlags(memoryId, now);
      // The clearing is its own act in the memory's log (#1675): who, when, which memory and the reason the person gave (DECISIONS 95).
      await note('unflag', now, row, reason === undefined ? {} : { clearReason: reason });
      return row;
    },
    async unflag(memoryId, personId, now, reason) {
      const out = await store.unflag(memoryId, personId, now);
      // A person with no flag cleared nothing.
      if (out.removed) await note('unflag', now, out.memory, reason === undefined ? {} : { clearReason: reason });
      return out;
    },
    async decideRequest(id, outcome, by, now, o) {
      const request = await store.decideRequest(id, outcome, by, now, o);
      // An approval that went stale approved nothing, and a withdrawal is the requester's own: the first is a rejection of the request, the second a request act.
      const act: MemoryAct = request.state === 'approved' ? 'approval' : request.state === 'withdrawn' ? 'request' : 'rejection';
      // An approved request to add has made a memory, whose log the approval shows in.
      const memoryId = request.memoryId ?? request.applied?.id ?? null;
      const header = memoryId === null ? undefined : await store.memoryHeader(memoryId);
      const moved = request.state === 'stale' || (request.state === 'approved' && (request.action === 'add' || request.action === 'update'));
      const toVersion = moved && memoryId !== null && header ? (await numberOf(memoryId)) ?? null : null;
      log.note(await requestEntry(act, now, request, header, request.state === 'open' ? 'sent' : request.state, toVersion));
      return request;
    },
  };
  return {
    ...logged,
    markOutcomeSeen: store.markOutcomeSeen,
    unseenOutcomes: store.unseenOutcomes,
    flaggerCount: store.flaggerCount,
    flaggers: store.flaggers,
    flaggersOf: store.flaggersOf,
    raiseProjectNotice: store.raiseProjectNotice,
    projectNoticesOwed: store.projectNoticesOwed,
    acknowledgeProjectNotice: store.acknowledgeProjectNotice,
    takeBackProjectNotices: store.takeBackProjectNotices,
    isHidden: store.isHidden,
    listMemories: store.listMemories,
    memoryLabel: store.memoryLabel,
    versionNumber: store.versionNumber,
    listReadable: store.listReadable,
    readableBodyChars: store.readableBodyChars,
    markUsed: store.markUsed,
    voteOf: store.voteOf,
    weightHistory: store.weightHistory,
    recordVisit: store.recordVisit,
    visitOf: store.visitOf,
    versionAuthors: store.versionAuthors,
    usesOfOwner: store.usesOfOwner,
    votesOnOwner: store.votesOnOwner,
    projectMemoryCount: store.projectMemoryCount,
    projectRequestCount: store.projectRequestCount,
    projectMemoryStates: store.projectMemoryStates,
    changeKnown: store.changeKnown,
    latestChange: store.latestChange,
    syncSet: store.syncSet,
    memoryOfVersion: store.memoryOfVersion,
    setMirrors: store.setMirrors,
    mirrorsOf: store.mirrorsOf,
    removeMirrors: store.removeMirrors,
    noteSyncTrash: store.noteSyncTrash,
    syncTrashes: store.syncTrashes,
    approveSyncUpload: store.approveSyncUpload,
    deleteSyncUpload: store.deleteSyncUpload,
    conflictsOf: store.conflictsOf,
    openConflictsOf: store.openConflictsOf,
    clearImportAsk: store.clearImportAsk,
    importAsksOf: store.importAsksOf,
    importAskOf: store.importAskOf,
    askImport: store.askImport,
    clearMergeNotice: store.clearMergeNotice,
    mergeNoticesOf: store.mergeNoticesOf,
    noteMergeNotice: store.noteMergeNotice,
    syncIndexSize: store.syncIndexSize,
    relinkSyncFolder: store.relinkSyncFolder,
    setSyncFolder: store.setSyncFolder,
    syncFolder: store.syncFolder,
    syncFoldersOf: store.syncFoldersOf,
    noteSyncFolder: store.noteSyncFolder,
    edgesOf: store.edgesOf,
    recordQuery: store.recordQuery,
    queryCount: store.queryCount,
    listQueries: store.listQueries,
    tagCounts: store.tagCounts,
    tagTable: store.tagTable,
    ownTagged: store.ownTagged,
    memoryHeader: store.memoryHeader,
    relatedCounts: store.relatedCounts,
    edge: store.edge,
    projectLog: store.projectLog,
    personLog: store.personLog,
    memoryLog: store.memoryLog,
    brainLimits: store.brainLimits,
    personMemoryCounts: store.personMemoryCounts,
    requestLog: store.requestLog,
    async linkedIds(id) {
      const content = (await store.memoryView(id))?.current?.content;
      return content ? linkIdsIn([content.body, ...content.resources.map((r) => r.content)]) : [];
    },
    async outOfDate(request) {
      const header = request.memoryId === null ? undefined : await store.memoryHeader(request.memoryId);
      const toVersion = header && header.state !== 'deleted' ? (await numberOf(header.id)) ?? null : null;
      await store.appendLogOnce(await requestEntry('out-of-date', log.now(), request, header, 'stale', toVersion));
    },
    sessionLoaded: (a) => {
      log.note(unscoped(who, 'session-load', a.now, a.ownerId, a.projectId, a.sessionId, a.loaded));
      noteShown(a.sessionId, a.now, a.shown);
    },
    searched: (a) => {
      log.note(unscoped(who, 'search', a.now, a.ownerId, a.projectId, a.sessionId, a.returned, a.query));
      if (a.sessionId !== null) noteShown(a.sessionId, a.now, a.shown);
    },
    async requestsWithText(ids) {
      const found: BrainRequest[] = [];
      for (const id of ids) {
        const request = await store.getRequest(id, { withContent: true });
        if (request) found.push(request);
      }
      await noteRequestsRead(found);
      return found;
    },
    async changeMemory(id, build, now) {
      const current = (await store.memoryView(id))?.current;
      if (!current) throw new BrainError('not-found', 'No such memory');
      return logged.saveMemory(id, build(current), now);
    },
  };
}
