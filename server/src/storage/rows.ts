// The neutral vocabulary of the storage interfaces (#313): row shapes, errors, constants and pure helpers. App code imports them
// from here (or `types.ts`), never from an adapter's folder, so no database adapter is named outside its own folder.
import type { ReporterCompat, PeerLevel, PeerDelivery, PeerRequest, PeerRequestKind, RecordingSettings, RecordingLimit, RecordingState } from '../fleet/protocol.js';
import type { OwnerDefaults, RightRow, SeenReporterRef, OwnerRequestView, EffectiveRight, ReporterRef } from '../fleet/peerTypes.js';
import type { ActivityHistorySettings } from '../fleet/activityHistoryTypes.js';
import type { PeerLimits } from './settings.js';
import { CLAUDE_REPORTER_NAME, canonicalReporterName } from '../fleet/reporterNames.js';

export { canonicalReporterName, storedReporterNames } from '../fleet/reporterNames.js';

/**
 * `archived` and the codes after it are the permanent delete of an archived group channel (#1496): `not_archived` (a live group), `deleted` (already deleted), `no_named_admin` (the person is not a current Admin, or was not asked),
 * `already_open` (a request is open), `not_open` (no open request), `already_answered` (the Admin has answered), `not_requester` (only the Admin who asked may cancel) and `delete_pending` (an open request blocks an unarchive).
 */
export type PeopleErrorCode = 'duplicate' | 'invalid' | 'not_found' | 'archived' | 'not_archived' | 'deleted' | 'no_named_admin' | 'already_open' | 'not_open' | 'already_answered' | 'not_requester' | 'delete_pending';

export class PeopleError extends Error {
  constructor(readonly code: PeopleErrorCode, message: string) {
    super(message);
  }
}

/**
 * Refuses a time that is not a whole number a database column holds, before anything is written (#1039). Left to the database, one
 * adapter's id counter can spend an id on the failed insert and another's does not, so the next row's id differs between them.
 */
export function checkTime(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new PeopleError('invalid', `${what} must be a whole number`);
}

export const MAX_PAGE_SIZE = 100;

export const DEFAULT_PAGE_SIZE = 50;

/** The owner of a session reported with the admin secret. */
export const ADMIN_OWNER = 'Admin';

/** The built-in group's name in words (issue #172, #1504): its members can open Admin with their own token, and it cannot be deleted or renamed. The group is found by its stored flag, never by this name. */
export const ADMINISTRATORS_GROUP = 'administrators';

/** A group renamed when the server was upgraded to group names in the channel format (#1504). Kept for good, so every Admin can be told, whenever they next open Admin > Groups. */
export interface GroupRenameRow {
  /** The order the renames were made in. */
  seq: number;
  /** When, in ms. */
  t: number;
  /** The group's id. The group may be gone since. */
  groupId: number;
  from: string;
  to: string;
}

/** The actor the Admin log records for a change made with the admin secret. */
export const ADMIN_SECRET_ACTOR = 'Admin secret';

export interface PersonRow {
  id: number;
  name: string;
  keyId: string;
  tokenHash: string;
  createdAt: number;
  rotatedAt: number | null;
  revokedAt: number | null;
  lastReportAt: number | null;
}

/** What Admin shows about a person's groups wherever it lists a person (#1390): no group names but one. */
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

export interface PersonListRow extends Omit<PersonRow, 'tokenHash' | 'keyId'>, Pick<PersonMembership, 'groupCount' | 'inAdministrators' | 'soleOtherGroup'> {
  /** `pdm_<key id>`, the way Reporters names a token (#218). The key id only finds a person; it is not a secret. */
  credential: string;
  machineCount: number;
}

export interface GroupListRow {
  id: number;
  name: string;
  createdAt: number;
  /** True for Administrators: it cannot be deleted, and the admin secret also opens Admin. */
  builtIn: boolean;
  /** Everyone in it, revoked or not. */
  memberCount: number;
  /** The people in it whose token is not revoked. */
  activeCount: number;
  /** True when it has a group channel (#1487): made when a second current member joined, and kept however few it has after. The channel has its id and its name. */
  hasChannel: boolean;
}

/** One archived group channel, as Admin > Archived channels lists it (#1511). It holds counts, names and times, never message text. */
export interface ArchivedChannelRow {
  /** The group's id, which is also the channel's, for life. Unarchive is a call on it. */
  id: number;
  /** The name it was archived under, `<name>-<archiveEpoch>`. */
  name: string;
  /** The group's own name, which the unarchive brings back. */
  group: string;
  archivedAt: number;
  /** Who archived it, by person id (null for the admin secret or the server) and by name as it was written. */
  archivedById: number | null;
  archivedByName: string;
  /** The people in it whose token is not revoked: those who get access again. */
  people: number;
  /** The messages in it that were not deleted by their author. */
  messages: number;
  /** The request to delete it for good, open or ended, or null when none has been made (#1496). */
  request: ChannelDeleteRequest | null;
}

