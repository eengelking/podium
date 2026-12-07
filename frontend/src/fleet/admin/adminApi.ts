// The Admin API client (issue #36). Every call carries the header the server requires of a change, and the session
// cookie is HttpOnly, so nothing here can read it. Tokens and the admin secret live only in component state.

export interface Paged<T> {
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}
/** What Admin says about a person's groups wherever it lists a person (#1390): counts, and no group name but one. */
export interface PersonMembership {
  id: number;
  name: string;
  revokedAt: number | null;
  groupCount: number;
  /** True when one of their groups is Administrators, revoked or not. */
  inAdministrators: boolean;
  /** The name of their group besides Administrators when there is exactly one such group; null otherwise. */
  soleOtherGroup: string | null;
}
export interface PersonRow extends PersonMembership {
  /** `pdm_<key id>`: how every page names a token. */
  credential: string;
  createdAt: number;
  rotatedAt: number | null;
  lastReportAt: number | null;
  machineCount: number;
  /** The person's reporter certificate (#587): null when they never had one. Never a key. */
  certificate?: { notBefore?: string; notAfter: string; revoked: boolean } | null;
}
/** What `GET /people` answers: the page. */
export type PeopleList = Paged<PersonRow>;
/** How a list of #1390 is sorted: the column, as the server names it, and which way. */
export interface Sorting {
  sort: string;
  dir: "asc" | "desc";
}
/** The reporter config file the server makes for a person, shown once (SPEC 5.9). */
export interface ConfigFile {
  filename: string;
  content: string;
}
export interface GroupRow {
  id: number;
  name: string;
  createdAt: number;
  /** The built-in administrators group: it cannot be deleted or renamed, and the admin secret also opens Admin. */
  builtIn: boolean;
  /** Everyone in it, revoked or not. */
  memberCount: number;
  /** The people in it whose token is not revoked. */
  activeCount: number;
  /** It has a group channel (#1487): made at two people and kept after. */
  hasChannel: boolean;
}
/** One archived group channel (#1511): counts, names and times, never a message. `id` is the group's, which the channel shares for life. */
export interface ArchivedChannelRow {
  id: number;
  /** The name it was archived under, `<name>-<archiveEpoch>`. */
  name: string;
  /** The group's own name, which the unarchive brings back. */
  group: string;
  archivedAt: number;
  archivedById: number | null;
  archivedByName: string;
  /** The people in it whose token is not revoked: those who get access again. */
  people: number;
  messages: number;
}
/** A group the upgrade to the channel naming format renamed (#1504). */
export interface GroupRename {
  seq: number;
  t: number;
  groupId: number;
  from: string;
  to: string;
}
export interface GroupSummary extends GroupRow {
  /** How many of its members are in no other group. */
  onlyGroupCount: number;
}
/** One of a person's groups, as their list shows it. */
interface PersonGroupRow {
  id: number;
  name: string;
  builtIn: boolean;
  memberCount: number;
}
export interface PersonGroupList extends Paged<PersonGroupRow> {
  person: PersonMembership;
  groupsTotal: number;
}
export interface MachineList extends Paged<{ name: string; lastSeenAt: number }> {
  person: PersonMembership;
  machineCount: number;
}
export interface MemberList extends Paged<PersonMembership> {
  group: GroupSummary;
}
/** What a search-to-pick offers. `has` is true when it is already picked, or already a membership. */
export interface GroupPick {
  id: number;
  name: string;
  builtIn: boolean;
  memberCount: number;
  has: boolean;
}
export interface PersonPick {
  id: number;
  name: string;
  groupCount: number;
  revoked: boolean;
  has: boolean;
}
export interface Picks<T> {
  total: number;
  rows: T[];
}
export interface LogRow {
  id: number;
  t: number;
  kind: string;
  detail: string;
  source: string;
  /** Who made the change: a person's name, or "Admin secret". Null for entries from before it was recorded. */
  actor: string | null;
}
export type ReporterState = "reporting" | "idle" | "silent" | "restart";
export type ReporterSort = "state" | "name" | "who" | "token" | "ver" | "last" | "sessions";
/** Issue #142: one row per machine that has reported, kept after its sessions are deleted. */
export interface ReporterRow {
  key: string;
  state: ReporterState;
  name: string;
  /** False when `name` is made up (newest project or address) because the reporter sends no machine name. */
  named: boolean;
  who: string;
  /** The token's key id, or "admin secret"; null when the server had no authentication. Never a token. */
  credential: string | null;
  /** Reports with the admin secret instead of a person's token (issue #166). */
  adminSecret: boolean;
  version: string;
  /** The build and the nightly day that with `version` label it (#1394); null for a release, absent from a server that predates them. */
  build?: string | null;
  nightly?: string | null;
  /** Which reporter it is (`reporter.name`); each has its own supported range on the server (#852). */
  reporterName: string;
  compat: "ok" | "outdated" | "newer" | "unknown";
  firstSeenAt: number;
  lastSeenAt: number;
  sessions: number;
  live: number;
}
export interface ReporterList extends Paged<ReporterRow> {
  serverStartedAt: number;
  /** How many reporters use the admin secret, whatever filter is on. */
  adminSecret: number;
  counts: Record<"all" | ReporterState, number>;
  serverTime: number;
}
export interface ReporterDetail extends ReporterRow {
  serverStartedAt: number;
  kind: "mod" | "hooks";
  machineId: string | null;
  source: string | null;
  engineVersion: string | null;
  recent: { id: string; name: string; status: string; lastSeenAt: number; costUsd: number | null }[];
  /** How many of its sessions the server still holds, and the page of them `recent` is. */
  recentTotal: number;
  recentPage: number;
  recentPageSize: number;
  rejected: { t: number; reason: string }[];
  serverTime: number;
}
/** Issue #167: a rule that turns away the reports of every reporter it matches. `*` in a pattern means "anything". */
export interface IgnoreRule {
  id: number;
  kind: "key" | "address" | "version";
  pattern: string;
  createdAt: number;
}
/** What to remove in one step: these keys, or every reporter a filter holds (past one page). */
export type RemoveBody = { keys: string[] } | { match: { q?: string; state?: ReporterState; admin?: boolean } };

