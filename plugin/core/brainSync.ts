// Sync of the brain with a harness's memory files: the wire types of the six reporter routes under `/api/fleet/sessions/:id/brain/sync` and the pure helpers the reporter and the server must agree on (the record's text and hash, its cleaning, the secret scan and the shrink guard)
// (#1408, SPEC 13.5 and 13.11, DECISIONS 80). The server decides every outcome, from what the reporter says it sees; the reporter merges text and does every local read and write. Nothing here reads a
// file or the network, and nothing imports from `node:`.
//
// What a hash is. A file's `hash` is the hash of its record as the server would store it: the SHA-256, in lowercase hexadecimal, of `syncRecordText(record)`, where the record has been cleaned as the
// server cleans a save (controls stripped, one-line fields on one line, tags lowercased, a resource given the id the server gave it). The server holds the same hash for each version. A file whose hash
// is not the one its base version has is a changed file, so a reporter that hashes another way sees every file as changed.

/** The record of a memory as a file holds it and a version holds it. A resource has the `id` the server gave it, which a reporter's state file maps to the resource's file. */
export interface SyncRecord {
  type: 'user' | 'feedback' | 'project' | 'reference';
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: { id: string; name: string; description: string; content: string }[];
}

/** The text a record is hashed as: its fields in one fixed order, with the tags sorted by code unit. SHA-256 of this text, in hexadecimal, is the record's hash. */
export function syncRecordText(c: SyncRecord): string {
  const tags = [...c.tags].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([c.type, c.name, c.description, c.body, tags, c.resources.map((r) => [r.id, r.name, r.description, r.content])]);
}

/**
 * A name as sync compares names (SPEC 13.5, "Match" and "possible duplicate"): lowercase, every run of characters other than `a` to `z` and `0` to `9` one hyphen, none at either end. It is also the form
 * of a file's name (`a-z`, `0-9`, `-`), so two memories whose names differ only in case or punctuation are the same name.
 */
export function syncNormalizedName(name: string): string {
  const hyphenated = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  let start = 0;
  let end = hyphenated.length;
  while (start < end && hyphenated[start] === '-') start++;
  while (end > start && hyphenated[end - 1] === '-') end--;
  return hyphenated.slice(start, end);
}

/** A text as the sync compares texts: line ends `\n` and no trailing line end, so a body is the same text on a machine that writes CRLF or ends its files with a newline. `brainMerge.ts` keeps its own copy, and `brainMerge.test.ts` holds the two equal. */
export function syncNormalizeText(s: string): string {
  const t = s.replace(/\r\n?/g, '\n');
  let end = t.length;
  while (end > 0 && t.charCodeAt(end - 1) === 10) end--;
  return t.slice(0, end);
}

/** The most files, entries and memories one call names (the server's own cap, so a reporter splits a larger folder across calls). */
export const SYNC_CALL_MAX = 1000;
/** A sync that would write or delete more than this many local files, or trash more than `SYNC_TRASHES_MAX` memories, pauses (SPEC 13.5). */
export const SYNC_LOCAL_CHANGES_MAX = 20;
export const SYNC_TRASHES_MAX = 3;
/** A reporter that trashed more than this many memories in the last 24 hours pauses (SPEC 13.5). */
export const SYNC_TRASHES_DAY_MAX = 10;

/** What the server decides for one memory or one file (SPEC 13.5, "The rules for one memory"). */
export type SyncOutcome = 'nothing' | 'write' | 'delete' | 'push' | 'merge' | 'conflict' | 'drop' | 'import-needed';

/** Why a whole folder, or one entry, waits for its person (SPEC 13.5, "Guards"). */
export type SyncHold = 'first-sync' | 'after-restore' | 'expired' | 'mass-change';