export interface GroupSummary extends GroupListRow {
  /** How many of its members are in no other group, so deleting it leaves them in none. */
  onlyGroupCount: number;
}

/** One of a person's groups, as their list shows it. */
export interface PersonGroupRow {
  id: number;
  name: string;
  builtIn: boolean;
  memberCount: number;
  addedAt: number;
}

export interface MachineRow {
  name: string;
  lastSeenAt: number;
}

/** A group offered by a search-to-pick field. `has` is true when it is already picked, or the person is already in it. */
export interface GroupPick {
  id: number;
  name: string;
  builtIn: boolean;
  memberCount: number;
  has: boolean;
}

/** A person offered by a search-to-pick field for one group. `has` is true when they are already in it. */
export interface PersonPick {
  id: number;
  name: string;
  groupCount: number;
  revoked: boolean;
  has: boolean;
}

export interface Picks<T> {
  /** How many match the search; `rows` holds the first `limit` of them. */
  total: number;
  rows: T[];
}

/** Who changed someone's groups: the Admin's name as the server names them, and their `people.id` (null for the admin secret and for a change no Admin made). */
export interface ChangeBy {
  name: string;
  id: number | null;
}

/** The default for a change no request made (a seed, a test). */
export const SERVER_CHANGE: ChangeBy = { name: 'Podium', id: null };

/** A group membership added or removed (#1390). It names the person and the group by id, with the group's name at the time, and outlives both. */
export interface MembershipChangeRow {
  id: number;
  t: number;
  personId: number;
  groupId: number;
  groupName: string;
  action: 'added' | 'removed';
  byId: number | null;
  byName: string;
}

/**
 * Why a person is told of a change to a group's channel: a current `member`, the person who was `removed` (or revoked), an appointed `maintainer` of a project the group is assigned to who is not a member, or an
 * `admin` who is neither, told of an archive or unarchive (#1488, #1433). A person who is several is told once, in this order.
 */
export type NoticeKind = 'member' | 'removed' | 'maintainer' | 'admin';

/** How loud a notice is: `info` for a person added or restored, `warning` for someone else removed or revoked and for an archive or unarchive, `critical` for the person removed. */
export type NoticeSeverity = 'info' | 'warning' | 'critical';

/** One notice a person is owed and has not acknowledged (#1488): a line of a group channel's `group_changes`, with the group's name as of the change and who is told, by id, never by name. */
export interface GroupNotice {
  /** The `group_changes` id; with the person's id it is the notice's key. */
  changeId: number;
  groupId: number;
  /** The group's name when the change was made. */
  groupName: string;
  action: 'added' | 'removed' | 'revoked' | 'restored' | 'archived' | 'unarchived' | 'delete_requested' | 'delete_approved' | 'delete_refused' | 'delete_expired' | 'deleted';
  /** The person added, removed, revoked or restored, by id; null for an archive and an unarchive. */
  personId: number | null;
  /** That person's name now; null when there is none (an archive) or the person was deleted. */
  personName: string | null;
  byId: number | null;
  byName: string;
  t: number;
  kind: NoticeKind;
  severity: NoticeSeverity;
  /** Whether the group has a channel: a group of fewer than two people has none, and its notice does not speak of one (#1433). */
  hasChannel: boolean;
  /** Only on the notices of a permanent delete (#1496): counts and the lapse date, never a name or any text. */
  detail?: ChannelDeleteDetail;
}

/** What a notice of a permanent delete carries: the Admins who had approved (`approved`) of those asked (`of`), how many Admins there were when it was asked (`admins`, 1 when the asker was the only one) and when it lapses (`expiresAt`). */
export interface ChannelDeleteDetail {
  approved: number;
  of: number;
  admins: number;
  expiresAt: number;
}

/** The state of a request to permanently delete an archived group channel (#1496). An ended request (`refused`, `expired`) stays on its group until a new request replaces it; a cancelled or finished one leaves nothing. */
export type ChannelDeleteState = 'open' | 'refused' | 'expired';

/** An Admin asked to answer a request, by id and by name as it was when asked. */
export interface ChannelDeleteAdmin {
  id: number;
  name: string;
}

