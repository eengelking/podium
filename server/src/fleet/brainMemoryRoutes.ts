// The reporter's routes that read, save, delete and check a memory (#1398, SPEC 13.3, 13.7 and 13.11): `podium_brain_get`, `podium_brain_resource`, `podium_brain_save`, `podium_brain_delete` and `podium_brain_checked`,
// on the reporter port with the person's certificate.
// `brainRoutes.ts` mounts them behind its gate (the person, their live session, the switches, the version window and the call rate), so no argument names a person, an agent or a project. Every memory is reached
// through `fleet.brainFor`, which writes the memory log. A memory the reader may not read is answered exactly as one that is not there, and its header is checked before its text is read, so a refusal leaves no `open`.
// Saving, deleting and checking are for the person's own memories only: a change to a project memory is a request (#1404). A delete trashes (SPEC 13.2); no tool purges or restores.
import type { Request, Response, Router } from 'express';
import { DELETE_REASON_NEEDED } from '../../../plugin/core/protocol.js';
import type { BrainAbout, BrainCheckedAnswer, BrainDeleteAnswer, BrainLinkInput, BrainMemory, BrainResourceAnswer, BrainResourceInput, BrainSaveAnswer, BrainSaveRequest, BrainSimilar } from '../../../plugin/core/protocol.js';
import { asyncHandler, type NamedParams } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { refuser } from './routeGate.js';
import { CODE_STATUS, MEMORY_ID, callOf, toolCall, withinRate } from './brainCall.js';
import { secretPatternNames } from './secretPatterns.js';
import { SAVE_RATES, type RateWindows } from '../brain/rateLimit.js';
import { IndexingError } from '../brain/brainSearch.js';
import { tokenize } from '../brain/memoryIndex.js';
import type { AuditedBrain, Toucher } from '../brain/memoryLog.js';
import {
  BrainError, TRASH_REASON_MAX, checkedContent, cleanLine, cleanText, mayRead,
  type BrainActor, type BrainContent, type BrainContentIn, type BrainLimits, type BrainReader, type MemoryView,
} from '../storage/brainRows.js';
import type { PeerDeps } from './peerRoutes.js';
import type { BrainRequests } from './brainRequests.js';

/** The most links one save makes. */
const LINKS_PER_SAVE = 10;
/** The most entries a list of a save is read with, far over any limit of a memory, so that repeated entries cannot make the checks run without end. */
const LIST_MAX = 100;
/** The similar memories a held-back create lists at most, and how many the search is asked for to choose them from. */
const SIMILAR_SHOWN = 5;
const SIMILAR_ASKED = 20;
/** A save's body: the body and ten resources at their limits, every character escaped, fit well inside. */
const SAVE_BODY_LIMIT = '1mb';

const BRAIN_TYPE_NAMES: readonly unknown[] = ['user', 'feedback', 'project', 'reference'];
const LINK_KINDS: readonly unknown[] = ['related', 'supersedes'];
const PROJECT_MEMORY_WORDS = "This is a project memory: only your person's own memories are saved, checked or deleted here. A change to a project memory is a request to its maintainers.";

/** A refusal found while a request is read or checked, answered with its status and `code` (SPEC 13.11). */
export class Refused extends Error {
  /** `extra` is more the answer says beside the words and the code (the project a confirmation is about). */
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}
export const invalid = (why: string): Refused => new Refused(400, 'invalid', why);
const noMemory = (): BrainError => new BrainError('not-found', 'No such memory');

/** Who is calling: the reader the access rules apply to, and the author a version is stored with. `brain` is the store that records them in the memory log. */
interface Caller {
  reader: BrainReader;
  sessionId: string;
  toucher: Toucher;
  author: BrainActor;
  brain: AuditedBrain;
}

type Gate = (req: Request, res: Response, write?: boolean) => Promise<BrainReader | null>;
type Opened = MemoryView & { current: NonNullable<MemoryView['current']> };

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function textField(body: Record<string, unknown>, name: string): string | undefined {
  const v = body[name];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw invalid(`${name} must be text`);
  return v;
}

function flagField(body: Record<string, unknown>, name: string): boolean {
  const v = body[name];
  if (v !== undefined && typeof v !== 'boolean') throw invalid(`${name} must be true or false`);
  return v === true;
}