/** USD per million tokens (issue #117). */
export interface PriceSet {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
}
export interface ModelPriceRow {
  key: string;
  label: string;
  builtin: boolean;
  overridden: boolean;
  std: PriceSet;
  long?: PriceSet;
  builtinStd?: PriceSet;
  builtinLong?: PriceSet;
}
export interface ModelPricesView {
  asOf: string;
  models: ModelPriceRow[];
}

/** Activity history (#432): the shapes the Data and Stored activity pages share with the server's routes. */
export type {
  ActivityHistoryPolicy,
  ActivityHistoryPreview,
  ActivityHistorySettings,
  ActivityHistoryState,
  ActivityHistoryUnit,
  StoredActivityList,
  StoredDeleteBody,
  StoredDeleteResult,
  StoredFilter,
  StoredSessionRow,
} from "../../../../server/src/fleet/activityHistoryTypes";

export class AdminError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSec?: number,
  ) {
    super(message);
  }
}

/** `background`: the page asks by itself, with no one doing anything, so the server does not count it as Admin activity and the idle lock still comes (#1389). */
export type AdminApi = <T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, call?: { background?: boolean }) => Promise<T>;

export function makeApi(base = "/api/admin"): AdminApi {
  return async <T,>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown, call?: { background?: boolean }): Promise<T> => {
    const res = await fetch(`${base}${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Podium-Admin": "1", ...(call?.background ? { "X-Podium-Background": "1" } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as { error?: string; retryAfterSec?: number } | null;
    if (!res.ok) throw new AdminError(res.status, data?.error ?? `HTTP ${res.status}`, data?.retryAfterSec);
    return data as T;
  };
}

export function query(params: Record<string, string | number | undefined>): string {
  const q = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");
  return q ? `?${q}` : "";
}
