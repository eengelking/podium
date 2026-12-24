// The memory of the brain (#1397, SPEC 13.2 and 13.9, DECISIONS 82): what the three adapters and the app share about a memory, its versions, requests and stored queries.
// The rules that need no database live here: the limits and their defaults, how a text is cleaned before it is hashed or stored, the hash and the refusals (the references a text holds are in `brainReferences.ts`).
// Nothing in this file touches a database. `brainStore.ts` holds the store over a small set of queries each adapter writes.
import { createHash, randomUUID } from 'node:crypto';
import type { StoredWeight } from './brainWeight.js';
import { TRASH_REASON_MAX } from '../../../plugin/core/protocol.js';

const BRAIN_KINDS = ['personal', 'project'] as const;
export type BrainKind = (typeof BRAIN_KINDS)[number];
export const BRAIN_TYPES = ['user', 'feedback', 'project', 'reference'] as const;
export type BrainType = (typeof BRAIN_TYPES)[number];
/** A memory is `active`, `flagged` (still returned), `trashed` (kept with its text for the trash window) or `deleted` (a tombstone, no text). */
const BRAIN_STATES = ['active', 'flagged', 'trashed', 'deleted'] as const;
export type BrainState = (typeof BRAIN_STATES)[number];
/** Why a memory became a tombstone: the trash window ended, its person was deleted, or an Admin purged an exposed secret. The kind of reason, never free text. */
export type BrainDeleteReason = 'expired' | 'person' | 'secret';
/** Who or what made a version or a change: a person, an agent (its server-given id), an approved request or a review proposal. */
export type BrainActorKind = 'person' | 'agent' | 'request' | 'review';
export type BrainRequestAction = 'add' | 'update' | 'remove' | 'link';
export type BrainRequestState = 'open' | 'approved' | 'rejected' | 'withdrawn' | 'stale';
export type BrainReferenceKind = 'path' | 'issue' | 'url';

export type BrainErrorCode = 'invalid' | 'not-found' | 'version-mismatch' | 'over-limit' | 'pinned';

/** A refusal of a brain call. For `over-limit` the message names the limit, and `limit` is its name. */
export class BrainError extends Error {
  constructor(readonly code: BrainErrorCode, message: string, readonly limit?: keyof BrainLimits) {
    super(message);
  }
}

/** The limits the Admin can change and their defaults (SPEC 13.9). A limit lowered below what exists keeps what exists: only a write over it is refused. */
export interface BrainLimits {
  body: number;
  resources: number;
  resource: number;
  name: number;
  description: number;
  tags: number;
  perPerson: number;
  perProject: number;
  openRequestsPerPerson: number;
  /** How many versions of one memory are kept at most, whatever their age. */
  versionsPerMemory: number;
  /** Days a trashed memory keeps its text. */
  trashDays: number;
  /** Days a tombstone, and the change ids of the memory, are kept. */
  tombstoneDays: number;
  /** How many different people flag a project memory before it is hidden from its members and their agents until a maintainer clears the flags (#1404, SPEC 13.2). Hidden is worked out from the count, never stored. */
  flagsToHide: number;
}

const DEFAULT_BRAIN_LIMITS: BrainLimits = {
  body: 10_000, resources: 10, resource: 8_000, name: 120, description: 300, tags: 10, perPerson: 5_000, perProject: 20_000, openRequestsPerPerson: 100, versionsPerMemory: 100, trashDays: 30, tombstoneDays: 180, flagsToHide: 3,
};

/** Fixed by DECISIONS 82 and not settings: an older version is kept this many days and the newest ones this many, a request this long once decided, a stored query this long. */
export const VERSION_KEEP_DAYS = 30;
export const VERSIONS_KEEP_RECENT = 20;
export const REQUEST_KEEP_DAYS = 90;
export const QUERY_KEEP_DAYS = 30;
export const DAY_MS = 86_400_000;
/** The longest stored query text. A query is what a person typed, kept for them, and a longer one is cut here and not refused. */
export const QUERY_TEXT_MAX = 4_000;
export const TAG = /^[a-z0-9-]{1,40}$/;

export const limitsOf = (o?: Partial<BrainLimits>): BrainLimits => ({ ...DEFAULT_BRAIN_LIMITS, ...o });

/** The longest reason a delete or purge keeps on the memory, an Admin's (the same as the route's `REASON_MAX`) or an agent's. */
export { TRASH_REASON_MAX };
/** The length of the reason a maintainer gives for rejecting a request, after it is trimmed (#1404): long enough that no one types "N/A". */
export const DECISION_REASON_MIN = 10;
export const DECISION_REASON_MAX = 200;
/** The longest reason a requester gives for a request, after it is trimmed (#1404). */
export const REQUEST_REASON_MAX = 300;

/** The range an Admin may set each limit to (#1584): a whole number from 1 to the top. The tops are a guard against a typo, not a measurement (SPEC 13.9: a limit moves on a measurement). */
export const BRAIN_LIMIT_RANGES: Record<keyof BrainLimits, { max: number }> = {
  body: { max: 100_000 }, resources: { max: 100 }, resource: { max: 80_000 }, name: { max: 1_200 }, description: { max: 3_000 }, tags: { max: 100 }, perPerson: { max: 50_000 }, perProject: { max: 200_000 },
  openRequestsPerPerson: { max: 1_000 }, versionsPerMemory: { max: 1_000 }, trashDays: { max: 300 }, tombstoneDays: { max: 1_800 }, flagsToHide: { max: 20 },
};