/** A request to permanently delete an archived group channel, with who has answered. It holds ids, names, counts and times, never message text. */
export interface ChannelDeleteRequest {
  state: ChannelDeleteState;
  requestedAt: number;
  requestedById: number;
  requestedByName: string;
  /** When it lapses: seven days after it was asked. */
  expiresAt: number;
  endedAt: number | null;
  /** Who ended it: the Admin who refused, or null (the server, for an expiry). */
  endedById: number | null;
  endedByName: string | null;
  /** How many Admins were asked when it was made, the asker included. */
  adminsAtStart: number;
  /** Those asked who have approved, and those who have not. While it is open an Admin who is deleted, revoked or out of Administrators is in neither. */
  approved: ChannelDeleteAdmin[];
  pending: ChannelDeleteAdmin[];
}

/** What a request, an answer or a lapse did: `deleted` when the last approval ran the delete (or the only Admin asked), `open` while Admins have yet to answer, `refused` after a refusal and `expired` when the seven days had passed. */
export interface ChannelDeleteResult {
  state: ChannelDeleteState | 'deleted';
  /** The Admins asked who have approved, and how many are asked, now. */
  approved: number;
  of: number;
  /** The channel's name as it was before the step ran, for the Admin log (a delete renames the group to its placeholder). Admin-only: it never goes into a notice or a callout. */
  name: string;
}

/** What adding or removing one membership did. `changed` is false when there was nothing to do. */
export interface MembershipResult {
  personName: string;
  groupName: string;
  changed: boolean;
}

type SortDir = 'asc' | 'desc';

/** How the Admin lists of people and groups can be sorted (#1390); the first is the default. */
export const PEOPLE_SORTS = ['name', 'groups', 'machines', 'cert', 'token', 'last'] as const;
export const GROUP_SORTS = ['name', 'count'] as const;
/** How Admin > Archived channels can be sorted (#1511): when it was archived (the default), the name it was archived under, its group's name, the people then and the messages. */
export const ARCHIVED_CHANNEL_SORTS = ['at', 'name', 'group', 'people', 'messages'] as const;
export const MACHINE_SORTS = ['name', 'seen'] as const;
export const MEMBER_SORTS = ['name', 'token'] as const;

export interface ListIn<S extends string> extends Partial<PageIn> {
  q?: string;
  sort?: S;
  dir?: SortDir;
}

/** How many a search-to-pick answers when not told, and at most. */
const PICK_LIMIT = 8;
const MAX_PICK = 50;
/** The most groups one person is created with in one call, and the most ids a search leaves out. */
export const MAX_GROUP_IDS = 500;

/** The sort asked for when the list offers it, else the list's default (its first). */
export function sortOf<S extends string>(sorts: readonly S[], asked: string | undefined): S {
  return sorts.find((s) => s === asked) ?? sorts[0]!;
}

/** A search as typed, trimmed and cut to what a name or a machine can hold. */
export const searchOf = (q: string | undefined): string => (q ?? '').trim().slice(0, 100);

export const pickLimit = (n: number | undefined): number => (Number.isSafeInteger(n) && n! >= 1 ? Math.min(n!, MAX_PICK) : PICK_LIMIT);

/** The ids of `given`, each once, in the order given. It does not check them: an id no group has matches nothing where it is used. */
export function groupIdList(given: number | readonly number[] | null | undefined): number[] {
  if (given === null || given === undefined) return [];
  return [...new Set(typeof given === 'number' ? [given] : given)];
}

/** Why a person cannot leave Administrators, or lose their sign-in, now (#583, #1390). */
export const lastAdministratorWords = (name: string): string => `${name} is the last person in ${ADMINISTRATORS_GROUP} who can sign in. Add another person to it first.`;
export const LAST_ADMINISTRATORS_DELETE_WORDS = `That would remove the last person in ${ADMINISTRATORS_GROUP}. Add another person to it first.`;
export const REVOKED_GROUPS_WORDS = 'Their token is revoked. Issue a new token to change their groups.';

export interface LogRow {
  id: number;
  t: number;
  kind: string;
  detail: string;
  source: string;
  /** The person who made the change, 'Admin secret' for the secret; null for a row from before this was recorded. */
  actor: string | null;
}

export interface Paged<T> {
  total: number;
  page: number;
  pageSize: number;
  rows: T[];
}

export interface PageIn {
  page: number;
  pageSize: number;
}

/** A name as it is compared: spaces collapsed, case ignored. */
export const nameKey = (raw: string): string => raw.trim().replace(/ +/g, ' ').toLowerCase();

/** A request's source address without the IPv4-mapped IPv6 prefix. */
export const sourceAddress = (ip: string | undefined): string => (ip ?? 'unknown').replace(/^::ffff:/, '');

