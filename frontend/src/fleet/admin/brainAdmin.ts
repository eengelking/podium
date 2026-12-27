// What Admin > Memories reads from `/api/admin/brain` (#1403, SPEC 13.11): the shapes the server answers with, and the one thing the told reads share, the confirmation a 409 carries. The words and counts are the
// server's; this page shows them and never rebuilds a sentence the person is told.
import { AdminError } from "./adminApi";

/** Another person or project a read tells, since a linked memory's name is theirs (#1850). */
export interface AlsoConfirm {
  scope: "person" | "project";
  whose: string;
  who: { names: string[]; more: number };
  console: string;
  reporter: string;
  sessions: number;
  empty: boolean;
  noSession: boolean;
}

/** What the server says before a told read, on a 409 `confirm`: who will be told, the words they see in the console and in the reporter, and how many live sessions show it. */
export interface ReadConfirm {
  who: { names: string[]; more: number };
  console: string;
  reporter: string;
  sessions: number;
  /** A project with no maintainer: its members and the other Admins are told. */
  empty: boolean;
  /** Someone is told and none of them has a live session, so they see it the next time they open the console or start one. */
  noSession: boolean;
  /** The memory is flagged and the read includes why it was flagged (#1586): the words say so. */
  flagReason?: boolean;
  /** The opened memory is read as a maintainer and tells no one; only the people in `also` are told (#1850). */
  quiet?: boolean;
  /** Who else is told, because the memory links to one of theirs and its name is shown (#1850). */
  also?: AlsoConfirm[];
}

/** The confirmation a refused read carries, or null when the refusal is something else. */
export function confirmOf(e: unknown): ReadConfirm | null {
  if (!(e instanceof AdminError) || e.status !== 409 || e.body?.code !== "confirm") return null;
  return (e.body.confirm as ReadConfirm | undefined) ?? null;
}

/** The server's `code` of a refusal, when it sent one. */
export const codeOfRefusal = (e: unknown): string | null => (e instanceof AdminError && typeof e.body?.code === "string" ? e.body.code : null);