/** The text of why a limit's new value is refused, or null when it is a whole number in the limit's range. */
export function brainLimitError(name: keyof BrainLimits, value: unknown): string | null {
  const { max } = BRAIN_LIMIT_RANGES[name];
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? null : `${name} is a whole number from 1 to ${max}`;
}

/** What `setBrainLimits` answers: the limits before and after, or why nothing was saved. */
export type BrainLimitsResult = { ok: true; before: BrainLimits; limits: BrainLimits } | { ok: false; error: string };

/** Orders text by code unit, the same on every machine and every adapter (a locale compare would not be). */
export const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** A character that is a control: C0 and C1 controls, the line and paragraph separators and the direction controls (which can reorder what a person reads). A tab and a line feed are not, for text that has lines. */
function isControl(cp: number): boolean {
  return cp <= 8 || cp === 11 || cp === 12 || (cp >= 14 && cp <= 31) || (cp >= 127 && cp <= 159) || cp === 0x2028 || cp === 0x2029 || cp === 0x200e || cp === 0x200f || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
}

/** A text with its controls removed and its line ends made `\n`; a tab and a line feed stay. For a body or a resource's content. */
export function cleanText(s: string): string {
  let out = '';
  for (const ch of s.replaceAll('\r\n', '\n').replaceAll('\r', '\n')) if (!isControl(ch.codePointAt(0)!)) out += ch;
  return out;
}

/** A text for a field that is one line: controls removed, and every line end or tab a space, then trimmed. */
export function cleanLine(s: string): string {
  let out = '';
  for (const ch of s) out += ch === '\n' || ch === '\r' || ch === '\t' ? ' ' : isControl(ch.codePointAt(0)!) ? '' : ch;
  return out.trim();
}

/** What a person or an agent writes for a memory: the part that makes a version. */
export interface BrainContent {
  type: BrainType;
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: BrainResource[];
}
interface BrainResource {
  id: string;
  name: string;
  description: string;
  content: string;
}
/** A resource as written: with no id it is a new one, with an id of a resource of the current version it is that one, renamed or changed. */
interface BrainResourceIn {
  id?: string;
  name: string;
  description: string;
  content: string;
}
export interface BrainContentIn {
  type: BrainType;
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: BrainResourceIn[];
}

export interface BrainActor {
  kind: BrainActorKind;
  /** A person's `people.id`, an agent's id, or the id of the request or proposal, as text. */
  id: string;
  /** For display only, as it was then. */
  name: string;
}

export interface BrainReference {
  kind: BrainReferenceKind;
  value: string;
}

export interface MemoryRow {
  id: string;
  kind: BrainKind;
  /** A person's `people.id` for a personal memory, and null for a project's. There is no foreign key to it. */
  ownerId: number | null;
  /** The project, and null for a Global memory (personal, of type user or feedback). */
  projectId: number | null;
  type: BrainType;
  state: BrainState;
  /** The current version, and null for a tombstone. */
  versionId: string | null;
  writtenBy: string;
  writtenByName: string;
  approvedBy: string | null;
  approvedAt: number | null;
  /** For a copy: the memory and the version it came from. */
  sourceMemory: string | null;
  sourceVersion: string | null;
  createdAt: number;
  updatedAt: number;
  /** When an agent last opened the body, and null for never. */
  lastUsed: number | null;
  trashedAt: number | null;
  /** Who trashed it, as `kind:id`, and the name they had then. */
  trashedBy: string | null;
  trashedByName: string | null;
  deletedAt: number | null;
  /** Who purged it, as `kind:id`, and the name they had then; none when the trash window or a person's delete ended it. */
  deletedBy: string | null;
  deletedByName: string | null;
  deleteReason: BrainDeleteReason | null;
  /**
   * Why the memory was trashed or purged, in the words of whoever said so: an Admin's (#1584), an agent's or a requester's (#1697), or a review proposal's. Free text of at most `TRASH_REASON_MAX` characters, and null when the person trashed
   * it, or once it is restored. It is not `deleteReason`, the store's own code. A tombstone keeps only an Admin's.
   */
  trashReason: string | null;
  /** The change counter: how many changes the memory has had. */
  rev: number;
  /** The random id of the last change. */
  lastChange: string;
  /** When someone last confirmed the memory is still true, and null for never. A change to the text does not set it, and a check is not a change of the memory (SPEC 13.2). */
  checkedAt: number | null;
  /** Who confirmed it, as `kind:id`, and the name they had then. */
  checkedBy: string | null;
  checkedByName: string | null;
  /** When the person pinned the memory so it leads their lists (#1402), and null when it is not pinned. Pinning is not a change of the memory: no version, change id or `updatedAt`. */
  pinnedAt: number | null;
  /**
   * The chat message the memory was made from (#1515, SPEC 13.2), its thread and when it was pinned, and null for a memory not made from Chat. They stay when the pin goes, so the memory still says where it came from.
   * `sourceRemovedAt` is when that chat (the conversation, the channel or the message) was removed: the "chat removed" mark, and null while it is there.
   */
  sourceMessage: string | null;
  sourceThread: string | null;
  sourceAt: number | null;
  sourceRemovedAt: number | null;
  /** The message whose pin holds the memory now, and null when nothing pins it. A memory a pin holds is not trashed, deleted or purged with its person until the pin goes (SPEC 13.2). */
  pinMessage: string | null;
  /** The person-to-person Direct Message whose current members read this personal memory in the console (#1515, SPEC 13.3), and null for none. It ends with the pin. */
  shareThread: string | null;
}

