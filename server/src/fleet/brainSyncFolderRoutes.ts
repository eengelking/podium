// The console's side of a memory folder, and of two smaller things the sync of memory files leaves for its person (#1411, SPEC 13.5, 13.8 and 13.12): the Folders tab of a machine (which project a folder maps to, Include
// Global memories, Pinned only with the size of the index each choice makes, and re-linking a folder that moved), the notice of a memory a sync merged by itself, and the ask to a reporter in memory mode to list its memory
// files once. All of it is the signed-in person's own: the admin secret has no person and is refused `admin-read-needs-notice`, another person's folder, reporter or memory is `not-found`, and an Admin who is a person
// is a person like any other here, so no one else's list is read and no one is told (PROJECT.md, "An Admin Never Reads in Silence"). No answer holds the text of a memory, only names and counts.
import type { Request, Response, Router } from 'express';
import { asyncHandler } from './asyncHandler.js';
import { REFUSED_WORDS, reporterRefused } from './refusedReporters.js';
import { jsonBody } from '../jsonBody.js';
import { CODE_STATUS } from './brainCall.js';
import { Refused, invalid, isObject } from './brainMemoryRoutes.js';
import type { BrowserHelpers, PeerDeps } from './peerRoutes.js';
import { BrainError, type MirrorFolder, type SyncFolderChange } from '../storage/brainRows.js';

const NO_PERSON_WORDS = 'the admin secret has no folders or memories of its own: sign in with your own name and token';
const ID = /^[0-9a-f-]{36}$/;
const FOLDER_TEXT = /^[A-Za-z0-9._:-]{1,64}$/;

/** Where a folder stands: not found where it was, waiting for its first sync, paused, with no project, or up to date. */
const stateOf = (f: { present: boolean; includeGlobal: boolean }, waiting: readonly { kind: string }[], project: number | null) =>
  !f.present ? 'moved' : waiting.some((u) => u.kind === 'import') ? 'first' : waiting.some((u) => u.kind === 'pause') ? 'paused' : project === null && !f.includeGlobal ? 'noproject' : 'ok';

const sameFolder = (a: MirrorFolder, b: MirrorFolder) => a.reporterKey === b.reporterKey && a.harness === b.harness && a.folderId === b.folderId;

/** The folders of each of a person's machines that the Brain cell names, by id, in the order the list has them (#1693). A folder has no project when none of yours is mapped to it, whatever its state. */
export interface FolderNeeds {
  moved: string[];
  first: string[];
  noproject: string[];
}
export async function folderNeedsOf(fleet: PeerDeps['fleet'], personId: number): Promise<Map<string, FolderNeeds>> {
  const brain = fleet.brainFor({ personId });
  const rows = await brain.syncFoldersOf(personId);
  const out = new Map<string, FolderNeeds>();
  if (!rows.length) return out;
  const [uploads, projects] = await Promise.all([fleet.brainSync.imports(personId), fleet.storage.projects.projectsOf(personId)]);
  const mine = new Set(projects.map((p) => p.id));
  for (const f of rows) {
    const project = f.projectId ?? f.seenProjectId;
    const state = stateOf(f, uploads.filter((u) => sameFolder(u, f)), project);
    const needs = out.get(f.reporterKey) ?? { moved: [], first: [], noproject: [] };
    out.set(f.reporterKey, needs);
    if (state === 'moved') needs.moved.push(f.folderId);
    else {
      if (state === 'first') needs.first.push(f.folderId);
      if (project === null || !mine.has(project)) needs.noproject.push(f.folderId);
    }
  }
  return out;
}

