// The logic of the memory store (#1397, SPEC 13.2 and 13.9), once for every adapter. An adapter writes `BrainDb`, one plain query for each method below, and `brainStoreOver`
// builds the store from it. Nothing here names a database or holds a statement: the rules (what a memory may hold, which states it moves between, what a sweep keeps and removes),
// the order of rows and the paging are the same code on every adapter. Every change to a memory is one transaction that writes the change, its random id and the memory's change counter.
import { referencesOf } from './brainReferences.js';
import { chunksByWeight, slicer, turn } from './batches.js';
import { pageIn } from './projectRows.js';
import {
  BRAIN_LIMIT_RANGES, CONFLICT_KEEP_DAYS, SYNC_ENTRIES_MAX, SYNC_FOLDER_MAX, SYNC_HARNESS_MAX, SYNC_UPLOAD_KEEP_DAYS, TRASH_REASON_MAX, DECISION_REASON_MAX, DECISION_REASON_MIN, PROJECT_NOTICE_OWED_MAX, PROJECT_NOTICE_SHOWN_MS, REQUEST_REASON_MAX, brainLimitError, BrainError, DAY_MS, LOG_LOADED_MAX, LOG_QUERY_MAX, FLAG_REASON_MAX, MEMORY_ACTS, QUERY_KEEP_DAYS, byCodeUnit, QUERY_TEXT_MAX, REQUEST_KEEP_DAYS, VERSIONS_KEEP_RECENT, VERSION_KEEP_DAYS, actorRef, checkedContent, cleanLine, cleanText, contentHash, limitsOf, mayRead, randomId, trashEndsAt, uploadStub, uploadHash, type SyncFirst, type SyncOrigin,
  type BrainActor, type BrainActorKind, type ChatSource, type BrainContent, type BrainDeleteReason, type BrainEdge, type BrainKind, type BrainLimits, type BrainReferenceKind,
  type BrainLimitsResult, type ConflictResolution, type ConflictRow, type MirrorFolder, type MirrorRow, type BrainRequest, type BrainRequestAction, type BrainRequestState, type BrainState, type BrainSweep, type BrainType, type IndexedMemory, type ListedMemory, type LogEntry, type MemoryAct, type MemoryFilter, type MemoryRow, type MemorySummary, type MemoryView, type NewLogEntry, type NewMemory,
  type SaveMemory, type SyncSetItem, type SyncUpload, type SyncFolderRow, type SyncIndexSize, type MergeNotice, type SweepOptions, type VersionRow, type BrainContentIn, type BrainReader, type DecidedRequest, type FlagResult, type NewRequest, type ProjectAct, type ProjectNoticeIn, type RequestQuery,
  type TagTableRow, type TaggedMemory,
} from './brainRows.js';
import {
  addToWeight, dayOf, fadeTo, settingsOf, settledWeight, useAmount, voteAmount, weightAt, weightSettingError, weightStateOf, WEIGHT_KEYS, USE_KINDS, VOTE_REASONS,
  type StoredWeight, type UseKind, type UseResult, type VoteEvent, type VoteReason, type VoteResult, type WeightChange, type WeightHistory, type WeightSettings, type WeightSettingsResult, type WeightState,
} from './brainWeight.js';
import type { BrainSyncDb, DbConflict, DbFolder, DbMirror, DbSyncFolder, DbUploadItem } from './brainSyncDb.js';
import type { Paged, PageIn } from './rows.js';
import type { BrainStore } from './types.js';

export interface DbMemory {
  id: string;
  kind: string;
  owner_id: number | null;
  project_id: number | null;
  type: string;
  state: string;
  version_id: string | null;
  written_by: string;
  written_by_name: string;
  approved_by: string | null;
  approved_at: number | null;
  source_memory: string | null;
  source_version: string | null;
  created_at: number;
  updated_at: number;
  last_used: number | null;
  trashed_at: number | null;
  trashed_by: string | null;
  trashed_by_name: string | null;
  trashed_from: string | null;
  deleted_at: number | null;
  deleted_by: string | null;
  deleted_by_name: string | null;
  delete_reason: string | null;
  rev: number;
  last_change: string;
  versions_checked_at: number;
  /** The checked mark (SPEC 13.2): when, and who as `kind:id` with their name then. */
  checked_at: number | null;
  checked_by: string | null;
  checked_by_name: string | null;
  /** When the person pinned the memory (#1402), and null when it is not pinned. */
  pinned_at: number | null;
  /** The reason an Admin typed for a trash or a purge (#1584), and null for none. */
  trash_reason: string | null;
  /** The chat message a pin made it from, its thread, when it was pinned and when its chat was removed (#1515); the message whose pin holds it now; the Direct Message whose members read it. Null for none. */
  source_message: string | null;
  source_thread: string | null;
  source_at: number | null;
  source_removed_at: number | null;
  pin_message: string | null;
  share_thread: string | null;
  /** Who asked for a memory made from a person's request, as `person:<id>`, and null for any other. Written when the memory is made and never changed, because the version and the request that also say it do not last (#1738). */
  requested_by: string | null;
}
export interface DbVersion {
  id: string;
  memory_id: string;
  parent_id: string | null;
  parent2_id: string | null;
  author_kind: string;
  author_id: string;
  author_name: string;
  asked_by: string | null;
  approved_by: string | null;
  t: number;
  hash: string;
  type: string;
  name: string;
  description: string;
  body: string;
}
export interface DbResource { version_id: string; id: string; name: string; description: string; content: string; pos: number }
export interface DbReference { version_id: string; pos: number; kind: string; value: string }
export interface DbRequest {
  id: string;
  action: string;
  memory_id: string | null;
  project_id: number;
  requester_id: number;
  requester_name: string;
  base_version: string | null;
  content_json: string | null;
  state: string;
  created_at: number;
  decided_at: number | null;
  decided_by: string | null;
  source_memory: string | null;
  target_memory: string | null;
  link_kind: string | null;
  outcome_seen_at: number | null;
  decision_reason: string | null;
  request_reason: string | null;
  memory_name: string | null;
  requested_by_agent: string | null;
  requested_by_agent_name: string | null;
  decided_by_agent: string | null;
  decided_by_agent_name: string | null;
}
export interface DbProjectNotice {
  id: string; kind: string; project_id: number; person_id: number; memory_id: string | null; severity: string; head: string; rest: string; terminal: string | null; link_json: string | null; notice_key: string | null;
  created_at: number; acknowledged_at: number | null;
}
/** A list of requests: a project's, a person's, or both, in the states given (any when none). */
export interface DbRequestFilter { project_id?: number; requester_id?: number; states: string[] }
export interface DbEdge { id: string; kind: string; from_id: string; to_id: string; created_at: number; created_by: string }
export interface DbQuery { id: string; owner_id: number; t: number; session_id: string; project_id: number | null; text: string; result_ids: string; ms: number }
interface DbChange { id: string; memory_id: string; t: number; kind: string; rev: number }
/** A filter of memories. `states` is never empty. */
export interface DbFilter { kind?: string; owner_id?: number; project_id?: number; states: string[] }
/** The memories a reader may read, as a query holds it (SPEC 13.3): their own personal ones (those with no project or in `project_id` only, unless `console`) and the project memories of `member_of`. */
export interface DbScope {
  person_id: number;
  project_id: number | null;
  console: boolean;
  member_of: number[];
  /** The projects whose hidden memories the reader still reads, and how many different flaggers hide a project memory (#1404). */
  maintainer_of: number[];
  hide_at: number;
  /** The Direct Messages whose shared personal memories the console reader reads (#1515): only for `console`, and none otherwise. */
  shared_threads: string[];
}
/** A console list (#1402): the memories the scope may read, filtered and ordered by the database. `project_id` null is the Global memories. Pinned ones lead whatever the sort, and a sort by a time that may be null puts the null last. */
export interface DbList {
  scope: DbScope;
  states: string[];
  kind?: string;
  project_id?: number | null;
  type?: string;
  tag?: string;
  /** Only these memories; never empty. */
  ids?: string[];
  sort: 'changed' | 'created' | 'used' | 'trashed';
}
interface DbSeq { seq: number }
/** The weight columns of a memory (#1400): the use part, the vote part, and when both were last faded to. */
export interface DbWeight { id: string; state: string; weight_use: number; weight_vote: number; weight_at: number }
/** A person's one current vote on a memory. `agent_id` is '' for a vote the person cast themselves, and the key is the memory and the person (neither is null). */
export interface DbVote { memory_id: string; person_id: number; vote_id: string; agent_id: string; reason: string; amount: number; t: number }
/** A row of the weight history: it holds no person, and its vote id leads to none. */
export interface DbVoteEvent { vote_id: string; memory_id: string; event: string; reason: string; amount: number; t: number }
export interface DbUseDay { memory_id: string; day: number; kind: string; n: number }
/** Who wrote a version: its author's kind, id and the name they had then. */
export interface DbVersionAuthor { id: string; author_kind: string; author_id: string; author_name: string }
/** When a person last opened the Overview (`seen_at`, slid on every open) and the time that was when the visit before this one ended (`since_at`, null for a first visit). */
export interface DbVisit { person_id: number; seen_at: number; since_at: number | null }
/** Says a person's use of a memory of one kind was counted on a day. `seq` is the database's own insertion order, which the sweep removes by. */
interface DbUseMark { memory_id: string; person_id: number; day: number; kind: string }
/** A row of the memory log (#1427). It holds no text of a memory: `loaded` is the JSON list of the ids a session was given. */
export interface DbLog {
  seq: number;
  t: number;
  act: string;
  memory_id: string | null;
  owner_id: number | null;
  project_id: number | null;
  person_id: number | null;
  agent_id: string | null;
  agent_name: string | null;
  session_id: string | null;
  loaded: string | null;
  /** The words an Admin searched a project's memories for, on that `search` entry only (#1587). */
  query_text: string | null;
  /** The memory's name at the touch, the request it is about, and `{ version?, request?, clearReason? }` as JSON (#1680). */
  memory_name: string | null;
  request_id: string | null;
  detail_json: string | null;
}
/** How many sessions `dropMissingShown` looks at in one batch. */
const SHOWN_BATCH = 100;
/** A session whose newest shown entry is younger than this is not gone yet: it may have loaded memories before its first report reached the main database. */
const SHOWN_GRACE_MS = DAY_MS;

/** The one column a read of the log goes by: a project, the person whose log it is, or one memory. */
interface DbLogFilter { by: 'project_id' | 'owner_id' | 'memory_id'; value: string | number }

/** A row of the record of what a session was shown (#1406): the project the memory belonged to when it was shown, and when. */
interface DbShown {
  session_id: string;
  memory_id: string;
  project_id: number;
  t: number;
}

/** The queries the memory store needs. Each is one statement; the order of rows is the one named. A list of ids to delete is at most one batch long. */
/** What `BrainDb` holds beside the queries of sync (`BrainSyncDb`), which each adapter writes in its own file. */
export type BrainCoreDb = Omit<BrainDb, keyof BrainSyncDb>;

export interface BrainDb extends BrainSyncDb {
  /** One transaction; a call made inside one that is open joins it. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  insertMemoryRow(m: DbMemory): Promise<void>;
  /** Writes every column of the row but its id. */
  updateMemoryRow(m: DbMemory): Promise<void>;
  /** Sets when an agent last opened the body; nothing for a tombstone. */
  setLastUsed(id: string, at: number): Promise<void>;
  deleteMemoryRow(id: string): Promise<void>;
  memoryRow(id: string): Promise<DbMemory | undefined>;
  /** By when each was last changed, newest first, then the later insertion first. */
  memoryRows(f: DbFilter, limit: number, offset: number): Promise<DbMemory[]>;
  countMemoryRows(f: DbFilter): Promise<number>;
  /** The memories of a console list, in its order: pinned first (the later pin first), then the sort's time newest first with a null last, then the later insertion first. */
  listRows(q: DbList, limit: number, offset: number): Promise<DbMemory[]>;
  countListRows(q: DbList): Promise<number>;
  /** The sum of the characters of the bodies of the current versions of a console list's memories; 0 for an empty list. */
  sumListBodyChars(q: DbList): Promise<number>;
  insertVersionRow(v: DbVersion): Promise<void>;
  insertTagRow(versionId: string, tag: string): Promise<void>;
  insertReferenceRow(r: DbReference): Promise<void>;
  insertResourceRow(r: DbResource): Promise<void>;
  versionRow(id: string): Promise<DbVersion | undefined>;
  /** Every version of a memory, newest first, then the later insertion first. */
  versionRows(memoryId: string): Promise<DbVersion[]>;
  countVersionRows(memoryId: string): Promise<number>;
  /** The id and time of every version of a memory, newest first, then the later insertion first. */
  versionTimes(memoryId: string): Promise<{ id: string; t: number }[]>;
  versionTags(versionId: string): Promise<string[]>;
  versionReferences(versionId: string): Promise<DbReference[]>;
  versionResources(versionId: string): Promise<DbResource[]>;
  /** Deletes these versions, and their tags, references and resources with them. */
  deleteVersionRows(ids: string[]): Promise<void>;
  /** Deletes every version of a memory and what hangs on them. Resolves with how many. */
  deleteVersionsOf(memoryId: string): Promise<number>;
  insertRequestRow(r: DbRequest): Promise<void>;
  updateRequestRow(r: DbRequest): Promise<void>;
  requestRow(id: string): Promise<DbRequest | undefined>;
  /** The requests about one memory, oldest first. */
  requestRows(memoryId: string): Promise<DbRequest[]>;
  countOpenRequests(requesterId: number): Promise<number>;
  /** The requests of a filter, newest first, then the later insertion first. */
  requestList(f: DbRequestFilter, limit: number, offset: number): Promise<DbRequest[]>;
  countRequestList(f: DbRequestFilter): Promise<number>;
  /** A person's requests that ended approved, rejected or stale and whose outcome they have not seen, the later decided first. */
  unseenOutcomeRows(requesterId: number, limit: number, offset: number): Promise<DbRequest[]>;
  countUnseenOutcomes(requesterId: number): Promise<number>;
  /** Removes the proposed text of every request about a memory or copied from it (its `source_memory`), open or not. Resolves with how many held some. */
  blankRequestsOf(memoryId: string): Promise<number>;
  /** Removes the text of every review proposal about a memory or merged into it (#1407): an edit's new text, the reason and the note, and the memory's name, whatever its state; an open one ends as `stale`, because it can no longer be approved. Nothing else of the row goes. */
  blankProposalsOf(memoryId: string): Promise<void>;
  /** Removes the text of every offer of a memory (#1405): the copy an offer holds, whatever its state; an offer that waits is voided, because it can no longer be read or accepted. Nothing else of the row goes. */
  blankOffersOf(memoryId: string): Promise<void>;
  deleteRequestsOf(memoryId: string): Promise<void>;
  /** Requests decided before the time, oldest first. */
  decidedRequestIds(before: number, limit: number): Promise<string[]>;
  deleteRequestRows(ids: string[]): Promise<void>;
  insertEdgeRow(e: DbEdge): Promise<void>;
  edgeRow(kind: string, fromId: string, toId: string): Promise<DbEdge | undefined>;
  /** The edges that have the memory at either end, whose other end is active or flagged: oldest first. */
  edgeRows(memoryId: string): Promise<DbEdge[]>;
  deleteEdgeRow(id: string): Promise<boolean>;
  deleteEdgesOf(memoryId: string): Promise<void>;
  insertQueryRow(q: DbQuery): Promise<void>;
  countQueryRows(ownerId: number, sessionId?: string): Promise<number>;
  /** A person's queries, newest first and then by id, of one session or of all (`sessionId` undefined). */
  queryRows(ownerId: number, sessionId: string | undefined, limit: number, offset: number): Promise<DbQuery[]>;
  /** Stored queries from before the time, oldest first. */
  queryIdsBefore(before: number, limit: number): Promise<string[]>;
  deleteQueryRows(ids: string[]): Promise<void>;
  insertChangeRow(c: DbChange): Promise<void>;
  changeRow(id: string): Promise<boolean>;
  changeIdsBefore(before: number, limit: number): Promise<string[]>;
  deleteChangeRows(ids: string[]): Promise<void>;
  /** Trashed memories trashed before the time, oldest first. */
  trashedIdsBefore(before: number, limit: number): Promise<string[]>;
  /** Tombstones made before the time, oldest first. */
  tombstoneIdsBefore(before: number, limit: number): Promise<string[]>;
  /** Personal memories that are not tombstones, one person's, by id. */
  personalIdsOf(ownerId: number, limit: number): Promise<string[]>;
  /** Personal memories that are not tombstones whose person no longer exists, by id. */
  orphanedPersonalIds(limit: number): Promise<string[]>;
  /** Memories with more than one version whose versions were last looked at before the time, by when they were looked at, then id. */
  versionCheckIds(before: number, limit: number): Promise<string[]>;
  /** The rows of these memories, in no order the caller relies on. At most one batch of ids. */
  memoryRowsByIds(ids: string[]): Promise<DbMemory[]>;
  /** The memories that are active or flagged whose `seq` is above `after`, by `seq`. */
  indexMemoryRows(after: number, limit: number, hideAt: number): Promise<(DbMemory & DbSeq)[]>;
  /** The id and change counter of the memories that are active or flagged whose `seq` is above `after`, by `seq`. */
  indexRevRows(after: number, limit: number, hideAt: number): Promise<({ id: string; rev: number } & DbSeq)[]>;
  /** The `supersedes` edges whose two ends are active or flagged and whose `seq` is above `after`, by `seq`. */
  supersedesRows(after: number, limit: number, hideAt: number): Promise<({ from_id: string; to_id: string } & DbSeq)[]>;
  /** The edge with this id. */
  edgeById(id: string): Promise<DbEdge | undefined>;
  /** These versions, by version id. At most one batch of ids. */
  versionsByIds(ids: string[]): Promise<DbVersion[]>;
  /** The tags of these versions, by version id and then tag. */
  tagsOfVersions(ids: string[]): Promise<{ version_id: string; tag: string }[]>;
  /** The resources of these versions, by version id and then position. */
  resourcesOfVersions(ids: string[]): Promise<DbResource[]>;
  /** The references of these versions, by version id and then position. */
  referencesOfVersions(ids: string[]): Promise<DbReference[]>;
  /** Each tag among the current versions of the active and flagged memories in the scope, with how many carry it, by tag. */
  tagCountRows(scope: DbScope): Promise<{ tag: string; n: number }[]>;
  /** The tags of the memories the scope reads, counted by tag, project, kind and whether it is the person's to retag (see `tagTable`). */
  tagUseRows(scope: DbScope): Promise<{ tag: string; project_id: number | null; kind: string; mine: number; n: number }[]>;
  /** The memories with one tag that are the person's to retag, by id. */
  ownTaggedRows(scope: DbScope, tag: string): Promise<{ id: string; kind: string; project_id: number | null; version_id: string }[]>;
  insertLogRow(e: Omit<DbLog, 'seq'>): Promise<void>;
  /** The entries of a filter, newest first, then the later insertion first. */
  logRows(f: DbLogFilter, limit: number, offset: number): Promise<DbLog[]>;
  countLogRows(f: DbLogFilter): Promise<number>;
  /** Removes the entries of one memory. Resolves with how many. */
  deleteLogOf(memoryId: string): Promise<number>;
  /** The entries of one request, oldest first. */
  logRowsOfRequest(requestId: string): Promise<DbLog[]>;
  /** How many entries of one act one request has. */
  countLogOfRequest(requestId: string, act: string): Promise<number>;
  /** The ids of the requests that a memory's entries are about, or that are about it or copy it, each once. */
  logRequestIdsOf(memoryId: string): Promise<string[]>;
  /** Removes the name and the request detail of a memory's entries (#1680). */
  blankLogOf(memoryId: string): Promise<void>;
  /** Removes the name and the request detail of the entries of these requests; at most one batch of ids. */
  blankLogOfRequests(requestIds: string[]): Promise<void>;
  /** Removes the name and the request detail of the entries that name no memory and are older than `before`. */
  blankUnnamedLog(before: number): Promise<void>;
  /** The `seq` and time of the entries of one act made before the time, oldest first: served in order by the index on act and time. */
  logSeqsBefore(act: string, before: number, limit: number): Promise<{ seq: number; t: number }[]>;
  deleteLogRows(seqs: number[]): Promise<void>;
  /** Records that a session was shown a memory under a project; nothing changes when that pair is there already. */
  insertShownRow(r: DbShown): Promise<void>;
  /** The projects a session was shown memories of, each with its number of distinct memories, by project id. */
  shownCountRows(sessionId: string): Promise<{ project_id: number; n: number }[]>;
  /** The ids of up to `limit` sessions after `after` (by id) whose newest shown entry is older than `before`, by id. */
  shownSessionsBefore(before: number, after: string, limit: number): Promise<string[]>;
  /** Removes everything shown to one session. Resolves with how many rows. */
  deleteShownOf(sessionId: string): Promise<number>;
  /** The saved weight settings as JSON, and undefined when none were saved. */
  weightSettingsRow(): Promise<string | undefined>;
  saveWeightSettingsRow(json: string): Promise<void>;
  /** The Admin's saved limits as JSON (#1584), and undefined when none were saved. The same `settings` table as the weights, under its own key. */
  brainLimitsRow(): Promise<string | undefined>;
  saveBrainLimitsRow(json: string): Promise<void>;
  /** For each of these people (at most 1000), by person id: their personal memories that are active or flagged, and those in the trash. A person with none has no row. */
  personMemoryCountRows(ownerIds: number[]): Promise<{ owner_id: number; live: number; trashed: number }[]>;
  /** A person's visit row (#1673), and undefined when they never opened the Overview. */
  visitRow(personId: number): Promise<DbVisit | undefined>;
  /** Inserts the visit row, or replaces the person's. */
  saveVisitRow(v: DbVisit): Promise<void>;
  /** The daily use counts of the person's own personal memories (trashed ones too) from UTC day `fromDay` to `toDay`, summed over the memories, by day and then kind. No memory and no reader is in the answer. */
  useDaysOfOwner(ownerId: number, fromDay: number, toDay: number): Promise<{ day: number; kind: string; n: number }[]>;
  /** The current votes on the person's own personal memories made at or after `since`, counted by reason, in reason order. Votes by anyone, the person included. */
  voteCountsOnOwner(ownerId: number, since: number): Promise<{ reason: string; n: number }[]>;
  /** Who wrote each of these versions, by version id (at most one batch of ids). No text. */
  versionAuthorRows(ids: string[]): Promise<DbVersionAuthor[]>;
  /** The weight columns of these memories, in no order the caller relies on. At most one batch of ids. */
  weightRows(ids: string[]): Promise<DbWeight[]>;
  /** Sets the weight columns of a memory. It is not a change of the memory, so its change counter and time stay. */
  setWeightRow(id: string, use: number, vote: number, at: number): Promise<void>;
  /** The memories with a weight, last faded before the time, by when they were, then id. */
  staleWeightIds(before: number, limit: number): Promise<string[]>;
  voteRow(memoryId: string, personId: number): Promise<DbVote | undefined>;
  /** Inserts the vote, or replaces the person's vote on the memory. */
  upsertVoteRow(v: DbVote): Promise<void>;
  deleteVoteRow(memoryId: string, personId: number): Promise<void>;
  /** The votes made before the time, by when, then memory and person. */
  staleVoteRows(before: number, limit: number): Promise<DbVote[]>;
  insertVoteEventRow(e: DbVoteEvent): Promise<void>;
  /** The history of a memory: its vote events in the order they were made, and its daily counts by day and then kind. */
  voteEventRows(memoryId: string): Promise<DbVoteEvent[]>;
  useDayRows(memoryId: string): Promise<DbUseDay[]>;
  /** Counts one more use of the kind on the day. */
  addUseDay(memoryId: string, day: number, kind: string): Promise<void>;
  useMarkExists(m: DbUseMark): Promise<boolean>;
  insertUseMark(m: DbUseMark): Promise<void>;
  /** The `seq` of the marks of days before `day`, oldest first. */
  useMarkSeqsBefore(day: number, limit: number): Promise<number[]>;
  deleteUseMarkRows(seqs: number[]): Promise<void>;
  /** Records that the person flagged the memory. Resolves with whether it was a new row (the same person again is none). */
  insertFlagRow(memoryId: string, personId: number, t: number, reason: string | null): Promise<boolean>;
  /** Removes every flag of a memory. Resolves with how many. */
  deleteFlagRows(memoryId: string): Promise<number>;
  /** Removes one person's flag of a memory. Resolves with how many rows went (0 or 1). */
  deleteFlagRow(memoryId: string, personId: number): Promise<number>;
  flagCount(memoryId: string): Promise<number>;
  insertNoticeRow(n: DbProjectNotice): Promise<void>;
  noticeExists(key: string, personId: number): Promise<boolean>;
  /** A person's unacknowledged notices raised after `since`, newest first, then by id. */
  noticeRows(personId: number, since: number, limit: number): Promise<DbProjectNotice[]>;
  /** Marks the person's own unacknowledged notice. Resolves with whether it was one. */
  acknowledgeNoticeRow(id: string, personId: number, now: number): Promise<boolean>;
  deleteUnacknowledgedNotices(key: string): Promise<number>;
  /** Removes the notices raised at or before `at`. Resolves with how many. */
  deleteNoticesBefore(at: number): Promise<number>;
  /** Removes every notice that names the memory. */
  deleteNoticesOf(memoryId: string): Promise<number>;
  /** The ids among these people that exist, and whether a project exists. */
  knownPeople(ids: number[]): Promise<number[]>;
  projectKnown(id: number): Promise<boolean>;
  /** The people who flag a memory, by when each flagged, then by person id. */
  flaggerRows(memoryId: string): Promise<{ person_id: number; person_name: string; t: number; reason: string | null }[]>;
  /** The people who flag each of these memories, by when each flagged, then by person id: one read for a page of memories. */
  flaggerRowsOf(ids: string[]): Promise<{ memory_id: string; person_id: number; person_name: string; t: number; reason: string | null }[]>;
  /** Sets the reason of a person's flag when it has none or only an unsafe vote's word (a real reason stands). Resolves with whether it was changed. */
  replaceFlagReason(memoryId: string, personId: number, reason: string): Promise<boolean>;
  /** How many different people flagged each of these memories; a memory with none has no row. At most one batch of ids. */
  flagCounts(ids: string[]): Promise<{ memory_id: string; n: number }[]>;
  /** The ids of the memories flagged by at least `min` people, above `after`, by id. */
  flaggedIds(min: number, after: string, limit: number): Promise<string[]>;
  /** At once, removes the weight of a memory, its votes, vote events, daily counts and marks, and sets the weight to 0. */
  purgeWeightOf(memoryId: string): Promise<void>;
}