/** A reporter heard from within this long is "reporting". */
export const REPORTING_MS = 2 * 60_000;

/**
 * The reporting threshold a store is opened with (`StorageOptions.reportingMs`, #1623): `REPORTING_MS` when none is given. Each adapter binds it as the
 * `:reportingMs` parameter of its state SQL, so the SQL text is the same for every value. Anything but a whole number of milliseconds of at least 1 throws.
 */
export function reportingMsOf(given: number | undefined): number {
  if (given === undefined) return REPORTING_MS;
  if (!Number.isSafeInteger(given) || given < 1) throw new RangeError(`storage: the reporting threshold must be a whole number of milliseconds of at least 1, not ${given}`);
  return given;
}

/** Up to this long since its last report it is "idle"; after that, "silent". */
export const IDLE_MS = 60 * 60_000;

export type ReporterState = 'reporting' | 'idle' | 'silent' | 'restart';

export const REPORTER_STATES: readonly ReporterState[] = ['reporting', 'idle', 'silent', 'restart'];

export type ReporterSort = 'state' | 'name' | 'who' | 'token' | 'ver' | 'last' | 'sessions';

/** The credential the server records for a report made with the admin secret. */
export const ADMIN_SECRET = 'admin secret';


/** How a reporter proved who it is (#684): a reporter certificate (mutual TLS on the reporter port) or a token (`X-Podium-Token`). */
export type CredentialKind = 'certificate' | 'token';

/**
 * A reporter that connected with a token and was refused because the Admin has turned reporters over HTTP off (#684, DECISIONS 83 and 86).
 * It is the person's, known from the token's key id, and it never holds the token. One row per person and source address.
 */
export interface RefusedTokenReporter {
  /** The address it came from. */
  source: string;
  /** The machine's name when a reporter of this person has reported from the same address before; null when the server never heard one. */
  machineName: string | null;
  /** One of the server's own fixed phrases. */
  reason: string;
  firstAt: number;
  lastAt: number;
  /** How many requests were refused since `firstAt`. */
  count: number;
}

/** How long a refused-token record is kept after its last refusal: a reporter that stopped trying is not shown for ever (#684). */
export const REFUSED_TOKEN_RETAIN_MS = 30 * 24 * 60 * 60_000;

/** What one accepted report says about its sender. Never a token: `credential` is a key id or the words "admin secret". */
export interface ReporterSeen {
  kind: 'mod' | 'hooks';
  /** Which reporter sent it (`reporter.name` of the report). Absent means the Claude Code reporter (`CLAUDE_REPORTER_NAME`). A machine running two reporters is two rows (#849). */
  reporterName?: string;
  machineId: string | null;
  machineName: string | null;
  source: string | null;
  owner: string | null;
  /** The owner's `people.id`, which binds the row to the person (#1284); null for the admin secret, with no sign-in, and from a caller that has no id. */
  ownerId?: number | null;
  credential: string | null;
  /** How the request proved who it is (#684). Absent or null from a caller that does not say; the stored value then becomes null. */
  credentialKind?: CredentialKind | null;
  version: string;
  /** The commit of a development or nightly build of the reporter, and the day of the nightly (#1394). Absent or null from a release and from a reporter that sends neither; a report sets both, so a reporter that moves to a release loses them. */
  build?: string | null;
  nightly?: string | null;
  engineVersion: string | null;
  sessionId: string;
  /** The machine's OS as the mod read it (#347); absent or null when not sent, and then the stored one is kept. */
  os?: string | null;
  /** The reporter's `peers` option (#347); absent or null from a reporter too old to send it, and then the stored one is kept. */
  peers?: boolean | null;
}

export interface ReporterRow {
  key: string;
  state: ReporterState;
  name: string;
  /** False when the reporter sends no machine name and `name` is made up from its newest project or its address (issue #166). */
  named: boolean;
  who: string;
  /** The owner's `people.id` (#1284); null for the admin secret and for a reporter whose person was deleted. `who` is only the name shown. */
  whoId: number | null;
  /** The token's key id (`pdm_...`) or the words "admin secret"; null when the server had no authentication. Never a token. */
  credential: string | null;
  /** True when it reports with the admin secret instead of a token made for a person (issue #166). Always warned about. */
  adminSecret: boolean;
  /** How it last proved who it is: a reporter certificate or a token (#684). Null for a row stored before it was recorded, until the reporter reports again, and with no authentication. */
  credentialKind: CredentialKind | null;
  version: string;
  /** The commit of a development or nightly build, and the day of the nightly (#1394): what the console needs, with `version`, to label it. Null for a release and for a reporter too old to send them. */
  build: string | null;
  nightly: string | null;
  /** Which reporter this row is: `podium-reporter` for the Claude Code one (#849). */
  reporterName: string;
  compat: ReporterCompat;
  firstSeenAt: number;
  lastSeenAt: number;
  sessions: number;
  live: number;
  /** The machine's OS as last reported (#347); null when it never sent one. */
  os: string | null;
  /** The `peers` option as last reported (#347); null from a reporter too old to send it. */
  peers: boolean | null;
}