export function mountBrainSyncFolderRoutes(browser: Router, d: PeerDeps, h: BrowserHelpers): void {
  const { fleet } = d;

  const viewer = async (req: Request, res: Response): Promise<{ id: number } | null> => {
    const v = await h.viewerOf(req);
    if (!v) {
      res.status(401).json({ ok: false, error: 'sign in to see your folders' });
      return null;
    }
    if (v.personId === null) {
      res.status(403).json({ ok: false, error: NO_PERSON_WORDS, code: 'admin-read-needs-notice' });
      return null;
    }
    res.set('Cache-Control', 'no-store');
    return { id: v.personId };
  };

  const attempt = async (res: Response, work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (err) {
      if (err instanceof BrainError) return void res.status(CODE_STATUS[err.code]).json({ ok: false, error: err.message, code: err.code });
      if (err instanceof Refused) return void res.status(err.status).json({ ok: false, error: err.message, code: err.code });
      throw err;
    }
  };

  /** One of the person's own reporters, or `not-found`: another person's and one that is not there are one answer. */
  const ownReporter = async (personId: number, key: unknown): Promise<{ key: string; machine: string }> => {
    const found = typeof key === 'string' && key.length >= 1 && key.length <= 383 ? (await fleet.peers.reporters.ofOwner(personId)).find((r) => r.key === key && !r.adminSecret) : undefined;
    if (!found) throw new BrainError('not-found', 'No reporter of yours has that key');
    return { key: found.key, machine: found.machine };
  };

  const notRefused = async (personId: number, key: string): Promise<void> => {
    if (await reporterRefused(d, personId, key, fleet.now())) throw new Refused(403, 'reporter-refused', REFUSED_WORDS);
  };

  const folderIn = (b: Record<string, unknown>): MirrorFolder => {
    if (typeof b.reporterKey !== 'string' || typeof b.harness !== 'string' || typeof b.folderId !== 'string' || !FOLDER_TEXT.test(b.harness) || !FOLDER_TEXT.test(b.folderId)) throw invalid('reporterKey, harness and folderId name a folder');
    return { reporterKey: b.reporterKey, harness: b.harness, folderId: b.folderId };
  };

  // The folders of the person's machines, each with where it stands: waiting for its first sync, paused, not found where it was, with no project, or up to date; and what its index would weigh.
  browser.get('/brain/sync/folders', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const brain = fleet.brainFor({ personId: me.id });
      const names = new Map((await fleet.peers.reporters.ofOwner(me.id)).filter((r) => !r.adminSecret).map((r) => [r.key, r.machine]));
      const projects = new Map((await fleet.storage.projects.projectsOf(me.id)).map((p) => [p.id, p.name]));
      const uploads = await fleet.brainSync.imports(me.id);
      const rows = (await brain.syncFoldersOf(me.id)).filter((f) => names.has(f.reporterKey));
      // The index is counted once for each project and Include Global the folders ask for, however many folders share them.
      const sizes = new Map<string, ReturnType<typeof brain.syncIndexSize>>();
      const sizeOf = (project: number | null, includeGlobal: boolean) => {
        const key = `${project}|${includeGlobal}`;
        if (!sizes.has(key)) sizes.set(key, brain.syncIndexSize(me.id, project, includeGlobal));
        return sizes.get(key)!;
      };
      const out = [];
      for (const f of rows) {
        const project = f.projectId ?? f.seenProjectId;
        const waiting = uploads.filter((u) => sameFolder(u, f));
        const mirrors = await brain.mirrorsOf(f, fleet.now());
        const state = stateOf(f, waiting, project);
        out.push({
          reporterKey: f.reporterKey, machine: names.get(f.reporterKey)!, harness: f.harness, folderId: f.folderId, label: f.label, files: f.files, state,
          projectId: project === null || !projects.has(project) ? null : project, projectName: project === null ? null : (projects.get(project) ?? null), named: f.projectId !== null,
          includeGlobal: f.includeGlobal, pinnedOnly: f.pinnedOnly, lastSynced: mirrors.reduce<number | null>((t, m) => (t === null || m.syncedAt > t ? m.syncedAt : t), null),
          index: await sizeOf(project, f.includeGlobal),
          // The folders of the same machine and harness that are there now, which a folder that moved may be re-linked to (never guessed).
          relinkTo: f.present ? [] : rows.filter((o) => o.reporterKey === f.reporterKey && o.harness === f.harness && o.folderId !== f.folderId && o.present).map((o) => ({ folderId: o.folderId, label: o.label, files: o.files })),
        });
      }
      res.json({ ok: true, folders: out, projects: [...projects].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id) });
    });
  }));

  browser.put('/brain/sync/folders', jsonBody({ limit: '8kb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const b = isObject(req.body) ? req.body : {};
      const folder = folderIn(b);
      await ownReporter(me.id, folder.reporterKey);
      await notRefused(me.id, folder.reporterKey);
      const change: SyncFolderChange = {};
      if (b.includeGlobal !== undefined) {
        if (typeof b.includeGlobal !== 'boolean') throw invalid('includeGlobal is true or false');
        change.includeGlobal = b.includeGlobal;
      }
      if (b.pinnedOnly !== undefined) {
        if (typeof b.pinnedOnly !== 'boolean') throw invalid('pinnedOnly is true or false');
        change.pinnedOnly = b.pinnedOnly;
      }
      if (b.projectId !== undefined) {
        if (b.projectId !== null && (!Number.isSafeInteger(b.projectId) || (b.projectId as number) < 1)) throw invalid('projectId is a project id, or null for none');
        // Only a project the person is a member of can be named: a folder maps their own memories to it.
        if (b.projectId !== null && !(await fleet.storage.projects.projectsOf(me.id)).some((p) => p.id === b.projectId)) throw new Refused(403, 'not-a-member', 'You are not a member of that project.');
        change.projectId = b.projectId as number | null;
      }
      if (Object.keys(change).length === 0) throw invalid('Send includeGlobal, pinnedOnly or projectId');
      const row = await fleet.brainFor({ personId: me.id }).setSyncFolder(me.id, folder, change, fleet.now());
      void fleet.brainChanged([]);
      res.json({ ok: true, projectId: row.projectId, includeGlobal: row.includeGlobal, pinnedOnly: row.pinnedOnly });
    });
  }));

  browser.post('/brain/sync/folders/relink', jsonBody({ limit: '8kb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const b = isObject(req.body) ? req.body : {};
      const from = folderIn(b);
      await ownReporter(me.id, from.reporterKey);
      await notRefused(me.id, from.reporterKey);
      if (typeof b.to !== 'string' || !FOLDER_TEXT.test(b.to)) throw invalid('to is the id of the folder it is now');
      const row = await fleet.brainFor({ personId: me.id }).relinkSyncFolder(me.id, from.reporterKey, from.harness, from.folderId, b.to, fleet.now());
      void fleet.brainChanged([]);
      res.json({ ok: true, folderId: row.folderId });
    });
  }));

  // The memories a sync merged by itself that the person has not looked at, by id (a notice, never the text).
  browser.get('/brain/sync/merges', asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      res.json({ ok: true, merges: await fleet.brainFor({ personId: me.id }).mergeNoticesOf(me.id) });
    });
  }));

  browser.post('/brain/sync/merges/seen', jsonBody({ limit: '4kb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const b = isObject(req.body) ? req.body : {};
      if (typeof b.memoryId !== 'string' || !ID.test(b.memoryId)) throw new BrainError('not-found', 'No such memory');
      const was = await fleet.brainFor({ personId: me.id }).clearMergeNotice(me.id, b.memoryId);
      void fleet.brainChanged([]);
      res.json({ ok: true, cleared: was });
    });
  }));

  // The person asks a machine in memory mode to list its memory files once, or takes the ask back (SPEC 13.12). The machine does it at its next session and the list waits in Import.
  browser.put('/brain/sync/import-ask', jsonBody({ limit: '4kb' }), asyncHandler(async (req, res) => {
    const me = await viewer(req, res);
    if (!me) return;
    await attempt(res, async () => {
      const b = isObject(req.body) ? req.body : {};
      const reporter = await ownReporter(me.id, b.reporterKey);
      await notRefused(me.id, reporter.key);
      if (typeof b.ask !== 'boolean') throw invalid('ask is true or false');
      const brain = fleet.brainFor({ personId: me.id });
      if (b.ask) {
        const mode = await fleet.storage.brainAccess.modeOf(reporter.key);
        if (mode.personId !== me.id || mode.chosen !== 'memory' || !mode.on) throw new Refused(403, 'brain-off', 'Memory mode is not on for this machine, so there is nothing to import into it yet.');
        await brain.askImport(me.id, reporter.key, fleet.now());
      } else await brain.clearImportAsk(reporter.key);
      fleet.brainAccessChanged();
      res.json({ ok: true, asked: b.ask });
    });
  }));
}