/** Where a memory made from a pin came from (#1515): the message, its thread, when it was pinned, and the conversation whose members read it when it is shared. */
export interface ChatSource {
  messageId: string;
  thread: string;
  at: number;
  shareThread?: string | null;
}

export interface VersionRow {
  id: string;
  memoryId: string;
  parentId: string | null;
  /** The second parent of a merge. */
  parent2Id: string | null;
  authorKind: BrainActorKind;
  authorId: string;
  authorName: string;
  /** For an approved request: who asked and who approved. */
  askedBy: string | null;
  approvedBy: string | null;
  t: number;
  hash: string;
  content: BrainContent;
  references: BrainReference[];
}

/** A memory with its current version, and none for a tombstone. */
export interface MemoryView extends MemoryRow {
  current: VersionRow | null;
}

export interface NewMemory {
  kind: BrainKind;
  /** The person, for a personal memory; none for a project's. */
  ownerId?: number;
  /** Required for a project memory; for a personal one it is the project or none for a Global memory. */
  projectId?: number | null;
  content: BrainContentIn;
  author: BrainActor;
  asked?: string;
  approvedBy?: BrainActor;
  source?: { memoryId: string; versionId: string };
  /** A memory made by pinning a chat message (#1515): it is held by the pin from the start. */
  chat?: ChatSource;
}

export interface SaveMemory {
  /** The version the writer saw. A save over a version that is no longer current is refused with `version-mismatch`. */
  version: string;
  content: BrainContentIn;
  author: BrainActor;
  asked?: string;
  approvedBy?: BrainActor;
  /** A second parent, for a merge. */
  mergedFrom?: string;
}

export interface MemoryFilter {
  kind?: BrainKind;
  ownerId?: number;
  projectId?: number;
  /** The states to list; every state but `deleted` when it is empty. */
  states?: BrainState[];
}

/** How a console list is ordered (#1402): pinned memories lead whatever the sort, then by when each last changed, was made, was last opened by an agent (never opened last), by its weight now, or by when it was trashed. */
export const LIST_SORTS = ['changed', 'created', 'used', 'weight', 'trashed'] as const;
export type ListSort = (typeof LIST_SORTS)[number];

/** A console list of the memories a reader may read (#1402). The filters and the sort are part of the query. */
export interface ReadableList {
  /** The states to list; active and flagged when it is empty. */
  states?: BrainState[];
  kind?: BrainKind;
  /** A project's id, or null for the Global memories; every project when it is not given. */
  project?: number | null;
  type?: BrainType;
  /** Memories whose current version carries this tag. */
  tag?: string;
  /** Only these memories (at most 200), under the same access rules; an id the reader may not read is simply not listed. */
  ids?: string[];
  sort: ListSort;
}

/** A listed memory: its header and the words of its current version, no body. `flaggers` is how many different people flagged it, and `hidden` that a project memory has as many as the limit hides at (#1404). */
export interface ListedMemory extends MemoryRow {
  name: string;
  description: string;
  tags: string[];
  flaggers: number;
  hidden: boolean;
}

export interface BrainEdge {
  id: string;
  kind: 'related' | 'supersedes';
  fromId: string;
  toId: string;
  createdAt: number;
  createdBy: string;
}

export interface BrainRequest {
  id: string;
  action: BrainRequestAction;
  /** The memory, and null for a request to add one. */
  memoryId: string | null;
  projectId: number;
  requesterId: number;
  requesterName: string;
  /** The version the request was made from: an approval is refused when it is no longer current (#1404). */
  baseVersion: string | null;
  /** The proposed content; present while the request is open and the caller asked for it (a list does not), and gone once it is decided or the memory it copies or is about was purged. */
  content: BrainContent | null;
  state: BrainRequestState;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  /** For a copy of a personal memory (an `add`): that memory. Its version is `baseVersion`. */
  sourceMemory: string | null;
  /** For a `link`: the memory at the other end and the kind of link. */
  targetMemory: string | null;
  linkKind: BrainEdge['kind'] | null;
  /** When the requester saw how the request ended, and null while they have not or it is open. */
  outcomeSeenAt: number | null;
  /** Why a maintainer rejected it, 10 to 200 characters: every rejection has one, and no other outcome does. It is what a maintainer typed, not a memory's text. */
  decisionReason: string | null;
  /** Why the requester asks, up to `REQUEST_REASON_MAX` characters, or null. It is read with the request without its text, and a purge blanks it with the text, because a requester can paste memory text into it. */
  requestReason: string | null;
  /** The memory's name (a title, never text): the current one for an update, a remove and a link, the proposed one for an add, the source's for a copy. A purge of the memory or its source blanks it. */
  memoryName: string | null;
  /** The agent that sent the request (its id, and the name it had), when one did; null for a person's own. */
  requestedByAgent: string | null;
  requestedByAgentName: string | null;
  /** The agent that made the decision (its id, and the name it had), when one did. */
  decidedByAgent: string | null;
  decidedByAgentName: string | null;
}

/** A notice of a request, a flag or an ask to maintain, to be raised for each of the people it is for. The words hold a memory's name and never its text. */
export interface ProjectNoticeIn {
  personIds: number[];
  /** What it is about, as the server names it (`flag`, `hidden`, `ask-maintainer`…): 1 to 40 characters. */
  kind: string;
  projectId: number;
  severity: 'info' | 'warning';
  /** The bold first sentence (at most 300 characters) and the rest (at most 1000). */
  head: string;
  rest: string;
  /** What `podium-reporter` shows when it is not the console's words (at most 1000). */
  terminal?: string | null;
  /** Where it goes, as JSON the server writes and reads (at most 2000 characters). */
  linkJson?: string | null;
  /** Names the thing it is about, at most 64 characters, so it is raised once for a person and taken back together (`ask:<id>`). */
  key?: string | null;
  /** The memory it names, so a purge of that memory removes it. */
  memoryId?: string | null;
}