/** How many reporters of one name run one version, among those heard from since a time (#862). */
export interface ReporterVersionCount {
  reporterName: string;
  version: string;
  /** The build and nightly day the reporters share (#1394); null for a release. */
  build: string | null;
  nightly: string | null;
  machines: number;
}

/** How many reporters of one name run one version on one operating system, among those heard from since a time (#724). `os` is the text the reporter sent, or null when it sent none. */
export interface ReporterPlatformCount {
  reporterName: string;
  version: string;
  os: string | null;
  machines: number;
}

/** What a database says about itself (#862): the engine's name and version, the schema version Podium reached, and the size when it can be told. */
export interface StorageInfo {
  engine: string;
  version: string;
  schemaVersion: number;
  sizeBytes: number | null;
}

export interface ReporterList extends Paged<ReporterRow> {
  /** When this server started: what "not since restart" is counted from. */
  serverStartedAt: number;
  /** How many reporters use the admin secret, whatever filter is on. */
  adminSecret: number;
  counts: Record<'all' | ReporterState, number>;
}

export interface ReporterDetail extends ReporterRow {
  serverStartedAt: number;
  kind: 'mod' | 'hooks';
  machineId: string | null;
  source: string | null;
  engineVersion: string | null;
  recent: { id: string; name: string; status: string; lastSeenAt: number; costUsd: number | null }[];
  /** How many of its sessions the server still holds, and which page of them `recent` is. */
  recentTotal: number;
  recentPage: number;
  recentPageSize: number;
  rejected: { t: number; reason: string }[];
}

export type IgnoreKind = 'key' | 'address' | 'version';

export const IGNORE_KINDS: readonly IgnoreKind[] = ['key', 'address', 'version'];

export interface IgnoreRule {
  id: number;
  kind: IgnoreKind;
  pattern: string;
  createdAt: number;
}

/** What a rule is matched against: a reporter's key, source address and reporter version. */
export interface IgnoreTarget {
  key: string;
  /** Other keys the same sender is known by, so a rule on the row's key still matches after the sender changes address (#166). */
  otherKeys?: string[];
  source: string | null;
  version: string;
}

export interface ForgetSetting {
  enabled: boolean;
  days: number;
}

export interface SessionRow {
  id: string;
  name: string;
  status: 'running' | 'waiting' | 'done';
  wait_reason: string | null;
  wait_note: string | null;
  end_reason: string | null;
  resume_id: string | null;
  started_at: number;
  last_seen_at: number;
  ended_at: number | null;
  dropped_at: number | null;
  cwd: string;
  project_root: string | null;
  repo_name: string | null;
  git_json: string | null;
  model: string | null;
  effort: string | null;
  context_tokens: number | null;
  context_window: number | null;
  context_percent: number | null;
  cost_usd: number | null;
  tok_in: number;
  tok_out: number;
  tok_cr: number;
  tok_cw: number;
  rate_limits_json: string | null;
  blowouts: number;
  plan_json: string | null;
  /** The last plan stored, while the latest report carries none (#465); NULL otherwise. */
  plan_kept_json?: string | null;
  reporter_version: string | null;
  reporter_build?: string | null;
  /** The day of the nightly the reporter is (#1394); NULL for any other build and for a session stored before this. */
  reporter_nightly?: string | null;
  engine_version: string | null;
  loop_json: string | null;
  files_json: string | null;
  background_json: string | null;
  usage_json: string | null;
  attached: number | null;
  detached_at: number | null;
  /** The owner's name as the server recorded it: display text only (#1284). Who owns the session is `owner_id`. */
  owner: string | null;
  /** The owner's `people.id` (#1284), never reused and with no foreign key. NULL for the admin secret's sessions and for one whose person was deleted: it belongs to nobody, and a newcomer with the same name cannot claim it. */
  owner_id: number | null;
  machine_json: string | null;
  /** The session this one continues after a /clear (Report.session.clearedFrom, #206); NULL otherwise. */
  cleared_from: string | null;
  /** The harness that runs the session (#851): `claude-code`, `opencode` and so on. Rows from before it was stored read `claude-code`. */
  harness: string;
  /** `harness` when the cost is the harness's own figure, which Podium never reprices; NULL when Podium priced it from the tokens. */
  cost_source: string | null;
  /** What the harness declared it can report (#940): a JSON `Capabilities` (a key it did not declare is absent). NULL when no report has declared any, as for every v1 session and every session stored before this. */
  capabilities_json: string | null;
  /** The model's name as the harness shows it (#940); NULL when no report has given one. */
  model_label: string | null;
  /** The company or service behind the model (#940); NULL when no report has given one. */
  model_provider: string | null;
  /** The days the harness lets a person resume this session once it is closed (#1113); chat is kept that long. NULL when no report has said (every session stored before this, or an old reporter): the default of 30 days applies. */
  resume_window_days?: number | null;
  /** What the harness sent the reporter in this session (#724): a JSON object of signal name (`hook:...`, `field:...`) to count. NULL when no report has sent any (an older reporter, or a session stored before this). */
  signals_json?: string | null;
}

