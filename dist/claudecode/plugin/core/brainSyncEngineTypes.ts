// The shapes of the shared sync engine (#1409, SPEC 13.5): what a harness supplies (its memory format, its file access, one call to the brain's sync routes and the reporter's state file) and what one sync
// gives back. Types and two pure helpers only: nothing here reads a file or the network, and nothing imports from `node:`. The engine is `brainSyncEngine.ts`; Claude Code's format and host adapters are
// `plugin/claudecode/`, and OpenCode's, if it ever has one, are its own (the harness never imports another harness).
import type { PeerCallOutcome } from './peerTools.ts';
import type { SyncRecord } from './brainSync.ts';

/** A memory's own fields, which a file holds in its main file; its resources are files beside it. */
export type SyncMain = Omit<SyncRecord, 'resources'>;

/** One resource as a file holds it: the brain's id for it lives in the state file, never in the file. */
export interface SyncResourcePart {
  name: string;
  description: string;
  content: string;
}

/** What a format makes of a file: the brain's fields, and `keep`, whatever else the file holds that the brain does not own (a harness's own session id, a modified time). `keep` is written back unchanged and never hashed. */
export type SyncParsed = { ok: true; main: SyncMain; keep: unknown } | { ok: false };

/** A change to a harness's index file. The format edits only the lines whose link is a file the reporter manages, and leaves every other line as it is. */
export type SyncIndexChange = { kind: 'set'; fileName: string; main: SyncMain } | { kind: 'remove'; fileName: string };

/** Where a memory's resources live and how one reads and writes. */
export interface SyncResourceFormat {
  /** The folder beside a main file that holds its resources, relative to the memory folder (for `tabs.md`, `tabs.resources`). */
  dir(fileName: string): string;
  /** A resource file's name, made from the resource's normalized name (`a-z`, `0-9`, `-`), inside `dir`. */
  fileNameFor(normalizedName: string): string;
  /** A resource file's parts, or null when it cannot be read. */
  parse(fileName: string, text: string): SyncResourcePart | null;
  render(part: SyncResourcePart): string;
}

/**
 * A harness's local memory format (SPEC 13.5, "The format of a local file"). File names are relative to the memory folder and use `/`.
 * - `isManaged`: true for a file in the folder the reporter manages (a Markdown topic file, not the index and not another folder's file).
 * - `parse`: reads a main file. `{ ok: false }` is a file the format cannot read: it is skipped and counted, never treated as missing or changed, and never rewritten.
 * - `render`: the text of a main file. `keep` is what `parse` returned for the file being replaced, or null for a new file.
 * - `fileNameFor`: a new file's name from the memory's normalized name (`syncNormalizedName`). The engine asks again with a suffix (`name-2`) when a file of that name is there.
 * - `resources`: where a memory's resource files live. A format that cannot hold them is not supported by this engine, because a push of a record without them would remove them from the brain.
 * - `index`: the harness's index file, or null where it has none.
 * - `links`: `extract` returns the names a body links to (`[[name]]`), which a caller turns into `related` edges; `rewrite` returns the body with each link renamed by `rename` (null keeps it). The engine only extracts.
 */
export interface MemoryFormat {
  isManaged(fileName: string): boolean;
  parse(fileName: string, text: string): SyncParsed;
  render(main: SyncMain, keep: unknown): string;
  fileNameFor(normalizedName: string): string;
  resources: SyncResourceFormat;
  index: { fileName: string; apply(text: string | null, changes: SyncIndexChange[]): string | null } | null;
  links: { extract(body: string): string[]; rewrite?(body: string, rename: (name: string) => string | null): string };
}

/** What a path is, for the engine's checks. `realPath` is the path with every link resolved. `mode` holds the permission bits of a file that is there. */
export interface SyncStat {
  kind: 'file' | 'dir' | 'none';
  isLink: boolean;
  realPath: string | null;
  mode: number | null;
}

/**
 * The files a sync touches, in a harness's own means (SPEC 13.5, "What each harness can do"). Paths are the memory folder's path with `/` and a relative name.
 * - `stat`: never throws; a path that is not there is `none`.
 * - `list`: the names in a folder, or null when it is missing or cannot be read.
 * - `read`: a file's text, or null when it is missing or cannot be read.
 * - `writeReplace`: writes a temporary file and moves it over the target, with the permission bits `mode` (null: the host's default), making a missing parent folder. Throws when it cannot.
 * - `remove`: removes a file. Throws when it cannot.
 */
export interface SyncFs {
  stat(path: string): Promise<SyncStat>;
  list(dir: string): Promise<string[] | null>;
  read(path: string): Promise<string | null>;
  writeReplace(path: string, text: string, mode: number | null): Promise<void>;
  remove(path: string): Promise<void>;
}

/** One call to the session's sync routes. `route` follows `.../brain/sync`: `/plan`, `/versions/<id>`, `/push`, `/conflicts`, `/uploads`, `/confirm`. The harness adds the session's path, its credentials and its deadline. */
export type SyncCall = (method: 'GET' | 'POST', route: string, body?: unknown) => Promise<PeerCallOutcome>;