/** Who is told, as the words of a sentence: "Dana", "Dana and Priya", "Dana, Priya and 3 more". */
export function toldNames(w: { names: string[]; more: number }): string {
  const names = w.more > 0 ? [...w.names, `${w.more} more`] : w.names;
  if (names.length < 2) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

type MemoryType = "user" | "feedback" | "project" | "reference";
type MemoryState = "active" | "flagged" | "trashed" | "deleted";

export interface BrainPerson {
  id: number;
  name: string;
  revoked: boolean;
  memories: number;
  trashed: number;
}
export interface BrainPeople {
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  dir: "asc" | "desc";
  rows: BrainPerson[];
  /** Present when there are more people than a count sort reads. */
  counted?: number;
}

/** A memory in a list: where it is and what it says, no body. `trashedAt`, `trashedByName` and `endsAt` are there only for one in Recently deleted. */
export interface ListedMemory {
  id: string;
  type: MemoryType;
  state: MemoryState;
  name: string;
  description: string;
  tags: string[];
  /** Not in a search result, which gives what the table shows. */
  createdAt?: number;
  updatedAt: number;
  checkedAt: number | null;
  project?: { id: number; name: string } | null;
  trashedAt?: number;
  trashedByName?: string | null;
  /** What an Admin typed when deleting it, for one in Recently deleted that has one. */
  trashReason?: string;
  endsAt?: number | null;
  /** For a project's list: who wrote it, and for a member the weight and the last use. */
  writtenByName?: string | null;
  weight?: number;
  lastUsed?: number | null;
  /** For a member Admin's list of a flagged project memory (a maintainer's view, #1586): who flagged it, when and the reason cut at 160 characters. */
  flaggedBy?: { personId?: number; person: string; at: number; reason: string | null }[];
}
export interface PersonMemories {
  person: { id: number; name: string };
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  dir: "asc" | "desc";
  counts: { memories: number; trashed: number };
  rows: ListedMemory[];
  told: { names: string[]; more: number };
  sessions: number;
}
export interface ProjectMemories {
  project: { id: number; name: string };
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  /** The Admin is a member: a maintainer's read, logged, with no notice. */
  member: boolean;
  rows: ListedMemory[];
  told: { names: string[]; more: number };
  /** Present for a search (#1587): the words, and whether the best 50 are not all of what the index found. The rows are then ranked, in no page. */
  search?: { q: string; more: boolean };
}

interface MemoryResource {
  id: string;
  name: string;
  description: string;
  content: string;
}
interface MemoryVersion {
  id: string;
  t: number;
  authorKind: string;
  authorName: string | null;
  current: boolean;
}
/** One memory as an Admin reads it. A purged one has `state: "deleted"` and holds only the record of it. */
interface BrainMemory {
  id: string;
  kind: "personal" | "project";
  state: MemoryState;
  person?: { id: number; name: string } | null;
  project?: { id: number; name: string } | null;
  type?: MemoryType;
  name?: string;
  description?: string;
  body?: string;
  tags?: string[];
  createdAt?: number;
  updatedAt?: number;
  checkedAt?: number | null;
  writtenByName?: string | null;
  resources?: MemoryResource[];
  references?: unknown[];
  weight?: number;
  lastUsed?: number | null;
  trashedAt?: number;
  trashedByName?: string | null;
  trashReason?: string;
  endsAt?: number | null;
  deletedAt?: number | null;
  deletedByName?: string | null;
  /** On a purged memory: what the Admin typed, or null when nobody did. */
  reason?: string | null;
  /** On a purged memory: why the store removed it. */
  code?: "expired" | "person" | "secret" | null;
}

/** What a purged memory's code means, for a record that has no typed reason. */
export const PURGE_CODE_WORDS: Record<string, string> = {
  secret: "Purged for an exposed secret.",
  expired: "Purged when its time in Recently deleted ran out.",
  person: "Purged when its owner was deleted.",
};
/** Another person or project told of the open read, for the red line and the pings (#1850). */
export interface AlsoTold {
  scope: "person" | "project";
  id: number;
  whose: string;
  names: string[];
  more: number;
}

export interface BrainMemoryRead {
  /** The names of the memories the text links to, by ID (#1850). */
  linkNames?: Record<string, string>;
  alsoTold?: AlsoTold[];
  memory: BrainMemory;
  versions?: MemoryVersion[];
  told?: { names: string[]; more: number };
  /** Why it was flagged, to an Admin who has confirmed the read or reads as a maintainer; absent for a memory nobody flagged (#1586). */
  flaggedBy?: { personId: number; person: string; at: number; reason: string | null }[];
}

/** One touch in a memory log or a project's log: who, which agent, when and what act. Never any text. */
interface BrainLogEntry {
  id: number;
  t: number;
  act: string;
  memoryId: string | null;
  personId: number | null;
  agentName: string | null;
  loadedCount: number | null;
  /** The words an Admin searched a project's memories for, only to a maintainer (a member Admin is one): another Admin sees that a search was made and not what for (#1587). */
  query?: string;
}
export interface BrainLog {
  total: number;
  page: number;
  pageSize: number;
  entries: BrainLogEntry[];
}

export interface BrainRecordRow {
  what: "read" | "delete" | "purge";
  scope: "person" | "project";
  aboutId: number;
  about: string;
  admin: string;
  at: number;
  endedAt: number;
  text: string;
  told: string[];
  toldMore: number;
  reason?: string;
}
export interface BrainRecord {
  total: number;
  page: number;
  pageSize: number;
  show: string;
  rows: BrainRecordRow[];
}

export interface BrainSettings {
  on: boolean;
  weights: WeightAmounts | null;
  limits: Record<string, number>;
  /** What each limit takes, from the server: a whole number from `min` to `max`. */
  ranges?: Record<string, LimitRange>;
}
export interface LimitRange {
  min: number;
  max: number;
}
export interface WeightAmounts {
  use: number;
  up: number;
  notRelevant: number;
  down: number;
  useCap: number;
  halfLifeDays: number;
}

/** The words for an act in a memory's log. */
export const ACT_WORDS: Record<string, string> = {
  create: "Created",
  change: "Changed",
  open: "Opened",
  vote: "Voted on",
  flag: "Flagged",
  delete: "Moved to Recently deleted",
  purge: "Purged",
  link: "Linked",
  request: "Asked for a change to",
  approval: "Approved a change to",
  rejection: "Rejected a change to",
  search: "Searched",
  "session-load": "Loaded a session with",
  restore: "Restored",
  check: "Marked as checked",
  pin: "Pinned",
  unpin: "Unpinned",
};