/** A notice as it is kept for one person. */
export interface ProjectNoticeRow {
  id: string;
  kind: string;
  projectId: number;
  personId: number;
  severity: 'info' | 'warning';
  head: string;
  rest: string;
  terminal: string | null;
  linkJson: string | null;
  key: string | null;
  memoryId: string | null;
  createdAt: number;
  acknowledgedAt: number | null;
}

/** How long a project notice is owed, and the most one person is owed at once. */
export const PROJECT_NOTICE_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
export const PROJECT_NOTICE_OWED_MAX = 100;

/** A request as it is opened: what it asks, in whose name, and for a copy or a link the memory it names. */
export interface NewRequest {
  action: BrainRequestAction;
  memoryId: string | null;
  projectId: number;
  requesterId: number;
  requesterName: string;
  content?: BrainContentIn;
  /** A personal memory of the requester that is sent as a copy (action `add`, no `content`): its current text goes into the request and the memory stays. */
  sourceMemory?: string;
  /** For a `link`: the memory at the other end and the kind, which are the edge's. */
  targetMemory?: string;
  linkKind?: BrainEdge['kind'];
  /** The agent that sends the request for its person: its id and name, kept on the request. */
  agent?: { id: string; name: string };
  /** The version of the memory the sender saw (for a copy, of the personal memory): the request binds to exactly it, and is refused with `version-mismatch` when the memory's current version differs. None binds to the current one. For an add with no source it is `invalid`. */
  baseVersion?: string;
  /** Why the requester asks: optional, trimmed, none when empty, at most `REQUEST_REASON_MAX` characters (`invalid` over it). On every action. */
  requestReason?: string;
  /** When given, the project must be one the reader is a member of, and a hidden memory is only for one who maintains it: otherwise the memory is `not-found`. */
  reader?: BrainReader;
}

/** Which requests a list holds: a project's, a person's, or both, in the given states (every state when none are). */
export interface RequestQuery {
  projectId?: number;
  requesterId?: number;
  states?: BrainRequestState[];
}

/** A request that was decided, and what an approval did: the memory it made or changed (null for a removal and a link, and for a request that did not apply), and the edge a link made. */
export type DecidedRequest = BrainRequest & { applied: MemoryView | null; edge: BrainEdge | null };

/** What a maintainer does to a project's memories directly (#1404). */
export type ProjectAct =
  | { action: 'add'; projectId: number; content: BrainContentIn; source?: { memoryId: string; versionId: string } }
  | { action: 'update'; memoryId: string; version: string; content: BrainContentIn }
  | { action: 'remove'; memoryId: string; version?: string; reason?: string }
  | { action: 'link'; memoryId: string; targetMemory: string; linkKind: BrainEdge['kind'] };

/** The most characters of the reason a person gives when they flag a memory (#1586, SPEC 13.11). It is kept with the flag, for the memory's owner and its maintainers, and never in a log. */
export const FLAG_REASON_MAX = 500;
/** The fewest characters of the reason a person gives when they clear a flag (#1675, SPEC 13.3); the most is `FLAG_REASON_MAX`. The reason is kept on the clearing's `unflag` entry of the memory log (DECISIONS 95). */
export const CLEAR_REASON_MIN = 10;
/** The most characters of a flag's reason a list carries for the tip on the count: the memory's own page has the whole reason. */
const FLAG_TIP_MAX = 160;
/** A flag's reason as a list carries it: cut at `FLAG_TIP_MAX` characters with an ellipsis, or null for a flag made with no words. */
export function flagReasonTip(reason: string | null): string | null {
  if (reason === null) return null;
  const chars = [...reason];
  return chars.length > FLAG_TIP_MAX ? `${chars.slice(0, FLAG_TIP_MAX).join('')}…` : reason;
}

/** What a flag did: the memory, how many different people have flagged it now, whether this call added the person's flag, whether the memory is hidden now, and whether this flag is the one that hid it. */
export interface FlagResult {
  memory: MemoryRow;
  flaggers: number;
  added: boolean;
  hidden: boolean;
  becameHidden: boolean;
}

/** What a touch of a memory is, in the memory log (#1427, SPEC 13.13): `open` is a full open (the text was returned), `search` the one entry per memory search with the ids it returned and never its query, `session-load` the one entry per session for what was loaded at its start. */
export const MEMORY_ACTS = ['create', 'change', 'request', 'approval', 'rejection', 'link', 'vote', 'flag', 'unflag', 'delete', 'purge', 'open', 'search', 'session-load', 'pin', 'unpin', 'pin-assign', 'pin-release', 'offer', 'offer-withdraw', 'offer-accept', 'offer-decline', 'offer-expire', 'offer-block', 'out-of-date'] as const;
export type MemoryAct = (typeof MEMORY_ACTS)[number];
/** The most memory ids one `session-load` entry names: what a session start loads is bounded far below this (about 25 KB of summaries). */
export const LOG_LOADED_MAX = 500;
/** The most characters of the words an Admin searched a project's memories for that one `search` entry keeps (#1587, DECISIONS 82). */
export const LOG_QUERY_MAX = 200;