/**
 * Why an entry has the outcome it has. Words for the console and for the reporter's own report, never text:
 * - `same`, `fast-forward`, `local-edit`, `converged`, `both-changed`: the rows with a file and a live memory;
 * - `not-uploaded`: `pull` direction or Read access keeps a local edit or a new file from the server (shown as "not uploaded");
 * - `deleted-here`: pull direction and the file is missing (the entry is kept and the file is not written again);
 * - `local-delete`: the file is missing and the server's memory is as the base was, so the memory is trashed (`delete` on the `server`);
 * - `server-delete`: the memory is in the trash or gone and the file is as the base was, so the file goes (`delete` on the `file`);
 * - `edit-against-delete`, `delete-against-edit`: a conflict of an edit and a delete, which is kept and asked, with no side stored for the first;
 * - `gone`: the file is missing and the memory is in the trash or gone, or the memory left the folder's set, so the entry is dropped;
 * - `left-the-set`: the memory is no longer in the folder's set; the file stays and is never uploaded again unless imported;
 * - `unreadable`: a file the format cannot read: skipped and counted;
 * - `released`: a file the reporter dropped, never uploaded again;
 * - `new-on-server`: a memory with no entry in this folder: a new file is written;
 * - `adopt`: a file with no entry whose record is the same as a memory's: the mirror is made, with nothing written or uploaded;
 * - `same-name`: a file with no entry whose normalized name is a memory's and whose content differs (a conflict on a first sync; a possible duplicate later);
 * - `new-file`: a file with no entry and no match;
 * - `folder`: the folder is missing, unreadable, or holds no file the reporter manages, so a sync that is not the first does nothing;
 * - `unknown-mirror`: the server has no mirror for this entry (a restore, or a base it does not know), so nothing is applied unasked.
 */
export type SyncReason =
  | 'same' | 'fast-forward' | 'local-edit' | 'converged' | 'both-changed' | 'not-uploaded' | 'deleted-here' | 'local-delete' | 'server-delete' | 'edit-against-delete' | 'delete-against-edit'
  | 'gone' | 'left-the-set' | 'unreadable' | 'released' | 'new-on-server' | 'adopt' | 'same-name' | 'new-file' | 'folder' | 'unknown-mirror';

/** What a reporter says of one local file that has an entry in its state file: the memory, the base version it has, and the file's hash now, `missing` when the file is gone or `unreadable` when the format cannot read it. */
export interface SyncPlanEntryIn {
  memoryId: string;
  baseVersion: string;
  hash: string | 'missing' | 'unreadable';
}

/** A local file with no entry: the reporter's own key for it (a name or path it can find the file by, up to 300 characters, never read as a path by the server), the name in its record and its hash. */
export interface SyncPlanFileIn {
  file: string;
  name: string;
  hash: string;
}

/** Which folder a call is about. The reporter makes `folderId` when it maps the folder and keeps it; it is 1 to 64 characters of `A-Za-z0-9._:-`. `harness` is 1 to 32 characters of the same. The reporter key is the certificate's. */
export interface SyncFolderRef {
  harness: string;
  folderId: string;
}

/** `POST .../brain/sync/plan`. The first step of every sync and safe to repeat. */
export interface SyncPlanRequest extends SyncFolderRef {
  /** The id of the server's latest change this reporter saw in a reply (`change`), or null when it has none. A server that does not know it was restored, or is another server. */
  lastChange: string | null;
  /** Whether the person turned on Include Global memories for this folder. */
  includeGlobal: boolean;
  /** What the reporter found of the folder. `managedFiles` is how many memory files it manages are there. A folder that does not exist, cannot be read or holds none is never taken for a deleted one. */
  folder: { exists: boolean; readable: boolean; managedFiles: number; label?: string; missing?: string[] };
  /** The folder id whose state this reporter took over after the person re-linked a moved folder (`adopt` of the answer), so that the server ends the re-link (#1411). */
  adopted?: string;
  entries: SyncPlanEntryIn[];
  /** Local files with no entry, except the released ones. */
  files: SyncPlanFileIn[];
  /** The ids of memories whose files this reporter released: never written again and never uploaded again unless the person imports them. */
  released: string[];
  /** The id an earlier `POST .../sync/uploads` answered, once its person approved files in the console: the plan carries out what was approved. */
  upload?: string;
}

