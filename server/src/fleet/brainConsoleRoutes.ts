// My memories on the console's side (#1402, SPEC 13.8 and 13.11): the signed-in person lists, reads, edits, trashes, restores, checks, pins and moves their own memories, and lists and reads those of the projects they are a
// member of. The routes are on responding's browser router, so they have its sign-in and its `X-Podium-Respond: 1` on a change, and every answer is `Cache-Control: no-store`.
//
// Who may read what is SPEC 13.3 and nothing here widens it: a person's own memories (every project and Global) and the project memories of their projects, through `mayRead` with the console reader. Another person's
// memory is `404 not-found` for everyone, an Admin included, so the answer does not say whether it exists. A project the person is not a member of is `403 not-a-member`, and for an Admin that says their read goes through
// Admin > Memories (#1403), which asks for a confirmation that names who will be told. An Admin who is a member of a project reads its memories as a maintainer: `projectReads.note` writes the Admin log line and tells no one
// (DECISIONS 82). The admin secret names no one, so it has no memories and is refused. Every route reaches a memory through `fleet.brainFor`, so each touch is in the memory log.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { IndexingError } from '../brain/brainSearch.js';
import { CODE_STATUS, MEMORY_ID } from './brainCall.js';
import { Refused, checkContent, fieldsOf, invalid, isObject, mergedContent, textField } from './brainMemoryRoutes.js';
import { projectThread } from './projectReadWords.js';
import { BrainRequests, consoleActorOf } from './brainRequests.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import type { ChatViewer } from './chatTypes.js';
import type { AuditedBrain } from '../brain/memoryLog.js';
import { jsonBody } from '../jsonBody.js';
import { versionLabels } from './versionLabels.js';
import { allListed, extrasOf, snippetOf, standingVotes } from './brainListView.js';
import { overviewDashboard, overviewNeeds } from './brainOverview.js';
import {
  BrainError, LIST_SORTS, TAG, mayRead, trashEndsAt,
  type BrainActor, type BrainLimits, type BrainReader, type BrainType, type ListSort, type ListedMemory, type MemoryRow,
} from '../storage/brainRows.js';

const BRAIN_TYPES: readonly string[] = ['user', 'feedback', 'project', 'reference'];
/** The most tags a list is filtered by, and the longest a query's text is read. */
const QUERY_CHARS_MAX = 2000;
const NO_PERSON_WORDS = 'the admin secret has no memories of its own, and a read of a project by an Admin names the Admin: sign in with your own name and token';
const NOT_A_MEMBER_WORDS = 'you are not a member of this project. An Admin reads the memories of a project they are not a member of in Admin > Memories, which asks for a confirmation first';