export interface AgentRow {
  session_id: string;
  id: string;
  parent_id: string | null;
  kind: string;
  type: string;
  name: string | null;
  description: string;
  model: string | null;
  effort: string | null;
  effort_source: string | null;
  status: string;
  started_at: number;
  ended_at: number | null;
  context_tokens: number | null;
  context_window: number | null;
  context_percent: number | null;
  tok_in: number;
  tok_out: number;
  tok_cr: number;
  tok_cw: number;
  cost_usd_est: number | null;
  skills_json: string | null;
  last_tool: string | null;
  tool_calls: number;
  tool_counts_json: string | null;
  /** What each tool did beyond being called (#721), as JSON of tool name to counts: failures, permission asks and call lengths. NULL from a reporter that does not send it. */
  tool_stats_json: string | null;
  usage_json: string | null;
  blowouts: number;
  steps_done: number | null;
  steps_total: number | null;
  prompt_excerpt: string | null;
  answer_excerpt: string | null;
  failure_json: string | null;
  /** The model's name as the harness shows it, and the company behind it (#945); null when no report gave one. */
  model_label: string | null;
  model_provider: string | null;
  /** Read side only (getAgents): the length of the stored full text, null when there is none. */
  prompt_chars?: number | null;
  answer_chars?: number | null;
}

export interface EventRow {
  id: string;
  session_id: string;
  agent_id: string | null;
  t: number;
  kind: string;
  text: string;
  data_json: string | null;
}

export interface BlowoutRow {
  id: number;
  session_id: string;
  agent_id: string | null;
  t: number;
  kind: string;
  tokens_before: number | null;
  tokens_after: number | null;
}

/**
 * The time one session has spent blocked on its person (#722), added up as its reports arrive. Only names and times: never a question, a plan or a
 * tool's input. A row exists from the first report stored after the upgrade (`tracked_since`), so a session older than that is told apart from one
 * that never waited. An open wait is the one in progress (`open_kind` since `open_since`, server milliseconds); it closes on the next report.
 */
export interface SessionWaitRow {
  session_id: string;
  permission_ms: number;
  permission_n: number;
  question_ms: number;
  question_n: number;
  plan_ms: number;
  plan_n: number;
  tracked_since: number;
  open_kind: 'permission' | 'question' | 'plan' | null;
  open_since: number | null;
}

export interface SampleRow {
  session_id: string;
  t: number;
  tokens_total: number;
  tokens_delta: number;
  peak_context: number;
  running_agents: number;
  cost_usd: number | null;
  /** The session's `usage_json` when the sample was taken; absent or NULL when the reporter sent none. */
  usage_json?: string | null;
}

/** A sample's `usage_json` when the usage is the same as the sample before's (issue #270). */
export const SAME_USAGE = '=';

/** What a cost query reads of a session row. */
export interface CostRow {
  cost_usd: number | null;
  usage_json: string | null;
}

export type CostOf = (row: CostRow) => number | null;

/** One session's share of the spend since some moment (`sessionSpendSince`). */
export interface SessionSpend {
  id: string;
  name: string;
  model: string | null;
  owner: string | null;
  grp: string | null;
  usd: number;
  priced: boolean;
  usageJson: string | null;
  /** When the session was last heard from. */
  lastSeenAt: number;
  /** What the whole session cost with the given prices (not just its share since `since`); null when it has no price. */
  whole: number | null;
}

export interface RetentionPolicy {
  samplesMs: number;
  eventsMs: number;
  sessionsMs: number;
  /** Admin log rows older than this go, except the newest `ADMIN_LOG_KEEP` (#303). */
  adminLogMs: number;
  /** Daily rollup rows older than this go (#484); 395 days when absent. */
  rollupMs?: number;
}

