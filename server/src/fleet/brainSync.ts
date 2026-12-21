// The server's side of a sync of the brain with a harness's memory files (#1408, SPEC 13.5 and 13.11, DECISIONS 80 and 82). It gathers what the plan needs, answers it (`syncPlan.ts` decides), and carries out what the
// reporter asks: a push (a compare-and-swap through the save path), a conflict's local side, the list of a first or a paused sync, and a confirm that moves mirrors and trashes.
//
// Everything here is the signed-in person's own data, reached through their reporter's certificate and their live session. A memory is reached through `fleet.brainFor`, so each touch of one is in the memory log
// (an `open` for a version read, a `change` for a push, a `create` for a new memory, a `delete` for a trash); a pull that only compares hashes reads no text and leaves no entry. What stores or returns the text of a
// file that changes no memory (an upload, a conflict's local side) goes through the store's `internal` methods, which only this service holds. No Admin read goes through here: an Admin is a person like any other
// on these routes, with their own memories, and the admin secret has no person (`no-person`).
import type {
  SyncConfirmAnswer, SyncConfirmRequest, SyncConflictAnswer, SyncConflictRequest, SyncFolderRef, SyncPlanAnswer, SyncPlanRequest, SyncPushAnswer, SyncPushRequest, SyncRecordIn, SyncUploadAnswer, SyncUploadFileIn, SyncUploadRequest, SyncVersionAnswer,
} from '../../../plugin/core/brainSync.js';
import { SYNC_CALL_MAX, SYNC_TRASHES_DAY_MAX, SYNC_TRASHES_MAX } from '../../../plugin/core/brainSync.js';
import type { BrainActor, BrainContentIn, BrainLimits, BrainReader, BrainType, MemoryView, MirrorFolder, SyncOrigin, SyncUpload, VersionRow } from '../storage/brainRows.js';
import { slicer } from '../storage/batches.js';
import { BrainError, DAY_MS, SYNC_FOLDER_MAX, SYNC_HARNESS_MAX, SYNC_UPLOAD_KEEP_DAYS, checkedContent, contentHash, uploadHash, uploadStub } from '../storage/brainRows.js';
import type { BrainAccessApi, BrainStore } from '../storage/types.js';
import type { AuditedBrain } from '../brain/memoryLog.js';
import type { BrainGrant } from '../brain/switches.js';
import { planSync } from '../brain/syncPlan.js';
import { MEMORY_ID } from './brainCall.js';
import { Refused, checkContent, invalid, isObject } from './brainMemoryRoutes.js';

/** The store's methods that hold or return the text of a file without changing a memory. Only this service has them. */
type Internal = Pick<BrainStore, 'saveSyncUpload' | 'syncUpload' | 'syncUploadsOf' | 'approveSyncUpload' | 'editSyncUploadItem' | 'noteFirstSync' | 'settleSyncUpload' | 'noteSyncUploadSent' | 'syncUploadEdit' | 'deleteSyncUpload' | 'openConflict'>;

/** A person's change to one file of a waiting list, in Review (#1678). A field that is not named is left as the file has it. */
export interface ImportEdit {
  pos: number;
  type?: BrainType;
  description?: string;
  body?: string;
  tags?: string[];
}

/** Where a memory the folder does not have came from, for the list the person reads: who wrote its current version, or the offer or copy it began as. */
function originOf(view: MemoryView, current: VersionRow): SyncOrigin {
  if (view.sourceMemory !== null) return { by: view.approvedBy === null ? 'copy' : 'offer', name: view.writtenByName, at: view.createdAt };
  const by = current.authorKind === 'agent' ? 'agent' : current.authorKind === 'person' ? 'you' : 'review';
  return { by, name: current.authorName, at: current.t };
}

/** Who is calling: the person's reader, the reporter's grant, the agent behind the session, and the store that writes the memory log for them. */
export interface SyncCaller {
  reader: BrainReader;
  grant: BrainGrant;
  author: BrainActor;
  brain: AuditedBrain;
}

/** One item of a waiting upload as the console shows it: a file to upload, or a memory the sync writes (`write`). */
interface ImportItem {
  pos: number;
  name: string;
  memoryId: string | null;
  scan: string | null;
  approved: boolean;
  type: string;
  title: string;
  description: string;
  body: string;
  tags: string[];
  write: boolean;
  origin: SyncOrigin | null;
}
/** A first or a paused sync's upload as the console shows it. `endsAt` is when it is purged if nobody approved it. */
export interface ImportUpload {
  id: string;
  kind: 'import' | 'pause';
  reporterKey: string;
  harness: string;
  folderId: string;
  createdAt: number;
  endsAt: number;
  items: ImportItem[];
}