/**
 * One entry of the memory log, as it is written: who, when, which memory and what act, and never any text of a memory. `ownerId` is the person the entry shows in the log of
 * (the owner of a personal memory, and for a `session-load` the person whose session it was), `projectId` the project it shows in. `personId` is null for no one (the server itself).
 * A `session-load` and a `search` name no memory and list the ids they loaded or returned in `loaded`; any other act names one memory, or none for a request to add.
 * `query` is the one place the log holds words of a search (#1587, DECISIONS 82): the words an Admin searched a project's memories for, on that `search` entry, which has no `ownerId`, so no person's own log shows it.
 * It is at most `LOG_QUERY_MAX` characters, and the route that writes it has refused text that looks like a secret. It is for the project's maintainers and the Admin who searched, and no other act has one.
 */
export interface NewLogEntry {
  t: number;
  act: MemoryAct;
  memoryId: string | null;
  ownerId: number | null;
  projectId: number | null;
  personId: number | null;
  /** The agent's id, as the server gave it, and its name as it was then (for display only). */
  agentId: string | null;
  agentName: string | null;
  sessionId: string | null;
  loaded: string[] | null;
  /** The words an Admin searched a project's memories for (#1587); only on a `search` entry with no `ownerId`. Absent on every other entry. */
  query?: string;
  /**
   * The memory's name as it was at the touch (#1680), kept so that a deleted or renamed memory is still named as it was: the proposed one for a request to add. Never any other text. Absent for an entry that names no
   * memory, and blanked when the memory is purged for an exposed secret or with its person (and, for an entry that names no memory, once it is as old as a tombstone is kept).
   */
  memoryName?: string;
  /** The request a `request`, `approval`, `rejection` or `out-of-date` entry is about. */
  requestId?: string;
  /** The memory's version number (the first is 1) after a touch that made a new version. */
  version?: number;
  /** What a request's entry says of it (#1680). */
  request?: LogRequest;
  /** Why a flag was cleared, on an `unflag` entry only (DECISIONS 95): the words of the person who cleared it, 10 to `FLAG_REASON_MAX` characters. Blanked with the entry's name. */
  clearReason?: string;
}

/** How a request stands in the log: sent, then how it ended. `stale` is out of date: noticed when a maintainer opened it, or when it could not be approved. */
type LogRequestOutcome = 'sent' | 'approved' | 'rejected' | 'stale' | 'withdrawn';

/** A request as the log keeps it (#1680, SPEC 13.13): its kind, who sent it, the version numbers and, for a rejection, the maintainer's reason. Never the proposed text or the sender's own reason. */
export interface LogRequest {
  action: BrainRequestAction;
  outcome: LogRequestOutcome;
  sender: string;
  /** The version the request was made from; null for an add, or when it is not kept any more. */
  fromVersion: number | null;
  /** For `approved`, the version the memory has now (null for a remove or a link); for `stale`, the memory's version that put it out of date. Null otherwise. */
  toVersion: number | null;
  reason: string | null;
}

/** An entry as it is read, with its place in the log. */
export interface LogEntry extends NewLogEntry {
  id: number;
}

/**
 * A session was shown these project memories, by a session-start load, a search or an open (#1406, SPEC 13.9): each is the memory's id and the project it belonged to at time `t`. At most `LOG_LOADED_MAX` items,
 * the most a load or a search names. A person's own memory is never named here. The record holds ids and a time, never any text.
 */
export interface NewShown {
  sessionId: string;
  t: number;
  items: { id: string; projectId: number }[];
}

export interface BrainSweep {
  /** Trashed memories whose window ended and became tombstones. */
  trashed: number;
  /** Memories of a deleted person that became tombstones. */
  ownerless: number;
  tombstones: number;
  versions: number;
  requests: number;
  /** Project notices raised 30 days ago or more, removed. */
  notices: number;
  queries: number;
  changes: number;
  /** Memory log entries removed: those of a memory whose tombstone was removed, and `session-load` and `search` entries as old as a tombstone is kept. */
  log: number;
  /** Rows that say a person's use of a memory was counted on a day (#1400), removed once the day is two days old. */
  marks: number;
  /** Stored weights and votes faded to the moment the Admin changed the half-life, when that change was still being applied (#1400). */
  faded: number;
  /** Mirrors that had not synced for the tombstone retention, removed (#1408). */
  mirrors: number;
  /** Resolved conflicts kept for 30 days, removed. */
  conflicts: number;
  /** Uploads of a first or paused sync made 7 days ago or more, removed with their files. */
  uploads: number;
  /** Trashes a reporter made more than 24 hours ago, removed from the rolling count. */
  trashMarks: number;
  /** True when a limit on the batches stopped the run before everything was done, so the next run continues. */
  more: boolean;
}

/** What a sweep reads: the limits and the size of a batch. */
export interface SweepOptions {
  limits?: Partial<BrainLimits>;
  /** Rows a batch holds, which is one transaction. */
  batch?: number;
  /** Batches of one kind a run does at most. */
  maxBatches?: number;
}

export const randomId = (): string => randomUUID();

/** The text that stands for an actor in a column: its kind and id. */
export const actorRef = (a: BrainActor): string => `${a.kind}:${a.id}`;

/** The hash of a content, over its fields in one fixed order with the tags sorted, so equal content has one hash whoever wrote it. */
export function contentHash(c: BrainContent): string {
  const text = JSON.stringify([c.type, c.name, c.description, c.body, [...c.tags].sort(byCodeUnit), c.resources.map((r) => [r.id, r.name, r.description, r.content])]);
  return createHash('sha256').update(text).digest('hex');
}