/** How long a daily rollup row is kept by default: a year and a month, so a year-on-year look still has its month (#484). */
export const ROLLUP_KEEP_MS = 395 * 86_400_000;

/** The admin log always keeps this many of its newest rows, however old, so a quiet server keeps some history. */
export const ADMIN_LOG_KEEP = 100;

/** A level in the words My reporters and the terminal use. */
export const LEVEL_WORDS: Record<PeerLevel, string> = { none: 'No access', see: 'Can see', ask: 'Can send, with approval', send: 'Can send' };

/** What a report's reply carries for messaging (SPEC 6.1). */
export interface PeerReply {
  peers: boolean;
  peerDeliveries: PeerDelivery[];
  peerRequests: PeerRequest[];
}

/** What `ownerView` gives the owner's read: the parts of GET /respond/peers that come from the stores. */
export interface OwnerPeersView {
  serverStartedAt: number;
  reporters: SeenReporterRef[];
  rights: RightRow[];
  defaults: OwnerDefaults;
  limits: { server: PeerLimits; effective: PeerLimits };
  requests: OwnerRequestView[];
}

/** What `adminView` gives Admin > Reporters > a reporter. */
export interface AdminPeersView {
  reporter: ReporterRef;
  peers: ReporterRef[];
  trust: boolean;
  rights: RightRow[];
  effective: ({ from: string; to: string } & EffectiveRight)[];
  /** One page of the open requests, newest first, without their words (#1389). */
  requests: Paged<AdminRequestRow>;
  /** Every open proposal, which holds no words, so the Grid and Board mark them whatever page is shown. */
  proposals: AdminRequestRow[];
}

/** A request between a person's own reporters as an Admin lists it (#1389): who and what, never its words, only whether it has any. */
export interface AdminRequestRow {
  id: string;
  kind: PeerRequestKind;
  at: number;
  from: { machine: string; name: string | null };
  to: { machine: string; name: string | null };
  fromKey: string;
  toKey: string;
  level: PeerLevel | null;
  /** Who asked: `Admin` for a proposal, the orchestrator's name otherwise. */
  by: string;
  /** A held message's text, or an agent's reason, is there to be read through the read route. */
  hasWords: boolean;
}

/** One request with its words (#1389), for the read an Admin asks for and the person is told of. */
export interface PeerRequestWords {
  id: string;
  kind: PeerRequestKind;
  ownerId: number | null;
  owner: string;
  closed: boolean;
  /** A person's message to an agent: two people's content, which this read never serves. */
  fromPerson: boolean;
  from: { machine: string; name: string | null };
  to: { machine: string; name: string | null };
  level: PeerLevel | null;
  /** The two sessions of a held message, which name its conversation; null for an access request. */
  fromSessionId: string | null;
  toSessionId: string | null;
  /** A held message's text or an agent's reason; null when there are no words. */
  text: string | null;
}

/** What the Stored activity table shows about a session. */
export interface SessionMeta {
  name: string;
  project: string | null;
  owner: string | null;
}

export interface ActivityHistoryOpts {
  now: () => number;
  /** The Admin's choice, read on every call so a change takes effect at once. */
  settings: () => ActivityHistorySettings;
  /** Whether the `activity-feed` flag is on. Off, nothing is captured. */
  featureOn?: () => boolean;
  /** Whether the session is on the wall (running or waiting). Policy `end` removes the rest. */
  isLive: (sessionId: string) => boolean;
  /** The ids of the session's running agents, for the loops the server asks the mod to send. */
  agentsOf?: (sessionId: string) => string[];
  /** Whether the server runs with a sign-in token. Nothing is kept without one. */
  authOn: boolean;
  /** Bytes in a gigabyte for the size cap; tests lower it. */
  capBytesPerGb?: number;
  /** Rows deleted per transaction in a purge or delete; about 5,000 keeps one chunk well under 100 ms. Tests lower it. */
  chunkRows?: number;
  /** How long one chunk of a removal should take, in milliseconds; the chunk size follows it, up to `chunkRows`. */
  chunkMs?: number;
  /** Entries counted per slice when a filter on the time or loop of entries is worked out for a session. Tests lower it. */
  sliceRows?: number;
  /**
   * Runs one synchronous step of a chunked operation (a chunk, a slice, a settle). The storage adapter takes the file's lock
   * here, so another caller runs between two steps exactly where the event loop used to get a turn. Without it a step runs at once.
   */
  step?: <T>(fn: () => T) => Promise<T>;
}

/** What one purge run removed. `bytes` is the size of the entries; `freed` is what the file gave back after compaction. */
export interface PurgeResult {
  entries: number;
  bytes: number;
  sessions: number;
  freed: number;
}

