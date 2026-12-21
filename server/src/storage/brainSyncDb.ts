// The queries sync of the brain needs (#1408, SPEC 13.5 and 13.9): mirrors, the rolling 24 hours of trashes, the uploads of a first or a paused sync, and conflicts. An adapter writes `BrainSyncDb` beside `BrainDb`'s
// other queries, and `brainStoreOver` (in `brainStore.ts`) holds the rules once for every adapter. Each query is one statement and the order of rows is the one named. Nothing here names a database.

/** One folder of one reporter: the part of a mirror's key that is not a memory. */
export interface DbFolder { reporter_key: string; harness: string; folder_id: string }
/** A mirror: one memory in one folder, with the version both sides last agreed on and when the mirror last synced. */
export interface DbMirror extends DbFolder { memory_id: string; base_version: string; synced_at: number }
/** A trash a reporter made, for the rolling 24 hours: one row for each reporter and memory. */
export interface DbTrashMark { reporter_key: string; memory_id: string; t: number }
/** A first sync's or a paused sync's upload, for its person to approve. */
export interface DbUpload extends DbFolder { id: string; person_id: number; kind: string; created_at: number }
/** One file of an upload. `content_json` is the cleaned text of the file's record, `hash` is the hash of the file as the reporter sent it, and `origin_json` says where the text comes from (#1678). */
export interface DbUploadItem { upload_id: string; pos: number; name: string; memory_id: string | null; hash: string; scan: string | null; approved: number; content_json: string; origin_json: string | null }
/** A conflict: the local side is a version on a side branch (`side_version`, whose parent is `base_version`), and `server_version` is the memory's version it was made against. */
export interface DbConflict extends DbFolder {
  id: string;
  memory_id: string;
  base_version: string;
  side_version: string;
  server_version: string;
  created_at: number;
  resolved_at: number | null;
  resolution: string | null;
  resolved_version: string | null;
}

/** A memory folder a reporter planned a sync for, with its person's choices for it (#1411). Booleans are 0 and 1. `settings_at` is when the person last chose, and null while they never did. */
export interface DbSyncFolder extends DbFolder {
  person_id: number;
  label: string;
  files: number;
  present: number;
  seen_project_id: number | null;
  project_id: number | null;
  include_global: number;
  pinned_only: number;
  settings_at: number | null;
  adopt_from: string | null;
  seen_at: number;
  /** What the approval of the first sync left behind (#1678), as JSON, or null. */
  first_sync_json: string | null;
}
/** A memory whose current version a sync merged by itself, which its person has not looked at (#1411). */
export interface DbMergeNotice { memory_id: string; version_id: string; created_at: number }
/** A reporter whose person asked it to list its memory files once (#1411). */
export interface DbImportAsk { reporter_key: string; person_id: number; asked_at: number }