/** The hash an upload item is given (and a reporter's file has): the checked content's, with a resource the file had no id for as an empty id. */
export function uploadHash(input: BrainContentIn, content: BrainContent): string {
  return contentHash({ ...content, resources: content.resources.map((r, k) => ({ ...r, id: input.resources[k]!.id ?? '' })) });
}

const limitWords = (what: string, max: number, name: keyof BrainLimits): BrainError => new BrainError('over-limit', `${what} is longer than the limit of ${max} characters`, name);

/**
 * The content as it is stored: every text cleaned of controls, the one-line fields on one line, the tags lowercased and each checked, and each resource given an id.
 * A field is checked against its limit only when it differs from `current`'s, so a memory that is over a limit lowered since is kept working: only a write that changes the field is refused (SPEC 13.9).
 */
export function checkedContent(input: BrainContentIn, limits: BrainLimits, current?: BrainContent): BrainContent {
  if (!(BRAIN_TYPES as readonly string[]).includes(input.type)) throw new BrainError('invalid', 'A type is user, feedback, project or reference');
  const name = cleanLine(input.name);
  if (name === '') throw new BrainError('invalid', 'A memory needs a name');
  const description = cleanLine(input.description);
  const body = cleanText(input.body);
  if (name !== current?.name && name.length > limits.name) throw limitWords('The name', limits.name, 'name');
  if (description !== current?.description && description.length > limits.description) throw limitWords('The description', limits.description, 'description');
  if (body !== current?.body && body.length > limits.body) throw limitWords('The body', limits.body, 'body');
  const tags = [...new Set(input.tags.map((t) => cleanLine(t).toLowerCase()))];
  for (const t of tags) if (!TAG.test(t)) throw new BrainError('invalid', 'A tag is 1 to 40 characters of a to z, 0 to 9 and hyphens');
  if (tags.length > limits.tags && tags.join(' ') !== (current?.tags ?? []).join(' ')) throw new BrainError('over-limit', `A memory has at most ${limits.tags} tags`, 'tags');
  if (new Set(input.resources.filter((r) => r.id !== undefined).map((r) => r.id)).size !== input.resources.filter((r) => r.id !== undefined).length) throw new BrainError('invalid', 'A resource id is named once');
  const known = new Map((current?.resources ?? []).map((r) => [r.id, r]));
  const resources: BrainResource[] = input.resources.map((r) => {
    if (r.id !== undefined && !known.has(r.id)) throw new BrainError('invalid', 'A resource id is one of the memory\'s current resources');
    const was = r.id === undefined ? undefined : known.get(r.id);
    const out: BrainResource = { id: r.id ?? randomId(), name: cleanLine(r.name), description: cleanLine(r.description), content: cleanText(r.content) };
    if (out.name === '') throw new BrainError('invalid', 'A resource needs a name');
    if (out.name !== was?.name && out.name.length > limits.name) throw limitWords('A resource name', limits.name, 'name');
    if (out.description !== was?.description && out.description.length > limits.description) throw limitWords('A resource description', limits.description, 'description');
    if (out.content !== was?.content && out.content.length > limits.resource) throw limitWords('A resource', limits.resource, 'resource');
    return out;
  });
  if (new Set(resources.map((r) => r.name)).size !== resources.length) throw new BrainError('invalid', 'A resource name is unique within the memory');
  if (resources.length > limits.resources && resources.length > (current?.resources.length ?? 0)) throw new BrainError('over-limit', `A memory has at most ${limits.resources} resources`, 'resources');
  return { type: input.type, name, description, body, tags, resources };
}

/**
 * What `checkedContent` is given as the current content for a file in a list a person approves (SPEC 13.5, "Dry run and pause"): a file's resources carry the ids the memory gave them, and the list has no memory to
 * check them against, so each id is taken as known. Every text is empty here, so every limit still applies to the file's own. Without it a file of a memory that has a resource could not be listed at all.
 */
export function uploadStub(input: BrainContentIn): BrainContent {
  return { type: input.type, name: '', description: '', body: '', tags: [], resources: input.resources.flatMap((r) => (r.id === undefined ? [] : [{ id: r.id, name: '', description: '', content: '' }])) };
}

export const trashEndsAt = (trashedAt: number, limits: BrainLimits): number => trashedAt + limits.trashDays * DAY_MS;

/**
 * Who reads, for the access rules of SPEC 13.3 (#1399). The route decides it from the credential and the session, never from an argument, and the store applies it to each memory it is asked about.
 * An agent reads the project its session started in, if its person is a member, and its person's own memories of that project and their Global ones. The console reads the person's own memories of every
 * project, their Global ones, and every project they are a member of.
 */
export interface BrainReader {
  personId: number;
  /** The project the session works in, and null for none and for the console. */
  projectId: number | null;
  /** The projects the reader is a member of: an agent's is its own project or none, the console's is every one. */
  memberOf: number[];
  /** The console reads the person's own memories of every project. */
  console?: boolean;
  /**
   * The projects the reader maintains: a project memory hidden by flags (#1404) is still read by them, to clear the flags, and by no one else. The route decides it, like `memberOf`; none by default.
   */
  maintainerOf?: number[];
  /**
   * The person-to-person Direct Messages the reader is a current member of (#1515): a personal memory pinned in one of them is read in the console by its members, and never by an agent. The route decides it, and only
   * for the console; none by default.
   */
  sharedThreads?: string[];
}

/**
 * The access rules of SPEC 13.3 for a memory that is not a tombstone or in the trash: a project memory by membership, a personal one by its owner, in the project the session works in or Global, and in the console by the
 * members of the Direct Message it is pinned in and shared with (#1515).
 */