const LIVE: BrainState[] = ['active', 'flagged', 'trashed'];
const checkTime = (t: number): void => {
  if (!Number.isSafeInteger(t)) throw new RangeError('A time must be a whole number');
};
/** Who reads, as a query holds it: the reader's memberships, the projects they maintain (they still read a hidden memory), and how many flaggers hide a project memory. */
const scopeOf = (reader: BrainReader, hideAt: number): DbScope => ({
  person_id: reader.personId, project_id: reader.projectId, console: reader.console === true, member_of: [...new Set(reader.memberOf)], maintainer_of: [...new Set(reader.maintainerOf ?? [])], hide_at: hideAt,
  shared_threads: reader.console === true ? [...new Set(reader.sharedThreads ?? [])] : [],
});
const checkId = (n: number, what: string): void => {
  if (!Number.isSafeInteger(n) || n < 1) throw new BrainError('invalid', `${what} is a person or project id`);
};
/** The rows a read of the set a folder mirrors takes at a time. */
const SYNC_SET_PAGE = 500;
const GLOBAL_TYPES: BrainType[] = ['user', 'feedback'];
const REQUEST_ACTIONS: BrainRequestAction[] = ['add', 'update', 'remove', 'link'];
const EDGE_KINDS = ['related', 'supersedes'];
/** The most returned ids a stored query keeps. */
const QUERY_RESULTS_MAX = 50;
/** The most memories one batch of the index's walk reads: their text is in it, so it is bounded. */
const INDEX_BATCH_MAX = 200;
/** The most memories a page of search results is checked and summarized for at once. */
const SUMMARIES_MAX = 200;
/** The most people one `personMemoryCounts` call counts. */
const PERSON_COUNTS_MAX = 1000;
/** A visit to the Overview ends after this long without one (#1673): a reload inside it keeps the "last visit" the person was shown. */
const VISIT_GAP_MS = 30 * 60 * 1000;
/** How many versions one query asks the author of. */
const VERSION_AUTHORS_AT_ONCE = 200;
/** The most days one `usesOfOwner` call counts, less one (a chart of 30 days is 29). */
const USE_DAYS_MAX = 399;
/** The most memories a list by weight reads to order them: the index holds the faded weight, so the database cannot sort by it. */
const WEIGHT_SORT_MAX = 5000;
/** The most tags a list returns. */
const TAGS_MAX = 500;

const memoryRow = (r: DbMemory): MemoryRow => ({
  id: r.id, kind: r.kind as BrainKind, ownerId: r.owner_id, projectId: r.project_id, type: r.type as BrainType, state: r.state as BrainState, versionId: r.version_id,
  writtenBy: r.written_by, writtenByName: r.written_by_name, approvedBy: r.approved_by, approvedAt: r.approved_at, sourceMemory: r.source_memory, sourceVersion: r.source_version,
  createdAt: r.created_at, updatedAt: r.updated_at, lastUsed: r.last_used, trashedAt: r.trashed_at, trashedBy: r.trashed_by, trashedByName: r.trashed_by_name, deletedAt: r.deleted_at,
  deletedBy: r.deleted_by, deletedByName: r.deleted_by_name, deleteReason: r.delete_reason as BrainDeleteReason | null, rev: r.rev, lastChange: r.last_change,
  checkedAt: r.checked_at, checkedBy: r.checked_by, checkedByName: r.checked_by_name, pinnedAt: r.pinned_at, trashReason: r.trash_reason,
  sourceMessage: r.source_message, sourceThread: r.source_thread, sourceAt: r.source_at, sourceRemovedAt: r.source_removed_at,
  pinMessage: r.pin_message, shareThread: r.share_thread,
});

const requestOf = (r: DbRequest): BrainRequest => ({
  id: r.id, action: r.action as BrainRequestAction, memoryId: r.memory_id, projectId: r.project_id, requesterId: r.requester_id, requesterName: r.requester_name, baseVersion: r.base_version,
  content: r.content_json === null ? null : (JSON.parse(r.content_json) as BrainContent), state: r.state as BrainRequestState, createdAt: r.created_at, decidedAt: r.decided_at, decidedBy: r.decided_by,
  sourceMemory: r.source_memory, targetMemory: r.target_memory, linkKind: r.link_kind as BrainEdge['kind'] | null, outcomeSeenAt: r.outcome_seen_at, decisionReason: r.decision_reason, requestReason: r.request_reason,
  memoryName: r.memory_name, requestedByAgent: r.requested_by_agent, requestedByAgentName: r.requested_by_agent_name, decidedByAgent: r.decided_by_agent, decidedByAgentName: r.decided_by_agent_name,
});

/** A request for a caller that did not ask for its text: the proposed content is left out. */
const withoutText = (r: BrainRequest): BrainRequest => ({ ...r, content: null });
/** An agent as a request keeps it: its id and the name it had, each of 1 to 120 characters; none when no agent is given. */
function checkedAgent(agent: { id: string; name: string } | undefined): { id: string; name: string } | null {
  if (agent === undefined) return null;
  if (typeof agent.id !== 'string' || agent.id === '' || agent.id.length > 120 || typeof agent.name !== 'string' || agent.name === '' || agent.name.length > 120) throw new BrainError('invalid', 'An agent has an id and a name of 1 to 120 characters');
  return { id: agent.id, name: agent.name };
}

/** What a requester typed as their reason, trimmed: none when it is empty, and `invalid` over the longest. */
function checkedRequestReason(reason: string | undefined): string | null {
  if (reason === undefined) return null;
  if (typeof reason !== 'string') throw new BrainError('invalid', 'A reason is text');
  const trimmed = reason.trim();
  if (trimmed.length > REQUEST_REASON_MAX) throw new BrainError('invalid', `A reason is at most ${REQUEST_REASON_MAX} characters`);
  return trimmed === '' ? null : trimmed;
}

/** The states a request ends in that its requester is told of: not a withdrawal, which they made themselves. */
const OUTCOME_STATES = ['approved', 'rejected', 'stale'];

const logEntryOf = (r: DbLog): LogEntry => ({
  id: Number(r.seq), t: Number(r.t), act: r.act as MemoryAct, memoryId: r.memory_id, ownerId: r.owner_id, projectId: r.project_id, personId: r.person_id, agentId: r.agent_id, agentName: r.agent_name,
  sessionId: r.session_id, loaded: r.loaded === null ? null : (JSON.parse(r.loaded) as string[]),
  ...(r.query_text === null || r.query_text === undefined ? {} : { query: r.query_text }),
  ...(r.memory_name ? { memoryName: r.memory_name } : {}),
  ...(r.request_id ? { requestId: r.request_id } : {}),
  ...(r.detail_json ? (JSON.parse(r.detail_json) as Pick<LogEntry, 'version' | 'request' | 'clearReason'>) : {}),
});

/** A name in the log is for display and is cut here, so a long one is not a way to store text. */
const LOG_NAME_MAX = 120;

/** What an entry holds beside its own columns, as JSON; null for none. A reason is cut by whole characters. */
function detailOf(e: NewLogEntry): string | null {
  const detail = {
    ...(e.version === undefined ? {} : { version: e.version }),
    ...(e.request === undefined ? {} : { request: e.request }),
    ...(e.clearReason === undefined ? {} : { clearReason: [...e.clearReason].slice(0, FLAG_REASON_MAX).join('') }),
  };
  return Object.keys(detail).length === 0 ? null : JSON.stringify(detail);
}

/** The row an entry is stored as, or the refusal that keeps the whole batch from being written. */
function logRowOf(e: NewLogEntry): Omit<DbLog, 'seq'> {
  if (!(MEMORY_ACTS as readonly string[]).includes(e.act)) throw new BrainError('invalid', 'A log entry is of a known act');
  if (!Number.isSafeInteger(e.t)) throw new BrainError('invalid', 'A log entry has a time that is a whole number');
  if ((e.act === 'session-load' || e.act === 'search') !== (e.loaded !== null)) throw new BrainError('invalid', 'Only a session-load or search entry lists the memories loaded or returned, and it always does');
  if (e.loaded !== null && (e.loaded.length > LOG_LOADED_MAX || e.loaded.some((id) => typeof id !== 'string' || id === ''))) throw new BrainError('invalid', `A session-load or search entry lists at most ${LOG_LOADED_MAX} memory ids`);
  if (e.query !== undefined && (e.act !== 'search' || e.ownerId !== null)) throw new BrainError('invalid', 'Only a search of a project that no person owns has the words that were searched for');
  if (e.clearReason !== undefined && e.act !== 'unflag') throw new BrainError('invalid', 'Only the clearing of a flag has the reason it was cleared');
  return {
    t: e.t, act: e.act, memory_id: e.memoryId, owner_id: e.ownerId, project_id: e.projectId, person_id: e.personId, agent_id: e.agentId, agent_name: e.agentName === null ? null : e.agentName.slice(0, LOG_NAME_MAX),
    session_id: e.sessionId, loaded: e.loaded === null ? null : JSON.stringify(e.loaded), query_text: e.query === undefined ? null : e.query.slice(0, LOG_QUERY_MAX),
    memory_name: e.memoryName ? e.memoryName.slice(0, LOG_NAME_MAX) : null, request_id: e.requestId ?? null,
    detail_json: detailOf(e),
  };
}

const edgeOf = (e: DbEdge): BrainEdge => ({ id: e.id, kind: e.kind as BrainEdge['kind'], fromId: e.from_id, toId: e.to_id, createdAt: e.created_at, createdBy: e.created_by });

