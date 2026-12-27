// Admin > Memories (#1403, SPEC 13.3, 13.8 and 13.11, DECISIONS 82 and 83): the Admin's routes over the brain's memories, under `/api/admin/brain`, behind the unlocked Admin session like the rest of Admin.
// An Admin reads and deletes and never edits, and never reads in silence (PROJECT.md "An Admin Never Reads in Silence"):
// - a person's own memories (their list, one memory) are a told read: the person is told in the console and in `podium-reporter`, a person with no live session is owed it, and the read is recorded first, with a
//   confirmation before it;
// - a project's memories, its log, or a delete or purge, are a maintainer's act when the Admin is a member of the project (logged, no one told) and a told read when not (confirmed first, the maintainers told, with
//   none its members and the other Admins);
// - a delete trashes with a reason and a purge removes every copy for an exposed secret, both told in those words. Neither returns text;
// - there is no search or tag filter over a person's memories, no edit of one, and no route here that returns a memory query (SPEC 13.13: `owner-only`). A project's memories can be searched (#1587): the words searched for
//   are kept, for the project's maintainers (in the notice, the project's memory log and the Admin log) and for the Admin who searched (the Admin log), and nowhere else (DECISIONS 82).
// Every answer here is words, counts and times, and for a read the content the Admin was told of. No log line, record or error holds a memory's text; the only words a person typed that one holds are those of a search of a project.
import type { Request, RequestHandler, Response, Router } from 'express';
import { asyncHandler, type NamedParams } from '../fleet/asyncHandler.js';
import { MEMORY_ID } from '../fleet/brainCall.js';
import { newestOf, type ChatViewer } from '../fleet/chatTypes.js';
import { REASON_MAX } from '../fleet/memoryReadWords.js';
import type { MemoryAudience, MemoryOwner, MemoryReads, RecordRow } from '../fleet/memoryReads.js';
import type { ProjectReads } from '../fleet/projectReads.js';
import { secretPatternNames } from '../fleet/secretPatterns.js';
import type { AuditedBrain, Toucher } from '../brain/memoryLog.js';
import { IndexingError, PAGE_MAX, type SearchPage, type SearchRequest } from '../brain/brainSearch.js';
import { BRAIN_LIMIT_RANGES, brainLimitError, flagReasonTip, limitsOf, trashEndsAt, type BrainActor, type BrainLimits, type BrainReader, type ListSort, type ListedMemory, type LogEntry, type MemoryRow, type MemoryView, type ReadableList, type VersionRow } from '../storage/brainRows.js';
import type { PageIn, Paged } from '../storage/rows.js';
import { MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE } from '../storage/rows.js';
import type { BrainStore, PeopleStoreApi, ProjectStoreApi } from '../storage/types.js';
import type { Fields, Logger } from '../logging/logger.js';

/** What the Admin routes of the memories reach in the server: the reads and their notices, the audited store and the clock of the weights. */
export interface BrainAdminDeps {
  memoryReads: MemoryReads;
  projectReads: ProjectReads;
  /** The store a route reaches a memory through: each touch is an entry in the memory log with the Admin as the toucher. */
  brainFor(who: Toucher): AuditedBrain;
  /** The memories `reader` may read, as an Admin's list shows them: the names, descriptions and tags, no body. Each is a touch in the memory log with the Admin as the toucher. */
  adminMemoryList(who: Toucher, reader: BrainReader, q: ReadableList, page: Partial<PageIn>, weightOf?: (id: string) => number): Promise<Paged<ListedMemory>>;
  /**
   * A search of a project's memories for an Admin (#1587), through the one index and ranking the reporter's search uses, with the entry in the memory log that holds `typed`, the words searched for. Reads only what `reader`
   * may read, so only the project's memories, never a person's own, and shows a memory only for a word its name, description or tags hold.
   */
  adminMemorySearch(who: Toucher, projectId: number, reader: BrainReader, req: SearchRequest, typed: string): Promise<SearchPage>;
  /** One memory with its current text, and its versions (who wrote each and when, no text). One `open` in the memory log, with the Admin as the toucher. */
  adminMemoryOpen(who: Toucher, id: string): Promise<{ view: MemoryView | undefined; versions: VersionRow[] }>;
  /** One memory with its current text, with no entry in the memory log: what the links of a memory the Admin has not yet said yes to are found in (#1850). Nothing of it is sent but what a recorded read allows. */
  adminMemoryPeek(id: string): Promise<MemoryView | undefined>;
  /** A memory's weight now, as the index holds it. */
  weightAt(id: string): number;
  /** Writes the memory log's held entries, so a log read shows what was just done. */
  flush(): Promise<void>;
  /** Whether the Admin's Brain flag is on. */
  brainOn(): boolean;
}

export interface MemoryAdminDeps {
  router: Router;
  brain: BrainAdminDeps;
  store: Pick<BrainStore, 'weightSettings' | 'setWeightSettings' | 'brainLimits' | 'setBrainLimits'> | undefined;
  people: PeopleStoreApi;
  projects: ProjectStoreApi;
  now: () => number;
  audit: (req: Request, kind: string, detail: string, fields?: Fields) => Promise<void>;
  adminRef: (req: Request<NamedParams>) => Promise<{ name: string; id: number | null }>;
  logger: Logger;
}

const NO_NAMED_ADMIN = 'the admin secret names no Admin to tell the person or the maintainers of: sign in with your own name and token';
const SORT_DIRS = ['asc', 'desc'] as const;
/** The sorts of one person's list: a date, or the state (SPEC 13.3, DECISIONS 83). Nothing else, so no weight, name or use is a way to look through them. */
const PERSON_SORTS = ['changed', 'created', 'state'] as const;
/** The sorts of a project's list for an Admin: the dates of the person's list, and for a member (a maintainer) the weight and the last use too. */
const PROJECT_SORTS = ['changed', 'created', 'used', 'weight'] as const;
/** The most people one page of counts reads when it sorts by a count, which needs every person's. */
const MAX_COUNTED = 1000;
const PEOPLE_SORTS = ['name', 'memories', 'trashed'] as const;