/** One outcome of a plan. */
export interface SyncPlanEntry {
  outcome: SyncOutcome;
  reason: SyncReason;
  /** The memory, and null for a new file. */
  memoryId: string | null;
  /** For a file with no entry, the key the reporter gave it. */
  file: string | null;
  /** The memory's name now, for display and to name a new file; null when the memory is gone or the entry is a new file. */
  name: string | null;
  /** The server's current version of the memory: what a `write` writes, what a `merge` or a `push` is made against, what a `conflict` was made against. Null when there is none. */
  version: string | null;
  /** The version both sides last agreed on (the mirror's base), null for a file with no entry. */
  base: string | null;
  /** For a `delete`: which side is deleted. `file` removes the local file, `server` moves the memory to the trash (by `POST .../sync/confirm`). */
  on?: 'file' | 'server';
  /** Set when the entry waits for its person: do none of it, and list it in the upload. Absent when it may be done. */
  held?: SyncHold;
  /** The file already is the memory: make the mirror (confirm `entries`) with `version`, and write and upload nothing. For `nothing` with the reason `converged` or `adopt`. */
  rebase?: boolean;
  /** The ids of other memories this one shares its normalized name with, or the memory a new file shares it with: a possible duplicate for the person, never merged unasked. */
  duplicateOf?: string[];
}

/** Why a plan has pause as its status, with the numbers behind it. */
export interface SyncPause {
  reasons: SyncHold[];
  /** Local files the sync would write or delete (merges write too), and memories it would trash; each over its limit makes `mass-change`. */
  localChanges: number;
  trashes: number;
  /** Memories this reporter trashed in the last 24 hours, with the ones this plan would trash. */
  trashesToday: number;
}

/** The answer of `POST .../brain/sync/plan`. `status` is `paused` when some entry is held: do none of the held ones, upload them, and plan again once the person approved. */
export interface SyncPlanAnswer {
  ok: true;
  status: 'ok' | 'paused';
  /** What this reporter may do now: the person's direction, `pull` when the reporter is at Read. */
  direction: 'pull' | 'both';
  /** The id of the server's latest change; keep it and send it as `lastChange`. Every reply of the sync carries it. */
  change: string | null;
  pause: SyncPause | null;
  /** Words for the reporter to show: `folder` (nothing done because the folder is missing, unreadable or empty), `restore` (this server does not know the last change the reporter saw). */
  notices: ('folder' | 'restore')[];
  entries: SyncPlanEntry[];
  /** For the `upload` of the request: how many of its files are approved, and how many there are. */
  upload: { approved: number; total: number } | null;
  /** What the person chose for this folder in the console (#1411): Include Global memories, Pinned only and the project they named. The reporter keeps `includeGlobal` as its own state. Absent from an older server. */
  settings?: { includeGlobal: boolean; pinnedOnly: boolean; projectId: number | null };
  /** A folder id whose state this folder takes over, because the person re-linked a moved folder to it (#1411): the reporter copies that folder's entries and plans again, naming it as `adopted`. Nothing else is planned in this answer. */
  adopt?: string;
}

/** `GET .../brain/sync/versions/:versionId`: a version of one of the person's own memories, for a merge's base or the text of a `write`. Reading it is an `open` of the memory in the memory log. */
export interface SyncVersionAnswer {
  ok: true;
  memoryId: string;
  version: string;
  /** The version this one was made from, and the second parent of a merge. */
  parent: string | null;
  mergedFrom: string | null;
  record: SyncRecord;
}

/** A record as a reporter sends it. A resource that is new has no `id`; one that is the memory's has it. */
export interface SyncRecordIn {
  type: SyncRecord['type'];
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: { id?: string; name: string; description: string; content: string }[];
}