/** One mirror entry in the reporter's state file (SPEC 13.5, "What is mirrored"): a memory, its file, and the base both sides last agreed on. `resources` is in the order of the version's, with the file of each. */
export interface SyncEntryState {
  memoryId: string;
  baseVersion: string;
  fileName: string;
  /** The hash of the file's record when the base was made. */
  hash: string;
  resources: { id: string; file: string }[];
  syncedAt: number;
}

/** A file the reporter dropped, which is never uploaded again unless the person imports it. */
export interface SyncReleased {
  memoryId: string;
  fileName: string;
}

/** The list made for the person and not yet approved: its id, what it holds (so that the same list is not made again), and the files whose upload needs the person's say beyond the server's own hold. */
export interface SyncPending {
  id: string;
  key: string;
  shrunk: string[];
}

/** The reporter's state of one folder, kept in the reporter's own data folder, never in the harness's memory folder. */
export interface SyncFolderState {
  folderId: string;
  path: string;
  includeGlobal: boolean;
  entries: SyncEntryState[];
  released: SyncReleased[];
  lastChange: string | null;
  pending: SyncPending | null;
}

/**
 * The state file. `update` re-reads what is there, calls `change` with it and writes the result, so that a write from another session between a read and a write is merged and never overwritten. `lock` takes the
 * folder's lock, or null when another session holds it; the holder calls the function it got to release it.
 */
export interface SyncStateStore {
  read(folderId: string): Promise<SyncFolderState | null>;
  update(folderId: string, change: (current: SyncFolderState | null) => SyncFolderState): Promise<void>;
  lock(folderId: string): Promise<(() => Promise<void>) | null>;
  /**
   * Takes over the state of folder `from` for this folder after the person re-linked a moved folder to it (#1411, SPEC 13.5): the entries, the released files and the last change id of `from` become this folder's,
   * keeping its own path, and `from` is forgotten. Resolves false when there is no state for `from` to take.
   */
  adopt(folderId: string, from: string): Promise<boolean>;
}

/** What a sync changes in a folder's state: entries to set, memories to forget, files to release, the last change id and the pending list (undefined leaves it, null ends it). */
export interface SyncStatePatch {
  upsert: SyncEntryState[];
  remove: string[];
  release: SyncReleased[];
  lastChange: string | null;
  pending?: SyncPending | null;
}

/** The state after a patch, made over what the file holds now, so another session's entries are kept. */
export function applySyncPatch(current: SyncFolderState | null, patch: SyncStatePatch, fresh: Pick<SyncFolderState, 'folderId' | 'path' | 'includeGlobal'>): SyncFolderState {
  const base: SyncFolderState = current ?? { ...fresh, entries: [], released: [], lastChange: null, pending: null };
  const gone = new Set(patch.remove);
  const set = new Map(patch.upsert.map((e) => [e.memoryId, e]));
  const entries = base.entries.filter((e) => !gone.has(e.memoryId) && !set.has(e.memoryId)).concat(patch.upsert);
  const released = base.released.filter((r) => !patch.release.some((n) => n.memoryId === r.memoryId)).concat(patch.release);
  return {
    ...base,
    path: fresh.path,
    includeGlobal: fresh.includeGlobal,
    entries,
    released,
    lastChange: patch.lastChange ?? base.lastChange,
    pending: patch.pending === undefined ? base.pending : patch.pending,
  };
}

/** What one sync did, in counts the caller turns into a tool answer or a status line. */
export type SyncCount = 'written' | 'pushed' | 'merged' | 'imported' | 'converged' | 'adopted' | 'removed' | 'trashed' | 'dropped' | 'conflicts' | 'notUploaded' | 'unreadable' | 'left' | 'held' | 'refused';

export interface SyncSummary {
  /** False when nothing was planned: another session holds the folder, the call failed or was refused, or the folder holds too much for one plan. */
  ran: boolean;
  /** Why it stopped, or null. `locked`, `unreachable`, `unanswered`, `too-many`, or the `code` of a refusal (`brain-off`, `no-project`, `read-only`, `version-mismatch` after the rounds, `secret-found`, `paused`, ...). */
  reason: string | null;
  /** What this reporter may do, as the plan said it, or null before one. */
  direction: 'pull' | 'both' | null;
  counts: Record<SyncCount, number>;
  /** A memory whose two sides conflict and is kept for the person; `conflictId` is null when no side could be stored (an edit against a delete, or a first sync's same name). */
  conflicts: { memoryId: string | null; file: string | null; name: string | null; conflictId: string | null; made: boolean }[];
  /** A file left alone, with why: `unreadable`, `link`, `outside`, `changed` (since it was read), `mismatch` (the read back differs), `failed`, `secret`, `refused:<code>`. */
  skipped: { file: string; why: string }[];
  /** A file never uploaded because it matches a secret pattern, with the pattern names and never the text. */
  secrets: { file: string; patterns: string[] }[];
  /** A file whose body would shrink to under half of the base's: not uploaded until the person confirms it. */
  shrunk: string[];
  /** The list waiting for the person in the console, or null. */
  awaiting: { uploadId: string; files: number } | null;
  /** Words for the person: `folder`, `restore`. */
  notices: ('folder' | 'restore')[];
  /** The names each uploaded or written memory's body links to, for `related` edges. */
  links: { memoryId: string; names: string[] }[];
}