export function mayRead(r: BrainReader, m: { kind: string; ownerId: number | null; projectId: number | null; state: string; shareThread?: string | null }): boolean {
  if (m.state !== 'active' && m.state !== 'flagged') return false;
  if (m.kind === 'project') return m.projectId !== null && r.memberOf.includes(m.projectId);
  if (m.ownerId === r.personId) return r.console === true || m.projectId === null || m.projectId === r.projectId;
  return r.console === true && m.shareThread != null && (r.sharedThreads ?? []).includes(m.shareThread);
}

/** What the index holds of a memory that is active or flagged: the words of its current version, and what filters and ranks it. */
export interface IndexedMemory {
  id: string;
  kind: BrainKind;
  ownerId: number | null;
  projectId: number | null;
  type: BrainType;
  state: 'active' | 'flagged';
  /** The change counter the text was read at. */
  rev: number;
  updatedAt: number;
  name: string;
  description: string;
  body: string;
  tags: string[];
  references: BrainReference[];
  resources: { name: string; description: string; content: string }[];
  /** The weight as the store keeps it (#1400). The index holds it beside the words, and a use or a vote sets it again without reading the text. */
  weight?: StoredWeight;
}

/** A page of rows read in the order they were made: `next` is where the following page starts, and null when this was the last. */
export interface IndexPage<T> {
  items: T[];
  next: number | null;
}

/** One stored memory search (#1428, SPEC 13.13): the person's own words, which only that person reads, and the ids of the memories it returned. */
export interface StoredMemoryQuery {
  id: string;
  t: number;
  sessionId: string;
  projectId: number | null;
  text: string;
  resultIds: string[];
  ms: number;
}

/** What a search returns of a memory: its summary and never its body or a resource's content (SPEC 13.4). */
export interface MemorySummary {
  id: string;
  kind: BrainKind;
  projectId: number | null;
  type: BrainType;
  state: 'active' | 'flagged';
  name: string;
  description: string;
  tags: string[];
  /** The names and one-line descriptions of its resources. */
  resources: { name: string; description: string }[];
  updatedAt: number;
  /** When someone last confirmed it is still true, and null for never. */
  checkedAt: number | null;
  /** Who wrote its current version, which the reporter's frame names (SPEC 13.7). */
  writtenBy: { kind: BrainActorKind; name: string };
}

export interface TagCount {
  tag: string;
  count: number;
}

/** One tag of Settings > Tags (#1689): how many of the memories a reader may read have it, apart into those a rename or delete by them changes and the rest. */
export interface TagTableRow {
  tag: string;
  /** Their personal memories, and the project memories they wrote in projects they maintain. */
  yours: number;
  others: number;
  /** The projects of the memories counted, by id, with null (Global) last. */
  projects: (number | null)[];
  /** The projects whose project memories are counted, by id. */
  projectMemories: number[];
}

/** A memory a rename or delete of a tag changes, as it is now: its kind, project, current version and that version's tags. */
export interface TaggedMemory {
  id: string;
  kind: BrainKind;
  projectId: number | null;
  versionId: string;
  tags: string[];
}

/** An upload of a first or a paused sync that is not approved is purged after this many days (SPEC 13.5, 13.9). */
export const SYNC_UPLOAD_KEEP_DAYS = 7;
/** A resolved conflict is kept this many days (SPEC 13.9). */
export const CONFLICT_KEEP_DAYS = 30;
/** The longest a harness name, a folder id and a list of mirrors in one call may be. A reporter key is at most 383 characters, as everywhere. */
export const SYNC_HARNESS_MAX = 32;
export const SYNC_FOLDER_MAX = 64;
export const SYNC_ENTRIES_MAX = 1000;

/** One folder of one reporter on this server: the part of a mirror's key that is not a memory (SPEC 13.5). */
export interface MirrorFolder {
  reporterKey: string;
  harness: string;
  folderId: string;
}

/** What a sync confirms for one memory of a folder: the version both sides now agree on. */
export interface MirrorEntryIn {
  memoryId: string;
  baseVersion: string;
}

/**
 * A mirror with what the plan of a sync needs to answer for it (SPEC 13.5): the memory's state (`missing` when the row is gone), its current version and that version's hash, the base's hash (null when the base version
 * was removed, as a purge does), and the open conflict of this mirror. `expired` is true when the mirror has not synced for the tombstone retention, so its next sync is a full reconcile.
 */
export interface MirrorRow extends MirrorFolder {
  memoryId: string;
  baseVersion: string;
  syncedAt: number;
  expired: boolean;
  state: BrainState | 'missing';
  currentVersion: string | null;
  currentHash: string | null;
  baseHash: string | null;
  conflictId: string | null;
}

export type ConflictResolution = 'local' | 'server' | 'merged';

/** A conflict (SPEC 13.5): the local side is the version `sideVersion` on a side branch (its parent is `baseVersion`), and `serverVersion` is the memory's version it was made against. It holds no text. */
export interface ConflictRow extends MirrorFolder {
  id: string;
  memoryId: string;
  baseVersion: string;
  sideVersion: string;
  serverVersion: string;
  createdAt: number;
  resolvedAt: number | null;
  resolution: ConflictResolution | null;
  resolvedVersion: string | null;
}

/**
 * Where an upload item's text comes from, for the list its person reads (#1678). `edit` is a file whose text or tags the person changed in Review, with their name; every other kind is a memory the brain has that the
 * folder does not (a sync writes it), and says who wrote its current version: the person, their agent, an offer they saved, a copy they made or a change they approved. Never any text of the memory.
 */