const NOT_FOUND = 'No such memory';
const WORDS = {
  off: 'Sync is off for this reporter: its person has not turned it on in My reporters.',
  pull: 'Sync is set to pull only for this reporter (or it is set to Read): files are written from the brain and nothing is uploaded.',
  memory: 'This reporter is in memory mode, where the brain does not sync files.',
  noProject: 'This directory has no project, so only its Global memories sync, and only when Include Global memories is on for the folder.',
  paused: 'This sync waits for its person: more would be trashed than a sync may without being asked. They approve it in the console.',
} as const;

const HASH = /^[0-9a-f]{16,128}$/;
const FOLDER_TEXT = /^[A-Za-z0-9._:-]+$/;
const FILE_MAX = 300;
const NAME_MAX = 300;

const str = (v: unknown, what: string, max: number): string => {
  if (typeof v !== 'string' || v === '' || v.length > max) throw invalid(`${what} is text of 1 to ${max} characters`);
  return v;
};
const memoryIdOf = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !MEMORY_ID.test(v)) throw invalid(`${what} is a memory id`);
  return v;
};
const listOf = <T>(v: unknown, what: string, item: (x: unknown) => T): T[] => {
  if (!Array.isArray(v) || v.length > SYNC_CALL_MAX) throw invalid(`${what} is a list of at most ${SYNC_CALL_MAX}`);
  return v.map(item);
};
const obj = (v: unknown, what: string): Record<string, unknown> => {
  if (!isObject(v)) throw invalid(`${what} is an object`);
  return v;
};
const bool = (v: unknown, what: string): boolean => {
  if (typeof v !== 'boolean') throw invalid(`${what} is true or false`);
  return v;
};

const folderIdOf = (v: unknown, what: string): string => {
  const id = str(v, what, SYNC_FOLDER_MAX);
  if (!FOLDER_TEXT.test(id)) throw invalid(`${what} is letters, digits and . _ : -`);
  return id;
};

/** The folder a call is about. */
function folderIn(b: Record<string, unknown>): SyncFolderRef {
  const harness = str(b.harness, 'harness', SYNC_HARNESS_MAX);
  const folderId = str(b.folderId, 'folderId', SYNC_FOLDER_MAX);
  if (!FOLDER_TEXT.test(harness) || !FOLDER_TEXT.test(folderId)) throw invalid('harness and folderId are letters, digits and . _ : -');
  return { harness, folderId };
}

export function recordIn(v: unknown): SyncRecordIn {
  const r = obj(v, 'record');
  const text = (k: string): string => {
    if (typeof r[k] !== 'string') throw invalid(`record.${k} must be text`);
    return r[k] as string;
  };
  if (!Array.isArray(r.tags) || r.tags.some((t) => typeof t !== 'string')) throw invalid('record.tags is a list of text');
  if (!Array.isArray(r.resources) || r.resources.length > 100) throw invalid('record.resources is a list of at most 100');
  const resources = r.resources.map((x) => {
    const o = obj(x, 'a resource');
    for (const k of ['name', 'description', 'content']) if (typeof o[k] !== 'string') throw invalid(`a resource's ${k} must be text`);
    if (o.id !== undefined && typeof o.id !== 'string') throw invalid("a resource's id must be text");
    return { ...(o.id === undefined ? {} : { id: o.id as string }), name: o.name as string, description: o.description as string, content: o.content as string };
  });
  const type = text('type');
  if (!['user', 'feedback', 'project', 'reference'].includes(type)) throw invalid('type is user, feedback, project or reference');
  return { type: type as SyncRecordIn['type'], name: text('name'), description: text('description'), body: text('body'), tags: r.tags as string[], resources };
}

export const contentOf = (r: SyncRecordIn): BrainContentIn => ({ type: r.type, name: r.name, description: r.description, body: r.body, tags: r.tags, resources: r.resources });

export function planIn(body: unknown): SyncPlanRequest {
  const b = obj(body, 'the body');
  const folder = obj(b.folder, 'folder');
  const count = folder.managedFiles;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) throw invalid('folder.managedFiles is a count');
  return {
    ...folderIn(b),
    lastChange: b.lastChange === null ? null : str(b.lastChange, 'lastChange', 64),
    includeGlobal: bool(b.includeGlobal, 'includeGlobal'),
    folder: {
      exists: bool(folder.exists, 'folder.exists'), readable: bool(folder.readable, 'folder.readable'), managedFiles: count,
      ...(folder.label === undefined ? {} : { label: str(folder.label, 'folder.label', 255) }),
      ...(folder.missing === undefined ? {} : { missing: listOf(folder.missing, 'folder.missing', (x) => folderIdOf(x, 'a missing folder')) }),
    },
    ...(b.adopted === undefined ? {} : { adopted: folderIdOf(b.adopted, 'adopted') }),
    entries: listOf(b.entries, 'entries', (x) => {
      const e = obj(x, 'an entry');
      const hash = e.hash === 'missing' || e.hash === 'unreadable' ? e.hash : HASH.test(String(e.hash)) ? String(e.hash) : null;
      if (hash === null) throw invalid('an entry hash is a hash, missing or unreadable');
      return { memoryId: memoryIdOf(e.memoryId, 'an entry'), baseVersion: memoryIdOf(e.baseVersion, 'an entry base'), hash };
    }),
    files: listOf(b.files, 'files', (x) => {
      const f = obj(x, 'a file');
      if (!HASH.test(String(f.hash))) throw invalid('a file hash is a hash');
      return { file: str(f.file, 'a file key', FILE_MAX), name: str(f.name, 'a file name', NAME_MAX), hash: String(f.hash) };
    }),
    released: listOf(b.released, 'released', (x) => memoryIdOf(x, 'a released file')),
    ...(b.upload === undefined ? {} : { upload: memoryIdOf(b.upload, 'upload') }),
  };
}

