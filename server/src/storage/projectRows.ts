// Projects of the brain (#1396, SPEC 13.3, DECISIONS 82): what the three adapters and the app share about them. A project is found by the name of its
// repository, compared by a key folded here in code and stored in `project_names`; an Admin gives it groups (its members) and maintainers. Nothing in
// this file touches a database: `projectStore.ts` holds the logic over a small set of queries each adapter writes, and the app reads the types from here.
import type { LogRequest } from './brainRows.js';
import { MAX_PAGE_SIZE, DEFAULT_PAGE_SIZE, type ListIn, type Paged, type PageIn } from './rows.js';

/** A name an Admin or a person types, such as a directory's project (SPEC 13.3): letters, digits and hyphens, at most 60. */
const TYPED_NAME_MAX = 60;
export { isRepoName, repoNameOf } from '../../../plugin/core/repoName.js';
import { REPO_NAME_MAX } from '../../../plugin/core/repoName.js';
/** The longest directory a rule can be made for: the longest a key column holds on every database. */
export const DIRECTORY_MAX = 255;
/** The most rules one person can have for one machine, so the list a console reads is bounded. */
export const DIRECTORY_RULES_MAX = 500;
/** The most directories a console is offered to give a rule. */
export const DIRECTORIES_OFFERED = 200;

const TYPED_NAME = /^[A-Za-z0-9-]{1,60}$/;

/** Whether `name` is one a person may type: letters, digits and hyphens, 1 to 60. */
export const isTypedName = (name: string): boolean => TYPED_NAME.test(name);
/** The key a repository name is found by: ASCII only, so the lower case is the same in every database. Call it on a name `isRepoName` accepted. */
export const repoKey = (name: string): string => name.toLowerCase();

export type ProjectErrorCode = 'already-asked' | 'already-maintainer' | 'invalid' | 'not-found' | 'name-taken' | 'last-name' | 'holds-memories' | 'not-a-member' | 'admin-maintainer' | 'over-limit';

/** A refusal of a project call. `owner` names the project that already has a name, for `name-taken`. */
export class ProjectError extends Error {
  constructor(readonly code: ProjectErrorCode, message: string, readonly owner?: { id: number; name: string }) {
    super(message);
  }
}

export const TYPED_NAME_WORDS = `A name is letters, digits and hyphens, 1 to ${TYPED_NAME_MAX} of them.`;
export const REPO_NAME_WORDS = `A repository name is ASCII letters, digits, dots, underscores and hyphens, 1 to ${REPO_NAME_MAX} of them.`;
export const LAST_NAME_WORDS = 'A project keeps at least one repository name.';
export const holdsMemoriesWords = (n: number): string => `It holds ${n} ${n === 1 ? 'memory' : 'memories'}, counting Recently deleted, so it cannot be deleted. Move a repository name to point sessions at another project.`;

/** A project: its id is never reused, its name is the one shown. A rename changes the shown name only. */
export interface ProjectRow {
  id: number;
  name: string;
  createdAt: number;
}

/** What a list of projects shows: the repository names, and counts (a person counts once however many assigned groups they are in). */
export interface ProjectListRow extends ProjectRow {
  names: string[];
  groupCount: number;
  /** The assigned groups' names, by name. */
  groupNames: string[];
  memberCount: number;
  maintainerCount: number;
  /** The maintainers' names, by name. */
  maintainerNames: string[];
  /** The memories the project holds, Recently deleted included. */
  memories: number;
  /** The requests about the project's memories that are still open (#1681). */
  requests: number;
  /** The memories the project keeps (not in Recently deleted), the ones among them that are flagged, and the ones in Recently deleted (#1681). `memories` is kept plus Recently deleted. */
  kept: number;
  flagged: number;
  trashed: number;
}

export interface ProjectDetail extends ProjectListRow {
  /** The names a session's repository is found by, as first written, in the order they were added. */
  repoNames: { name: string; addedAt: number }[];
}

export interface ProjectGroupRow {
  id: number;
  name: string;
  people: number;
  assignedAt: number;
}

/** A member's ask to be a maintainer of a project (#1404): open until `endedAt`, and `howEnded` says how it ended. `madeWhenNoMaintainer` is whether the project had no maintainer when it was made. It holds no text. */
export interface MaintainAsk {
  id: string;
  projectId: number;
  personId: number;
  personName: string;
  createdAt: number;
  endedAt: number | null;
  howEnded: 'appointed' | 'other-appointed' | 'withdrawn' | null;
  madeWhenNoMaintainer: boolean;
}

/** A maintainer: appointed by an Admin, or an Admin who is a member. Either way a member whose token is not revoked. */
export interface ProjectMaintainerRow {
  id: number;
  name: string;
  appointed: boolean;
  admin: boolean;
  /** When an Admin appointed them, and who; null for an Admin who is a maintainer by being a member. */
  appointedAt: number | null;
  appointedBy: string | null;
}

export interface ProjectPick {
  id: number;
  name: string;
}

/** A project as the person who is a member of it sees it. */
export interface MemberProject {
  id: number;
  name: string;
  names: string[];
  maintainer: boolean;
}