export interface SyncOrigin {
  by: 'edit' | 'you' | 'agent' | 'offer' | 'copy' | 'review';
  name: string;
  at: number;
  /** Of an edit: the file was uploaded with it, so nothing of it waits. */
  sent?: boolean;
  /** Of an edit: its list was carried out before the file was uploaded, so the edit is held for the sync that uploads it (`settleSyncUpload`). */
  kept?: boolean;
}

/** A file of a first or a paused sync's upload: its name, the memory it was matched to (if any), the secret scan's result (a pattern name, never the matched text), and its record. */
interface NewSyncUploadItem {
  name: string;
  memoryId?: string | null;
  scan?: string | null;
  content: BrainContentIn;
  origin?: SyncOrigin | null;
}

/**
 * What a folder keeps of the first sync its person approved (#1678, SPEC 13.5): the files and memories they left out, which a later sync never uploads or writes, and the versions that hold their Review edits, which a sync
 * writes back to the files without counting them toward the mass-change guard.
 */
export interface SyncFirst {
  leftFiles: string[];
  leftMemories: string[];
  rewrite: string[];
  /** Versions whose file still reads otherwise, by the file's hash: a file of a type a folder with no project cannot hold, changed in Review. The next sync writes such a version over the file. */
  asFile: { version: string; hash: string }[];
  /** The approved first sync was carried out and mirrored nothing, so the folder is not on its first sync although it has no mirror. */
  applied: boolean;
}

/** A first or a paused sync's upload, which is the person's own data. */
export interface NewSyncUpload extends MirrorFolder {
  personId: number;
  kind: 'import' | 'pause';
  items: NewSyncUploadItem[];
}

interface SyncUploadItem {
  pos: number;
  name: string;
  memoryId: string | null;
  /** The hash of `content`, taken after its controls were stripped and with a resource the file had no id for as an empty id, which is how a reporter hashes its file, so an approval matches the file's own hash. */
  hash: string;
  scan: string | null;
  approved: boolean;
  content: BrainContent;
  origin: SyncOrigin | null;
}

export interface SyncUpload extends MirrorFolder {
  id: string;
  personId: number;
  kind: 'import' | 'pause';
  createdAt: number;
  items: SyncUploadItem[];
}

/** How a person resolves a conflict: with either side as it is, or with a text they wrote. */
export type ConflictChoice = 'server' | 'local' | { content: BrainContentIn };

/** The local side of a file that changed on both sides (SPEC 13.5): the memory, its owner, the base version the file was made from, and the file's record. */
export interface NewConflict extends MirrorFolder {
  memoryId: string;
  ownerId: number;
  baseVersion: string;
  content: BrainContentIn;
  author: BrainActor;
}

/** One memory of the set a folder mirrors (SPEC 13.5), with its current version's name and hash, which the plan of a sync compares. */
export interface SyncSetItem {
  memoryId: string;
  /** The current version. */
  versionId: string;
  /** The hash of the current version's content. */
  hash: string;
  name: string;
  state: 'active' | 'flagged';
  /** The project, and null for a Global memory. */
  projectId: number | null;
  /** Whether its owner pinned it. A folder set to Pinned only mirrors these. */
  pinned: boolean;
}

/** A memory folder a reporter planned a sync for, with its person's choices for it (#1411, SPEC 13.5 and 13.8). */
export interface SyncFolderRow extends MirrorFolder {
  personId: number;
  /** What the reporter calls it: the words the console shows ("The podium memory folder"). */
  label: string;
  /** How many memory files the reporter found there at its last plan. */
  files: number;
  /** Whether the reporter found the folder where it was at its last plan. A folder that is not is the console's "Not found where it was". */
  present: boolean;
  /** The project the last plan resolved from the session, and null when there was none. */
  seenProjectId: number | null;
  /** The project the person named for the folder, and null while they did not: it is the one the plan uses before the session's. */
  projectId: number | null;
  includeGlobal: boolean;
  pinnedOnly: boolean;
  /** When the person last chose something for the folder, and null while they never did: then the reporter's own Include Global stands. */
  settingsAt: number | null;
  /** After a re-link, the folder id whose state the reporter takes over, until it says it did. */
  adoptFrom: string | null;
  /** What the person's approval of the first sync left behind. */
  first: SyncFirst;
  seenAt: number;
}

/** What a reporter says of a folder when it plans (#1411): its label, how many files it holds, whether it is there, the project its session resolved, and which of its other folders of the harness are gone. `adopted` is the folder it took the state of. */
export interface SyncFolderNote {
  label: string;
  files: number;
  present: boolean;
  projectId: number | null;
  missing: string[];
  adopted?: string;
}

/** What a person chooses for a folder. A field that is not named is left as it is. */
export interface SyncFolderChange {
  projectId?: number | null;
  includeGlobal?: boolean;
  pinnedOnly?: boolean;
}

/** How large the index of a memory folder would be, for the person to choose with (SPEC 13.5): the files and the bytes of its lines, for every memory of the set and for the pinned ones. */
export interface SyncIndexSize {
  all: { files: number; bytes: number };
  pinned: { files: number; bytes: number };
}

/** A memory whose current version a sync merged by itself, and its person has not looked at (#1411, SPEC 13.5). */
export interface MergeNotice {
  memoryId: string;
  versionId: string;
  createdAt: number;
}

/** A reporter whose person asked it to list its memory files once, for memory mode's first import (#1411, SPEC 13.12). */
export interface ImportAsk {
  reporterKey: string;
  personId: number;
  askedAt: number;
}