export function pushIn(body: unknown): SyncPushRequest {
  const b = obj(body, 'the body');
  const out: SyncPushRequest = { memoryId: b.memoryId === null ? null : memoryIdOf(b.memoryId, 'memoryId'), record: recordIn(b.record) };
  if (b.version !== undefined) out.version = memoryIdOf(b.version, 'version');
  if (b.mergedFrom !== undefined) out.mergedFrom = memoryIdOf(b.mergedFrom, 'mergedFrom');
  if (b.global !== undefined) out.global = bool(b.global, 'global');
  // The folder a new memory comes from, both or neither (#1411).
  if (b.harness !== undefined || b.folderId !== undefined) {
    const f = folderIn(b);
    out.harness = f.harness;
    out.folderId = f.folderId;
  }
  return out;
}

export function conflictIn(body: unknown): SyncConflictRequest {
  const b = obj(body, 'the body');
  return { ...folderIn(b), memoryId: memoryIdOf(b.memoryId, 'memoryId'), base: memoryIdOf(b.base, 'base'), record: recordIn(b.record) };
}

export function uploadIn(body: unknown): SyncUploadRequest {
  const b = obj(body, 'the body');
  if (b.kind !== 'import' && b.kind !== 'pause') throw invalid('kind is import or pause');
  return {
    ...folderIn(b),
    kind: b.kind,
    ...(b.label === undefined ? {} : { label: str(b.label, 'label', 255) }),
    files: listOf<SyncUploadFileIn>(b.files, 'files', (x) => {
      const f = obj(x, 'a file');
      const memoryId = f.memoryId === undefined || f.memoryId === null ? null : memoryIdOf(f.memoryId, 'a file memoryId');
      const scan = f.scan === undefined || f.scan === null ? null : str(f.scan, 'a scan result', 120);
      return { name: str(f.name, 'a file name', NAME_MAX), memoryId, scan, ...(f.content === undefined ? {} : { content: recordIn(f.content) }) };
    }),
  };
}

export function confirmIn(body: unknown): SyncConfirmRequest {
  const b = obj(body, 'the body');
  const pair = (x: unknown): { memoryId: string; version: string } => {
    const e = obj(x, 'an entry');
    return { memoryId: memoryIdOf(e.memoryId, 'an entry'), version: memoryIdOf(e.version, 'an entry version') };
  };
  return {
    ...folderIn(b),
    entries: listOf(b.entries, 'entries', pair),
    dropped: listOf(b.dropped, 'dropped', (x) => memoryIdOf(x, 'a dropped memory')),
    trashed: listOf(b.trashed, 'trashed', pair),
    ...(b.upload === undefined ? {} : { upload: memoryIdOf(b.upload, 'upload') }),
  };
}

export class BrainSync {
  constructor(
    private readonly store: Internal,
    private readonly access: Pick<BrainAccessApi, 'syncDirectionOf'>,
    private readonly now: () => number,
  ) {}

  /**
   * What the reporter may do: `off` (the person has not turned sync on, or the mode is memory), `pull`, or `both`. A reporter set to Read pulls whatever the person set, because nothing may be saved from it (SPEC 13.1).
   * Another person's setting for this reporter's key is not this person's choice.
   */
  async direction(c: Pick<SyncCaller, 'grant'>): Promise<'off' | 'pull' | 'both'> {
    if (c.grant.mode !== 'sync') return 'off';
    const set = await this.access.syncDirectionOf(c.grant.reporterKey);
    if (set.personId !== c.grant.personId || set.direction === 'off') return 'off';
    return set.direction === 'both' && c.grant.access === 'readwrite' ? 'both' : 'pull';
  }

  /** The refusal of a call that needs a direction the reporter does not have, or null. `write` is for a call that uploads: only `both`. */
  async refusal(c: Pick<SyncCaller, 'grant'>, write: boolean): Promise<Refused | null> {
    const d = await this.direction(c);
    if (d === 'off') return new Refused(403, 'brain-off', c.grant.mode === 'memory' ? WORDS.memory : WORDS.off);
    if (write && d !== 'both') return new Refused(403, 'brain-off', WORDS.pull);
    return null;
  }