function listField<T>(body: Record<string, unknown>, name: string, item: (v: unknown) => T): T[] | undefined {
  const v = body[name];
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw invalid(`${name} must be a list`);
  if (v.length > LIST_MAX) throw invalid(`${name} has at most ${LIST_MAX} entries`);
  return v.map(item);
}

const tagOf = (v: unknown): string => {
  if (typeof v !== 'string') throw invalid('tags is a list of text');
  return v;
};

const resourceOf = (v: unknown): BrainResourceInput => {
  if (!isObject(v)) throw invalid('resources is a list of objects with a name and content');
  const out: BrainResourceInput = {};
  for (const key of ['id', 'name', 'description', 'content'] as const) {
    const text = textField(v, key);
    if (text !== undefined) out[key] = text;
  }
  return out;
};

const linkOf = (v: unknown): BrainLinkInput => {
  if (!isObject(v) || !LINK_KINDS.includes(v.kind) || typeof v.id !== 'string' || !MEMORY_ID.test(v.id)) throw invalid('links is a list of { kind: related or supersedes, id }');
  return { kind: v.kind as BrainLinkInput['kind'], id: v.id };
};

/** The fields of a save as the request gives them; a field it does not name is absent. */
export type Fields = Omit<BrainSaveRequest, 'version' | 'links'> & { links: BrainLinkInput[] };

export function fieldsOf(body: Record<string, unknown>): Fields {
  if (body.type !== undefined && !BRAIN_TYPE_NAMES.includes(body.type)) throw invalid('type is user, feedback, project or reference');
  const links = listField(body, 'links', linkOf) ?? [];
  if (links.length > LINKS_PER_SAVE) throw invalid(`links names at most ${LINKS_PER_SAVE} memories`);
  return {
    type: body.type as Fields['type'],
    name: textField(body, 'name'),
    description: textField(body, 'description'),
    body: textField(body, 'body'),
    tags: listField(body, 'tags', tagOf),
    resources: listField(body, 'resources', resourceOf),
    links,
  };
}

/** What a save writes: what the request names, and the rest as `base` has it. A resource named by its id keeps what the request leaves out. */
export function mergedContent(f: Fields, base: BrainContent): BrainContentIn {
  const resources = f.resources?.map((r) => {
    const was = base.resources.find((x) => x.id === r.id);
    return { ...(r.id === undefined ? {} : { id: r.id }), name: r.name ?? was?.name ?? '', description: r.description ?? was?.description ?? '', content: r.content ?? was?.content ?? '' };
  });
  return {
    type: f.type ?? base.type,
    name: f.name ?? base.name,
    description: f.description ?? base.description,
    body: f.body ?? base.body,
    tags: f.tags ?? base.tags,
    resources: resources ?? base.resources,
  };
}

/**
 * The server's own check of what is about to be stored (SPEC 13.2 and 13.7): the lengths, control characters and tags, then the secret patterns over every text as it will be stored.
 * A refusal names the patterns and never the text.
 */
export function checkContent(input: BrainContentIn, limits: BrainLimits, current?: BrainContent): void {
  const c = checkedContent(input, limits, current);
  // The tags are also read as sent, before they were lowercased: a pattern can depend on the case.
  const texts = [c.name, c.description, c.body, ...c.tags, ...input.tags.map(cleanText), ...c.resources.flatMap((r) => [r.name, r.description, r.content])];
  const found = [...new Set(texts.flatMap((t) => secretPatternNames(t)))];
  if (found.length > 0) throw new Refused(422, 'secret-found', `Nothing was saved: the text looks like it holds a secret (${found.join(', ')}). Remove it and save again.`);
}

/**
 * A reason as it will be stored: cleaned to one line first, and only then measured and scanned, so a control character cannot split a key past the scan (#1697). `''` is no reason. A refusal names a secret's pattern and
 * never the text.
 */
export function cleanReason(given: unknown, max: number, tooLong: string, secret: (patterns: string) => string): string {
  const reason = typeof given === 'string' ? cleanLine(given) : '';
  if (reason.length > max) throw invalid(tooLong);
  const found = secretPatternNames(reason);
  if (found.length > 0) throw new Refused(422, 'secret-found', secret(found.join(', ')));
  return reason;
}