/** The most characters an Admin's search of a project's memories may have: what is kept, and shown to the maintainers, is the words as typed. */
const SEARCH_MAX = 100;
/** The most tags one search may name with `#`. */
const SEARCH_TAGS_MAX = 5;
/** A link to another memory in a memory's text, by its id (SPEC 13.2). */
const MEMORY_LINK = /\[\[id:([0-9a-f-]+)\]\]/g;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** A refusal found while a request is read, answered with its status and `code` (SPEC 13.11). */
class Refusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** A control character other than a tab, a line feed and a carriage return. */
const isControl = (c: string): boolean => {
  const n = c.charCodeAt(0);
  return (n < 32 && n !== 9 && n !== 10 && n !== 13) || n === 127;
};

const num = (v: unknown, fallback: number): number => (typeof v === 'string' && /^\d{1,9}$/.test(v) ? Number(v) : fallback);

/** The page of a list request: from 1, at most 100 rows and 50 unless it says. */
function pageOf(req: Request<NamedParams>): { page: number; size: number } {
  const size = Math.min(Math.max(num(req.query.pageSize, DEFAULT_PAGE_SIZE), 1), MAX_PAGE_SIZE);
  return { page: Math.max(num(req.query.page, 1), 1), size };
}

/** A window of a list the database pages by whole pages: rows `lo` to `hi` (exclusive) of a list of `total`, from at most two pages of `size`. */
async function windowOf<T>(fetch: (page: number, size: number) => Promise<Paged<T>>, size: number, lo: number, hi: number): Promise<T[]> {
  if (hi <= lo) return [];
  const first = Math.floor(lo / size);
  const out: T[] = [];
  for (let p = first; p <= Math.floor((hi - 1) / size); p++) out.push(...(await fetch(p + 1, size)).rows);
  return out.slice(lo - first * size, hi - first * size);
}

/** A list read in order from one or more lists the database pages: `n` rows each, in the order they are listed, or from the end when `reverse`. */
interface Segment {
  n: number;
  fetch: (page: number, size: number) => Promise<Paged<ListedMemory>>;
  reverse: boolean;
}

/** Rows `lo` to `hi` (exclusive) of the segments one after the other. */
async function rowsOf(segs: Segment[], size: number, lo: number, hi: number): Promise<ListedMemory[]> {
  const out: ListedMemory[] = [];
  let start = 0;
  for (const s of segs) {
    const a = Math.max(lo, start) - start;
    const b = Math.min(hi, start + s.n) - start;
    if (b > a) out.push(...(s.reverse ? (await windowOf(s.fetch, size, s.n - b, s.n - a)).reverse() : await windowOf(s.fetch, size, a, b)));
    start += s.n;
  }
  return out;
}

/**
 * The trash reason as any Admin answer carries it (#1697): not a requester's, which `trashed_by` marks `:request`. Those words are the sender's own, and only the request, whose reading is told to them, shows them to an
 * Admin. It holds for an Admin who is a member too, whose read tells nobody.
 */
const adminTrashReason = (m: Pick<MemoryRow, 'trashReason' | 'trashedBy'>): { trashReason?: string } => (m.trashReason === null || m.trashedBy?.endsWith(':request') ? {} : { trashReason: m.trashReason });

