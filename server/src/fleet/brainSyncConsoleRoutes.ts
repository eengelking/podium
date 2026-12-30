// The console's side of a sync of the brain with a harness's memory files (#1411, SPEC 13.5, 13.8 and 13.11, DECISIONS 82): the person reads the lists a first or a paused sync waits with, approves them file by file or all
// at once, throws one away, and settles a conflict beside its merge draft. The routes are on responding's browser router, so they have its sign-in and its `X-Podium-Respond: 1` on a change, and every answer is `Cache-Control: no-store`.
//
// All of it is the signed-in person's own data (a file's name and what it would become, the two texts of a conflict). Nothing here reads for an Admin: the admin secret has no person and is refused `admin-read-needs-notice`, and
// a named Admin is a person like any other, whose id the store is asked for and whose own uploads and conflicts are all they ever get, so no one is told because no one else reads (PROJECT.md, "An Admin Never Reads in
// Silence"). Another person's upload or conflict is `not-found`, and so is one that is not there. A conflict's texts are reached through `fleet.brainFor`, so each is in the person's own memory log.
import type { NextFunction, Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { jsonBody } from '../jsonBody.js';
import { CODE_STATUS } from './brainCall.js';
import { Refused, checkContent, invalid, isObject } from './brainMemoryRoutes.js';
import { contentOf, recordIn } from './brainSync.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { conflictParts, mergeRecords } from '../../../plugin/core/brainMerge.js';
import type { SyncRecord, SyncRecordIn } from '../../../plugin/core/brainSync.js';
import { BRAIN_TYPES, BrainError, type BrainActor, type ConflictChoice, type ConflictRow } from '../storage/brainRows.js';
import type { ImportEdit } from './brainSync.js';

const NO_PERSON_WORDS = 'the admin secret has no files or conflicts of its own: sign in with your own name and token';
const ID = /^[0-9a-f-]{36}$/;
const TYPES: readonly string[] = BRAIN_TYPES;

/** The Review changes of an approval (#1678): at most one list of a thousand, each naming its file and only the fields it changes. */
function editsOf(value: unknown): ImportEdit[] {
  if (value === undefined) return [];
  const words = (v: unknown): boolean => v === undefined || typeof v === 'string';
  const ok = (e: unknown): boolean =>
    isObject(e) && Number.isInteger(e.pos) && (e.pos as number) >= 0 && words(e.description) && words(e.body) && (e.type === undefined || TYPES.includes(e.type as string)) && (e.tags === undefined || (Array.isArray(e.tags) && e.tags.every((t) => typeof t === 'string')));
  if (!Array.isArray(value) || value.length > 1000 || !value.every(ok)) throw invalid('edits is a list of the files that were changed');
  return value as ImportEdit[];
}

export function mountBrainSyncConsoleRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;

  interface Me {
    id: number;
    author: BrainActor;
  }

  /** The signed-in person; the admin secret has no files of its own. Otherwise answers and returns null. */
  const viewer = async (req: Request, res: Response): Promise<Me | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your files' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: NO_PERSON_WORDS, code: 'admin-read-needs-notice' });
      return null;
    }
    res.set('Cache-Control', 'no-store');
    return { id: v.personId, author: { kind: 'person', id: String(v.personId), name: v.name } };
  };

  const failed = (res: Response, err: unknown): void => {
    if (err instanceof BrainError) return void res.status(CODE_STATUS[err.code]).json({ ok: false, error: err.message, code: err.code, ...(err.limit ? { limit: err.limit } : {}) });
    if (err instanceof Refused) return void res.status(err.status).json({ ok: false, error: err.message, code: err.code });
    throw err;
  };

  const attempt = async (res: Response, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (err) {
      failed(res, err);
    }
  };

  /** The machines of the person's own reporters by key, so a list can say where a file came from. */
  const machines = async (personId: number): Promise<Map<string, string>> => new Map((await fleet.peers.reporters.ofOwner(personId)).map((r) => [r.key, r.machine]));

  const idOf = (req: Request): string => {
    const id = String(req.params.id);
    if (!ID.test(id)) throw new BrainError('not-found', 'No such item');
    return id;
  };

  // The lists a first sync (`import`) or a paused sync (`pause`) waits with, and what each file would become.
  browser.get('/brain/sync/imports', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const names = await machines(me.id);
      // A machine in memory mode runs no sync, so what is approved there is made at once (SPEC 13.12); the page says which it is.
      const memory = new Map<string, boolean>();
      const uploads = [];
      for (const u of await fleet.brainSync.imports(me.id)) {
        if (!memory.has(u.reporterKey)) {
          const mode = await fleet.storage.brainAccess.modeOf(u.reporterKey);
          memory.set(u.reporterKey, mode.personId === me.id && mode.chosen === 'memory' && mode.on);
        }
        uploads.push({ ...u, machine: names.get(u.reporterKey) ?? 'A machine that is gone', memoryMode: u.kind === 'import' && memory.get(u.reporterKey) === true });
      }
      res.json({ ok: true, uploads });
    });
  }));

  // What the menu's counts are made of (#1678): the lists with no file's name or text, so that a count asked at every change of the brain sends none.
  browser.get('/brain/sync/waiting', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => void res.json({ ok: true, uploads: await fleet.brainSync.waiting(me.id) }));
  }));

  // A body that holds a memory's text (the texts changed in Review, a conflict's merged result) has its own parser (`hasOwnBody`), and the sign-in is checked before it is read.
  const signedIn = asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    if (await viewer(req, res)) next();
  });
  browser.post('/brain/sync/imports/:id/approve', signedIn, jsonBody({ limit: '4mb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const id = idOf(req);
      const body = isObject(req.body) ? req.body : {};
      let positions: number[] | 'all';
      if (body.all === true) positions = 'all';
      else if (Array.isArray(body.positions) && body.positions.length <= 1000 && body.positions.every((p) => Number.isInteger(p) && (p as number) >= 0)) positions = body.positions as number[];
      else throw invalid('Send all: true, or positions: a list of file positions');
      const edits = editsOf(body.edits);
      // A reporter in memory mode runs no sync that would carry an approval out, so an approved import is made here, as the person's own memories (SPEC 13.12, uploading only: the local files stay).
      const upload = (await fleet.brainSync.imports(me.id)).find((u) => u.id === id);
      const mode = upload?.kind === 'import' ? await fleet.storage.brainAccess.modeOf(upload.reporterKey) : null;
      const inMemory = mode !== null && mode.personId === me.id && mode.chosen === 'memory' && mode.on;
      const brain = fleet.brainFor({ personId: me.id });
      const approved = await fleet.brainSync.approve(me.id, id, { positions, edits }, { name: me.author.name, limits: await brain.brainLimits(), keepLeft: !inMemory });
      const made = inMemory ? await fleet.brainSync.applyImport({ personId: me.id, author: me.author, brain }, id) : null;
      void fleet.brainChanged([]);
      res.json({ ok: true, approved, ...(made ? { made: made.made, skipped: made.skipped, duplicates: made.duplicates, notGlobal: made.notGlobal } : {}) });
    });
  }));

  browser.delete('/brain/sync/imports/:id', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      await fleet.brainSync.discard(me.id, idOf(req));
      void fleet.brainChanged([]);
      res.json({ ok: true });
    });
  }));

  /** The person's open conflict by id, or `not-found`: the store lists only the open conflicts of their own active memories, so another person's and a settled one are not in it. */
  const conflictOf = async (me: Me, id: string): Promise<ConflictRow> => {
    const found = (await fleet.brainFor({ personId: me.id }).openConflictsOf(me.id)).find((c) => c.id === id);
    if (!found) throw new BrainError('not-found', 'No such conflict');
    return found;
  };

  const versionOf = async (me: Me, versionId: string) => (await fleet.brainFor({ personId: me.id }).memoryVersion(versionId))?.content;

  browser.get('/brain/sync/conflicts', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const names = await machines(me.id);
      // The store names each memory from its current version without reading it as the person does, so a list is no `open` in their log for each row.
      const list = (await fleet.brainFor({ personId: me.id }).openConflictsOf(me.id)).map((c) => ({
        id: c.id, memoryId: c.memoryId, name: c.name || 'A memory', machine: names.get(c.reporterKey) ?? 'A machine that is gone', harness: c.harness, folderId: c.folderId, createdAt: c.createdAt,
      }));
      res.json({ ok: true, conflicts: list });
    });
  }));

  // One conflict: the memory's version (the server's), the local side the file held, the version both were made from (gone when it was purged), and the draft of the merge made by the shared code of `plugin/core`.
  browser.get('/brain/sync/conflicts/:id', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const c = await conflictOf(me, idOf(req));
      const [server, local, baseRow] = await Promise.all([versionOf(me, c.serverVersion), versionOf(me, c.sideVersion), fleet.brainFor({ personId: me.id }).memoryVersion(c.baseVersion)]);
      const base = baseRow?.content;
      // The memory moved on since the conflict was opened: the current version is the one to settle against, and the stored one is what the file was compared with.
      const current = (await fleet.brainFor({ personId: me.id }).memoryView(c.memoryId))?.current?.content ?? server;
      if (!current || !local) throw new BrainError('not-found', 'No such conflict');
      const names = await machines(me.id);
      let draft: SyncRecordIn = current;
      let clean = false;
      let fields: string[] = [];
      if (base) {
        const out = mergeRecords({ base: base as SyncRecord, local: local as SyncRecordIn, server: current as SyncRecord });
        if ('merged' in out) {
          draft = out.merged;
          clean = true;
        } else {
          draft = out.draft;
          fields = [...new Set(out.conflicts.map((x) => x.field))];
        }
      }
      res.json({
        ok: true,
        conflict: { id: c.id, memoryId: c.memoryId, machine: names.get(c.reporterKey) ?? 'A machine that is gone', harness: c.harness, folderId: c.folderId, createdAt: c.createdAt },
        base: base ?? null, baseAt: baseRow?.t ?? null, server: current, local, draft, clean, fields,
        // The conflict change by change (#1677): what the console's chooser shows, from the same rules as the draft.
        parts: conflictParts((base as SyncRecord | undefined) ?? null, local as SyncRecordIn, current as SyncRecord),
      });
    });
  }));

  // The person's choice: either side as it is, or a text of their own (the draft edited). A text is checked as any save is, for its limits and for a secret.
  browser.post('/brain/sync/conflicts/:id/resolve', signedIn, jsonBody({ limit: '1mb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const c = await conflictOf(me, idOf(req));
      const body = isObject(req.body) ? req.body : {};
      const brain = fleet.brainFor({ personId: me.id });
      let choice: ConflictChoice;
      if (body.choice === 'server' || body.choice === 'local') choice = body.choice;
      else if (body.choice === 'merged') {
        const content = contentOf(recordIn(body.content));
        const current = (await brain.memoryView(c.memoryId))?.current?.content;
        checkContent(content, await brain.brainLimits(), current);
        choice = { content };
      } else throw invalid('choice is server, local or merged');
      const out = await brain.resolveConflict(c.id, choice, me.author, fleet.now());
      res.json({ ok: true, resolution: out.conflict.resolution, memoryId: c.memoryId, version: out.conflict.resolvedVersion });
    });
  }));
}