/** How many memories are named in one store call: the most `brainSearch.summaries` reads. */
const NAMES_AT_ONCE = 50;

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Where a memory made from a pin came from (#1515): the message, its thread, when it was pinned, the "chat removed" mark, and whether the pin still holds it and whether it is shared. Ids and times, never any text. */
const chatSourceOf = (m: MemoryRow) => ({
  source: m.sourceMessage === null ? null : { messageId: m.sourceMessage, thread: m.sourceThread, at: m.sourceAt, removedAt: m.sourceRemovedAt },
  heldByPin: m.pinMessage !== null,
  shared: m.shareThread !== null,
});

export function mountBrainConsoleRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;
  const projects = fleet.storage.projects;
  const requests = new BrainRequests(d);

  interface Me {
    id: number;
    name: string;
    viewer: ChatViewer;
    reader: BrainReader;
    author: BrainActor;
  }

  /** The signed-in person, as a reader of the console: their own memories of every project, and those of the projects they are a member of. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<Me | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your memories' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: NO_PERSON_WORDS, code: 'admin-read-needs-notice' });
      return null;
    }
    const mine = await projects.projectsOf(v.personId);
    res.set('Cache-Control', 'no-store');
    return {
      // A maintainer also reads the memories of their projects that flags have hidden, to clear them (#1404).
      // A person also reads the memories pinned and shared in the conversations they are in now (#1515), here and nowhere an agent reads.
      id: v.personId, name: v.name, reader: { personId: v.personId, projectId: null, memberOf: mine.map((p) => p.id), console: true, maintainerOf: mine.filter((p) => p.maintainer).map((p) => p.id), sharedThreads: (await fleet.chat.readableThreads(v.personId)).filter((t) => t.startsWith('convo:')) }, author: { kind: 'person', id: String(v.personId), name: v.name },
      viewer: { name: v.name, actor: v.actor, admin: v.admin, personId: v.personId },
    };
  };

  const failed = (res: Response, err: unknown): void => {
    if (err instanceof IndexingError) return void res.set('Retry-After', String(err.retryAfter)).status(503).json({ ok: false, error: err.message, code: 'indexing' });
    if (err instanceof BrainError) return void res.status(CODE_STATUS[err.code]).json({ ok: false, error: err.message, code: err.code, ...(err.limit ? { limit: err.limit } : {}) });
    if (err instanceof Refused) return void res.status(err.status).json({ ok: false, error: err.message, code: err.code });
    throw err;
  };

  /** Runs a route's work and answers a refusal with its code. */
  const attempt = async (res: Response, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (err) {
      failed(res, err);
    }
  };

  /** An Admin who is a member of a project reads its memories as a maintainer: the Admin log says it, and no one is told. A read that cannot be recorded is not made. */
  const logged = async (who: Me, projectIds: Iterable<number>, withReason = false): Promise<void> => {
    if (!who.viewer.admin) return;
    for (const projectId of new Set(projectIds)) await fleet.projectReads.note(who.viewer, projectId, withReason ? { kind: 'flag-reason' } : { kind: 'memories' });
  };

  const notMember = (): Refused => new Refused(403, 'not-a-member', NOT_A_MEMBER_WORDS);

  /**
   * A memory's chat source as this reader may see it (#1515, #1647). Where it was pinned, by whom, when, and the way back to the message are the conversation's, so only its owner and a reader of that
   * conversation get them: anyone else who reads the memory (an Admin outside the conversation, a project member who is not in the channel) is told only that it came from a pin, and whether its chat
   * was removed. `reads` is the reader's conversations, read once for a page.
   */
  const sourceSeen = (who: Me, m: Pick<MemoryRow, 'kind' | 'ownerId' | 'sourceThread'>, reads: ReadonlySet<string>): boolean =>
    m.sourceThread !== null && ((m.kind === 'personal' && m.ownerId === who.id) || reads.has(m.sourceThread));
  const sourceFor = async (who: Me, m: MemoryRow, reads: ReadonlySet<string>) => {
    const s = chatSourceOf(m);
    if (m.sourceThread === null) return s;
    if (!sourceSeen(who, m, reads)) return { ...s, source: { removedAt: m.sourceRemovedAt }, shared: false };
    return { ...s, sourceWhere: await fleet.chat.pinWhere(m.sourceThread, who.id) };
  };

  /**
   * Who deleted a memory, as a kind the page words (#1679): `you`, `agent` (your agent), `review` (a review proposal you approved), `admin` (an Administrator who deleted a person's own memory, which is what the person is told of) or `person`
   * (anyone else, named: another maintainer, their agent or review, or an Administrator acting as a maintainer of the project). It is read from the actor the store kept, so nothing is stored for it. An agent or a review changes a person's own memory
   * only for its owner, so it is the viewer's only on a personal memory of theirs; on a project memory the store does not say whose agent it was, so it is shown as a named person. A restore never changes a memory's kind, so an `admin` delete is of a memory that is personal
   * and comes back personal. `admins` caches the Administrator check for one request.
   */
  const deleterKind = async (viewerId: number, m: Pick<MemoryRow, 'trashedBy' | 'kind' | 'ownerId'>, admins: Map<number, boolean>): Promise<'you' | 'agent' | 'review' | 'admin' | 'person' | undefined> => {
    if (m.trashedBy === null) return undefined;
    const [kind, id] = m.trashedBy.split(':');
    if (kind === 'agent' || kind === 'review') return m.kind === 'personal' && m.ownerId === viewerId ? kind : 'person';
    if (id === String(viewerId)) return 'you';
    if (m.kind !== 'personal') return 'person';
    const who = Number(id);
    if (!admins.has(who)) admins.set(who, await fleet.storage.people.isAdministrator(who));
    return admins.get(who) ? 'admin' : 'person';
  };

  /** The memory as its list row: no body. The weight is the index's, faded to now. */
  const rowOf = (limits: BrainLimits, maintained: readonly number[] = []) => (m: ListedMemory) => ({
    id: m.id, version: m.versionId, kind: m.kind, projectId: m.projectId, type: m.type, state: m.state, name: m.name, description: m.description, tags: m.tags, pinned: m.pinnedAt !== null, createdAt: m.createdAt, updatedAt: m.updatedAt,
    ...chatSourceOf(m),
    lastUsed: m.lastUsed, checkedAt: m.checkedAt, weight: round2(fleet.brainSearch.index.weightAt(m.id, fleet.now())), writtenByName: m.writtenByName,
    ...(m.trashedAt === null ? {} : { trashedAt: m.trashedAt, trashedByName: m.trashedByName, endsAt: trashEndsAt(m.trashedAt, limits), ...(m.trashReason === null ? {} : { trashReason: m.trashReason }) }),
    // How many different people flagged a project memory, and whether that holds it back from the members, is the maintainers' to read; the members see a count of the held ones on the project's page (#1404).
    ...(m.kind === 'project' && m.projectId !== null && maintained.includes(m.projectId) ? { flaggers: m.flaggers, hidden: m.hidden } : {}),
  });

  const pageOf = (req: Request): Partial<{ page: number; pageSize: number }> => ({ page: Number(req.query.page), pageSize: Number(req.query.pageSize) });

  const id = (req: Request): string => {
    const text = String(req.params.id);
    if (!MEMORY_ID.test(text)) throw new BrainError('not-found', 'No such memory');
    return text;
  };

  /**
   * A memory the person may open: their own (in the trash too, to restore it) or a project's they are a member of (a removed one only to its maintainers, #1672). Another person's, one that is not there and an id that is none are one `not-found`. A project memory an
   * Admin who is not a member asks for is refused, so that the confirmation of Admin > Memories is the only way in.
   */
  const reachable = async (who: Me, memoryId: string, write = false): Promise<MemoryRow> => {
    const header = await fleet.brainFor({ personId: who.id }).memoryHeader(memoryId);
    if (!header || header.state === 'deleted') throw new BrainError('not-found', 'No such memory');
    if (header.kind === 'personal') {
      // Another person's memory is read only when it is pinned and shared in a conversation the reader is in now (#1515), and only while it is active or flagged.
      if (header.ownerId !== who.id && !mayRead(who.reader, header)) throw new BrainError('not-found', 'No such memory');
      // A memory shared with a conversation is read by its members and changed by its owner alone.
      if (header.ownerId !== who.id && write) throw new Refused(403, 'not-yours', 'This memory was pinned and shared by another person: only they change it.');
      return header;
    }
    if (header.projectId === null || !who.reader.memberOf.includes(header.projectId)) {
      if (who.viewer.admin) throw notMember();
      throw new BrainError('not-found', 'No such memory');
    }
    // A removed project memory is in Recently deleted, and only its maintainers see it there (#1672).
    if (header.state === 'trashed' && !(who.reader.maintainerOf ?? []).includes(header.projectId)) throw new BrainError('not-found', 'No such memory');
    // A project memory that flags have hidden is not found for a member who does not maintain the project, until the flags are cleared (#1404).
    if (!(who.reader.maintainerOf ?? []).includes(header.projectId) && (await fleet.brainFor({ personId: who.id }).isHidden(header.id))) throw new BrainError('not-found', 'No such memory');
    return header;
  };

  /** One of the person's own memories: a project memory is a maintainer's change by request (#1404), and is refused with the words that say so. */
  const own = async (who: Me, memoryId: string): Promise<MemoryRow> => {
    const header = await reachable(who, memoryId, true);
    if (header.kind !== 'personal') throw new Refused(403, 'not-a-maintainer', 'This is a project memory: a change to it is a request to its maintainers.');
    return header;
  };

  const sortOf = (raw: unknown): ListSort => (typeof raw === 'string' && (LIST_SORTS as readonly string[]).includes(raw) && raw !== 'trashed' ? (raw as ListSort) : 'changed');

  /**
   * The page's first look: each project of the person's with how many of their own memories and how many project memories it holds, the Global count and how many wait in Recently deleted, what waits on the person (`needs`, which the menu shows
   * on every page) and the stored `lastVisit`. Counts only, and it writes nothing. With `?dashboard=1` it also has the dashboard's figures (`brainOverview.ts`): what changed since, how the memories were used and which might be stale or wrong. Only that call records the visit, reads
   * the memories to count them and notes an Admin member's read of a project's memories.
   */
  browser.get('/brain/overview', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const count = async (q: Parameters<AuditedBrain['listReadable']>[1]): Promise<number> => (await fleet.brainFor({ personId: who.id }).listReadable(who.reader, q, { page: 1, pageSize: 1 })).total;
    const mine = await projects.projectsOf(who.id);
    const rows = [];
    for (const p of mine) {
      rows.push({ id: p.id, name: p.name, maintainer: p.maintainer === true, personal: await count({ sort: 'changed', kind: 'personal', project: p.id }), shared: await count({ sort: 'changed', kind: 'project', project: p.id }) });
    }
    // `indexing` is true while the search index is being built: the page turns its search off and says so (#1674); every list still answers.
    // The menu needs only how many tags there are, so it asks the plain count, uncapped, and not the table of Settings > Tags (#1689).
    const tags = (await fleet.brainFor({ personId: who.id }).tagCounts(who.reader, Number.MAX_SAFE_INTEGER)).length;
    res.json({ ok: true, indexing: fleet.brainSearch.status().state !== 'ready', projects: rows, global: await count({ sort: 'changed', kind: 'personal', project: null }), trash: await count({ sort: 'trashed', states: ['trashed'] }), tags, needs: await overviewNeeds(d, requests, who), ...(req.query.dashboard === '1' ? await overviewDashboard(d, who, mine, (ids) => logged(who, ids)) : { lastVisit: (await fleet.brainFor({ personId: who.id }).visitOf(who.id)).previous }) });
    });
  }));

  /**
   * Settings > Tags (#1689): each tag of the memories the person may read, with how many of them a rename or delete here changes (`yours`), how many it leaves (`others`) and their projects. A tag name on a project
   * memory is that project's text, so an Admin member's read of it is on the Admin log, as for the list.
   */
  browser.get('/brain/tags', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const rows = await fleet.brainFor({ personId: who.id }).tagTable(who.reader);
    await logged(who, rows.flatMap((r) => r.projectMemories));
    const names = new Map<number, string>();
    for (const projectId of new Set(rows.flatMap((r) => r.projects))) if (projectId !== null) names.set(projectId, (await projects.get(projectId))?.name ?? '');
    const last = (p: { id: number | null }): number => (p.id === null ? 1 : 0);
    res.json({
      ok: true,
      tags: rows.map((r) => ({
        tag: r.tag, yours: r.yours, others: r.others,
        projects: r.projects.map((projectId) => ({ id: projectId, name: projectId === null ? 'Global' : names.get(projectId)! })).sort((a, b) => last(a) - last(b) || a.name.localeCompare(b.name)),
      })),
    });
    });
  }));

  /**
   * Takes the tag off each of the person's own memories that have it, or puts `to` in its place (a memory with both keeps one). Each memory is changed on its own, by the way an edit of its tags goes (a project memory
   * as its maintainer's act), so each is a new version with its line in the log. One that cannot be changed is counted and left as it was, and the rest go on: asking again changes only what is left.
   */
  const retag = async (who: Me, from: string, to: string | null): Promise<{ changed: number; failed: number }> => {
    const brain = fleet.brainFor({ personId: who.id });
    const limits = await brain.brainLimits();
    let changed = 0;
    let failed = 0;
    for (const m of await brain.ownTagged(who.reader, from)) {
      const next = (tags: string[]): string[] => [...new Set(tags.flatMap((t) => (t !== from ? [t] : to === null ? [] : [to])))];
      try {
        if (m.kind === 'project') await requests.apply(consoleActorOf(who), m.projectId!, { action: 'update', memoryId: m.id, version: m.versionId, tags: next(m.tags) });
        else {
          await brain.changeMemory(m.id, (current) => {
            const content = mergedContent({ tags: next(current.content.tags), links: [] }, current.content);
            checkContent(content, limits, current.content);
            return { version: current.id, content, author: who.author };
          }, fleet.now());
        }
        changed += 1;
      } catch (err) {
        if (!(err instanceof BrainError || err instanceof Refused)) throw err;
        failed += 1;
      }
    }
    return { changed, failed };
  };

  const tagOf = (value: unknown): string => {
    if (typeof value !== 'string' || !TAG.test(value)) throw invalid('A tag uses only a to z, 0 to 9 and -, 1 to 40 of them.');
    return value;
  };

  /** The tag words are in the body, so that none is in a URL or a log. */
  browser.post('/brain/tags/rename', jsonBody({ limit: '1kb' }), asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const body = isObject(req.body) ? req.body : {};
    const from = tagOf(body.from);
    const to = tagOf(body.to);
    if (from === to) throw invalid('The new name is the old one');
    res.json({ ok: true, ...(await retag(who, from, to)) });
    });
  }));

  browser.post('/brain/tags/delete', jsonBody({ limit: '1kb' }), asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const body = isObject(req.body) ? req.body : {};
    res.json({ ok: true, ...(await retag(who, tagOf(body.tag), null)) });
    });
  }));

  /** The list: the person's memories of one project, Global, or all of them, with the filters and the sort in the query. */
  browser.get('/brain/memories', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const q = req.query;
    let project: number | null | undefined;
    if (q.project === 'global') project = null;
    else if (q.project !== undefined && q.project !== '') {
      if (typeof q.project !== 'string' || !/^\d{1,12}$/.test(q.project)) throw invalid('project is a project id or global');
      project = Number(q.project);
      if (!who.reader.memberOf.includes(project)) {
        // A project that is not there and one the person is not in are one answer, whoever asks.
        throw notMember();
      }
    }
    if (q.kind !== undefined && q.kind !== 'personal' && q.kind !== 'project') throw invalid('kind is personal or project');
    if (q.type !== undefined && (typeof q.type !== 'string' || !BRAIN_TYPES.includes(q.type))) throw invalid('type is user, feedback, project or reference');
    if (q.tag !== undefined && (typeof q.tag !== 'string' || q.tag.length > 60)) throw invalid('tag is one tag');
    const sort = sortOf(q.sort);
    if (q.view === 'list') {
      // The page's own list (#1674): every memory the filters read (up to LIST_ALL_MAX), each with whether it is the reader's, voted down or has a change waiting, so the page filters, sorts and pages them without asking again.
      const brain = fleet.brainFor({ personId: who.id });
      const all = await allListed(brain, who.reader, {
        sort,
        ...(project === undefined ? {} : { project }),
        ...(q.kind === undefined ? {} : { kind: q.kind }),
        ...(q.type === undefined ? {} : { type: q.type as BrainType }),
        ...(q.tag === undefined ? {} : { tag: q.tag }),
      }, (memoryId) => fleet.brainSearch.index.weightAt(memoryId, fleet.now()));
      await logged(who, all.rows.flatMap((m) => (m.kind === 'project' && m.projectId !== null ? [m.projectId] : [])));
      const extras = await extrasOf(brain, who.id, all.rows);
      const shaped = all.rows.map(rowOf(await brain.brainLimits(), who.reader.maintainerOf));
      const reads = new Set(all.rows.some((m) => m.sourceThread !== null) ? await fleet.chat.readableThreads(who.id) : []);
      // An Admin who is not a member reads a project's memories through Admin > Memories, and the maintainers are told: its rows say so while the read is live (#1433, #1674).
      const reading = new Set<number>();
      for (const projectId of new Set(all.rows.flatMap((m) => (m.kind === 'project' && m.projectId !== null ? [m.projectId] : [])))) {
        const live = await fleet.chat.adminReads.liveFor([projectThread(projectId, { kind: 'memories' }), projectThread(projectId, { kind: 'flag-reason' })]);
        if ([...live.values()].some((x) => x.length > 0)) reading.add(projectId);
      }
      const named = await Promise.all(shaped.map(async (r, i) => ({ ...r, ...(await sourceFor(who, all.rows[i]!, reads)), ...extras.get(r.id)!, adminReading: r.kind === 'project' && r.projectId !== null && reading.has(r.projectId) })));
      return void res.json({ ok: true, total: all.total, truncated: all.total > all.rows.length, rows: named });
    }
    const page = await fleet.brainFor({ personId: who.id }).listReadable(
      who.reader,
      {
        sort,
        ...(project === undefined ? {} : { project }),
        ...(q.kind === undefined ? {} : { kind: q.kind }),
        ...(q.type === undefined ? {} : { type: q.type as BrainType }),
        ...(q.tag === undefined ? {} : { tag: q.tag }),
      },
      pageOf(req),
      (memoryId) => fleet.brainSearch.index.weightAt(memoryId, fleet.now()),
    );
    await logged(who, page.rows.flatMap((m) => (m.kind === 'project' && m.projectId !== null ? [m.projectId] : [])));
    const rows = page.rows.map(rowOf(await fleet.brainFor({ personId: who.id }).brainLimits(), who.reader.maintainerOf));
    // The Source column names where a pinned memory came from, in the reader's words (#1515): names only, and only to a reader of that conversation (#1647).
    const reads = new Set(page.rows.some((m) => m.sourceThread !== null) ? await fleet.chat.readableThreads(who.id) : []);
    const named = await Promise.all(rows.map(async (r, i) => ({ ...r, ...(await sourceFor(who, page.rows[i]!, reads)) })));
    res.json({ ok: true, total: page.total, page: page.page, pageSize: page.pageSize, sort, rows: named });
    });
  }));

  /** The list's search: the words, filters and cursor are in the body so that no query term is in a URL or a log. It changes nothing; the search is the index's, over every project of the person's. */
  browser.post('/brain/memories/search', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const b = isObject(req.body) ? req.body : {};
    const query = textField(b, 'query') ?? '';
    if (query.length > QUERY_CHARS_MAX) throw invalid(`query is at most ${QUERY_CHARS_MAX} characters`);
    if (b.type !== undefined && (typeof b.type !== 'string' || !BRAIN_TYPES.includes(b.type))) throw invalid('type is user, feedback, project or reference');
    if (b.kind !== undefined && b.kind !== 'personal' && b.kind !== 'project') throw invalid('kind is personal or project');
    const tags = Array.isArray(b.tags) ? b.tags.filter((t): t is string => typeof t === 'string').slice(0, 10) : undefined;
    const limit = typeof b.limit === 'number' ? Math.min(Math.max(Math.trunc(b.limit), 1), 50) : 25;
    // One entry in the memory log with the ids it returned and never the query, through the one door a route searches by.
    const page = await fleet.searchBrain({ personId: who.id }, { id: null, ownerId: who.id }, who.reader, {
      query, limit,
      ...(b.type === undefined ? {} : { type: b.type as BrainType }),
      ...(b.kind === undefined ? {} : { kind: b.kind }),
      ...(tags === undefined ? {} : { tags }),
      ...(typeof b.cursor === 'string' ? { cursor: b.cursor } : {}),
    });
    await logged(who, page.items.flatMap((i) => (i.kind === 'project' && i.projectId !== null ? [i.projectId] : [])));
    const headers = new Map((await Promise.all(page.items.map((i) => fleet.brainFor({ personId: who.id }).memoryHeader(i.id)))).flatMap((m) => (m ? [[m.id, m] as const] : [])));
    // A word that only the text holds is shown as the line of the text around it (#1674): the one place a search reads a body, and the memory log notes it as the open it is.
    const words = query.split(/\s+/).filter((w) => w !== '' && !w.startsWith('#'));
    const snippets = new Map<string, string>();
    if (words.length > 0) {
      // `project` is the page's own project (or "global"): the lines of the other projects' hits are not read, because the page drops those rows.
      const here = (i: { kind: string; projectId: number | null }): boolean => (b.project === undefined ? true : b.project === 'global' ? i.projectId === null && i.kind === 'personal' : i.projectId === b.project);
      for (const i of page.items.filter(here)) {
        const view = await fleet.brainFor({ personId: who.id }).memoryView(i.id);
        const line = view?.current ? snippetOf(i, view.current.content.body, words) : '';
        if (line !== '') snippets.set(i.id, line);
      }
    }
    res.json({
      ok: true, more: page.more, cursor: page.cursor,
      rows: page.items.map((i) => ({
        id: i.id, kind: i.kind, projectId: i.projectId, type: i.type, state: i.state, name: i.name, description: i.description, tags: i.tags, weight: round2(i.weight), updatedAt: i.updatedAt, checkedAt: i.checkedAt,
        pinned: headers.get(i.id)?.pinnedAt != null, lastUsed: headers.get(i.id)?.lastUsed ?? null, writtenByName: headers.get(i.id)?.writtenByName ?? '',
        ...(snippets.has(i.id) ? { snippet: snippets.get(i.id) } : {}),
      })),
    });
    });
  }));

  /** Recently deleted: the person's own memories in the trash, newest first, with the day each is gone for good. */
  browser.get('/brain/trash', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const page = await fleet.brainFor({ personId: who.id }).listReadable(who.reader, { sort: 'trashed', states: ['trashed'] }, pageOf(req));
    const row = rowOf(await fleet.brainFor({ personId: who.id }).brainLimits());
    const rows = [];
    const admins = new Map<number, boolean>();
    for (const m of page.rows) rows.push({ ...row(m), trashedByKind: await deleterKind(who.id, m, admins) });
    res.json({ ok: true, total: page.total, page: page.page, pageSize: page.pageSize, rows });
    });
  }));

  /**
   * The person's own stored queries, newest first and paged (#1428, SPEC 13.11 and 13.13), and with `session` the Memory tab of one session's Activity window (SPEC 13.8): the searches that session made for its owner, with the memories
   * that came back. It is `owner-only`: the store reads by the signed-in person's own id, so another person's query is never in the answer, and a `session` that is not theirs is refused with no text and no notice, because nothing was
   * read: another person, an Admin who is not the owner and the admin secret (which names no one).
   */
  browser.get('/brain/queries', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    let sessionId: string | null = null;
    if (req.query.session !== undefined) {
      const row = typeof req.query.session === 'string' ? await fleet.db.getSession(req.query.session) : undefined;
      if (!row) return void res.status(404).json({ ok: false, error: 'unknown session', code: 'not-found' });
      if (row.owner_id !== who.id) return void res.status(403).json({ ok: false, error: `only ${row.owner ?? 'its owner'} can read the memory searches of this session`, code: 'not-owner', owner: row.owner });
      sessionId = row.id;
    }
    const page = await fleet.brainFor({ personId: who.id }).listQueries(who.id, sessionId, pageOf(req));
    // The names of what came back are read under the person's own access, so a memory that is gone, in the trash or no longer theirs to read is counted and not named.
    const wanted = [...new Set(page.rows.flatMap((q) => q.resultIds))];
    const named = new Map<string, string>();
    for (let i = 0; i < wanted.length; i += NAMES_AT_ONCE) for (const m of await fleet.brainSearch.summaries(who.reader, wanted.slice(i, i + NAMES_AT_ONCE))) named.set(m.id, m.name);
    res.json({
      ok: true, total: page.total, page: page.page, pageSize: page.pageSize,
      rows: page.rows.map((q) => ({
        id: q.id, t: q.t, sessionId: q.sessionId, text: q.text, projectId: q.projectId, ms: q.ms,
        memories: q.resultIds.flatMap((id) => (named.has(id) ? [{ id, name: named.get(id)! }] : [])),
        gone: q.resultIds.filter((id) => !named.has(id)).length,
      })),
    });
  }));

  /** A memory's page: its fields, resources, tags, references, links, history, votes and weight. Opening it is one `open` in the memory log. */
  browser.get('/brain/memories/:id', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req));
    const brain = fleet.brainFor({ personId: who.id });
    // Who flagged it, and why, is the owner's to read on a personal memory and the maintainers' on a project one, an Admin who is a member of the project included (acting as a maintainer, logged and told to no one). A member sees only the count (#1586, SPEC 13.11).
    const flaggers = await brain.flaggers(header.id);
    const seesReasons = flaggers.length > 0 && (header.kind === 'personal' ? header.ownerId === who.id : header.projectId !== null && ((who.reader.maintainerOf ?? []).includes(header.projectId) || (who.viewer.admin && who.reader.memberOf.includes(header.projectId))));
    if (header.kind === 'project') await logged(who, header.projectId === null ? [] : [header.projectId], seesReasons);
    const view = await brain.memoryView(header.id);
    if (!view?.current) throw new BrainError('not-found', 'No such memory');
    const c = view.current.content;
    const allEdges = await brain.edgesOf(header.id);
    const edges = header.state === 'trashed' ? [] : allEdges;
    // A deleted memory that a living one replaces is the duplicate the page offers to compare (#1679).
    const replacedBy = header.state === 'trashed' ? allEdges.find((e) => e.kind === 'supersedes' && e.toId === header.id) : undefined;
    const duplicateOf = replacedBy ? (await fleet.brainSearch.summaries(who.reader, [replacedBy.fromId]))[0] : undefined;
    const otherOf = (e: { fromId: string; toId: string }): string => (e.fromId === header.id ? e.toId : e.fromId);
    const linked = new Map((await fleet.brainSearch.summaries(who.reader, [...new Set(edges.map(otherOf))].slice(0, 100))).map((s) => [s.id, s]));
    const versions = await brain.memoryVersions(header.id);
    const labels = versionLabels(versions);
    const history = await brain.weightHistory(header.id);
    const vote = await brain.voteOf(header.id, who.id);
    // The Admins reading this project's memories now, for the red notice a maintainer is owed (#1433): an Admin who is not a member reads through Admin > Memories, and the notice follows that read.
    const readThreads = header.kind === 'project' && header.projectId !== null ? [projectThread(header.projectId, { kind: 'memories' }), projectThread(header.projectId, { kind: 'flag-reason' })] : [];
    const live = await fleet.chat.adminReads.liveFor(readThreads);
    const reading = readThreads.flatMap((t) => live.get(t) ?? []);
    const project = header.projectId === null ? null : { id: header.projectId, name: (await projects.get(header.projectId))?.name ?? '' };
    // The pin that holds it, for the Source panel (#1515): who pinned it and when, to a reader of its conversation only (#1647).
    const reads = new Set(view.sourceThread === null ? [] : await fleet.chat.readableThreads(who.id));
    const pin = view.pinMessage !== null && sourceSeen(who, view, reads) ? await fleet.chat.pins.records.get(view.pinMessage) : null;
    res.json({
      ok: true,
      memory: {
        id: view.id, kind: view.kind, project, type: c.type, state: view.state, name: c.name, description: c.description, body: c.body, tags: c.tags, pinned: view.pinnedAt !== null, version: view.versionId,
        ...(await sourceFor(who, view, reads)), ...(pin ? { pinnedBy: { id: pin.pinnedById, name: pin.pinnedByName, at: pin.pinnedAt } } : {}), mine: view.kind === 'personal' && view.ownerId === who.id,
        createdAt: view.createdAt, updatedAt: view.updatedAt, lastUsed: view.lastUsed, checkedAt: view.checkedAt, checkedByName: view.checkedByName, writtenByName: view.writtenByName,
        resources: c.resources.map((r) => ({ id: r.id, name: r.name, description: r.description, content: r.content })),
        references: view.current.references,
        weight: round2(fleet.brainSearch.index.weightAt(view.id, fleet.now())),
        ...(view.trashedAt === null ? {} : { trashedAt: view.trashedAt, trashedByName: view.trashedByName, trashedByKind: await deleterKind(who.id, view, new Map()), endsAt: trashEndsAt(view.trashedAt, await brain.brainLimits()), ...(view.trashReason === null ? {} : { trashReason: view.trashReason }), ...(duplicateOf ? { duplicateOf: { id: duplicateOf.id, name: duplicateOf.name } } : {}) }),
      },
      links: edges.flatMap((e) => {
        const s = linked.get(otherOf(e));
        return s ? [{ id: e.id, kind: e.kind, direction: e.fromId === header.id ? 'to' : 'from', memoryId: s.id, name: s.name, description: s.description }] : [];
      }),
      // `label` is what the version changed over its parent, in the board's words (#1675).
      versions: versions.map((v) => ({ id: v.id, t: v.t, authorKind: v.authorKind, authorName: v.authorName, current: v.id === view.versionId, label: labels.get(v.id) ?? '' })),
      // The votes that stand (a changed vote counts once, a withdrawn one not at all, #1675), never the number of events; `uses` is the days' count of uses.
      votes: { mine: vote ? { reason: vote.reason, t: vote.t } : null, ...standingVotes(history.events), uses: history.days.reduce((n, day) => n + day.n, 0) },
      adminReading: reading,
      // How many different people flagged it (a count, for every reader), who, when and why for the owner of a personal memory and the maintainers of a project one (#1586), and how many flags hide a project memory (the Admin's limit).
      flags: flaggers.length,
      // What this viewer may do about the flags (#1675): clear their own, or, as the owner of a personal memory or a maintainer of the project, clear them all. The page shows the matching button.
      canClearMyFlag: flaggers.some((x) => x.personId === who.id),
      // The very rule the clear route applies (`BrainWeights.clearFlag` with `requests.maintains`), so the button is shown to exactly who it works for.
      canClearFlags: flaggers.length > 0 && (header.kind === 'personal' ? header.ownerId === who.id : header.projectId !== null && (await requests.maintains(consoleActorOf(who), header.projectId))),
      flagsToHide: (await brain.brainLimits()).flagsToHide,
      ...(seesReasons ? { flaggedBy: flaggers.map((x) => ({ personId: x.personId, person: x.personName, at: x.t, reason: x.reason })) } : {}),
    });
    });
  }));

  /** One version's text, for the history. */
  browser.get('/brain/memories/:id/versions/:versionId', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req));
    // An old version's text is project content too: an Admin who is a maintainer reads it logged, as the memory's own page is.
    if (header.kind === 'project') await logged(who, header.projectId === null ? [] : [header.projectId]);
    const version = await fleet.brainFor({ personId: who.id }).memoryVersion(String(req.params.versionId));
    if (!version || version.memoryId !== header.id) throw new BrainError('not-found', 'No such version');
    res.json({ ok: true, version: { id: version.id, t: version.t, authorKind: version.authorKind, authorName: version.authorName, ...version.content } });
    });
  }));

  /** An edit of one of the person's own memories from the version the person saw: a newer version is `version-mismatch`. */
  browser.put('/brain/memories/:id', jsonBody({ limit: '1mb' }), asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req), true);
    if (header.state === 'trashed') throw new BrainError('not-found', 'No such memory');
    const body = isObject(req.body) ? req.body : {};
    if (header.kind === 'project') {
      // A maintainer (an Admin who is a member among them) changes a project memory at once, from the version they saw; anyone else is told a change is a request (#1404).
      const out = await requests.apply(consoleActorOf(who), header.projectId!, { ...body, action: 'update', memoryId: header.id });
      return void res.json({ ok: true, id: header.id, version: out.version ?? header.versionId, changed: out.changed });
    }
    const version = textField(body, 'version');
    if (version === undefined) throw invalid('A change names the version it was made from: open the memory and send its version');
    const f = fieldsOf(body);
    const stale = (): BrainError => new BrainError('version-mismatch', 'The memory has a newer version: open it again and make the change to that one');
    if (version !== header.versionId) throw stale();
    const brain = fleet.brainFor({ personId: who.id });
    const limits = await brain.brainLimits();
    const out = await brain.changeMemory(header.id, (current) => {
      if (current.id !== version) throw stale();
      const content = mergedContent(f, current.content);
      checkContent(content, limits, current.content);
      return { version, content, author: who.author };
    }, fleet.now());
    res.json({ ok: true, id: header.id, version: out.memory.versionId, changed: out.changed });
    });
  }));

  /**
   * Links this memory to another (#1675, SPEC 13.2 "Edges"): `{ to, kind }` with `kind` `related` or `supersedes` ("This memory replaces it"), from this memory to `to`. A personal memory is linked by its owner to another of their own
   * personal memories (Global included); a project memory by a maintainer of its project to another of the project's, as a request of a member would be. Answers the link as the page lists it. The same link again changes nothing.
   */
  browser.post('/brain/memories/:id/links', jsonBody({ limit: '4kb' }), asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const body = isObject(req.body) ? req.body : {};
    if (typeof body.to !== 'string' || !MEMORY_ID.test(body.to)) throw invalid('to is the id of the memory to link');
    if (body.kind !== 'related' && body.kind !== 'supersedes') throw invalid('kind is related or supersedes');
    const header = await reachable(who, id(req), true);
    if (header.id === body.to) throw invalid('A memory is not linked to itself');
    const brain = fleet.brainFor({ personId: who.id });
    if (header.kind === 'project') {
      const out = await requests.apply(consoleActorOf(who), header.projectId!, { action: 'link', memoryId: header.id, version: header.versionId, targetMemory: body.to, linkKind: body.kind });
      return void res.json({ ok: true, link: { id: out.edgeId, kind: body.kind, direction: 'to', memoryId: body.to }, changed: out.changed });
    }
    // The owner is checked before the other end is read, so a person who does not own this memory learns nothing of whether the other one exists.
    if (header.ownerId !== who.id) throw new Refused(403, 'not-yours', 'Only the owner links this memory.');
    // Only the person's own personal memories are linked from one of theirs; another's, and a project's, are not found or refused with the words that say so.
    const other = await reachable(who, body.to);
    if (other.kind !== 'personal' || other.ownerId !== who.id) throw new Refused(403, 'not-a-maintainer', 'A personal memory is linked to your own personal memories. A project memory is linked by its maintainers.');
    const edge = await brain.addEdge({ kind: body.kind, fromId: header.id, toId: other.id, by: who.author }, fleet.now());
    res.json({ ok: true, link: { id: edge.id, kind: edge.kind, direction: 'to', memoryId: other.id }, changed: true });
    });
  }));

  /**
   * Removes the link or links of this memory named by `:link`: a link's own id, or the id of the memory at its other end, which takes every link between the two (#1675). Answers `{ removed }`, how many went; none is `not-found`. A personal
   * memory's owner removes its links, and a maintainer a project memory's.
   */
  browser.delete('/brain/memories/:id/links/:link', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req), true);
    const actor = consoleActorOf(who);
    if (header.kind === 'project') await requests.mustMaintain(actor, header.projectId!);
    else await own(who, header.id);
    const brain = fleet.brainFor({ personId: who.id });
    const named = String(req.params.link);
    const found = (await brain.edgesOf(header.id)).filter((e) => e.id === named || (named !== header.id && (e.fromId === named || e.toId === named)));
    if (found.length === 0) throw new BrainError('not-found', 'No such link');
    let removed = 0;
    for (const e of found) if (await brain.removeEdge(e.id)) removed += 1;
    if (header.kind === 'project' && removed > 0) await requests.loggedAct(actor, header.projectId!, 'removed a link of a project memory');
    res.json({ ok: true, removed });
    });
  }));

  /** A delete moves the memory to Recently deleted from the version the person saw, for the trash window. */
  browser.delete('/brain/memories/:id', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req), true);
    const version = req.query.version;
    if (typeof version !== 'string' || version === '') throw invalid('A delete names the version it was made from: open the memory and send its version');
    if (header.kind === 'project') {
      // A memory already in the trash is not removed or logged a second time (#1672).
      if (header.state === 'trashed') throw new BrainError('not-found', 'No such memory');
      await requests.apply(consoleActorOf(who), header.projectId!, { action: 'remove', memoryId: header.id, version });
      return void res.json({ ok: true, id: header.id, trashedAt: fleet.now(), endsAt: null });
    }
    const brain = fleet.brainFor({ personId: who.id });
    const row = await brain.trashMemory(header.id, who.author, fleet.now(), version);
    res.json({ ok: true, id: row.id, trashedAt: row.trashedAt, endsAt: row.trashedAt === null ? null : trashEndsAt(row.trashedAt, await brain.brainLimits()) });
    });
  }));

  browser.post('/brain/memories/:id/restore', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req), true);
    // A project memory comes back by its maintainer, who acts as one and is logged as for a removal (#1672); a member who does not maintain the project never reaches it here.
    if (header.kind === 'project') {
      const actor = consoleActorOf(who);
      await requests.mustMaintain(actor, header.projectId!);
      const back = await fleet.brainFor({ personId: who.id }).restoreMemory(header.id, fleet.now());
      await requests.loggedAct(actor, header.projectId!, 'restored a project memory');
      return void res.json({ ok: true, id: back.id, state: back.state });
    }
    const row = await fleet.brainFor({ personId: who.id }).restoreMemory(header.id, fleet.now());
    res.json({ ok: true, id: row.id, state: row.state });
    });
  }));

  browser.post('/brain/memories/:id/checked', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await own(who, id(req));
    const row = await fleet.brainFor({ personId: who.id }).markChecked(header.id, who.author, fleet.now());
    void fleet.brainChanged([row.id]);
    res.json({ ok: true, id: row.id, checkedAt: row.checkedAt });
    });
  }));

  browser.post('/brain/memories/:id/pin', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await own(who, id(req));
    const pinned = isObject(req.body) ? req.body.pinned : undefined;
    if (typeof pinned !== 'boolean') throw invalid('pinned is true or false');
    const row = await fleet.brainFor({ personId: who.id }).pinMemory(header.id, pinned, fleet.now());
    void fleet.brainChanged([row.id]);
    res.json({ ok: true, id: row.id, pinned: row.pinnedAt !== null });
    });
  }));

  /**
   * Copy to my memories (#1674, the row menu of another person's memory): the reader's own personal copy of a memory they may read and do not own, in the same project (or Global), made from the version they read. The
   * source keeps its text, and its later changes do not reach the copy. A memory of the reader's own is refused, because there is nothing to copy.
   */
  browser.post('/brain/memories/:id/copy', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await reachable(who, id(req));
    if (header.state === 'trashed') throw new BrainError('not-found', 'No such memory');
    if (header.kind === 'personal' && header.ownerId === who.id) throw invalid('This memory is yours already');
    // A project memory read to copy it is a read as any other: an Admin who is a member of the project reads it as a maintainer (logged, no one told).
    if (header.kind === 'project' && header.projectId !== null) await logged(who, [header.projectId]);
    const brain = fleet.brainFor({ personId: who.id });
    const view = await brain.memoryView(header.id);
    if (!view?.current) throw new BrainError('not-found', 'No such memory');
    const c = view.current.content;
    const made = await brain.createMemory({
      kind: 'personal', ownerId: who.id, projectId: header.projectId, author: who.author, source: { memoryId: header.id, versionId: view.current.id },
      content: { type: c.type, name: c.name, description: c.description, body: c.body, tags: c.tags, resources: c.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) },
    }, fleet.now());
    void fleet.brainChanged([made.id]);
    res.json({ ok: true, id: made.id, projectId: made.projectId });
    });
  }));

  /** Changes the project of one of the person's own memories, to one they are a member of or to none (Global, which only a user or feedback memory is). */
  browser.post('/brain/memories/:id/move', asyncHandler(async (req, res) => {
    const who = await viewer(req, res);
    if (!who) return;
    await attempt(res, async () => {
    const header = await own(who, id(req));
    const to = isObject(req.body) ? req.body.project : undefined;
    if (to !== null && (typeof to !== 'number' || !Number.isSafeInteger(to) || to < 1)) throw invalid('project is a project id, or null for Global');
    if (to !== null && !who.reader.memberOf.includes(to)) throw notMember();
    const row = await fleet.brainFor({ personId: who.id }).moveMemory(header.id, to, fleet.now());
    res.json({ ok: true, id: row.id, projectId: row.projectId });
    });
  }));

}
