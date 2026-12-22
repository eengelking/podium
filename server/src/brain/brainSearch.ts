// The brain's search (#1399, SPEC 13.4, DECISIONS 81): the index, fed from `Storage`, and every page it ranks re-checked through `Storage`. The index is derived data. It is built from the store at start, in steps that give the event loop
// back, and while it builds a search is told to wait (`indexing`, 503). Every write that changes what is matched, filtered or ranked tells it through the store's `onChange`, in the request that wrote and before the reply, and a check every
// 10 minutes compares what it holds with the store. It never decides access: it returns ranked ids, and the store says which of them the reader may read. Query text is never logged, and nothing here logs a memory.
import { BrainError, DAY_MS, type BrainReader, type BrainType, type IndexedMemory, type MemorySummary, type TagCount } from '../storage/brainRows.js';
import { REFERENCE_MAX, requiredReference } from '../storage/brainReferences.js';
import type { BrainStore } from '../storage/types.js';
import type { WeightChange, WeightSettings } from '../storage/brainWeight.js';
import { silentLogger, type Logger } from '../logging/logger.js';
import type { Candidate, MemoryIndex } from './indexTypes.js';
import { SearchableMapIndex } from './memoryIndex.js';

/** What a search page holds by default and at most (SPEC 13.9). */
const PAGE_DEFAULT = 10;
export const PAGE_MAX = 50;
/** A candidate page is checked and fetched again up to this many rounds when the check refuses some (SPEC 13.4). */
const ROUNDS = 3;
/** How often the index is compared with the store (SPEC 13.4). */
const CHECK_EVERY_MS = 10 * 60_000;
/** How long after a build failed the next try is made. */
const RETRY_BUILD_MS = 30_000;
/** Seconds a search is told to wait while the index builds. */
const RETRY_AFTER_S = 5;
/** The longest query read: a whole prompt is cut here, so the work of one search is bounded whatever was sent. */
const QUERY_CHARS_MAX = 20_000;
/** The most tags a search may require, which is the most a memory carries. */
const TAGS_MAX = 10;
/** Memories read from the store in one step of the build. */
const BATCH = 100;
/** The longest the build and a check hold the event loop before they give it back. */
const SLICE_MS = 25;
/** A check that finds more mismatches than this rebuilds the index, with the banner, instead of reading them one by one. */
const REBUILD_AT = 500;
const CURSOR_MAX = 300;
/** Weights read from the store in one step: the store takes at most 200 ids at once. */
const WEIGHT_BATCH = 200;

/** A search while the index builds: the route answers 503 `indexing` with `Retry-After`. */
export class IndexingError extends Error {
  readonly retryAfter = RETRY_AFTER_S;
  constructor() {
    super('The brain is being indexed: wait a few seconds and search again.');
  }
}

export interface SearchRequest {
  query: string;
  type?: BrainType;
  kind?: 'personal' | 'project';
  globalOnly?: boolean;
  tags?: string[];
  reference?: string;
  /** The memories the session rejected. */
  exclude?: ReadonlySet<string>;
  limit?: number;
  cursor?: string;
}

/** A result: the summary the store gave, the weight faded to the query's time, and the memories that supersede it. It never carries a body or a resource's content. */
export interface SearchItem extends MemorySummary {
  weight: number;
  supersededBy: string[];
  /** The name of each memory in `supersededBy`, in the same order (SPEC 13.4). */
  supersededByNames: string[];
}

export interface SearchPage {
  items: SearchItem[];
  more: boolean;
  /** Asks for the next page, with the same words and filters, and pins this query's time. Null when there is no next page. */
  cursor: string | null;
}

export type IndexState = 'idle' | 'building' | 'ready';

export interface IndexStatus {
  state: IndexState;
  memories: number;
  postings: number;
  capped: number;
  trimmed: number;
}

interface Cursor {
  t: number;
  s: number;
  c: number;
  i: string;
}

const encode = (c: Cursor): string => Buffer.from(JSON.stringify(c)).toString('base64url');

function decode(text: string): Cursor {
  const bad = (): BrainError => new BrainError('invalid', 'The cursor is not one a search gave: search again from the first page');
  if (text.length > CURSOR_MAX) throw bad();
  try {
    const c = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor> | null;
    if (c && Number.isFinite(c.t) && Number.isFinite(c.s) && Number.isFinite(c.c) && typeof c.i === 'string' && c.i.length > 0 && c.i.length <= 64) return c as Cursor;
  } catch {
    // a text that is not base64 of JSON is refused below, with the same words
  }
  throw bad();
}

/** Gives the event loop a turn, so a long step of work does not hold up the server's other requests. */
const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const edgeKey = (e: { fromId: string; toId: string }): string => `${e.fromId}\n${e.toId}`;