/** Why an agent removes a memory (#1697), which it has to say: its delete, and a maintainer agent's `remove` that applies at once. */
export function removalReason(given: unknown, needed: string = DELETE_REASON_NEEDED): string {
  const reason = cleanReason(given, TRASH_REASON_MAX,
    `Nothing was deleted: the reason is at most ${TRASH_REASON_MAX} characters. Say it in fewer words and delete again.`,
    (patterns) => `Nothing was deleted: the reason looks like it holds a secret (${patterns}). Remove it and delete again.`);
  if (reason === '') throw invalid(needed);
  return reason;
}

/** The delete route's reason. An older reporter sends none and is refused. */
const deleteReason = (body: unknown): string => removalReason(isObject(body) ? body.reason : undefined, `${DELETE_REASON_NEEDED} A reporter that sends none needs updating.`);

/** The words that say what a memory is about: those of its name of 3 characters or more, or every word when there is none. */
function topicWords(name: string): string[] {
  const all = [...new Set(tokenize(name))];
  const long = all.filter((w) => w.length >= 3);
  return long.length > 0 ? long : all;
}

export function mountBrainMemoryRoutes(router: Router, d: PeerDeps, gate: Gate, limits: RateWindows, requests: BrainRequests): void {
  const { fleet, logger } = d;
  const refuse = refuser(logger, 'brain.refused', { session: true });

  const failed = (req: Request, res: Response, err: unknown): void => {
    if (err instanceof IndexingError) return void res.set('Retry-After', String(err.retryAfter)).status(503).json({ ok: false, error: err.message, code: 'indexing' });
    if (err instanceof BrainError) return refuse(req, res, CODE_STATUS[err.code], err.message, { code: err.code, ...(err.limit ? { limit: err.limit } : {}) });
    if (err instanceof Refused) return refuse(req, res, err.status, err.message, { code: err.code });
    throw err;
  };

  /** One tool call: the gate, the agent behind the session, then the work, with its refusals answered as codes. */
  const handle = (work: (req: Request<NamedParams>, res: Response, who: Caller) => Promise<void>, write = false) =>
    asyncHandler(async (req, res) => {
      const reader = await gate(req, res, write);
      if (!reader) return;
      const sessionId = req.params.id!;
      // The agent is the id the server gave the session (SPEC 13.2, "Identity"), never one a call sends.
      const live = fleet.peers.messages.live(sessionId);
      if (!live) return void res.status(404).json({ ok: false, error: 'No such session.', code: 'not-found' });
      const agent = { id: String(live.agentId), name: live.name };
      const toucher: Toucher = { personId: reader.personId, agent, sessionId };
      res.set('Cache-Control', 'no-store');
      try {
        await work(req, res, { reader, sessionId, toucher, author: { kind: 'agent', ...agent }, brain: fleet.brainFor(toucher) });
      } catch (err) {
        failed(req, res, err);
      }
    });

  /** The header of a memory the reader may read, or `not-found`: an id that is not one, a memory that is not there and one that is denied are one answer. */
  const readableHeader = async (who: Caller, id: string) => {
    const header = MEMORY_ID.test(id) ? await who.brain.memoryHeader(id) : undefined;
    if (!header || !mayRead(who.reader, header)) throw noMemory();
    // A project memory that flags have hidden from its members and their agents is not found, until a maintainer clears the flags (#1404).
    if (header.kind === 'project' && header.projectId !== null && !(who.reader.maintainerOf ?? []).includes(header.projectId) && (await who.brain.isHidden(header.id))) throw noMemory();
    return header;
  };

  /** A maintainer's agent with the permission changes a project memory at once (SPEC 13.7); anyone else is told a change to it is a request. */
  const maintainerAct = async (who: Caller, res: Response, projectId: number | null): Promise<NonNullable<ReturnType<BrainRequests['agentActor']>>> => {
    const a = requests.agentActor(res, who.reader, who.sessionId);
    if (!a || projectId === null || !(await requests.maintains(a, projectId))) throw new Refused(403, 'not-a-maintainer', PROJECT_MEMORY_WORDS);
    return a;
  };

  /** A memory the reader may read, with its current version. Reading it is a full open in the memory log. */
  const readableView = async (who: Caller, id: string): Promise<Opened> => {
    await readableHeader(who, id);
    const view = await who.brain.memoryView(id);
    if (!view?.current || !mayRead(who.reader, view)) throw noMemory();
    return view as Opened;
  };

  /** What an answer says about the memory beside its text: whose it is, who wrote it and whether it is doubted, which the reporter's frame says (SPEC 13.7). */
  const aboutOf = async (m: Opened): Promise<BrainAbout> => ({
    kind: m.kind,
    project: m.projectId === null ? null : { id: m.projectId, name: (await fleet.storage.projects.get(m.projectId))?.name ?? '' },
    flagged: m.state === 'flagged',
    writtenBy: { kind: m.current.authorKind, name: m.current.authorName },
    weight: Math.round(fleet.brainSearch.index.weightAt(m.id, fleet.now()) * 100) / 100,
  });

  /** The linked memories the reader may read, and which of them supersede this one. An edge counts only between two of the same kind and project (SPEC 13.2), so a person's own memory never marks a project's one superseded. */
  const linksOf = async (who: Caller, m: Opened): Promise<Pick<BrainMemory, 'links' | 'supersededBy'> & { supersededByNames: string[] }> => {
    const edges = await who.brain.edgesOf(m.id);
    const otherOf = (e: { fromId: string; toId: string }): string => (e.fromId === m.id ? e.toId : e.fromId);
    // Only so many linked memories are read, so those that supersede this one are asked for first and are never the ones left out.
    const supersedes = (e: { kind: string; toId: string }): number => Number(e.kind === 'supersedes' && e.toId === m.id);
    const wanted = [...edges].sort((a, b) => supersedes(b) - supersedes(a)).map(otherOf);
    const linked = new Map((await fleet.brainSearch.summaries(who.reader, [...new Set(wanted)])).map((s) => [s.id, s]));
    const links = edges.flatMap((e) => {
      const s = linked.get(otherOf(e));
      return s ? [{ kind: e.kind, direction: e.fromId === m.id ? ('to' as const) : ('from' as const), id: s.id, name: s.name, description: s.description }] : [];
    });
    const supersededBy = edges.flatMap((e) => {
      const s = e.kind === 'supersedes' && e.toId === m.id ? linked.get(e.fromId) : undefined;
      return s && s.kind === m.kind && s.projectId === m.projectId ? [s.id] : [];
    });
    return { links, supersededBy, supersededByNames: supersededBy.map((id) => linked.get(id)!.name) };
  };

  router.get('/sessions/:id/brain/memories/:memoryId', toolCall(logger, 'podium_brain_get'), d.requireCertificate, handle(async (req, res, who) => {
    const m = await readableView(who, req.params.memoryId!);
    const c = m.current.content;
    const memory: BrainMemory = {
      id: m.id, ...(await aboutOf(m)), type: c.type, name: c.name, description: c.description, body: c.body, tags: c.tags,
      resources: c.resources.map((r) => ({ id: r.id, name: r.name, description: r.description, size: r.content.length })),
      version: m.current.id, updatedAt: m.updatedAt, checkedAt: m.checkedAt, ...(await linksOf(who, m)),
    };
    // The body is about to go to an agent (SPEC 13.4 and 13.2): the session may now vote on it, it counts as one use for the person that day, and `last_used` moves. No other route does either. The weight answered is the one before this use.
    await fleet.brainWeights.opened(who.toucher, who.sessionId, m.id);
    await who.brain.markUsed(m.id, fleet.now());
    res.json({ ok: true, memory });
  }));

  router.get('/sessions/:id/brain/memories/:memoryId/resources/:resourceId', toolCall(logger, 'podium_brain_resource'), d.requireCertificate, handle(async (req, res, who) => {
    // Always the current version's resource: one that a change removed is not found.
    const m = await readableView(who, req.params.memoryId!);
    const resource = m.current.content.resources.find((r) => r.id === req.params.resourceId);
    if (!resource) throw new BrainError('not-found', 'No such resource');
    const answer: BrainResourceAnswer = { ok: true, memoryId: m.id, version: m.current.id, ...(await aboutOf(m)), resource };
    res.json(answer);
  }));

  /** The save rate of the session, which a save and a delete both spend. Answers 429 and returns false when it is spent. */
  const maySave = (req: Request, res: Response, who: Caller): boolean => withinRate(limits, `saves:${who.sessionId}`, SAVE_RATES, 'saves and deletes from this session', refuse, req, res);

  /** Checks every memory a save links to before anything is written: one the reader may not read is not found, and only a person's own memories are linked here (SPEC 13.2, "Edges"). */
  const checkLinks = async (who: Caller, links: BrainLinkInput[], from: string | null): Promise<void> => {
    for (const l of links) {
      if (l.id === from) throw invalid('A memory is not linked to itself');
      if ((await readableHeader(who, l.id)).kind !== 'personal') throw new Refused(403, 'not-a-maintainer', PROJECT_MEMORY_WORDS);
    }
  };

  /** Makes the links of a save that was written. One whose memory went away since it was checked is named, not an error: the save is done and must not be sent again. */
  const addLinks = async (who: Caller, links: BrainLinkInput[], from: string): Promise<{ unlinked?: string[] }> => {
    const unlinked: string[] = [];
    for (const l of links) {
      try {
        await who.brain.addEdge({ kind: l.kind, fromId: from, toId: l.id, by: who.author }, fleet.now());
      } catch (err) {
        if (!(err instanceof BrainError)) throw err;
        unlinked.push(l.id);
      }
    }
    return unlinked.length > 0 ? { unlinked } : {};
  };

  /**
   * The person's own memories that a new one looks like (SPEC 13.7): those a search for its name finds whose name or summary holds at least half of the name's words. The search is a search like any other,
   * with its one entry in the memory log. It rejects while the index builds, so nothing is created unchecked unless the agent asks for that.
   */
  const similarTo = async (who: Caller, name: string): Promise<BrainSimilar[]> => {
    const words = topicWords(name);
    if (words.length === 0) return [];
    const page = await fleet.searchBrain(who.toucher, { id: who.sessionId, ownerId: who.reader.personId }, who.reader, { query: words.join(' '), kind: 'personal', limit: SIMILAR_ASKED });
    return page.items
      .filter((i) => {
        const held = new Set(tokenize(`${i.name} ${i.description}`));
        return words.filter((w) => held.has(w)).length * 2 >= words.length;
      })
      .slice(0, SIMILAR_SHOWN)
      .map((i) => ({ id: i.id, type: i.type, name: i.name, description: i.description, tags: i.tags, global: i.projectId === null, flagged: i.state === 'flagged' }));
  };

  router.post('/sessions/:id/brain/memories', toolCall(logger, 'podium_brain_save'), d.requireCertificate, jsonBody({ limit: SAVE_BODY_LIMIT }), handle(async (req, res, who) => {
    if (!maySave(req, res, who)) return;
    const body = isObject(req.body) ? req.body : {};
    const f = fieldsOf(body);
    const global = flagField(body, 'global');
    const anyway = flagField(body, 'anyway');
    const { type, name, description, body: text } = f;
    if (type === undefined || name === undefined || description === undefined || text === undefined) throw invalid('A new memory needs a type, a name, a description and a body');
    // The project is the session's own, never an argument (SPEC 13.3).
    const projectId = global ? null : who.reader.projectId;
    if (!global && projectId === null) throw new Refused(422, 'no-project', 'This directory has no project, so only a Global memory (of type user or feedback) can be saved here.');
    // The store refuses this too; said here so that no list of similar memories comes first for a save that cannot be made.
    if (global && type !== 'user' && type !== 'feedback') throw invalid('A Global memory is of type user or feedback');
    const content = mergedContent(f, { type, name, description, body: text, tags: [], resources: [] });
    checkContent(content, await who.brain.brainLimits());
    await checkLinks(who, f.links, null);
    if (!anyway) {
      const similar = await similarTo(who, name);
      if (similar.length > 0) {
        callOf(res).outcome = 'similar';
        callOf(res).memoryIds.push(...similar.map((s) => s.id));
        return void res.json({ ok: true, created: false, similar } satisfies BrainSaveAnswer);
      }
    }
    const m = await who.brain.createMemory({ kind: 'personal', ownerId: who.reader.personId, projectId, content, author: who.author }, fleet.now());
    callOf(res).memoryIds.push(m.id);
    res.status(201).json({ ok: true, created: true, id: m.id, version: m.versionId!, ...(await addLinks(who, f.links, m.id)) } satisfies BrainSaveAnswer);
  }, true));

  router.put('/sessions/:id/brain/memories/:memoryId', toolCall(logger, 'podium_brain_save'), d.requireCertificate, jsonBody({ limit: SAVE_BODY_LIMIT }), handle(async (req, res, who) => {
    if (!maySave(req, res, who)) return;
    const id = req.params.memoryId!;
    const header = await readableHeader(who, id);
    const body = isObject(req.body) ? req.body : {};
    if (header.kind !== 'personal') {
      const a = await maintainerAct(who, res, header.projectId);
      const out = await requests.apply(a, header.projectId!, { ...body, action: 'update', memoryId: id });
      return void res.json({ ok: true, created: false, id, version: out.version ?? header.versionId!, changed: out.changed } satisfies BrainSaveAnswer);
    }
    const version = textField(body, 'version');
    if (version === undefined) throw invalid('A change names the version it was made from: open the memory and send its version');
    const f = fieldsOf(body);
    const stale = (): BrainError => new BrainError('version-mismatch', 'The memory has a newer version: open it again and make the change to that one');
    if (version !== header.versionId) throw stale();
    await checkLinks(who, f.links, id);
    const limits = await who.brain.brainLimits();
    const out = await who.brain.changeMemory(id, (current) => {
      if (current.id !== version) throw stale();
      const content = mergedContent(f, current.content);
      checkContent(content, limits, current.content);
      return { version, content, author: who.author };
    }, fleet.now());
    res.json({ ok: true, created: false, id, version: out.memory.versionId!, changed: out.changed, ...(await addLinks(who, f.links, id)) } satisfies BrainSaveAnswer);
  }, true));

  /**
   * The header of a memory a delete may name: one the reader may read, or one of the person's own that is already in the trash and that they could read but for that, so that a repeated delete is answered as the first was.
   * Anything else is `not-found`, and a project memory that is readable is refused as a save is.
   */
  const deletable = async (who: Caller, id: string) => {
    const header = MEMORY_ID.test(id) ? await who.brain.memoryHeader(id) : undefined;
    const state = header?.kind === 'personal' && header.state === 'trashed' ? 'active' : header?.state;
    if (!header || !mayRead(who.reader, { ...header, state: state! })) throw noMemory();
    return header;
  };

  // A delete moves the memory to the trash for 30 days (SPEC 13.2); its person restores it in the console (#1402). The version is in the query, as an id and never text; why it is deleted is in the body (#1697).
  router.delete('/sessions/:id/brain/memories/:memoryId', toolCall(logger, 'podium_brain_delete'), d.requireCertificate, jsonBody(), handle(async (req, res, who) => {
    if (!maySave(req, res, who)) return;
    const header = await deletable(who, req.params.memoryId!);
    const version = req.query.version;
    if (typeof version !== 'string' || version === '') throw invalid('A delete names the version it was made from: open the memory and send its version');
    if (header.kind !== 'personal') {
      // A project memory: a maintainer's agent with the permission removes it at once, to Recently deleted, logged with the agent and the person; anyone else is refused.
      const a = await maintainerAct(who, res, header.projectId);
      await requests.apply(a, header.projectId!, { action: 'remove', memoryId: header.id, version, reason: deleteReason(req.body) });
      return void res.json({ ok: true, id: header.id, trashedAt: fleet.now() } satisfies BrainDeleteAnswer);
    }
    // The store checks the version in the transaction that trashes, and changes nothing for a memory already there.
    const row = await who.brain.trashMemory(header.id, who.author, fleet.now(), version, deleteReason(req.body));
    res.json({ ok: true, id: row.id, trashedAt: row.trashedAt! } satisfies BrainDeleteAnswer);
  }, true));

  // The agent checked a memory of its person's and it is still true (SPEC 13.2 and 13.7). A change of the text does not set the mark; only this does.
  router.post('/sessions/:id/brain/memories/:memoryId/checked', toolCall(logger, 'podium_brain_checked'), d.requireCertificate, handle(async (req, res, who) => {
    const header = await readableHeader(who, req.params.memoryId!);
    if (header.kind !== 'personal') throw new Refused(403, 'not-a-maintainer', PROJECT_MEMORY_WORDS);
    const row = await who.brain.markChecked(header.id, who.author, fleet.now());
    res.json({ ok: true, id: row.id, checkedAt: row.checkedAt! } satisfies BrainCheckedAnswer);
  }, true));
}