  private folderOf(c: SyncCaller, f: SyncFolderRef): MirrorFolder {
    return { reporterKey: c.grant.reporterKey, harness: f.harness, folderId: f.folderId };
  }

  /** The person's own memory a call names, or `not-found`: another person's, a project's, a trashed one and one that is not there are one answer. */
  private async own(c: SyncCaller, id: string, states: string[] = ['active', 'flagged']): Promise<void> {
    const h = await c.brain.memoryHeader(id);
    if (!h || h.kind !== 'personal' || h.ownerId !== c.reader.personId || !states.includes(h.state)) throw new BrainError('not-found', NOT_FOUND);
  }

  private async upload(c: SyncCaller, id: string, folder: MirrorFolder) {
    const u = await this.store.syncUpload(id);
    if (!u || u.personId !== c.reader.personId || u.reporterKey !== folder.reporterKey || u.harness !== folder.harness || u.folderId !== folder.folderId) throw new BrainError('not-found', 'No such upload');
    return u;
  }

  /**
   * The person's waiting uploads for the console (#1411, #1678, SPEC 13.5 "A first sync is a dry run", 13.8): each file with its name, the scan's result (a pattern's name, never the matched text), what it would become, its text
   * for Review, and the day the upload is purged unapproved. An item that is a memory the sync writes says where it came from. It is the person's own data, so it is asked for by their id and never for another's; a file with a
   * secret has no text here or anywhere on the server.
   */
  async imports(personId: number): Promise<ImportUpload[]> {
    // A list that only holds changes kept for a later upload asks the person nothing, so it is not one of their lists.
    return (await this.store.syncUploadsOf(personId)).filter((u) => u.items.length === 0 || u.items.some((i) => !i.origin?.kept)).map((u) => ({
      id: u.id, kind: u.kind, reporterKey: u.reporterKey, harness: u.harness, folderId: u.folderId, createdAt: u.createdAt, endsAt: u.createdAt + SYNC_UPLOAD_KEEP_DAYS * DAY_MS,
      items: u.items.map((i) => ({
        pos: i.pos, name: i.name, memoryId: i.memoryId, scan: i.scan, approved: i.approved, type: i.content.type, title: i.content.name, description: i.content.description,
        body: i.content.body, tags: i.content.tags, write: i.origin !== null && i.origin.by !== 'edit', origin: i.origin,
      })),
    }));
  }

  /** The same lists as far as a count needs them (#1678): which folder each is of and whether it was applied, and no file's name or text. */
  async waiting(personId: number): Promise<{ id: string; kind: 'import' | 'pause'; reporterKey: string; harness: string; folderId: string; applied: boolean }[]> {
    return (await this.imports(personId)).map((u) => ({ id: u.id, kind: u.kind, reporterKey: u.reporterKey, harness: u.harness, folderId: u.folderId, applied: u.items.some((i) => i.approved) }));
  }

  /** An upload of this person's, or `not-found`: another person's and one that is not there are one answer. */
  private async ownUpload(personId: number, id: string): Promise<void> {
    const u = await this.store.syncUpload(id);
    if (!u || u.personId !== personId) throw new BrainError('not-found', 'No such upload');
  }

  /**
   * Approves the files at these positions of the person's upload, or all, for the reporter's next plan to carry out, with the changes they made in Review. Resolves with how many were newly approved. A file the scan found
   * a secret in is never approved, and on a first sync's list a file needs at least one tag: a named one without is refused, and `all` leaves it out (#1678). When the sync keeps running (`keepLeft`), what was not approved
   * is noted with the folder, so that no later sync uploads or writes it.
   */
  async approve(personId: number, id: string, ask: { positions: number[] | 'all'; edits?: ImportEdit[] }, by: { name: string; limits: BrainLimits; keepLeft: boolean }, now = this.now()): Promise<number> {
    await this.ownUpload(personId, id);
    const u = (await this.store.syncUpload(id))!;
    // A first sync's list is applied once: what was not approved then is left out, so a second approval would contradict it.
    if (u.kind === 'import' && u.items.some((i) => i.approved)) throw invalid('This list was applied already');
    const tags = new Map(u.items.map((i) => [i.pos, i.content.tags]));
    const changed: { pos: number; content: BrainContentIn }[] = [];
    for (const e of ask.edits ?? []) {
      const item = u.items.find((i) => i.pos === e.pos);
      if (!item || item.scan !== null || (item.origin !== null && item.origin.by !== 'edit')) throw invalid('Only a file that is to be uploaded can be edited');
      const content: BrainContentIn = { ...item.content, type: e.type ?? item.content.type, description: e.description ?? item.content.description, body: e.body ?? item.content.body, tags: e.tags ?? item.content.tags };
      checkContent(content, by.limits, item.content);
      tags.set(e.pos, checkedContent(content, by.limits, item.content).tags);
      changed.push({ pos: e.pos, content });
    }
    const gated = (i: SyncUpload['items'][number]): boolean => u.kind === 'import' && (i.origin === null || i.origin.by === 'edit') && tags.get(i.pos)!.length === 0;
    const open = u.items.filter((i) => i.scan === null);
    const named = ask.positions === 'all' ? null : new Set(ask.positions);
    const chosen = open.filter((i) => (named === null ? !gated(i) : named.has(i.pos)));
    if (chosen.some(gated)) throw invalid('A file needs a tag before it can go up');
    for (const e of changed) await this.store.editSyncUploadItem(id, e.pos, e.content, by.name, now, by.limits);
    const approved = await this.store.approveSyncUpload(id, chosen.map((i) => i.pos));
    // With nothing approved the list still waits, so nothing of it is left out yet.
    if (u.kind === 'import' && by.keepLeft && chosen.length > 0) await this.leaveOut(u, open.filter((i) => !i.approved && !chosen.includes(i)));
    return approved;
  }