/**
 * `POST .../brain/sync/push`. With a `memoryId`, a compare-and-swap: `version` is the version the memory must be at now, and a memory at another version answers `409 version-mismatch` and changes nothing, so
 * the sync plans it again. A plain push has the mirror's base as `version`; a merge has the server's current version (the one the plan gave) as `version` and the base the local edit was made from as
 * `mergedFrom`, so the new version has two parents. With no `memoryId` it makes a new personal memory (`import-needed`), in the session's project or, with `global`, a Global one. The harness, the folder and
 * `lastChange` are not needed: a push names nothing but the memory. The server scans every text for secrets again and refuses with `secret-found`, naming patterns and never text.
 */
export interface SyncPushRequest {
  memoryId: string | null;
  version?: string;
  mergedFrom?: string;
  global?: boolean;
  /**
   * The folder a new memory comes from (#1411), both or neither: the server makes it in the project the person chose for that folder, and else in the session's. A push that names none (an older reporter) is made in the
   * session's project as before. Only a push with no `memoryId` uses it.
   */
  harness?: string;
  folderId?: string;
  record: SyncRecordIn;
}

/** The answer of a push: the memory and the version it is at now, which is the mirror's new base (send it in the confirm). `changed` is false when the text was the memory's already (nothing was made). */
export interface SyncPushAnswer {
  ok: true;
  memoryId: string;
  version: string;
  created: boolean;
  changed: boolean;
  change: string | null;
}

/** `POST .../brain/sync/conflicts`: the local side of a file that changed on both sides, with the base it was made from. The server keeps it on a side branch and opens one conflict for the mirror; the memory is unchanged. */
export interface SyncConflictRequest extends SyncFolderRef {
  memoryId: string;
  base: string;
  record: SyncRecordIn;
}

export interface SyncConflictAnswer {
  ok: true;
  conflictId: string;
  /** False when the same text was stored already: the same conflict again. */
  made: boolean;
  /** The server's version the conflict was made against. */
  serverVersion: string;
  /** The stored local side. A reporter reads it (`GET .../versions/:versionId`) for the ids the server gave the file's new resources, so that it hashes its file, which it leaves as it is, the way the side is hashed; the side is also the mirror's base once a person settles the conflict. */
  sideVersion: string;
  change: string | null;
}

/** A file of a dry run's or a pause's list. `content` is the file's record when the reporter has one to show or to upload; for a `write` or a `delete` of the file it may be left out and the server fills in the memory's own. A file with a secret has `scan` and no `content`. */
export interface SyncUploadFileIn {
  /** The file's name for the person to see. It is display only: the server matches an approval of a file with no `memoryId` to the plan's file by the hash of its `content` (the hash the plan's `files` carry), never by this name. */
  name: string;
  memoryId?: string | null;
  /** The name of the secret pattern the reporter's scan found. The server scans too, and a text that matches is refused. */
  scan?: string | null;
  content?: SyncRecordIn;
}

/** `POST .../brain/sync/uploads`: the list of a first sync (`import`) or a paused one (`pause`), with each file's content, which is the person's own data and is refused to an Admin. Purged after 7 days if not approved. */
export interface SyncUploadRequest extends SyncFolderRef {
  kind: 'import' | 'pause';
  /** What the console calls the folder, as `folder.label` of a plan (#1411). */
  label?: string;
  files: SyncUploadFileIn[];
}

export interface SyncUploadAnswer {
  ok: true;
  /** Send it as `upload` in the next plan. */
  id: string;
  files: number;
  change: string | null;
}

/**
 * `POST .../brain/sync/confirm`: what the reporter did. `entries` set each mirror's base to the version both sides now hold (after a write, a push, a merge, a converge or an adopt); `dropped` ends the mirrors of
 * memories that are gone from the folder; `trashed` asks the server to move these memories to the trash, from the version the reporter's file was at (`delete` on the `server`), which the server does itself, counts
 * and refuses over the limits of a rolling day. `upload` ends an upload the sync carried out.
 */
export interface SyncConfirmRequest extends SyncFolderRef {
  entries: { memoryId: string; version: string }[];
  dropped: string[];
  trashed: { memoryId: string; version: string }[];
  upload?: string;
}