export function mountMemoryAdminRoutes(d: MemoryAdminDeps): void {
  const { router, brain, store, people, projects, now, adminRef, logger } = d;
  const noStore: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
  router.use('/brain', noStore);

  /** The Admin as a viewer: the name shown, and the Admin's `people.id`. The admin secret has none. */
  const viewerOf = async (req: Request<NamedParams>): Promise<ChatViewer> => {
    const ref = await adminRef(req);
    return { name: ref.name, actor: ref.name, admin: true, personId: ref.id };
  };
  /** The Admin as a viewer who names a person to tell; the admin secret is refused with `admin-read-needs-notice`. */
  const named = async (req: Request<NamedParams>): Promise<ChatViewer & { personId: number }> => {
    const v = await viewerOf(req);
    if (v.personId === null) throw new Refusal(403, 'admin-read-needs-notice', NO_NAMED_ADMIN);
    return v as ChatViewer & { personId: number };
  };
  const idOf = (v: unknown): number | null => (typeof v === 'string' && /^\d{1,12}$/.test(v) && Number(v) > 0 ? Number(v) : null);
  const memoryIdOf = (v: unknown): string => {
    if (typeof v === 'string' && MEMORY_ID.test(v)) return v;
    throw new Refusal(404, 'not-found', 'No such memory');
  };
  /** The Admin as the author a store records a delete with: their name then and their id (the admin secret has none). */
  const actorOf = (v: ChatViewer): BrainActor => ({ kind: 'person', id: String(v.personId ?? 0), name: v.name });

  /** Runs a route's work and answers a refusal with its status and `code`. */
  const run = (work: (req: Request<NamedParams>, res: Response) => Promise<void>): RequestHandler<NamedParams> => asyncHandler(async (req, res) => {
    try {
      await work(req, res);
    } catch (err) {
      if (!(err instanceof Refusal)) throw err;
      res.status(err.status).json({ ok: false, error: err.message, code: err.code, ...err.extra });
    }
  });

  const personOf = async (raw: unknown): Promise<{ id: number; name: string }> => {
    const id = idOf(raw);
    const p = id === null ? undefined : await people.getPerson(id);
    if (!p) throw new Refusal(404, 'not-found', 'No such person');
    return { id: p.id, name: p.name };
  };
  const projectOf = async (raw: unknown): Promise<{ id: number; name: string }> => {
    const id = idOf(raw);
    const p = id === null ? undefined : await projects.get(id);
    if (!p) throw new Refusal(404, 'not-found', 'No such project', { code: 'not-found' });
    return { id: p.id, name: p.name };
  };

  /** The names of who a read tells, at most five, and how many more. */
  const toldWords = (a: MemoryAudience): { names: string[]; more: number } => ({ names: a.people.slice(0, 5).map((p) => p.name), more: Math.max(0, a.people.length - 5) });

  /**
   * The confirmation before a told read (SPEC 13.8): it names who will be told and what they will see, and the read is not made until the request carries `confirm=1`. An Admin who reads as a maintainer, or their own, is
   * not asked.
   */
  const confirmed = (req: Request<NamedParams>, a: MemoryAudience, what: string, flagReason = false, also: unknown[] = []): void => {
    if ((a.quiet && also.length === 0) || req.query.confirm === '1') return;
    throw new Refusal(409, 'confirm', `${what} is a read the people it belongs to are told of. Send the request again with confirm=1 once the Admin has said yes.`, {
      confirm: {
        who: toldWords(a), console: `${a.console}.`, reporter: a.reporter, sessions: a.sessions, empty: a.empty, noSession: a.people.length > 0 && a.sessions === 0, ...(flagReason ? { flagReason: true } : {}),
        ...(a.quiet ? { quiet: true } : {}), ...(also.length > 0 ? { also } : {}),
      },
    });
  };

  /** A read that could not be recorded is not made. */
  const recorded = async (work: () => Promise<unknown>): Promise<void> => {
    try {
      await work();
    } catch (err) {
      logger.error('brain.read_not_recorded', `podium: an Admin read of memories could not be recorded: ${(err as Error).message}`, { reason: (err as Error).message });
      throw new Refusal(503, 'not-recorded', 'This read cannot be recorded, so it was not made.');
    }
  };

  /** The memories' project names, for a list that names where each is. */
  const projectNames = async (ids: Iterable<number | null>): Promise<Map<number, string>> => {
    const out = new Map<number, string>();
    for (const id of new Set(ids)) if (id !== null) out.set(id, (await projects.get(id))?.name ?? '');
    return out;
  };

  // ---- settings: the Brain flag's neighbours (SPEC 13.9) -------------------------------------------------------------------------------------------------------------------------------------------

  // The weight amounts and the limits. The Brain flag itself is the feature flag of Admin > Settings (`PUT /api/admin/settings`, `features`): the same switch, which the page asks a confirmation for before it sends.
  /** What each limit may be set to, from the one list the store checks against, so a page never repeats it (#1584). */
  const RANGES = Object.fromEntries(Object.entries(BRAIN_LIMIT_RANGES).map(([k, r]) => [k, { min: 1, max: r.max }]));
  /** The limits now: the Admin's changes over the defaults (#1584). */
  const limitsNow = (): Promise<BrainLimits> => (store ? store.brainLimits() : Promise.resolve(limitsOf()));

  router.get('/brain/settings', run(async (_req, res) => {
    res.json({ ok: true, on: brain.brainOn(), weights: store ? await store.weightSettings() : null, limits: await limitsNow(), ranges: RANGES });
  }));

  /** The one object a settings change names, or none; anything else that is not an object is refused. */
  const objectField = (v: unknown, what: string): Record<string, unknown> | undefined => {
    if (v === undefined) return undefined;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Refusal(400, 'invalid', `${what} must give the amounts to change`);
    return v as Record<string, unknown>;
  };

  // A change names `weights`, `limits` or both. Each is checked before either is saved, so a refusal of one saves neither (the weights are checked by the store, the limits here first).
  router.put('/brain/settings', run(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const w = objectField(body.weights, 'weights');
    const l = objectField(body.limits, 'limits');
    if (!store || (w === undefined && l === undefined)) throw new Refusal(400, 'invalid', 'weights or limits must give the amounts to change');
    if (l !== undefined) {
      const keys = Object.keys(l);
      if (keys.length === 0) throw new Refusal(400, 'invalid', 'limits must give the amounts to change');
      for (const k of keys) {
        if (!Object.hasOwn(BRAIN_LIMIT_RANGES, k)) throw new Refusal(400, 'invalid', `unknown limit: ${k}`);
        const err = brainLimitError(k as keyof BrainLimits, l[k]);
        if (err) throw new Refusal(400, 'invalid', err);
      }
    }
    let weights: Awaited<ReturnType<typeof store.weightSettings>> | undefined;
    let more = false;
    if (w !== undefined) {
      const out = await store.setWeightSettings(w, now());
      if (!out.ok) throw new Refusal(400, 'invalid', out.error);
      const changed = (Object.keys(out.settings) as (keyof typeof out.settings)[]).filter((k) => out.settings[k] !== out.before[k]);
      await d.audit(req, 'brain_weights_changed', `Brain weight settings changed: ${changed.length > 0 ? changed.map((k) => `${k} ${out.before[k]} to ${out.settings[k]}`).join(', ') : 'none'}`, { changed: changed.join(',') });
      weights = out.settings;
      more = out.more;
    }
    if (l !== undefined) {
      const out = await store.setBrainLimits(l, now());
      if (!out.ok) throw new Refusal(400, 'invalid', out.error);
      const changed = (Object.keys(out.limits) as (keyof BrainLimits)[]).filter((k) => out.limits[k] !== out.before[k]);
      await d.audit(req, 'brain_limits_changed', `Brain limits changed: ${changed.length > 0 ? changed.map((k) => `${k} ${out.before[k]} to ${out.limits[k]}`).join(', ') : 'none'}`, { changed: changed.join(',') });
    }
    res.json({ ok: true, weights: weights ?? (await store.weightSettings()), more, limits: await limitsNow(), ranges: RANGES });
  }));

  // ---- people, with counts only (SPEC 13.3: "A person's counts: reads, not content") ----------------------------------------------------------------------------------------------------------

  router.get('/brain/people', run(async (req, res) => {
    const sort = typeof req.query.sort === 'string' && (PEOPLE_SORTS as readonly string[]).includes(req.query.sort) ? (req.query.sort as (typeof PEOPLE_SORTS)[number]) : 'name';
    if (req.query.sort !== undefined && sort !== req.query.sort) throw new Refusal(400, 'invalid', `sort must be one of: ${PEOPLE_SORTS.join(', ')}`);
    if (req.query.dir !== undefined && !(SORT_DIRS as readonly unknown[]).includes(req.query.dir)) throw new Refusal(400, 'invalid', 'dir must be asc or desc');
    const dir = req.query.dir === 'desc' ? 'desc' : 'asc';
    const { page, size } = pageOf(req);
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    // One store call counts the whole page of people (#1584), or every person read when the sort is by a count.
    const rowsOf = async (list: { id: number; name: string; revokedAt: number | null }[]) => {
      const counted = new Map((await brain.brainFor({ personId: null }).personMemoryCounts(list.map((p) => p.id))).map((c) => [c.personId, c]));
      return list.map((p) => ({ id: p.id, name: p.name, revoked: p.revokedAt !== null, memories: counted.get(p.id)?.memories ?? 0, trashed: counted.get(p.id)?.trashed ?? 0 }));
    };
    if (sort === 'name') {
      const got = await people.list({ q, sort: 'name', dir, page, pageSize: size });
      return void res.json({ ok: true, total: got.total, page: got.page, pageSize: got.pageSize, sort, dir, rows: await rowsOf(got.rows) });
    }
    // A count has to be known for every person to order by it, so the people are read once, at most MAX_COUNTED of them.
    const got = await people.list({ q, sort: 'name', dir: 'asc', page: 1, pageSize: MAX_COUNTED });
    const all = await rowsOf(got.rows);
    const sign = dir === 'asc' ? 1 : -1;
    all.sort((a, b) => sign * (a[sort] - b[sort]) || a.name.localeCompare(b.name));
    res.json({ ok: true, total: got.total, page, pageSize: size, sort, dir, rows: all.slice((page - 1) * size, page * size), ...(got.total > all.length ? { counted: all.length } : {}) });
  }));

  // ---- a person's memories: a told read ----------------------------------------------------------------------------------------------------------------------------------------------------

  /** A listed memory as the Admin gets it: where it is and what it says, no body, no weight, no use. */
  const personRow = (m: ListedMemory, names: Map<number, string>, limits: BrainLimits) => ({
    id: m.id, project: m.projectId === null ? null : { id: m.projectId, name: names.get(m.projectId) ?? '' }, type: m.type, state: m.state, name: m.name, description: m.description, tags: m.tags,
    createdAt: m.createdAt, updatedAt: m.updatedAt, checkedAt: m.checkedAt,
    ...(m.trashedAt === null ? {} : { trashedAt: m.trashedAt, trashedByName: m.trashedByName, endsAt: trashEndsAt(m.trashedAt, limits), ...adminTrashReason(m) }),
  });

  router.get('/brain/people/:personId/memories', run(async (req, res) => {
    const me = await named(req);
    const owner = await personOf(req.params.personId);
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'changed';
    if (!(PERSON_SORTS as readonly string[]).includes(sort)) throw new Refusal(400, 'invalid', `A person's list sorts by ${PERSON_SORTS.join(', ')} only: there is no search or filter over it`);
    for (const f of ['q', 'tag', 'type', 'kind', 'project', 'search']) if (req.query[f] !== undefined) throw new Refusal(400, 'invalid', `There is no ${f} over a person's memories: an Admin sorts the list by a date or by state only`);
    if (req.query.dir !== undefined && !(SORT_DIRS as readonly unknown[]).includes(req.query.dir)) throw new Refusal(400, 'invalid', 'dir must be asc or desc');
    const dir = req.query.dir === 'asc' ? 'asc' : 'desc';
    const { page, size } = pageOf(req);
    const audience = await brain.memoryReads.audience(me, { kind: 'personal', owner });
    confirmed(req, audience, `Opening ${owner.name}’s memories`);
    const reader = { personId: owner.id, projectId: null, memberOf: [] as number[], console: true };
    const as = { personId: me.personId };
    // The whole list is one order by a date, in every state; a state sort lists the live memories and Recently deleted one after the other. Each is read through the database's own pages.
    const states = ['active', 'flagged', 'trashed'] as const;
    const everyone = (p: number, s: number) => brain.adminMemoryList(as, reader, { sort: sort === 'created' ? 'created' : 'changed', kind: 'personal', states: [...states] }, { page: p, pageSize: s });
    const live = (p: number, s: number) => brain.adminMemoryList(as, reader, { sort: 'changed', kind: 'personal' }, { page: p, pageSize: s });
    const trashed = (p: number, s: number) => brain.adminMemoryList(as, reader, { sort: 'trashed', states: ['trashed'], kind: 'personal' }, { page: p, pageSize: s });
    const [nLive, nTrashed] = await Promise.all([live(1, 1).then((x) => x.total), trashed(1, 1).then((x) => x.total)]);
    const total = nLive + nTrashed;
    const lo = (page - 1) * size;
    const hi = Math.min(lo + size, total);
    const segs: Segment[] = sort === 'state'
      ? (dir === 'asc' ? [{ n: nLive, fetch: live, reverse: false }, { n: nTrashed, fetch: trashed, reverse: false }] : [{ n: nTrashed, fetch: trashed, reverse: false }, { n: nLive, fetch: live, reverse: false }])
      : [{ n: total, fetch: everyone, reverse: dir === 'asc' }];
    const rowsIn = await rowsOf(segs, size, lo, hi);
    const names = await projectNames(rowsIn.map((m) => m.projectId));
    const limits = await limitsNow();
    // Recorded before anything is sent. The page is looked at first so the record holds what it included: a memory changed since the last look is a read of something else (DECISIONS 98).
    await recorded(() => brain.memoryReads.readPersonal(me, owner, 'list', false, { newest: newestOf(rowsIn, (m) => m.updatedAt) }));
    res.json({ ok: true, person: owner, total, page, pageSize: size, sort, dir, counts: { memories: nLive, trashed: nTrashed }, rows: rowsIn.map((m) => personRow(m, names, limits)), told: toldWords(audience), sessions: audience.sessions });
  }));

  // The Admin's open read pings this every 15 seconds, so the person keeps seeing that it is being read. It records nothing new: a read that was never made is not kept alive.
  router.post('/brain/people/:personId/reading', run(async (req, res) => {
    const me = await named(req);
    const owner = await personOf(req.params.personId);
    const what = (req.body as { what?: unknown } | undefined)?.what ?? 'list';
    if (what !== 'list' && what !== 'name') throw new Refusal(400, 'invalid', 'what is list or name');
    if (me.personId !== owner.id) await brain.memoryReads.readPersonal(me, owner, what, true);
    res.json({ ok: true });
  }));

  // ---- one memory: a person's (a told read) or a project's (a maintainer's read, or a told one) ------------------------------------------------------------------------------------------------

  /** The memory an id names and whose it is, or `not-found`: an id that is none, a tombstone and a memory with no owner or project left are one answer. A tombstone has no text, so it is returned as such. */
  const ownerOfMemory = async (header: MemoryRow): Promise<MemoryOwner> => {
    if (header.kind === 'personal') {
      const owner = header.ownerId === null ? undefined : await people.getPerson(header.ownerId);
      if (!owner) throw new Refusal(404, 'not-found', 'No such memory');
      return { kind: 'personal', owner: { id: owner.id, name: owner.name } };
    }
    const project = header.projectId === null ? undefined : await projects.get(header.projectId);
    if (!project) throw new Refusal(404, 'not-found', 'No such memory');
    return { kind: 'project', project: { id: project.id, name: project.name } };
  };

  /** A memory's linked memories that someone other than the opened memory's own people owns: who they are, what was linked and when it last changed. */
  interface OtherOwner {
    owner: MemoryOwner;
    ids: string[];
    newest: number;
  }
  const ownerKey = (o: MemoryOwner): string => (o.kind === 'personal' ? `person:${o.owner.id}` : `project:${o.project.id}`);

  /**
   * The names of the memories a text links to (`[[id:…]]`, #1850), and whose they are when they are not the opened memory's own people's, whom the read of it already tells. A memory that is gone, or in Recently
   * deleted, is not named: the page says it was deleted, as the owner's does, and no one is told. Nothing here is a touch of a memory, and nothing is sent before the read is recorded.
   */
  const linksOf = async (admin: number, opened: MemoryOwner, selfId: string, view: MemoryView | undefined): Promise<{ names: Record<string, string>; others: OtherOwner[] }> => {
    const names: Record<string, string> = {};
    const others = new Map<string, OtherOwner>();
    const c = view?.current?.content;
    if (!c) return { names, others: [] };
    const b = brain.brainFor({ personId: admin });
    const ids = new Set([c.body, ...c.resources.map((r) => r.content)].flatMap((t) => [...t.matchAll(MEMORY_LINK)].map((m) => m[1]!)));
    // Its own link is its own name, part of the read of it.
    if (ids.delete(selfId)) names[selfId] = c.name;
    for (const id of ids) {
      if (!MEMORY_ID.test(id)) continue;
      const header = await b.memoryHeader(id);
      if (!header || header.state === 'trashed' || header.state === 'deleted') continue;
      let owner: MemoryOwner;
      try {
        owner = await ownerOfMemory(header);
      } catch (err) {
        if (err instanceof Refusal) continue;
        throw err;
      }
      const linked = await brain.adminMemoryPeek(id);
      if (!linked?.current) continue;
      names[id] = linked.current.content.name;
      const key = ownerKey(owner);
      if (key === ownerKey(opened)) continue;
      const other = others.get(key) ?? { owner, ids: [], newest: 0 };
      other.ids.push(id);
      other.newest = Math.max(other.newest, linked.updatedAt);
      others.set(key, other);
    }
    return { names, others: [...others.values()] };
  };
  /** Who each other owner's read tells, without the ones no one is told of (the Admin's own, or a project the Admin is a member of). */
  const audiencesOf = async (me: ChatViewer, others: OtherOwner[]) => {
    const all = await Promise.all(others.map(async (o) => ({ ...o, audience: await brain.memoryReads.nameAudience(me, o.owner) })));
    return all.filter((o) => !o.audience.quiet);
  };
  const whoseOf = (o: MemoryOwner): { scope: 'person' | 'project'; id: number; whose: string } =>
    o.kind === 'personal' ? { scope: 'person', id: o.owner.id, whose: o.owner.name } : { scope: 'project', id: o.project.id, whose: o.project.name };

  router.get('/brain/memories/:id', run(async (req, res) => {
    const me = await named(req);
    const id = memoryIdOf(req.params.id);
    const b = brain.brainFor({ personId: me.personId });
    const header = await b.memoryHeader(id);
    if (!header) throw new Refusal(404, 'not-found', 'No such memory');
    // A purged memory is a tombstone with no text: the page says so and reads nothing, so there is no one to tell.
    if (header.state === 'deleted') {
      return void res.json({ ok: true, memory: { id: header.id, kind: header.kind, state: 'deleted', deletedAt: header.deletedAt, deletedByName: header.deletedByName, reason: header.trashReason, code: header.deleteReason } });
    }
    const target = await ownerOfMemory(header);
    // A flagged memory is opened with the reasons its flaggers gave (#1586), so the read is a told one that says so: the confirmation, the notices and the record all carry "including why it was flagged", in one row.
    const flaggers = await b.flaggers(id);
    const withReason = flaggers.length > 0;
    const audience = await brain.memoryReads.audience(me, target, withReason);
    // A link into another person's or project's memories tells them too (#1850), in the one confirmation, made before anything is sent.
    const others = await audiencesOf(me, (await linksOf(me.personId, target, id, await brain.adminMemoryPeek(id))).others);
    confirmed(req, audience, withReason ? 'Opening this memory, including why it was flagged,' : 'Opening this memory', withReason, others.map((o) => ({
      ...whoseOf(o.owner), who: toldWords(o.audience), console: `${o.audience.console}.`, reporter: o.audience.reporter, sessions: o.audience.sessions, empty: o.audience.empty, noSession: o.audience.people.length > 0 && o.audience.sessions === 0,
    })));
    // The memory is read before the record and sent only after it, so the record is made from what is served: nothing is answered when it cannot be made.
    // Another memory is a read of something else and is told again; this one again is not, unless it was edited or flagged since (DECISIONS 98).
    const { view, versions } = await brain.adminMemoryOpen({ personId: me.personId }, id);
    const read = { items: [`m:${id}`], newest: newestOf([view?.updatedAt ?? 0, ...flaggers.map((f) => f.t)], (t) => t) };
    if (target.kind === 'personal') await recorded(() => brain.memoryReads.readPersonal(me, target.owner, withReason ? 'flagged-memory' : 'memory', false, read));
    else await recorded(() => brain.projectReads.note(me, target.project.id, withReason ? { kind: 'flag-reason' } : { kind: 'memories' }, false, read));
    if (!view?.current) throw new Refusal(404, 'not-found', 'No such memory');
    const c = view.current.content;
    // The names are those of the text being served, and each owner of one is recorded before any is sent.
    const links = await linksOf(me.personId, target, id, view);
    for (const o of links.others) {
      const seen = { items: o.ids.map((x) => `m:${x}`), newest: o.newest };
      const owner = o.owner;
      if (owner.kind === 'personal') await recorded(() => brain.memoryReads.readPersonal(me, owner.owner, 'name', false, seen));
      else await recorded(() => brain.projectReads.note(me, owner.project.id, { kind: 'memory-name' }, false, seen));
    }
    const alsoTold = (await audiencesOf(me, links.others)).map((o) => ({ ...whoseOf(o.owner), ...toldWords(o.audience) }));
    // A maintainer (an Admin who is a member) sees what a maintainer sees; anyone else sees no weight or votes (SPEC 13.8).
    const maintainer = target.kind === 'project' && audience.quiet;
    res.json({
      ok: true,
      memory: {
        id: view.id, kind: view.kind, person: target.kind === 'personal' ? target.owner : null, project: target.kind === 'project' ? target.project : (view.projectId === null ? null : { id: view.projectId, name: (await projects.get(view.projectId))?.name ?? '' }),
        type: c.type, state: view.state, name: c.name, description: c.description, body: c.body, tags: c.tags, createdAt: view.createdAt, updatedAt: view.updatedAt, checkedAt: view.checkedAt, writtenByName: view.writtenByName,
        resources: c.resources.map((r) => ({ id: r.id, name: r.name, description: r.description, content: r.content })),
        references: view.current.references,
        ...(maintainer ? { weight: round2(brain.weightAt(view.id)), lastUsed: view.lastUsed } : {}),
        ...(view.trashedAt === null ? {} : { trashedAt: view.trashedAt, trashedByName: view.trashedByName, endsAt: trashEndsAt(view.trashedAt, await limitsNow()), ...adminTrashReason(view) }),
      },
      versions: versions.map((v) => ({ id: v.id, t: v.t, authorKind: v.authorKind, authorName: v.authorName, current: v.id === view.versionId })),
      // Why each flagger flagged it, to an Admin who has confirmed the read (or reads as a maintainer): the full text, never logged (#1586, SPEC 13.11). Absent for a memory nobody flagged.
      ...(withReason ? { flaggedBy: flaggers.map((x) => ({ personId: x.personId, person: x.personName, at: x.t, reason: x.reason })) } : {}),
      // The names of the memories the text links to (#1850), and who besides the people above was told because one of them is theirs.
      linkNames: links.names,
      ...(alsoTold.length > 0 ? { alsoTold } : {}),
      told: toldWords(audience),
    });
  }));

  // The log of a project's memory: who touched it and how, never any text. A person's own memory has none here: its log is the person's (SPEC 13.13).
  // The words an Admin searched a project's memories for are in a project's log for its maintainers, and an Admin who is one (a member) reads them; any other Admin sees that a search was made and not what for (#1587, DECISIONS 82).
  const entries = (log: Paged<LogEntry>, withWords: boolean) => log.rows.map((e) => {
    // The names and request words the log keeps (#1680) are not given to an Admin here.
    const { loaded, query, memoryName: _name, version: _version, requestId: _requestId, request: _request, clearReason: _clearReason, ...rest } = e;
    return { ...rest, loaded: undefined, loadedCount: loaded === null ? null : loaded.length, ...(withWords && query !== undefined ? { query } : {}) };
  });
  const sendLog = (res: Response, log: Paged<LogEntry>, withWords = false): void => void res.json({ ok: true, total: log.total, page: log.page, pageSize: log.pageSize, entries: entries(log, withWords) });

  router.get('/brain/memories/:id/log', run(async (req, res) => {
    const me = await named(req);
    const b = brain.brainFor({ personId: me.personId });
    const header = await b.memoryHeader(memoryIdOf(req.params.id));
    if (!header || header.kind !== 'project' || header.projectId === null) throw new Refusal(404, 'not-found', 'No such memory');
    const target = await ownerOfMemory(header);
    if (target.kind !== 'project') throw new Refusal(404, 'not-found', 'No such memory');
    const audience = await brain.memoryReads.audience(me, target);
    confirmed(req, audience, 'Opening the log of this memory');
    await recorded(() => brain.projectReads.note(me, target.project.id, { kind: 'memory-log' }, false, { items: [`m:${header.id}`] }));
    await brain.flush();
    sendLog(res, await b.memoryLog(header.id, { page: pageOf(req).page, pageSize: pageOf(req).size }));
  }));

  // ---- a project's memories and log -------------------------------------------------------------------------------------------------------------------------------------------------------

  /**
   * The words of an Admin's search of a project's memories (#1587), or none: the words as typed with their spaces made one, at most SEARCH_MAX characters, with no control character and nothing that looks like a
   * secret, because the project's maintainers are shown them. A word that begins with `#` names a tag, the others are the words searched for.
   */
  const searchOf = (raw: unknown): { text: string; words: string; tags: string[] } | null => {
    if (raw === undefined) return null;
    if (typeof raw !== 'string') throw new Refusal(400, 'invalid', 'q is text');
    if ([...raw].some(isControl)) throw new Refusal(400, 'invalid', 'q holds a control character');
    const text = raw.replace(/\s+/g, ' ').trim();
    if (text === '') return null;
    if ([...text].length > SEARCH_MAX) throw new Refusal(400, 'invalid', `q is at most ${SEARCH_MAX} characters`);
    const found = secretPatternNames(text);
    if (found.length > 0) throw new Refusal(422, 'secret-found', `What you searched for looks like it holds a secret (${found.join(', ')}). The project's maintainers are shown it: search for other words.`);
    const parts = text.split(' ');
    // A memory's tags are stored in lower case, so `#Ops` names the tag `ops`.
    const tags = parts.filter((w) => w.length > 1 && w.length <= 61 && w.startsWith('#')).map((w) => w.slice(1).toLowerCase());
    if (tags.length > SEARCH_TAGS_MAX) throw new Refusal(400, 'invalid', `q names at most ${SEARCH_TAGS_MAX} tags`);
    return { text, words: parts.filter((w) => !(w.length > 1 && w.length <= 61 && w.startsWith('#'))).join(' '), tags };
  };

  router.get('/brain/projects/:id/memories', run(async (req, res) => {
    const me = await named(req);
    const project = await projectOf(req.params.id);
    const searching = searchOf(req.query.q);
    const sort = typeof req.query.sort === 'string' && searching === null ? req.query.sort : 'changed';
    const audience = await brain.memoryReads.audience(me, { kind: 'project', project });
    if (!(PROJECT_SORTS as readonly string[]).includes(sort) || (!audience.quiet && (sort === 'weight' || sort === 'used'))) throw new Refusal(400, 'invalid', `sort must be one of: ${(audience.quiet ? PROJECT_SORTS : PERSON_SORTS.filter((s) => s !== 'state')).join(', ')}`);
    if (req.query.type !== undefined && !['user', 'feedback', 'project', 'reference'].includes(String(req.query.type))) throw new Refusal(400, 'invalid', 'type is user, feedback, project or reference');
    if (req.query.tag !== undefined && (typeof req.query.tag !== 'string' || req.query.tag.length > 60)) throw new Refusal(400, 'invalid', 'tag is one tag');
    confirmed(req, audience, searching === null ? `Opening ${project.name}’s memories` : `Searching ${project.name}’s memories`);
    if (searching !== null) {
      // The words are told to the maintainers (in the console and in `podium-reporter`) and left in the project's memory log and the Admin log before anything is searched (#1587). A member Admin acts as a maintainer: no notice, the same lines.
      // The same search again is told when a memory of the project was added or edited since (DECISIONS 98): the newest change is read before the record, as the words are recorded before the search.
      const newest = (await brain.adminMemoryList({ personId: me.personId }, { personId: me.personId, projectId: null, memberOf: [project.id], console: true }, { sort: 'changed', kind: 'project', project: project.id }, { page: 1, pageSize: 1 })).rows[0]?.updatedAt;
      await recorded(() => brain.projectReads.note(me, project.id, { kind: 'search', query: searching.text }, false, { newest }));
      const reader = { personId: me.personId, projectId: null, memberOf: [project.id], console: true };
      const request: SearchRequest = { query: searching.words, kind: 'project', limit: PAGE_MAX, ...(searching.tags.length > 0 ? { tags: searching.tags } : {}), ...(req.query.type === undefined ? {} : { type: req.query.type as ListedMemory['type'] }) };
      let found: SearchPage;
      try {
        found = await brain.adminMemorySearch({ personId: me.personId }, project.id, reader, request, searching.text);
      } catch (err) {
        if (err instanceof IndexingError) throw new Refusal(503, 'indexing', err.message);
        throw err;
      }
      const items = found.items;
      return void res.json({
        ok: true, project, total: items.length, page: 1, pageSize: items.length, sort: 'relevance', member: audience.quiet, search: { q: searching.text, more: found.more },
        rows: items.map((m) => ({
          id: m.id, type: m.type, state: m.state, name: m.name, description: m.description, tags: m.tags, updatedAt: m.updatedAt, checkedAt: m.checkedAt, writtenByName: m.writtenBy.name,
          ...(audience.quiet ? { weight: round2(m.weight) } : {}),
        })),
        told: toldWords(audience),
      });
    }
    const { page, size } = pageOf(req);
    // The Admin reads as a member of this one project: the access rules of SPEC 13.3 give the project memories of that project and nothing of anyone's own.
    const reader = { personId: me.personId, projectId: null, memberOf: [project.id], console: true };
    const got = await brain.adminMemoryList(
      { personId: me.personId },
      reader,
      { sort: sort as ListSort, kind: 'project', project: project.id, ...(req.query.type === undefined ? {} : { type: req.query.type as ListedMemory['type'] }), ...(req.query.tag === undefined ? {} : { tag: String(req.query.tag) }) },
      { page, pageSize: size },
      audience.quiet ? (mid) => brain.weightAt(mid) : undefined,
    );
    // A member Admin's page carries each flagger and the reason, cut for the tip, read for the whole page at once. The read is recorded as one that includes why a memory was flagged only when the page has such a row, and as a plain read of the memories otherwise (no notice, and never the words in the line) (#1586, Q11). Recorded before the answer.
    const byMemory = new Map<string, { personId: number; person: string; at: number; reason: string | null }[]>();
    if (audience.quiet) {
      for (const f of await brain.brainFor({ personId: me.personId }).flaggersOf(got.rows.filter((m) => m.flaggers > 0).map((m) => m.id))) {
        byMemory.set(f.memoryId, [...(byMemory.get(f.memoryId) ?? []), { personId: f.personId, person: f.personName, at: f.t, reason: flagReasonTip(f.reason) }]);
      }
    }
    await recorded(() => brain.projectReads.note(me, project.id, byMemory.size > 0 ? { kind: 'flag-reason' } : { kind: 'memories' }, false, { newest: newestOf(got.rows, (m) => m.updatedAt) }));
    res.json({
      ok: true, project, total: got.total, page: got.page, pageSize: got.pageSize, sort, member: audience.quiet,
      rows: got.rows.map((m) => ({
        id: m.id, type: m.type, state: m.state, name: m.name, description: m.description, tags: m.tags, createdAt: m.createdAt, updatedAt: m.updatedAt, checkedAt: m.checkedAt, writtenByName: m.writtenByName,
        ...(audience.quiet ? { weight: round2(brain.weightAt(m.id)), lastUsed: m.lastUsed } : {}),
        ...(byMemory.has(m.id) ? { flaggedBy: byMemory.get(m.id) } : {}),
      })),
      told: toldWords(audience),
    });
  }));

  router.get('/brain/projects/:id/log', run(async (req, res) => {
    const me = await named(req);
    const project = await projectOf(req.params.id);
    const audience = await brain.memoryReads.audience(me, { kind: 'project', project });
    confirmed(req, audience, `Opening ${project.name}’s memory log`);
    await recorded(() => brain.projectReads.note(me, project.id, { kind: 'log' }));
    await brain.flush();
    const { page, size } = pageOf(req);
    sendLog(res, await brain.brainFor({ personId: me.personId }).projectLog(project.id, { page, pageSize: size }), audience.quiet);
  }));

  // An Admin's open read of a project's memories or log pings this every 15 seconds, naming what is open, so the maintainers keep seeing that it is being read (#1433). It records nothing new.
  router.post('/brain/projects/:id/reading', run(async (req, res) => {
    const me = await named(req);
    const project = await projectOf(req.params.id);
    const what = (req.body as { what?: unknown } | undefined)?.what ?? 'log';
    if (what !== 'log' && what !== 'memory-log' && what !== 'memories' && what !== 'memory-name') throw new Refusal(400, 'invalid', 'what is log, memory-log, memory-name or memories');
    await brain.projectReads.note(me, project.id, { kind: what }, true);
    res.json({ ok: true });
  }));

  // ---- delete and purge ----------------------------------------------------------------------------------------------------------------------------------------------------------------------

  /** The reason the Admin typed: at least one character and at most REASON_MAX, with no control character, and refused when it looks like a secret (SPEC 13.3). It is shown to the people told. */
  const reasonOf = (body: unknown, required: boolean): string => {
    const raw = (body as { reason?: unknown } | undefined)?.reason;
    if (raw === undefined || raw === null || raw === '') {
      if (required) throw new Refusal(400, 'invalid', 'A reason is required: the people told of this see it');
      return '';
    }
    if (typeof raw !== 'string') throw new Refusal(400, 'invalid', 'reason is text');
    const reason = raw.trim();
    if (reason.length === 0 && required) throw new Refusal(400, 'invalid', 'A reason is required: the people told of this see it');
    if (reason.length > REASON_MAX) throw new Refusal(400, 'invalid', `reason is at most ${REASON_MAX} characters`);
    if ([...reason].some(isControl)) throw new Refusal(400, 'invalid', 'reason holds a control character');
    const found = secretPatternNames(reason);
    if (found.length > 0) throw new Refusal(422, 'secret-found', `The reason looks like it holds a secret (${found.join(', ')}). Say why without it: the people told of this see it.`);
    return reason;
  };

  /** What a delete or a purge reaches: the memory, whose it is, and whether the Admin acts as its maintainer. */
  const actTarget = async (req: Request<NamedParams>, me: ChatViewer): Promise<{ header: MemoryRow; target: MemoryOwner; audience: MemoryAudience }> => {
    const b = brain.brainFor({ personId: me.personId });
    const header = await b.memoryHeader(memoryIdOf(req.params.id));
    if (!header || header.state === 'deleted') throw new Refusal(404, 'not-found', 'No such memory');
    const target = await ownerOfMemory(header);
    return { header, target, audience: await brain.memoryReads.audience(me, target) };
  };

  router.delete('/brain/memories/:id', run(async (req, res) => {
    const me = await viewerOf(req);
    const { header, target, audience } = await actTarget(req, me);
    // A reason is required unless the Admin acts as a maintainer, who owes it to no one (the Admin log says it).
    const reason = reasonOf(req.body, !audience.quiet);
    if (header.state === 'trashed') throw new Refusal(409, 'trashed', 'This memory is already in Recently deleted');
    const told = await brain.memoryReads.actOn(me, 'memory_deleted', target, reason);
    // The typed reason is kept on the memory so its owner or maintainers see it (#1584); a maintainer who gave none leaves none.
    const row = await brain.brainFor({ personId: me.personId }).trashMemory(header.id, actorOf(me), now(), undefined, reason === '' ? undefined : reason);
    res.json({ ok: true, id: row.id, trashedAt: row.trashedAt, endsAt: row.trashedAt === null ? null : trashEndsAt(row.trashedAt, await limitsNow()), told: told.told, sessions: told.sessions, asMaintainer: audience.quiet });
  }));

  // Purge for an exposed secret: every copy goes at once and outranks every retention rule, and nothing of it can be restored. It is logged and told in those words. It does not reach files already on a person's machine,
  // so the secret is also rotated (SPEC 13.3). The reason is always required.
  router.post('/brain/purge/:id', run(async (req, res) => {
    const me = await viewerOf(req);
    const { header, target, audience } = await actTarget(req, me);
    const reason = reasonOf(req.body, true);
    const told = await brain.memoryReads.actOn(me, 'memory_purged', target, reason);
    const out = await brain.brainFor({ personId: me.personId }).purgeExposedSecret(header.id, actorOf(me), now(), reason);
    res.json({ ok: true, id: header.id, versions: out.versions, requests: out.requests, told: told.told, sessions: told.sessions, asMaintainer: audience.quiet, note: 'The memory is gone from the server. A copy already on a person’s machine is not reached: rotate the secret.' });
  }));

  // An Admin never adds or updates a project memory they are not a member of, and never edits a person's memory (SPEC 13.3): a maintainer changes one in My memories, and a person their own.
  const noEdit = run(async () => {
    throw new Refusal(403, 'admin-no-edit', 'An Admin reads and deletes here and never edits a memory: a person changes their own in My memories, and a maintainer changes a project memory there');
  });
  for (const path of ['/brain/memories', '/brain/memories/:id', '/brain/projects/:id/memories', '/brain/people/:personId/memories']) {
    router.post(path, noEdit);
    router.put(path, noEdit);
    router.patch(path, noEdit);
  }

  // ---- the record of reads, deletes and purges (SPEC 13.8): who, whose and when, never any text -------------------------------------------------------------------------------------------------

  router.get('/brain/record', run(async (req, res) => {
    const show = typeof req.query.show === 'string' ? req.query.show : 'all';
    if (show !== 'all' && show !== 'reads' && show !== 'deletes') throw new Refusal(400, 'invalid', 'show is all, reads or deletes');
    const { page, size } = pageOf(req);
    const rows: RecordRow[] = (await brain.memoryReads.recordRows()).filter((r) => show === 'all' || (show === 'reads' ? r.what === 'read' : r.what !== 'read'));
    res.json({ ok: true, serverTime: now(), total: rows.length, page, pageSize: size, show, rows: rows.slice((page - 1) * size, page * size) });
  }));
}

