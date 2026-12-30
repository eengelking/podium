// The browser's side of responding (#206, SPEC 7.1): signing in, reading an ask, answering it, and sending a message.
// Every change carries X-Podium-Respond: 1; the sign-in lives in an HttpOnly cookie the page never sees, and the token
// typed into the form is sent once and never kept (SPEC 7.7).
import type { BrainMode } from "../../../plugin/core/protocol";
import type { ActivityHistoryPage, AskDetail, FileDiffReply, PeerLevel, RecordingGrant, RecordingPage, RespondMe } from "./types";
import type { AdminRead, AdminReading } from "./chatData";
import type { PeerDefaults, PeerLimitsView, PeersRead, RefusedRead } from "./peers";

const BASE = "/api/fleet/respond";

/** A refusal from the server, with its status and body, so the modal can show the matching frame. */
export class RespondError extends Error {
  constructor(
    readonly status: number,
    readonly body: Record<string, unknown>,
  ) {
    super(typeof body.error === "string" ? body.error : `HTTP ${status}`);
  }
}

/** One request to the console's respond or peers routes: the header, the cookie, and a refusal as a RespondError. */
export async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "X-Podium-Respond": "1", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    // not JSON: the status says enough
  }
  if (!res.ok) throw new RespondError(res.status, parsed);
  return parsed as T;
}

const callRespond = <T,>(method: string, path: string, body?: unknown) => call<T>(method, `${BASE}${path}`, body);

/** What the owner's own look at a recording's consent returns (#353), and who replayed it (#1075): the record lines and who is replaying now. Never any text. */
export interface RecordingConsent {
  ok: true;
  grant: RecordingGrant;
  keepHours?: number;
  adminReads?: AdminRead[];
  adminReading?: AdminReading[];
}

/** The Admins replaying the signed-in person's own recorded sessions now, by session id, and the server's clock (#1075). */
export interface RecordingReads {
  ok: true;
  serverTime: number;
  sessions: Record<string, AdminReading[]>;
}