export function brainStoreOver(db: BrainDb): BrainStore {
  const notFound = (): BrainError => new BrainError('not-found', 'No such memory');

  const listeners = new Set<(ids: string[]) => void | Promise<void>>();
  /** Tells the listeners which memories a committed write changed. A listener that fails does not fail the write, which is done: it owns its own failure. */
  async function changed(ids: string[]): Promise<void> {
    for (const listener of [...listeners]) {
      try {
        await listener(ids);
      } catch {
        // The index's own handler records an error and checks itself again; the store has nothing to add and must not undo a write that committed.
      }
    }
  }

  const weightListeners = new Set<(c: WeightChange) => void | Promise<void>>();
  /** Tells the weight listeners a committed write set these memories' weights, or changed the settings. Like `changed`, a listener that fails does not fail the write. */
  async function weightChanged(c: WeightChange): Promise<void> {
    for (const listener of [...weightListeners]) {
      try {
        await listener(c);
      } catch {
        // The index's own handler records an error and checks itself again.
      }
    }
  }

  const weightStateRow = async (): Promise<WeightState> => {
    const json = await db.weightSettingsRow();
    let saved: unknown = null;
    try {
      saved = json === undefined ? null : JSON.parse(json);
    } catch {
      saved = null;
    }
    return weightStateOf(saved);
  };
  /** The limits the Admin saved (#1584), only the ones that were changed; a row that is missing, not JSON or holds a value out of range is taken as the defaults for that field. */
  const savedLimits = async (): Promise<Partial<BrainLimits>> => {
    const json = await db.brainLimitsRow();
    if (json === undefined) return {};
    try {
      const saved = JSON.parse(json) as Record<string, unknown>;
      const out: Partial<BrainLimits> = {};
      for (const k of Object.keys(BRAIN_LIMIT_RANGES) as (keyof BrainLimits)[]) if (brainLimitError(k, saved[k]) === null) out[k] = saved[k] as number;
      return out;
    } catch {
      return {};
    }
  };
  /** The limits a write is checked against: the defaults, over them the Admin's, over them what the caller passes. */
  const limitsFor = async (o?: Partial<BrainLimits>): Promise<BrainLimits> => limitsOf({ ...(await savedLimits()), ...o });
  /** A reason for a trash or a purge, checked: none, or one to `TRASH_REASON_MAX` characters. It is free text the route has already refused a secret in, never a memory's text. */
  const checkedTrashReason = (reason: string | undefined): string | undefined => {
    if (reason === undefined) return undefined;
    if (typeof reason !== 'string' || reason.length === 0 || reason.length > TRASH_REASON_MAX) throw new BrainError('invalid', `A reason is 1 to ${TRASH_REASON_MAX} characters`);
    return reason;
  };
  const storedOf = (r: DbWeight): StoredWeight => ({ use: Number(r.weight_use), vote: Number(r.weight_vote), at: Number(r.weight_at) });
  const voteRowOf = (v: DbVote): DbVote => ({ ...v, person_id: Number(v.person_id), amount: Number(v.amount), t: Number(v.t) });

  /** The weights of these rows, as the index holds them: a half-life change still being applied is taken in, so the index fades from the moment of the change under the new half-life. */
  async function weightsFor(rows: { id: string }[]): Promise<Map<string, StoredWeight>> {
    if (rows.length === 0) return new Map();
    const state = await weightStateRow();
    return new Map((await db.weightRows(rows.map((r) => r.id))).map((w) => [w.id, settledWeight(storedOf(w), state)]));
  }

  /** The text of these rows' current versions, in the order of the rows. A row that is not active or flagged is left out. */
  async function textOf(rows: DbMemory[]): Promise<{ row: DbMemory; version: DbVersion; tags: string[]; resources: DbResource[] }[]> {
    const live = rows.filter((r) => (r.state === 'active' || r.state === 'flagged') && r.version_id !== null);
    if (live.length === 0) return [];
    const versionIds = live.map((r) => r.version_id!);
    const [versions, tags, resources] = await Promise.all([db.versionsByIds(versionIds), db.tagsOfVersions(versionIds), db.resourcesOfVersions(versionIds)]);
    const byVersion = new Map(versions.map((v) => [v.id, v]));
    const tagsOf = new Map<string, string[]>();
    for (const t of tags) tagsOf.set(t.version_id, [...(tagsOf.get(t.version_id) ?? []), t.tag]);
    const resourcesOf = new Map<string, DbResource[]>();
    for (const r of resources) resourcesOf.set(r.version_id, [...(resourcesOf.get(r.version_id) ?? []), r]);
    return live.flatMap((row) => {
      const version = byVersion.get(row.version_id!);
      return version ? [{ row, version, tags: (tagsOf.get(version.id) ?? []).sort(byCodeUnit), resources: resourcesOf.get(version.id) ?? [] }] : [];
    });
  }

  async function indexedOf(rows: DbMemory[]): Promise<IndexedMemory[]> {
    const text = await textOf(rows);
    const refs = text.length === 0 ? [] : await db.referencesOfVersions(text.map((t) => t.version.id));
    const refsOf = new Map<string, DbReference[]>();
    for (const r of refs) refsOf.set(r.version_id, [...(refsOf.get(r.version_id) ?? []), r]);
    const weights = await weightsFor(text.map((t) => t.row));
    return text.map(({ row, version, tags, resources }) => ({
      weight: weights.get(row.id) ?? { use: 0, vote: 0, at: 0 },
      id: row.id, kind: row.kind as BrainKind, ownerId: row.owner_id, projectId: row.project_id, type: version.type as BrainType, state: row.state as 'active' | 'flagged', rev: row.rev, updatedAt: row.updated_at,
      name: version.name, description: version.description, body: version.body, tags,
      references: (refsOf.get(version.id) ?? []).map((r) => ({ kind: r.kind as BrainReferenceKind, value: r.value })),
      resources: resources.map((r) => ({ name: r.name, description: r.description, content: r.content })),
    }));
  }

  /** Where the page after one read by `seq` starts: null when the page was short, which ends the walk. */
  const nextOf = (rows: DbSeq[], limit: number): number | null => (rows.length >= limit ? rows[rows.length - 1]!.seq : null);
  /** A bound on a batch a caller asks for, so a query's placeholders and a page's text stay bounded. */
  const batchSize = (n: number, max: number, what: string): number => {
    if (!Number.isSafeInteger(n) || n < 1) throw new BrainError('invalid', `${what} is a whole number of at least 1`);
    return Math.min(n, max);
  };

  /** A version as the app reads it: its content with the tags, resources and references stored for it. */
  async function loadVersion(v: DbVersion): Promise<VersionRow> {
    const [tags, resources, refs] = await Promise.all([db.versionTags(v.id), db.versionResources(v.id), db.versionReferences(v.id)]);
    return {
      id: v.id, memoryId: v.memory_id, parentId: v.parent_id, parent2Id: v.parent2_id, authorKind: v.author_kind as BrainActorKind, authorId: v.author_id, authorName: v.author_name,
      askedBy: v.asked_by, approvedBy: v.approved_by, t: v.t, hash: v.hash,
      content: { type: v.type as BrainType, name: v.name, description: v.description, body: v.body, tags, resources: resources.map((r) => ({ id: r.id, name: r.name, description: r.description, content: r.content })) },
      references: refs.map((r) => ({ kind: r.kind as BrainReferenceKind, value: r.value })),
    };
  }

  async function viewOf(r: DbMemory): Promise<MemoryView> {
    const v = r.version_id === null ? undefined : await db.versionRow(r.version_id);
    return { ...memoryRow(r), current: v ? await loadVersion(v) : null };
  }

  /** Stores a version with its tags, resources and references, the references derived from its text. */
  async function insertVersion(v: DbVersion, content: BrainContent): Promise<void> {
    await db.insertVersionRow(v);
    for (const tag of [...content.tags].sort(byCodeUnit)) await db.insertTagRow(v.id, tag);
    for (const [pos, r] of content.resources.entries()) await db.insertResourceRow({ version_id: v.id, id: r.id, name: r.name, description: r.description, content: r.content, pos });
    for (const [pos, r] of referencesOf(content).entries()) await db.insertReferenceRow({ version_id: v.id, pos, kind: r.kind, value: r.value });
  }

  /** Writes a change of the memory: a random id, the change counter, and the time. The caller is inside the transaction that makes the change. */
  async function change(row: DbMemory, kind: string, now: number): Promise<void> {
    const id = randomId();
    row.rev += 1;
    row.last_change = id;
    row.updated_at = now;
    await db.insertChangeRow({ id, memory_id: row.id, t: now, kind, rev: row.rev });
    await db.updateMemoryRow(row);
  }

  /**
   * Removes the versions a memory no longer keeps: it keeps the current one, the newest 20 and every one of the last 30 days, up to the cap, and the rest go with their text.
   * A version a live mirror names as its base is kept as well, and the version cap does not remove it: the mirror wins until it expires (SPEC 13.9). So is the local side of an open conflict (#1408).
   * Resolves with how many it removed.
   */
  async function trimVersions(memoryId: string, currentId: string | null, now: number, limits: BrainLimits): Promise<number> {
    const all = await db.versionTimes(memoryId);
    const cutoff = now - VERSION_KEEP_DAYS * DAY_MS;
    let kept = all.filter((v, i) => v.id === currentId || i < VERSIONS_KEEP_RECENT || v.t >= cutoff);
    if (kept.length > limits.versionsPerMemory) {
      const current = kept.filter((v) => v.id === currentId);
      kept = [...current, ...kept.filter((v) => v.id !== currentId).slice(0, Math.max(0, limits.versionsPerMemory - current.length))];
    }
    const keep = new Set(kept.map((v) => v.id));
    for (const id of await db.mirrorBaseIds(memoryId, now - limits.tombstoneDays * DAY_MS)) keep.add(id);
    for (const c of await db.conflictRowsOf(memoryId)) if (c.resolved_at === null) keep.add(c.side_version);
    const drop = all.filter((v) => !keep.has(v.id)).map((v) => v.id);
    if (drop.length > 0) await db.deleteVersionRows(drop);
    return drop.length;
  }

  /** Makes a memory a tombstone in the step that removes its text, every old version, the proposed text of its requests and its edges. */
  async function tombstone(row: DbMemory, reason: BrainDeleteReason, by: BrainActor | null, now: number, typed?: string): Promise<{ versions: number; requests: number }> {
    // Whatever the retention, no version goes while a mirror or an upload still holds its text: every version of the memory goes, a mirror base and a conflict's local side included, and so does any
    // upload of a first or paused sync that names the memory or holds a text with the hash of one of its versions (#1408). A mirror row keeps only a version id, so the next sync of that mirror deletes its file.
    const hashes = await db.versionHashes(row.id);
    for (let i = 0; i === 0 || i < hashes.length; i += 100) await db.deleteUploadItemsHolding(row.id, hashes.slice(i, i + 100));
    await db.deleteEmptyUploads();
    await db.deleteConflictsOf(row.id);
    const versions = await db.deleteVersionsOf(row.id);
    const requests = await db.blankRequestsOf(row.id);
    // The review log holds no copy of the memory's text either (SPEC 13.9).
    await db.blankProposalsOf(row.id);
    // So does an offer of it (SPEC 13.9, #1405): a purged memory cannot be read or accepted through any offer.
    await db.blankOffersOf(row.id);
    await db.deleteEdgesOf(row.id);
    // The memory's weight, votes, vote events, daily counts and marks go with its text, whatever the retention (SPEC 13.4: the history is purged with the memory).
    await db.purgeWeightOf(row.id);
    // Who flagged it is purged with the memory, like who voted, and so are the notices that name it.
    await db.deleteFlagRows(row.id);
    await db.deleteNoticesOf(row.id);
    // The log keeps the name of a deleted memory (#1680), except when every copy must go: an exposed secret may be in the name, and a person's own memories go with them.
    if (reason === 'secret' || reason === 'person') await blankLog(row.id);
    row.state = 'deleted';
    row.version_id = null;
    row.deleted_at = now;
    row.deleted_by = by ? actorRef(by) : null;
    row.deleted_by_name = by ? by.name : null;
    row.delete_reason = reason;
    // The Admin's typed reason (#1584) is kept beside the store's code, which is what the rest of the server reads; a tombstone with no typed reason keeps the one its trash had only when the person who trashed it typed it
    // (`trashed_by` is `person:<id>` and nothing more). An agent's, a review's and a requester's words hold what their work held, and a tombstone holds no such free text (SPEC 13.2, #1697): an Admin opens one with no
    // notice to anybody. Only an Admin's delete gives a person's trash a reason.
    if (typed !== undefined) row.trash_reason = typed;
    else if (!/^person:[^:]+$/.test(row.trashed_by ?? '')) row.trash_reason = null;
    // A tombstone keeps only what 13.2 lists, so who last checked the text goes with the text.
    row.checked_at = null;
    row.checked_by = null;
    row.checked_by_name = null;
    row.pinned_at = null;
    await change(row, 'purge', now);
    return { versions, requests };
  }

  /** Removes the names a memory's entries, and the entries of its requests, hold (#1680). */
  async function blankLog(memoryId: string): Promise<void> {
    const requests = await db.logRequestIdsOf(memoryId);
    for (let i = 0; i < requests.length; i += 100) await db.blankLogOfRequests(requests.slice(i, i + 100));
    await db.blankLogOf(memoryId);
  }

  /** Writes rows of the log, in the transaction that is open. An entry noted before its memory was purged and written after holds no name, like the ones the purge blanked. */
  async function insertLog(rows: Omit<DbLog, 'seq'>[]): Promise<void> {
    const blanked = new Map<string, boolean>();
    for (const row of rows) {
      const id = row.memory_id;
      if (id !== null && (row.memory_name !== null || row.detail_json !== null)) {
        if (!blanked.has(id)) {
          const m = await db.memoryRow(id);
          blanked.set(id, m?.state === 'deleted' && (m.delete_reason === 'secret' || m.delete_reason === 'person'));
        }
        if (blanked.get(id)) Object.assign(row, { memory_name: null, detail_json: null });
      }
      await db.insertLogRow(row);
    }
  }

  /** Makes each of these memories a tombstone, in one transaction. `due` is asked of each row inside it, for a list that was read before it and may be out of date. */
  const tombstoneAll = async (ids: string[], reason: BrainDeleteReason, now: number, due: (row: DbMemory) => boolean = () => true): Promise<number> => {
    const n = await db.tx(async () => {
      let n = 0;
      for (const id of ids) {
        const row = await db.memoryRow(id);
        if (row && row.state !== 'deleted' && due(row)) {
          await tombstone(row, reason, null, now);
          n++;
        }
      }
      return n;
    });
    await changed(ids);
    await weightChanged({ ids });
    return n;
  };

  /** The row of a memory that is not a tombstone, or `not-found`. */
  async function livingRow(id: string): Promise<DbMemory> {
    const row = await db.memoryRow(id);
    if (!row || row.state === 'deleted') throw notFound();
    return row;
  }

  const pinnedError = (): BrainError => new BrainError('pinned', 'A chat pin holds this memory: unpin the message first');
  /** Records where a memory made from a pin came from, and that the pin holds it (#1515). */
  const checkChatSource = (c: ChatSource): void => {
    const key = (v: unknown): boolean => typeof v === 'string' && v !== '' && v.length <= 255;
    if (!key(c.messageId) || !key(c.thread) || (c.shareThread != null && !key(c.shareThread))) throw new BrainError('invalid', 'A chat source is a message and its thread, each of 1 to 255 characters');
    checkTime(c.at);
  };
  const setChatSource = (row: DbMemory, c: ChatSource): void => {
    checkChatSource(c);
    const share = c.shareThread ?? null;
    if (share !== null && row.kind !== 'personal') throw new BrainError('invalid', 'Only a personal memory is shared with a Direct Message');
    row.source_message = c.messageId;
    row.source_thread = c.thread;
    row.source_at = c.at;
    row.source_removed_at = null;
    row.pin_message = c.messageId;
    row.share_thread = share;
  };
  /** The memory as the pin store keeps it: what changes when a pin attaches, goes or is released is no change of the memory (no version, change id or `updatedAt`), only what the index and the readers see. */
  async function pinChange(id: string, edit: (row: DbMemory) => boolean, o: { trashed?: boolean } = {}): Promise<MemoryRow> {
    const out = await db.tx(async () => {
      const row = await livingRow(id);
      if (row.state === 'trashed' && !o.trashed) throw notFound();
      const did = edit(row);
      if (did) await db.updateMemoryRow(row);
      return { row: memoryRow(row), did };
    });
    // Who reads it may have changed (a share began or ended), so the index is told.
    if (out.did) await changed([id]);
    return out.row;
  }

  const checkGlobal = (kind: string, projectId: number | null, type: BrainType): void => {
    if (kind === 'personal' && projectId === null && !GLOBAL_TYPES.includes(type)) throw new BrainError('invalid', 'A Global memory is of type user or feedback');
  };

  /** One page of the log of a filter, newest first. */
  async function logPage(f: DbLogFilter, page?: Partial<PageIn>): Promise<Paged<LogEntry>> {
    const { page: n, pageSize } = pageIn(page ?? {});
    const total = await db.countLogRows(f);
    const rows = await db.logRows(f, pageSize, (n - 1) * pageSize);
    return { total, page: n, pageSize, rows: rows.map(logEntryOf) };
  }

  /** Runs `work` for up to `maxBatches` batches of the ids `select` gives, each batch its own transaction so the queue is released between them. Resolves with the total and whether it stopped early. */
  async function batches(select: (limit: number) => Promise<string[]>, work: (ids: string[]) => Promise<number>, o: { batch: number; maxBatches: number }): Promise<{ n: number; more: boolean }> {
    let n = 0;
    for (let i = 0; i < o.maxBatches; i++) {
      const ids = await select(o.batch);
      if (ids.length === 0) return { n, more: false };
      n += await work(ids);
      if (ids.length < o.batch) return { n, more: false };
    }
    return { n, more: true };
  }

  /** Settings changes one after another, so that the half-life of one is applied to the weights before the next is read. */
  let settingsQueue: Promise<unknown> = Promise.resolve();
  const serialSettings = <T>(work: () => Promise<T>): Promise<T> => {
    const run = settingsQueue.then(work, work);
    settingsQueue = run.catch(() => undefined);
    return run;
  };

  /**
   * Applies a change of the half-life that is still being applied: every stored weight and vote last faded before the moment of the change is faded to it under the old half-life, a batch at a time (SPEC 13.9),
   * each batch its own transaction, and the memories of each are told to the index. When none is left the change is done and its mark is removed. Resolves with how many it faded and whether a limit stopped it.
   */
  async function finishFade(batch: number, maxBatches: number): Promise<{ n: number; more: boolean }> {
    let n = 0;
    for (let i = 0; i < maxBatches; i++) {
      const state = await weightStateRow();
      if (!state.fade) return { n, more: false };
      const until = state.fade.until;
      const ids = await db.staleWeightIds(until, batch);
      const votes = (await db.staleVoteRows(until, batch)).map(voteRowOf);
      if (ids.length === 0 && votes.length === 0) {
        await db.tx(async () => {
          const now = await weightStateRow();
          if (now.fade?.until === until) await db.saveWeightSettingsRow(JSON.stringify({ ...settingsOf(now), fade: null }));
        });
        return { n, more: false };
      }
      await db.tx(async () => {
        for (const w of await db.weightRows(ids)) {
          const settled = settledWeight(storedOf(w), state);
          await db.setWeightRow(w.id, settled.use, settled.vote, settled.at);
        }
        for (const stale of votes) {
          // Read again inside the transaction: a vote changed or withdrawn since the batch was listed is not overwritten, and a withdrawn one does not come back.
          const v = await db.voteRow(stale.memory_id, stale.person_id);
          if (v && Number(v.t) < until) await db.upsertVoteRow({ ...voteRowOf(v), amount: fadeTo(Number(v.amount), Number(v.t), until, state), t: until });
        }
      });
      n += ids.length + votes.length;
      if (ids.length > 0) await weightChanged({ ids });
    }
    return { n, more: true };
  }

  /** The weight of a memory as stored, 0 for one with none. */
  const weightOfRow = async (id: string): Promise<StoredWeight> => {
    const r = (await db.weightRows([id]))[0];
    return r ? storedOf(r) : { use: 0, vote: 0, at: 0 };
  };
  /** A memory that is searched and read: active or flagged. A trashed memory is opened and voted on by no one. */
  async function readableRow(id: string): Promise<DbMemory> {
    const row = await livingRow(id);
    if (row.state !== 'active' && row.state !== 'flagged') throw notFound();
    return row;
  }

  /** Makes a memory and its first version, inside the transaction the caller holds. Resolves with the view, and the caller tells the index. */
  async function createIn(input: NewMemory, now: number, limits: BrainLimits): Promise<MemoryView> {
    const content = checkedContent(input.content, limits);
    const projectId = input.projectId ?? null;
    let ownerId: number | null = null;
    if (input.kind === 'personal') {
      if (input.ownerId === undefined) throw new BrainError('invalid', 'A personal memory has an owner');
      checkId(input.ownerId, 'An owner');
      ownerId = input.ownerId;
      if (projectId !== null) checkId(projectId, 'A project');
      checkGlobal('personal', projectId, content.type);
    } else {
      if (input.kind !== 'project' || input.ownerId !== undefined) throw new BrainError('invalid', 'A project memory has no owner');
      if (projectId === null) throw new BrainError('invalid', 'A project memory belongs to a project');
      checkId(projectId, 'A project');
    }
    const held = ownerId !== null ? await db.countMemoryRows({ kind: 'personal', owner_id: ownerId, states: LIVE }) : await db.countMemoryRows({ kind: 'project', project_id: projectId!, states: LIVE });
    if (ownerId !== null && held >= limits.perPerson) throw new BrainError('over-limit', `A person has at most ${limits.perPerson} memories`, 'perPerson');
    if (ownerId === null && held >= limits.perProject) throw new BrainError('over-limit', `A project has at most ${limits.perProject} memories`, 'perProject');
    const id = randomId();
    const versionId = randomId();
    const approved = input.approvedBy ? actorRef(input.approvedBy) : null;
    const row: DbMemory = {
      id, kind: input.kind, owner_id: ownerId, project_id: projectId, type: content.type, state: 'active', version_id: versionId, written_by: actorRef(input.author), written_by_name: input.author.name,
      approved_by: approved, approved_at: approved ? now : null, source_memory: input.source?.memoryId ?? null, source_version: input.source?.versionId ?? null, created_at: now, updated_at: now,
      last_used: null, trashed_at: null, trashed_by: null, trashed_by_name: null, trashed_from: null, deleted_at: null, deleted_by: null, deleted_by_name: null, delete_reason: null, rev: 0, last_change: '',
      versions_checked_at: now, checked_at: null, checked_by: null, checked_by_name: null, pinned_at: null, trash_reason: null,
      source_message: null, source_thread: null, source_at: null, source_removed_at: null, pin_message: null, share_thread: null,
      requested_by: input.author.kind === 'request' ? (input.asked ?? null) : null,
    };
    if (input.chat) setChatSource(row, input.chat);
    await db.insertMemoryRow(row);
    await insertVersion(versionOf(versionId, id, null, null, input.author, input.asked ?? null, approved, now, content), content);
    await change(row, 'create', now);
    return viewOf(row);
  }

  /** Saves a new version of the memory, inside the transaction the caller holds. */
  async function saveIn(id: string, input: SaveMemory, now: number, limits: BrainLimits): Promise<{ memory: MemoryView; changed: boolean }> {
    const row = await db.memoryRow(id);
    if (!row || row.state === 'deleted') throw notFound();
    if (row.state === 'trashed') throw new BrainError('invalid', 'A trashed memory is restored before it is changed');
    if (input.version !== row.version_id) throw new BrainError('version-mismatch', 'The memory has a newer version');
    const current = await loadVersion((await db.versionRow(row.version_id!))!);
    const content = checkedContent(input.content, limits, current.content);
    const hash = contentHash(content);
    if (hash === current.hash) return { memory: await viewOf(row), changed: false };
    checkGlobal(row.kind, row.project_id, content.type);
    if (input.mergedFrom !== undefined && (await db.versionRow(input.mergedFrom))?.memory_id !== id) throw new BrainError('invalid', 'A merge names a version of the same memory');
    const versionId = randomId();
    const approved = input.approvedBy ? actorRef(input.approvedBy) : null;
    await insertVersion(versionOf(versionId, id, current.id, input.mergedFrom ?? null, input.author, input.asked ?? null, approved, now, content), content);
    row.version_id = versionId;
    row.type = content.type;
    if (approved) {
      row.approved_by = approved;
      row.approved_at = now;
    }
    await change(row, 'save', now);
    await trimVersions(id, versionId, now, limits);
    return { memory: await viewOf(row), changed: true };
  }

  /** Moves a memory to the trash, inside the transaction the caller holds. `asked` says that the reason is a requester's and not the words of `by`, who approved it: `trashed_by` then ends `:request`, so a tombstone drops it. */
  async function trashIn(id: string, by: BrainActor, now: number, version: string | undefined, typed: string | undefined, asked = false): Promise<MemoryRow> {
    const row = await livingRow(id);
    // In the transaction that trashes, so a save between the check and the delete cannot slip by.
    if (version !== undefined && version !== row.version_id) throw new BrainError('version-mismatch', 'The memory has a newer version');
    if (row.state === 'trashed') return memoryRow(row);
    // A memory a chat pin holds stays until the pin goes (#1515, SPEC 13.2).
    if (row.pin_message !== null) throw pinnedError();
    row.trashed_from = row.state;
    row.state = 'trashed';
    row.trash_reason = typed ?? null;
    row.trashed_at = now;
    row.trashed_by = asked && typed !== undefined ? `${actorRef(by)}:request` : actorRef(by);
    row.trashed_by_name = by.name;
    await change(row, 'trash', now);
    return memoryRow(row);
  }

  /** Links two memories that are not tombstones, inside the transaction the caller holds. */
  async function edgeIn(e: { kind: string; fromId: string; toId: string; by: BrainActor }, now: number): Promise<{ edge: BrainEdge; made: boolean }> {
    if (!EDGE_KINDS.includes(e.kind) || e.fromId === e.toId) throw new BrainError('invalid', 'An edge is related or supersedes, between two memories');
    await livingRow(e.fromId);
    await livingRow(e.toId);
    const was = await db.edgeRow(e.kind, e.fromId, e.toId);
    if (was) return { edge: edgeOf(was), made: false };
    const row: DbEdge = { id: randomId(), kind: e.kind, from_id: e.fromId, to_id: e.toId, created_at: now, created_by: actorRef(e.by) };
    await db.insertEdgeRow(row);
    return { edge: edgeOf(row), made: true };
  }

  /** The reason a flag keeps: trimmed, and none for words that are only spaces. More than `FLAG_REASON_MAX` characters is refused (the route refuses it first, with its own words). */
  function flagReason(reason: string | undefined): string | null {
    const kept = reason === undefined ? '' : cleanText(reason).trim();
    if ([...kept].length > FLAG_REASON_MAX) throw new BrainError('invalid', `A flag's reason is at most ${FLAG_REASON_MAX} characters`);
    return kept === '' ? null : kept;
  }

  /** Flags a memory for a person, inside the transaction the caller holds: the same person again changes nothing. Resolves with whether the flag is new and how many people have flagged the memory now. */
  async function flagIn(row: DbMemory, personId: number, now: number, reason: string | null = null): Promise<{ added: boolean; flaggers: number }> {
    const added = await db.insertFlagRow(row.id, personId, now, reason);
    // The same person again adds no flag, but an explanation replaces a reason that is none or only an unsafe vote's word; a real earlier reason stands (#1586).
    if (!added && reason !== null) await db.replaceFlagReason(row.id, personId, reason);
    if (row.state === 'active') {
      row.state = 'flagged';
      await change(row, 'flag', now);
    }
    return { added, flaggers: Number(await db.flagCount(row.id)) };
  }

  /**
   * Takes back a person's flag inside the transaction the caller holds (#1675): the memory is active again when no one else flags it. With `onlyVoteMade`, only a flag that an unsafe vote made (its reason is none or the vote's word) goes,
   * and a flag the person made with words of their own stays. Resolves with whether a flag went.
   */
  async function dropFlagIn(row: DbMemory, personId: number, now: number, onlyVoteMade: boolean): Promise<boolean> {
    if (onlyVoteMade) {
      const own = (await db.flaggerRows(row.id)).find((f) => Number(f.person_id) === personId);
      if (!own || (own.reason !== null && own.reason !== 'unsafe')) return false;
    }
    if ((await db.deleteFlagRow(row.id, personId)) === 0) return false;
    if (row.state === 'flagged' && Number(await db.flagCount(row.id)) === 0) {
      row.state = 'active';
      await change(row, 'unflag', now);
    }
    return true;
  }

  /** Withdraws a person's vote inside the transaction the caller holds, taking back only what is left of it. Resolves with whether they had one, and with what an unsafe vote's flag did. */
  async function withdrawVoteIn(row: DbMemory, personId: number, now: number): Promise<{ withdrawn: boolean; flagWithdrawn: boolean; weight: number }> {
    const state = await weightStateRow();
    const w = await weightOfRow(row.id);
    const prev = await db.voteRow(row.id, personId);
    if (!prev) return { withdrawn: false, flagWithdrawn: false, weight: weightAt(w, now, state) };
    // What is left of the vote is taken back, and no more.
    const next = addToWeight(w, 'vote', 0, fadeTo(Number(prev.amount), Number(prev.t), now, state), now, state);
    await db.setWeightRow(row.id, next.use, next.vote, next.at);
    await db.deleteVoteRow(row.id, personId);
    await db.insertVoteEventRow({ vote_id: prev.vote_id, memory_id: row.id, event: 'withdrawn', reason: prev.reason, amount: Number(prev.amount), t: now });
    // The flag an unsafe vote made goes with it (#1675).
    const flagWithdrawn = prev.reason === 'unsafe' && (await dropFlagIn(row, personId, now, true));
    return { withdrawn: true, flagWithdrawn, weight: weightAt(next, now, state) };
  }

  /** Ids of the memories whose flaggers are at least `min`, all of them, a page at a time. */
  async function flaggedAtLeast(min: number): Promise<string[]> {
    const out: string[] = [];
    for (;;) {
      const page = await db.flaggedIds(min, out[out.length - 1] ?? '', 500);
      out.push(...page);
      if (page.length < 500) return out;
    }
  }

  /** The memories among these rows that members and their agents do not read: project memories flagged by as many people as `hideAt`. */
  async function hiddenAmong(rows: { id: string; kind: string }[], hideAt: number): Promise<Set<string>> {
    const ids = rows.filter((r) => r.kind === 'project').map((r) => r.id);
    if (ids.length === 0) return new Set();
    return new Set([...(await flaggersOf(ids))].filter(([, n]) => n >= hideAt).map(([id]) => id));
  }

  /** How many different people flagged each of these memories, one entry for each that has any. */
  async function flaggersOf(ids: string[]): Promise<Map<string, number>> {
    return ids.length === 0 ? new Map() : new Map((await db.flagCounts(ids)).map((c) => [c.memory_id, Number(c.n)]));
  }

  // Sync (#1408, SPEC 13.5): the mirrors, the rolling count of trashes, the uploads of a first or a paused sync, and conflicts.
  const chunks = <T>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
  const syncText = (what: string, s: unknown, max: number): string => {
    if (typeof s !== 'string' || s.length < 1 || s.length > max) throw new BrainError('invalid', `${what} is 1 to ${max} characters`);
    return s;
  };
  /** A folder of a reporter, checked: the lengths every database holds. */
  function checkedFolder(f: MirrorFolder): DbFolder {
    return { reporter_key: syncText('A reporter key', f.reporterKey, 383), harness: syncText('A harness', f.harness, SYNC_HARNESS_MAX), folder_id: syncText('A folder id', f.folderId, SYNC_FOLDER_MAX) };
  }
  const folderOfRow = (r: DbFolder): MirrorFolder => ({ reporterKey: r.reporter_key, harness: r.harness, folderId: r.folder_id });
  const syncFolderOf = (r: DbSyncFolder): SyncFolderRow => ({
    ...folderOfRow(r), personId: r.person_id, label: r.label, files: Number(r.files), present: r.present === 1, seenProjectId: r.seen_project_id === null ? null : Number(r.seen_project_id),
    projectId: r.project_id === null ? null : Number(r.project_id), includeGlobal: r.include_global === 1, pinnedOnly: r.pinned_only === 1, settingsAt: r.settings_at === null ? null : Number(r.settings_at),
    adoptFrom: r.adopt_from, first: firstOf(r.first_sync_json), seenAt: Number(r.seen_at),
  });
  const firstOf = (json: string | null): SyncFirst => ({ leftFiles: [], leftMemories: [], rewrite: [], asFile: [], applied: false, ...(json === null ? {} : (JSON.parse(json) as Partial<SyncFirst>)) });
  const uploadItemOf = (i: DbUploadItem) => ({
    pos: i.pos, name: i.name, memoryId: i.memory_id, hash: i.hash, scan: i.scan, approved: i.approved === 1, content: JSON.parse(i.content_json) as BrainContent,
    origin: i.origin_json === null ? null : (JSON.parse(i.origin_json) as SyncOrigin),
  });
  /** The memories a folder mirrors, each with its description (for the size of the index): the owner's own personal memories of the project and, when asked, their Global ones, and only the pinned when asked. */
  async function setOf(ownerId: number, projectId: number | null, includeGlobal: boolean, pinnedOnly: boolean): Promise<{ item: SyncSetItem; description: string }[]> {
    checkId(ownerId, 'A person');
    if (projectId !== null) checkId(projectId, 'A project');
    const out = new Map<string, { item: SyncSetItem; description: string }>();
    // The owner's own personal memories, a page at a time (a memory that changes between two pages is kept once); the project is kept here because a Global memory has none, which a filter of the query cannot say.
    for (let offset = 0; ; offset += SYNC_SET_PAGE) {
      const rows = await db.memoryRows({ kind: 'personal', owner_id: ownerId, states: ['active', 'flagged'] }, SYNC_SET_PAGE, offset);
      for (const r of rows) {
        const mine = (r.project_id === null ? includeGlobal : r.project_id === projectId) && (!pinnedOnly || r.pinned_at !== null);
        const v = mine && r.version_id !== null ? await db.versionRow(r.version_id) : undefined;
        if (v) out.set(r.id, { item: { memoryId: r.id, versionId: v.id, hash: v.hash, name: v.name, state: r.state as 'active' | 'flagged', projectId: r.project_id, pinned: r.pinned_at !== null }, description: v.description });
      }
      if (rows.length < SYNC_SET_PAGE) break;
    }
    return [...out.values()].sort((a, b) => byCodeUnit(a.item.memoryId, b.item.memoryId));
  }
  const conflictOf = (c: DbConflict): ConflictRow => ({
    ...folderOfRow(c), id: c.id, memoryId: c.memory_id, baseVersion: c.base_version, sideVersion: c.side_version, serverVersion: c.server_version, createdAt: c.created_at,
    resolvedAt: c.resolved_at, resolution: c.resolution as ConflictResolution | null, resolvedVersion: c.resolved_version,
  });
  /** The personal memory of this owner that is active or flagged, or a refusal: only a person's own memories are mirrored, and no sync changes a project memory. */
  async function ownMemoryRow(id: string, ownerId: number): Promise<DbMemory> {
    const row = await db.memoryRow(syncText('A memory id', id, 64));
    if (!row || (row.state !== 'active' && row.state !== 'flagged')) throw notFound();
    if (row.kind !== 'personal' || row.owner_id !== ownerId) throw new BrainError('invalid', "Only the owner's own personal memories are synced");
    return row;
  }
  /** A version of the memory, or a refusal. */
  async function versionOfMemory(versionId: string, memoryId: string): Promise<DbVersion> {
    const v = await db.versionRow(syncText('A version id', versionId, 64));
    if (!v || v.memory_id !== memoryId) throw new BrainError('invalid', 'A version of the memory is named');
    return v;
  }
  /** The mirrors of a folder with the state of each memory, as the plan of a sync reads them. */
  async function mirrorRowsOf(folder: MirrorFolder, now: number): Promise<MirrorRow[]> {
    const f = checkedFolder(folder);
    const limits = await limitsFor();
    const rows = await db.mirrorRows(f);
    const memories = new Map<string, DbMemory>();
    for (const part of chunks(rows.map((r) => r.memory_id), 200)) for (const m of await db.memoryRowsByIds(part)) memories.set(m.id, m);
    const wanted = new Set<string>();
    for (const r of rows) (wanted.add(r.base_version), memories.get(r.memory_id)?.version_id && wanted.add(memories.get(r.memory_id)!.version_id!));
    const hashes = new Map<string, string>();
    for (const part of chunks([...wanted], 200)) for (const v of await db.versionHashesByIds(part)) hashes.set(v.id, v.hash);
    const open = new Map((await db.openConflictRowsOfFolder(f)).map((c) => [c.memory_id, c.id]));
    return rows.map((r) => {
      const m = memories.get(r.memory_id);
      return {
        ...folderOfRow(r), memoryId: r.memory_id, baseVersion: r.base_version, syncedAt: r.synced_at, expired: r.synced_at < now - limits.tombstoneDays * DAY_MS,
        state: (m?.state as BrainState | undefined) ?? 'missing', currentVersion: m?.version_id ?? null, currentHash: (m?.version_id && hashes.get(m.version_id)) || null,
        baseHash: hashes.get(r.base_version) ?? null, conflictId: open.get(r.memory_id) ?? null,
      };
    });
  }

  return {
    async createMemory(input: NewMemory, now, o) {
      checkTime(now);
      const limits = await limitsFor(o);
      const view = await db.tx(() => createIn(input, now, limits));
      await changed([view.id]);
      return view;
    },

    async saveMemory(id, input: SaveMemory, now, o) {
      checkTime(now);
      const limits = await limitsFor(o);
      const saved = await db.tx(() => saveIn(id, input, now, limits));
      if (saved.changed) await changed([id]);
      return saved;
    },

    async memoryView(id) {
      const row = await db.memoryRow(id);
      return row ? viewOf(row) : undefined;
    },

    async memoryLabel(id, versionId) {
      const row = await db.memoryRow(id);
      if (!row) return { name: '', versionAt: null };
      const current = row.version_id ? await db.versionRow(row.version_id) : undefined;
      const asked = row.version_id === null || versionId === row.version_id ? current : await db.versionRow(versionId);
      // A tombstone has no version to date, and a version of another memory is not this one's.
      return { name: current?.name ?? '', versionAt: current && asked && asked.memory_id === id ? Number(asked.t) : null };
    },

    async listMemories(f: MemoryFilter, page?: Partial<PageIn>): Promise<Paged<MemoryRow>> {
      const { page: n, pageSize } = pageIn(page ?? {});
      const filter: DbFilter = { states: f.states && f.states.length > 0 ? f.states : [...LIVE] };
      if (f.kind !== undefined) filter.kind = f.kind;
      if (f.ownerId !== undefined) filter.owner_id = f.ownerId;
      if (f.projectId !== undefined) filter.project_id = f.projectId;
      const total = await db.countMemoryRows(filter);
      const rows = await db.memoryRows(filter, pageSize, (n - 1) * pageSize);
      return { total, page: n, pageSize, rows: rows.map(memoryRow) };
    },

    async listReadable(reader, q, page, weightOf) {
      const { page: n, pageSize } = pageIn(page ?? {});
      const states = q.states && q.states.length > 0 ? q.states : ['active', 'flagged'];
      if (q.project !== undefined && q.project !== null) checkId(q.project, 'A project');
      if (q.ids !== undefined && q.ids.length > SUMMARIES_MAX) throw new BrainError('invalid', `At most ${SUMMARIES_MAX} memories are asked for at once`);
      if (q.ids?.length === 0) return { total: 0, page: n, pageSize, rows: [] };
      const hideAt = (await limitsFor()).flagsToHide;
      // Recently deleted (#1672): a trashed memory is listed to its own person and, for a project's, to the project's maintainers only. A list of the trash alone is read through those two, so a member who does not maintain
      // the project, and a memory shared into a conversation, are not in it.
      const scope = scopeOf(reader, hideAt);
      if (states.every((s) => s === 'trashed')) (scope.member_of = scope.maintainer_of, scope.shared_threads = []);
      else if (states.includes('trashed') && q.kind !== 'personal') throw new BrainError('invalid', 'The trash is listed on its own, or for personal memories');
      const by: DbList = {
        scope,
        states,
        sort: q.sort === 'weight' ? 'changed' : q.sort,
        ...(q.kind === undefined ? {} : { kind: q.kind }),
        ...(q.project === undefined ? {} : { project_id: q.project }),
        ...(q.type === undefined ? {} : { type: q.type }),
        ...(q.tag === undefined ? {} : { tag: q.tag }),
        ...(q.ids === undefined ? {} : { ids: q.ids }),
      };
      const total = await db.countListRows(by);
      let rows: DbMemory[];
      if (q.sort === 'weight' && weightOf) {
        // The faded weight is the index's, never the database's, so this order is made here over the ids the database found: pinned first, then the heaviest.
        const all = await db.listRows(by, WEIGHT_SORT_MAX, 0);
        const w = new Map(all.map((r) => [r.id, weightOf(r.id)]));
        const order = all.map((r, i) => ({ r, i })).sort((a, b) => Number(b.r.pinned_at !== null) - Number(a.r.pinned_at !== null) || (b.r.pinned_at ?? 0) - (a.r.pinned_at ?? 0) || w.get(b.r.id)! - w.get(a.r.id)! || a.i - b.i);
        rows = order.slice((n - 1) * pageSize, n * pageSize).map((x) => x.r);
      } else {
        rows = await db.listRows(by, pageSize, (n - 1) * pageSize);
      }
      // A memory in the trash keeps its text, so the words are read for every row that has a current version.
      const versionIds = rows.flatMap((r) => (r.version_id === null ? [] : [r.version_id]));
      const [versions, tags] = versionIds.length === 0 ? [[], []] : await Promise.all([db.versionsByIds(versionIds), db.tagsOfVersions(versionIds)]);
      const byVersion = new Map(versions.map((v) => [v.id, v]));
      const tagsOf = new Map<string, string[]>();
      for (const t of tags) tagsOf.set(t.version_id, [...(tagsOf.get(t.version_id) ?? []), t.tag]);
      const flaggers = await flaggersOf(rows.map((r) => r.id));
      return {
        total, page: n, pageSize,
        rows: rows.map((r): ListedMemory => {
          const v = r.version_id === null ? undefined : byVersion.get(r.version_id);
          const count = flaggers.get(r.id) ?? 0;
          return { ...memoryRow(r), name: v?.name ?? '', description: v?.description ?? '', tags: (tagsOf.get(r.version_id ?? '') ?? []).sort(byCodeUnit), flaggers: count, hidden: r.kind === 'project' && count >= hideAt };
        }),
      };
    },

    async readableBodyChars(reader, projectId) {
      checkId(projectId, 'A project');
      const scope = scopeOf(reader, (await limitsFor()).flagsToHide);
      // Another person's memory shared into a conversation is theirs, and is never counted.
      scope.shared_threads = [];
      return db.sumListBodyChars({ scope, states: ['active', 'flagged'], sort: 'changed', project_id: projectId });
    },

    pinMemory: async (id, pinned, now) => {
      checkTime(now);
      return db.tx(async () => {
        const row = await readableRow(id);
        if (row.kind !== 'personal') throw new BrainError('invalid', 'Only a personal memory is pinned here');
        row.pinned_at = pinned ? (row.pinned_at ?? now) : null;
        // Not a change of the memory, like a check: no change id, no change counter and no new `updated_at`.
        await db.updateMemoryRow(row);
        return memoryRow(row);
      });
    },

    async memoryVersions(id) {
      return Promise.all((await db.versionRows(id)).map(loadVersion));
    },

    async versionNumber(memoryId, versionId) {
      if (versionId === undefined) return (await db.countVersionRows(memoryId)) || undefined;
      // `versionTimes` is newest first, so the number is counted from its end.
      const newestFirst = await db.versionTimes(memoryId);
      const at = newestFirst.findIndex((v) => v.id === versionId);
      return at < 0 ? undefined : newestFirst.length - at;
    },

    async memoryVersion(versionId) {
      const v = await db.versionRow(versionId);
      return v ? loadVersion(v) : undefined;
    },

    markChecked: async (id, by, now) => {
      checkTime(now);
      return db.tx(async () => {
        const row = await readableRow(id);
        row.checked_at = now;
        row.checked_by = actorRef(by);
        row.checked_by_name = by.name;
        // Not a change of the memory: no change id, no change counter and no new `updated_at`, so a check never reorders a list or a search.
        await db.updateMemoryRow(row);
        return memoryRow(row);
      });
    },

    trashMemory: async (id, by, now, version, reason) => {
      checkTime(now);
      const typed = checkedTrashReason(reason);
      const out = await db.tx(() => trashIn(id, by, now, version, typed));
      await changed([id]);
      return out;
    },

    attachPin: async (id, source, now) => {
      checkTime(now);
      checkChatSource(source);
      return pinChange(id, (row) => {
        if (row.pin_message !== null && row.pin_message !== source.messageId) throw pinnedError();
        if (row.pin_message !== null && row.source_thread === source.thread && row.share_thread === (source.shareThread ?? null)) return false;
        setChatSource(row, source);
        return true;
      });
    },

    unpinMemory: async (id, messageId, now) => {
      checkTime(now);
      return pinChange(id, (row) => {
        if (row.pin_message === null || row.pin_message !== messageId) return false;
        row.pin_message = null;
        row.share_thread = null;
        return true;
      }, { trashed: true });
    },

    releaseChatSource: async (id, now) => {
      checkTime(now);
      return pinChange(id, (row) => {
        if (row.source_removed_at !== null && row.pin_message === null && row.share_thread === null) return false;
        row.source_removed_at ??= now;
        row.pin_message = null;
        row.share_thread = null;
        return true;
      }, { trashed: true });
    },

    assignMemory: async (id, toPersonId, now) => {
      checkTime(now);
      checkId(toPersonId, 'A person');
      return pinChange(id, (row) => {
        if (row.kind !== 'personal' || row.pin_message === null) throw new BrainError('invalid', 'Only a personal memory a pin holds is given to another person');
        if (row.owner_id === toPersonId) return false;
        row.owner_id = toPersonId;
        // The sharing was the pinner's, with a conversation the new owner may not be in.
        row.share_thread = null;
        return true;
      }, { trashed: true });
    },

    restoreMemory: async (id, now, o) => {
      checkTime(now);
      const limits = await limitsFor(o);
      const out = await db.tx(async () => {
        const row = await livingRow(id);
        if (row.state !== 'trashed' || trashEndsAt(row.trashed_at!, limits) <= now) throw new BrainError('not-found', 'No such memory in the trash');
        row.state = row.trashed_from === 'flagged' ? 'flagged' : 'active';
        row.trash_reason = null;
        row.trashed_at = null;
        row.trashed_by = null;
        row.trashed_by_name = null;
        row.trashed_from = null;
        await change(row, 'restore', now);
        return memoryRow(row);
      });
      await changed([id]);
      return out;
    },

    flagMemory: async (id, flagged, now) => {
      checkTime(now);
      const out = await db.tx(async () => {
        const row = await livingRow(id);
        if (row.state === 'trashed') throw notFound();
        const state = flagged ? 'flagged' : 'active';
        // Clearing the mark clears who flagged it too, so a memory that was hidden is read again.
        if (!flagged) await db.deleteFlagRows(row.id);
        if (row.state !== state) {
          row.state = state;
          await change(row, flagged ? 'flag' : 'unflag', now);
        }
        return memoryRow(row);
      });
      await changed([id]);
      return out;
    },

    moveMemory: async (id, projectId, now) => {
      checkTime(now);
      if (projectId !== null) checkId(projectId, 'A project');
      const out = await db.tx(async () => {
        const row = await livingRow(id);
        if (row.kind !== 'personal') throw new BrainError('invalid', 'Only a personal memory changes its project');
        checkGlobal('personal', projectId, row.type as BrainType);
        if (row.project_id !== projectId) {
          row.project_id = projectId;
          await change(row, 'move', now);
        }
        return memoryRow(row);
      });
      await changed([id]);
      return out;
    },

    markUsed: async (id, at) => {
      checkTime(at);
      return db.setLastUsed(id, at);
    },

    purgeExposedSecret: async (id, by, now, reason) => {
      checkTime(now);
      const typed = checkedTrashReason(reason);
      const out = await db.tx(async () => {
        const row = await db.memoryRow(id);
        if (!row) throw notFound();
        // A tombstone has no text left, and a purge of one is the same answer. The log may still hold its name (#1680), which goes.
        if (row.state !== 'deleted') return tombstone(row, 'secret', by, now, typed);
        await blankLog(row.id);
        return { versions: 0, requests: 0 };
      });
      await changed([id]);
      await weightChanged({ ids: [id] });
      return out;
    },

    async purgePerson(personId, now, o) {
      checkTime(now);
      checkId(personId, 'A person');
      const { n } = await batches((limit) => db.personalIdsOf(personId, limit), (ids) => tombstoneAll(ids, 'person', now), { batch: o?.batch ?? 100, maxBatches: Number.MAX_SAFE_INTEGER });
      return n;
    },

    async sweepBrain(now, o?: SweepOptions): Promise<BrainSweep> {
      checkTime(now);
      const limits = await limitsFor(o?.limits);
      const size = { batch: Math.max(1, o?.batch ?? 100), maxBatches: Math.max(1, o?.maxBatches ?? 50) };
      // A change of the half-life that did not finish (the server stopped) goes on here.
      const faded = await finishFade(size.batch, size.maxBatches);
      const expiredBefore = now - limits.trashDays * DAY_MS;
      // Asked again as each row goes: one restored since the list was read stays.
      const stillExpired = (row: DbMemory): boolean => row.state === 'trashed' && Number(row.trashed_at) < expiredBefore;
      const trashed = await batches((n) => db.trashedIdsBefore(expiredBefore, n), (ids) => tombstoneAll(ids, 'expired', now, stillExpired), size);
      const ownerless = await batches((n) => db.orphanedPersonalIds(n), (ids) => tombstoneAll(ids, 'person', now), size);
      let logged = 0;
      const tombstones = await batches(
        (n) => db.tombstoneIdsBefore(now - limits.tombstoneDays * DAY_MS, n),
        (ids) =>
          db.tx(async () => {
            for (const id of ids) {
              await db.deleteRequestsOf(id);
              // The memory's log lasts as long as the memory and its tombstone (SPEC 13.13): it goes in the step that removes the tombstone.
              logged += await db.deleteLogOf(id);
              await db.deleteMemoryRow(id);
            }
            return ids.length;
          }),
        size,
      );
      // An entry that names no memory (a request to add) has no tombstone to go with, so its name and its request's words last as long as a tombstone is kept (#1680).
      await db.blankUnnamedLog(now - limits.tombstoneDays * DAY_MS);
      // A session's load names no one memory, so it lasts as long as a tombstone is kept, the longest any memory's record outlives it.
      const loads = await batches(
        async (n) => {
          // Each act is read in the order of its index and the oldest of both are kept, so no sort of the whole old set is needed.
          const before = now - limits.tombstoneDays * DAY_MS;
          const rows = (await Promise.all(['session-load', 'search'].map((act) => db.logSeqsBefore(act, before, n)))).flat();
          return rows.sort((a, c) => a.t - c.t || a.seq - c.seq).slice(0, n).map((r) => String(r.seq));
        },
        (ids) => db.tx(async () => (await db.deleteLogRows(ids.map(Number)), ids.length)),
        size,
      );
      // A mirror that has not synced for the tombstone retention expires and goes (SPEC 13.9), before the versions are checked, so the same sweep trims the base versions it named.
      const mirrors = await batches(
        async (n) => (await db.expiredMirrorRows(now - limits.tombstoneDays * DAY_MS, n)).map((m) => JSON.stringify(m)),
        (keys) => db.tx(async () => (await db.deleteMirrors(keys.map((k) => JSON.parse(k) as DbMirror)), keys.length)),
        size,
      );
      const versions = await batches(
        (n) => db.versionCheckIds(now - DAY_MS, n),
        (ids) =>
          db.tx(async () => {
            let dropped = 0;
            for (const id of ids) {
              const row = await db.memoryRow(id);
              if (!row) continue;
              dropped += await trimVersions(id, row.version_id, now, limits);
              row.versions_checked_at = now;
              await db.updateMemoryRow(row);
            }
            return dropped;
          }),
        size,
      );
      // A mark that a person's use of a memory was counted on a day lasts two days, which is longer than the day it keeps a second count out.
      const marks = await batches(async (n) => (await db.useMarkSeqsBefore(dayOf(now) - 1, n)).map(String), (ids) => db.tx(async () => (await db.deleteUseMarkRows(ids.map(Number)), ids.length)), size);
      const notices = await db.deleteNoticesBefore(now - PROJECT_NOTICE_SHOWN_MS);
      const requests = await batches((n) => db.decidedRequestIds(now - REQUEST_KEEP_DAYS * DAY_MS, n), (ids) => db.tx(async () => (await db.deleteRequestRows(ids), ids.length)), size);
      const queries = await batches((n) => db.queryIdsBefore(now - QUERY_KEEP_DAYS * DAY_MS, n), (ids) => db.tx(async () => (await db.deleteQueryRows(ids), ids.length)), size);
      const changes = await batches((n) => db.changeIdsBefore(now - limits.tombstoneDays * DAY_MS, n), (ids) => db.tx(async () => (await db.deleteChangeRows(ids), ids.length)), size);
      const conflicts = await batches((n) => db.resolvedConflictIdsBefore(now - CONFLICT_KEEP_DAYS * DAY_MS, n), (ids) => db.tx(async () => (await db.deleteConflictRows(ids), ids.length)), size);
      // An upload that nobody approved is purged after 7 days, and an approved one that the next plan did not take is too: no text of a file waits longer.
      const uploads = await batches((n) => db.uploadIdsBefore(now - SYNC_UPLOAD_KEEP_DAYS * DAY_MS, n), (ids) => db.tx(async () => (await db.deleteUploadRows(ids), ids.length)), size);
      const trashMarks = await db.deleteTrashMarksBefore(now - DAY_MS);
      return {
        trashed: trashed.n, ownerless: ownerless.n, tombstones: tombstones.n, versions: versions.n, requests: requests.n, notices, queries: queries.n, changes: changes.n, log: logged + loads.n, marks: marks.n, faded: faded.n,
        mirrors: mirrors.n, conflicts: conflicts.n, uploads: uploads.n, trashMarks,
        more: [faded, trashed, ownerless, tombstones, loads, versions, requests, marks, queries, changes, mirrors, conflicts, uploads].some((b) => b.more),
      };
    },

    projectMemoryCount: (projectId) => db.countMemoryRows({ project_id: projectId, states: LIVE }),

    async projectMemoryStates(projectId) {
      const [kept, flagged, trashed] = await Promise.all((([['active', 'flagged'], ['flagged'], ['trashed']]) as BrainState[][]).map((states) => db.countMemoryRows({ project_id: projectId, states })));
      return { kept: kept!, flagged: flagged!, trashed: trashed! };
    },

    projectRequestCount: (projectId) => db.countRequestList({ states: ['open'], project_id: projectId }),

    changeKnown: (id) => db.changeRow(id),

    latestChange: async () => (await db.latestChangeId()) ?? null,

    async syncSet(ownerId, projectId, includeGlobal, pinnedOnly = false) {
      return (await setOf(ownerId, projectId, includeGlobal, pinnedOnly)).map((x) => x.item);
    },

    async syncIndexSize(ownerId, projectId, includeGlobal) {
      const size: SyncIndexSize = { all: { files: 0, bytes: 0 }, pinned: { files: 0, bytes: 0 } };
      for (const { item, description } of await setOf(ownerId, projectId, includeGlobal, false)) {
        // One line of the index: `- [name](file.md) - description`, with the file's name as long as the name and the extension.
        const bytes = new TextEncoder().encode(`- [${item.name}](${item.name}.md) - ${description}\n`).length;
        size.all.files++;
        size.all.bytes += bytes;
        if (item.pinned) {
          size.pinned.files++;
          size.pinned.bytes += bytes;
        }
      }
      return size;
    },

    async memoryOfVersion(versionId) {
      return (await db.versionRow(versionId))?.memory_id;
    },

    async setMirrors(folder, entries, ownerId, now) {
      checkTime(now);
      checkId(ownerId, 'A person');
      const f = checkedFolder(folder);
      if (!Array.isArray(entries) || entries.length > SYNC_ENTRIES_MAX) throw new BrainError('invalid', `A call names at most ${SYNC_ENTRIES_MAX} mirrors`);
      // Every entry is checked before any is written, so a refused one changes nothing. The writes are then batches of upserts, each its own transaction, so that other reporters' writes get the one-at-a-time
      // gate between them (#1412): an upsert is idempotent, so a failure part way is a confirm the reporter sends again.
      for (const e of entries) {
        await ownMemoryRow(e.memoryId, ownerId);
        await versionOfMemory(e.baseVersion, e.memoryId);
      }
      for (const part of chunks(entries, 100)) {
        await db.tx(async () => {
          for (const e of part) await db.upsertMirrorRow({ ...f, memory_id: e.memoryId, base_version: e.baseVersion, synced_at: now });
        });
      }
      return entries.length;
    },

    async mirrorsOf(folder, now) {
      checkTime(now);
      return mirrorRowsOf(folder, now);
    },

    async removeMirrors(folder, memoryIds) {
      const f = checkedFolder(folder);
      let n = 0;
      for (const part of chunks(memoryIds, 200)) n += await db.deleteMirrorRows(f, part);
      return n;
    },

    async noteSyncTrash(reporterKey, memoryId, now) {
      checkTime(now);
      const key = syncText('A reporter key', reporterKey, 383);
      const id = syncText('A memory id', memoryId, 64);
      const since = now - DAY_MS;
      // A delete the reporter repeats, or that waits for the person's approval, is one: the mark keeps the time of the first within the window.
      await db.tx(async () => {
        const mark = await db.trashMarkRow(key, id);
        if (!mark || mark.t <= since) await db.upsertTrashMark({ reporter_key: key, memory_id: id, t: now });
      });
      return db.countTrashMarks(key, since);
    },

    async syncTrashes(reporterKey, now) {
      checkTime(now);
      return db.countTrashMarks(syncText('A reporter key', reporterKey, 383), now - DAY_MS);
    },

    async saveSyncUpload(input, now, limits) {
      checkTime(now);
      checkId(input.personId, 'A person');
      const f = checkedFolder(input);
      if (input.kind !== 'import' && input.kind !== 'pause') throw new BrainError('invalid', 'An upload is an import or a pause');
      if (!Array.isArray(input.items) || input.items.length > SYNC_ENTRIES_MAX) throw new BrainError('invalid', `An upload holds at most ${SYNC_ENTRIES_MAX} files`);
      const l = await limitsFor(limits);
      // Checking and hashing the files is CPU work, so the loop gives the event loop a turn now and then.
      const items = [];
      const rest = slicer();
      for (const [pos, i] of input.items.entries()) {
        const content = checkedContent(i.content, l, uploadStub(i.content));
        items.push({
          upload_id: '', pos, name: syncText('A file name', i.name, 300), memory_id: i.memoryId == null ? null : syncText('A memory id', i.memoryId, 64), hash: uploadHash(i.content, content),
          scan: i.scan == null ? null : syncText('A scan result', i.scan, 120), approved: 0, content_json: JSON.stringify(content), origin_json: i.origin == null ? null : JSON.stringify(i.origin),
        });
        await rest();
      }
      const id = randomId();
      // A long upload is stored in batches of files, each its own transaction, so that other reporters' writes get the one-at-a-time gate between them (#1412). The upload row goes first, so a batch that fails
      // removes the whole upload (its files go with it) and nothing half stored is left behind; a process that dies between batches leaves the files stored so far, which the 7-day sweep removes with the upload.
      // The row goes in the same transaction as the first batch: a row with no files yet would be taken for an empty upload and removed by a purge's sweep (deleteEmptyUploads) running between the batches.
      const parts = chunksByWeight(items, (i) => i.content_json.length);
      if (parts.length === 0) parts.push([]);
      let first = true;
      try {
        for (const part of parts) {
          const makeRow = first;
          first = false;
          await db.tx(async () => {
            if (makeRow) await db.insertUploadRow({ ...f, id, person_id: input.personId, kind: input.kind, created_at: now });
            for (const i of part) await db.insertUploadItemRow({ ...i, upload_id: id });
          });
          await turn();
        }
      } catch (err) {
        await db.deleteUploadRow(id).catch(() => undefined);
        throw err;
      }
      return { id, items: items.length };
    },

    async syncUpload(id) {
      const u = await db.uploadRow(id);
      if (!u) return undefined;
      const items = (await db.uploadItemRows(id)).map(uploadItemOf);
      return { ...folderOfRow(u), id: u.id, personId: u.person_id, kind: u.kind as 'import' | 'pause', createdAt: u.created_at, items };
    },

    async syncUploadsOf(personId) {
      checkId(personId, 'A person');
      const out: SyncUpload[] = [];
      for (const u of await db.uploadRowsOfPerson(personId)) {
        const items = (await db.uploadItemRows(u.id)).map(uploadItemOf);
        out.push({ ...folderOfRow(u), id: u.id, personId: u.person_id, kind: u.kind as 'import' | 'pause', createdAt: u.created_at, items });
      }
      return out;
    },

    async approveSyncUpload(id, positions) {
      const u = await db.uploadRow(id);
      if (!u) throw new BrainError('not-found', 'No such upload');
      const all = (await db.uploadItemRows(id)).map((i) => i.pos);
      const named = positions === 'all' ? all : positions.filter((p) => all.includes(p));
      return named.length === 0 ? 0 : db.approveUploadItems(id, named);
    },

    async editSyncUploadItem(id, pos, input, editor, now, limits) {
      checkTime(now);
      const l = await limitsFor(limits);
      // One transaction, so that a list cannot be settled between the check and the write.
      await db.tx(async () => {
        const row = (await db.uploadItemRows(id)).find((i) => i.pos === pos);
        if (!row) throw new BrainError('not-found', 'No such file in the upload');
        if (row.scan !== null || row.origin_json !== null && (JSON.parse(row.origin_json) as SyncOrigin).by !== 'edit') throw new BrainError('invalid', 'Only a file that is to be uploaded can be edited');
        const current = JSON.parse(row.content_json) as BrainContent;
        const content = checkedContent({ ...input, name: current.name, resources: current.resources }, l, current);
        await db.updateUploadItemContent(id, pos, JSON.stringify(content), JSON.stringify({ by: 'edit', name: cleanText(editor).slice(0, 255), at: now } satisfies SyncOrigin));
      });
    },

    deleteSyncUpload: (id) => db.deleteUploadRow(id),

    async settleSyncUpload(id) {
      return db.tx(async () => {
        const rows = await db.uploadItemRows(id);
        const waits = rows.filter((r) => r.approved === 1 && r.scan === null && r.origin_json !== null && ((o: SyncOrigin) => o.by === 'edit' && !o.sent)(JSON.parse(r.origin_json) as SyncOrigin));
        if (waits.length === 0) {
          await db.deleteUploadRow(id);
          return 0;
        }
        for (const r of rows) if (!waits.includes(r)) await db.deleteUploadItemRow(id, r.pos);
        for (const r of waits) await db.updateUploadItemContent(id, r.pos, r.content_json, JSON.stringify({ ...(JSON.parse(r.origin_json!) as SyncOrigin), kept: true }));
        return waits.length;
      });
    },

    async syncUploadEdit(personId, folder, hash) {
      checkId(personId, 'A person');
      const f = checkedFolder(folder);
      for (const u of (await db.uploadRowsOfPerson(personId)).reverse()) {
        if (u.reporter_key !== f.reporter_key || u.harness !== f.harness || u.folder_id !== f.folder_id) continue;
        const row = (await db.uploadItemRowsOfHash(u.id, hash)).find((i) => i.approved === 1 && i.origin_json !== null && (JSON.parse(i.origin_json) as SyncOrigin).by === 'edit');
        if (row) return { uploadId: u.id, item: uploadItemOf(row) };
      }
      return undefined;
    },

    async noteSyncUploadSent(id, pos) {
      await db.tx(async () => {
        const rows = await db.uploadItemRows(id);
        const row = rows.find((r) => r.pos === pos);
        const origin = row?.origin_json == null ? null : (JSON.parse(row.origin_json) as SyncOrigin);
        if (!row || origin?.by !== 'edit') return;
        // An edit held past its list's confirm has nothing left to do once it is sent, so it goes, with the list when it was the last.
        if (!origin.kept) await db.updateUploadItemContent(id, pos, row.content_json, JSON.stringify({ ...origin, sent: true }));
        else if (rows.length === 1) await db.deleteUploadRow(id);
        else await db.deleteUploadItemRow(id, pos);
      });
    },

    async noteFirstSync(folder, add) {
      const f = checkedFolder(folder);
      await db.tx(async () => {
        const have = await db.syncFolderRow(f);
        if (!have) throw new BrainError('not-found', 'No such folder');
        const was = firstOf(have.first_sync_json);
        const join = (a: string[], b: string[] = []): string[] => [...new Set([...a, ...b])].slice(-SYNC_ENTRIES_MAX);
        const asFile = [...new Map([...was.asFile, ...(add.asFile ?? [])].map((a) => [a.version, a])).values()].slice(-SYNC_ENTRIES_MAX);
        const next: SyncFirst = { leftFiles: join(was.leftFiles, add.leftFiles), leftMemories: join(was.leftMemories, add.leftMemories), rewrite: join(was.rewrite, add.rewrite), asFile, applied: add.applied ?? was.applied };
        await db.updateSyncFolderRow({ ...have, first_sync_json: JSON.stringify(next) });
      });
    },

    async openConflict(input, now, limits) {
      checkTime(now);
      checkId(input.ownerId, 'A person');
      const f = checkedFolder(input);
      const l = await limitsFor(limits);
      const out = await db.tx(async () => {
        const row = await ownMemoryRow(input.memoryId, input.ownerId);
        const baseRow = await versionOfMemory(input.baseVersion, row.id);
        if (input.baseVersion === row.version_id) throw new BrainError('invalid', 'A conflict is for a memory that has moved on from the base');
        const current = await loadVersion((await db.versionRow(row.version_id!))!);
        // The file was made from the base, so its resources are the base's, including one the server removed since, and the ones the side this folder has open gave to its new ones, which a reporter calls them by from then on.
        const open = await db.openConflictRow(f, row.id);
        const openSide = open ? await db.versionRow(open.side_version) : undefined;
        const known = [...current.content.resources];
        for (const r of [...(await loadVersion(baseRow)).content.resources, ...(openSide ? (await loadVersion(openSide)).content.resources : [])]) if (!known.some((x) => x.id === r.id)) known.push(r);
        const content = checkedContent(input.content, l, { ...current.content, resources: known });
        const hash = contentHash(content);
        if (hash === current.hash) throw new BrainError('invalid', "The local text is the server's: that converges and is no conflict");
        // The same text is the same file again, though the server made an id for each resource the file had none for.
        const noIds = (c: BrainContent): string => contentHash({ ...c, resources: c.resources.map((r) => ({ ...r, id: '' })) });
        if (open && openSide && noIds((await loadVersion(openSide)).content) === noIds(content)) return { conflict: open, made: false };
        // A file that changed again after its conflict was stored replaces that side: one conflict is open for a mirror, and the old side goes with its text.
        if (open) await db.deleteVersionRows([open.side_version]);
        const sideId = randomId();
        await insertVersion(versionOf(sideId, row.id, input.baseVersion, null, input.author, null, null, now, content), content);
        const conflict: DbConflict = {
          ...f, id: open?.id ?? randomId(), memory_id: row.id, base_version: input.baseVersion, side_version: sideId, server_version: row.version_id!, created_at: now, resolved_at: null, resolution: null, resolved_version: null,
        };
        await (open ? db.updateConflictRow(conflict) : db.insertConflictRow(conflict));
        return { conflict, made: true };
      });
      return { conflict: conflictOf(out.conflict), made: out.made };
    },

    async conflictsOf(memoryId) {
      return (await db.conflictRowsOf(memoryId)).map(conflictOf);
    },

    async openConflictsOf(ownerId) {
      checkId(ownerId, 'A person');
      const out: (ConflictRow & { name: string })[] = [];
      for (const c of await db.openConflictRowsOfOwner(ownerId)) out.push({ ...conflictOf(c), name: (await db.versionRow(c.server_version))?.name ?? '' });
      return out;
    },

    async noteSyncFolder(folder, personId, note, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const f = checkedFolder(folder);
      const label = cleanText(note.label).trim().slice(0, 255) || 'A memory folder';
      if (!Number.isSafeInteger(note.files) || note.files < 0) throw new BrainError('invalid', 'A file count is a whole number');
      if (note.projectId !== null) checkId(note.projectId, 'A project');
      const missing = [...new Set(note.missing)].filter((id) => id !== f.folder_id).slice(0, SYNC_ENTRIES_MAX).map((id) => syncText('A folder id', id, SYNC_FOLDER_MAX));
      const out = await db.tx(async () => {
        const have = await db.syncFolderRow(f);
        const mine = have !== undefined && have.person_id === personId;
        const base: DbSyncFolder = mine
          ? have
          : { ...f, person_id: personId, label, files: 0, present: 1, seen_project_id: null, project_id: null, include_global: 0, pinned_only: 0, settings_at: null, adopt_from: null, first_sync_json: null, seen_at: now };
        const next: DbSyncFolder = {
          ...base, label, files: note.files, present: note.present ? 1 : 0, seen_project_id: note.projectId, seen_at: now,
          adopt_from: note.adopted !== undefined && note.adopted === base.adopt_from ? null : base.adopt_from,
        };
        // A folder row another person had under this key is not theirs any more (the reporter belongs to someone else now).
        if (have && !mine) await db.deleteSyncFolderRow(f);
        await (mine ? db.updateSyncFolderRow(next) : db.insertSyncFolderRow(next));
        for (const id of missing) {
          const other = await db.syncFolderRow({ ...f, folder_id: id });
          if (other && other.person_id === personId && other.present === 1) await db.updateSyncFolderRow({ ...other, present: 0 });
        }
        return next;
      });
      return syncFolderOf(out);
    },

    async syncFoldersOf(personId) {
      checkId(personId, 'A person');
      return (await db.syncFolderRowsOfPerson(personId)).map(syncFolderOf);
    },

    async syncFolder(folder) {
      const r = await db.syncFolderRow(checkedFolder(folder));
      return r ? syncFolderOf(r) : undefined;
    },

    async setSyncFolder(personId, folder, change, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const f = checkedFolder(folder);
      if (change.projectId !== undefined && change.projectId !== null) checkId(change.projectId, 'A project');
      const out = await db.tx(async () => {
        const have = await db.syncFolderRow(f);
        if (!have || have.person_id !== personId) throw new BrainError('not-found', 'No such folder');
        const next: DbSyncFolder = {
          ...have,
          project_id: change.projectId === undefined ? have.project_id : change.projectId,
          include_global: change.includeGlobal === undefined ? have.include_global : change.includeGlobal ? 1 : 0,
          pinned_only: change.pinnedOnly === undefined ? have.pinned_only : change.pinnedOnly ? 1 : 0,
          settings_at: now,
        };
        await db.updateSyncFolderRow(next);
        return next;
      });
      return syncFolderOf(out);
    },

    async relinkSyncFolder(personId, reporterKey, harness, from, to, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const a = checkedFolder({ reporterKey, harness, folderId: from });
      const b = checkedFolder({ reporterKey, harness, folderId: to });
      if (a.folder_id === b.folder_id) throw new BrainError('invalid', 'A folder is re-linked to another folder');
      const out = await db.tx(async () => {
        const old = await db.syncFolderRow(a);
        const fresh = await db.syncFolderRow(b);
        if (!old || old.person_id !== personId || !fresh || fresh.person_id !== personId) throw new BrainError('not-found', 'No such folder');
        if ((await db.mirrorRows(b)).length > 0) throw new BrainError('invalid', 'That folder syncs already, so it cannot take over another');
        await db.moveFolderRows(a, b.folder_id);
        await db.deleteSyncFolderRow(a);
        const next: DbSyncFolder = {
          ...fresh, project_id: old.project_id, include_global: old.include_global, pinned_only: old.pinned_only, settings_at: old.settings_at, adopt_from: old.folder_id, first_sync_json: old.first_sync_json,
        };
        await db.updateSyncFolderRow(next);
        return next;
      });
      return syncFolderOf(out);
    },

    async noteMergeNotice(memoryId, versionId, now) {
      checkTime(now);
      const id = syncText('A memory id', memoryId, 64);
      const version = syncText('A version id', versionId, 64);
      await db.tx(async () => {
        const have = await db.mergeNoticeRow(id);
        await (have ? db.updateMergeNoticeRow({ memory_id: id, version_id: version, created_at: now }) : db.insertMergeNoticeRow({ memory_id: id, version_id: version, created_at: now }));
      });
    },

    async mergeNoticesOf(ownerId) {
      checkId(ownerId, 'A person');
      const out: MergeNotice[] = [];
      for (const n of await db.mergeNoticeRowsOfOwner(ownerId)) {
        // A notice is about the merged version: a memory that has moved on since carries none.
        const m = await db.memoryRow(n.memory_id);
        if (m && m.version_id === n.version_id) out.push({ memoryId: n.memory_id, versionId: n.version_id, createdAt: Number(n.created_at) });
      }
      return out;
    },

    async clearMergeNotice(ownerId, memoryId) {
      checkId(ownerId, 'A person');
      const m = await db.memoryRow(syncText('A memory id', memoryId, 64));
      if (!m || m.kind !== 'personal' || m.owner_id !== ownerId) throw notFound();
      return db.deleteMergeNoticeRow(m.id);
    },

    async askImport(personId, reporterKey, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const key = syncText('A reporter key', reporterKey, 383);
      await db.tx(async () => {
        const have = await db.importAskRow(key);
        await (have ? db.updateImportAskRow({ reporter_key: key, person_id: personId, asked_at: now }) : db.insertImportAskRow({ reporter_key: key, person_id: personId, asked_at: now }));
      });
      return { reporterKey: key, personId, askedAt: now };
    },

    async importAskOf(reporterKey) {
      const r = await db.importAskRow(syncText('A reporter key', reporterKey, 383));
      return r ? { reporterKey: r.reporter_key, personId: r.person_id, askedAt: Number(r.asked_at) } : undefined;
    },

    async importAsksOf(personId) {
      checkId(personId, 'A person');
      return (await db.importAskRowsOfPerson(personId)).map((r) => ({ reporterKey: r.reporter_key, personId: r.person_id, askedAt: Number(r.asked_at) }));
    },

    clearImportAsk: (reporterKey) => db.deleteImportAskRow(syncText('A reporter key', reporterKey, 383)),

    async resolveConflict(id, choice, by, now, limits) {
      checkTime(now);
      const l = await limitsFor(limits);
      const out = await db.tx(async () => {
        const c = await db.conflictRow(id);
        if (!c) throw new BrainError('not-found', 'No such conflict');
        if (c.resolved_at !== null) throw new BrainError('invalid', 'The conflict is resolved');
        const row = await db.memoryRow(c.memory_id);
        if (!row || row.state === 'deleted' || row.state === 'trashed') throw notFound();
        const sideRow = await db.versionRow(c.side_version);
        if (!sideRow) throw notFound();
        const current = await loadVersion((await db.versionRow(row.version_id!))!);
        const content = choice === 'server' ? current.content : choice === 'local' ? (await loadVersion(sideRow)).content : checkedContent(choice.content, l, current.content);
        checkGlobal(row.kind, row.project_id, content.type);
        // The choice makes a version whose parents are the server's current version and the stored local side, even when its text is the current one's: the history says the conflict was settled.
        const versionId = randomId();
        await insertVersion(versionOf(versionId, row.id, current.id, sideRow.id, by, null, null, now, content), content);
        row.version_id = versionId;
        row.type = content.type;
        await change(row, 'resolve', now);
        await trimVersions(row.id, versionId, now, l);
        const resolved: DbConflict = { ...c, resolved_at: now, resolution: choice === 'server' || choice === 'local' ? choice : 'merged', resolved_version: versionId };
        await db.updateConflictRow(resolved);
        // The conflicted mirror's base becomes the stored local side, so its next sync finds the file the same as its base and the server changed: a fast-forward. Without this the conflict would open at every sync.
        const mirror = await db.mirrorRow(c, c.memory_id);
        // A server restored to an earlier point has no mirror for it: it is made at the side, or the same file would open this conflict again at every sync.
        await db.upsertMirrorRow({ ...(mirror ?? { reporter_key: c.reporter_key, harness: c.harness, folder_id: c.folder_id, memory_id: c.memory_id, synced_at: now }), base_version: sideRow.id });
        return { conflict: resolved, row };
      });
      await changed([out.row.id]);
      return { conflict: conflictOf(out.conflict), memory: await viewOf(out.row) };
    },

    addEdge: async (e, now) => {
      checkTime(now);
      const { edge, made } = await db.tx(() => edgeIn(e, now));
      if (made) await changed([e.fromId, e.toId]);
      return edge;
    },

    removeEdge: async (id) => {
      const was = await db.edgeById(id);
      const removed = await db.deleteEdgeRow(id);
      if (removed && was) await changed([was.from_id, was.to_id]);
      return removed;
    },

    async edgesOf(memoryId) {
      return (await db.edgeRows(memoryId)).map(edgeOf);
    },

    async relatedCounts(memoryId) {
      const row = await db.memoryRow(memoryId);
      if (!row || row.state === 'deleted') return undefined;
      const [versions, edges, resources, references] = await Promise.all([
        db.versionRows(memoryId),
        db.edgeRows(memoryId),
        row.version_id === null ? [] : db.versionResources(row.version_id),
        row.version_id === null ? [] : db.versionReferences(row.version_id),
      ]);
      return { versions: versions.length, resources: resources.length, links: edges.length, references: references.length };
    },

    async openRequest(input: NewRequest, now, o) {
      checkTime(now);
      const limits = await limitsFor(o);
      if (!REQUEST_ACTIONS.includes(input.action)) throw new BrainError('invalid', 'A request is to add, update, remove or link');
      checkId(input.projectId, 'A project');
      checkId(input.requesterId, 'A person');
      if ((input.action === 'add') !== (input.memoryId === null)) throw new BrainError('invalid', 'A request to add names no memory, and any other names one');
      const requestReason = checkedRequestReason(input.requestReason);
      const agent = checkedAgent(input.agent);
      if (input.baseVersion !== undefined && (typeof input.baseVersion !== 'string' || input.baseVersion === '' || (input.memoryId === null && input.sourceMemory === undefined))) throw new BrainError('invalid', 'A version is named for a request about a memory or a copy');
      const link = input.action === 'link';
      if (link !== (input.targetMemory !== undefined) || link !== (input.linkKind !== undefined)) throw new BrainError('invalid', 'A request to link names the memory at its other end and the kind, and any other names neither');
      if (link && (!EDGE_KINDS.includes(input.linkKind!) || input.targetMemory === input.memoryId)) throw new BrainError('invalid', 'A link is related or supersedes, between two memories');
      if (input.sourceMemory !== undefined) {
        if (input.action !== 'add' || input.content) throw new BrainError('invalid', 'A copy of a personal memory is a request to add that brings no text of its own');
      } else if ((input.action === 'add' || input.action === 'update') && !input.content) throw new BrainError('invalid', 'A request to add or update proposes content');
      const reader = input.reader;
      if (reader && !reader.memberOf.includes(input.projectId)) throw notFound();
      return db.tx(async () => {
        // A memory is named only if it is one of this project's that is not in the trash, and, for a reader, not hidden from them.
        const projectRow = async (id: string): Promise<DbMemory> => {
          const row = await livingRow(id);
          if (row.kind !== 'project' || row.project_id !== input.projectId || row.state === 'trashed') throw notFound();
          if (reader && !(reader.maintainerOf ?? []).includes(input.projectId) && (await hiddenAmong([row], limits.flagsToHide)).has(row.id)) throw notFound();
          return row;
        };
        let base: string | null = null;
        let current: BrainContent | undefined;
        let memoryName: string | null = null;
        if (input.memoryId !== null) {
          const row = await projectRow(input.memoryId);
          base = row.version_id;
          if (input.baseVersion !== undefined && input.baseVersion !== base) throw new BrainError('version-mismatch', 'The memory has a newer version');
          current = (await loadVersion((await db.versionRow(row.version_id!))!)).content;
          memoryName = current.name;
        }
        if (input.targetMemory !== undefined) await projectRow(input.targetMemory);
        let proposed: BrainContentIn | undefined = input.content;
        if (input.sourceMemory !== undefined) {
          // A copy is of a memory of the requester's own that they may read; its text goes into the request and the memory stays as it is.
          const source = await db.memoryRow(input.sourceMemory);
          if (!source || source.kind !== 'personal' || source.owner_id !== input.requesterId || (source.state !== 'active' && source.state !== 'flagged')) throw notFound();
          base = source.version_id;
          if (input.baseVersion !== undefined && input.baseVersion !== base) throw new BrainError('version-mismatch', 'The memory has a newer version');
          const text = (await loadVersion((await db.versionRow(source.version_id!))!)).content;
          memoryName = text.name;
          proposed = { ...text, resources: text.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) };
        }
        const content = proposed ? checkedContent(proposed, limits, current) : null;
        if (input.memoryId === null) memoryName = content?.name ?? null;
        if ((await db.countOpenRequests(input.requesterId)) >= limits.openRequestsPerPerson) throw new BrainError('over-limit', `A person has at most ${limits.openRequestsPerPerson} open requests`, 'openRequestsPerPerson');
        const row: DbRequest = {
          id: randomId(), action: input.action, memory_id: input.memoryId, project_id: input.projectId, requester_id: input.requesterId, requester_name: input.requesterName, base_version: base,
          content_json: content ? JSON.stringify(content) : null, state: 'open', created_at: now, decided_at: null, decided_by: null,
          source_memory: input.sourceMemory ?? null, target_memory: input.targetMemory ?? null, link_kind: input.linkKind ?? null, outcome_seen_at: null, decision_reason: null, request_reason: requestReason,
          memory_name: memoryName, requested_by_agent: agent?.id ?? null, requested_by_agent_name: agent?.name ?? null, decided_by_agent: null, decided_by_agent_name: null,
        };
        await db.insertRequestRow(row);
        return requestOf(row);
      });
    },

    async requestsFor(memoryId) {
      return (await db.requestRows(memoryId)).map(requestOf);
    },

    async listRequests(q: RequestQuery, page, o) {
      if (q.projectId === undefined && q.requesterId === undefined) throw new BrainError('invalid', 'A list of requests is of a project, a person or both');
      if (q.projectId !== undefined) checkId(q.projectId, 'A project');
      if (q.requesterId !== undefined) checkId(q.requesterId, 'A person');
      const { page: n, pageSize } = pageIn(page ?? {});
      const f: DbRequestFilter = { states: q.states ?? [], ...(q.projectId === undefined ? {} : { project_id: q.projectId }), ...(q.requesterId === undefined ? {} : { requester_id: q.requesterId }) };
      const total = await db.countRequestList(f);
      const rows = (await db.requestList(f, pageSize, (n - 1) * pageSize)).map(requestOf);
      return { total, page: n, pageSize, rows: o?.withContent ? rows : rows.map(withoutText) };
    },

    async getRequest(id, o) {
      const row = await db.requestRow(id);
      return row ? (o?.withContent ? requestOf(row) : withoutText(requestOf(row))) : undefined;
    },

    decideRequest: async (id, outcome, by, now, o) => {
      checkTime(now);
      // A rejection has a reason and nothing else does, so a reason on an approval or a withdrawal is a mistake and not ignored.
      const reason = typeof o?.reason === 'string' ? o.reason.trim() : o?.reason;
      if (outcome === 'rejected' ? typeof reason !== 'string' || reason.length < DECISION_REASON_MIN || reason.length > DECISION_REASON_MAX : reason !== undefined) {
        throw new BrainError('invalid', outcome === 'rejected' ? `A rejection has a reason of ${DECISION_REASON_MIN} to ${DECISION_REASON_MAX} characters` : 'Only a rejection has a reason');
      }
      const limits = await limitsFor(o?.limits);
      const out = await db.tx(async (): Promise<{ request: BrainRequest; applied: MemoryView | null; edge: BrainEdge | null; touched: string[] }> => {
        const row = await db.requestRow(id);
        if (!row) throw new BrainError('not-found', 'No such request');
        if (row.state !== 'open') throw new BrainError('invalid', 'The request is decided already');
        let state: BrainRequestState = outcome;
        let applied: MemoryView | null = null;
        let edge: BrainEdge | null = null;
        const touched: string[] = [];
        if (outcome === 'approved') {
          // A request is applied only as it was made: its text is still there (a purge removes it), the memory it is about is active or flagged and at the version it was made from, and so is the other end of a link.
          const live = async (memoryId: string | null): Promise<DbMemory | undefined> => {
            const m = memoryId === null ? undefined : await db.memoryRow(memoryId);
            return m && (m.state === 'active' || m.state === 'flagged') ? m : undefined;
          };
          const memory = await live(row.memory_id);
          const fresh = row.action === 'add' || (memory !== undefined && memory.version_id === row.base_version);
          const target = row.action === 'link' ? await live(row.target_memory) : undefined;
          const ready = fresh && (row.action === 'remove' || row.action === 'link' || row.content_json !== null) && (row.action !== 'link' || target !== undefined);
          if (!ready) {
            state = 'stale';
          } else {
            const author: BrainActor = { kind: 'request', id: row.id, name: row.requester_name };
            const asked = `person:${row.requester_id}`;
            const proposed = row.content_json === null ? null : (JSON.parse(row.content_json) as BrainContent);
            if (row.action === 'add') {
              // The text a request holds carries ids for its resources, which belong to a version that exists already; a new memory gives its own.
              const input: BrainContentIn = { ...proposed!, resources: proposed!.resources.map((r) => ({ name: r.name, description: r.description, content: r.content })) };
              applied = await createIn({ kind: 'project', projectId: row.project_id, content: input, author, asked, approvedBy: by, ...(row.source_memory === null ? {} : { source: { memoryId: row.source_memory, versionId: row.base_version! } }) }, now, limits);
              touched.push(applied.id);
            } else if (row.action === 'update') {
              const saved = await saveIn(row.memory_id!, { version: row.base_version!, content: proposed!, author, asked, approvedBy: by }, now, limits);
              applied = saved.memory;
              if (saved.changed) touched.push(applied.id);
            } else if (row.action === 'remove') {
              // The requester's reason stays with the memory it trashes (#1697). One stored before it was cleaned is cleaned here.
              await trashIn(row.memory_id!, by, now, row.base_version!, cleanLine(row.request_reason ?? '') || undefined, true);
              applied = await viewOf((await db.memoryRow(row.memory_id!))!);
              touched.push(row.memory_id!);
            } else {
              const made = await edgeIn({ kind: row.link_kind!, fromId: row.memory_id!, toId: row.target_memory!, by }, now);
              edge = made.edge;
              if (made.made) touched.push(row.memory_id!, row.target_memory!);
            }
          }
        }
        row.state = state;
        row.decided_at = now;
        row.decided_by = actorRef(by);
        row.decision_reason = outcome === 'rejected' ? reason! : null;
        // An agent that decides is the one named, or the one that is the decider.
        const decider = outcome === 'withdrawn' ? null : (checkedAgent(o?.agent) ?? (by.kind === 'agent' ? checkedAgent({ id: by.id, name: by.name }) : null));
        row.decided_by_agent = decider?.id ?? null;
        row.decided_by_agent_name = decider?.name ?? null;
        row.content_json = null;
        await db.updateRequestRow(row);
        return { request: requestOf(row), applied, edge, touched };
      });
      if (out.touched.length > 0) await changed(out.touched);
      return { ...out.request, applied: out.applied, edge: out.edge } satisfies DecidedRequest;
    },

    markOutcomeSeen: async (requestId, personId, now) => {
      checkTime(now);
      checkId(personId, 'A person');
      return db.tx(async () => {
        const row = await db.requestRow(requestId);
        // Only the requester's own request that has ended in an outcome they are told of.
        if (!row || row.requester_id !== personId || !OUTCOME_STATES.includes(row.state)) throw new BrainError('not-found', 'No such request');
        if (row.outcome_seen_at === null) {
          row.outcome_seen_at = now;
          await db.updateRequestRow(row);
        }
        return withoutText(requestOf(row));
      });
    },

    async unseenOutcomes(personId, page) {
      checkId(personId, 'A person');
      const { page: n, pageSize } = pageIn(page ?? {});
      const total = await db.countUnseenOutcomes(personId);
      const rows = await db.unseenOutcomeRows(personId, pageSize, (n - 1) * pageSize);
      return { total, page: n, pageSize, rows: rows.map((r) => withoutText(requestOf(r))) };
    },

    async actProject(act: ProjectAct, by: BrainActor, now, o) {
      checkTime(now);
      const limits = await limitsFor(o);
      // A maintainer's act is on a project memory that is not a tombstone; an act on a personal memory, or on one of another project than its other end, is on one that is not there.
      const projectRow = async (id: string, projectId?: number): Promise<DbMemory> => {
        const row = await livingRow(id);
        if (row.kind !== 'project' || (projectId !== undefined && row.project_id !== projectId)) throw notFound();
        return row;
      };
      const out = await db.tx(async () => {
        let memory: MemoryView | null = null;
        let edge: BrainEdge | null = null;
        const touched: string[] = [];
        if (act.action === 'add') {
          checkId(act.projectId, 'A project');
          memory = await createIn({ kind: 'project', projectId: act.projectId, content: act.content, author: by, ...(act.source ? { source: act.source } : {}) }, now, limits);
          touched.push(memory.id);
        } else if (act.action === 'update') {
          const row = await projectRow(act.memoryId);
          const saved = await saveIn(row.id, { version: act.version, content: act.content, author: by }, now, limits);
          memory = saved.memory;
          if (saved.changed) touched.push(row.id);
        } else if (act.action === 'remove') {
          const row = await projectRow(act.memoryId);
          await trashIn(row.id, by, now, act.version, checkedTrashReason(act.reason));
          memory = await viewOf((await db.memoryRow(row.id))!);
          touched.push(row.id);
        } else {
          if (act.memoryId === act.targetMemory) throw new BrainError('invalid', 'An edge is related or supersedes, between two memories');
          const from = await projectRow(act.memoryId);
          await projectRow(act.targetMemory, from.project_id!);
          const made = await edgeIn({ kind: act.linkKind, fromId: from.id, toId: act.targetMemory, by }, now);
          edge = made.edge;
          if (made.made) touched.push(from.id, act.targetMemory);
        }
        return { memory, edge, touched };
      });
      if (out.touched.length > 0) await changed(out.touched);
      return { memory: out.memory, edge: out.edge, changed: out.touched.length > 0 };
    },

    async flag(memoryId, personId, now, o, reason): Promise<FlagResult> {
      checkTime(now);
      checkId(personId, 'A person');
      const kept = flagReason(reason);
      const limits = await limitsFor(o);
      const out = await db.tx(async () => {
        const row = await readableRow(memoryId);
        const { added, flaggers } = await flagIn(row, personId, now, kept);
        const hidden = row.kind === 'project' && flaggers >= limits.flagsToHide;
        return { memory: memoryRow(row), flaggers, added, hidden, becameHidden: hidden && added && flaggers - 1 < limits.flagsToHide };
      });
      // The index drops a memory that this flag hid, and reads one that is only flagged again, whether or not its state changed.
      await changed([memoryId]);
      return out;
    },

    async clearFlags(memoryId, now) {
      checkTime(now);
      const out = await db.tx(async () => {
        const row = await readableRow(memoryId);
        // What an unsafe vote took is given back with its flag (#1675); the votes of other reasons stay.
        let gave = false;
        for (const f of await db.flaggerRows(row.id)) if ((await db.voteRow(row.id, Number(f.person_id)))?.reason === 'unsafe') gave = (await withdrawVoteIn(row, Number(f.person_id), now)).withdrawn || gave;
        await db.deleteFlagRows(row.id);
        if (row.state === 'flagged') {
          row.state = 'active';
          await change(row, 'unflag', now);
        }
        return { row: memoryRow(row), gave };
      });
      if (out.gave) await weightChanged({ ids: [memoryId] });
      await changed([memoryId]);
      return out.row;
    },

    async unflag(memoryId, personId, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const out = await db.tx(async () => {
        const row = await readableRow(memoryId);
        const removed = await dropFlagIn(row, personId, now, false);
        // A flag that an unsafe vote made takes its vote back with it: the vote and its flag are one act.
        const voteWithdrawn = removed && (await db.voteRow(row.id, personId))?.reason === 'unsafe' && (await withdrawVoteIn(row, personId, now)).withdrawn;
        return { memory: memoryRow(row), removed, flaggers: Number(await db.flagCount(row.id)), voteWithdrawn };
      });
      if (out.voteWithdrawn) await weightChanged({ ids: [memoryId] });
      if (out.removed) await changed([memoryId]);
      return out;
    },

    async raiseProjectNotice(input: ProjectNoticeIn, now) {
      checkTime(now);
      const text = (v: unknown, what: string, min: number, max: number): string => {
        if (typeof v !== 'string' || v.length < min || v.length > max) throw new BrainError('invalid', `${what} is ${min === 0 ? 'at most' : `${min} to`} ${max} characters`);
        return v;
      };
      const optional = (v: string | null | undefined, what: string, max: number): string | null => (v == null ? null : text(v, what, 1, max));
      const kind = text(input.kind, 'A notice kind', 1, 40);
      if (input.severity !== 'info' && input.severity !== 'warning') throw new BrainError('invalid', 'A notice is info or warning');
      const head = text(input.head, 'A notice head', 1, 300);
      const rest = text(input.rest, 'A notice body', 0, 1000);
      const terminal = optional(input.terminal, 'The words for a terminal', 1000);
      const linkJson = optional(input.linkJson, 'A notice link', 2000);
      const key = optional(input.key, 'A notice key', 64);
      checkId(input.projectId, 'A project');
      for (const id of input.personIds) checkId(id, 'A person');
      return db.tx(async () => {
        if (!(await db.projectKnown(input.projectId))) throw new BrainError('not-found', 'No such project');
        if (input.memoryId != null && ((await db.memoryRow(input.memoryId))?.state ?? 'deleted') === 'deleted') throw notFound();
        const people = [...new Set(input.personIds)];
        const known = new Set(people.length === 0 ? [] : (await db.knownPeople(people)).map(Number));
        const made: { personId: number; id: string }[] = [];
        for (const personId of people) {
          if (!known.has(personId) || (key !== null && (await db.noticeExists(key, personId)))) continue;
          const id = randomId();
          await db.insertNoticeRow({
            id, kind, project_id: input.projectId, person_id: personId, memory_id: input.memoryId ?? null, severity: input.severity, head, rest, terminal, link_json: linkJson, notice_key: key, created_at: now, acknowledged_at: null,
          });
          made.push({ personId, id });
        }
        return made;
      });
    },

    async projectNoticesOwed(personId, now) {
      checkTime(now);
      const rows = await db.noticeRows(personId, now - PROJECT_NOTICE_SHOWN_MS, PROJECT_NOTICE_OWED_MAX);
      return rows.map((r) => ({
        id: r.id, kind: r.kind, projectId: Number(r.project_id), personId: Number(r.person_id), severity: r.severity as 'info' | 'warning', head: r.head, rest: r.rest, terminal: r.terminal, linkJson: r.link_json, key: r.notice_key,
        memoryId: r.memory_id, createdAt: Number(r.created_at), acknowledgedAt: r.acknowledged_at === null ? null : Number(r.acknowledged_at),
      }));
    },

    async acknowledgeProjectNotice(id, personId, now) {
      checkTime(now);
      return db.acknowledgeNoticeRow(id, personId, now);
    },

    async takeBackProjectNotices(key, now) {
      checkTime(now);
      return db.deleteUnacknowledgedNotices(key);
    },

    async sweepProjectNotices(now) {
      checkTime(now);
      return db.deleteNoticesBefore(now - PROJECT_NOTICE_SHOWN_MS);
    },

    flaggerCount: async (memoryId) => Number(await db.flagCount(memoryId)),

    async flaggersOf(memoryIds) {
      if (memoryIds.length === 0) return [];
      return (await db.flaggerRowsOf(memoryIds)).map((r) => ({ memoryId: r.memory_id, personId: Number(r.person_id), personName: r.person_name, t: Number(r.t), reason: r.reason ?? null }));
    },

    async flaggers(memoryId) {
      return (await db.flaggerRows(memoryId)).map((r) => ({ personId: Number(r.person_id), personName: r.person_name, t: Number(r.t), reason: r.reason ?? null }));
    },

    async isHidden(memoryId) {
      const row = await db.memoryRow(memoryId);
      return row !== undefined && row.state !== 'deleted' && (await hiddenAmong([row], (await limitsFor()).flagsToHide)).has(row.id);
    },


    async recordQuery(q) {
      checkTime(q.t);
      checkId(q.ownerId, 'A person');
      const row: DbQuery = {
        id: randomId(), owner_id: q.ownerId, t: q.t, session_id: q.sessionId, project_id: q.projectId, text: cleanText(q.text).slice(0, QUERY_TEXT_MAX), result_ids: JSON.stringify(q.resultIds.slice(0, QUERY_RESULTS_MAX)), ms: Math.max(0, Math.trunc(q.ms)),
      };
      await db.insertQueryRow(row);
      return row.id;
    },

    queryCount: (ownerId) => db.countQueryRows(ownerId),

    async listQueries(ownerId, sessionId, page) {
      checkId(ownerId, 'A person');
      const { page: n, pageSize } = pageIn(page ?? {});
      const total = await db.countQueryRows(ownerId, sessionId ?? undefined);
      const rows = await db.queryRows(ownerId, sessionId ?? undefined, pageSize, (n - 1) * pageSize);
      return {
        total, page: n, pageSize,
        rows: rows.map((r) => ({ id: r.id, t: Number(r.t), sessionId: r.session_id, projectId: r.project_id === null ? null : Number(r.project_id), text: r.text, resultIds: JSON.parse(r.result_ids) as string[], ms: Number(r.ms) })),
      };
    },

    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    async indexBatch(after, limit) {
      const size = batchSize(limit, INDEX_BATCH_MAX, 'A batch');
      const rows = await db.indexMemoryRows(after, size, (await limitsFor()).flagsToHide);
      return { items: await indexedOf(rows), next: nextOf(rows, size) };
    },

    async indexedMemory(id) {
      const row = await db.memoryRow(id);
      // A project memory hidden by flags is not in the index: it leaves it when the last flag that hides it is made, and returns when they are cleared or the limit is raised.
      if (!row || (await hiddenAmong([row], (await limitsFor()).flagsToHide)).has(row.id)) return null;
      return (await indexedOf([row]))[0] ?? null;
    },

    async indexRevs(after, limit) {
      const size = batchSize(limit, INDEX_BATCH_MAX * 10, 'A batch');
      const rows = await db.indexRevRows(after, size, (await limitsFor()).flagsToHide);
      return { items: rows.map((r) => ({ id: r.id, rev: r.rev })), next: nextOf(rows, size) };
    },

    async supersedesEdges(after, limit) {
      const size = batchSize(limit, INDEX_BATCH_MAX * 10, 'A batch');
      const rows = await db.supersedesRows(after, size, (await limitsFor()).flagsToHide);
      return { items: rows.map((r) => ({ fromId: r.from_id, toId: r.to_id })), next: nextOf(rows, size) };
    },

    async readableSummaries(reader, ids) {
      if (ids.length > SUMMARIES_MAX) throw new BrainError('invalid', `At most ${SUMMARIES_MAX} memories are asked for at once`);
      const wanted = [...new Set(ids)];
      if (wanted.length === 0) return [];
      const rows = new Map((await db.memoryRowsByIds(wanted)).map((r) => [r.id, r]));
      const mayReadRows = wanted.flatMap((id) => {
        const row = rows.get(id);
        return row && mayRead(reader, memoryRow(row)) ? [row] : [];
      });
      // A project memory hidden by flags is read only by those who maintain its project.
      const hidden = await hiddenAmong(mayReadRows, (await limitsFor()).flagsToHide);
      const readable = mayReadRows.filter((r) => !hidden.has(r.id) || (reader.maintainerOf ?? []).includes(r.project_id!));
      const text = new Map((await textOf(readable)).map((t) => [t.row.id, t]));
      return readable.flatMap((r): MemorySummary[] => {
        const t = text.get(r.id);
        if (!t) return [];
        return [{
          id: r.id, kind: r.kind as BrainKind, projectId: r.project_id, type: t.version.type as BrainType, state: r.state as 'active' | 'flagged', name: t.version.name, description: t.version.description, tags: t.tags,
          resources: t.resources.map((x) => ({ name: x.name, description: x.description })), updatedAt: r.updated_at, checkedAt: r.checked_at,
          writtenBy: { kind: t.version.author_kind as BrainActorKind, name: t.version.author_name },
        }];
      });
    },

    async tagCounts(reader, limit = TAGS_MAX) {
      const rows = await db.tagCountRows(scopeOf(reader, (await limitsFor()).flagsToHide));
      // The database counts; the order is made here, so that a tag with the same count sorts the same on every database.
      return rows
        .map((r) => ({ tag: r.tag, count: Number(r.n) }))
        .sort((a, b) => b.count - a.count || byCodeUnit(a.tag, b.tag))
        .slice(0, Math.max(0, limit));
    },

    async tagTable(reader) {
      const rows = await db.tagUseRows(scopeOf(reader, (await limitsFor()).flagsToHide));
      const tags = new Map<string, { yours: number; others: number; projects: Set<number | null>; shared: Set<number> }>();
      for (const r of rows) {
        const t = tags.get(r.tag) ?? { yours: 0, others: 0, projects: new Set<number | null>(), shared: new Set<number>() };
        tags.set(r.tag, t);
        const project = r.project_id === null ? null : Number(r.project_id);
        if (Number(r.mine) === 1) t.yours += Number(r.n);
        else t.others += Number(r.n);
        t.projects.add(project);
        if (r.kind === 'project' && project !== null) t.shared.add(project);
      }
      const byId = (a: number | null, b: number | null): number => (a ?? Number.MAX_SAFE_INTEGER) - (b ?? Number.MAX_SAFE_INTEGER);
      return [...tags]
        .map(([tag, t]): TagTableRow => ({ tag, yours: t.yours, others: t.others, projects: [...t.projects].sort(byId), projectMemories: [...t.shared].sort(byId) }))
        .sort((a, b) => b.yours + b.others - (a.yours + a.others) || byCodeUnit(a.tag, b.tag));
    },

    async ownTagged(reader, tag) {
      const rows = await db.ownTaggedRows(scopeOf(reader, (await limitsFor()).flagsToHide), tag);
      const tagsOf = new Map<string, string[]>();
      for (let i = 0; i < rows.length; i += SUMMARIES_MAX) {
        for (const t of await db.tagsOfVersions(rows.slice(i, i + SUMMARIES_MAX).map((r) => r.version_id))) tagsOf.set(t.version_id, [...(tagsOf.get(t.version_id) ?? []), t.tag]);
      }
      return rows.map((r): TaggedMemory => ({ id: r.id, kind: r.kind as BrainKind, projectId: r.project_id === null ? null : Number(r.project_id), versionId: r.version_id, tags: (tagsOf.get(r.version_id) ?? []).sort(byCodeUnit) }));
    },

    async memoryHeader(id) {
      const row = await db.memoryRow(id);
      return row ? memoryRow(row) : undefined;
    },

    async edge(id) {
      const row = await db.edgeById(id);
      return row ? edgeOf(row) : undefined;
    },

    async appendLog(entries) {
      const rows = entries.map(logRowOf);
      if (rows.length === 0) return 0;
      await db.tx(() => insertLog(rows));
      return rows.length;
    },

    async appendLogOnce(entry) {
      const row = logRowOf(entry);
      if (row.request_id === null) throw new BrainError('invalid', 'Only an entry of a request is written once');
      return db.tx(async () => {
        if ((await db.countLogOfRequest(row.request_id!, row.act)) > 0) return false;
        await insertLog([row]);
        return true;
      });
    },

    async requestLog(requestId) {
      return (await db.logRowsOfRequest(requestId)).map(logEntryOf);
    },

    async projectLog(projectId, page) {
      checkId(projectId, 'A project');
      return logPage({ by: 'project_id', value: projectId }, page);
    },
    async personLog(personId, page) {
      checkId(personId, 'A person');
      return logPage({ by: 'owner_id', value: personId }, page);
    },
    memoryLog: (memoryId, page) => logPage({ by: 'memory_id', value: memoryId }, page),

    async recordShown(entries) {
      for (const e of entries) {
        checkTime(e.t);
        if (e.sessionId === '') throw new BrainError('invalid', 'A session is named by its id');
        if (e.items.length > LOG_LOADED_MAX) throw new BrainError('invalid', `At most ${LOG_LOADED_MAX} memories are recorded as shown at once`);
        for (const i of e.items) {
          if (i.id === '') throw new BrainError('invalid', 'A memory is named by its id');
          checkId(i.projectId, 'A project');
        }
      }
      return db.tx(async () => {
        let named = 0;
        for (const e of entries) {
          for (const i of e.items) {
            await db.insertShownRow({ session_id: e.sessionId, memory_id: i.id, project_id: i.projectId, t: e.t });
            named++;
          }
        }
        return named;
      });
    },

    async projectsShown(sessionId) {
      return (await db.shownCountRows(sessionId)).map((r) => ({ projectId: Number(r.project_id), memories: Number(r.n) })).sort((a, b) => a.projectId - b.projectId);
    },

    async dropMissingShown(exists, now) {
      checkTime(now);
      let after = '';
      let dropped = 0;
      for (;;) {
        const ids = await db.shownSessionsBefore(now - SHOWN_GRACE_MS, after, SHOWN_BATCH);
        for (const id of ids) {
          // Asked and removed in one transaction: what a session that reports in meanwhile is shown is written after it, and stays.
          await db.tx(async () => {
            if (await exists(id)) return;
            await db.deleteShownOf(id);
            dropped++;
          });
        }
        if (ids.length < SHOWN_BATCH) return dropped;
        after = ids[ids.length - 1]!;
      }
    },

    onWeight(listener) {
      weightListeners.add(listener);
      return () => void weightListeners.delete(listener);
    },

    async weightsOf(ids) {
      if (ids.length > SUMMARIES_MAX) throw new BrainError('invalid', `At most ${SUMMARIES_MAX} memories are asked for at once`);
      const wanted = [...new Set(ids)];
      if (wanted.length === 0) return [];
      const state = await weightStateRow();
      const rows = new Map((await db.weightRows(wanted)).map((r) => [r.id, r]));
      // A tombstone, and an id that is no memory, have no weight: the index drops what it holds for them.
      return wanted.map((id) => {
        const r = rows.get(id);
        return { id, weight: r && r.state !== 'deleted' ? settledWeight(storedOf(r), state) : null };
      });
    },

    async recordUse(a, now) {
      checkTime(now);
      checkId(a.personId, 'A person');
      if (!(USE_KINDS as readonly string[]).includes(a.kind)) throw new BrainError('invalid', 'A use is a use or a not relevant');
      const out = await db.tx(async (): Promise<UseResult> => {
        const row = await readableRow(a.memoryId);
        const state = await weightStateRow();
        const w = await weightOfRow(row.id);
        const mark = { memory_id: row.id, person_id: a.personId, day: dayOf(now), kind: a.kind };
        // One for one person, one memory and one UTC day, whatever the number of agents or sessions: the first counts and the rest are answered as counted already.
        if (await db.useMarkExists(mark)) return { counted: false, weight: weightAt(w, now, state) };
        await db.insertUseMark(mark);
        await db.addUseDay(row.id, mark.day, a.kind);
        const next = addToWeight(w, 'use', useAmount(settingsOf(state), a.kind), 0, now, state);
        await db.setWeightRow(row.id, next.use, next.vote, next.at);
        return { counted: true, weight: weightAt(next, now, state) };
      });
      if (out.counted) await weightChanged({ ids: [a.memoryId] });
      return out;
    },

    async castVote(a, now) {
      checkTime(now);
      checkId(a.personId, 'A person');
      if (!(VOTE_REASONS as readonly string[]).includes(a.reason)) throw new BrainError('invalid', 'A vote is up, wrong, outdated, not relevant or unsafe');
      const limits = await limitsFor();
      const out = await db.tx(async (): Promise<VoteResult> => {
        const row = await readableRow(a.memoryId);
        const state = await weightStateRow();
        const w = await weightOfRow(row.id);
        const prev = await db.voteRow(row.id, a.personId);
        // One vote for one person and memory: the same vote again, from this agent or another, changes nothing.
        if (prev && prev.reason === a.reason) {
          const flaggers = Number(await db.flagCount(row.id));
          return { event: 'unchanged', flagged: false, weight: weightAt(w, now, state), flagAdded: false, flagWithdrawn: false, flaggers, hidden: row.kind === 'project' && flaggers >= limits.flagsToHide, becameHidden: false };
        }
        const amount = voteAmount(settingsOf(state), a.reason);
        // A vote that is changed takes back what is left of it, not what it was, so voting, waiting and changing cannot drive a memory down.
        const takeBack = prev ? fadeTo(Number(prev.amount), Number(prev.t), now, state) : 0;
        const next = addToWeight(w, 'vote', amount, takeBack, now, state);
        await db.setWeightRow(row.id, next.use, next.vote, next.at);
        const voteId = prev?.vote_id ?? randomId();
        const event: VoteEvent = prev ? 'changed' : 'cast';
        await db.upsertVoteRow({ memory_id: row.id, person_id: a.personId, vote_id: voteId, agent_id: a.agent?.id ?? '', reason: a.reason, amount, t: now });
        await db.insertVoteEventRow({ vote_id: voteId, memory_id: row.id, event, reason: a.reason, amount, t: now });
        // A vote changed away from unsafe takes the flag it made with it (#1675).
        const flagWithdrawn = prev?.reason === 'unsafe' && a.reason !== 'unsafe' && (await dropFlagIn(row, a.personId, now, true));
        let flagged = false;
        // An unsafe vote also flags the memory, through the same state a flag sets, in the same transaction, and is its person's flag: one for each person whatever flags and votes they made.
        if (a.reason === 'unsafe') {
          flagged = row.state === 'active';
          const { added, flaggers } = await flagIn(row, a.personId, now, a.reason);
          const hidden = row.kind === 'project' && flaggers >= limits.flagsToHide;
          return { event, flagged, weight: weightAt(next, now, state), flagAdded: added, flagWithdrawn: false, flaggers, hidden, becameHidden: hidden && added && flaggers - 1 < limits.flagsToHide };
        }
        const flaggers = Number(await db.flagCount(row.id));
        return { event, flagged, weight: weightAt(next, now, state), flagAdded: false, flagWithdrawn, flaggers, hidden: row.kind === 'project' && flaggers >= limits.flagsToHide, becameHidden: false };
      });
      if (out.event !== 'unchanged') await weightChanged({ ids: [a.memoryId] });
      // A flag that is new, even when the memory was flagged already, can hide it, so the index is told.
      if (out.flagged || out.flagAdded || out.flagWithdrawn) await changed([a.memoryId]);
      return { event: out.event, flagged: out.flagged, weight: out.weight, flagAdded: out.flagAdded, flagWithdrawn: out.flagWithdrawn, flaggers: out.flaggers, hidden: out.hidden, becameHidden: out.becameHidden };
    },

    async withdrawVote(memoryId, personId, now) {
      checkTime(now);
      checkId(personId, 'A person');
      const out = await db.tx(async () => {
        const row = await livingRow(memoryId);
        const r = await withdrawVoteIn(row, personId, now);
        return { ...r, flaggers: Number(await db.flagCount(row.id)) };
      });
      if (out.withdrawn) await weightChanged({ ids: [memoryId] });
      if (out.flagWithdrawn) await changed([memoryId]);
      return out;
    },

    async voteOf(memoryId, personId) {
      const v = await db.voteRow(memoryId, personId);
      return v ? { reason: v.reason as VoteReason, amount: Number(v.amount), t: Number(v.t), agentId: v.agent_id } : undefined;
    },

    async weightHistory(memoryId): Promise<WeightHistory> {
      const [events, days] = await Promise.all([db.voteEventRows(memoryId), db.useDayRows(memoryId)]);
      return {
        events: events.map((e) => ({ voteId: e.vote_id, event: e.event as VoteEvent, reason: e.reason as VoteReason, amount: Number(e.amount), t: Number(e.t) })),
        days: days.map((d) => ({ day: Number(d.day), kind: d.kind as UseKind, n: Number(d.n) })),
      };
    },

    async weightSettings() {
      return settingsOf(await weightStateRow());
    },

    async brainLimits() {
      return limitsFor();
    },

    async setBrainLimits(patch, now): Promise<BrainLimitsResult> {
      checkTime(now);
      const keys = Object.keys(patch);
      if (keys.length === 0) return { ok: false, error: 'nothing to change' };
      const next: Partial<BrainLimits> = {};
      for (const k of keys) {
        if (!Object.hasOwn(BRAIN_LIMIT_RANGES, k)) return { ok: false, error: `unknown limit: ${k}` };
        const err = brainLimitError(k as keyof BrainLimits, patch[k]);
        if (err) return { ok: false, error: err };
        next[k as keyof BrainLimits] = patch[k] as number;
      }
      const out = await db.tx(async () => {
        const saved = await savedLimits();
        const before = limitsOf(saved);
        await db.saveBrainLimitsRow(JSON.stringify({ ...saved, ...next }));
        return { ok: true, before, limits: limitsOf({ ...saved, ...next }) } as const;
      });
      // A new number of flaggers that hides a memory hides or shows the memories it falls between, so the index reads those again.
      if (out.ok && out.before.flagsToHide !== out.limits.flagsToHide) {
        const ids = await flaggedAtLeast(Math.min(out.before.flagsToHide, out.limits.flagsToHide));
        if (ids.length > 0) await changed(ids);
      }
      return out;
    },

    async personMemoryCounts(personIds) {
      if (personIds.length > PERSON_COUNTS_MAX) throw new BrainError('invalid', `Counts are for at most ${PERSON_COUNTS_MAX} people at a time`);
      const ids = [...new Set(personIds)].sort((a, b) => a - b);
      if (ids.length === 0) return [];
      const rows = new Map((await db.personMemoryCountRows(ids)).map((r) => [Number(r.owner_id), r]));
      return ids.map((personId) => ({ personId, memories: Number(rows.get(personId)?.live ?? 0), trashed: Number(rows.get(personId)?.trashed ?? 0) }));
    },

    async recordVisit(personId, now) {
      checkId(personId, 'A person');
      checkTime(now);
      return db.tx(async () => {
        const row = await db.visitRow(personId);
        const since = row === undefined ? null : now - Number(row.seen_at) >= VISIT_GAP_MS ? Number(row.seen_at) : row.since_at === null ? null : Number(row.since_at);
        await db.saveVisitRow({ person_id: personId, seen_at: row === undefined ? now : Math.max(now, Number(row.seen_at)), since_at: since });
        return { previous: since };
      });
    },

    async versionAuthors(versionIds) {
      const ids = [...new Set(versionIds)].sort(byCodeUnit);
      const out: { versionId: string; kind: BrainActorKind; id: string; name: string }[] = [];
      for (let i = 0; i < ids.length; i += VERSION_AUTHORS_AT_ONCE) {
        for (const r of await db.versionAuthorRows(ids.slice(i, i + VERSION_AUTHORS_AT_ONCE))) out.push({ versionId: r.id, kind: r.author_kind as BrainActorKind, id: r.author_id, name: r.author_name });
      }
      return out;
    },

    async visitOf(personId) {
      checkId(personId, 'A person');
      const row = await db.visitRow(personId);
      return { previous: row === undefined || row.since_at === null ? null : Number(row.since_at) };
    },

    async usesOfOwner(ownerId, fromDay, toDay) {
      checkId(ownerId, 'A person');
      if (!Number.isSafeInteger(fromDay) || !Number.isSafeInteger(toDay) || toDay < fromDay || toDay - fromDay > USE_DAYS_MAX) throw new BrainError('invalid', `Uses are counted for at most ${USE_DAYS_MAX + 1} days`);
      return (await db.useDaysOfOwner(ownerId, fromDay, toDay)).map((r) => ({ day: Number(r.day), kind: r.kind as UseKind, n: Number(r.n) }));
    },

    async votesOnOwner(ownerId, since) {
      checkId(ownerId, 'A person');
      checkTime(since);
      let up = 0;
      let down = 0;
      for (const r of await db.voteCountsOnOwner(ownerId, since)) {
        if (r.reason === 'up') up += Number(r.n);
        else down += Number(r.n);
      }
      return { up, down };
    },

    async setWeightSettings(patch, now, o): Promise<WeightSettingsResult> {
      checkTime(now);
      const keys = Object.keys(patch);
      if (keys.length === 0) return { ok: false, error: 'nothing to change' };
      const next: Partial<WeightSettings> = {};
      for (const k of keys) {
        if (!(WEIGHT_KEYS as readonly string[]).includes(k)) return { ok: false, error: `unknown setting: ${k}` };
        const err = weightSettingError(k as keyof WeightSettings, patch[k]);
        if (err) return { ok: false, error: err };
        next[k as keyof WeightSettings] = patch[k] as number;
      }
      const size = Math.max(1, o?.batch ?? 100);
      return serialSettings(async () => {
        // A change still being applied is finished before the next is made, so a weight is never behind two of them.
        await finishFade(size, Number.MAX_SAFE_INTEGER);
        let before!: WeightSettings;
        let after!: WeightSettings;
        let fading = false;
        await db.tx(async () => {
          before = settingsOf(await weightStateRow());
          after = { ...before, ...next };
          // A new half-life applies from now: the weights are faded to this moment under the old one, in batches, and `fade` says so until the last is done.
          fading = after.halfLifeDays !== before.halfLifeDays;
          await db.saveWeightSettingsRow(JSON.stringify({ ...after, fade: fading ? { until: now, halfLifeDays: before.halfLifeDays } : null }));
        });
        await weightChanged({ ids: [], settings: after });
        const rest = fading ? await finishFade(size, Math.max(1, o?.maxBatches ?? Number.MAX_SAFE_INTEGER)) : { more: false };
        return { ok: true, before, settings: after, more: rest.more };
      });
    },
  };
}

/** A version row for a content, with its hash. */
function versionOf(id: string, memoryId: string, parentId: string | null, parent2Id: string | null, author: BrainActor, asked: string | null, approved: string | null, t: number, c: BrainContent): DbVersion {
  return {
    id, memory_id: memoryId, parent_id: parentId, parent2_id: parent2Id, author_kind: author.kind, author_id: author.id, author_name: author.name, asked_by: asked, approved_by: approved, t, hash: contentHash(c),
    type: c.type, name: c.name, description: c.description, body: c.body,
  };
}