/** What gives or takes access to a project (SPEC 13.3, DECISIONS 82), recorded for the notices #1433 sends. It names ids with the names at the time, and outlives them. */
export const PROJECT_CHANGE_KINDS = ['group-assigned', 'group-removed', 'maintainer-appointed', 'maintainer-removed'] as const;
export type ProjectChangeKind = (typeof PROJECT_CHANGE_KINDS)[number];

export interface ProjectChangeRow {
  id: number;
  t: number;
  kind: ProjectChangeKind;
  projectId: number;
  projectName: string;
  groupId: number | null;
  groupName: string | null;
  personId: number | null;
  personName: string | null;
  byId: number | null;
  byName: string;
}

/** The changes of who is in a project's groups that its record keeps: a person put in, taken out, made, revoked, restored or deleted, and a group archived or unarchived. */
export type MembershipAction = 'person-added' | 'person-removed' | 'person-created' | 'person-revoked' | 'person-restored' | 'person-deleted' | 'group-archived' | 'group-unarchived';

/**
 * One line of a project's record, which its maintainers read (#1433, SPEC 13.13, DECISIONS 82): a touch of a project memory (`memory`), a change of who has access to the project (`access`: a group assigned or removed, a maintainer appointed or removed; `membership`: a person put in a group that gives it, taken out of one or created in one) or a join, read and leave alert
 * (`alert`, whose line stays for good). It names people by id with the name now (null when the person is gone) and holds no memory text. A touch of a personal memory is never here: a memory's id is shown only for a
 * project memory, and a memory search, which is a person's own act, is left out. `seq` is the line's own insertion number in its table, which orders two lines of one moment.
 */
export type ProjectRecordRow =
  | { source: 'membership'; seq: number; t: number; action: MembershipAction; groupId: number | null; groupName: string | null; personId: number | null; personName: string | null; byId: number | null; byName: string }
  | { source: 'memory'; seq: number; t: number; act: string; memoryId: string | null; personId: number | null; personName: string | null; agentName: string | null; memoryName: string | null; requestId: string | null; version: number | null; request: LogRequest | null }
  | { source: 'access'; seq: number; t: number; kind: ProjectChangeKind; groupId: number | null; groupName: string | null; personId: number | null; personName: string | null; byId: number | null; byName: string }
  | { source: 'alert'; seq: number; t: number; via: string; groupId: number | null; groupName: string | null; personId: number; personName: string; byId: number | null; byName: string; gainedAt: number; reads: number; memories: number };

export interface DirectoryRuleRow {
  directory: string;
  /** The name a person typed for the directory's project. */
  project: string;
  createdAt: number;
}

export interface SessionProject {
  /** Null when the session started where no project could be told. It keeps that for its life. */
  projectId: number | null;
  name: string | null;
}

/** A session's first report, as the project it keeps for its life is decided from it. */
export interface SessionStart {
  sessionId: string;
  /** The person the session belongs to; null with no sign-in. */
  ownerId: number | null;
  /** The reporter's machine id, or an empty string when it sent none. */
  machineId: string;
  /** The folder the session started in (its project root). */
  root: string;
  /** The name of the repository behind the `origin` remote, or null. */
  origin: string | null;
  now: number;
}

export const PROJECT_SORTS = ['name', 'groups', 'members', 'maintainers', 'memories', 'requests'] as const;
export const PROJECT_GROUP_SORTS = ['name', 'people'] as const;
export const MAINTAINER_SORTS = ['name', 'since'] as const;
export const RULE_SORTS = ['directory', 'project'] as const;

/** The page a list asks for, clamped to what the Admin API allows. */
export function pageIn(p: Partial<PageIn>): PageIn {
  const size = Math.trunc(Number(p.pageSize));
  const page = Math.trunc(Number(p.page));
  return {
    page: Number.isFinite(page) && page >= 1 ? Math.min(page, 1_000_000) : 1,
    pageSize: Number.isFinite(size) && size >= 1 ? Math.min(size, MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE,
  };
}

/** Compares as code units, so every adapter and every run orders names the same way. */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * `rows` sorted by `by` (then by `tiebreak`, so the order is total), cut to the page asked for. A page past the end is the last one that exists, so a list that
 * shrank under an open page still shows rows.
 */
export function pagedOf<T, S extends string>(rows: readonly T[], opts: ListIn<S> & Partial<PageIn>, by: Record<S, (r: T) => string | number>, first: S, tiebreak: (a: T, b: T) => number): Paged<T> {
  const { pageSize } = pageIn(opts);
  const key = (opts.sort && opts.sort in by ? opts.sort : first) as S;
  const sign = opts.dir === 'desc' ? -1 : 1;
  const sorted = [...rows].sort((a, b) => {
    const x = by[key](a);
    const y = by[key](b);
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : compareText(String(x), String(y));
    return c !== 0 ? sign * c : tiebreak(a, b);
  });
  const last = Math.max(1, Math.ceil(sorted.length / pageSize));
  const page = Math.min(pageIn(opts).page, last);
  return { total: sorted.length, page, pageSize, rows: sorted.slice((page - 1) * pageSize, page * pageSize) };
}

/** Whether `q` (a search as typed) is found in any of `texts`, ignoring ASCII case. An empty search finds everything. */
export function found(q: string | undefined, texts: readonly string[]): boolean {
  const t = (q ?? '').trim().slice(0, 100).toLowerCase();
  return t === '' || texts.some((x) => x.toLowerCase().includes(t));
}