export class BrainSearch {
  private state: IndexState = 'idle';
  /** Called when a build starts and when it ends, so that an open console can say so (#1693). */
  onState: () => void = () => {};
  private unsubscribe: (() => void) | null = null;
  private unsubscribeWeight: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** The memories a write changed while the index was building, read again when it is done. */
  private readonly dirty = new Set<string>();
  /** Updates and checks run one after another, so that two that finish out of order cannot leave the older one in place. */
  private queue: Promise<unknown> = Promise.resolve();
  private building: Promise<void> | null = null;
  private lastBuildMs = 0;
  private retry: NodeJS.Timeout | null = null;
  /** Set by `stop()` and cleared by `start()`: a build that sees it ends, and none arms the retry, so stopping is final. */
  private stopped = false;

  constructor(
    private readonly store: BrainStore,
    private readonly logger: Logger = silentLogger,
    private readonly now: () => number = Date.now,
    readonly index: MemoryIndex = new SearchableMapIndex(),
  ) {}

  /** Starts listening to the store's writes, builds the index from it and checks it every 10 minutes. Resolves when the first build is done. */
  start(): Promise<void> {
    this.stopped = false;
    this.unsubscribe ??= this.store.onChange((ids) => this.changed(ids));
    this.unsubscribeWeight ??= this.store.onWeight((c) => this.weightChanged(c));
    this.timer ??= setInterval(() => void this.check().catch(() => undefined), CHECK_EVERY_MS);
    this.timer.unref?.();
    return this.rebuild();
  }

  /** Stops listening and checking. A build in progress ends at its next step. */
  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.unsubscribeWeight?.();
    this.unsubscribeWeight = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  status(): IndexStatus {
    return { state: this.state, ...this.index.stats() };
  }