export interface BrainSyncDb {
  /** The id of the newest change, and undefined when there is none. */
  latestChangeId(): Promise<string | undefined>;
  /** Inserts the mirror, or sets the base version and the time of the one that has this key. */
  upsertMirrorRow(m: DbMirror): Promise<void>;
  mirrorRow(f: DbFolder, memoryId: string): Promise<DbMirror | undefined>;
  /** The mirrors of a folder, by memory id. */
  mirrorRows(f: DbFolder): Promise<DbMirror[]>;
  /** Removes the mirrors of these memories (at most one batch) from a folder. Resolves with how many. */
  deleteMirrorRows(f: DbFolder, memoryIds: string[]): Promise<number>;
  /** The base versions named by the mirrors of a memory that last synced at or after the time, by version id. */
  mirrorBaseIds(memoryId: string, notBefore: number): Promise<string[]>;
  /** The mirrors that last synced before the time, oldest first, then by key. */
  expiredMirrorRows(before: number, limit: number): Promise<DbMirror[]>;
  /** Removes the mirrors with these keys (at most one batch). */
  deleteMirrors(list: DbMirror[]): Promise<void>;
  trashMarkRow(reporterKey: string, memoryId: string): Promise<DbTrashMark | undefined>;
  /** Inserts the mark, or sets the time of the one that exists. */
  upsertTrashMark(m: DbTrashMark): Promise<void>;
  /** How many memories the reporter trashed after the time. */
  countTrashMarks(reporterKey: string, after: number): Promise<number>;
  /** Removes the marks made at or before the time. Resolves with how many. */
  deleteTrashMarksBefore(at: number): Promise<number>;
  insertUploadRow(u: DbUpload): Promise<void>;
  insertUploadItemRow(i: DbUploadItem): Promise<void>;
  uploadRow(id: string): Promise<DbUpload | undefined>;
  /** The uploads a person has, oldest first, then by id. */
  uploadRowsOfPerson(personId: number): Promise<DbUpload[]>;
  /** The files of an upload, by position. */
  uploadItemRows(uploadId: string): Promise<DbUploadItem[]>;
  /** The files of an upload that have this hash, by position. */
  uploadItemRowsOfHash(uploadId: string, hash: string): Promise<DbUploadItem[]>;
  /** Marks these positions of an upload approved. Resolves with how many were marked. */
  approveUploadItems(uploadId: string, positions: number[]): Promise<number>;
  /** Sets the text and the origin of one file of an upload. */
  updateUploadItemContent(uploadId: string, pos: number, contentJson: string, originJson: string): Promise<void>;
  /** Removes one file of an upload. */
  deleteUploadItemRow(uploadId: string, pos: number): Promise<void>;
  /** Removes an upload and its files. True when it existed. */
  deleteUploadRow(id: string): Promise<boolean>;
  /** The uploads made before the time, oldest first, then by id. */
  uploadIdsBefore(before: number, limit: number): Promise<string[]>;
  deleteUploadRows(ids: string[]): Promise<void>;
  /** Removes the files of any upload that name the memory, or whose hash is one of these (at most one batch). Resolves with how many. */
  deleteUploadItemsHolding(memoryId: string, hashes: string[]): Promise<number>;
  /** Removes the uploads with no file left. Resolves with how many. */
  deleteEmptyUploads(): Promise<number>;
  /** The content hash of every version of a memory, by hash. */
  versionHashes(memoryId: string): Promise<string[]>;
  /** The id and content hash of these versions, by id. At most one batch of ids. */
  versionHashesByIds(ids: string[]): Promise<{ id: string; hash: string }[]>;
  insertConflictRow(c: DbConflict): Promise<void>;
  /** Writes every column of the row but its id. */
  updateConflictRow(c: DbConflict): Promise<void>;
  conflictRow(id: string): Promise<DbConflict | undefined>;
  /** The conflicts of a memory, open ones and resolved, oldest first, then by id. */
  conflictRowsOf(memoryId: string): Promise<DbConflict[]>;
  /** The open conflict of one mirror, if there is one. */
  openConflictRow(f: DbFolder, memoryId: string): Promise<DbConflict | undefined>;
  /** The open conflicts of a folder, by memory id. */
  openConflictRowsOfFolder(f: DbFolder): Promise<DbConflict[]>;
  /** The open conflicts of the active and flagged memories a person owns, oldest first, then by id. */
  openConflictRowsOfOwner(ownerId: number): Promise<DbConflict[]>;
  /** The resolved conflicts resolved before the time, oldest first, then by id. */
  resolvedConflictIdsBefore(before: number, limit: number): Promise<string[]>;
  deleteConflictRows(ids: string[]): Promise<void>;
  deleteConflictsOf(memoryId: string): Promise<number>;
  syncFolderRow(f: DbFolder): Promise<DbSyncFolder | undefined>;
  insertSyncFolderRow(r: DbSyncFolder): Promise<void>;
  /** Writes every column of the row but its key. */
  updateSyncFolderRow(r: DbSyncFolder): Promise<void>;
  /** The folders a person has, by label, then folder id. */
  syncFolderRowsOfPerson(personId: number): Promise<DbSyncFolder[]>;
  deleteSyncFolderRow(f: DbFolder): Promise<void>;
  /** Moves the mirrors, conflicts and uploads of a folder to another folder id of the same reporter and harness. */
  moveFolderRows(f: DbFolder, toFolderId: string): Promise<void>;
  mergeNoticeRow(memoryId: string): Promise<DbMergeNotice | undefined>;
  insertMergeNoticeRow(r: DbMergeNotice): Promise<void>;
  updateMergeNoticeRow(r: DbMergeNotice): Promise<void>;
  deleteMergeNoticeRow(memoryId: string): Promise<boolean>;
  /** The notices of the active and flagged memories a person owns, oldest first, then by memory id. */
  mergeNoticeRowsOfOwner(ownerId: number): Promise<DbMergeNotice[]>;
  importAskRow(reporterKey: string): Promise<DbImportAsk | undefined>;
  insertImportAskRow(r: DbImportAsk): Promise<void>;
  updateImportAskRow(r: DbImportAsk): Promise<void>;
  deleteImportAskRow(reporterKey: string): Promise<boolean>;
  /** The asks of a person's reporters, by reporter key. */
  importAskRowsOfPerson(personId: number): Promise<DbImportAsk[]>;
}
