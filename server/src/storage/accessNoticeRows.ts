// The pure part of the notices of a change to who can read a project (#1433, SPEC 13.13, DECISIONS 83), shared by every adapter. Nothing here touches a database.

/** How long a notice is owed to the people told of it; after that only the record stays. */
export const ACCESS_NOTICE_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
/** The most notices one person is owed at once. */
export const ACCESS_NOTICE_OWED_MAX = 200;

/**
 * What changed: a person put in a group (`person-added`), taken out of one (`person-removed`) or made in one (`person-created`), a person whose token was revoked, restored or who was deleted, a project assigned to a group (`group-assigned`) or
 * taken off one (`group-removed`), a maintainer appointed or removed, and a group archived or unarchived (`group-archived`, `group-unarchived`), which only keeps a line in the record of each project the group gives: those who are told of it are told through the group's own notice.
 */
const ACCESS_NOTICE_ACTIONS = [
  'person-added', 'person-removed', 'person-created', 'person-revoked', 'person-restored', 'person-deleted', 'group-assigned', 'group-removed', 'group-archived', 'group-unarchived', 'maintainer-appointed', 'maintainer-removed',
] as const;
export type AccessNoticeAction = (typeof ACCESS_NOTICE_ACTIONS)[number];

/** Why a person is told: it is their own access (`person`), or they are a `maintainer` of the project, or, when it has none, a `member` or an `admin` in the maintainers' place. A person who is several is told once, as the first. */
export type AccessNoticeKind = 'person' | 'maintainer' | 'member' | 'admin';
export type AccessNoticeSeverity = 'info' | 'warning' | 'critical';

/** One change, as the record keeps it for good: names as they were, ids for people and groups, no text. */
export interface AccessNoticeRow {
  id: number;
  t: number;
  action: AccessNoticeAction;
  projectId: number;
  projectName: string;
  groupId: number | null;
  groupName: string | null;
  /** The one person whose access changed (or whose role did); null when a group's people changed. */
  personId: number | null;
  personName: string | null;
  byId: number | null;
  byName: string;
  /** For a group assigned or removed: how many people gained or lost access. For a person: 1. */
  affected: number;
  /** How many of those lost one way into the project and kept another. */
  kept: number;
  /** For one person who kept access: the group they keep it through. */
  keepsName: string | null;
  /** The `group_changes` line of the same act, so a console shows one notice for a removal from a group that has a channel; null when there is none. */
  changeId: number | null;
}

/** A notice a person is owed. `keepsName` is, for the person whose access changed, the group they still have access through (null when none), and for the others the one person's, when there is one. */
export type AccessNoticeOwed = AccessNoticeRow & { kind: AccessNoticeKind; severity: AccessNoticeSeverity };

/** The severity: Info when access is given or kept, Warning when it is taken from others, Critical for the person's own loss. */
export function accessNoticeSeverity(action: AccessNoticeAction, kind: AccessNoticeKind, keeps: boolean): AccessNoticeSeverity {
  const gives = action === 'person-added' || action === 'person-created' || action === 'person-restored' || action === 'group-assigned' || action === 'maintainer-appointed';
  if (gives || keeps) return 'info';
  if (kind === 'person' && action !== 'maintainer-removed') return 'critical';
  return 'warning';
}

export interface DbAccessNotice {
  seq: number;
  t: number;
  action: string;
  project_id: number;
  project_name: string;
  group_id: number | null;
  group_name: string | null;
  person_id: number | null;
  person_name: string | null;
  by_id: number | null;
  by_name: string;
  affected: number;
  kept: number;
  keeps_name: string | null;
  change_id: number | null;
}

export type DbAccessNoticeOwed = DbAccessNotice & { kind: string; told_keeps_name: string | null };

const num = (v: number | null): number | null => (v == null ? null : Number(v));

export const toAccessNotice = (r: DbAccessNotice): AccessNoticeRow => ({
  id: Number(r.seq), t: Number(r.t), action: r.action as AccessNoticeAction, projectId: Number(r.project_id), projectName: r.project_name, groupId: num(r.group_id), groupName: r.group_name,
  personId: num(r.person_id), personName: r.person_name, byId: num(r.by_id), byName: r.by_name, affected: Number(r.affected), kept: Number(r.kept), keepsName: r.keeps_name, changeId: num(r.change_id),
});
