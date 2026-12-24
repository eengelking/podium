// The pure part of the join, read and leave alert (#1433, SPEC 13.13, DECISIONS 83), shared by every adapter. Nothing here touches a database.
//
// An Admin who gains access to a project, reads and gives the access up within 24 hours would never raise the read notice, because the notice is for an Admin who is not a member. So the server keeps one open
// window for each person and project whose access an Admin's act gave, and raises an alert when the access is given up inside the window with a read between. The 24 hours and the 30 days an alert is shown for
// are constants and never settings. The alert row stays for good, as the record line; it holds names as they were and no text of any memory.

/** How long after the access was given it can be given up and still raise the alert. Not a setting. */
export const ACCESS_ALERT_WITHIN_MS = 24 * 60 * 60 * 1000;
/** How long an alert is shown to the people it is told to; after it only the record line stays. Not a setting. */
export const ACCESS_ALERT_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;
/** The most alerts one person is owed at once. */
export const ACCESS_ALERTS_OWED_MAX = 100;

/** How the access was given: added to a group (`group`) or by the Admin to themselves (`self`), a project assigned to a group (`assign`), a person created in a group (`create`), a group unarchived (`unarchive`), a maintainer appointed (`appoint`). */
export const ACCESS_VIA = ['self', 'group', 'assign', 'create', 'unarchive', 'appoint'] as const;
export type AccessVia = (typeof ACCESS_VIA)[number];

/** The memory log acts that are a read: a full open, a search (the ids it returned) and the load of a session's start. The other acts change a memory or say what happened to it. */
export const ACCESS_READ_ACTS = ['open', 'search', 'session-load'] as const;

/** Why a person is told of an alert: an appointed `maintainer` of the project, an `admin`, or (when the project has no maintainer) a `member`. A person who is several is told once, in this order. */
export type AccessAlertKind = 'maintainer' | 'admin' | 'member';

/** One way a person gained access, as the route says it: the person, the project, how, and which Admin did it. `groupId` and `groupName` name the group when one is involved (the name is the one at the time). */
export interface AccessGain {
  personId: number;
  projectId: number;
  via: AccessVia;
  groupId: number | null;
  groupName: string | null;
  by: { id: number | null; name: string };
}

/** One person and project whose access was given up. */
export interface AccessLoss {
  personId: number;
  projectId: number;
}

/**
 * One alert, as the record line keeps it for good (#1433): who held the access and read (`personId`, the Admin it is about, or a person an Admin created), the project, how it was gained and by which Admin, when it was
 * raised (`t`, the moment the access was given up) and how many reads and memories the memory log counted between. Names are as they were then. The words are the console's.
 */
export interface AccessAlertRow {
  id: number;
  t: number;
  personId: number;
  personName: string;
  projectId: number;
  projectName: string;
  via: AccessVia;
  groupId: number | null;
  groupName: string | null;
  byId: number | null;
  byName: string;
  gainedAt: number;
  /** The reads (opens, searches and session loads) of the person in the project between the gain and the loss. */
  reads: number;
  /** The distinct memories those opens read. */
  memories: number;
}

/** An alert owed to a person, with why they are told. */
export type AccessAlertOwed = AccessAlertRow & { kind: AccessAlertKind };

export interface DbAccessWindow {
  person_id: number;
  project_id: number;
  via: string;
  group_id: number | null;
  group_name: string | null;
  by_id: number | null;
  by_name: string;
  gained_at: number;
}

export interface DbAccessAlert {
  seq: number;
  t: number;
  person_id: number;
  person_name: string;
  project_id: number;
  project_name: string;
  via: string;
  group_id: number | null;
  group_name: string | null;
  by_id: number | null;
  by_name: string;
  gained_at: number;
  read_count: number;
  memory_count: number;
}

export const toAccessAlert = (r: DbAccessAlert): AccessAlertRow => ({
  id: Number(r.seq), t: Number(r.t), personId: Number(r.person_id), personName: r.person_name, projectId: Number(r.project_id), projectName: r.project_name, via: r.via as AccessVia,
  groupId: r.group_id == null ? null : Number(r.group_id), groupName: r.group_name, byId: r.by_id == null ? null : Number(r.by_id), byName: r.by_name,
  gainedAt: Number(r.gained_at), reads: Number(r.read_count), memories: Number(r.memory_count),
});

/**
 * Who is told of an alert (#1433): the project's appointed maintainers, then every Admin, then, when the project has no maintainer (nobody appointed and no Admin among its members), its members. The Admin who did it
 * and the person it is about are never told. A person is told once, as the first of these; the result is in person id order, so every adapter writes the same rows.
 */
export function alertToldFor(x: { exclude: readonly (number | null)[]; maintainers: readonly number[]; admins: readonly number[]; members: readonly number[] }): { personId: number; kind: AccessAlertKind }[] {
  const skip = new Set(x.exclude.filter((id): id is number => id !== null));
  const told = new Map<number, AccessAlertKind>();
  for (const id of x.maintainers) if (!skip.has(id)) told.set(id, 'maintainer');
  for (const id of x.admins) if (!skip.has(id) && !told.has(id)) told.set(id, 'admin');
  const adminSet = new Set(x.admins);
  const hasMaintainer = x.maintainers.some((id) => !skip.has(id)) || x.members.some((id) => adminSet.has(id) && !skip.has(id));
  if (!hasMaintainer) for (const id of x.members) if (!skip.has(id) && !told.has(id)) told.set(id, 'member');
  return [...told].map(([personId, kind]) => ({ personId, kind })).sort((a, b) => a.personId - b.personId);
}