const sessionPath = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}`;

export const respondApi = {
  me: () => callRespond<RespondMe>("GET", "/me"),
  signIn: (name: string, token: string) => callRespond<{ ok: true; name: string; admin: boolean }>("POST", "/sign-in", { name, token }),
  signOut: () => callRespond<{ ok: true }>("POST", "/sign-out"),
  ask: (sessionId: string, askId: string) => callRespond<AskDetail>("GET", `${sessionPath(sessionId)}/asks/${encodeURIComponent(askId)}`),
  answer: (sessionId: string, askId: string, body: Record<string, unknown>) =>
    callRespond<{ ok: true; deliveryId: string }>("POST", `${sessionPath(sessionId)}/asks/${encodeURIComponent(askId)}/answer`, body),
  message: (sessionId: string, body: { text: string } | { command: "clear" | "compact" }) =>
    callRespond<{ ok: true; deliveryId: string; queued: boolean }>("POST", `${sessionPath(sessionId)}/messages`, body),
  /** One file's diff (#319): held until the session's machine answers, so it can take up to 15 seconds. */
  fileDiff: (sessionId: string, path: string, ahead = false) => callRespond<FileDiffReply>("GET", `${sessionPath(sessionId)}/files/diff?path=${encodeURIComponent(path)}${ahead ? "&ahead=1" : ""}`),
  /** The person opened a diff that was loaded ahead (#631), which no request carried; the server logs it. */
  fileDiffOpened: (sessionId: string, path: string) => callRespond<unknown>("POST", `${sessionPath(sessionId)}/files/diff/opened`, { path }),
  /** One page of a loop's stored Activity (#432), oldest first; the owner and the Admin only. `before` is a page's `olderBefore`. */
  activityHistory: (sessionId: string, loop: string, before?: number | null, limit?: number) =>
    callRespond<ActivityHistoryPage>(
      "GET",
      `${sessionPath(sessionId)}/activity-history?loop=${encodeURIComponent(loop)}${before != null ? `&before=${before}` : ""}${limit != null ? `&limit=${limit}` : ""}`,
    ),
  discard: (deliveryId: string) => callRespond<{ ok: true }>("DELETE", `/deliveries/${encodeURIComponent(deliveryId)}`),
  /** One page of a session's recording (#353), oldest first; the owner and an Admin only. `before` is a page's `olderBefore`. */
  recordingPage: (sessionId: string, opts: { before?: number | null; loop?: string | null; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (opts.before != null) q.set("before", String(opts.before));
    if (opts.loop) q.set("loop", opts.loop);
    if (opts.limit != null) q.set("limit", String(opts.limit));
    const qs = q.toString();
    return callRespond<RecordingPage>("GET", `${sessionPath(sessionId)}/recording${qs ? `?${qs}` : ""}`);
  },
  /** The consent as it stands before Start (#353): `grant.consent.owner` says whether the session's reporter allows recording; `keepHours` is the Admin's keep time. */
  recordingConsent: (sessionId: string) => callRespond<RecordingConsent>("GET", `${sessionPath(sessionId)}/recording/consent`),
  /** The Admins replaying the signed-in person's own recorded sessions now, by session (#1075). Content-free. */
  recordingReads: () => callRespond<RecordingReads>("GET", "/recording-reads"),
  /** An Admin's open replay of someone else's session keeps its owner's notice alive; sent every 15 seconds while it is open (#1075). */
  recordingReading: (sessionId: string) => callRespond<{ ok: true }>("POST", `${sessionPath(sessionId)}/recording/reading`),
  /** Chooses the loops to record from now on (#353). */
  recordingStart: (sessionId: string, loops: string[]) => callRespond<{ ok: true; grant: RecordingGrant }>("PUT", `${sessionPath(sessionId)}/recording`, { loops }),
  /** Ends capture and keeps what was recorded. */
  recordingStop: (sessionId: string) => callRespond<{ ok: true; grant: RecordingGrant }>("POST", `${sessionPath(sessionId)}/recording/stop`),
  /** The Admins reading the signed-in person's own sessions now, by kind of read and session (#1073, #1074). Content-free. */
  sessionReads: () => callRespond<SessionReadersReply>("GET", "/session-reads"),
  /** The person's own look at the record of reads of one of their sessions: who read and when, and who reads now. Content-free. */
  sessionReadRecords: (sessionId: string, kind: SessionReadKind) => callRespond<SessionReadRecordsReply>("GET", `${sessionPath(sessionId)}/admin-reads/${kind}`),
  /** An Admin's open read of someone else's session keeps its owner's notice alive; sent every 15 seconds while it is open. Records the read if it has not begun. */
  sessionReading: (sessionId: string, kind: SessionReadKind, loop?: string) => callRespond<{ ok: true }>("POST", `${sessionPath(sessionId)}/admin-reads/${kind}/reading`, loop === undefined ? {} : { loop }),
  /** Every kept read of the words of the signed-in person's own requests, newest first (#1389). Looking marks nothing. */
  requestReads: () => callRespond<{ ok: true; serverTime: number; records: RequestReadRecord[] }>("GET", "/request-reads"),
  /** The lines of these records have been drawn, so the person has seen them. */
  requestReadsSeen: (ids: string[]) => callRespond<{ ok: true; seen: number }>("POST", "/request-reads/seen", { ids }),
  /** Removes the whole recording. */
  recordingDelete: (sessionId: string) => callRespond<{ ok: true; entries: number; bytes: number }>("DELETE", `${sessionPath(sessionId)}/recording`),
};

/** What an Admin reads of a person's session: a waiting ask, or one loop's stored Activity. */
export type SessionReadKind = "ask" | "activity" | "text" | "live";

/** Who reads the person's own sessions now, by kind and session, and the server's clock. */
export interface SessionReadersReply {
  ok: true;
  serverTime: number;
  readers: Partial<Record<SessionReadKind, Record<string, AdminReading[]>>>;
}

export interface SessionReadRecordsReply {
  ok: true;
  serverTime: number;
  adminReads: AdminRead[];
  adminReading: AdminReading[];
}

/** The recording routes (#353). Optional so a test's fake can leave them out; the real one has them. */
type RecordingCalls = "recordingPage" | "recordingConsent" | "recordingReads" | "recordingReading" | "recordingStart" | "recordingStop" | "recordingDelete";

/** One read of the words of a request between the person's own reporters (#1389), as the server gives it: names and times, never the words. */
export interface RequestReadRecord {
  id: string;
  requestId: string;
  admin: string;
  startedAt: number;
  lastSeenAt: number;
  /** Read in the last 30 seconds, until `until` (server clock). */
  live: boolean;
  until: number;
  unseen: boolean;
  what: "message" | "reason";
  from: string;
  to: string;
  level: "see" | "send" | null;
  /** The held message's two session ids; null for a reason. */
  sessions: [string, string] | null;
  /** The words after "Dana (an Admin) is ". */
  doing: string;
  /** The words after "Dana (an Admin) ". */
  did: string;
}

/** The session-read routes (#1073, #1074, #1389). Optional so a test's fake can leave them out; the real one has them. */
type SessionReadCalls = "sessionReads" | "sessionReadRecords" | "sessionReading" | "requestReads" | "requestReadsSeen";

/** The browser's side of responding. `fileDiff`, `activityHistory` and the recording calls are optional so a test's fake can leave them out; the real one has them. */
export type RespondApi = Omit<typeof respondApi, "fileDiff" | "fileDiffOpened" | "activityHistory" | RecordingCalls | SessionReadCalls> & Partial<Pick<typeof respondApi, "fileDiff" | "fileDiffOpened" | "activityHistory" | RecordingCalls | SessionReadCalls>>;

/**
 * My reporters (#347, #415, SPEC 7.1 "Browser routes for orchestrator messaging"): on the same router and sign-in as
 * responding, so a change carries the same header. Each acts on the signed-in person's own reporters only.
 */
export const peersApi = {
  read: () => callRespond<PeersRead>("GET", "/peers"),
  /** The person's own reporters the server refused for signing in with a token over plain HTTP (#684). Needs no messaging. */
  refused: () => callRespond<RefusedRead>("GET", "/peers/refused"),
  setRight: (from: string, to: string, level: PeerLevel) => callRespond<{ ok: true }>("PUT", "/peers/rights", { from, to, level }),
  /** The owner's defaults, and their stricter `limits` (#436): a number at most the Admin's, or null to use the Admin's. */
  setDefaults: (patch: Partial<Pick<PeerDefaults, "trust" | "onRequest" | "newSend">> & { limits?: Partial<Record<keyof PeerLimitsView, number | null>> }) =>
    callRespond<{ ok: true; defaults: PeerDefaults }>("PUT", "/peers/defaults", patch),
  /** The owner gives or takes back an Admin's say to respond to their sessions on one reporter (#1251). */
  setAdminRespond: (key: string, allow: boolean) => callRespond<{ ok: true; adminRespond: boolean }>("PUT", `/peers/reporters/${encodeURIComponent(key)}/admin-respond`, { allow }),
  answer: (requestId: string, answer: "allow" | "decline" | "deliver") => callRespond<{ ok: true; outcome: string | null }>("POST", `/peers/requests/${encodeURIComponent(requestId)}`, { answer }),
};

export type PeersApi = typeof peersApi;

/** A folder the person gave a project, and when (#1396). */
export interface DirectoryRule {
  directory: string;
  project: string;
  createdAt: number;
}
/** One reporter's directory rules, and the directories its sessions started in with no remote and no rule yet. */
export interface DirectoryRules {
  rules: { total: number; page: number; pageSize: number; rows: DirectoryRule[] };
  unruled: { total: number; rows: string[] };
}

/**
 * The projects of the brain, for the signed-in person's own reporters (#1396, SPEC 13.11). A directory with no git remote belongs to no project until the person names one
 * here, and what they name applies to sessions that start after it. It is the person's own data: there is no Admin route to it.
 */
export const brainApi = {
  /** The projects the person is a member of, for the names a directory can be given. */
  projects: () => callRespond<{ projects: { id: number; name: string }[] }>("GET", "/brain/projects"),
  rules: (reporterKey: string, opts: { sort?: string; dir?: string; page?: number; pageSize?: number } = {}) => {
    const q = Object.entries(opts)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
      .join("&");
    return callRespond<DirectoryRules>("GET", `/brain/projects/access/${encodeURIComponent(reporterKey)}${q ? `?${q}` : ""}`);
  },
  setRule: (reporterKey: string, directory: string, name: string) => callRespond<{ ok: true } & DirectoryRule>("PUT", `/brain/projects/access/${encodeURIComponent(reporterKey)}`, { directory, name }),
  removeRule: (reporterKey: string, directory: string) => callRespond<{ ok: true; removed: boolean }>("DELETE", `/brain/projects/access/${encodeURIComponent(reporterKey)}?directory=${encodeURIComponent(directory)}`),
};

export type BrainApi = typeof brainApi;

/** One of the person's reporters, as the brain's switches see it (#1395, SPEC 13.1). */
export interface BrainReporter {
  key: string;
  machine: string;
  os: string | null;
  version: string;
  /** What the machine allows (`brain` option), as the reporter last said; null when it has not said since the server started, or it is too old to have the option. */
  option: BrainMode | null;
  /** The mode the person chose for it, `sync` until they pick: kept while the brain is off. */
  mode: Exclude<BrainMode, "off">;
  /** Whether the person turned the brain on for it: off until they do. */
  on: boolean;
  /** What its agents may do with memories: `read` finds them, `readwrite` also saves. Kept while the brain is off (#1401). */
  access: BrainAccessLevel;
  /** What its sessions do now: the lowest of the Admin's switch, the machine's option and the person's mode. */
  effective: BrainMode;
  /** What the person chose for the sync of its memory folders (#1411): off until they choose. */
  syncDirection: SyncDirection;
  /** The person asked this machine to list its memory files once, and it has not yet (memory mode's first import, #1411). */
  importAsked: boolean;
  /** How many saved changes waited in its outbox at its last report, which the warning before the brain is turned off names (#1689). */
  outbox: number;
  /** The brain works for it and the person chose Read and write: what the Maintainer tab depends on. */
  canWrite: boolean;
  /** What it last said of its offline copy, outbox and status line (#1693), or null when it never has. */
  status: BrainReporterState | null;
  /** Only `reporting` is live. */
  state: "reporting" | "idle" | "silent" | "restart";
  lastSeenAt: number;
  /** The server refuses it now (#684), so nothing about it can be changed until it connects again. */
  refused?: boolean;
  /** The harness whose reporter it is, when the server knows one. */
  harness?: "claude-code" | "opencode" | null;
  /** The ids of its memory folders that need the person, for the Brain cell (#1693): the person's own only. */
  folders?: { moved: string[]; first: string[]; noproject: string[] };
}

export type BrainOutboxKind = "create" | "save" | "request";

/** A reporter's own last word on its brain (#1693). The names are memory names, read by its person only. */
export interface BrainReporterState {
  /** The status line its sessions show, or null when the person turned the line off or none was sent. */
  line: string | null;
  copy: { at: number; memories: number } | null;
  waiting: number;
  /** The first of the waiting changes, at most 100. */
  outbox: { name: string; kind: BrainOutboxKind; at: number; project?: string }[];
  reportedAt: number;
}

/** How a reporter syncs its memory folders: not at all, only from the brain to the files, or both ways (#1408). */
export type SyncDirection = "off" | "pull" | "both";

/** What the person lets the agents of one reporter do with memories (#1401). */
export type BrainAccessLevel = "read" | "readwrite";

/** What My reporters needs for the brain: the Admin's switch, the person's reporters, and the projects they maintain with the reporters whose agents may act in them. */
export interface BrainAccess {
  on: boolean;
  reporters: BrainReporter[];
  /** The search index is being built, so memory tools answer that search is back shortly (#1693). */
  indexing: boolean;
  /** The server's clock, which times each reporter's `lastSeenAt`. */
  serverTime: number;
  /** The projects the person is a maintainer of, by name. */
  projects: { id: number; name: string }[];
  /** The reporter and project pairs whose agents the person allowed to act as maintainer. */
  agents: { reporterKey: string; projectId: number }[];
  /** The names of the projects the person is a member of and does not maintain. */
  others: string[];
}

export const brainSwitchesApi = {
  access: () => callRespond<BrainAccess>("GET", "/brain/access"),
  /** Chooses the mode and turns the brain on. */
  setMode: (reporterKey: string, mode: Exclude<BrainMode, "off">) => callRespond<{ ok: true; mode: Exclude<BrainMode, "off">; on: boolean }>("PUT", `/brain/access/${encodeURIComponent(reporterKey)}`, { mode }),
  /** Turns the brain on or off. Off resets the mode to Sync and the folder sync to Off. */
  setOn: (reporterKey: string, on: boolean) => callRespond<{ ok: true; mode: Exclude<BrainMode, "off">; on: boolean }>("PUT", `/brain/access/${encodeURIComponent(reporterKey)}`, { on }),
  /** Chooses Read or Read and write; `turnOn` also turns the brain on, for a choice made while it is off. */
  setAccess: (reporterKey: string, access: BrainAccessLevel, turnOn: boolean) =>
    callRespond<{ ok: true; mode: Exclude<BrainMode, "off">; on: boolean; access: BrainAccessLevel }>("PUT", `/brain/access/${encodeURIComponent(reporterKey)}`, turnOn ? { access, on: true } : { access }),
  /** Chooses how its memory folders sync. */
  setSyncDirection: (reporterKey: string, syncDirection: SyncDirection) => callRespond<{ ok: true; syncDirection: SyncDirection }>("PUT", `/brain/access/${encodeURIComponent(reporterKey)}`, { syncDirection }),
  /** Asks the machine in memory mode to list its memory files once, for the person to approve in Import, or takes the ask back (#1411, SPEC 13.12). */
  importAsk: (reporterKey: string, ask: boolean) => callRespond<{ ok: true; asked: boolean }>("PUT", "/brain/sync/import-ask", { reporterKey, ask }),
  setAgent: (reporterKey: string, projectId: number, allow: boolean) => callRespond<{ ok: true; allow: boolean }>("PUT", `/brain/access/${encodeURIComponent(reporterKey)}/agents/${projectId}`, { allow }),
};

export type BrainSwitchesApi = typeof brainSwitchesApi;

/** One replaced credential: what an Admin did, when, and the first use of the new one. Content-free (#1434). */
export interface CredentialRecord {
  id: string;
  kind: "token_rotated" | "token_issued" | "config_reissued";
  at: number;
  byName: string;
  firstUsedAt: number | null;
  /** Where a first reporter connection came from; null for a console sign-in. */
  firstUsedDetail: string | null;
}

/** What My reporters shows of replaced credentials: the notices owed (the person's own and those of people in projects they maintain, 30 days) and the person's own history, a page at a time. */
export interface CredentialsRead {
  serverTime: number;
  notices: (CredentialRecord & { personName: string; mine: boolean; projects: string[] })[];
  history: { total: number; page: number; pageSize: number; rows: CredentialRecord[] };
}

export const credentialsApi = {
  read: (page: number, pageSize: number) => callRespond<CredentialsRead>("GET", `/credentials?page=${page}&pageSize=${pageSize}`),
};

export type CredentialsApi = typeof credentialsApi;

/** One change to a group's channel the signed-in person is owed a notice of (#1488). Names and a time only, never a message. `closeOnly` is the person who was removed: closing it is all they can do. */
export interface GroupNoticeView {
  id: number;
  groupId: number;
  group: string;
  action: "added" | "removed" | "revoked" | "restored" | "archived" | "unarchived" | "delete_requested" | "delete_approved" | "delete_refused" | "delete_expired" | "deleted";
  /** Only a permanent delete's (#1496): the Admins who had approved (`approved`) of those asked (`of`), how many Admins there were when it was asked, and when it lapses. Counts and a time, never a name or text. */
  detail?: { approved: number; of: number; admins: number; expiresAt: number };
  /** Where a request is answered, as the server names it: `Admin > Archived channels`. */
  link?: string;
  /** Who was added, removed, revoked or restored; null for an archive and for a person since deleted. */
  personName: string | null;
  byName: string;
  byAdmin: boolean;
  at: number;
  /** For a current member, for the person removed, or for an Admin told of an archive. */
  kind: "member" | "removed" | "admin";
  severity: "info" | "warning" | "critical";
  closeOnly: boolean;
  /** Whether the group has a channel: one of fewer than two people has none, and its words do not speak of one (#1433). Absent from an older server, which means it has. */
  hasChannel?: boolean;
}

export interface GroupNoticesRead {
  ok: true;
  serverTime: number;
  total: number;
  /** Oldest first, the newest 100. */
  notices: GroupNoticeView[];
}

export const groupNoticesApi = {
  read: () => callRespond<GroupNoticesRead>("GET", "/group-notices"),
  /** Acknowledges a notice; for the person removed the same call closes it. */
  acknowledge: (id: number) => callRespond<{ ok: true }>("POST", `/group-notices/${id}/acknowledge`),
};

export type GroupNoticesApi = typeof groupNoticesApi;

/** One change to who can read a project that the signed-in person is told of (#1433, SPEC 13.13). Words and names only, never a memory. */
export interface AccessNoticeView {
  /** The notice's own id. A combined notice has the first of its ids. */
  id: number;
  /** Every access notice this one stands for: a removal from a group that gave several projects is one notice. */
  ids: number[];
  at: number;
  action: string;
  /** Why the person is told: their own access, or they maintain the project, or they are a member or an Admin of one with no maintainer. */
  kind: "person" | "maintainer" | "member" | "admin";
  severity: "info" | "warning" | "critical";
  projectId: number;
  project: string;
  groupId: number | null;
  group: string | null;
  person: string | null;
  by: string;
  byAdmin: boolean;
  affected: number;
  kept: number;
  keepsName: string | null;
  /** The notice in words, without the time. */
  text: string;
  /** For a removal from a group that has a channel: the group notice that closing this one acknowledges. */
  acknowledge: number | null;
}

/** The join, read and leave alert (#1433): Critical, with a `stays` line, and nobody dismisses it. `head` is the bold part and `rest` the plain part of `text`. */
export interface AccessAlertView {
  id: number;
  at: number;
  kind: string;
  severity: "critical";
  project: string;
  projectId: number;
  /** The Admin the alert is about. */
  person: string;
  by: string;
  via: string;
  group: string | null;
  gainedAt: number;
  reads: number;
  memories: number;
  head: string;
  rest: string;
  text: string;
  stays: string;
  dismissible: false;
  /** When it stops being shown as an alert: its record line stays. */
  until: number;
}

/** An Admin's read of a project's memory log, or of a session shown its memories, told to the maintainers (the members and other Admins when there is none) (#1433). `text` is the server's sentence, never rebuilt here. */
export interface ProjectReadView {
  thread: string;
  projectId: number;
  project: string;
  admin: string;
  startedAt: number;
  /** For a live read: when it lapses unless the Admin reads on. */
  until: number;
  /** For an ended read: when the Admin last read. */
  endedAt: number;
  severity: "critical" | "info";
  text: string;
}

export interface AccessNoticesRead {
  ok: true;
  serverTime: number;
  notices: AccessNoticeView[];
  alerts: AccessAlertView[];
  projectReads?: { live: ProjectReadView[]; ended: ProjectReadView[] };
}

/** An Admin reads a group channel the person is in now (Critical until `until` unless the Admin reads on). */
export interface GroupChannelReadLive {
  groupId: number;
  group: string;
  admin: string;
  since: number;
  until: number;
  severity: "critical";
  text: string;
}

/** A read that ended and the person has not closed: Info. */
export interface GroupChannelReadEnded {
  groupId: number;
  group: string;
  admin: string;
  startedAt: number;
  endedAt: number;
  severity: "info";
  text: string;
}

export interface GroupChannelReadsRead {
  ok: true;
  serverTime: number;
  live: GroupChannelReadLive[];
  ended: GroupChannelReadEnded[];
}

/** One line of a project's record for its maintainers (#1433): names, counts and times, never a memory's text. */
export type ProjectRecordLine =
  | { source: "membership"; seq: number; t: number; action: string; groupId: number | null; groupName: string | null; personId: number | null; personName: string | null; byId: number | null; byName: string }
  | { source: "memory"; seq: number; t: number; act: string; memoryId: string | null; personId: number | null; personName: string | null; agentName: string | null; memoryName?: string | null; memoryOpenable?: boolean; version?: number | null; request?: LogRequest | null }
  | { source: "access"; seq: number; t: number; kind: string; groupId: number | null; groupName: string | null; personId: number | null; personName: string | null; byId: number | null; byName: string }
  | { source: "alert"; seq: number; t: number; via: string; groupId: number | null; groupName: string | null; personId: number; personName: string; byId: number | null; byName: string; gainedAt: number; reads: number; memories: number; head: string; rest: string; text: string; active: boolean };

/** One ask to maintain a project, newest first in the log (#1404, board Q21): who made it, when, and how it ended (`asked` while it is open). Names and times only. */
export interface AskLine {
  id: number;
  personId: number;
  person: string;
  askedAt: number;
  endedAt: number | null;
  outcome: "asked" | "appointed" | "other-appointed" | "withdrawn";
  madeWhenNoMaintainer: boolean;
}

export interface ProjectRecordRead {
  ok: true;
  serverTime: number;
  project: string;
  total: number;
  page: number;
  pageSize: number;
  rows: ProjectRecordLine[];
  /** The ask history, paged by its own `askPage` and `askPageSize`. */
  asks: { total: number; page: number; pageSize: number; rows: AskLine[] };
}

export const accessNoticesApi = {
  read: () => callRespond<AccessNoticesRead>("GET", "/access-notices"),
  channelReads: () => callRespond<GroupChannelReadsRead>("GET", "/group-channel-reads"),
  /** The person closed the notice of a read that ended: it is not told again. */
  seen: (r: { groupId: number; admin: string; startedAt: number }) => callRespond<{ ok: true }>("POST", "/group-channel-reads/seen", r),
  /** The person closed the notice of a project read that ended: it is not told again. */
  projectSeen: (r: { thread: string; admin: string; startedAt: number }) => callRespond<{ ok: true }>("POST", "/project-reads/seen", r),
  /** Closes the group notice a combined removal notice stands for. */
  acknowledge: (id: number) => callRespond<{ ok: true }>("POST", `/group-notices/${id}/acknowledge`),
  /** The record of one project, for its maintainers (403 `not-a-maintainer` for anyone else). */
  record: (projectId: number, page: number, pageSize: number, askPage = 1, askPageSize = 25) =>
    callRespond<ProjectRecordRead>("GET", `/brain/projects/${projectId}/record?page=${page}&pageSize=${pageSize}&askPage=${askPage}&askPageSize=${askPageSize}`),
};

export type AccessNoticesApi = typeof accessNoticesApi;

/** An Admin's read of the person's own memories, live or ended, as the server words it (#1403). `text` is the server's sentence, never rebuilt here. */
export interface MemoryReadNotice {
  thread: string;
  admin: string;
  startedAt: number;
  /** For a live read: when it lapses unless the Admin reads on. */
  until: number;
  /** For an ended read: when the Admin last read. */
  endedAt: number;
  severity: "critical" | "info";
  text: string;
}
/** An Admin's delete or purge of one of the person's memories, Critical until the person closes it. `at` is what closing it names as the start. */
export interface MemoryActNotice {
  id: string;
  kind: string;
  admin: string;
  at: number;
  severity: "critical";
  text: string;
  thread: string;
}
export interface MemoryNoticesRead {
  ok: true;
  serverTime: number;
  live: MemoryReadNotice[];
  ended: MemoryReadNotice[];
  acts: MemoryActNotice[];
}

/** What Admins did to the signed-in person's own memories (#1403): the reads now and after, and the deletes and purges. There is no setting that turns it off. */
export const memoryNoticesApi = {
  read: () => callRespond<MemoryNoticesRead>("GET", "/brain/admin-reads"),
  /** The person closed the notice of a read that ended, or of a delete or purge (its `startedAt` is the act's `at`). */
  seen: (r: { thread: string; admin: string; startedAt: number }) => callRespond<{ ok: true }>("POST", "/brain/admin-reads/seen", r),
};
export type MemoryNoticesApi = typeof memoryNoticesApi;

/** A memory as My memories' lists draw it (#1402, SPEC 13.11): no body. */
/**
 * The chat source of a memory made from a pin (#1515). Ids and times, never the message. A reader who does not read the conversation (#1647) gets only `removedAt`: no message, thread or time, and no
 * `sourceWhere` or `pinnedBy` beside it.
 */
interface MemorySource {
  messageId?: string;
  thread?: string | null;
  at?: number | null;
  removedAt: number | null;
}

/** Who deleted a memory: you, your agent, a review you approved, an Admin, or another person (a maintainer). */
export type TrashedByKind = "you" | "agent" | "review" | "admin" | "person";

export interface MemoryListRow {
  id: string;
  /** Where a memory made from a pin came from (#1515): the message and its thread, when, and the "chat removed" mark. Absent from an older server and on a memory not made from a pin. */
  source?: MemorySource | null;
  sourceWhere?: string;
  heldByPin?: boolean;
  shared?: boolean;
  kind: "personal" | "project";
  projectId: number | null;
  type: "user" | "feedback" | "project" | "reference";
  state: "active" | "flagged" | "trashed";
  name: string;
  description: string;
  tags: string[];
  pinned: boolean;
  createdAt?: number;
  updatedAt: number;
  lastUsed: number | null;
  checkedAt: number | null;
  weight: number;
  writtenByName: string;
  trashedAt?: number;
  trashedByName?: string | null;
  /** Who deleted it, as a kind (#1679). */
  trashedByKind?: TrashedByKind;
  trashReason?: string;
  endsAt?: number;
  /** How many different people flagged a project memory, and whether that holds it back from members: sent to the project's maintainers only (#1404). */
  flaggers?: number;
  hidden?: boolean;
  /** The current version, which a change from the list names (#1674). Absent from an older server. */
  version?: string | null;
  /** The reader has a flag of their own on it, which "Clear my flag…" clears (#1675). Absent from an older server. */
  myFlag?: boolean;
  /** The reader wrote it: their own personal memory, or a project memory they or their agent wrote. Absent from an older server and from a search row. */
  mine?: boolean;
  /** At least one vote on it is a down vote. */
  votedDown?: boolean;
  /** A project memory with an open request to change or remove it. */
  changeWaiting?: boolean;
  /** An Admin who is not a member is reading this project's memories now, and the maintainers are told (#1433). */
  adminReading?: boolean;
  /** A line of the text around a search word that only the text holds, on a search row. */
  snippet?: string;
}

export interface MemoryListPage {
  ok: true;
  total: number;
  page: number;
  pageSize: number;
  sort: string;
  rows: MemoryListRow[];
}

export interface MemoryFilters {
  project?: number | "global";
  kind?: "personal" | "project";
  type?: string;
  tag?: string;
  sort?: "changed" | "created" | "used" | "weight";
  page?: number;
  pageSize?: number;
}

/** One health card of "Might be stale or wrong": a project's (or Global's) memories the person reads, and how many of them each stat names. */
export interface OverviewHealthRow {
  /** The project, and null for Global. */
  id: number | null;
  name: string;
  memories: number;
  /** Not checked in 90 days, or never checked. */
  stale: number;
  /** At least one down vote. */
  down: number;
  /** No agent has opened the text. */
  never: number;
  flagged: number;
}

/** One row of "What changed". */
export interface OverviewChangedRow {
  id: string;
  name: string;
  kind: "personal" | "project";
  /** The project, and null for Global. */
  projectId: number | null;
  /** The current version: the version dialog opens it in diff mode against the one before. */
  version: string | null;
  changedAt: number;
  /** Who wrote the change, by the name they had then. */
  by: string;
  /** `person`, `agent`, `request` or `review`. */
  byKind: string;
  /** The person wrote it themselves. */
  byYou: boolean;
}

/** What waits on the person: the six tiles, and `total` is what the menu's Overview shows. `requests` is the nav's Requests count. */
interface OverviewNeeds {
  requests: number;
  offers: number;
  conflicts: number;
  imports: number;
  paused: number;
  review: number;
  total: number;
}

/** What `GET /brain/overview?dashboard=1` adds to the plain overview (#1673), and is the one call that records the visit. Only the dashboard asks for it. */
export interface MemoryOverviewDashboard {
  since: {
    /** Memories the person reads that changed after the last visit, by anyone: the same ones the list filter shows. 0 on a first visit. */
    changed: number;
    /** Uses of the person's memories on the days after the last visit's day. */
    uses: number;
    /** Current votes on the person's own memories made since the last visit, by anyone. */
    votes: { up: number; down: number };
    /** Up to six, newest first; `changed` is the total. */
    rows: OverviewChangedRow[];
  };
  /** The last 30 UTC days, oldest first and today last, none left out; `day` is the day's start (ms). `use` counts uses of the person's own memories, `notRelevant` marks "not relevant". */
  usage: { day: number; use: number; notRelevant: number }[];
  health: {
    /** One per project of the person's, in the order of `projects`. */
    projects: OverviewHealthRow[];
    global: OverviewHealthRow;
    /** The sum of the projects and Global. */
    total: Omit<OverviewHealthRow, "id" | "name">;
    /** More memories than the list reads at once (1000): the figures are of the newest ones. */
    truncated: boolean;
  };
}

/**
 * The plain overview, which the menu reads on every page and which writes nothing. `needs` and `lastVisit` (the visit the person was last shown, null for a first one) come with it; `since`, `usage` and `health` only with `?dashboard=1`,
 * which also records the visit. A current server always sends `needs` and `lastVisit`, and they are optional here only for an older server and for fixtures.
 */
export interface MemoryOverview extends Partial<MemoryOverviewDashboard> {
  ok: true;
  needs?: OverviewNeeds;
  /** The end of the person's visit before this one (ms), null for a first visit: "since your last visit" and the list's "Changed since your last visit" filter (rows whose `updatedAt` is later). */
  lastVisit?: number | null;
  /** The search index is being built: the list's search is off until it is ready (#1674). Absent from an older server. */
  indexing?: boolean;
  projects: { id: number; name: string; maintainer: boolean; personal: number; shared: number }[];
  global: number;
  trash: number;
  /** How many tags Settings > Tags lists, which its menu item shows (#1689). Absent from an older server. */
  tags?: number;
}

/** One tag of Settings > Tags (#1689): the memories with it that a rename or delete changes (`yours`), the rest the person reads, and their projects (a null id is Global). */
export interface MemoryTag {
  tag: string;
  yours: number;
  others: number;
  projects: { id: number | null; name: string }[];
}

/** One version's content, for the version dialog. `type` and `resources` are there when the server sends them, and the Changes view then says what they changed too. */
export interface MemoryVersionText {
  id: string;
  t: number;
  authorName: string;
  authorKind?: string;
  name: string;
  description: string;
  body: string;
  tags: string[];
  type?: string;
  resources?: { id?: string; name: string; description: string; content: string }[];
}

export interface MemoryDetail {
  ok: true;
  memory: {
    id: string;
    source?: MemorySource | null;
    sourceWhere?: string;
    heldByPin?: boolean;
    shared?: boolean;
    /** False for a memory another person pinned and shared in a conversation the reader is in (#1515): read only. */
    mine?: boolean;
    /** Who pinned it and when, while it is pinned, for a reader of its conversation (#1515, #1647). */
    pinnedBy?: { id: number | null; name: string; at: number };
    kind: "personal" | "project";
    project: { id: number; name: string } | null;
    type: MemoryListRow["type"];
    state: MemoryListRow["state"];
    name: string;
    description: string;
    body: string;
    tags: string[];
    pinned: boolean;
    version: string;
    createdAt: number;
    updatedAt: number;
    lastUsed: number | null;
    checkedAt: number | null;
    checkedByName: string | null;
    writtenByName: string;
    resources: { id: string; name: string; description: string; content: string }[];
    references: { kind: string; value: string }[];
    weight: number;
    trashedAt?: number;
    trashedByName?: string | null;
    trashedByKind?: TrashedByKind;
    trashReason?: string;
    endsAt?: number;
    /** The living memory that replaces this deleted one, which Compare the two sets it against (#1679). */
    duplicateOf?: { id: string; name: string };
  };
  links: { id: string; kind: "related" | "supersedes"; direction: "to" | "from"; memoryId: string; name: string; description: string }[];
  /** `label` is what the version changed ("Tags added errors", "Edited by an agent"), where the server says; the page words it itself from the author when it does not. */
  versions: { id: string; t: number; authorKind: string; authorName: string; current: boolean; label?: string }[];
  /** `up` and `down` are how many people voted each way, for Details > Votes. */
  votes: { mine: { reason: string; t: number } | null; up: number; down: number; count: number; uses: number };
  adminReading: { admin: string; since: number; until: number }[];
  /** How many different people flagged it, for every reader; the Admin's limit that hides a project memory; and, for the owner of a personal memory and the maintainers of a project one only, who flagged it, when and why (#1586; a member never gets them). */
  flags: number;
  flagsToHide: number;
  flaggedBy?: { personId: number; person: string; at: number; reason?: string | null }[];
  /** The reader has a flag of their own on it, which they may clear (#1675). */
  canClearMyFlag?: boolean;
  /** The reader may clear every flag on it: the owner of a personal memory, a maintainer of a project one, when it has any. */
  canClearFlags?: boolean;
}

/** What the log says of a request (#1680): its kind, how it ends and who sent it, the versions it moved between and a rejection's reason. */
export interface LogRequest {
  action: "add" | "update" | "remove" | "link";
  outcome: "sent" | "approved" | "rejected" | "stale" | "withdrawn";
  sender: string;
  fromVersion: number | null;
  toVersion: number | null;
  reason: string | null;
}

/** One entry of the memory log: who, when and what, never any text. The names are absent for an Admin who is not a member of the memory's project. */
export interface MemoryLogEntry {
  id: number;
  t: number;
  act: string;
  memoryId: string | null;
  personId: number | null;
  agentId?: string | null;
  agentName: string | null;
  loadedCount?: number | null;
  memoryName?: string | null;
  memoryOpenable?: boolean;
  personName?: string | null;
  machine?: string | null;
  request?: LogRequest | null;
  /** The reason a flag was cleared, in My log and a memory's Log only. */
  clearReason?: string | null;
}

export interface MemoryLogPage {
  ok: true;
  total: number;
  page: number;
  pageSize: number;
  entries: MemoryLogEntry[];
}

export interface MemoryEdit {
  version: string;
  name?: string;
  description?: string;
  body?: string;
  type?: string;
  tags?: string[];
  resources?: { id?: string; name?: string; description?: string; content?: string }[];
}

const query = (o: Record<string, unknown>): string => {
  const q = Object.entries(o)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  return q ? `?${q}` : "";
};
const mem = (id: string) => `/brain/memories/${encodeURIComponent(id)}`;

/**
 * My memories (#1402, SPEC 13.8 and 13.11): the signed-in person's own memories and those of their projects. A change sends the version the person saw. The text of a memory is data: it is drawn as text and never as markup.
 * `search` is a POST so that no query term is in a URL or a log.
 */
export const memoriesApi = {
  /** The plain call is cheap and read-only (the menu, the lists); `dashboard` adds what the Overview shows and notes the visit (#1673). */
  overview: (dashboard = false) => callRespond<MemoryOverview>("GET", dashboard ? "/brain/overview?dashboard=1" : "/brain/overview"),
  list: (f: MemoryFilters = {}) => callRespond<MemoryListPage>("GET", `/brain/memories${query({ ...f })}`),
  /** Every memory of a project or Global with what the list's filters need (#1674): the page filters, sorts and pages them itself. `truncated` says the server stopped at its most. */
  listAll: (f: Pick<MemoryFilters, "project" | "kind" | "type" | "tag"> = {}) => callRespond<{ ok: true; total: number; truncated: boolean; rows: MemoryListRow[] }>("GET", `/brain/memories${query({ ...f, view: "list" })}`),
  search: (b: { query: string; type?: string; kind?: string; tags?: string[]; cursor?: string; limit?: number; project?: number | "global" }) =>
    callRespond<{ ok: true; more: boolean; cursor: string | null; rows: MemoryListRow[] }>("POST", "/brain/memories/search", b),
  tags: () => callRespond<{ ok: true; tags: MemoryTag[] }>("GET", "/brain/tags"),
  /** Changes every memory of the person's with the tag; `failed` could not be changed and still have it. */
  renameTag: (from: string, to: string) => callRespond<{ ok: true; changed: number; failed: number }>("POST", "/brain/tags/rename", { from, to }),
  deleteTag: (tag: string) => callRespond<{ ok: true; changed: number; failed: number }>("POST", "/brain/tags/delete", { tag }),
  trash: (page = 1, pageSize = 50) => callRespond<MemoryListPage>("GET", `/brain/trash${query({ page, pageSize })}`),
  get: (id: string) => callRespond<MemoryDetail>("GET", mem(id)),
  version: (id: string, versionId: string) => callRespond<{ ok: true; version: MemoryVersionText }>("GET", `${mem(id)}/versions/${encodeURIComponent(versionId)}`),
  edit: (id: string, e: MemoryEdit) => callRespond<{ ok: true; id: string; version: string; changed: boolean }>("PUT", mem(id), e),
  remove: (id: string, version: string) => callRespond<{ ok: true; id: string; trashedAt: number; endsAt: number }>("DELETE", `${mem(id)}${query({ version })}`),
  restore: (id: string) => callRespond<{ ok: true; id: string; state: string }>("POST", `${mem(id)}/restore`),
  checked: (id: string) => callRespond<{ ok: true; checkedAt: number }>("POST", `${mem(id)}/checked`),
  pin: (id: string, pinned: boolean) => callRespond<{ ok: true; pinned: boolean }>("POST", `${mem(id)}/pin`, { pinned }),
  move: (id: string, project: number | null) => callRespond<{ ok: true; projectId: number | null }>("POST", `${mem(id)}/move`, { project }),
  vote: (id: string, reason: string) => callRespond<{ ok: true }>("POST", `${mem(id)}/vote`, { reason }),
  /** The reader's own personal copy of another person's memory, or of a project memory (#1674). */
  copy: (id: string) => callRespond<{ ok: true; id: string; projectId: number | null }>("POST", `${mem(id)}/copy`),
  /** A member renames what the project is called (only the name: the repository names, groups and maintainers are the Admin's). */
  renameProject: (id: number, name: string) => callRespond<{ ok: true; id: number; name: string }>("PUT", `/brain/projects/${id}`, { name }),
  withdrawVote: (id: string) => callRespond<{ ok: true }>("DELETE", `${mem(id)}/vote`),
  log: (id: string | null, page = 1, pageSize = 25) => callRespond<MemoryLogPage>("GET", `${id === null ? "/brain/log" : `${mem(id)}/log`}${query({ page, pageSize })}`),
  projects: () => callRespond<{ projects: { id: number; name: string; maintainer?: boolean }[] }>("GET", "/brain/projects"),
  /** A member flags a project memory with the reason they chose (#1404); the maintainers are told, and at the Admin's limit of different people it is held back from members. */
  flag: (id: string, reason: string) => callRespond<{ ok: true; state: string }>("POST", `${mem(id)}/flag`, { reason }),
  /** A maintainer clears every flag of a memory with a reason of 10 to 500 characters (#1675). The flags stay in the log, and the weight they took is given back. */
  clearFlags: (id: string, reason: string) => callRespond<{ ok: true; state: string }>("DELETE", `${mem(id)}/flag`, { reason }),
  // The routes of #1675's server work are these three calls, so a change of their shape is a change here only.
  /** The flagger clears their own flag, with a reason of 10 to 500 characters. */
  clearMyFlag: (id: string, reason: string) => callRespond<{ ok: true; state: string }>("DELETE", `${mem(id)}/flag/mine`, { reason }),
  /** An owner links one of their own memories to another: `related`, or `supersedes` (this memory replaces it). */
  addLink: (id: string, to: string, kind: "related" | "supersedes") => callRespond<{ ok: true }>("POST", `${mem(id)}/links`, { to, kind }),
  removeLink: (id: string, to: string) => callRespond<{ ok: true }>("DELETE", `${mem(id)}/links/${encodeURIComponent(to)}`),
};

export type MemoriesApi = typeof memoriesApi;

/** What a network address or a home folder path finding is, as the server words a request's warnings (#1404). */
export interface RequestWarning {
  kind: "address" | "path";
  value: string;
  line: number;
  field: "name" | "description" | "body" | "tags" | "resources";
}

/** The text of a memory a request proposes or was made from. */
export interface RequestContent {
  type: string;
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: { id?: string; name: string; description: string; content: string }[];
}

type RequestStateWord ="open" | "approved" | "rejected" | "withdrawn" | "stale";

/** A request as the Requests page lists it: no proposed text. The names of agents and the version numbers are optional because the server adds them in a later change; the page reads them when they are there. */
export interface RequestRow {
  id: string;
  action: "add" | "update" | "remove" | "link";
  projectId: number;
  memoryId: string | null;
  name: string | null;
  requester: { id: number; name: string };
  mine: boolean;
  baseVersion: string | null;
  sourceMemory: string | null;
  targetMemory: string | null;
  linkKind: string | null;
  state: RequestStateWord;
  stale: boolean;
  requestReason: string | null;
  decisionReason: string | null;
  createdAt: number;
  decidedAt: number | null;
  decidedBy: string | null;
  decidedByName: string | null;
  outcomeSeen: boolean;
  warnings: { address: number; path: number } | null;
  /** The agent that sent it, or decided it, for the person, by the name it had; null for a person's own act. */
  requestedByAgentName: string | null;
  decidedByAgentName: string | null;
  /** The ordinal of the version it was made from and of the memory's current one ("Version 4"); null for an add. */
  baseVersionNumber: number | null;
  currentVersionNumber: number | null;
}

type RequestRole = "maintainer" | "member" | "reader";

export interface RequestList {
  ok: true;
  project: { id: number; name: string };
  role: RequestRole;
  readOnly: boolean;
  counts: { pending: number; decided: number };
  total: number;
  page: number;
  pageSize: number;
  rows: RequestRow[];
}

/** One line of "Who can decide this": a maintainer, or one of their agents by the machine it reports from, whether it may decide this request, and in words why not. Names only. */
interface Decider {
  /** Who the line is about, so the console says "(you)" by id and never by a name two people may share. */
  personId: number;
  person: string;
  agent: string | null;
  may: boolean;
  why: string;
}

export interface RequestDetail {
  ok: true;
  request: RequestRow;
  project: { id: number; name: string };
  proposed: RequestContent | null;
  base: RequestContent | null;
  current: { version: string; content: RequestContent } | null;
  /** Who made the version the memory is at, and when. */
  currentBy?: { name: string; t: number } | null;
  warnings: RequestWarning[];
  canDecide: boolean;
  readOnly: boolean;
  reasons: { approve: string | null };
  deciders: Decider[];
  /** "Log of this request", oldest first; empty for an Admin who is not a member. */
  log?: RequestLogRow[];
}

export interface RequestLogRow {
  t: number;
  outcome: LogRequest["outcome"];
  action: LogRequest["action"];
  person: string | null;
  agentName: string | null;
  fromVersion: number | null;
  toVersion: number | null;
  reason: string | null;
}

/** The requests of every project the person maintains (#1680): the cross-project Requests page. */
export interface MaintainedRequests {
  ok: true;
  projects: { id: number; name: string }[];
  total: number;
  page: number;
  pageSize: number;
  counts: { pending: number; decided: number };
  rows: (RequestRow & { projectName: string })[];
}

export interface RequestQuery {
  state?: "pending" | "decided" | "all";
  q?: string;
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
  mine?: boolean;
  confirm?: boolean;
}

export type AskState =
  | { state: "none" }
  | { state: "waiting"; askedAt: number; waitingFor: string; madeWhenNoMaintainer: boolean }
  | { state: "ended"; askedAt: number; endedAt: number; howEnded: string | null };

/** A project's page as its member, maintainer or an Admin reads it (#1404). */
export interface ProjectState {
  ok: true;
  project: { id: number; name: string };
  you: { member: boolean; maintainer: boolean; actsAsMaintainer: boolean; admin: boolean; canAsk: boolean; canSendRequests: boolean; canDecide: boolean };
  maintainers: { count: number; names: string[] };
  noMaintainer: boolean;
  requests: { pending: number; mine?: number };
  held: number;
  ask: AskState;
  openAsks?: number;
  /** The Admin's limit of different people who flag a project memory before it is hidden. */
  limits: { flagsToHide: number };
}

/** One lower-right notice of the requests, flags and asks (#1404): words only, and where its link goes. */
export interface ProjectNoticeView {
  id: string;
  at: number;
  kind: string;
  severity: "info" | "warning";
  projectId: number;
  project: string;
  head: string;
  rest: string;
  text: string;
  link: { label: string; page: "request" | "project" | "memory" | "offer"; projectId: number; requestId?: string; memoryId?: string; offerId?: string } | null;
  requestId?: string;
}

export interface SubmitBody {
  action: "add" | "update" | "remove" | "link";
  memoryId?: string;
  version?: string;
  sourceMemory?: string;
  targetMemory?: string;
  linkKind?: "related" | "supersedes";
  reason?: string;
  type?: string;
  name?: string;
  description?: string;
  body?: string;
  tags?: string[];
}

const rq = (id: number) => `/brain/projects/${id}`;

/** The project requests of the brain in the console (#1404, SPEC 13.3 and 13.8): sending, deciding, the project's page, the asks to maintain and the notices. The text of a request is data and is drawn as text. */
export const requestsApi = {
  project: (id: number) => callRespond<ProjectState>("GET", rq(id)),
  list: (id: number, q: RequestQuery = {}) => callRespond<RequestList>("GET", `${rq(id)}/requests${query({ ...q, confirm: q.confirm ? 1 : undefined, mine: q.mine ? 1 : undefined })}`),
  maintained: (q: RequestQuery = {}) => callRespond<MaintainedRequests>("GET", `/brain/requests${query({ state: q.state, q: q.q, sort: q.sort, dir: q.dir, page: q.page, pageSize: q.pageSize })}`),
  get: (requestId: string, confirm = false) => callRespond<RequestDetail>("GET", `/brain/requests/${encodeURIComponent(requestId)}${query({ confirm: confirm ? 1 : undefined })}`),
  send: (id: number, body: SubmitBody) => callRespond<{ ok: true; request: RequestRow; warnings: RequestWarning[] }>("POST", `${rq(id)}/requests`, body),
  warnings: (id: number, body: SubmitBody) => callRespond<{ ok: true; warnings: RequestWarning[]; stale: boolean }>("POST", `${rq(id)}/requests/warnings`, body),
  approve: (requestId: string, version?: string) => callRespond<{ ok: true; request: RequestRow }>("POST", `/brain/requests/${encodeURIComponent(requestId)}/decide`, { outcome: "approve", ...(version ? { version } : {}) }),
  reject: (requestId: string, reason: string) => callRespond<{ ok: true; request: RequestRow }>("POST", `/brain/requests/${encodeURIComponent(requestId)}/decide`, { outcome: "reject", reason }),
  withdraw: (requestId: string) => callRespond<{ ok: true; request: RequestRow }>("POST", `/brain/requests/${encodeURIComponent(requestId)}/withdraw`),
  seen: (requestId: string) => callRespond<{ ok: true }>("POST", `/brain/requests/${encodeURIComponent(requestId)}/seen`),
  ask: (id: number) => callRespond<{ ok: true; ask: AskState }>("POST", `${rq(id)}/ask`),
  withdrawAsk: (id: number) => callRespond<{ ok: true; ask: AskState }>("DELETE", `${rq(id)}/ask`),
  /** An open read of a project's requests by an Admin who is not a member keeps its maintainers' notice alive; sent every 15 seconds while the page is open. */
  reading: (id: number, requestId?: string) => callRespond<{ ok: true }>("POST", `${rq(id)}/reading`, { what: "requests", ...(requestId ? { requestId } : {}) }),
  notices: () => callRespond<{ ok: true; serverTime: number; notices: ProjectNoticeView[] }>("GET", "/brain/project-notices"),
};

export type RequestsApi = typeof requestsApi;

/** One search a session made for its owner (#1428, SPEC 13.13). `text` is the person's own words, data: drawn as text and never as markup. `gone` counts the memories that came back and that the person can no longer read. */
export interface MemoryQueryRow {
  id: string;
  t: number;
  sessionId: string;
  text: string;
  projectId: number | null;
  ms: number;
  memories: { id: string; name: string }[];
  gone: number;
}

export interface MemoryQueriesRead {
  ok: true;
  total: number;
  page: number;
  pageSize: number;
  rows: MemoryQueryRow[];
}

/** The Memory tab of the Activity window (#1428): the session owner's stored memory searches, newest first. The route is owner-only; the tab does not ask for anyone else's. */
export const memoryQueriesApi = {
  list: (sessionId: string, page = 1, pageSize = 25) => callRespond<MemoryQueriesRead>("GET", `/brain/queries${query({ session: sessionId, page, pageSize })}`),
};

/** Where a memory the sync writes came from, or that the person changed a file in Review (#1678): who and when, never text. */
export interface SyncOrigin {
  by: "edit" | "you" | "agent" | "offer" | "copy" | "review";
  name: string;
  at: number;
}

/** A person's change to one file of a waiting list in Review (#1678); a field that is not named is left as the file has it. */
export interface ImportEdit {
  pos: number;
  type?: string;
  description?: string;
  body?: string;
  tags?: string[];
}

/** One item of a waiting first or paused sync, as the person checks it (#1411, #1678): a file to upload, or a memory the sync writes (`write`). A file with a secret has no text. */
export interface ImportItem {
  pos: number;
  name: string;
  memoryId: string | null;
  /** The secret scan's result: a pattern's name, never the matched text, and null when none was found. */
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
/** A first sync's (`import`) or a paused sync's (`pause`) list. `endsAt` is when it is purged if nobody approved it. */
export interface ImportUpload {
  id: string;
  kind: "import" | "pause";
  reporterKey: string;
  machine: string;
  /** The machine is in memory mode: it runs no sync, so an approved list is made into memories at once (#1411, SPEC 13.12). */
  memoryMode: boolean;
  harness: string;
  folderId: string;
  createdAt: number;
  endsAt: number;
  items: ImportItem[];
}
export interface SyncConflictRow {
  id: string;
  memoryId: string;
  name: string;
  machine: string;
  harness: string;
  folderId: string;
  createdAt: number;
}
/** A record as a memory's version holds it. */
export interface SyncRecord {
  type: "user" | "feedback" | "project" | "reference";
  name: string;
  description: string;
  body: string;
  tags: string[];
  resources: { id?: string; name: string; description: string; content: string }[];
}
/** One stretch of a conflicting text, as `mergeSegments` in plugin/core/brainMerge.ts makes it (the frontend cannot import that file). */
export type SyncTextSegment = { kind: "same"; lines: string[] } | { kind: "auto"; line: number; side: "local" | "server" | "both"; lines: string[] } | { kind: "conflict"; line: number; base: string[]; local: string[]; server: string[] };
/** A conflict change by change (#1677): the fields both sides changed differently, the tags when there is no base, and the text as stretches. */
export interface SyncConflictParts {
  fields: { field: "name" | "description" | "type"; base: string | null; local: string; server: string }[];
  tags: { local: string[]; server: string[] } | null;
  body: SyncTextSegment[];
}
export interface SyncConflictDetail {
  conflict: SyncConflictRow;
  /** The version both sides were made from, and null when it was purged. */
  base: SyncRecord | null;
  /** When that version was made, and null when it was purged. */
  baseAt: number | null;
  server: SyncRecord;
  local: SyncRecord;
  /** The merge the shared code made: clean when no field is in conflict, otherwise the server's side with both texts between markers where lines clash. */
  draft: SyncRecord;
  clean: boolean;
  fields: string[];
  parts: SyncConflictParts;
}

/** The console's side of a sync of the brain with memory files (#1411, SPEC 13.5 and 13.8): the lists a first or a paused sync waits with, and the conflicts. The person's own data; an Admin is refused anything but their own. */
/** A memory folder of one of the person's machines, with where it stands and what its index would weigh (#1411, SPEC 13.5). */
export interface SyncFolder {
  reporterKey: string;
  machine: string;
  harness: string;
  folderId: string;
  label: string;
  files: number;
  state: "moved" | "first" | "paused" | "noproject" | "ok";
  /** The project the folder maps to: the one the person named, else the one its session resolved; null when there is none. */
  projectId: number | null;
  projectName: string | null;
  /** Whether the person named the project. */
  named: boolean;
  includeGlobal: boolean;
  pinnedOnly: boolean;
  lastSynced: number | null;
  index: { all: { files: number; bytes: number }; pinned: { files: number; bytes: number } };
  /** For a folder that moved: the folders of the same machine that are there now, which it may be re-linked to. */
  relinkTo: { folderId: string; label: string; files: number }[];
}
/** What the person chooses for a folder; a field not named is left as it is. */
export interface SyncFolderChoice {
  projectId?: number | null;
  includeGlobal?: boolean;
  pinnedOnly?: boolean;
}
/** A memory whose current version a sync merged by itself, which its person has not looked at. */
export interface MergeNotice {
  memoryId: string;
  versionId: string;
  createdAt: number;
}

export const syncApi = {
  folders: () => callRespond<{ ok: true; folders: SyncFolder[]; projects: { id: number; name: string }[] }>("GET", "/brain/sync/folders"),
  setFolder: (f: { reporterKey: string; harness: string; folderId: string }, change: SyncFolderChoice) => callRespond<{ ok: true }>("PUT", "/brain/sync/folders", { ...f, ...change }),
  relink: (f: { reporterKey: string; harness: string; folderId: string }, to: string) => callRespond<{ ok: true; folderId: string }>("POST", "/brain/sync/folders/relink", { ...f, to }),
  merges: () => callRespond<{ ok: true; merges: MergeNotice[] }>("GET", "/brain/sync/merges"),
  mergeSeen: (memoryId: string) => callRespond<{ ok: true; cleared: boolean }>("POST", "/brain/sync/merges/seen", { memoryId }),
  imports: () => callRespond<{ ok: true; uploads: ImportUpload[] }>("GET", "/brain/sync/imports"),
  /** The same lists for a count (#1678): which folder each is of and whether it was applied, and no file's name or text. */
  waiting: () => callRespond<{ ok: true; uploads: { id: string; kind: "import" | "pause"; reporterKey: string; harness: string; folderId: string; applied: boolean }[] }>("GET", "/brain/sync/waiting"),
  /** The tags the person has used, which the tag editor of Import suggests (the Inbox's list of them). */
  tags: () => callRespond<{ ok: true; tags: { tag: string; count: number }[] }>("GET", "/brain/offer-tags"),
  approve: (id: string, what: { positions: number[]; edits?: ImportEdit[] } | { all: true }) => callRespond<{ ok: true; approved: number; made?: number; skipped?: number; duplicates?: number; notGlobal?: number }>("POST", `/brain/sync/imports/${encodeURIComponent(id)}/approve`, what),
  discard: (id: string) => callRespond<{ ok: true }>("DELETE", `/brain/sync/imports/${encodeURIComponent(id)}`),
  conflicts: () => callRespond<{ ok: true; conflicts: SyncConflictRow[] }>("GET", "/brain/sync/conflicts"),
  conflict: (id: string) => callRespond<{ ok: true } & SyncConflictDetail>("GET", `/brain/sync/conflicts/${encodeURIComponent(id)}`),
  resolve: (id: string, choice: "server" | "local" | { content: SyncRecord }) =>
    callRespond<{ ok: true; resolution: string; memoryId: string; version: string }>("POST", `/brain/sync/conflicts/${encodeURIComponent(id)}/resolve`, choice === "server" || choice === "local" ? { choice } : { choice: "merged", content: choice.content }),
};

export type SyncApi = typeof syncApi;

export type ReviewChange = "flag" | "edit" | "merge" | "delete";
export type ReviewState = "open" | "approved" | "requested" | "rejected" | "stale" | "expired" | "dismissed" | "again";

/** A review run (#1407, SPEC 13.6): a member's, for one project and one live session of theirs. */
export interface ReviewRun {
  id: string;
  projectId: number;
  project: string;
  sessionId: string;
  /** The session's name now, and null when the server no longer holds it. */
  session: string | null;
  live: boolean;
  startedAt: number;
  expiresAt: number;
  endedAt: number | null;
  endedHow: string | null;
  open: boolean;
  agent: { id: string; name: string } | null;
  reads: number;
  proposals: number;
  limits: { memories: number; proposals: number; minutes: number };
}

/** One proposal as the list gets it: the reviewer's words, never a memory's text. `reason` and `note` are the agent's own words and are data: drawn as text. */
export interface ReviewProposal {
  id: string;
  runId: string;
  projectId: number;
  memoryId: string;
  name: string | null;
  kind: "project" | "personal";
  starter: { id: number; name: string };
  change: ReviewChange;
  reason: string | null;
  note: string | null;
  state: ReviewState;
  stale: boolean;
  targetMemory: string | null;
  createdAt: number;
  decidedAt: number | null;
  decisionReason: string | null;
  requestId: string | null;
  agent: { id: string; name: string } | null;
}

export interface ReviewPreview {
  ok: true;
  project: { id: number; name: string };
  reviewer: boolean;
  brainOn: boolean;
  run: ReviewRun | null;
  sessions: { id: string; name: string; eligible: boolean; why: string | null }[];
  /** `reads` is how many memories the run would read; `tokens` their characters divided by 4, already rounded to the thousand (#1727). */
  estimate: { project: number; own: number; total: number; reads: number; tokens: number };
  limits: ReviewRun["limits"];
}

export interface ReviewProposalList {
  ok: true;
  total: number;
  page: number;
  pageSize: number;
  rows: ReviewProposal[];
  counts: { open: number; decided: number };
}

export interface ReviewProposalDetail {
  ok: true;
  proposal: ReviewProposal;
  /** The text an edit proposes; null for the other changes. */
  proposed: RequestContent | null;
  /** The memory's text now, for the person to read the proposal against; null when it is gone or not theirs to read. */
  current: { version: string; content: Pick<RequestContent, "type" | "name" | "description" | "body" | "tags"> } | null;
  target: { id: string; name: string } | null;
  /** The names of the memories the current text links to that the person may read, by ID (#1850). */
  linkNames?: Record<string, string>;
}

/** The reviewer a project member runs by hand (#1407, SPEC 13.6 and 13.8): the person's switch, starting and ending a run, and deciding the proposals of their own runs. There is no Admin read of a proposal, so there is no Admin route here. */
export const reviewApi = {
  settings: () => callRespond<{ ok: true; reviewer: boolean; brainOn: boolean }>("GET", "/brain/settings"),
  setReviewer: (reviewer: boolean) => callRespond<{ ok: true; reviewer: boolean; ended: number; brainOn: boolean }>("PUT", "/brain/settings", { reviewer }),
  preview: (projectId: number) => callRespond<ReviewPreview>("GET", `/brain/projects/${projectId}/review`),
  start: (projectId: number, sessionId: string) => callRespond<{ ok: true; run: ReviewRun }>("POST", "/brain/review/runs", { projectId, sessionId }),
  runs: (projectId?: number) => callRespond<{ ok: true; runs: ReviewRun[] }>("GET", `/brain/review/runs${query({ projectId })}`),
  end: (runId: string) => callRespond<{ ok: true; run: ReviewRun }>("DELETE", `/brain/review/runs/${encodeURIComponent(runId)}`),
  /** The person's own runs' proposals; with `maintainOf`, the proposals about that project's memories from every starter, which only a maintainer of it may read. */
  proposals: (state: "open" | "decided" | "all", page = 1, pageSize = 25, maintainOf?: number) =>
    callRespond<ReviewProposalList>("GET", `/brain/review/proposals${query({ state, page, pageSize, ...(maintainOf === undefined ? {} : { scope: "maintain", projectId: maintainOf }) })}`),
  proposal: (id: string) => callRespond<ReviewProposalDetail>("GET", `/brain/review/proposals/${encodeURIComponent(id)}`),
  approve: (id: string) => callRespond<{ ok: true; proposal: ReviewProposal; applied: { memoryId: string; version: string | null } | null; requestId: string | null }>("POST", `/brain/review/proposals/${encodeURIComponent(id)}`, { outcome: "approve" }),
  reject: (id: string, reason: string) => callRespond<{ ok: true; proposal: ReviewProposal }>("POST", `/brain/review/proposals/${encodeURIComponent(id)}`, { outcome: "reject", reason }),
  /** An out-of-date proposal only (#1727): `dismiss` removes it, `again` has the review look at the memory's current version. Neither takes a reason. */
  dismiss: (id: string) => callRespond<{ ok: true; proposal: ReviewProposal; applied: null; requestId: null }>("POST", `/brain/review/proposals/${encodeURIComponent(id)}`, { outcome: "dismiss" }),
  again: (id: string) => callRespond<{ ok: true; proposal: ReviewProposal; applied: null; requestId: null }>("POST", `/brain/review/proposals/${encodeURIComponent(id)}`, { outcome: "again" }),
};

export type ReviewApi = typeof reviewApi;

/** An offer the person sent (#1405, SPEC 13.3): who it went to, when it ends, and waiting or closed, never how it ended. */
export interface SentOffer {
  id: string;
  memoryId: string;
  /** The name of the sender's own memory; empty once it is purged. */
  memoryName: string;
  /** When the version that was offered was made, and null once the memory is purged. */
  versionAt: number | null;
  projectId: number;
  project: string;
  to: { id: number; name: string };
  at: number;
  expiresAt: number;
  state: "waiting" | "closed";
}

/** One offer in the recipient's Inbox, without its text. `description` and `tags` are the sender's own words: data, drawn as text. */
export interface OfferSummary {
  id: string;
  from: { id: number; name: string };
  projectId: number;
  project: string;
  at: number;
  expiresAt: number;
  type: string;
  name: string;
  description: string;
  tags: string[];
}

export interface OfferDetail extends OfferSummary {
  body: string;
  resources: { name: string; description: string; content: string }[];
  versionId: string;
}

export interface OfferPage<T> {
  ok: true;
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}

/** Memory offered to one member (#1405, SPEC 13.3 and 13.8): the person's own Inbox and Sent list, the members an offer can go to, and the block list. There is no Admin route: the server refuses the admin secret. */
export const offersApi = {
  members: (projectId: number) => callRespond<{ ok: true; project: { id: number; name: string }; members: { id: number; name: string }[] }>("GET", `/brain/projects/${projectId}/offer-members`),
  offer: (memoryId: string, to: number, version: string) => callRespond<{ ok: true; offer: SentOffer }>("POST", `${mem(memoryId)}/offers`, { to, version }),
  sent: (page = 1, pageSize = 25) => callRespond<OfferPage<SentOffer> & { limit: number }>("GET", `/brain/offers/sent${query({ page, pageSize })}`),
  inbox: (page = 1, pageSize = 25) => callRespond<OfferPage<OfferSummary>>("GET", `/brain/offers${query({ page, pageSize })}`),
  detail: (id: string) => callRespond<{ ok: true; offer: OfferDetail }>("GET", `/brain/offers/${encodeURIComponent(id)}`),
  /** The projects the person is a member of, for the project a saved offer goes to. */
  projects: () => callRespond<{ projects: { id: number; name: string }[] }>("GET", "/brain/projects"),
  /** The tags the person has used, with how many memories carry each: the tag editor's suggestions. */
  tags: () => callRespond<{ ok: true; tags: { tag: string; count: number }[] }>("GET", "/brain/offer-tags"),
  /** `project` is a project id of the person's, or null for Global (a user or feedback memory); left out, the copy is made in the offer's own project. */
  accept: (id: string, edits: { description?: string; tags?: string[]; body?: string; project?: number | null }) => callRespond<{ ok: true; memory: { id: string; projectId: number | null; versionId: string } }>("POST", `/brain/offers/${encodeURIComponent(id)}/accept`, edits),
  decline: (id: string) => callRespond<{ ok: true }>("POST", `/brain/offers/${encodeURIComponent(id)}/decline`),
  block: (id: string) => callRespond<{ ok: true; blocked: { personId: number; name: string } }>("POST", `/brain/offers/${encodeURIComponent(id)}/block`),
  withdraw: (id: string) => callRespond<{ ok: true }>("DELETE", `/brain/offers/${encodeURIComponent(id)}`),
  blocks: () => callRespond<{ ok: true; blocked: { personId: number; name: string; at: number }[] }>("GET", "/brain/blocks"),
  unblock: (personId: number) => callRespond<{ ok: true }>("DELETE", `/brain/blocks/${personId}`),
};

export type OffersApi = typeof offersApi;