/** What the Stored activity table and the Admin's table show about a session. */
export interface RecordingMeta {
  name: string;
  project: string | null;
  owner: string | null;
}

export interface RecordingsOpts {
  now: () => number;
  /** The Admin's limits, read on every call so a change takes effect at once. */
  settings: () => RecordingSettings;
  /** Whether the `session-recording` flag is on. */
  flagOn: () => boolean;
  /** Whether the server runs with a sign-in token. Nothing is recorded without one. */
  authOn: boolean;
  /** Whether the session is on the wall (running, waiting or lingering). A recording that is not live is not capturing. */
  isLive: (sessionId: string) => boolean;
  /** Every loop of the session with the name the layer shows. */
  loopsOf: (sessionId: string) => { loop: string; name: string }[];
  /** Credentials of this server, replaced wherever they appear in a stored entry. */
  secrets?: () => readonly string[];
  /** Runs a heavy operation one at a time with the Activity history's own, and gives the file's freed space back. */
  exclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  compact?: () => Promise<number>;
  /** Rows deleted per transaction in a purge or delete. Tests lower it. */
  chunkRows?: number;
  /** Runs one synchronous step of a chunked operation; the storage adapter takes the file's lock here. Without it a step runs at once. */
  step?: <T>(fn: () => T) => Promise<T>;
}

/** What happened to a recording that the Admin log should hear of and the routes did not cause. */
export type RecordingTrail =
  | { kind: 'limit'; sessionId: string; which: RecordingLimit; bytes: number }
  | { kind: 'stopped'; sessionId: string; by: string }
  | { kind: 'carried'; sessionId: string; from: string; by: string | null };

export interface RecordingTotals {
  recordings: number;
  bytes: number;
  running: number;
}

export interface RemoveResult {
  entries: number;
  sessions: number;
  bytes: number;
  freed: number;
  /** One per recording removed, for the Admin log. */
  each: { sessionId: string; name: string; entries: number; bytes: number }[];
}

export interface PurgeRecordingsResult {
  entries: number;
  bytes: number;
  sessions: number;
  freed: number;
}

export type StoredState = Exclude<RecordingState, 'off'>;

/**
 * The longest id (a session, an agent, an event, a reporter's session) a store takes (#1177). One database holds an id in a 255-character key column and
 * the others hold any length, so an id above this is outside what the stores agree on. None reaches one over the wire: a report and a hook
 * cut an id to `LIMITS.id` (200) first, so a longer one is never stored. A caller that skips the wire keeps to this.
 */
export const ID_MAX = 255;

/** The longest source address stored, and so the longest one a key holds: a key column can be bounded in one adapter and not another, so the cut is made here, once, for all (#1153). */
export const SOURCE_MAX = 120;

/** The key a reporter is known by. */
export function keyOf(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'reporterName'>): string {
  const base = s.machineId ? s.machineId : `${s.kind === 'hooks' ? 'hooks' : 'addr'}:${s.source?.slice(0, SOURCE_MAX) ?? 'unknown'}`;
  return base + nameSuffix(s.reporterName);
}

/** The longest owner name a second account's key holds, cut here for the same reason as `SOURCE_MAX` (#1153). */
const OWNER_KEY_MAX = 120;

/** Whether a stored row's owner is the one a report names (#1284): by the person's id when it has one, and otherwise (the admin secret, which has no person) by the name it is recorded under, with no id on the row. */
export function sameAccount(stored: { owner: string | null; owner_id: number | null }, s: { owner: string | null; ownerId?: number | null }): boolean {
  if (s.ownerId !== undefined && s.ownerId !== null) return stored.owner_id === s.ownerId;
  return stored.owner_id === null && stored.owner === s.owner;
}

/** The key a second account on one machine is filed under: `<machine id>#<owner>` plus the name suffix (#221). */
export function apartKeyOf(s: Pick<ReporterSeen, 'machineId' | 'reporterName'> & { owner?: string | null }): string {
  return `${s.machineId}#${(s.owner ?? '').slice(0, OWNER_KEY_MAX)}${nameSuffix(s.reporterName)}`;
}

/**
 * What a reporter's name adds to its key (#849): nothing for the Claude Code reporter, so every key and ignore rule made before
 * the name was stored stays valid, and `@<name>` for any other, so two reporters on one machine are two rows.
 */
function nameSuffix(reporterName: string | undefined | null): string {
  const name = canonicalReporterName(reporterName);
  return name === CLAUDE_REPORTER_NAME ? '' : `@${name}`;
}

export * from './features.js';
export * from './settings.js';