  /** Notes what the approval of a first sync left behind, so that no later sync uploads or writes it (#1678). */
  private async leaveOut(u: SyncUpload, left: SyncUpload['items']): Promise<void> {
    if (left.length === 0) return;
    const file = (i: SyncUpload['items'][number]): boolean => i.origin === null || i.origin.by === 'edit';
    try {
      await this.store.noteFirstSync(
        { reporterKey: u.reporterKey, harness: u.harness, folderId: u.folderId },
        { leftFiles: left.filter(file).map((i) => i.name), leftMemories: left.flatMap((i) => (i.memoryId === null ? [] : [i.memoryId])) },
      );
    } catch (err) {
      // A list whose folder was never listed (no reporter planned a sync for it) has nothing to keep the note on, and no sync to hold back.
      if (!(err instanceof BrainError && err.code === 'not-found')) throw err;
    }
  }

  /**
   * Carries out an approved first import of a reporter in memory mode (#1411, SPEC 13.12), where no sync runs: each approved file with no secret found becomes a personal memory of the person, in the project the folder was
   * listed in (or Global for a user or feedback memory when it had none), checked as any save is. A file that cannot be saved is skipped and counted. The list is removed, because what the person left out is left out.
   * The local files are not touched.
   */
  async applyImport(c: { personId: number; author: BrainActor; brain: AuditedBrain }, uploadId: string, now = this.now()): Promise<{ made: number; skipped: number; duplicates: number; notGlobal: number }> {
    const u = await this.store.syncUpload(uploadId);
    if (!u || u.personId !== c.personId || u.kind !== 'import') throw new BrainError('not-found', 'No such upload');
    const folder = await c.brain.syncFolder({ reporterKey: u.reporterKey, harness: u.harness, folderId: u.folderId });
    const projectId = folder?.projectId ?? folder?.seenProjectId ?? null;
    const limits = await c.brain.brainLimits();
    // A file whose text a memory of the person's in that project already has (the same hash) is not made again: it is counted, and the answer says so. The hash of a memory with resources holds their ids, which a file has not, so such a file is made.
    const have = new Set((await c.brain.syncSet(c.personId, projectId, projectId === null)).map((x) => x.hash));
    let made = 0;
    let skipped = 0;
    let duplicates = 0;
    let notGlobal = 0;
    // Making a memory is a transaction each, but on a database that answers at once the loop would never let another request in: it gives the event loop a turn between the memories (#1412).
    const rest = slicer(0);
    for (const i of u.items) {
      await rest();
      if (!i.approved || i.scan !== null) continue;
      const hash = i.origin?.by === 'edit' ? contentHash(i.content) : i.hash;
      if (have.has(hash)) {
        duplicates++;
        skipped++;
        continue;
      }
      const content: BrainContentIn = { ...i.content, resources: i.content.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) };
      try {
        if (projectId === null && content.type !== 'user' && content.type !== 'feedback') {
          notGlobal++;
          throw invalid('A Global memory is of type user or feedback');
        }
        checkContent(content, limits);
        await c.brain.createMemory({ kind: 'personal', ownerId: c.personId, projectId, content, author: c.author }, now);
        have.add(hash);
        made++;
      } catch (err) {
        if (!(err instanceof Refused || err instanceof BrainError)) throw err;
        skipped++;
      }
    }
    await this.store.deleteSyncUpload(uploadId);
    return { made, skipped, duplicates, notGlobal };
  }

  /** Removes the person's upload without carrying it out: the reporter's next plan lists it again. */
  async discard(personId: number, id: string): Promise<void> {
    await this.ownUpload(personId, id);
    await this.store.deleteSyncUpload(id);
  }

  async plan(c: SyncCaller, req: SyncPlanRequest): Promise<SyncPlanAnswer> {
    const direction = await this.direction(c);
    if (direction === 'off') throw (await this.refusal(c, false))!;
    const folder = this.folderOf(c, req);
    const now = this.now();
    // The folder is listed for its person before anything else is decided, so a folder with no project still shows in the console to be given one (#1411).
    const noted = await c.brain.noteSyncFolder(folder, c.reader.personId, {
      label: req.folder.label ?? 'A memory folder', files: req.folder.managedFiles, present: req.folder.exists, projectId: c.reader.projectId, missing: req.folder.missing ?? [], ...(req.adopted === undefined ? {} : { adopted: req.adopted }),
    }, now);
    // What the person chose for the folder wins over what the reporter and its session say, and until they chose, the reporter's own Include Global stands.
    const chosen = noted.settingsAt !== null;
    const includeGlobal = chosen ? noted.includeGlobal : req.includeGlobal;
    const pinnedOnly = chosen && noted.pinnedOnly;
    const projectId = noted.projectId ?? c.reader.projectId;
    const settings = { includeGlobal, pinnedOnly, projectId };
    if (projectId === null && !includeGlobal) throw new Refused(422, 'no-project', WORDS.noProject);
    // A folder the person re-linked to this one: the reporter takes over its state first, and nothing is planned until it did.
    if (noted.adoptFrom !== null) return { ok: true, direction, change: await c.brain.latestChange(), status: 'ok', pause: null, notices: [], entries: [], upload: null, settings, adopt: noted.adoptFrom };
    const [mirrors, set, known, upload, change] = await Promise.all([
      c.brain.mirrorsOf(folder, now),
      c.brain.syncSet(c.reader.personId, projectId, includeGlobal, pinnedOnly),
      req.lastChange === null ? Promise.resolve(true) : c.brain.changeKnown(req.lastChange),
      req.upload === undefined ? Promise.resolve(null) : this.upload(c, req.upload, folder),
      c.brain.latestChange(),
    ]);
    const input = { direction, folder: req.folder, changeKnown: known, entries: req.entries, files: req.files, released: new Set(req.released), mirrors, set, upload, trashesToday: 0, firstSync: noted.first };
    let out = planSync(input);
    // A trash this plan would make is counted for the reporter now, so that one that waits for its person, or is asked for again, counts once toward the rolling day.
    if (out.wouldTrash.length > 0) {
      let today = 0;
      for (const id of out.wouldTrash) today = Math.max(today, await c.brain.noteSyncTrash(folder.reporterKey, id, now));
      out = planSync({ ...input, trashesToday: today });
    }
    return { ok: true, direction, change, settings, ...out.answer };
  }

  async version(c: SyncCaller, versionId: string): Promise<SyncVersionAnswer> {
    const memoryId = MEMORY_ID.test(versionId) ? await c.brain.memoryOfVersion(versionId) : undefined;
    if (memoryId === undefined) throw new BrainError('not-found', 'No such version');
    // A version of a memory in the trash can still be read, so that a file can be compared with it; one that was purged is not there.
    await this.own(c, memoryId, ['active', 'flagged', 'trashed']);
    const v = (await c.brain.memoryVersion(versionId)) as VersionRow | undefined;
    if (!v) throw new BrainError('not-found', 'No such version');
    return { ok: true, memoryId, version: v.id, parent: v.parentId, mergedFrom: v.parent2Id, record: v.content };
  }

  async push(c: SyncCaller, req: SyncPushRequest, now = this.now()): Promise<SyncPushAnswer> {
    const content = contentOf(req.record);
    const limits = await c.brain.brainLimits();
    if (req.memoryId === null) {
      // The project the person chose for the folder this memory comes from wins over the session's, so that a folder with no repository syncs once it has one named (#1411). A folder that is not theirs names nothing.
      const chosen = req.harness !== undefined && req.folderId !== undefined ? await c.brain.syncFolder({ reporterKey: c.grant.reporterKey, harness: req.harness, folderId: req.folderId }) : undefined;
      const projectId = req.global === true ? null : ((chosen?.personId === c.reader.personId ? chosen.projectId : null) ?? c.reader.projectId);
      if (req.global !== true && projectId === null) throw new Refused(422, 'no-project', 'This directory has no project, so only a Global memory (of type user or feedback) can be created here.');
      // The approved Review change of the file whose text this is, if there is one: of a waiting list, or one kept for this upload.
      const edited = req.harness === undefined || req.folderId === undefined ? undefined : await this.store.syncUploadEdit(c.reader.personId, this.folderOf(c, { harness: req.harness, folderId: req.folderId }), uploadHash(content, checkedContent(content, limits, uploadStub(content))));
      // The person's Review type is the type, here as in memory mode (#1678).
      const global = (type: string): boolean => type === 'user' || type === 'feedback';
      const type = edited?.item.content.type ?? content.type;
      if (projectId === null && !global(type)) throw invalid('A Global memory is of type user or feedback');
      // The memory's first version is the file's own content, so that it is the file's base. A folder with no project cannot hold every type a file has: such a file's first version takes the Review type.
      const holds = projectId !== null || global(content.type);
      const first = holds ? content : { ...content, type };
      checkContent(first, limits);
      const m = await c.brain.createMemory({ kind: 'personal', ownerId: c.reader.personId, projectId, content: first, author: c.author }, now);
      // The person changed this file in Review: their change is the memory's next version, and the reporter is told of the first, so its next sync writes the change back to the file (#1678).
      if (edited) {
        const ref = { harness: req.harness!, folderId: req.folderId! };
        await this.applyEdit(c, ref, m.id, m.versionId!, edited.item, now);
        // The file does not read as that first version, so the plan is told what it does read as, and writes it over (#1678).
        if (!holds) await this.store.noteFirstSync(this.folderOf(c, ref), { rewrite: [m.versionId!], asFile: [{ version: m.versionId!, hash: contentHash({ ...m.current!.content, type: content.type }) }] });
        await this.store.noteSyncUploadSent(edited.uploadId, edited.item.pos);
      }
      return { ok: true, memoryId: m.id, version: m.versionId!, created: true, changed: true, change: await c.brain.latestChange() };
    }
    if (req.version === undefined) throw invalid('A push names the version it was made from');
    const id = req.memoryId;
    await this.own(c, id);
    const out = await c.brain.changeMemory(id, (current) => {
      if (current.id !== req.version) throw new BrainError('version-mismatch', 'The memory has a newer version: plan the sync again');
      checkContent(content, limits, current.content);
      return { version: req.version, content, author: c.author, ...(req.mergedFrom === undefined ? {} : { mergedFrom: req.mergedFrom }) };
    }, now);
    // A merge the sync made by itself: two edits that merge cleanly can still disagree in meaning, so the memory carries a notice until its person looks at it (SPEC 13.5, #1411).
    if (req.mergedFrom !== undefined && out.changed) await c.brain.noteMergeNotice(id, out.memory.versionId!, now);
    return { ok: true, memoryId: id, version: out.memory.versionId!, created: false, changed: out.changed, change: await c.brain.latestChange() };
  }

  /** Saves a Review change over the memory just made from the file, as the person, and notes the version so the write back is not counted as a mass change. */
  private async applyEdit(c: SyncCaller, ref: SyncFolderRef, memoryId: string, version: string, item: SyncUpload['items'][number], now: number): Promise<void> {
    const out = await c.brain.changeMemory(memoryId, (current) => ({
      version,
      content: { ...current.content, type: item.content.type, description: item.content.description, body: item.content.body, tags: item.content.tags },
      author: { kind: 'person', id: String(c.reader.personId), name: item.origin!.name },
    }), now);
    if (out.changed) await this.store.noteFirstSync(this.folderOf(c, ref), { rewrite: [out.memory.versionId!] });
  }

  async conflict(c: SyncCaller, req: SyncConflictRequest, now = this.now()): Promise<SyncConflictAnswer> {
    await this.own(c, req.memoryId);
    const content = contentOf(req.record);
    // The store checks the resources' ids against the memory's and the base's; here the texts are scanned and the limits held.
    checkContent(content, await c.brain.brainLimits(), uploadStub(content));
    const out = await this.store.openConflict({ ...this.folderOf(c, req), memoryId: req.memoryId, ownerId: c.reader.personId, baseVersion: req.base, content, author: c.author }, now);
    return { ok: true, conflictId: out.conflict.id, made: out.made, serverVersion: out.conflict.serverVersion, sideVersion: out.conflict.sideVersion, change: await c.brain.latestChange() };
  }

  async uploadList(c: SyncCaller, req: SyncUploadRequest, now = this.now()): Promise<SyncUploadAnswer> {
    const limits = await c.brain.brainLimits();
    const items = [];
    // Checking the files is CPU work, so the loop gives the event loop a turn now and then (#1412).
    const rest = slicer();
    for (const [pos, f] of req.files.entries()) {
      await rest();
      let content: BrainContentIn;
      let origin: SyncOrigin | null = null;
      if (f.content !== undefined) content = contentOf(f.content);
      else if (f.memoryId != null && f.scan == null) {
        // A file the person only sees the name of, or whose text is the server's: the memory's own current text stands in for it.
        await this.own(c, f.memoryId, ['active', 'flagged', 'trashed']);
        const view = await c.brain.memoryView(f.memoryId);
        content = view?.current?.content ?? this.stub(f.name);
        if (view?.current) origin = originOf(view, view.current);
      } else content = this.stub(f.name);
      try {
        checkContent(content, limits, uploadStub(content));
      } catch (err) {
        if (err instanceof Refused) throw new Refused(err.status, err.code, `File ${pos + 1}: ${err.message}`);
        throw err;
      }
      items.push({ name: f.name, memoryId: f.memoryId ?? null, scan: f.scan ?? null, content, origin });
    }
    const folder = this.folderOf(c, req);
    // An empty import list from a reporter that was asked to list its files ends the ask and stores nothing: the folder holds none, holds too many, cannot be read, or the list was refused, and asking again would not change it (#1411).
    // An empty import list stores nothing, from any reporter: it would only make the folder wait for a first sync with nothing in it.
    if (req.kind === 'import' && items.length === 0) {
      if (await this.importAsked(c)) await c.brain.clearImportAsk(c.grant.reporterKey);
      return { ok: true, id: '', files: 0, change: await c.brain.latestChange() };
    }
    const out = await this.store.saveSyncUpload({ ...folder, personId: c.reader.personId, kind: req.kind, items }, now, limits);
    if (req.kind === 'import') {
      // The folder is listed for its person, with the project this session works in, which is where a memory-mode import is made (#1411). An ask to list the files is answered by this list.
      // A first sync's own upload (sync mode) sends no label: the plan already named the folder, with its file count and project, and they stay. Only a list that names its folder, or one no plan has named, notes it.
      const known = await c.brain.syncFolder(folder);
      if (req.label !== undefined || known?.personId !== c.reader.personId) await c.brain.noteSyncFolder(folder, c.reader.personId, { label: req.label ?? 'A memory folder', files: items.length, present: true, projectId: c.reader.projectId, missing: [] }, now);
      if ((await c.brain.importAskOf(c.grant.reporterKey))?.personId === c.reader.personId) await c.brain.clearImportAsk(c.grant.reporterKey);
    }
    return { ok: true, id: out.id, files: out.items, change: await c.brain.latestChange() };
  }

  /**
   * Whether this reporter was asked by its person to list its memory files once (#1411, SPEC 13.12): then it may upload an import list while it is in memory mode, where no sync runs. Another person's ask for the same
   * reporter key is not this person's.
   */
  async importAsked(c: Pick<SyncCaller, 'grant' | 'reader' | 'brain'>): Promise<boolean> {
    return (await c.brain.importAskOf(c.grant.reporterKey))?.personId === c.reader.personId;
  }

  private stub(name: string): BrainContentIn {
    return { type: 'feedback', name, description: '', body: '', tags: [], resources: [] };
  }

  async confirm(c: SyncCaller, req: SyncConfirmRequest, now = this.now()): Promise<SyncConfirmAnswer> {
    const folder = this.folderOf(c, req);
    const upload = req.upload === undefined ? null : await this.upload(c, req.upload, folder);
    let mirrors = 0;
    // Another person's memory, a project's and one that is not there are one answer (the store tells them apart, which would say that an id exists).
    for (const e of req.entries) await this.own(c, e.memoryId);
    // The guard on trashes comes before any mirror moves: a confirm that waits for the person changes nothing, so the reporter's retry is of the whole confirm.
    if (req.trashed.length > 0) {
      // More than 3 in one sync, or more than 10 in a rolling day, is asked of the person first: their approval is a file of the upload that names the memory.
      const approvedIds = new Set((upload?.items ?? []).filter((i) => i.approved && i.memoryId !== null).map((i) => i.memoryId));
      const counts = [];
      for (const t of req.trashed) counts.push(await c.brain.noteSyncTrash(folder.reporterKey, t.memoryId, now));
      const over = req.trashed.length > SYNC_TRASHES_MAX || Math.max(...counts) > SYNC_TRASHES_DAY_MAX;
      if (over && !req.trashed.every((t) => approvedIds.has(t.memoryId))) throw new Refused(409, 'paused', WORDS.paused);
    }
    if (req.entries.length > 0) mirrors = await c.brain.setMirrors(folder, req.entries.map((e) => ({ memoryId: e.memoryId, baseVersion: e.version })), c.reader.personId, now);
    let dropped = 0;
    if (req.dropped.length > 0) dropped = await c.brain.removeMirrors(folder, req.dropped);
    const trashed: string[] = [];
    const notTrashed: { memoryId: string; code: string }[] = [];
    if (req.trashed.length > 0) {
      for (const t of req.trashed) {
        try {
          await this.own(c, t.memoryId);
          await c.brain.trashMemory(t.memoryId, c.author, now, t.version);
          trashed.push(t.memoryId);
        } catch (err) {
          if (!(err instanceof BrainError)) throw err;
          notTrashed.push({ memoryId: t.memoryId, code: err.code });
        }
      }
      if (trashed.length > 0) await c.brain.removeMirrors(folder, trashed);
    }
    // A first sync's list keeps the approved changes of the files this sync did not upload, for the sync that does (#1678).
    if (upload?.kind === 'import') await this.store.settleSyncUpload(upload.id);
    else if (upload) await c.brain.deleteSyncUpload(upload.id);
    // A first sync that was applied and mirrored nothing is remembered, or the next sync would be taken for the first again; once something is mirrored the note goes.
    const row = await c.brain.syncFolder(folder);
    if (row && (upload?.kind === 'import' || row.first.applied)) await this.store.noteFirstSync(folder, { applied: (await c.brain.mirrorsOf(folder, now)).length === 0 });
    return { ok: true, mirrors, dropped, trashed, notTrashed, change: await c.brain.latestChange() };
  }
}