export interface SyncConfirmAnswer {
  ok: true;
  mirrors: number;
  dropped: number;
  /** The memories moved to the trash. */
  trashed: string[];
  /** The ones that were not, with the `code` of why (`version-mismatch` when the memory changed since the file was read, `not-found`): the next plan decides again. */
  notTrashed: { memoryId: string; code: string }[];
  change: string | null;
}

// What every harness's reporter does the same way before a sync uploads a file (SPEC 13.5 "The format of a local file" and "Guards"): the record cleaned as the server cleans a save, its hash, the secret scan that names a
// pattern and never the text, and the check of a body that shrank. None of it reads a file or the network.

/** A character the brain never keeps: C0 and C1 controls, the line and paragraph separators and the direction controls. A tab and a line feed are not. The server's `cleanText` strips the same set (`syncRecord.test.ts` holds them equal). */
function isControl(cp: number): boolean {
  return cp <= 8 || cp === 11 || cp === 12 || (cp >= 14 && cp <= 31) || (cp >= 127 && cp <= 159) || cp === 0x2028 || cp === 0x2029 || cp === 0x200e || cp === 0x200f || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}

/** A text with its controls removed and its line ends made `\n`, for a body or a resource's content. */
export function syncCleanText(s: string): string {
  let out = '';
  for (const ch of s.replace(/\r\n?/g, '\n')) if (!isControl(ch.codePointAt(0)!)) out += ch;
  return out;
}

/** A text for a field of one line: controls removed, a line end or a tab a space, then trimmed. */
export function syncCleanLine(s: string): string {
  let out = '';
  for (const ch of s) out += ch === '\n' || ch === '\r' || ch === '\t' ? ' ' : isControl(ch.codePointAt(0)!) ? '' : ch;
  return out.trim();
}

/**
 * The record as the server would store it, so that the hash of a file is the hash of the version it makes (SPEC 13.5): the controls stripped before anything is hashed, one-line fields on one line, the tags
 * lowercased and each once, and the body and the contents with the line ends `\n` and no trailing one (the normalization of a local file). A resource that is new has no id, and keeps having none.
 */
export function syncCleanRecord<R extends SyncRecordIn>(r: R): R {
  return {
    ...r,
    name: syncCleanLine(r.name),
    description: syncCleanLine(r.description),
    body: syncNormalizeText(syncCleanText(r.body)),
    tags: [...new Set(r.tags.map((t) => syncCleanLine(t).toLowerCase()))],
    resources: r.resources.map((x) => ({ ...x, name: syncCleanLine(x.name), description: syncCleanLine(x.description), content: syncNormalizeText(syncCleanText(x.content)) })),
  };
}

/** The hash of a record, lowercase hexadecimal SHA-256 of `syncRecordText`, which the server holds for each version. Uses the platform's Web Crypto, which Node and Bun have. */
export async function syncRecordHash(r: SyncRecord): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(syncRecordText(r)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The names of the secret patterns a record matches, each once, over every text of it (SPEC 13.2): `scan` is `secretPatternNames` of `diffRedact.ts`, which the reporter passes in so that the one function
 * the server uses is the one it uses. A name is the only thing this returns or reports; the matched text is never kept, logged or put in a message. A file with a match is not uploaded.
 */
export function syncSecretsIn(r: SyncRecordIn, scan: (text: string) => string[]): string[] {
  const texts = [r.name, r.description, r.body, ...r.tags, ...r.resources.flatMap((x) => [x.name, x.description, x.content])];
  return [...new Set(texts.flatMap((t) => scan(t)))];
}

/** A body that would shrink to less than half of the base's is a truncated file as likely as an edit, so it is not uploaded without the person confirming it (SPEC 13.5). A base with no body cannot shrink. */
export function syncShrinks(baseBody: string, localBody: string): boolean {
  const base = syncNormalizeText(baseBody).length;
  return base > 0 && syncNormalizeText(localBody).length * 2 < base;
}