  /** Empties the index and builds it again from the store, with the `indexing` answer meanwhile. A build that is running is the one waited for. */
  rebuild(): Promise<void> {
    this.building ??= this.build().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  private async build(): Promise<void> {
    const began = Date.now();
    this.state = 'building';
    this.onState();
    this.index.clear();
    let sliceStart = Date.now();
    const yielding = async (): Promise<void> => {
      if (Date.now() - sliceStart < SLICE_MS) return;
      await turn();
      sliceStart = Date.now();
    };
    try {
      this.applyRule(await this.store.weightSettings());
      for (let after = 0; ; ) {
        const page = await this.store.indexBatch(after, BATCH);
        if (this.stopped) return;
        for (const m of page.items) {
          if (this.stopped) return;
          this.index.put(m);
          await yielding();
        }
        if (page.next === null) break;
        after = page.next;
        await turn();
        sliceStart = Date.now();
      }
      for (const e of await this.allEdges()) this.index.link(e.fromId, e.toId);
      if (this.stopped) return;
    } catch (err) {
      // The index is not trusted: a search says `indexing` until the next build, which the check starts.
      this.logger.error('brain.index_build_failed', `podium: the brain's search index could not be built: ${(err as Error).message}`, { reason: (err as Error).message });
      this.state = 'building';
      if (this.stopped) throw err;
      if (this.retry) clearTimeout(this.retry);
      this.retry = setTimeout(() => void this.rebuild().catch(() => undefined), RETRY_BUILD_MS);
      this.retry.unref?.();
      throw err;
    }
    this.state = 'ready';
    this.onState();
    this.lastBuildMs = Date.now() - began;
    const { memories, postings, capped, trimmed } = this.index.stats();
    this.logger.info('brain.index_built', `podium: the brain's search index holds ${memories} memories`, { memories, postings, capped, trimmed, ms: this.lastBuildMs });
    // What changed while it built is read again now, and each memory is as the store has it.
    const dirty = [...this.dirty];
    this.dirty.clear();
    if (dirty.length > 0) await this.serial(() => this.refresh(dirty, false));
  }

  private async allEdges(): Promise<{ fromId: string; toId: string }[]> {
    const out: { fromId: string; toId: string }[] = [];
    for (let after = 0; ; ) {
      const page = await this.store.supersedesEdges(after, 2000);
      out.push(...page.items);
      if (page.next === null) return out;
      after = page.next;
    }
  }

  /** The store's listener: runs after a write committed and resolves before the write does. It never rejects: a failure is logged, and the check starts. */
  private changed(ids: string[]): Promise<void> {
    if (this.state !== 'ready') {
      for (const id of ids) this.dirty.add(id);
      return Promise.resolve();
    }
    return this.serial(() => this.refresh(ids, false));
  }

  private applyRule(s: WeightSettings): void {
    this.index.setWeightRule({ halfLifeMs: s.halfLifeDays * DAY_MS, useCap: s.useCap });
  }

  /**
   * The store's weight listener (SPEC 13.4): a use or a vote set these memories' weights, or the Admin changed the amounts. Only the weight is read again, never the text, so a use or a vote does not index the text again.
   * While the index builds, the memories named are read again when it is done, with their text, as any write is.
   */
  private weightChanged(c: WeightChange): Promise<void> {
    if (c.settings) this.applyRule(c.settings);
    if (this.state !== 'ready') {
      // A memory the build has put already holds the weight it read then: it is read again when the build is done.
      for (const id of c.ids) this.dirty.add(id);
      return Promise.resolve();
    }
    return this.serial(async () => {
      for (let i = 0; i < c.ids.length; i += WEIGHT_BATCH) {
        for (const w of await this.store.weightsOf(c.ids.slice(i, i + WEIGHT_BATCH))) {
          if (w.weight) this.index.setWeight(w.id, w.weight);
          else this.index.forgetWeight(w.id);
        }
      }
    }).catch((err) => {
      // The index's weights are not trusted: read every one again, which the check does through the rev of each memory only when its text changed, so a rebuild is the sure way.
      this.logger.error('brain.index_weight_failed', `podium: the search index could not set a weight: ${(err as Error).message}`, { reason: (err as Error).message });
      void this.rebuild().catch(() => undefined);
    });
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Reads each memory again by id through `Storage` and puts it in the index as the store has it, with the edges it has, or takes it out when the store says it is not to be searched (the trash, a tombstone, gone).
   * An update keeps the change counter it applied, so one that is older than the index's is ignored. `force` puts a memory back whatever the counter, for the check.
   */
  private async refresh(ids: string[], force: boolean): Promise<void> {
    let failed = 0;
    for (const id of new Set(ids)) {
      try {
        const m: IndexedMemory | null = await this.store.indexedMemory(id);
        if (m) this.index.put(m, { force });
        else this.index.remove(id);
        // The edges at either end are read again with it; the other end is held or not, and an edge only counts when both are.
        this.index.unlink(id);
        // Only an edge whose other end is held, as the build and the store's own list have it: an edge to a trashed memory held here would differ from the store at every check. The other end links it when it is put back.
        if (m) for (const e of await this.store.edgesOf(id)) if (e.kind === 'supersedes' && this.index.revOf(e.fromId === id ? e.toId : e.fromId) !== undefined) this.index.link(e.fromId, e.toId);
      } catch {
        failed += 1;
      }
    }
    if (failed > 0) {
      this.logger.error('brain.index_update_failed', `podium: ${failed} of ${new Set(ids).size} memories could not be read again for the search index`, { failed, count: new Set(ids).size });
      // Something was missed: look at everything soon, not in ten minutes. A check (`force`) that fails to read a memory again does not start another at once, or one unreadable memory would keep them running back to back; the timer's next check tries again.
      if (!force) void this.check().catch(() => undefined);
    }
  }

  /**
   * Compares each memory's change counter and each `supersedes` edge the index holds with the store's, in batches. A mismatch is a defect: those memories are read again, or the index is rebuilt with the banner when there are many.
   * Resolves with the counts, which are also logged, never a memory.
   */
  check(): Promise<{ mismatched: number; extra: number; edges: number; rebuilt: boolean }> {
    if (this.state !== 'ready') return Promise.resolve({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    return this.serial(async () => {
      const held = this.index.revs();
      const stale: string[] = [];
      const seen = new Set<string>();
      for (let after = 0; ; ) {
        const page = await this.store.indexRevs(after, 2000);
        for (const r of page.items) {
          seen.add(r.id);
          if (held.get(r.id) !== r.rev) stale.push(r.id);
        }
        if (page.next === null) break;
        after = page.next;
        await turn();
      }
      const extra = [...held.keys()].filter((id) => !seen.has(id));
      const stored = await this.allEdges();
      const storedKeys = new Set(stored.map(edgeKey));
      const heldEdges = this.index.links();
      const wrongEnds = new Set<string>();
      for (const e of heldEdges) if (!storedKeys.has(edgeKey(e))) (wrongEnds.add(e.fromId), wrongEnds.add(e.toId));
      const heldKeys = new Set(heldEdges.map(edgeKey));
      for (const e of stored) if (!heldKeys.has(edgeKey(e))) (wrongEnds.add(e.fromId), wrongEnds.add(e.toId));
      const total = stale.length + extra.length + wrongEnds.size;
      if (total === 0) return { mismatched: 0, extra: 0, edges: 0, rebuilt: false };
      this.logger.warn('brain.index_drift', 'podium: the brain search index differed from the store and is being put right', { mismatched: stale.length, extra: extra.length, edges: wrongEnds.size });
      if (total > REBUILD_AT) {
        void this.rebuild().catch(() => undefined);
        return { mismatched: stale.length, extra: extra.length, edges: wrongEnds.size, rebuilt: true };
      }
      await this.refresh([...stale, ...extra, ...wrongEnds], true);
      return { mismatched: stale.length, extra: extra.length, edges: wrongEnds.size, rebuilt: false };
    });
  }

  /**
   * A search for `reader`: the ranked candidates, each page re-checked through `Storage` with the access rules of SPEC 13.3, so a stale or wrong index can miss a memory and cannot show one the reader may not read.
   * Rejects with `IndexingError` while the index builds, and with a `BrainError` `invalid` for a cursor that is not one a search gave.
   */
  async search(reader: BrainReader, req: SearchRequest): Promise<SearchPage> {
    if (this.state !== 'ready') throw new IndexingError();
    const limit = Math.min(PAGE_MAX, Math.max(1, Math.trunc(req.limit ?? PAGE_DEFAULT)));
    const cursor = req.cursor === undefined ? undefined : decode(req.cursor);
    const at = cursor?.t ?? this.now();
    const q = {
      reader,
      query: req.query.slice(0, QUERY_CHARS_MAX),
      at,
      ...(req.type !== undefined ? { type: req.type } : {}),
      ...(req.kind !== undefined ? { kind: req.kind } : {}),
      ...(req.globalOnly ? { globalOnly: true } : {}),
      ...(req.tags && req.tags.length > 0 ? { tags: req.tags.slice(0, TAGS_MAX) } : {}),
      ...(req.reference !== undefined ? { reference: requiredReference(req.reference.slice(0, REFERENCE_MAX)) } : {}),
      ...(req.exclude ? { exclude: req.exclude } : {}),
    };
    let after = cursor ? { score: cursor.s, changed: cursor.c, id: cursor.i } : undefined;
    const kept: { candidate: Candidate; summary: MemorySummary }[] = [];
    let refused = 0;
    let exhausted = false;
    for (let round = 0; round < ROUNDS && kept.length <= limit; round++) {
      const page = this.index.search({ ...q, ...(after ? { after } : {}), limit: limit + 1 - kept.length });
      const summaries = new Map((await this.store.readableSummaries(reader, page.candidates.map((c) => c.id))).map((s) => [s.id, s]));
      for (const candidate of page.candidates) {
        after = { score: candidate.score, changed: candidate.changed, id: candidate.id };
        const summary = summaries.get(candidate.id);
        if (summary) kept.push({ candidate, summary });
        else refused += 1;
      }
      if (!page.more) {
        exhausted = true;
        break;
      }
    }
    // A refusal the first cut should have made is a stale index: counted and logged, never a memory.
    if (refused > 0) this.logger.warn('brain.search_refused', 'podium: the store refused candidates the brain search index returned', { refused });
    const items = await this.itemsOf(reader, kept.slice(0, limit), at);
    const more = kept.length > limit || !exhausted;
    const last = kept.length > limit ? kept[limit - 1]!.candidate : after;
    return { items, more, cursor: more && last ? encode({ t: at, s: last.score, c: last.changed, i: last.id }) : null };
  }

  /** The items of a page, with the weight at the query's time and what supersedes each, the edges checked through `Storage` too (a memory the reader may not read is not named). */
  private async itemsOf(reader: BrainReader, kept: { candidate: Candidate; summary: MemorySummary }[], at: number): Promise<SearchItem[]> {
    const items: SearchItem[] = [];
    for (const { summary } of kept) {
      const claimed = this.index.supersededBy(summary.id);
      let supersededBy: string[] = [];
      let supersededByNames: string[] = [];
      if (claimed.length > 0) {
        const edges = new Set((await this.store.edgesOf(summary.id)).filter((e) => e.kind === 'supersedes' && e.toId === summary.id).map((e) => e.fromId));
        const readable = new Map((await this.store.readableSummaries(reader, claimed.filter((id) => edges.has(id)).slice(0, 200))).map((s) => [s.id, s.name]));
        supersededBy = claimed.filter((id) => readable.has(id));
        supersededByNames = supersededBy.map((id) => readable.get(id)!);
      }
      items.push({ ...summary, weight: Math.round(this.index.weightAt(summary.id, at) * 100) / 100, supersededBy, supersededByNames });
    }
    return items;
  }

  /** The summaries of these memories that the reader may read, for the links of a memory that was opened (#1398, SPEC 13.2). From a store method under the access rules, the first 50 at most. */
  summaries(reader: BrainReader, ids: string[]): Promise<MemorySummary[]> {
    return this.store.readableSummaries(reader, ids.slice(0, PAGE_MAX));
  }

  /** The tags the reader can see, with how many memories carry each. From a store method under the access rules, never from the index. */
  tags(reader: BrainReader): Promise<TagCount[]> {
    return this.store.tagCounts(reader);
  }
}
