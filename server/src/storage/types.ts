// The async storage interfaces (#313). Every method of the stores keeps its name, arguments and result, and returns a Promise.
// Each interface is written out here and imports nothing from an adapter, so another database implements this file alone; an
// adapter proves it does by being typed against these interfaces, and a signature that drifts is a compile error there.
import type { BrainReporterStatus } from './brainStatus.js';
import type { AcrossInput, Actor, LinkPauser, PersonLinkOp, AccessOutcome, AnswerOutcome, ConversationSummary, EffectiveRight, LiveOrchestrator, MachineName, MessagePage, MessageRow, MessageThreadPage, ReplyCounts, MessageTrail, PeerChange, PeerMessageEdit, OwnerConversation, OwnerDefaults, PersonMessageInput, PeerListResult, PeerReporterLookup, PeerRequestRow, Refusal, RightRow, RightsTrail, SendOutcome } from '../fleet/peerTypes.js';
import type { ModelPricesView, PeerAnswer, PeerLevel, PeerResult, RecordingAdminRow, RecordingBatch, RecordingGrant, RecordingLoopInfo, RecordingRow, RecordingSettings, RecordingState, RecordingView, Report, WallSettingsView } from '../fleet/protocol.js';
import type { ActivityEntryView } from '../fleet/activity.js';
import type { ActivityHistoryNote, ActivityHistoryPreview, ActivityHistorySettings, LastPurge, StoredActivityList, StoredDeleteBody, StoredDeleteResult, StoredFilter, StoredTotals } from '../fleet/activityHistoryTypes.js';
import type { ModelPrice, Pricing, PriceOverrides } from '../fleet/pricing.js';
import type { BrainMode } from '../../../plugin/core/protocol.js';
import type { OwnVote, StoredWeight, UseKind, UseResult, VoteReason, VoteResult, WeightChange, WeightHistory, WeightSettings, WeightSettingsResult } from './brainWeight.js';
import type { AccessNoticeOwed } from './accessNoticeRows.js';
import type { AccessAlertOwed, AccessAlertRow, AccessGain, AccessLoss } from './accessAlertRows.js';
import type { ServingSettings } from '../tlsRenew.js';
import type { ReporterSettings } from '../tlsReporterRenew.js';
import type { CertToStore, PersonCertRow } from '../tlsClientAuth.js';
import type { ReportQueries } from './reportQueries.js';
import type {
  AdminPeersView, ActivityHistoryOpts, AgentRow, ArchivedChannelRow, ARCHIVED_CHANNEL_SORTS, ChannelDeleteRequest, ChannelDeleteResult, BlowoutRow, CostOf, EventRow, ForgetSetting, GroupListRow, IgnoreKind, IgnoreRule, IgnoreTarget, LogRow, Paged,
  PeerReply, PeerServerSettings, PersonListRow, PersonRow, PurgeRecordingsResult, ChangeBy, GroupPick, GroupRenameRow, GroupSummary, ListIn, MachineRow, GroupNotice, MembershipChangeRow, MembershipResult, PersonGroupRow, PersonMembership, PersonPick, Picks, PEOPLE_SORTS, GROUP_SORTS, MACHINE_SORTS, MEMBER_SORTS, RecordingMeta, RecordingTotals, RecordingsOpts, RemoveResult, ReporterDetail, ReporterList,
  ReporterPlatformCount, ReporterSeen, ReporterState, ReporterVersionCount, RefusedTokenReporter, RetentionPolicy, SampleRow, SessionRow, SessionSpend, SessionWaitRow, StoredState, OwnerPeersView, PageIn, PeerRequestWords, PurgeResult, SessionMeta, RecordingTrail, StorageInfo,
} from './rows.js';
import type { PeerLimits } from './settings.js';
import type { BrainReviewApi } from './brainReviewRows.js';
import type { BrainOffersApi } from './brainOfferRows.js';
import type {
  BrainActor, BrainActorKind, BrainEdge, ChatSource, ImportAsk, MergeNotice, SyncFolderChange, SyncFolderNote, SyncFolderRow, SyncIndexSize, BrainLimits, BrainLimitsResult, BrainReader, BrainRequest, BrainSweep, ConflictChoice, ConflictRow, MirrorEntryIn, MirrorFolder, MirrorRow, NewConflict, NewSyncUpload, SyncSetItem, SyncUpload, SyncFirst, BrainContentIn, DecidedRequest, FlagResult, NewRequest, ProjectAct, RequestQuery, IndexedMemory, IndexPage, ListedMemory, LogEntry, MemoryFilter, MemoryRow, MemorySummary, MemoryView, NewLogEntry, NewMemory, NewShown, ProjectNoticeIn, ProjectNoticeRow, ReadableList, SaveMemory, StoredMemoryQuery, SweepOptions, TagCount, TagTableRow, TaggedMemory, VersionRow,
} from './brainRows.js';
import type {
  DirectoryRuleRow, MAINTAINER_SORTS, MemberProject, PROJECT_GROUP_SORTS, PROJECT_SORTS, ProjectChangeRow, ProjectDetail, ProjectGroupRow, MaintainAsk, ProjectListRow, ProjectMaintainerRow, ProjectPick,
  ProjectRecordRow, ProjectRow, RULE_SORTS, SessionProject, SessionStart,
} from './projectRows.js';

/** A function becomes one returning a Promise of the same result; anything else is kept. Used only over the neutral interfaces below. */
export type Async<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : T[K];
};

/** Sessions, agents, events, blowouts, samples and spend (the synchronous `FleetDb` of before, now async), and the report and rollup queries (#484). */
export interface FleetStoreApi {
  upsertSession(row: SessionRow): Promise<void>;
  getSession(id: string): Promise<SessionRow | undefined>;
  /** What the session has waited on its person for (#722), or undefined before its first report was stored after the upgrade. */
  getSessionWait(id: string): Promise<SessionWaitRow | undefined>;
  putSessionWait(row: SessionWaitRow): Promise<void>;
  /**
   * The rows of the sessions among `ids`, in the order the ids were given; an id with no session is left out. One read for all of
   * them (#906). The `...Of` methods below do the same for one kind of row: each answers with a key for every id asked, an empty
   * list or 0 for one with nothing, in the order of `ids`, and each list is in the order its one-session method gives.
   */
  getSessions(ids: string[]): Promise<SessionRow[]>;
  /** Sessions that may be in the live set: not dropped, and either not ended or ended after `endedAfter`. */
  liveCandidates(endedAfter: number): Promise<SessionRow[]>;
  setDropped(id: string, at: number): Promise<void>;
  deleteSession(id: string): Promise<boolean>;
  /** The session that continued `id` after a /clear, if any (the newest when there are several). */
  clearedInto(id: string): Promise<string | null>;
  /** Sessions that ended (or were dropped) in [from, to). */
  endedBetween(from: number, to: number): Promise<SessionRow[]>;
  /**
   * Every session's share of the spend at or after `since`, in the order `costTodayByOwner` adds them, so a cut of it adds up
   * to the same total (#482). `priced` is false when the session has no price (its `usd` is then 0).
   */
  sessionSpendSince(since: number, cost?: CostOf): Promise<SessionSpend[]>;
  /** Σ cost_usd_est of the agents of each session `spendSince(since)` looks at, repriced with `cost`; a session with no agents is not in the map. */
  agentCostsSince(since: number, cost: CostOf): Promise<Map<string, number>>;
  /** Σ spend at or after `since`. */
  costSince(since: number, cost?: CostOf): Promise<number>;
  /** `costSince` split by owner, with the group each owner is in (Admin, no owner and no group give null), largest first. */
  costByOwnerSince(since: number, cost?: CostOf): Promise<{ owner: string | null; group: string | null; costUsd: number }[]>;
  /** `costSince` and `costByOwnerSince` from one pass over the sessions, so the total is the sum of the split. */
  spendTotals(since: number, cost?: CostOf): Promise<{ total: number; byOwner: { owner: string | null; group: string | null; costUsd: number }[] }>;
  /**
   * The one group of a session's owner, by the owner's `people.id` (#1284): the group they have been in longest, the lower group id first
   * when two were added at the same time (#1390). Every figure that needs one group per person uses this one, so a person in several is
   * counted once. Null for the admin secret, a person who was deleted (no id) or a person with no group.
   */
  groupOfOwner(ownerId: number | null): Promise<string | null>;
  /** `groupOfOwner` for many owners at once (#906): a key for every id asked. */
  groupsOfOwners(ownerIds: (number | null)[]): Promise<Map<number | null, string | null>>;
  /**
   * Every group each of these owners is in that is not archived (#1491), as `{ id, name }`, in the order they were added and the lower group id first when two were added at the same time: the first is
   * `groupOfOwner`. A key for every id asked, with an empty list for a person in none or an id nobody holds. Only the wall's people and group view reads it; a total that needs one group per person
   * keeps `groupOfOwner`, so no figure counts a person twice.
   */
  allGroupsOfOwners(ownerIds: number[]): Promise<Map<number, { id: number; name: string }[]>>;
  distinctReporterVersions(): Promise<string[]>;
  /** What the database says about itself: its engine and version, the schema version Podium reached and its size (null when it cannot be told) (#862). */
  engineInfo(): Promise<StorageInfo>;
  upsertAgent(row: AgentRow): Promise<void>;
  getAgents(sessionId: string): Promise<AgentRow[]>;
  /** The agents of one session with these ids (#952), ordered as `getAgents` orders them within one statement (a long list of ids is split); an id with no agent is left out. */
  getAgentsByIds(sessionId: string, agentIds: string[]): Promise<AgentRow[]>;
  /** `getAgents` for many sessions at once (#906). */
  getAgentsOf(sessionIds: string[]): Promise<Map<string, AgentRow[]>>;
  /** `upsertAgent` for every row, in one statement per table (#906); the rows may belong to different sessions. */
  upsertAgents(rows: AgentRow[]): Promise<void>;
  /** Keeps the full texts a report carried; a text the report leaves out is left as it was. */
  upsertAgentTexts(sessionId: string, agentId: string, t: { prompt?: string; answer?: string }): Promise<void>;
  /** `upsertAgentTexts` for many agents of one session in one statement (#906); the same agent is not named twice. */
  upsertAgentTextsMany(sessionId: string, texts: { agentId: string; prompt?: string; answer?: string }[]): Promise<void>;
  getAgentTexts(sessionId: string, agentId: string): Promise<{ prompt: string | null; answer: string | null } | null>;
  /** Marks every running or queued agent of a session aborted. */
  abortOpenAgents(sessionId: string, at: number): Promise<void>;
  /** Inserts an event unless its id exists. Resolves true when it was new. */
  insertEvent(row: EventRow): Promise<boolean>;
  /** Newest first. `before` is exclusive on event time. */
  listEvents(opts: { sessionId?: string | null; before?: number | null; limit: number }): Promise<EventRow[]>;
  countEvents(sessionId?: string): Promise<number>;
  countAutoCompactions(sessionId: string): Promise<number>;
  insertBlowout(row: Omit<BlowoutRow, 'id'>): Promise<void>;
  getBlowouts(sessionId: string): Promise<BlowoutRow[]>;
  /** `getBlowouts` for many sessions at once (#906). */
  getBlowoutsOf(sessionIds: string[]): Promise<Map<string, BlowoutRow[]>>;
  /** `countAutoCompactions` for many sessions at once (#906). */
  countAutoCompactionsOf(sessionIds: string[]): Promise<Map<string, number>>;
  countBlowouts(sessionId?: string): Promise<number>;
  /** The latest sample strictly before second `t`. */
  sampleBefore(sessionId: string, t: number): Promise<SampleRow | undefined>;
  latestSample(sessionId: string): Promise<SampleRow | undefined>;
  /** `latestSample` for many sessions at once (#750). A session with no sample has no entry. */
  latestSamplesOf(sessionIds: string[]): Promise<Map<string, SampleRow>>;
  /** Writes the sample for second `t`, replacing one already there (at most one per second). */
  upsertSample(row: SampleRow): Promise<void>;
  /** Writes a sample only if that second has none yet. */
  insertSampleIfAbsent(row: SampleRow): Promise<void>;
  samplesSince(sessionId: string, fromT: number): Promise<SampleRow[]>;
  /** `samplesSince` for many sessions at once (#906). */
  samplesSinceOf(sessionIds: string[], fromT: number): Promise<Map<string, SampleRow[]>>;
  /** Σ tokens_delta per second across all sessions, for seconds >= fromT. */
  fleetTokensPerSecond(fromT: number): Promise<{ t: number; v: number }[]>;
  /** Positive cost increase per minute across all sessions, for seconds >= fromT (minute = floor(t/60)). */
  fleetCostPerMinute(fromT: number, cost?: CostOf): Promise<{ m: number; v: number }[]>;
  /** Deletes old samples, events, ended sessions (with their rows) and admin log rows. Resolves with what was deleted. */
  retain(now: number, p: RetentionPolicy): Promise<{ samples: number; events: number; sessions: number; adminLog: number }>;
}

/** The fleet store and the report and rollup queries behind Admin > Reporting. */
export type FleetStore = FleetStoreApi & Async<ReportQueries>;

/** People, groups, the admin log and the settings they own. */
export interface PeopleStoreApi {
  /**
   * Makes a person in any number of groups, all or nothing: an unknown group rejects and nothing is made. `groups` in the result are the
   * ones they were put in, in the order given.
   */
  createPerson(rawName: string, groups?: number | readonly number[] | null, now?: number, by?: ChangeBy): Promise<{ person: PersonRow; token: string; groups: { id: number; name: string }[] }>;
  getPerson(id: number): Promise<PersonRow | undefined>;
  findByKeyId(keyId: string): Promise<PersonRow | undefined>;
  findByName(name: string): Promise<PersonRow | undefined>;
  /** New token for a person; the old one stops working and a revoked person is restored. Null if no such person. */
  rotate(id: number, now?: number, by?: ChangeBy): Promise<{ person: PersonRow; token: string } | null>;
  /**
   * Lifts a revocation without touching the token, as a certificate reissue does. True if the person was revoked. A restore (and a rotate of a revoked person) writes a `restored` line in every live group of
   * theirs, and a revoke a `revoked` line, even in a group with fewer than two members (#1488); a person who was not revoked, and a group that is archived, write nothing. Who is told is stored with each line.
   */
  restore(id: number, now?: number, by?: ChangeBy): Promise<boolean>;
  revoke(id: number, now?: number, by?: ChangeBy): Promise<boolean>;
  /**
   * The notices a person is owed (#1488): one for each change to a group's channel they were told of and have not acknowledged, oldest first (by time, then by change). A person is told of the change when they
   * are a current member of its channel at that moment (the person who acted is not), the person who was removed or revoked is told with kind `removed` (severity `critical`, and an acknowledgement is only
   * their closing it), and every Admin and every current member is told of an archive and an unarchive (kind `admin` for an Admin who is not a member). Bound to the group's and the person's id, so a rename,
   * an archive or a reused name moves nothing. A group with fewer than two members has no channel and tells nobody; a change to a group that is archived writes no line and tells nobody. A deleted person is owed none.
   */
  groupNoticesOwed(personId: number): Promise<GroupNotice[]>;
  /** Acknowledges one notice, by the change and the person. True when it was owed and now is not; false when there is no such notice or it was acknowledged before. */
  acknowledgeGroupNotice(changeId: number, personId: number, now?: number): Promise<boolean>;
  /**
   * Rejects, changing nothing, when `id` is the only active member of Administrators: revoking their token would leave nobody
   * who can sign in to Admin with a name and a token (#583). A person outside the group, or already revoked, is fine.
   */
  assertNotLastAdministrator(id: number): Promise<void>;
  /**
   * Deletes these people in one step (#243); unknown ids are skipped. Their machines and group memberships go with them, each membership
   * recorded as removed. Sessions, spend and Admin log entries keep the name as text. Refuses, deleting nobody, if it would leave
   * Administrators with no active member. Resolves with the people it removed.
   */
  deleteMany(ids: number[], now?: number, by?: ChangeBy): Promise<PersonRow[]>;
  /**
   * Records a report from a person: the time and the machine it came from. A machine that sent an id is listed once as
   * `name (first four of id)`; one that did not is listed by its source address. The list is bounded (#379).
   */
  touch(personId: number, address: string | null, now: number, machine?: { name: string; id: string } | null): Promise<void>;
  /**
   * Adds a person to a group, in one step with its checks and its record. Resolves null for an unknown person or group, and
   * `changed: false` when they are already in it. Rejects, changing nothing, when their token is revoked.
   */
  addToGroup(personId: number, groupId: number, now?: number, by?: ChangeBy): Promise<MembershipResult | null>;
  /**
   * Takes a person out of a group, as `addToGroup` adds one. Rejects, changing nothing, when their token is revoked, or the group is
   * Administrators and they are its only active member.
   */
  removeFromGroup(personId: number, groupId: number, now?: number, by?: ChangeBy): Promise<MembershipResult | null>;
  /** The people, searched by name, group name or machine, and sorted over the whole list. */
  list(opts: ListIn<(typeof PEOPLE_SORTS)[number]>): Promise<Paged<PersonListRow>>;
  /** A person with what Admin says about their groups, or undefined. */
  membershipOf(personId: number): Promise<PersonMembership | undefined>;
  /** A person's groups, searched by group name. */
  groupsOfPerson(personId: number, opts: ListIn<(typeof GROUP_SORTS)[number]>): Promise<Paged<PersonGroupRow>>;
  /** The machines a person has reported from, searched by name. */
  machinesOfPerson(personId: number, opts: ListIn<(typeof MACHINE_SORTS)[number]>): Promise<Paged<MachineRow>>;
  /** A group's members, searched by name. */
  membersOfGroup(groupId: number, opts: ListIn<(typeof MEMBER_SORTS)[number]>): Promise<Paged<PersonMembership>>;
  /** Groups to pick from: those not yet had first, then those whose name starts with the search, then by name. */
  pickGroups(opts: { q?: string; personId?: number; have?: readonly number[]; limit?: number }): Promise<Picks<GroupPick>>;
  /** People to pick for a group: those who can be added first (not in it, token not revoked), then those whose name starts with the search, then by name. */
  pickPeople(opts: { q?: string; groupId: number; limit?: number }): Promise<Picks<PersonPick>>;
  /** Every membership added or removed, newest first. */
  membershipChanges(opts: Partial<PageIn>): Promise<Paged<MembershipChangeRow>>;
  /**
   * Makes a group. The name is folded to lowercase and checked as a public channel's name is (`^[a-z0-9][a-z0-9-]{0,39}$`; `general` and `group` are reserved). Rejects, making nothing, with `invalid` and a reason a
   * form can show for a name outside the format, and with `duplicate` for a name another group or a public channel already has: groups and public channels share one list of names (#1504).
   */
  createGroup(rawName: string, now?: number): Promise<{ id: number; name: string }>;
  /**
   * Changes a group's name, checked as `createGroup` checks one. Rejects, changing nothing, for the built-in group (`invalid`), for a name outside the format (`invalid`), for a name another group or a public channel has,
   * or the built-in group has (`duplicate`), for an archived group (`archived`: its name is `<name>-<archiveEpoch>` until it is unarchived) and for an unknown group (`not_found`). Resolves with the group as it is named now. The group and its channel share one id, so one transaction changes both names and nothing else: the id, the memberships, the messages and the `gch:<id>` thread are as they were, and the old name is free at once. One permanent line, "<by> renamed this group from <old> to <new>", is written in the channel in the same transaction, from `group_changes` like the membership lines and never swept; a rename to the name it already has changes and writes nothing. A name an archived group had before it was archived is not held, so another group may take it (#1487).
   */
  renameGroup(id: number, rawName: string, now?: number, by?: ChangeBy): Promise<{ id: number; name: string }>;
  /** The groups the upgrade to the channel format renamed, oldest first, so every Admin can be told which. Empty on a server that never had a name to convert. */
  groupRenames(): Promise<GroupRenameRow[]>;
  getGroup(id: number): Promise<{ id: number; name: string } | undefined>;
  groupSummary(id: number): Promise<GroupSummary | undefined>;
  /**
   * What the Admin calls deleting a group is its archive (#1486, DECISIONS 88 rule 7): the group and its channel, which share one id, are archived in one transaction, and nothing is removed. The group's name is released by
   * renaming it `<name>-<archiveEpoch>` (the milliseconds of `now`); its memberships stay as the record of who was in it; its channel (a group of two or more has one) keeps its original name for the unarchive. One permanent line,
   * "Archived on <date>" by `by`, is written in the channel, and a membership change while the group is archived writes none. An archived group is in no list of groups, in no person's groups and is no person's main group,
   * and its channel is found by no one. Resolves with the people who were in it, by name, or null for an unknown or an already archived group. Rejects for Administrators.
   */
  deleteGroup(id: number, now?: number, by?: ChangeBy): Promise<{ id: number; name: string }[] | null>;
  /**
   * Undoes the archive of a group that has a channel, under the same id: the original name comes back, the memberships and the channel with its messages were never gone, and one permanent line, "Unarchived on <date>" by `by`,
   * is written. Resolves with the group, or null for a group that is unknown, is not archived or never had a channel (nothing to unarchive). Rejects with `duplicate`, changing nothing, while another group or a public channel has
   * the original name, and with `delete_pending` while a request to delete the group for good is open (#1496; a lapsed one is ended first, and an ended one is cleared). It is the one call that restores an archived group; the page that calls it is #1511.
   */
  unarchiveGroup(id: number, now?: number, by?: ChangeBy): Promise<{ id: number; name: string } | null>;
  /**
   * The archived group channels, for Admin > Archived channels (#1511): one row for each archived channel, which is a group that had two members or more (a group with fewer has no channel and is never listed). A row has the id
   * the group and its channel share, the name it was archived under, its own name, when and by whom it was archived, the people in it whose token is not revoked and the messages not deleted by their author, its request to be deleted for good (`request`, null when none; #1496), and never any text.
   * `q` matches part of either name, in any case, and a wildcard is a letter. Sorted by `ARCHIVED_CHANNEL_SORTS` (the first, when it was archived, is the default), then by the archived name and the id, and paged.
   */
  listArchivedChannels(opts: ListIn<(typeof ARCHIVED_CHANNEL_SORTS)[number]>): Promise<Paged<ArchivedChannelRow>>;
  /**
   * Asks for an ARCHIVED group to be deleted for good (#1496, DECISIONS 88), with its channel, which share one id. Only a named Admin (a person whose token is not revoked and who is in Administrators) can ask, never the admin
   * secret, and asking is that Admin's own approval. Every Admin named at that moment is asked, as a snapshot: one made an Admin later need not approve, one deleted, revoked or taken out of Administrators later no longer counts.
   * When the asker is the only Admin, their approval is enough and the delete runs at once (`deleted`); otherwise the request is `open` for seven days and each Admin but the asker is told. A new request replaces an ended one
   * (`refused`, `expired`) and its answers. Rejects, changing nothing, with `not_found` (unknown group), `deleted` (already deleted), `not_archived` (a live group), `no_named_admin` and `already_open`. A request past its seven days is
   * ended as `expired` first. The delete removes, in one transaction and by the group's id: the channel's messages, agents, read counts, Admin-read records and flags; its membership lines and their acknowledgements; the memberships; the project assignments; the channel row; the group's renames; and the group's name wherever it is kept (the spend rows, the project history), which becomes `(deleted group <id>)`. The group row stays under that name with `deleted_at` set, so the id is never given out again and the spend history under it stays. Nothing of the delete is a line of any channel; every Admin has the events (a request, an approval, a refusal, a lapse, the delete) as notices that hold counts and never a name or text.
   */
  requestChannelDelete(groupId: number, personId: number, now?: number): Promise<ChannelDeleteResult>;
  /**
   * An Admin's answer to an open request. Only an Admin asked when it was made, and still a named Admin, can answer; one refusal ends it (`refused`) and every Admin is told; the last approval deletes the group for good in the same
   * transaction (`deleted`) and tells every Admin. Rejects, changing nothing, with `not_open` (no open request), `no_named_admin` and `already_answered` (answering twice has no second effect). A request past its seven days is ended as
   * `expired` by this call, which resolves with `expired` and answers nothing.
   */
  answerChannelDelete(groupId: number, personId: number, answer: 'approve' | 'refuse', now?: number): Promise<ChannelDeleteResult>;
  /** The Admin who asked takes the request back: it and its answers are removed and nobody is told (the Admin log records it, by the caller). Rejects with `not_open` and `not_requester`. An ended request cannot be cancelled. */
  cancelChannelDelete(groupId: number, personId: number): Promise<{ name: string }>;
  /** Ends every open request whose seven days have passed as `expired`, telling every Admin of each. Resolves with the groups, in id order, each with its name as it was before it was archived (for the Admin log). */
  expireChannelDeletes(now?: number): Promise<{ id: number; name: string }[]>;
  /** A group's request, open or ended, or null. An open one past its time is read as it was stored until a sweep or a call ends it; `expiresAt` says. */
  getChannelDelete(groupId: number): Promise<ChannelDeleteRequest | null>;
  listGroups(opts: ListIn<(typeof GROUP_SORTS)[number]>): Promise<Paged<GroupListRow>>;
  /** Every group, for the report filters. */
  allGroups(): Promise<{ id: number; name: string; builtIn: boolean }[]>;
  /** The built-in administrators group's id, found by its stored flag and never by its name. */
  administratorsGroupId(): Promise<number | null>;
  /** True when the person exists, their token is not revoked and one of their groups is Administrators. */
  isAdministrator(personId: number): Promise<boolean>;
  /** The administrator a presented token belongs to, or undefined (unknown, revoked, wrong token or not in Administrators). */
  findAdministratorByToken(token: string): Promise<PersonRow | undefined>;
  /** Never pass a token or the admin secret in `detail`. */
  log(kind: string, detail: string, source: string, now?: number, actor?: string | null): Promise<void>;
  listLog(opts: Partial<PageIn>): Promise<Paged<LogRow>>;
}

/** The reporter lookup the peer service reads; the same shape as `PeerReporterLookup` with async methods. */
export type AsyncPeerReporterLookup = Async<PeerReporterLookup>;

/** Reporters, ignore rules and the forget setting. `peerLookup()` stays synchronous: it reads nothing until a method is called. */
export interface ReporterStoreApi {
  /** Every key a report from this sender can be known by: its own, and the row that already holds its session (#166). */
  keysFor(s: Pick<ReporterSeen, 'kind' | 'machineId' | 'source' | 'sessionId' | 'reporterName'> & { owner?: string | null; ownerId?: number | null }): Promise<string[]>;
  /** Notes one accepted report: creates the reporter or updates it, and links the session. Resolves with the reporter's key. */
  record(s: ReporterSeen, now: number): Promise<string>;
  /** Reporters as orchestrator messaging needs them (#347). Answers at once; each read through it is async. */
  peerLookup(): AsyncPeerReporterLookup;
  /** Whether any reporter has ever reported to this server: an existing install, for the TLS defaults (#589). */
  hasAny(): Promise<boolean>;
  /** Keeps a short, memory-only list of refused reports by source address, for the detail view. The reason is one of the server's own fixed phrases. */
  rejected(source: string | null, reason: string, now: number): Promise<void>;
  /**
   * Remembers that a reporter of this person (known from a verified token's key id, never the token) was refused over HTTP (#684): one row per person and source,
   * with the first and last time and a count. The machine name is the one a reporter of that person last reported from the same source, or null.
   * Rows past `REFUSED_TOKEN_RETAIN_MS` since their last refusal go in the same write.
   */
  noteRefusedToken(r: { personId: number; source: string; reason: string }, now: number): Promise<void>;
  /** The person's refused token reporters, newest refusal first, left out once past `REFUSED_TOKEN_RETAIN_MS`. A report with a certificate from the same source or machine name clears the row (see `record`). */
  refusedTokenReporters(personId: number, now: number): Promise<RefusedTokenReporter[]>;
  /**
   * How many reporters run each version, among the mod reporters heard from at or after `since` (a hooks-only sender has no version and is left out),
   * one row per reporter name as stored, version, build and nightly day, ordered by those four as text (#862, #1394). The caller sorts the versions as numbers.
   */
  versionCounts(since: number): Promise<ReporterVersionCount[]>;
  /** The same count cut by the operating system the reporter sent too (#724), ordered by name, version, then system as text. A reporter that sent no system has a null `os`. */
  platformCounts(since: number): Promise<ReporterPlatformCount[]>;
  list(opts: { page?: number; pageSize?: number; q?: string; state?: string; sort?: string; dir?: number; admin?: boolean }, now: number): Promise<ReporterList>;
  /** Every key a filtered view holds, not one page of it: what "select all in this filter" removes. */
  keys(opts: { q?: string; state?: string; admin?: boolean }, now: number): Promise<string[]>;
  get(key: string, now: number, opts?: { page?: number; pageSize?: number }): Promise<ReporterDetail | undefined>;
  /** Takes a reporter off the list; it comes back if it reports again. Its sessions are not touched. */
  remove(key: string): Promise<boolean>;
  /** Removes these reporters in one step; unknown keys are skipped. Resolves with how many went. Sessions are not touched. */
  removeMany(keys: string[]): Promise<number>;
  /** Removes every reporter in one state ("Not since restart", say). Resolves with how many went. */
  removeState(state: ReporterState, now: number): Promise<number>;
  listIgnores(): Promise<IgnoreRule[]>;
  /** The first rule a reporter matches, or undefined. */
  ignoredBy(t: IgnoreTarget): Promise<IgnoreRule | undefined>;
  /** Adds a rule (an identical one is kept once) and takes the reporters it matches off the list. Rejects on a bad rule. */
  addIgnore(kind: IgnoreKind, pattern: string, now: number): Promise<IgnoreRule>;
  removeIgnore(id: number): Promise<boolean>;
  /** Off until the Admin turns it on; the days are kept while it is off. */
  forgetSetting(): Promise<ForgetSetting>;
  /** Rejects when `days` is not a whole number from 1 to 3650. */
  setForgetSetting(s: Partial<ForgetSetting>): Promise<void>;
  /** Removes reporters not heard from for the set number of days, when the setting is on and the server has been up for an hour. Resolves with how many went. */
  forgetStale(now: number): Promise<number>;
}

/** What the peer service needs from the server that opens it. */
export interface PeerStoreOptions {
  now: () => number;
  /** The Admin's `peer-messaging` flag. */
  flagOn: () => boolean;
  /** When the server started: a reporter last heard before it is "Not since restart". */
  startedAt: number;
}

/** The Admin's messaging settings, in one stored value; unset values take the defaults. */
export interface PeerSettingsStoreApi {
  get(): Promise<PeerServerSettings>;
  /** Saves the given values. Every value is checked first, and nothing is saved when one fails. */
  set(patch: Record<string, unknown>): Promise<{ ok: true; settings: PeerServerSettings } | { ok: false; error: string }>;
  limits(): Promise<PeerLimits>;
  retainMs(): Promise<number>;
}

/** The rights between reporters, the owners' defaults and the requests for access. */
export interface PeerRightsStoreApi {
  effective(from: string, to: string): Promise<EffectiveRight>;
  /** An owner is a person's `people.id` (#1284), never the name: null owns nothing. */
  rightsOf(ownerId: number | null): Promise<RightRow[]>;
  defaults(ownerId: number | null): Promise<OwnerDefaults>;
  limits(ownerId: number | null, server: PeerLimits): Promise<PeerLimits>;
  setRight(ownerId: number, from: string, to: string, level: PeerLevel, actor: Actor): Promise<{ ok: true; right: RightRow | null } | Refusal>;
  pauseLink(ownerId: number | null, a: string, b: string, paused: boolean, actor: Actor): Promise<{ ok: true } | Refusal>;
  pauseReporter(key: string, paused: boolean, actor: Actor): Promise<{ ok: true; links: number } | Refusal>;
  /** The link from a person (`person:<id>`, #1284) to another person's agent's reporter (#1034), or null. A `none` row is a removed link. */
  personLink(personKey: string, toKey: string): Promise<RightRow | null>;
  propose(from: string, to: string, level: PeerLevel, actor: Actor): Promise<{ ok: true; request: PeerRequestRow } | Refusal>;
  requestAccess(input: { ownerId: number; fromKey: string; toKey: string; right: 'see' | 'send'; reason: string; by: string; fromSession: string }): Promise<AccessOutcome | Refusal>;
  openRequests(ownerId: number | null, about?: string): Promise<PeerRequestRow[]>;
}

/**
 * Orchestrator messaging (#347, SPEC 7.7): the rights, the messages and the Admin's limits, with the live directory of
 * orchestrators they work from. Each method that touches storage is one step: a rights check and the insert it allows,
 * an answer and the delivery it causes, a retention pass, all happen without another peer call between them. The one
 * method that reads memory only (`messages.live`) answers at once, so a route can check and act in one turn.
 */
export interface PeerStoreApi {
  /** The reporters the service reads, as the table has them. */
  readonly reporters: AsyncPeerReporterLookup;
  /** The Admin's `peer-messaging` flag. */
  flagOn(): boolean;
  /** Replaced by the routes, so a right's event reaches the logs. It runs inside the step that caused it, with a lookup of machine names that answers at once. */
  onRights: (t: RightsTrail, machine: MachineName) => void;
  /** Replaced by the routes, so a message's event reaches the logs. */
  onMessage: (t: MessageTrail, machine: MachineName) => void;
  /** Replaced by the routes: runs `fn` with `src` as the address the log rows it causes name. */
  withSource: <T>(src: string, fn: () => T) => T;
  readonly settings: PeerSettingsStoreApi;
  readonly rights: PeerRightsStoreApi;
  readonly messages: {
    /** The live directory is memory, so this answers at once. */
    live(sessionId: string): LiveOrchestrator | null;
    list(sessionId: string): Promise<PeerListResult>;
    /** One stored message by id, with its text, or null. */
    message(id: string): Promise<MessageRow | null>;
    send(fromSession: string, to: string, text: string): Promise<SendOutcome | Refusal>;
    result(sessionId: string, id: string, result: PeerResult): Promise<'new' | 'repeat' | 'unknown'>;
    conversations(filter: { ownerId?: number; since?: number; liveOnly?: boolean }): Promise<ConversationSummary[]>;
    conversation(a: string, b: string): Promise<MessageRow[]>;
    /** The person writes to one of their live agents, alone or into a conversation between two agents (#1034). Refused when the agent is not live (404 when unknown, 409 when it has ended). */
    sendFromPerson(input: PersonMessageInput): Promise<MessageRow | Refusal>;
    /** A person writes to another person's agent (#1034): held for the owner's approval, or sent over an open link; refused over a removed or paused one. */
    sendAcross(input: AcrossInput): Promise<MessageRow | Refusal>;
    /** One page of the owner's conversation, the newest page first. `before` is the `older` of the page after it; a page back starts strictly before it, so a deleted row cannot break it. Throws for a cursor the server did not give out. */
    page(ownerId: number, a: string, b: string, opts: { before?: string | null; limit: number }): Promise<MessagePage>;
    /** The replies of one root of the owner's conversation (#1608), as `ChannelStoreApi.threadPage` answers for a channel, with the owner check `page` makes (an empty page for a pair the owner does not own); `page` never returns a reply. */
    threadPage(ownerId: number, a: string, b: string, root: string, opts: { before?: string | null; limit: number }): Promise<MessageThreadPage>;
    /** Each of these roots of the owner's conversation that has a reply, with its count and the time of its newest (#1608); an empty answer for a pair the owner does not own. */
    replyCounts(ownerId: number, a: string, b: string, roots: string[]): Promise<ReplyCounts>;
    /** The author changes the text of one of their own direct messages and of the rows it is merged with (#1269). See `PeerMessagesApi.editMessage`; one step, so a delivery cannot split it. */
    editMessage(id: string, x: PeerMessageEdit): Promise<PeerChange>;
    /** The author deletes one of their own direct messages and the rows it is merged with (#1269): each stays as a tombstone, and one that was not yet handed over ends `dropped` (why `deleted`). See `PeerMessagesApi.deleteMessage`. */
    deleteMessage(id: string, x: { author: number; now: number }): Promise<PeerChange>;
    /** Deletes the owner's messages of one conversation (the link stays), with their pins (#1036). Returns how many; 0 for a conversation of another owner. */
    deleteConversation(ownerId: number, a: string, b: string): Promise<number>;
    /** The summary of the one conversation between two sessions (either order, whichever owner), or null when they have no messages (#1046). One read of that pair, not of every message. */
    conversationOf(a: string, b: string): Promise<ConversationSummary | null>;
    /** Every conversation that exists, each pair of sessions once with its two ids in order (#1309): what the Chat page needs to know which Direct Message threads are there, from one read of the distinct pairs, with no message and no rights read. */
    conversationPairs(): Promise<[string, string][]>;
    /** How many conversations each of the people with these ids takes part in, hidden ones left out, keyed by the id (#1046). One grouped read for all of them; the same number as `ownerConversations(id).length`. */
    conversationCounts(ownerIds: number[]): Promise<Record<number, number>>;
    /** The owner's conversations newest first, with `hiddenAt`; hidden ones (every agent in them has left) only with `includeHidden`. `pairs` limits it to those pairs, each `<session id>|<session id>` in id order, as in a Direct Message thread's name (#1063); an empty list gives none. */
    ownerConversations(ownerId: number, opts?: { includeHidden?: boolean; pairs?: string[] }): Promise<OwnerConversation[]>;
    /** Hides the owner's conversation and keeps its messages for the grace period. Returns how many rows it marked; 0 when already hidden. */
    hideConversation(ownerId: number, a: string, b: string): Promise<number>;
    /** Shows a hidden conversation again: the same peers are back, and the history with them. Returns how many rows it cleared. */
    showConversation(ownerId: number, a: string, b: string): Promise<number>;
    /** Deletes the messages of every conversation hidden longer than the longest resume window of its two agents (#1113), or longer than `graceMs` when neither has one, with their pins (#1036). Returns how many. */
    purgeHidden(now: number, graceMs: number): Promise<number>;
    /** Tells a live agent something in Podium's own voice (#1283): it is handed over with its next reply as a notice with no sender, until the agent confirms it. Memory only; a session that is not live is not told. */
    notice(sessionId: string, text: string): Promise<void>;
  };
  /** After every accepted report from a reporter the server recorded. A `done` report lets go of what waited for the session. */
  note(sessionId: string, reporterKey: string, owner: string, ownerId: number | null, report: Report): Promise<void>;
  replyFor(sessionId: string, allowed: boolean): Promise<PeerReply>;
  answer(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): Promise<AnswerOutcome | Refusal>;
  answerPaused(id: string, ownerId: number, answer: PeerAnswer, actor: Actor): Promise<{ out: AnswerOutcome | Refusal; paused: boolean }>;
  removeLink(ownerId: number | null, a: string, b: string, actor: Actor): Promise<{ ok: true } | Refusal>;
  /** Opens, pauses, resumes or removes the link between a person and another person's agent's reporter (#1034). A removal also drops what still waits on it. The caller checks who may ask. */
  setPersonLink(personKey: string, toKey: string, op: PersonLinkOp, actor: Actor, pausedBy?: LinkPauser): Promise<{ ok: true; right: RightRow | null } | Refusal>;
  /** The owner's defaults, checked against the Admin's limits as they are in the same step. */
  setDefaults(ownerId: number, patch: Record<string, unknown>, actor: Actor): Promise<{ ok: true; defaults: OwnerDefaults } | Refusal>;
  /** What My reporters shows of the person with this `people.id`: their reporters, rights, defaults and requests all found by it (#1284). */
  ownerView(ownerId: number, now: number): Promise<OwnerPeersView>;
  /** What Admin > Reporters draws of a reporter, with one page of its owner's open requests and none of their words (#1389). Null for an unknown key. */
  adminView(key: string, page?: Partial<PageIn>): Promise<AdminPeersView | null>;
  /** One request with its words, open or closed, or null (#1389). An Admin gets them only through the route that records the read and tells the person first. */
  requestWords(id: string): Promise<PeerRequestWords | null>;
  /** The orchestrator is forgotten, and what still waits for it is dropped. */
  ended(sessionId: string): Promise<void>;
  deleted(sessionIds: string[]): Promise<void>;
  /** The flag went off: every held message is dropped. */
  dropAll(): Promise<void>;
  /**
   * The hourly sweep of conversations, closed requests and messages whose session is gone. A quiet conversation keeps its pinned messages until they are unpinned; a message whose session is gone goes with
   * its pin, since no one can read it again (#1036).
   */
  retain(): Promise<{ messages: number; requests: number }>;
}

/** Who wrote a channel message. */
export type ChatAuthorKind = 'person' | 'orchestrator' | 'subagent' | 'reporter';

/** Where a mentioned agent stands with a message: `approval` while the agent's owner (another person) has not yet said yes, `waiting` to be taken, `working` on it, `done`, `not-delivered` (with a `why`), `held` while the channel is paused, or `dropped` (with a `why`) when it ended first. */
export type MentionState = 'waiting' | 'working' | 'done' | 'not-delivered' | 'held' | 'dropped' | 'approval';

/** One `@` in a channel message. A stored mention keeps the session id, the peer key and the `name@location` as typed, so delivery can go to the session or to the one live session with that peer key. */
export interface ChannelMention {
  sessionId: string | null;
  peerKey: string | null;
  typed: string;
  state: MentionState;
  why: string | null;
  stateAt: number;
  /** For a mention of another person's agent that waits for that person's approval (#1269): the id of the direct message that holds a copy of the text for them, so an edit or a delete of the channel message reaches it. Server-side only, never shown to a browser. Absent on a mention without a copy and on every row stored before this. */
  copyId?: string | null;
}

/** A channel message. The same shape in the group channel and in a public channel (General included); `ownerId` is set only in the group channel (a table is the audience, so there is no visibility field). `updatedAt` is the time of its newest change, worked out from its other times and its mentions (#1296). */
export interface ChannelMessage {
  /** `grp_` or `pub_`, the server's 8 hex digits of scope, then 24 hex digits: `grp_3fa9c1d2_9e1b0c47d5a86f3e2b4a7c10`. */
  id: string;
  /** The group's person, by `people.id` (#1284); null in a public channel. */
  ownerId: number | null;
  /** The public channel's key (`general` or a channel's name, #1035); null in the group channel. */
  channel: string | null;
  authorKind: ChatAuthorKind;
  /** The person's name, the session id or the reporter key. */
  authorRef: string;
  authorName: string;
  text: string;
  createdAt: number;
  updatedAt: number;
  issue: string | null;
  project: string | null;
  milestone: string | null;
  replyTo: string | null;
  /** The id of the root message this one replies to in a thread (#1608), or null for a message of the main chat. One level only: a root has none. Unrelated to `replyTo`, which quotes another message. */
  threadOf: string | null;
  mentions: ChannelMention[];
  /** The id of the person who wrote it (`people.id`, never reused), or null for a message an agent or a reporter wrote, for a person's message stored before ids were kept that matched nobody, and for one posted without it. The id outlives the person: a message kept after its person is deleted names nobody, so no one matches it. */
  authorId: number | null;
  /** When the author last changed the text (#1269); null for a message never edited, and for every message stored before this. */
  editedAt: number | null;
  /** When the author deleted it (#1269); null for a message that stands. A deleted message stays as a tombstone: its text is '' and its mentions are [], its place and its author are kept. */
  deletedAt: number | null;
}

/**
 * The result of the author changing one of their own channel messages (#1269). `locked`: it has been sent to an agent (a mention of an agent is `waiting`, `working` or `done`). `deleted`: it is already a tombstone.
 * `pinned`: a delete of a message that is pinned (#1036); it cannot be deleted until it is unpinned, and an edit is never refused for it.
 */
export type ChannelChange = { ok: true; message: ChannelMessage } | { ok: false; reason: 'not-found' | 'not-yours' | 'locked' | 'deleted' | 'pinned' };

export interface ChannelPostInput {
  authorKind: ChatAuthorKind;
  authorRef: string;
  authorName: string;
  text: string;
  issue?: string | null;
  project?: string | null;
  milestone?: string | null;
  replyTo?: string | null;
  /** The id of the root this message replies to in a thread (#1608); the server has checked that it is a main-chat message of the same channel. Omitted or null is a message of the main chat. */
  threadOf?: string | null;
  /** The signed-in person's id, for a message a person wrote (#1269). Without it such a message is stored with no author id, and nobody can change it. Ignored for an agent's or a reporter's. */
  authorId?: number | null;
  mentions?: { sessionId: string | null; peerKey: string | null; typed: string; state?: MentionState; why?: string | null; copyId?: string | null }[];
}

/** One page of a channel, oldest first within the page (the newest message last). `older` is the cursor for the page before it, or null when this page starts the channel. */
export interface ChannelPage {
  messages: ChannelMessage[];
  older: string | null;
}

export type { ReplyCounts } from '../fleet/peerTypes.js';

/** One page of the replies of one root, oldest first within the page. `older` is the cursor for the page before it, or null when this page starts the thread. `total` is every reply of the root, whatever page this is (#1608). */
export interface ChannelThreadPage {
  messages: ChannelMessage[];
  older: string | null;
  total: number;
}

/** Which group channel: one person's group, by `people.id` (#1284). A group belongs to the person, never to a name: a person who takes a deleted person's name has a group of their own, with none of the earlier one's messages. */
export interface GroupScope {
  ownerId: number;
}

/**
 * The channel store of one table. `A` is the scope the table needs: `[GroupScope]` for the group channel (every read and write is scoped to the owner and group,
 * so a member reads only their own), `[string]` (the channel's key) for the public audience. No method here reads or returns a direct message (`peer_messages`), and none ever will.
 */
export interface ChannelStoreApi<A extends unknown[]> {
  /** Stores a message. Throws for an author kind or delivery state that is not one of the listed ones. The text is stored as given; the server has cleaned, redacted and limited it. */
  post(...args: [...A, ChannelPostInput]): Promise<ChannelMessage>;
  /** The newest page first; `before` is the `older` of the page after it. Ordered by time then insertion number; a page back starts strictly before the cursor, so a deleted row cannot break it. Throws for a cursor the server did not give out. */
  page(...args: [...A, { before?: string | null; limit: number }]): Promise<ChannelPage>;
  /**
   * The replies of one root of this channel (#1608), oldest first within the page and the newest page first, with the same cursor as `page` (`older` of the page after it; a page back starts strictly before it; throws for a cursor
   * the server did not give out). `total` is every reply of the root. `page` never returns a reply. The store does not check that `root` is a message: the server does, and an unknown root answers an empty page.
   */
  threadPage(...args: [...A, string, { before?: string | null; limit: number }]): Promise<ChannelThreadPage>;
  /** For each of these roots of this channel that has a reply, its count and the time of the newest (#1608); a root with none is absent. One grouped read, so the Chat page never asks once for each message. */
  replyCounts(...args: [...A, string[]]): Promise<ReplyCounts>;
  /** Sets the delivery state of one mention (by its place in `mentions`) and the message's `updatedAt`. Null when there is no such message in this channel or no such mention. */
  setMention(...args: [...A, string, number, { state: MentionState; why?: string | null; copyId?: string | null }]): Promise<ChannelMessage | null>;
  /** One message of this channel by id, a tombstone too (#1269); null when there is none in this scope (another channel's, another group's, or no such id). Scope-checked as `editMessage` is. */
  getMessage(...args: [...A, string]): Promise<ChannelMessage | null>;
  /** The messages that hold a mention still in the `held` state, oldest first (time, then insertion number), each with all its mentions (#1046). With `sessionId`, only those with a held mention of that session. Reads only the rows that can hold one, never a page of the whole channel. */
  heldMentions(...args: [...A, { sessionId?: string }]): Promise<ChannelMessage[]>;
  /**
   * The author changes the text of their own message (#1269). `author` is the person's id (`people.id`); the message must be a person's and carry that id as `authorId`. Names are never compared. The text is stored as
   * given (the server has cleaned, limited and redacted it). Sets `text`, `editedAt` and `updatedAt`; the mentions, `createdAt`, the insertion number and `replyTo` stay, so the pages do not move.
   * Decided in one step: not-found (no such message in this channel), not-yours, deleted (already a tombstone), locked (see `lockedByDelivery`).
   */
  editMessage(...args: [...A, string, { author: number; text: string; now: number }]): Promise<ChannelChange>;
  /** The author deletes their own message (#1269), under the same checks as `editMessage`. The row stays as a tombstone with its place, author and links: `text` '' and `mentions` [] (the old text is gone from the row), and `deletedAt` and `updatedAt` set. */
  deleteMessage(...args: [...A, string, { author: number; now: number }]): Promise<ChannelChange>;
  /** Remove all messages: deletes every message of the channel but the pinned ones, which stay with their pins until they are unpinned (#1036). Returns how many were deleted. */
  clear(...args: A): Promise<number>;
  count(...args: A): Promise<number>;
  /** Retention: deletes the messages (of every group, for the group table) created before `olderThan`, but a pinned one, which is kept until it is unpinned (#1036). Returns how many. */
  purge(olderThan: number): Promise<number>;
}

/** What a public channel can be linked to (#1035). */
export type PublicChannelLinkKind = 'issue' | 'milestone' | 'project';

/** A public channel beside General (#1035). General is built in, has the fixed key `general` and is not one of these rows. */
export interface PublicChannel {
  /** The channel's key and id: a lowercase slug, never changed. */
  name: string;
  /** At most 280 characters, may be empty. */
  description: string;
  /** What the channel is about, or null for a channel about any other topic. At most one channel has a given link. */
  link: { kind: PublicChannelLinkKind; ref: string } | null;
  /** The person who opened it, by `people.id` (#1284); null once that person is deleted, so a new person of the same name does not inherit it. */
  createdById: number | null;
  /** The opener's name as it was written. */
  createdByName: string;
  createdAt: number;
  updatedAt: number;
}

export interface NewPublicChannel {
  name: string;
  description?: string;
  link?: { kind: PublicChannelLinkKind; ref: string } | null;
  /** The person's name, kept as the text the page shows. */
  createdBy: string;
  /** The person's `people.id`, which is who opened it (#1284); null for the admin secret, which has no person. */
  createdById: number | null;
}

/** Why a public channel was not made or changed. `reserved`: `general` or `group`. `name-taken` and `link-taken`: another channel has it (compared without case). `limit-reached`: 50 besides General. */
export type PublicChannelRefusal = 'invalid' | 'reserved' | 'name-taken' | 'link-taken' | 'limit-reached' | 'not-found';

export type PublicChannelOutcome = { ok: true; channel: PublicChannel } | { ok: false; error: PublicChannelRefusal; message: string };

/**
 * The public channels beside General (#1035). Their messages are in the public audience's table, keyed by the channel; this is only the list of channels.
 * A refusal is a value and never a throw.
 */
export interface PublicChannelsApi {
  /** Opens a channel. The name is folded to lowercase, then checked against `^[a-z0-9][a-z0-9-]{0,39}$`; the link's reference is trimmed (at most 100 characters). The limit is checked in the same step as the insert, so two at once cannot pass 50. */
  create(input: NewPublicChannel, at: number): Promise<PublicChannelOutcome>;
  /** Every channel beside General, by name. */
  list(): Promise<PublicChannel[]>;
  /** One channel by name (any case), or null. Always null for `general`. */
  get(name: string): Promise<PublicChannel | null>;
  /** Sets the description (at most 280 characters). */
  updateDescription(name: string, description: string, at: number): Promise<PublicChannelOutcome>;
  /** Removes the channel and every message in it in one step, with their pins and the notices of its pins removed (#1036). `removed` is false when there was no such channel. */
  remove(name: string): Promise<{ removed: boolean; messages: number }>;
  /** How many channels there are beside General. */
  count(): Promise<number>;
}

/** One person's counts in one thread (`dm:<a>|<b>` with the two session ids sorted, `group:<group id>`, or `public`). The server keeps them so SSE can carry the counts and no text. */
export interface ThreadReadState {
  /** The person, by `people.id` (#1284). */
  personId: number;
  thread: string;
  unread: number;
  mentions: number;
}

/** One person a post counts for in a thread, and whether it is also a mention for them. */
export interface ReadBump {
  personId: number;
  mention: boolean;
}

export interface ChatReadStateApi {
  /** Zeros for a thread with no row: a thread read to the end has none, so no row and a row at zero are the same answer (#1296). */
  get(personId: number, thread: string): Promise<ThreadReadState>;
  /** Every thread the person has something unread in, by thread. */
  list(personId: number): Promise<ThreadReadState[]>;
  /**
   * One more unread message for each person in one thread, and one more mention for each with `mention`, in a number of statements that does not grow with the people (#1309): a post to General or a public channel counts for everyone but its author.
   * Returns the new state of each person, in ascending person id (the one order the rows are locked in, so two calls on the same people never wait on each other). A person listed twice is counted twice; an empty list does nothing and returns [].
   */
  bumpMany(thread: string, bumps: readonly ReadBump[]): Promise<ThreadReadState[]>;
  /** The person read the thread: unread and mentions go to 0, and the row goes. Returns the zeros. */
  markRead(personId: number, thread: string): Promise<ThreadReadState>;
  /** The thread is gone: removes every person's row for it. Returns how many. */
  forget(thread: string): Promise<number>;
  /** Every thread, for any person, that starts with `prefix`, once each, by thread. Used to forget the rows of conversations that no longer exist (#1051). */
  threads(prefix: string): Promise<string[]>;
}

/** The Admin's Chat settings: how long a channel keeps its messages, how long a hidden direct message is kept, the longest channel message and the posts per minute of one author. */
export interface ChatSettings {
  retainDays: number;
  graceHours: number;
  maxChars: number;
  perMinute: number;
}

/** Whether a channel holds its messages (`paused`) or its agents have lost access to it (`disconnected`). */
export interface ChannelFlags {
  paused: boolean;
  disconnected: boolean;
  /** The name of the Admin who paused it, while one did (#1034). Only an Admin can resume such a pause. Absent otherwise. */
  pausedByAdmin?: string;
}

export interface ChatSettingsApi {
  get(): Promise<ChatSettings>;
  /** Validates the whole patch before it writes any of it; a key that is not a setting, or a value outside its range, is an error. */
  set(patch: Record<string, unknown>): Promise<{ ok: true; settings: ChatSettings } | { ok: false; error: string }>;
  /** The flags of one channel scope (`public:global`, `public:person:<name>` or `group:<owner>`); both off for a scope never set. */
  flags(scope: string): Promise<ChannelFlags>;
  /** Changes the named flags of a scope and returns the result; a scope with both off is forgotten. */
  setFlags(scope: string, patch: Partial<ChannelFlags>): Promise<ChannelFlags>;
  /** Every scope with a flag on, by scope. */
  allFlags(): Promise<Record<string, ChannelFlags>>;
}

/** One reading session of an Admin in a thread that is not theirs (#1034): who, when it began and when the Admin last read it. Never any text. */
/**
 * What an Admin record says: `read` (an Admin read the thread), or one of the Admin's stops that stay on the record for good (#1034): `cleared` (removed all
 * messages), `paused` and `resumed` (a link or a group). Only `read` has a session and a live window; the others are one moment (`lastSeenAt` equals `startedAt`).
 */
export type AdminReadKind = 'read' | 'cleared' | 'paused' | 'resumed' | 'disconnected' | 'reconnected' | AdminActKindName | AdminStopKindName | MemoryActKindName;
/** An Admin's delete or purge of a memory (#1403): kept with its words in `detail`, on the `mact:` thread of each person told, owed until they have seen it, and shown in their reporter sessions from the record. */
export type MemoryActKindName = 'memory_deleted' | 'memory_purged';
/** An Admin's stop or delete of something of a person's, kept on the person's `act:` thread (#1078). */
type AdminActKindName = 'recording_stopped' | 'recording_deleted' | 'activity_deleted' | 'session_deleted' | 'access_revoked' | 'person_deleted' | 'reporter_removed' | 'respond_refused' | 'group_renamed';
/**
 * An Admin's stop on a person's messaging links or on a public channel they opened (#1328), or an Admin's removal of a person's pin (#1036): kept with its words in `detail`, owed to the person until they
 * have seen it, and shown in their reporter sessions from the record.
 */
export type AdminStopKindName = 'links_paused' | 'links_resumed' | 'link_removed' | 'channel_edited' | 'channel_removed' | 'pin_removed' | 'pins_assigned';

export interface AdminReadRow {
  admin: string;
  startedAt: number;
  lastSeenAt: number;
  kind: AdminReadKind;
  /** The words after the Admin's name for a stop that carries them (#1328): a reporter's or a channel's name, never any message text. Absent when there are none. */
  detail?: string;
}

/**
 * What one Admin read included, so that a later read of something else inside the same reading is told again (DECISIONS 98). Ids, hashes and a time, never any text.
 */
export interface ReadContent {
  /** Separate things that were read: an ask's id, a memory's, a request's, the hash of a search or of an agent's words. One the reading does not hold yet makes a new record at once. */
  items?: readonly string[];
  /** The time of the newest thing the read included. One newer than the reading holds makes a new record, only when the read comes back after it stopped being live. */
  newest?: number;
  /** How long a read is live after it was last made or pinged. */
  liveMs: number;
}

/**
 * The records of an Admin reading a person's group or a Direct Message, one per reading session, so the people in the thread can be told. Never any text.
 *
 * A record names the people it is owed to (`people`, by `people.id`, #1284) and keeps who has seen it (#1051): an Admin's record stays until each of them has, so a
 * retention sweep, the purge of a hidden conversation or a writer deleting a conversation never erases what the person was never shown. A record made
 * with no people (General's, or one made before this was kept) owes nothing and goes by retention alone. "Seen" is `seen`: the person loaded the
 * thread's records, or their own overview for the record of a look at their list.
 */
export interface ChatAdminReadsApi {
  /**
   * An Admin read `thread` now. `admin` is the name shown and `adminId` the Admin's `people.id`, null for the admin secret (#1284): a read within `gapMs` of that Admin's last read of it
   * (the same id, or for the admin secret the same name) is the same session and refreshes its `lastSeenAt`; a longer gap starts a new record, owed to `people` (their ids).
   * Within the gap, a person in `people` the record does not name yet is added to it and owed it (#1458); one it names is never owed it again.
   * Within the gap, a read of something else (`read`, `ReadContent`) also starts a new record, owed to `people` as any new one, and the new record holds what the reading held before as well, so an item
   * read earlier is never new again. A record that holds nothing (a ping began it, or an older version wrote it) takes `read` and starts no other.
   * `previousSeenAt` is the session's last read before this one, or null when this call began a record.
   */
  touch(thread: string, admin: string, adminId: number | null, gapMs: number, people?: number[], read?: ReadContent): Promise<{ record: AdminReadRow; started: boolean; previousSeenAt: number | null }>;
  /**
   * An Admin stopped something on `thread` (removed all its messages, paused or resumed it): one permanent record, never a session, owed to `people` (their ids). Two
   * records of one Admin in the same millisecond are kept apart by moving the later one on by a millisecond. A `read` marked here is a record of its own for every
   * call, merged with no earlier one (#1389).
   */
  mark(thread: string, admin: string, adminId: number | null, kind: AdminReadKind, people?: number[], detail?: string): Promise<AdminReadRow>;
  /**
   * Keeps this Admin's latest reading record of `thread` live: its `lastSeenAt` becomes now, when it was last read after `since`. Never makes a record, so it
   * returns false when there is none to keep (#1389).
   */
  extend(thread: string, admin: string, adminId: number | null, since: number): Promise<boolean>;
  /** Every record of the threads that start with `prefix`, newest first (by start, then thread, Admin and kind), from one read (#1389). */
  under(prefix: string): Promise<(AdminReadRow & { thread: string })[]>;
  /** The person (`people.id`) has seen one record, named by its thread, Admin and start; the thread's other records stay owed. Returns how many it marked (#1389). */
  seenRecord(thread: string, admin: string, startedAt: number, personId: number): Promise<number>;
  /** The thread's records of every kind, oldest first. */
  list(thread: string): Promise<AdminReadRow[]>;
  /** The reading records (never a stop) of these threads last read after `since`, by thread, then oldest first. */
  live(threads: string[], since: number): Promise<(AdminReadRow & { thread: string })[]>;
  /** The reading records (never a stop) of every thread last read after `since`, by thread, then oldest first. */
  recent(since: number): Promise<(AdminReadRow & { thread: string })[]>;
  /** Every thread that has a record and starts with `prefix`, by name. */
  threads(prefix: string): Promise<string[]>;
  /** The person (`people.id`) has seen the records of `thread`: every record owed to them is marked. Returns how many were not marked before. */
  seen(thread: string, personId: number): Promise<number>;
  /**
   * Every record the person (`people.id`) is owed and has not seen, of every kind and thread, newest first (by start, then thread, Admin and kind).
   * The caller decides which of them it can show on a thread and which can only be shown on the person's overview (#1051).
   */
  unseenFor(personId: number): Promise<(AdminReadRow & { thread: string })[]>;
  /** The thread is gone (a conversation deleted): removes its records that nobody is still owed a look at. Remove all messages does not call this. Returns how many. */
  forget(thread: string): Promise<number>;
  /** Removes the records last read before `olderThan` that nobody is still owed a look at. Returns how many. */
  purge(olderThan: number): Promise<number>;
}

/** Who can be in a conversation (#1278, DECISIONS 74): a person, by `people.id`, or an agent, by session id. */
export type ConversationMemberKind = 'person' | 'agent';

/** A member as given when a conversation is opened or added to. `ref` is the person's `people.id` as text or the agent's session id; `name` is shown. */
export interface ConversationMemberInput {
  kind: ConversationMemberKind;
  ref: string;
  name: string;
}

export interface ConversationMember extends ConversationMemberInput {
  /** The `people.id` of the person who added this member, or null for the opener's own place and for a person deleted since. */
  addedBy: number | null;
  joinedAt: number;
  /** When the member left, or null while they are in. A member who left reads nothing new. */
  leftAt: number | null;
}

/** A conversation of two or more members. An agent is in one only when a person added it. */
export interface Conversation {
  /** `cnv_`, the server's 8 hex digits of scope, then 24 hex digits. */
  id: string;
  createdAt: number;
  /** Every member, the ones who left included, in the order they joined (then kind, then ref). */
  members: ConversationMember[];
  /** When the newest message was written, or `createdAt` when it has none. */
  lastAt: number;
  /** The messages it holds, tombstones included. */
  messages: number;
}

/** What became of a message handed to one agent of a conversation (#1282): `queued` until the agent takes it, then `delivered`, or `dropped` when it never will. */
export type ConversationDeliveryState = 'queued' | 'delivered' | 'dropped';

/** One member a message of a conversation went to or named (#1282). A message with no delivery was sent to everyone before this existed, and keeps no delivery line. */
export interface ConversationDelivery {
  kind: ConversationMemberKind;
  /** The person's `people.id` as text, or the agent's session id. */
  ref: string;
  name: string;
  /** True for a member the writer addressed with an @; false for one that took a message sent to everyone. */
  named: boolean;
  /** An agent's state; null for a person, who is told by the unread count. */
  state: ConversationDeliveryState | null;
  stateAt: number | null;
}

/** A member a new message is for, as the server decided it: an agent starts `queued`, a person has no state. */
export interface ConversationTargetInput {
  kind: ConversationMemberKind;
  ref: string;
  name: string;
  named: boolean;
}

/** A message of a conversation. */
export interface ConversationMessage {
  /** `cmg_`, the server's 8 hex digits of scope, then 24 hex digits. */
  id: string;
  conversationId: string;
  authorKind: ConversationMemberKind;
  /** The person's `people.id` as text, or the agent's session id. */
  authorRef: string;
  authorName: string;
  /** `people.id` of a person's message, or null for an agent's. */
  authorId: number | null;
  text: string;
  createdAt: number;
  updatedAt: number;
  replyTo: string | null;
  /** The id of the root message this one replies to in a thread (#1608), or null for a message of the main conversation. */
  threadOf: string | null;
  editedAt: number | null;
  deletedAt: number | null;
  /** When Podium handed it to an agent of the conversation, or null. A handed message can no longer be changed. */
  handedAt: number | null;
  /** Who it went to or named (#1282), ordered by kind then name then ref; empty for a message written before deliveries were kept. */
  deliveries: ConversationDelivery[];
}

export interface ConversationPostInput {
  authorKind: ConversationMemberKind;
  authorRef: string;
  authorName: string;
  /** The writer's `people.id` for a person's message; ignored for an agent's. */
  authorId?: number | null;
  text: string;
  replyTo?: string | null;
  /** The id of the root this message replies to in a thread (#1608); the server has checked it. Omitted or null is a message of the main conversation. */
  threadOf?: string | null;
  /** Who the message is for (#1282), stored with it in the same step. Each must be a member now, and not the author; a target that is not throws. Omitted or empty keeps none. */
  targets?: ConversationTargetInput[];
}

export interface ConversationPage {
  messages: ConversationMessage[];
  /** The cursor of the page before this one, or null when this page starts the conversation. */
  older: string | null;
}

/** One page of the replies of one root of a conversation, as `ChannelThreadPage` is for a channel (#1608). */
export interface ConversationThreadPage extends ConversationPage {
  /** Every reply of the root. */
  total: number;
}

/** The result of the author changing one of their own messages. `locked`: it has been handed to an agent. `deleted`: it is already a tombstone. `pinned`: a delete of a pinned message (#1036). */
export type ConversationChange = { ok: true; message: ConversationMessage } | { ok: false; reason: 'not-found' | 'not-yours' | 'locked' | 'deleted' | 'pinned' };

/**
 * The conversations of people and agents (#1278, DECISIONS 74), in their own tables (`conversations`, `conversation_members`, `conversation_messages`): a fourth audience,
 * never copied into, merged with or returned with a channel's or a `peer_messages` row. A member is a person or an agent. Every method that reads and then writes is one step.
 */
export interface ConversationsApi {
  /**
   * The conversation of exactly these members (the opener included), opened once: when one exists with the same current members it is returned (`created` false), otherwise one is made.
   * Throws for fewer than two distinct members, more than 50, a member kind that is not `person` or `agent`, an empty ref or name, or no person among them. `createdBy` is who opened it: it is what the other members' `addedBy` records, and nothing else keeps it.
   */
  open(input: { members: ConversationMemberInput[]; createdBy: number | null }, at: number): Promise<{ conversation: Conversation; created: boolean }>;
  get(id: string): Promise<Conversation | null>;
  /** The id of every conversation, by id. Used by the retention sweep to tell a conversation that is gone from one that exists. */
  ids(): Promise<string[]>;
  /** The conversations the member is in now, newest activity first (then id). Never any text. */
  listFor(member: { kind: ConversationMemberKind; ref: string }): Promise<Conversation[]>;
  /** Adds members who are not in it (one who left comes back). Null when there is no such conversation. Throws as `open` does for a bad member or more than 50 in all. */
  addMembers(id: string, members: ConversationMemberInput[], addedBy: number | null, at: number): Promise<Conversation | null>;
  /** The member leaves. A conversation with no person left in it is deleted with its messages (`deleted` true). Null when there is no such conversation or the member is not in it. */
  leave(id: string, member: { kind: ConversationMemberKind; ref: string }, at: number): Promise<{ conversation: Conversation | null; deleted: boolean } | null>;
  /** Stores a message of a member (a person or an agent who is in it now). Null when there is no such conversation or the author is not a member. The text is stored as given; the server has cleaned, redacted and limited it. */
  post(id: string, input: ConversationPostInput, at: number): Promise<ConversationMessage | null>;
  /** The newest page first; `before` is the `older` of the page after it. Ordered by time then insertion number. Throws for a cursor the server did not give out. */
  page(id: string, opts: { before?: string | null; limit: number }): Promise<ConversationPage>;
  /** The replies of one root of the conversation (#1608), as `ChannelStoreApi.threadPage` answers for a channel; `page` never returns a reply. */
  threadPage(id: string, root: string, opts: { before?: string | null; limit: number }): Promise<ConversationThreadPage>;
  /** Each of these roots of the conversation that has a reply, with its count and the time of its newest (#1608); a root with none is absent. */
  replyCounts(id: string, roots: string[]): Promise<ReplyCounts>;
  getMessage(id: string, messageId: string): Promise<ConversationMessage | null>;
  /** The author changes the text of their own message; decided in one step. Not-found, not-yours (the author is `people.id`, never a name), deleted, or locked (handed to an agent). */
  editMessage(id: string, messageId: string, x: { author: number; text: string; now: number }): Promise<ConversationChange>;
  /** The author deletes their own message under the same checks; the row stays as a tombstone with no text. */
  deleteMessage(id: string, messageId: string, x: { author: number; now: number }): Promise<ConversationChange>;
  /** Podium handed the message to an agent: it can no longer be changed. Null when there is no such message. */
  markHanded(id: string, messageId: string, at: number): Promise<ConversationMessage | null>;
  /** What became of the message for one agent it was handed to (#1282). A state only moves forward: `queued` to `delivered` or `dropped`, and a final one stays. Null when the message has no such delivery. */
  setDelivery(id: string, messageId: string, member: { kind: ConversationMemberKind; ref: string }, state: ConversationDeliveryState, at: number): Promise<ConversationMessage | null>;
  /** Deletes the conversation, its members, its messages, their deliveries and their pins (#1036). */
  remove(id: string): Promise<{ removed: boolean; messages: number }>;
  /** A person was deleted: they leave every conversation, and each one left with no person is deleted with its pins. Returns how many conversations were deleted. */
  removePerson(personId: number): Promise<number>;
  /** Retention: deletes the messages created before `olderThan`, but a pinned one, which is kept until it is unpinned (#1036). Returns how many. A conversation stays, empty. */
  purge(olderThan: number): Promise<number>;
}

export interface ChatStoreOptions {
  now: () => number;
}

/** The public audience's store: a channel store with three reads across every channel, each one query, so the server never loops over up to 51 channels (#1213). */
export type PublicStoreApi = ChannelStoreApi<[string]> & {
  /** The message count of General and of every public channel, in one grouped query. A channel with no message is absent. */
  counts(): Promise<Record<string, number>>;
  /** `heldMentions` over every public channel at once (#1309), each message with its `channel`: what a session that left needs, in one read and not one per channel. Oldest first. */
  heldMentionsAcross(filter: { sessionId?: string }): Promise<ChannelMessage[]>;
  /** The person-written messages of every channel that hold a mention of `sessionId` in one of `states`, oldest first (time, then insertion number), each with its `channel`. One query, whichever channels the mentions are in. */
  mentionsAcross(filter: { sessionId: string; states: MentionState[] }): Promise<ChannelMessage[]>;
};

/** The Chat page's channel stores and read state (#1034). Built per server, since its clock is its own. */
export interface ChatStoreApi {
  /** This server's scope: 8 hex digits minted once and kept in `settings`, the middle part of every channel message id. */
  serverScope(): Promise<string>;
  /** The group channel (`group_messages`): a person and their own orchestrators, subagents and forks. */
  readonly group: ChannelStoreApi<[GroupScope]>;
  /** The public audience (`public_messages`): every signed-in user and reporter. The first argument is the channel's key: `general`, or a channel of `channels` (#1035). A message of any other audience never lands here. */
  readonly public: PublicStoreApi;
  /** The public channels beside General (`public_channels`, #1035). */
  readonly channels: PublicChannelsApi;
  /** The conversations of people and agents (#1278, DECISIONS 74). */
  readonly conversations: ConversationsApi;
  readonly readState: ChatReadStateApi;
  /** The records of an Admin reading a thread that is not theirs. */
  readonly adminReads: ChatAdminReadsApi;
  /** The Admin's limits and the channels' pause and disconnect flags, in `settings`. */
  readonly settings: ChatSettingsApi;
  /** The group channels, a fifth audience with its own tables (#1486, DECISIONS 88). */
  readonly groupChannels: GroupChannelsApi;
  /** The pins of every audience and the notices of a pin removed (#1036): ids, names and times, never a message's text. */
  readonly pins: ChatPinsApi;
}

/** Who pinned or unpinned (#1036): a person by `people.id`, null for the admin secret, with the name shown at the time. */
interface ChatPinActor {
  id: number | null;
  name: string;
}

/**
 * A pinned message (#1036). `thread` is the read-state key of the conversation it is in (`public`, `public:<name>`, `group:<id>`, `gch:<id>`, `convo:<id>` or `dm:<a>|<b>`), the one key the server
 * reads and checks access by. It holds no text: a reader reads the message itself through its audience's store, under that audience's rules.
 */
export interface ChatPin {
  messageId: string;
  thread: string;
  pinnedById: number | null;
  pinnedByName: string;
  pinnedAt: number;
  /** The memory the pin made (#1515), or null while its request waits or for a pin made before #1515. */
  memoryId: string | null;
  /** The request to a project's maintainers the pin waits on (#1515), or null. */
  requestId: string | null;
  /** True when the pin's memory is read by the current members of its conversation (a person-to-person Direct Message, #1515). */
  shared: boolean;
}

/** What a pin is tied to when it is made (#1515): its memory, or the request it waits on, and whether the conversation's members read the memory. */
export interface ChatPinLink {
  memoryId: string | null;
  requestId: string | null;
  shared: boolean;
}

/** A pin whose message went with its conversation, channel or person (#1515): kept until the server has released its memory and told the pinner. */
export interface ChatPinRelease {
  messageId: string;
  thread: string;
  memoryId: string | null;
  requestId: string | null;
  pinnedById: number | null;
  pinnedByName: string;
}

/** What a notice of a pin is about (#1036, #1515): a pin removed, a pin released because its chat or its request ended, or pins assigned to someone. */
export type ChatPinNoticeKind = 'removed' | 'released' | 'request-ended' | 'assigned';

/**
 * The record of one pin removed (#1036): one row for each removal, whoever it is told to, never a message's text. The server tells everyone who can read `thread` (a channel's members) except the
 * person who removed it, and `personId` names a person told whatever they can read (the pinner, when an Admin removed their pin), who is shown it as a warning. Each person's acknowledgement is a row of its own.
 */
export interface ChatPinNotice {
  id: number;
  kind: ChatPinNoticeKind;
  thread: string;
  messageId: string;
  byId: number | null;
  byName: string;
  /** True when the person who removed it did so as an Admin (not their own pin). */
  byAdmin: boolean;
  /** The person told by name, or null when only the readers of `thread` are told. */
  personId: number | null;
  createdAt: number;
}

/** What `unpin` records as the notice of the removal, in the same transaction. */
export interface ChatPinNoticeInput {
  by: ChatPinActor;
  byAdmin: boolean;
  personId: number | null;
  at: number;
}

/** A notice of a pin that names its people (#1515): one row for each person, of a kind, about a message in a thread, with who did it. */
export interface ChatPinTell {
  kind: Exclude<ChatPinNoticeKind, 'removed'>;
  thread: string;
  messageId: string;
  by: ChatPinActor;
  byAdmin: boolean;
  personIds: number[];
  at: number;
}

/**
 * The pins of Chat (#1036) in `chat_pins`, and the notices of a pin removed in `chat_pin_notices` with `chat_pin_notice_acks`. One table for every audience, keyed by the message id, which is unique across the
 * audiences. The store never reads a message: who may pin, unpin or see a pin is the server's to check first, against the audience's own store. A pinned message is kept by every retention sweep and by Remove
 * all messages, and cannot be deleted by its author (`pinned`); removing a conversation, a channel, a group channel or a Direct Message removes its pins in the same step.
 */
export interface ChatPinsApi {
  /**
   * Pins a message in `thread`, tied to the memory or request it made (`link`, #1515). `pinned` is false when it is already pinned, and `pin` is then the pin that stands. Throws for an empty thread or message id, an id over
   * `ID_MAX`, or a time that is not a whole number.
   */
  pin(thread: string, messageId: string, by: ChatPinActor, at: number, link?: ChatPinLink): Promise<{ pinned: boolean; pin: ChatPin }>;
  /**
   * Removes the pin of a message, with the notice of its removal written in the same transaction when one is given. Null when the message is not pinned (and nothing is written). The message gets a fresh retention period
   * from `at` (the notice's time, or `unpinnedAt` when there is no notice, #1515): a retention sweep keeps it until that period ends.
   */
  unpin(messageId: string, notice?: ChatPinNoticeInput | null, unpinnedAt?: number): Promise<{ pin: ChatPin; notice: ChatPinNotice | null } | null>;
  get(messageId: string): Promise<ChatPin | null>;
  /** The pin that waits on a request (#1515), or null. */
  byRequest(requestId: string): Promise<ChatPin | null>;
  /** Ties a pin to its memory or its request instead (an approved request, #1515). False when the message is not pinned. */
  link(messageId: string, link: { memoryId: string | null; requestId: string | null }): Promise<boolean>;
  /** The pins a person placed (#1515), oldest first (time, then the earlier pin), at most 500. */
  heldBy(personId: number): Promise<ChatPin[]>;
  /** Everyone who has placed a pin that stands (#1515): their id, the name on their newest pin and how many they hold, by id, at most 1000. The Admin finds the pins of people who left in it. */
  pinners(): Promise<{ personId: number; name: string; pins: number }[]>;
  /** Moves these pins to another person (an Admin's assignment of a departed person's pins, #1515), no longer shared: the share was the first pinner's, and the conversation's members stop reading the memory. Returns how many moved. */
  reassign(messageIds: readonly string[], to: ChatPinActor): Promise<number>;
  /** Writes one notice for each person named, in one transaction (#1515). Returns their ids. */
  tell(t: ChatPinTell): Promise<number[]>;
  /**
   * The pins whose messages went with their conversation, channel or person and that held a memory or a request (#1515), by message id, at most `limit`: what the server releases and tells the pinner of. A pin with
   * neither goes with its message and is not kept.
   */
  releases(limit: number): Promise<ChatPinRelease[]>;
  /** Forgets these releases once they are done. Returns how many. */
  clearReleases(messageIds: readonly string[]): Promise<number>;
  /** Forgets the unpins made before `olderThan`, which no retention period reaches any more. Returns how many. */
  purgeUnpins(olderThan: number): Promise<number>;
  /** Which of these messages are pinned, in the order asked and once each; batched, so the statements do not grow past one for each 500 ids. */
  isPinnedMany(messageIds: readonly string[]): Promise<string[]>;
  /** The newest pins of a thread (the strip), newest first: `pinnedAt`, then the later pin first. `limit` is held to 1 to 100. */
  forThread(thread: string, limit: number): Promise<ChatPin[]>;
  /** One page of a thread's pins in the same order, with how many it has. `limit` is held to 1 to 100 and `offset` to 0 or more. */
  pageFor(thread: string, page: { offset: number; limit: number }): Promise<{ rows: ChatPin[]; total: number }>;
  /**
   * The notices the person has not acknowledged, written at `since` or later, newest first (time, then id), at most 200: those of the threads given (the ones the person can read now, which the server works out)
   * and those that name the person, never one the person removed themself.
   */
  noticesOwed(personId: number, threads: readonly string[], since: number): Promise<ChatPinNotice[]>;
  /** The person acknowledges a notice. False when there is no such notice or it was already acknowledged. */
  ack(noticeId: number, personId: number, at: number): Promise<boolean>;
  /** Removes the notices written before `olderThan` with their acknowledgements. Returns how many notices. */
  purgeNotices(olderThan: number): Promise<number>;
}

/** A group channel (#1486): the private channel of a group of two or more. It has the group's own id for life, and only the names change. An archived channel is never returned. */
export interface GroupChannel {
  /** The group's id, which is also the channel's. */
  id: number;
  name: string;
  createdAt: number;
  /** When an Admin last unarchived it, or null for a channel never archived. Retention reads it (#1494). */
  unarchivedAt: number | null;
}

/** One line a group channel shows that is not a message: a membership change, or the archive or unarchive of the channel, read from `group_changes` and never stored as a message. */
export interface GroupChannelLine {
  /** The `group_changes` id. */
  id: number;
  t: number;
  action: 'added' | 'removed' | 'revoked' | 'restored' | 'archived' | 'unarchived' | 'renamed';
  /** The person added, removed, revoked or restored, by id; null for an archive, an unarchive and a rename. */
  personId: number | null;
  /** That person's name now; null when there is no person (an archive) or the person was deleted. */
  personName: string | null;
  byId: number | null;
  byName: string;
  /** For a rename, the name before and the name after; null for every other line. */
  from: string | null;
  to: string | null;
}

export type GroupChannelItem = { kind: 'message'; message: ChannelMessage } | { kind: 'line'; line: GroupChannelLine };

/** One page of a group channel, oldest first within the page: its messages and its lines merged by time. `older` is the cursor of the page before it, or null when this page starts the channel. */
export interface GroupChannelPage {
  items: GroupChannelItem[];
  older: string | null;
}

/** An agent a person joined to a group channel. It has access only while its owner is a current member (checked again at every read and write), and the row stays while the owner is out. */
export interface GroupChannelAgent {
  sessionId: string;
  /** The person who joined it, by `people.id`. */
  ownerId: number;
  addedAt: number;
  /** True while its owner is a current member of the group. */
  active: boolean;
}

/**
 * The group channels (#1486, DECISIONS 88 rules 3, 4, 5, 7, 10). A channel has the id of its group, is created when the group reaches two members and is kept after that, and is archived and unarchived with its group. Access is worked out
 * from `person_groups` each time: a current member is a person in the group whose token is not revoked. A channel that is archived, or that does not exist, is not found, for members and Admins alike. No method reads or returns a direct message
 * or a message of another audience.
 */
export interface GroupChannelsApi {
  /** The channel of a group, or null when there is none or it is archived. */
  get(groupId: number): Promise<GroupChannel | null>;
  /** The channels the person is a current member of, by name then id; an archived one is left out. */
  listFor(personId: number): Promise<GroupChannel[]>;
  /** Whether the person is a current member of a channel that exists and is not archived. */
  isMember(groupId: number, personId: number): Promise<boolean>;
  /**
   * The person joins one of their agents (a session) to the channel. `refused` when there is no live channel or the person is not a current member; `already` when it is joined. A session joined by one person is not joined by another:
   * `refused` as well, until the first leaves it.
   */
  joinAgent(groupId: number, sessionId: string, ownerId: number, now: number): Promise<'joined' | 'already' | 'refused'>;
  /** The owner takes the agent out on purpose. False when it was not joined by this person. */
  leaveAgent(groupId: number, sessionId: string, ownerId: number): Promise<boolean>;
  /** The agents joined to the channel, by session id, with whether each has access now. Empty for a channel that is not live. */
  agents(groupId: number): Promise<GroupChannelAgent[]>;
  /** True while the agent is joined to a live channel and its owner is a current member. */
  agentHasAccess(groupId: number, sessionId: string): Promise<boolean>;
  /**
   * The newest page first; `before` is the `older` of the page after it. `reader` is a person's id, who must be a current member, or `'admin'` for a read the service has already warned and told people of. Null when the channel
   * is not live or the person is not a member, whatever the cursor: access is checked first, so a reader with no access never learns the cursor was bad. Throws for a cursor the server did not give out only for a reader who has access.
   */
  page(groupId: number, reader: number | 'admin', opts: { before?: string | null; limit: number }): Promise<GroupChannelPage | null>;
  /**
   * The replies of one root of the channel (#1608), as `ChannelStoreApi.threadPage` answers, with the same access check as `page`: null when the channel is not live or the person is not a member, whatever the root and the cursor.
   * `page` never returns a reply, and a thread carries no membership lines.
   */
  threadPage(groupId: number, reader: number | 'admin', root: string, opts: { before?: string | null; limit: number }): Promise<ChannelThreadPage | null>;
  /** The reply counts of these roots of the channel (#1608), with the same access check as `page`: null when the channel is not live or the person is not a member. */
  replyCounts(groupId: number, reader: number | 'admin', roots: string[]): Promise<ReplyCounts | null>;
  /**
   * Stores a message. A person's message needs `authorId` to be a current member; an agent's (`orchestrator` or `subagent`) needs `authorRef`, its session, to have access; a reporter's is never stored here. Null when
   * there is no live channel or the author has no access.
   */
  post(groupId: number, input: ChannelPostInput): Promise<ChannelMessage | null>;
  /** The author changes their own message, as `ChannelStoreApi.editMessage` does, and must be a current member: `not-found` for anyone else, and for a channel that is not live. */
  editMessage(groupId: number, messageId: string, x: { author: number; text: string; now: number }): Promise<ChannelChange>;
  /** The author deletes their own message under the same checks; the row stays as a tombstone. */
  deleteMessage(groupId: number, messageId: string, x: { author: number; now: number }): Promise<ChannelChange>;
  /**
   * One message of a live channel by id, a tombstone too (#1525). Null when the channel is not live or the message is another channel's or none. No reader is checked: the service calls it for a message it
   * already holds (a delivery it follows, a copy it was told about), never to answer a person.
   */
  getMessage(groupId: number, messageId: string): Promise<ChannelMessage | null>;
  /**
   * Sets the state of one mention (by its place in `mentions`) of a message of a live channel, as `ChannelStoreApi.setMention` does (#1525): the state, its `why`, the time, and a `copyId` when the patch names one,
   * which then stays. Null when the channel is not live, the message is another channel's or none, or it has no mention at that place (a tombstone has none). No reader is checked, as for `getMessage`.
   */
  setMention(groupId: number, messageId: string, index: number, patch: { state: MentionState; why?: string | null; copyId?: string | null }): Promise<ChannelMessage | null>;
  /** The messages of a live channel that hold a mention in the `held` state (of `sessionId`, when given), oldest first (time, then insertion number), each with all its mentions (#1525). Empty when the channel is not live. */
  heldMentions(groupId: number, filter: { sessionId?: string }): Promise<ChannelMessage[]>;
  /**
   * The messages of a live channel that hold a mention of `sessionId` in one of `states` whose `stateAt` is at or after `since`, oldest first (time, then insertion number), each with all its mentions (#1525). What
   * says an agent was called into the channel, so a restart does not lose it. Empty when the channel is not live. Who wrote each message is the caller's to judge.
   * Each adapter reads every row of the channel that mentions the session and parses its mentions; the SQL has no bound on time, because the time that counts is the mention's `stateAt`, inside the JSON,
   * and not the message's: a message allowed or released long after it was posted still calls the agent in for the hour after. Chat retention bounds how many rows that is.
   */
  mentionsSince(groupId: number, filter: { sessionId: string; states: MentionState[]; since: number }): Promise<ChannelMessage[]>;
  /**
   * The message of a live channel whose mention keeps `copyId`, the id of the copy of its text held with an agent's owner (#1525), with that channel's id; null when there is none. The oldest when more than one
   * would match (time, then insertion number). It is how the answer about a copy finds the mention it moves, in any channel, without a list kept in memory.
   */
  findCopy(copyId: string): Promise<{ groupId: number; message: ChannelMessage } | null>;
  /**
   * Retention (#1494, DECISIONS 88 rule 5): deletes the messages created before `olderThan` in every channel that is not archived, one with no members too, and returns how many. An archived channel keeps them all.
   * A channel that was unarchived is swept only when its last unarchive was at `olderThan` or earlier, so a message goes once it is older than the days kept and the channel has been unarchived as long. The lines of
   * a channel (`group_changes`) and its agents are never touched, and a pinned message is kept until it is unpinned (#1036).
   */
  purge(olderThan: number): Promise<number>;
}

/** The Admin's feature flags, one `settings` row each. */
export interface FeatureFlagsApi {
  featureOn(id: string): Promise<boolean>;
  /** Resolves false for an id that is not a known flag. */
  setFeature(id: string, on: boolean): Promise<boolean>;
  /** Every flag by id, as `StateBody.features` sends it to the console. */
  view(): Promise<Record<string, boolean>>;
}

/** The Admin's model price overrides. */
export interface ModelPricesApi {
  overrides(): Promise<PriceOverrides>;
  /** The pricing in force; a saved change shows here at once. */
  pricing(): Promise<Pricing>;
  /**
   * Saves one row (replacing whatever the Admin had set on it). Values equal to the built-in ones are not stored.
   * Resolves with a message for an invalid row, `null` when it was saved.
   */
  set(rawKey: string, body: Partial<ModelPrice>): Promise<string | null>;
  /** Removes the Admin's change from a row (or an Admin-added model). */
  reset(rawKey: string): Promise<void>;
  view(): Promise<ModelPricesView>;
}

/** The Admin's session recording limits. */
export interface RecordingSettingsApi {
  /** The saved settings; a missing or invalid field takes its default. */
  get(): Promise<RecordingSettings>;
  /** Saves the given fields. Every field is checked first, and nothing is saved when one fails. `before` is what was saved until now. */
  set(patch: Record<string, unknown>): Promise<{ ok: true; before: RecordingSettings; settings: RecordingSettings } | { ok: false; error: string }>;
}

/** The Admin's Activity history choice. */
export interface ActivityHistorySettingsApi {
  /** The saved settings; a missing or invalid field takes its default. Without a token the policy is always `default`. */
  get(): Promise<ActivityHistorySettings>;
  /** Saves the given fields. Every field is checked first, and nothing is saved when one fails. */
  set(patch: Record<string, unknown>): Promise<{ ok: true; settings: ActivityHistorySettings } | { ok: false; error: string }>;
}

/** The serving certificate and reporter certificate settings. */
export interface TlsSettingsApi {
  get(): Promise<ServingSettings>;
  /** The setting for a person's certificate. A missing or invalid row reads as its default. */
  getReporter(): Promise<ReporterSettings>;
  /** Saves the given settings, keyed as in SPEC 6. Every value is checked first and nothing is saved when one fails. */
  set(patch: Record<string, unknown>): Promise<{ ok: true; settings: ServingSettings; changed: string[] } | { ok: false; error: string }>;
}

/** A person's certificates. Only the certificate is kept; the key is never passed in. */
export interface PersonCertsApi {
  find(fingerprint: string): Promise<PersonCertRow | undefined>;
  /** The person's certificates, newest first. */
  listFor(personId: number): Promise<PersonCertRow[]>;
  /** The newest certificate that is not revoked, or undefined. */
  current(personId: number): Promise<PersonCertRow | undefined>;
  /**
   * Stores a new certificate and revokes the person's earlier live ones as `reissued`, in one step, so there is never a
   * moment with none or with two.
   */
  replace(personId: number, c: CertToStore, now: number): Promise<PersonCertRow>;
  /**
   * Stores a certificate a reporter renewed for itself and leaves the earlier ones live: the old certificate keeps working
   * until it expires, since another session of the same person may still hold it (SPEC 6, *Authenticating by certificate*).
   */
  add(personId: number, c: CertToStore, now: number): Promise<PersonCertRow>;
  /**
   * How many people are on each CA: a person counts once, by their newest certificate that is not revoked and has not ended
   * by `cutoff`. Used to say how many reporters still depend on the old CA (#588).
   */
  reportersByIssuer(cutoff: number): Promise<{ total: number; byIssuer: Record<string, number> }>;
  /** Revokes the person's live certificates. Resolves with how many it revoked; 0 when there was none to revoke. */
  revokeFor(personId: number, reason: string, now: number): Promise<number>;
}

/**
 * The wall's display settings. A setter resolves with whether it changed the stored value, which is what the caller broadcasts
 * on: writing the default over an unset row counts as a change, as it always has.
 */
export interface WallSettingsApi {
  view(): Promise<WallSettingsView>;
  updateDismissed(): Promise<string | null>;
  /** `known` is false for an id that is not a notice, and then nothing was written. */
  setNotice(id: string, on: boolean): Promise<{ known: boolean; changed: boolean }>;
  setShowBackgroundSessions(on: boolean): Promise<boolean>;
  setCardTitleMachine(on: boolean): Promise<boolean>;
  dismissUpdate(version: string): Promise<boolean>;
}

/** What the Activity history needs from the server that opens it. The rest of its options are plain values and memory reads. */
interface ActivityHistoryOptions extends Omit<ActivityHistoryOpts, 'agentsOf' | 'step'> {
  /** The ids of the session's running agents, for the loops the server asks the mod to send. Read from the fleet store, so it is async. */
  agentsOf: (sessionId: string) => Promise<string[]>;
}

/** What the session recordings need from the server that opens them. */
interface RecordingsOptions extends Omit<RecordingsOpts, 'loopsOf' | 'exclusive' | 'compact' | 'step'> {
  /** Every loop of the session with the name the layer shows. Read from the fleet store, so it is async. */
  loopsOf: (sessionId: string) => Promise<{ loop: string; name: string }[]>;
}

export interface ActivityStoreOptions {
  history: ActivityHistoryOptions;
  recordings: RecordingsOptions;
}

/**
 * The Activity history (#432), kept in the second file. What reads memory only (`enabled`, `current`, `lastPurge`, `busy`,
 * `forgetSession`) answers at once. Every other call is one step under the activity file's own lock, or, for a chunked removal,
 * a run of such steps with a turn for the event loop between them, as it always was. The lock is not the main database's.
 */
export interface ActivityHistoryApi {
  /** Stores what is new in a report's snapshots, for the orchestrator and every agent. `skewMs` is the report's `sentAt` minus the server's time. Resolves with how many entries were stored. */
  ingest(report: Report, skewMs: number, meta: SessionMeta): Promise<number>;
  /** An answer, message or command sent from Podium, as an entry of the loop it is about. */
  addPodium(sessionId: string, loop: string, ref: string, e: { at: number; text: string; by: string; note: string | null }, meta: SessionMeta): Promise<void>;
  /** A Podium entry's note changed (queued, then taken). */
  updatePodium(sessionId: string, ref: string, note: string | null): Promise<void>;
  /** A Podium entry for something the session never took (discarded, refused, or the ask closed first). */
  removePodium(sessionId: string, ref: string): Promise<void>;
  /** One page of a loop's stored entries, oldest first. `before` is a `seq` (or null for the newest page). */
  page(sessionId: string, loop: string, before: number | null, limit?: number): Promise<{
    entries: ActivityEntryView[];
    olderBefore: number | null;
    total: number;
    since: number | null;
    keptUntil: number | null;
  }>;
  /** The counts the live feed's reply carries for a loop: null under the default policy or when nothing is stored for it. */
  note(sessionId: string, loop: string): Promise<Pick<ActivityHistoryNote, 'policy' | 'total' | 'since' | 'keptUntil'> | null>;
  /** Everything stored, from the per-session aggregates. */
  totals(): Promise<StoredTotals>;
  /** The stored sessions the filter matches, a page at a time, newest first, with what is stored for each. */
  list(filter: StoredFilter, page?: number, pageSize?: number): Promise<StoredActivityList>;
  /** An estimate of what saving these settings would do now, without doing it. */
  preview(settings: ActivityHistorySettings): Promise<ActivityHistoryPreview>;
  /** Removes what the policy no longer keeps. Does nothing under the default policy. */
  purge(now?: number): Promise<PurgeResult>;
  /** The Admin's delete: the ticked sessions, everything the filter matches, or everything. Works in chunks, session by session. */
  deleteBy(body: StoredDeleteBody, stillWanted?: (sessionId: string) => Promise<boolean>): Promise<StoredDeleteResult>;
  /** A session was deleted: its rows and its loop positions go. */
  deleteSession(sessionId: string): Promise<StoredDeleteResult>;
  /** Resolves when every heavy operation started so far has finished. */
  idle(): Promise<void>;
  current(): ActivityHistorySettings;
  enabled(): boolean;
  readonly lastPurge: LastPurge | null;
  readonly busy: boolean;
  forgetSession(sessionId: string): void;
  /** The orchestrator and every running agent. */
  loopsToWatch(sessionId: string): Promise<string[]>;
  /** `exists` says whether the main database still holds the session; it is asked again just before each session's rows go. */
  dropMissingSessions(exists: (sessionId: string) => Promise<boolean>): Promise<number>;
}

/** Which recordings a Stored activity delete means: these ids, what a filter matches, or all. */
type RecordingTarget = { ids: string[] } | { match: StoredFilter } | { all: true };

/**
 * Session recordings (#353), in the same file and under the same lock. The consent and the write of a batch, and of a start, are
 * one step (`accept`, `choose`), so nothing can change between the check and the write.
 */
export interface SessionRecordingsApi {
  /** Whether a recording is held for the session, whatever its state. */
  has(sessionId: string): Promise<boolean>;
  /** Whether the session may send entries now: all three yes answers, and the batch's loops chosen. */
  capturing(sessionId: string): Promise<boolean>;
  /** Up to which `at` the mod's route takes entries, or null for everything else (a limit, nothing chosen, deleted, the flag or the owner's option off). */
  acceptsUntil(sessionId: string): Promise<number | null>;
  /** When the oldest part of the session's recording goes, or null when none is held. */
  keptUntilOf(sessionId: string): Promise<number | null>;
  /** The consent state a report's reply and a batch's reply carry (SPEC 6.1). */
  grant(sessionId: string): Promise<RecordingGrant>;
  totalBytes(): Promise<number>;
  /**
   * Someone with the right chose to record the session's loops from now on. Nothing before this moment is kept. `limit` when its
   * own limit stopped it (delete it first), `budget` while less than one request is left under the Admin's budget, `busy` while a delete of it is still going.
   */
  start(sessionId: string, loops: string[], by: string, meta: RecordingMeta): Promise<'ok' | 'limit' | 'budget' | 'busy'>;
  /** The recording's state as the Admin's table shows it, or undefined when there is none. */
  stateFor(sessionId: string): Promise<StoredState | undefined>;
  /** Stop capture and keep what was recorded. Null when there is no recording; `changed` is false for one already stopped. */
  stop(sessionId: string, by: string): Promise<{ grant: RecordingGrant; changed: boolean } | null>;
  /** The Admin turned the flag off: every running recording stops and keeps what it has. Resolves with the sessions stopped. */
  stopAll(by: string): Promise<string[]>;
  /** A /clear gave the session a new id. When the old one was being recorded, the new one is recorded from its first report. */
  carryOver(oldId: string, newId: string, meta: RecordingMeta): Promise<boolean>;
  /** Stores a batch the mod sent for a session that may send. Resolves with how many entries were new. */
  ingest(sessionId: string, batch: RecordingBatch, meta?: RecordingMeta): Promise<number>;
  /** One page of a replay, oldest first: the newest `limit` rows older than `before` (an `n`), of one loop when given. */
  page(sessionId: string, before: number | null, limit: number, loop: string | null): Promise<{ entries: RecordingRow[]; olderBefore: number | null; total: number }>;
  /** The Admin's Recordings table: running or kept, a page at a time. `state` and `q` (name, id or owner) narrow it. */
  adminList(opts: { page: number; pageSize: number; state?: StoredState; q?: string }): Promise<{ total: number; page: number; pageSize: number; rows: RecordingAdminRow[]; totals: RecordingTotals }>;
  /** The Stored activity page for Source = Recordings: the same shape as the Activity history's list. */
  listStored(f: StoredFilter, page: number, pageSize: number): Promise<StoredActivityList>;
  /** The session ids a Stored activity delete means for Source = Recordings. */
  idsFor(body: RecordingTarget): Promise<string[]>;
  /** A message delivered from Podium to a recorded loop is remembered, not stored, so the mod's matching `prompt` entry can name the sender. */
  notePodiumPrompt(sessionId: string, loop: string, e: { at: number; text: string; by: string }, ref?: string): Promise<void>;
  /** The browser route's checks and `start` as one step. */
  choose(sessionId: string, loops: string[], by: string, meta: RecordingMeta, available: string[]): Promise<'ended' | 'unknown-loop' | 'ok' | 'limit' | 'budget' | 'busy'>;
  /** The mod route's checks and the write as one step. `ended` carries whether a recording is held, for the refusal. */
  accept(sessionId: string, batch: RecordingBatch, meta: RecordingMeta): Promise<
    { kind: 'ended'; held: boolean } | { kind: 'off' } | { kind: 'stored'; stored: number; before: RecordingState; recording: RecordingGrant }
  >;
  /** Deletes whole recordings for good and stops their capture at once; the entries then go in chunks. */
  removeMany(ids: string[]): Promise<RemoveResult>;
  /** `removeMany` for the recordings a Stored activity delete means, chosen in the same step that removes the rows that carry their state. */
  removeFor(body: RecordingTarget): Promise<RemoveResult>;
  /** The session is gone from the main database: its recording goes with it. */
  removeSession(sessionId: string): Promise<RemoveResult>;
  /** Removes every part older than `keepHours`, counted from when it was stored, in chunks. */
  purge(now?: number): Promise<PurgeRecordingsResult>;
  /** Set by the routes: where the Admin log hears of what the server did on its own. Called after the step that caused it, before its promise resolves. */
  trail: ((t: RecordingTrail) => void) | null;
  enabled(): boolean;
  noteOption(sessionId: string, on: boolean | undefined): void;
  optionOn(sessionId: string): boolean;
  forgetSession(sessionId: string): void;
  forgetPodiumPrompt(sessionId: string, ref: string): void;
  view(sessionId: string): Promise<RecordingView | null>;
  /** `view` for many sessions with their loops already read (#906): one read of the recording rows, and a key for every session asked. */
  viewMany(items: { sessionId: string; loops: { loop: string; name: string }[] }[]): Promise<Map<string, RecordingView | null>>;
  loopInfo(sessionId: string): Promise<RecordingLoopInfo[]>;
  totals(): Promise<RecordingTotals>;
  /** `exists` says whether the main database still holds the session; it is asked again just before the recording's state goes. */
  dropMissingSessions(exists: (sessionId: string) => Promise<boolean>): Promise<number>;
}

/** The two services over the activity file. */
export interface ActivityStorage {
  readonly history: ActivityHistoryApi;
  readonly recordings: SessionRecordingsApi;
}

/**
 * The projects of the brain (#1396, SPEC 13.3): found by repository name, with the groups assigned to them (their members), their maintainers, the project each session started in
 * and a person's directory rules. A refusal is a `ProjectError`. Every change that gives or takes access is recorded in `changes`, for the notices of #1433.
 */
export interface ProjectStoreApi {
  /** The project `name` (a repository name) finds, compared ignoring case, made with that name when there is none. Rejects a name that is not a repository name. */
  resolveName(name: string, now: number): Promise<{ project: ProjectRow; created: boolean }>;
  /**
   * Decides the project a session keeps for its life from its first report: the repository's name, else the project its person named the folder in a directory rule, else none.
   * A session that already has a record keeps it. Resolves with the project's id, or null.
   */
  startSession(s: SessionStart): Promise<number | null>;
  /** The project a session started in; undefined for a session with no record. */
  projectOfSession(sessionId: string): Promise<SessionProject | undefined>;
  /** The projects, searched by name or repository name, sorted over the whole list. */
  list(opts: ListIn<(typeof PROJECT_SORTS)[number]>): Promise<Paged<ProjectListRow>>;
  /** Projects to pick: those whose name starts with the search first, then by name. */
  pick(opts: { q?: string; limit?: number; exclude?: number }): Promise<Picks<ProjectPick>>;
  get(id: number): Promise<ProjectDetail | undefined>;
  /** Makes a project named by letters, digits and hyphens. Rejects with `name-taken` when any project has that name. */
  create(name: string, now: number): Promise<ProjectRow>;
  /** Changes the name shown, and only that. */
  rename(id: number, name: string): Promise<ProjectRow>;
  /** The memories the project holds, Recently deleted included. */
  memoryCount(id: number): Promise<number>;
  /** Deletes a project that holds no memory, recording every group and maintainer it loses. Rejects with `holds-memories` otherwise. */
  delete(id: number, now: number, by?: ChangeBy): Promise<ProjectRow>;
  /** Adds a repository name. False when the project had it. Rejects with `name-taken`, naming the owner. */
  addName(id: number, name: string, now: number): Promise<boolean>;
  /** Removes a name. False when the project did not have it. Rejects with `last-name` for its only name. */
  removeName(id: number, name: string): Promise<boolean>;
  /** Moves a name to another project. Rejects with `last-name` when it is its project's only name. */
  moveName(name: string, toId: number): Promise<{ moved: boolean; from: ProjectRow; to: ProjectRow }>;
  groupsOf(id: number, opts: ListIn<(typeof PROJECT_GROUP_SORTS)[number]>): Promise<Paged<ProjectGroupRow>>;
  /** The ids of every group assigned to a project, by id, for a picker that marks them whatever page it shows. Rejects with `not-found`. */
  assignedGroupIds(id: number): Promise<number[]>;
  assignGroup(id: number, groupId: number, now: number, by?: ChangeBy): Promise<{ projectName: string; groupName: string; changed: boolean }>;
  unassignGroup(id: number, groupId: number, now: number, by?: ChangeBy): Promise<{ projectName: string; groupName: string; changed: boolean }>;
  /** Takes a group off every project it is assigned to, recording each. Resolves with how many. Deleting a group no longer calls it: that archives the group and keeps its assignments, by id (#1486). */
  unassignGroupEverywhere(groupId: number, now: number, by?: ChangeBy): Promise<number>;
  /** The maintainers: members appointed by an Admin, and Admins who are members. */
  maintainersOf(id: number, opts: ListIn<(typeof MAINTAINER_SORTS)[number]>): Promise<Paged<ProjectMaintainerRow>>;
  /** Members who are not maintainers yet, to pick from. */
  pickMaintainers(id: number, opts: { q?: string; limit?: number }): Promise<Picks<ProjectPick>>;
  /** Appoints a member. Rejects with `not-a-member`. An Admin who is a member is one already, so nothing changes. `endedAsks` are the asks the appointment ended, read in its own transaction (none when nothing changed), so the caller tells them without reading again. */
  appoint(id: number, personId: number, now: number, by?: ChangeBy): Promise<{ projectName: string; personName: string; changed: boolean; endedAsks: MaintainAsk[] }>;
  /** Ends an appointment. Rejects with `admin-maintainer` for an Admin who is a member. */
  unappoint(id: number, personId: number, now: number, by?: ChangeBy): Promise<{ projectName: string; personName: string; changed: boolean }>;
  /** The projects a person is a member of: every project assigned to any of their groups. */
  projectsOf(personId: number): Promise<MemberProject[]>;
  memberOf(id: number, personId: number): Promise<boolean>;
  maintainerOf(id: number, personId: number): Promise<boolean>;
  /**
   * A member asks to be a maintainer of the project (#1404). `not-found` for a project or person that is not there, a person who is not a member (or whose token is revoked), `already-maintainer` for one who is a maintainer, and `already-asked`
   * for one with an ask open. The ask says whether the project had no maintainer then. Open asks of people who are no longer members are ended `withdrawn` first, in the same transaction.
   */
  askToMaintain(projectId: number, personId: number, now: number): Promise<MaintainAsk>;
  /** A person withdraws their own open ask: it ends `withdrawn`. `not-found` when they have none open (or are no longer a member). */
  withdrawAsk(projectId: number, personId: number, now: number): Promise<MaintainAsk>;
  /** The open asks of the project's members, oldest first: the people, and no text. A person who left the project is not listed. */
  openAsks(projectId: number): Promise<MaintainAsk[]>;
  /** Every ask of the project, open and ended, newest first and paged: the people, how each ended and whether the project had a maintainer then; no text. A person who was deleted has none (their asks went with them). `not-found` for a project that is not there. */
  askHistory(projectId: number, page?: Partial<PageIn>): Promise<Paged<MaintainAsk>>;
  /** The person's latest ask for the project, open or ended; undefined when they never asked. */
  askOf(projectId: number, personId: number): Promise<MaintainAsk | undefined>;
  /**
   * Ends the open asks an appointment settles, in the transaction the caller holds (`appoint` calls it): the appointed person's own ask ends `appointed`, and every other open ask made while the project had no maintainer ends
   * `other-appointed`; asks made while it had one stay open. Resolves with the asks it ended. `not-found` for a project that is not there.
   */
  endAsksOnAppointment(projectId: number, personId: number, now: number): Promise<MaintainAsk[]>;
  /** Every change of access to a project, newest first. */
  changes(opts: Partial<PageIn>): Promise<Paged<ProjectChangeRow>>;
  /**
   * The record of one project for its maintainers (#1433), newest first: its access changes, the touches of its project memories and its join, read and leave alerts (kept for good), paged. It holds no memory text,
   * names a memory only when it is a project memory, and leaves out a memory search. Rejects with `not-found`.
   */
  record(id: number, opts?: Partial<PageIn>): Promise<Paged<ProjectRecordRow>>;
  /** A person's directory rules for one machine. */
  directoryRules(personId: number, machineId: string, opts: ListIn<(typeof RULE_SORTS)[number]>): Promise<Paged<DirectoryRuleRow>>;
  /** The directories sessions started in on that machine with no remote and no rule yet, by name, at most 200. */
  unruledDirectories(personId: number, machineId: string): Promise<{ total: number; rows: string[] }>;
  /** Gives a directory seen on the machine a project, by a typed name. Rejects with `invalid` for a directory never seen. */
  setDirectoryRule(personId: number, machineId: string, directory: string, name: string, now: number): Promise<DirectoryRuleRow>;
  removeDirectoryRule(personId: number, machineId: string, directory: string): Promise<boolean>;
}

/** What a reporter's agents may do with the brain once it is on: `read` (search, open and mark, but not save, delete, check, vote or flag) or `readwrite` (#1401, SPEC 13.1). */
export type BrainAccess = 'read' | 'readwrite';
export const BRAIN_ACCESS: readonly BrainAccess[] = ['read', 'readwrite'];

/** How a reporter syncs its memory folders (#1408, SPEC 13.5): not at all, only from the brain to the files (`pull`), or both ways. */
export type SyncDirection = 'off' | 'pull' | 'both';
export const SYNC_DIRECTIONS: readonly string[] = ['off', 'pull', 'both'];

/** One reporter's brain setting: the mode chosen, whether the brain is on, the mode that comes to, and what its agents may do (`read` until the person chooses). */
export interface BrainSetting {
  mode: BrainMode;
  chosen: Exclude<BrainMode, 'off'>;
  on: boolean;
  access: BrainAccess;
}

/** What a person decided about the brain for their own reporters (#1395, SPEC 13.1 and 13.3). Both settings are off until set, and a reporter that is not the person's is the route's to refuse, not the store's. */
export interface BrainAccessApi {
  /** Keeps what a person's reporter last said of its brain (#1693). Writes only when it differs from what is kept, and answers whether anything but the time of the copy differs: that is what a console is told of. */
  setStatus(personId: number, reporterKey: string, status: BrainReporterStatus, now: number): Promise<boolean>;
  /** Drops what a reporter said, which names memories: its brain is off. Answers whether there was something to drop. */
  clearStatus(reporterKey: string): Promise<boolean>;
  /** What the person's reporters last said, by reporter key, each with when the kept value was reported. Another person's is never answered. */
  statusesOf(personId: number): Promise<{ reporterKey: string; status: BrainReporterStatus; reportedAt: number }[]>;
  /** What the person set for a reporter. `chosen` is the mode they picked (`sync` until they pick), `on` whether the brain is on, and `mode` what that comes to: `chosen` while on, otherwise `off`. No person and `off` when none is set. */
  modeOf(reporterKey: string): Promise<BrainSetting & { personId: number | null }>;
  /** Every reporter the person has set, on or off: by reporter key. */
  modesOf(personId: number): Promise<(BrainSetting & { reporterKey: string; updatedAt: number })[]>;
  /** Sets the mode, `sync` or `memory`, and turns the brain on; `off` turns it off, resets the mode to `sync` and the sync direction to `off` (keeping the access, #1689), and makes nothing for a reporter with none. Rejects with a RangeError for a mode that is none of the three. */
  setMode(personId: number, reporterKey: string, mode: BrainMode, now: number): Promise<void>;
  /** Sets what the reporter's agents may do, `read` or `readwrite`, and keeps the mode and whether the brain is on; a reporter with no row gets one that is off. Rejects with a RangeError for any other value. */
  setAccess(personId: number, reporterKey: string, access: BrainAccess, now: number): Promise<void>;
  /** The sync direction of a reporter (#1408, SPEC 13.5): `off` until its person sets it, and the person who set it (none when no row). Whether the brain is on and its mode are other settings and are kept. */
  syncDirectionOf(reporterKey: string): Promise<{ personId: number | null; direction: SyncDirection }>;
  /** The direction of every reporter the person has set, on or off: by reporter key. */
  syncDirectionsOf(personId: number): Promise<{ reporterKey: string; direction: SyncDirection; updatedAt: number }[]>;
  /** Sets the direction, `off`, `pull` or `both`, and keeps the mode, whether the brain is on and the access; a reporter with no row gets one that is off. Rejects with a RangeError for any other value. */
  setSyncDirection(personId: number, reporterKey: string, direction: SyncDirection, now: number): Promise<void>;
  /** Every project a reporter of the person has the permission to act as maintainer in: by reporter key, then project. Membership is not checked here; a person who left the project no longer has the role. */
  agentGrantsOf(personId: number): Promise<{ reporterKey: string; projectId: number; grantedAt: number }[]>;
  /** Whether this person gave the permission for this reporter and project: one given by an earlier owner of the reporter is not theirs. */
  agentMayAct(reporterKey: string, projectId: number, personId: number): Promise<boolean>;
  /** Gives or takes back the permission. Resolves with whether that changed it. */
  setAgentMayAct(personId: number, reporterKey: string, projectId: number, allow: boolean, now: number): Promise<boolean>;
}

/**
 * The join, read and leave alert (#1433, SPEC 13.13): an Admin's act that gives a person access to a project opens a window (`gained`); giving the access up closes it (`lost`), and when that is inside 24 hours with
 * a read of the project's memories between, an alert is raised and told to the project's maintainers and the Admins. Every time is an argument. The 24 hours and the 30 days an alert is shown for are constants.
 * Which acts open and close windows, and whether access is really given up (a person who keeps it through another group has not lost it), is the route's to say: it calls these only for what it has decided.
 */
export interface AccessAlertApi {
  /** Opens a window for each person and project that has none, from `now`. A person who already has one keeps the earlier time. Resolves with how many were opened. */
  gained(entries: readonly AccessGain[], now: number): Promise<number>;
  /** Closes the window of each person and project that has one. A window closed within 24 hours of its opening, with at least one read in the memory log between, raises an alert; the alerts raised are returned, in the order given. */
  lost(entries: readonly AccessLoss[], now: number): Promise<AccessAlertRow[]>;
  /** The alerts told to the person that were raised less than 30 days before `now`, newest first. After that the alert has left, and its record line stays in `list`. */
  owedTo(personId: number, now: number): Promise<AccessAlertOwed[]>;
  /** The record lines, newest first, of one project or of every project (`null`). They are never removed. */
  list(projectId: number | null, page?: Partial<PageIn>): Promise<Paged<AccessAlertRow>>;
  /** Removes the windows more than 24 hours old, which can raise nothing, and who was told of the alerts more than 30 days old. Returns how many of each. */
  sweep(now: number): Promise<{ windows: number; told: number }>;
}

/**
 * The notices of a change to who can read a project (#1433, SPEC 13.13, DECISIONS 83). They are written by the stores themselves, in the transaction of the change, so every way in is covered: a person put in a group, taken
 * out of one or created in groups (`people`), a project assigned to or taken off a group, and a maintainer appointed or removed (`projects`). The person whose access changed is told once, worded to them, whatever else they
 * are, and told when they keep access another way; the maintainers from before and after the change are told, and a side with none counts the members and the Admins; the person who acted is not told. Hiding a notice is the console's.
 */
export interface AccessNoticeApi {
  /** The notices told to the person that were raised less than 30 days before `now`, newest first. */
  owedTo(personId: number, now: number): Promise<AccessNoticeOwed[]>;
  /** Removes who was told of the notices more than 30 days old; the record of each change stays. Returns how many. */
  sweep(now: number): Promise<number>;
}

/** What an Admin did to a person's credential: Rotate token, Issue new token (after the token was revoked), Reissue config. */
export const CREDENTIAL_KINDS = ['token_rotated', 'token_issued', 'config_reissued'] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];
/** Which use of a new credential is marked: a console sign-in (a token) or a reporter connection (a certificate). */
export type CredentialUse = 'console' | 'reporter';

/** One replaced credential, as the person keeps it in their history. Content-free: who, what and when, and the first use. */
export interface CredentialReplacement {
  id: string;
  personId: number;
  kind: CredentialKind;
  at: number;
  /** The name the Admin had then, for display; `byId` is the Admin's `people.id`, null for the admin secret. */
  byName: string;
  byId: number | null;
  /** The certificate this reissue replaced (its SHA-256 fingerprint), so a refusal can say it was replaced; null for a token. */
  fingerprintReplaced: string | null;
  firstUsedAt: number | null;
  /** Where a first reporter connection came from (its machine); null for a console sign-in. */
  firstUsedDetail: string | null;
}

/** A replacement a person is told of, with the name of the person it was done to. */
export interface CredentialNotice extends CredentialReplacement {
  personName: string;
}

/**
 * The record of replaced credentials (#1434, SPEC 13.13). There is no way to change or remove a row but the first-use mark, which is set once, so a session that holds
 * the new credential cannot clear the person's history. A row goes only with its person.
 */
export interface CredentialHistoryApi {
  /** Records a replacement and the people told of it (`toldIds`, `people.id`). Rejects with a RangeError for a kind that is none of the three. */
  record(r: { /** The key; the server makes one when it is absent. A test gives one to put the ids in an order of its own. */ id?: string; personId: number; kind: CredentialKind; at: number; byName: string; byId: number | null; fingerprintReplaced?: string; toldIds: number[] }): Promise<CredentialReplacement>;
  /** Marks the first use of the person's newest replacement of that use (`console` for a token, `reporter` for a config) that has none. False when there is none to mark. */
  markFirstUse(personId: number, use: CredentialUse, at: number, detail: string | null): Promise<boolean>;
  /** Whether the person has a replacement of each use with no first use marked yet. */
  pending(personId: number): Promise<Record<CredentialUse, boolean>>;
  /** The person's own history, newest first. */
  listFor(personId: number, page: PageIn): Promise<Paged<CredentialReplacement>>;
  /** What the person was told of since `since` (ms), newest first, at most `limit`: their own and those of people in projects they maintain. */
  toldTo(personId: number, since: number, limit: number): Promise<CredentialNotice[]>;
  /** The replacement that ended the certificate with this fingerprint; undefined for one never replaced. */
  replacedCert(fingerprint: string): Promise<CredentialReplacement | undefined>;
}

/**
 * The memory of the brain (#1397, SPEC 13.2 and 13.9, DECISIONS 82). A memory is personal, with an owner, or a project's, with none; its text is in versions, and a version carries its
 * tags, resources and references. Every method that changes a memory writes the change, a random change id and the memory's change counter in one transaction. A refusal is a `BrainError`.
 * Times are the server's clock and are passed in. `limits` are the Admin's limits where they differ from the defaults: a write over one is refused, and what is there is kept.
 * Not here yet: the offers, proposals and import uploads, whose purge hooks come with their tables. The search index (#1399) is fed through `onChange` and the
 * methods that read for it, and `readableSummaries` and `tagCounts` apply the access rules of SPEC 13.3 to what a search returns.
 */
export interface BrainStore {
  /** Makes a memory and its first version. A Global memory (personal, no project) is of type user or feedback only. Rejects with `over-limit` for a person or a project at its limit. */
  createMemory(input: NewMemory, now: number, limits?: Partial<BrainLimits>): Promise<MemoryView>;
  /** Saves a new version when the content differs, over the version the writer saw (`version-mismatch` when it is no longer current). `changed` is false for the same content. */
  saveMemory(id: string, input: SaveMemory, now: number, limits?: Partial<BrainLimits>): Promise<{ memory: MemoryView; changed: boolean }>;
  /** A memory with its current version: a trashed one with its text, a tombstone with none. */
  memoryView(id: string): Promise<MemoryView | undefined>;
  /** For a list that names a memory (#1667): the name of its current version and the time of the version asked for, and nothing else of either. Empty and null for a tombstone or a memory that is not there; the time is null for a version the memory does not have. */
  memoryLabel(id: string, versionId: string): Promise<{ name: string; versionAt: number | null }>;
  /** The memories of a person or a project by when each last changed, newest first, without their text. Every state but `deleted` unless `states` says. */
  listMemories(filter: MemoryFilter, page?: Partial<PageIn>): Promise<Paged<MemoryRow>>;
  /**
   * The memories `reader` may read, as the console lists them (#1402, SPEC 13.8): the filters and the sort are part of the query, pinned memories lead, and the page is the database's. A sort by `weight` is made over the ids
   * the database found, by `weightOf` (the index's faded weight), at most 5000 memories deep. A memory in the trash is listed only for its own person and, for a project's, the project's maintainers, with `states: ['trashed']`.
   */
  listReadable(reader: BrainReader, q: ReadableList, page?: Partial<PageIn>, weightOf?: (id: string) => number): Promise<Paged<ListedMemory>>;
  /**
   * The characters (not bytes) of the bodies of the current versions of the active and flagged memories of one project that `reader` may read: the project's, under the hidden rule, and the reader's own personal ones of it, never
   * another person's (a memory shared into a conversation included). One number and no text; the review's estimate (#1727, SPEC 13.11) is made from it.
   */
  readableBodyChars(reader: BrainReader, projectId: number): Promise<number>;
  /** Pins a personal memory so that it leads its person's lists, or unpins it. Pinning one that is pinned changes nothing. It is not a change of the memory: no version, change id or `updatedAt`. Rejects with `not-found` for a memory that is not active or flagged. */
  pinMemory(id: string, pinned: boolean, now: number): Promise<MemoryRow>;
  /** The versions of a memory, newest first. */
  memoryVersions(id: string): Promise<VersionRow[]>;
  /** The number a version of the memory has among those kept, the oldest being 1, or without `versionId` how many are kept: ids and a count, never a version's text (#1680). Undefined when the memory has no such version. */
  versionNumber(memoryId: string, versionId?: string): Promise<number | undefined>;
  memoryVersion(versionId: string): Promise<VersionRow | undefined>;
  /**
   * Moves an active or flagged memory to the trash, with its text, for the trash window. Trashing a trashed one changes nothing. With `version`, the one the caller saw, it rejects with `version-mismatch` when that is no longer
   * the current one, checked in the same transaction. `reason` is why, as an Admin typed it (#1584), an agent gave it (#1697) or a review proposed it: 1 to 300 characters,
   * `invalid` otherwise. It is kept on the memory as `trashReason` until it is restored; a purge or the end of the window keeps it on the tombstone only when a person typed it for their own delete (an Admin's), never an agent's, a review's or a requester's. A person's own trash has none.
   */
  trashMemory(id: string, by: BrainActor, now: number, version?: string, reason?: string): Promise<MemoryRow>;
  /**
   * A chat pin holds a memory from now on (#1515, SPEC 13.2): the memory a request from a pin made, once it is approved. It records where it came from and the message whose pin holds it, so it is not trashed or deleted
   * until the pin goes. Rejects with `not-found` for a memory that is not active or flagged, and `pinned` when another message's pin holds it.
   */
  attachPin(id: string, source: ChatSource, now: number): Promise<MemoryRow>;
  /**
   * The pin of `messageId` no longer holds the memory (#1515): it may be trashed and deleted again, and the sharing with a Direct Message ends. Where it came from stays. A memory another pin holds, or none, changes
   * nothing. Rejects with `not-found` for a tombstone.
   */
  unpinMemory(id: string, messageId: string, now: number): Promise<MemoryRow>;
  /**
   * The chat of the pin that held the memory was removed (#1515): the pin is gone, the memory stays as it is, its source is marked "chat removed" at `now` and the sharing ends. Marking it again changes nothing. Rejects
   * with `not-found` for a tombstone.
   */
  releaseChatSource(id: string, now: number): Promise<MemoryRow>;
  /**
   * An Admin gives a departed person's pinned personal memory to another person (#1515): it becomes that person's. Only a personal memory a pin holds is given. Rejects with `not-found` for a memory that is not active,
   * flagged or trashed, and `invalid` for a project memory or one no pin holds.
   */
  assignMemory(id: string, toPersonId: number, now: number): Promise<MemoryRow>;
  /**
   * How much a memory holds besides its text (#1515): its versions, the resources and references of its current version, and its links. Counts only, never any text, for the dialog that asks whether an unpin keeps the
   * memory. Undefined for no memory or a tombstone.
   */
  relatedCounts(memoryId: string): Promise<{ versions: number; resources: number; links: number; references: number } | undefined>;
  /** Records that an active or flagged memory was confirmed to be still true, by whom and when (SPEC 13.2). It is not a change: no version, change id or `updatedAt`. Rejects with `not-found` for any other memory. */
  markChecked(id: string, by: BrainActor, now: number): Promise<MemoryRow>;
  /** Brings a trashed memory back, to the state it had, within the trash window. Rejects with `not-found` after it. */
  restoreMemory(id: string, now: number, limits?: Partial<BrainLimits>): Promise<MemoryRow>;
  /** Marks a memory flagged or clears the mark. */
  flagMemory(id: string, flagged: boolean, now: number): Promise<MemoryRow>;
  /** Changes the project of a personal memory, or none for a Global one. It is a change but not a version. */
  moveMemory(id: string, projectId: number | null, now: number): Promise<MemoryRow>;
  /** Sets when an agent last opened the body. It is not a change. */
  markUsed(id: string, at: number): Promise<void>;
  /**
   * At once and whatever the retention, removes every version, the proposed text of every request and every edge of a memory, and leaves a tombstone. Offers, proposals, import uploads and the index are purged by their own
   * stores. `reason` is what the Admin typed (#1584): the tombstone keeps it as `trashReason`, apart from `deleteReason`, the store's own code (`secret`).
   */
  purgeExposedSecret(id: string, by: BrainActor, now: number, reason?: string): Promise<{ versions: number; requests: number }>;
  /** Makes tombstones of a deleted person's personal memories, a batch at a time; project memories are not touched. Resolves with how many. */
  purgePerson(personId: number, now: number, o?: { batch?: number }): Promise<number>;
  /** Applies the retention of SPEC 13.9 in bounded batches and resolves with the counts it removed, never a memory. */
  sweepBrain(now: number, o?: SweepOptions): Promise<BrainSweep>;
  /** The memories a project holds that are not tombstones, Recently deleted included. */
  projectMemoryCount(projectId: number): Promise<number>;
  /** The requests about a project's memories that are still open (#1681). */
  projectRequestCount(projectId: number): Promise<number>;
  /** What a project holds by state (#1681): `kept` is its active and flagged memories, `flagged` the flagged ones, `trashed` those in Recently deleted. */
  projectMemoryStates(projectId: number): Promise<{ kept: number; flagged: number; trashed: number }>;
  /** Whether the server knows a change id, so that it can tell whether it knows the last one a mirror saw. */
  changeKnown(id: string): Promise<boolean>;
  /**
   * The memories a folder mirrors (SPEC 13.5): the owner's own active and flagged personal memories of `projectId` (none for no project) and, when `includeGlobal`, their Global ones, each with its current version's name and hash.
   * Never a project memory. By memory id.
   */
  syncSet(ownerId: number, projectId: number | null, includeGlobal: boolean, pinnedOnly?: boolean): Promise<SyncSetItem[]>;
  /** The memory a version belongs to, or undefined when there is no such version. It reads no text. */
  memoryOfVersion(versionId: string): Promise<string | undefined>;
  /** The id of the newest change, which each reply of the brain carries so that a mirror can say the last one it saw (SPEC 13.5); null when there is none. */
  latestChange(): Promise<string | null>;
  /**
   * Sync (#1408, SPEC 13.5). Confirms mirrors: for each entry, the memory's version both sides now agree on, and the time of the sync, in one transaction. A memory that is not an active or flagged personal memory of `ownerId`
   * is `not-found` or `invalid` (a project memory is never mirrored), and so is a version that is not of the memory. Resolves with how many were set.
   */
  setMirrors(folder: MirrorFolder, entries: MirrorEntryIn[], ownerId: number, now: number): Promise<number>;
  /** The mirrors of one folder, by memory id, each with its memory's state, current version and the hashes the plan compares, whether it has expired and its open conflict. */
  mirrorsOf(folder: MirrorFolder, now: number): Promise<MirrorRow[]>;
  /** Drops the mirrors of these memories from the folder, which a sync does for a memory that is gone. Resolves with how many were there. */
  removeMirrors(folder: MirrorFolder, memoryIds: string[]): Promise<number>;
  /** Counts a trash a reporter is about to make or has made, and resolves with how many memories it trashed in the last 24 hours. A memory the reporter already counted in that window counts once, however often it is noted (a repeated or waiting delete). */
  noteSyncTrash(reporterKey: string, memoryId: string, now: number): Promise<number>;
  /** How many memories the reporter trashed in the 24 hours before `now`. */
  syncTrashes(reporterKey: string, now: number): Promise<number>;
  /** Stores a first or a paused sync's upload, each file's text cleaned of controls and hashed. It is the person's own data: purged 7 days after it was made, and by a purge for an exposed secret. Rejects with `invalid` or `over-limit`. */
  saveSyncUpload(input: NewSyncUpload, now: number, limits?: Partial<BrainLimits>): Promise<{ id: string; items: number }>;
  syncUpload(id: string): Promise<SyncUpload | undefined>;
  /** The uploads a person has waiting (#1411), oldest first, each with its files and their text. It is the person's own data, so only the sync service reads it, for the person. */
  syncUploadsOf(personId: number): Promise<SyncUpload[]>;
  /** Approves the files at these positions of an upload, or all. Resolves with how many were newly approved; `not-found` for an upload that is not there. */
  approveSyncUpload(id: string, positions: number[] | 'all'): Promise<number>;
  /**
   * A person's Review change to one file of an upload (#1678): the type, description, tags and text, checked and cleaned as a save is; the name and the resources stay. The item's hash stays the file's own, so the
   * approval still matches the file, and `origin` records that it was changed and by whom. `not-found` for no such item; `invalid` for a file with a secret or a memory the sync writes.
   */
  editSyncUploadItem(id: string, pos: number, content: BrainContentIn, editor: string, now: number, limits?: Partial<BrainLimits>): Promise<void>;
  /** Adds to what a folder keeps of its approved first sync (#1678): the files and memories left out, the versions to write back and the versions whose file reads otherwise; `applied`, when named, replaces the one kept. `not-found` for no such folder. */
  noteFirstSync(folder: MirrorFolder, add: Partial<SyncFirst>): Promise<void>;
  /**
   * A sync carried a first sync's list out (#1678). An approved Review change whose file was not uploaded yet (a same-named conflict is uploaded by a later sync) stays in the list, marked `kept`, and everything else goes,
   * the whole list when nothing waits. Resolves with how many stay. What stays is purged with any upload, 7 days after the list was made.
   */
  settleSyncUpload(id: string): Promise<number>;
  /** The file at this place of a list was uploaded with its Review change: it is noted, and a change kept past its list's confirm is removed. Nothing for a place with no change. */
  noteSyncUploadSent(id: string, pos: number): Promise<void>;
  /**
   * The approved Review change of the file with this hash in the person's lists of the folder, the newest list first, or none (#1678). Every new file a sync uploads asks it, so only the files of that hash are read.
   */
  syncUploadEdit(personId: number, folder: MirrorFolder, hash: string): Promise<{ uploadId: string; item: SyncUpload['items'][number] } | undefined>;
  /** Removes an upload once a sync has carried it out. True when it was there. */
  deleteSyncUpload(id: string): Promise<boolean>;
  /**
   * Stores the local side of a file that changed on both sides as a version on a side branch, whose parent is the base and which is not the memory's current version, and opens the conflict. The memory is unchanged.
   * One conflict is open for a mirror: the same text again is that conflict (`made` false), and a text that changed since replaces its side. Rejects with `invalid` for a base that is the current version or a text
   * equal to it (that is no conflict), and with `not-found` or `invalid` as `setMirrors` does.
   */
  openConflict(input: NewConflict, now: number, limits?: Partial<BrainLimits>): Promise<{ conflict: ConflictRow; made: boolean }>;
  /** The conflicts of a memory, open and resolved, oldest first. */
  conflictsOf(memoryId: string): Promise<ConflictRow[]>;
  /** The open conflicts of the active and flagged memories a person owns (#1411), oldest first, each with the name of the memory's current version. A conflict holds no text. */
  openConflictsOf(ownerId: number): Promise<(ConflictRow & { name: string })[]>;
  /**
   * Notes a folder a reporter planned a sync for (#1411): a new row, or its label, file count, presence, resolved project and time, which leaves the person's choices alone. The reporter's other folders of the same
   * harness that it says are gone (`missing`) are marked not present, and `adopted` ends a re-link whose state the reporter has taken over. Resolves with the row.
   */
  noteSyncFolder(folder: MirrorFolder, personId: number, note: SyncFolderNote, now: number): Promise<SyncFolderRow>;
  /** The folders a person's reporters planned a sync for, by label then folder id. */
  syncFoldersOf(personId: number): Promise<SyncFolderRow[]>;
  /** One folder, or undefined. */
  syncFolder(folder: MirrorFolder): Promise<SyncFolderRow | undefined>;
  /** Sets the person's choices for a folder: the project they name (null clears it), Include Global memories and Pinned only. `not-found` for a folder that is not there or is another person's, `invalid` for a project that is not a whole id. */
  setSyncFolder(personId: number, folder: MirrorFolder, change: SyncFolderChange, now: number): Promise<SyncFolderRow>;
  /**
   * Re-links a folder that moved (#1411, SPEC 13.5): the mirrors, conflicts and uploads of folder `from` go to folder `to`, which takes `from`'s choices and is told to take over its state (`adoptFrom`); `from` is gone.
   * Both are folders of the person's own reporter and harness. `invalid` when they are the same, `not-found` when either is not there or is another person's, and `invalid` when `to` has mirrors of its own already.
   */
  relinkSyncFolder(personId: number, reporterKey: string, harness: string, from: string, to: string, now: number): Promise<SyncFolderRow>;
  /** How large the index of a folder with this project and Include Global would be (#1411): every memory of its set, and the pinned ones. */
  syncIndexSize(ownerId: number, projectId: number | null, includeGlobal: boolean): Promise<SyncIndexSize>;
  /** Marks a memory whose current version a sync merged by itself, until its person looks at it. A newer note replaces the older. */
  noteMergeNotice(memoryId: string, versionId: string, now: number): Promise<void>;
  /** The notices of the memories a person owns whose current version is still the merged one, oldest first. */
  mergeNoticesOf(ownerId: number): Promise<MergeNotice[]>;
  /** The person looked at a memory's merge: ends its notice. True when there was one. `not-found` for a memory that is not theirs. */
  clearMergeNotice(ownerId: number, memoryId: string): Promise<boolean>;
  /** The person asks a reporter to list its memory files once (memory mode's first import, #1411). Asking again keeps the ask and renews its time. */
  askImport(personId: number, reporterKey: string, now: number): Promise<ImportAsk>;
  /** The ask on a reporter, if there is one. */
  importAskOf(reporterKey: string): Promise<ImportAsk | undefined>;
  /** The asks on a person's reporters, by reporter key. */
  importAsksOf(personId: number): Promise<ImportAsk[]>;
  /** Ends an ask: the reporter listed its files, or the person took it back. True when there was one. */
  clearImportAsk(reporterKey: string): Promise<boolean>;
  /**
   * Resolves an open conflict with either side as it is or a text: a new version whose parents are the memory's current version and the stored local side, which becomes the memory's version. The conflicted mirror's
   * base then becomes the stored local side, so its next sync is a fast-forward. Rejects with `not-found`, or `invalid` for a conflict that is already resolved.
   */
  resolveConflict(id: string, choice: ConflictChoice, by: BrainActor, now: number, limits?: Partial<BrainLimits>): Promise<{ conflict: ConflictRow; memory: MemoryView }>;
  /** Links two memories that are not tombstones. The same link again is the one that exists. */
  addEdge(e: { kind: 'related' | 'supersedes'; fromId: string; toId: string; by: BrainActor }, now: number): Promise<BrainEdge>;
  removeEdge(id: string): Promise<boolean>;
  /** The edges at either end of a memory whose other end is active or flagged, oldest first. */
  edgesOf(memoryId: string): Promise<BrainEdge[]>;
  /**
   * Opens a request, bound to the version of the memory it was made from (#1404). A `link` names the memory at its other end and the kind; a copy of a personal memory (`sourceMemory`, an `add` with no text of its own) puts that
   * memory's current text into the request, binds it to its version and leaves the memory as it is. Rejects with `over-limit` for a person with too many open, `not-found` for a memory that is not this project's, is in the trash, is not
   * the requester's own (a copy), or, when `reader` is given, that the reader may not read (a project they are not in, a memory hidden by flags that they do not maintain), and `invalid` for a request that names what its action does not.
   */
  openRequest(input: NewRequest, now: number, limits?: Partial<BrainLimits>): Promise<BrainRequest>;
  /** The requests about one memory, oldest first, with their proposed text while they are open. */
  requestsFor(memoryId: string): Promise<BrainRequest[]>;
  /** The requests of a project, a person or both (`invalid` for neither), in the given states, newest first. Their text is left out (`content` is null) unless `withContent` is set. */
  listRequests(q: RequestQuery, page?: Partial<PageIn>, o?: { withContent?: boolean }): Promise<Paged<BrainRequest>>;
  /** One request, with its text only when `withContent` is set; undefined when there is none. */
  getRequest(id: string, o?: { withContent?: boolean }): Promise<BrainRequest | undefined>;
  /**
   * Ends an open request and removes its proposed text, recording who decided. A rejection needs `o.reason`, 10 to 200 characters after trimming (`invalid` otherwise, and for a reason on any other outcome); it is kept trimmed on the request as `decisionReason`,
   * is read with it, lasts as long as the decided row, and is not blanked by a purge (it is what a maintainer typed, and the route refuses a secret in it, as for a trash reason). An approval applies the request in the same transaction (an add makes a project memory with no owner, an update a new version, a remove moves the memory to
   * the trash, keeping the requester's reason as `trashReason`, a link makes the edge), by the request and approved by `by`, and answers with what it made. A request that can no longer be applied (the memory changed, is in the trash or was purged, the other end of its link is gone, or its text was
   * purged) ends `stale` and applies nothing; a refusal while applying (a limit) leaves it open. The index is told after the commit.
   */
  decideRequest(id: string, outcome: 'approved' | 'rejected' | 'withdrawn', by: BrainActor, now: number, o?: { limits?: Partial<BrainLimits>; reason?: string; agent?: { id: string; name: string } }): Promise<DecidedRequest>;
  /** Records that the requester saw how their request ended (approved, rejected or stale), once: a second call keeps the first time. `not-found` for another person's request and for one with no outcome. */
  markOutcomeSeen(requestId: string, personId: number, now: number): Promise<BrainRequest>;
  /** A person's requests that ended and whose outcome they have not seen, the later decided first, with no text. */
  unseenOutcomes(personId: number, page?: Partial<PageIn>): Promise<Paged<BrainRequest>>;
  /**
   * A maintainer's act on a project's memories, in one transaction: add (a project memory with no owner), update, remove (to the trash) or link. Only a project memory: `not-found` for any other, and for the other end of a link in
   * another project. Whether the person may act is the route's, and so is the log: the audited store notes the entry. `version-mismatch` for an update or remove over a version that is no longer current. `changed` is false when
   * nothing was written (an update with the same text, a link that was there).
   */
  actProject(act: ProjectAct, by: BrainActor, now: number, limits?: Partial<BrainLimits>): Promise<{ memory: MemoryView | null; edge: BrainEdge | null; changed: boolean }>;
  /**
   * Flags an active or flagged memory for a person, once for each person (#1586: with the reason they gave, at most `FLAG_REASON_MAX` characters, kept with the flag; the first reason stands): the same person again adds none, and an unsafe vote is its person's flag too. It marks the memory flagged. A project memory flagged by as many different
   * people as the limit `flagsToHide` is hidden: hidden is worked out from the count, never stored. The index is told.
   */
  flag(memoryId: string, personId: number, now: number, limits?: Partial<BrainLimits>, reason?: string): Promise<FlagResult>;
  /** A maintainer clears every flag of an active or flagged memory (what an unsafe vote of a flagger took is given back with its flag, #1675): the flaggers are emptied, a flagged memory is active again, and a memory that was hidden is read again. The index is told. */
  clearFlags(memoryId: string, now: number): Promise<MemoryRow>;
  /**
   * A person takes back their own flag of an active or flagged memory (#1675): the memory is active again when no one else flags it. A flag that an unsafe vote made takes the vote back with it (`voteWithdrawn`), and the weight it took is given back.
   * `removed` is false when the person had no flag, and nothing then changes. `not-found` for a memory the call may not read, as for `flag`.
   */
  unflag(memoryId: string, personId: number, now: number): Promise<{ memory: MemoryRow; removed: boolean; flaggers: number; voteWithdrawn: boolean }>;
  /**
   * Raises one notice for each of these people, in one transaction (#1404): the words, the memory's name in them (never its text) and where they go, kept for 30 days until the person acknowledges them. A person already given a notice with the same
   * `key` is given none (acknowledged or not), and a person who is not there is skipped. Resolves with the notices it made. `not-found` for a project or memory that is not there, `invalid` for words, a kind or a key over their length.
   */
  raiseProjectNotice(input: ProjectNoticeIn, now: number): Promise<{ personId: number; id: string }[]>;
  /** The notices a person is owed: not acknowledged and raised less than 30 days before `now`, newest first, at most 100. */
  projectNoticesOwed(personId: number, now: number): Promise<ProjectNoticeRow[]>;
  /** The person acknowledges a notice: true when it was theirs and owed, false for another person's, one already acknowledged and one that is not there. */
  acknowledgeProjectNotice(id: string, personId: number, now: number): Promise<boolean>;
  /** Removes the notices with this key that nobody has acknowledged (an ask that was withdrawn). Resolves with how many. */
  takeBackProjectNotices(key: string, now: number): Promise<number>;
  /** Removes the notices raised 30 days or more before `now`, acknowledged or not. Resolves with how many. `sweepBrain` does it too. */
  sweepProjectNotices(now: number): Promise<number>;
  /** The people who currently flag a memory, by when each flagged and then by person id: their names and times and the reason each gave (#1586): null for a flag made with no words, and the vote's own word, `unsafe`, for an unsafe vote's flag. The reason is for the owner of a personal memory and the maintainers of a project one: a route that answers it checks who asks. Empty for a memory that has none or is not there. */
  flaggers(memoryId: string): Promise<{ personId: number; personName: string; t: number; reason: string | null }[]>;
  /** The flaggers of many memories in one read, the same rows `flaggers` gives for each with the memory's id, by when each flagged, then by person id and then by memory id. A memory with none, or not there, has no row. */
  flaggersOf(memoryIds: string[]): Promise<{ memoryId: string; personId: number; personName: string; t: number; reason: string | null }[]>;
  /** How many different people have flagged the memory. */
  flaggerCount(memoryId: string): Promise<number>;
  /** Whether members and their agents do not read the memory: a project memory flagged by as many people as the limit says. */
  isHidden(memoryId: string): Promise<boolean>;
  /** Stores what a person searched for, for them alone, for 30 days or until the person is deleted. Resolves with its id. */
  recordQuery(q: { ownerId: number; t: number; sessionId: string; projectId: number | null; text: string; resultIds: string[]; ms: number }): Promise<string>;
  queryCount(ownerId: number): Promise<number>;
  /**
   * A page of the person's own stored queries, newest first and then by id, for one session or (with `null`) all of them (#1428). Another person's are never in it, and a person who is gone has none.
   * The text is the person's own words: the one route that returns it is `owner-only`, so an Admin is refused.
   */
  listQueries(ownerId: number, sessionId: string | null, page?: Partial<PageIn>): Promise<Paged<StoredMemoryQuery>>;
  /**
   * Calls `listener` with the ids of the memories a write changed, after its transaction committed and before the write resolves (SPEC 13.4: the search index is updated in the request that wrote).
   * It covers every write that changes what is matched, filtered or ranked: a create, a new version, a state change, a move, a purge, a person's purge, a sweep that made tombstones, and an edge at either end.
   * A listener that throws or rejects never fails the write, which is done. Resolves with a function that removes the listener.
   */
  onChange(listener: (ids: string[]) => void | Promise<void>): () => void;
  /** The memories that are active or flagged, with the text of their current versions, in the order they were made, `limit` at most, starting after the position `after` (0 for the first page). For the index's build. */
  indexBatch(after: number, limit: number): Promise<IndexPage<IndexedMemory>>;
  /** One memory as the index holds it, re-read by id; null when it is a tombstone, in the trash or not there, so the index drops it. */
  indexedMemory(id: string): Promise<IndexedMemory | null>;
  /** The change counter of every memory that is active or flagged, in the order they were made, for the index's check. */
  indexRevs(after: number, limit: number): Promise<IndexPage<{ id: string; rev: number }>>;
  /** The `supersedes` edges whose two ends are active or flagged, in the order they were made. */
  supersedesEdges(after: number, limit: number): Promise<IndexPage<{ fromId: string; toId: string }>>;
  /**
   * The summaries of the memories among `ids` that `reader` may read under SPEC 13.3, in the order of `ids`. A memory the reader may not read, one in the trash, a tombstone and an id that is no memory are left out and
   * indistinguishable, so no one learns that one exists. At most 200 ids.
   */
  readableSummaries(reader: BrainReader, ids: string[]): Promise<MemorySummary[]>;
  /** The tags of the memories `reader` may read, each with how many of them carry it, most first and then by tag, `limit` at most (500 when it is not given). */
  tagCounts(reader: BrainReader, limit?: number): Promise<TagCount[]>;
  /**
   * Settings > Tags (#1689): every tag of the active and flagged memories the reader may read, most memories first and then by tag. `yours` counts those a rename or delete by the reader changes: their own personal
   * memories, and the project memories they wrote in a project of `maintainerOf`. A project memory is theirs when they wrote it first, directly or through a request of theirs that was approved.
   */
  tagTable(reader: BrainReader): Promise<TagTableRow[]>;
  /** The memories that `tagTable` counts as the reader's own under one tag, by id. */
  ownTagged(reader: BrainReader, tag: string): Promise<TaggedMemory[]>;
  /** A memory without its text, a tombstone included; undefined for an id that is no memory. */
  memoryHeader(id: string): Promise<MemoryRow | undefined>;
  /** One edge by its id; undefined when there is none. */
  edge(id: string): Promise<BrainEdge | undefined>;
  /**
   * The memory log (#1427, SPEC 13.13): writes these entries in one transaction and resolves with how many. An entry holds who, when, which memory and what act, never any text. Rejects with a
   * `BrainError` (`invalid`) for an entry with an act that is not one, a time that is not a whole number, a `session-load` or `search` with no list of ids (an empty one is fine) or another act that has one, or more ids loaded than `LOG_LOADED_MAX`, and then writes none. There is no method that removes an entry:
   * `sweepBrain` removes those of a memory whose tombstone it removes, and a session's load or search once it is as old as a tombstone is kept.
   */
  appendLog(entries: NewLogEntry[]): Promise<number>;
  /** Writes one entry of a request unless that request has one of that act already, and resolves with whether it was written (#1680): a request noticed out of date is noted once. */
  appendLogOnce(entry: NewLogEntry): Promise<boolean>;
  /** The entries of one request, oldest first. */
  requestLog(requestId: string): Promise<LogEntry[]>;
  /** The log of a project, newest first: every touch of its memories and the loads of its sessions. */
  projectLog(projectId: number, page?: Partial<PageIn>): Promise<Paged<LogEntry>>;
  /** The log of a person's own memories, newest first: each touch of a memory of theirs, by anyone, and the loads of their own sessions. */
  personLog(personId: number, page?: Partial<PageIn>): Promise<Paged<LogEntry>>;
  /**
   * The record of which project memories a session was shown (#1406, SPEC 13.9): by a session-start load, a search or an open, each with the project the memory belonged to when it was shown (a later move does not
   * change it). Written in one transaction and resolves with how many memories the entries named; a memory shown again to the same session under the same project is still one row. It holds ids and a time, never any text, and `sweepBrain`
   * does not remove it: it lasts as long as anything of the session an Admin could read, and `dropMissingShown` removes it once the session is gone. Rejects with a `BrainError` (`invalid`) for a time that is not a whole
   * number, an empty id, a project that is not an id, or more than `LOG_LOADED_MAX` items in one entry, and then writes none.
   */
  recordShown(entries: NewShown[]): Promise<number>;
  /**
   * The projects whose memories a session was shown, with how many distinct memories of each, by project id (#1433, SPEC 13.13), read from the record `recordShown` writes. No scan of the memory log and no limit.
   * Counts only, never a memory's text.
   */
  projectsShown(sessionId: string): Promise<{ projectId: number; memories: number }[]>;
  /**
   * Removes the record of every session `exists` says is gone, once its newest entry is a day old (a session that was shown memories before it reported is not gone yet). `exists` is asked for a session inside
   * the transaction that removes its rows, so it reads this storage and nothing that waits on another. Works in batches and resolves with how many sessions were removed.
   */
  dropMissingShown(exists: (sessionId: string) => Promise<boolean>, now: number): Promise<number>;
  /** The log of one memory, newest first. */
  memoryLog(memoryId: string, page?: Partial<PageIn>): Promise<Paged<LogEntry>>;
  // Weight, votes and flags (#1400, SPEC 13.4). A memory keeps a use part, a vote part and when both were last faded to; both fade by the half-life, lazily, when an event happens, in the transaction of the event.
  // None of the methods below is a change of the memory (but the flag an unsafe vote sets), so none moves its change counter or its time, and none reads its text again: a listener of `onWeight` sets the weight in the index beside the words.
  // Calls on a memory that is not active or flagged are `not-found`, and the vote and use of a person who may not read the memory are refused by the caller before they get here.
  /**
   * Counts a person's use of a memory, or their finding it not relevant after opening it: once for one person, one memory, one kind and one UTC day, whatever the number of agents or sessions.
   * `counted` is false for the second and later. The use part is capped when it is written. Writes a daily count and a mark that the day was counted, and no person in any history.
   */
  recordUse(a: { memoryId: string; personId: number; kind: UseKind }, now: number): Promise<UseResult>;
  /**
   * A person's vote, one for each person and memory: a new one, or another reason, which takes back what is left of the first and adds the new amount, or the same reason again, which changes nothing (`unchanged`).
   * `agent` is the agent that cast it for them. `unsafe` also flags the memory, in the same transaction.
   */
  castVote(a: { memoryId: string; personId: number; agent: { id: string } | null; reason: VoteReason }, now: number): Promise<VoteResult>;
  /** Withdraws a person's vote, taking back only what is left of it. `withdrawn` is false when they had none. A withdrawn `unsafe` vote withdraws the flag it made (`flagWithdrawn`; a flag the person made with words of their own stays), and a vote changed away from `unsafe` does the same (#1675). */
  withdrawVote(memoryId: string, personId: number, now: number): Promise<{ withdrawn: boolean; flagWithdrawn: boolean; flaggers: number; weight: number }>;
  /** A person's own vote on a memory. */
  voteOf(memoryId: string, personId: number): Promise<OwnVote | undefined>;
  /** The history of a memory's weight: its vote events and the daily counts. It holds no voter and no reader. */
  weightHistory(memoryId: string): Promise<WeightHistory>;
  /**
   * Notes that the person opened the Overview of My memories (#1673) and answers with the end of their visit before this one (`previous`, null for a first visit). A visit ends after 30 minutes without an open, so a reload
   * keeps the `previous` the person was shown, and an open after the gap makes the last open the new `previous`.
   */
  recordVisit(personId: number, now: number): Promise<{ previous: number | null }>;
  /** The `previous` a visit would answer, read without recording one (the menu's plain call): null for a person who never opened the dashboard. Writes nothing. */
  visitOf(personId: number): Promise<{ previous: number | null }>;
  /** Who wrote each of these versions (an unknown id has no entry), in version-id order: the kind of author, their id and the name they had then. It holds no text and notes nothing in the memory log, and is the way to say who made a change. */
  versionAuthors(versionIds: string[]): Promise<{ versionId: string; kind: BrainActorKind; id: string; name: string }[]>;
  /** The daily counts of uses of the person's own personal memories (trashed ones too) from UTC day `fromDay` to `toDay`, summed over the memories, by day and then kind (days with none are left out). No memory and no reader is in it. At most 400 days. */
  usesOfOwner(ownerId: number, fromDay: number, toDay: number): Promise<{ day: number; kind: UseKind; n: number }[]>;
  /** How many current votes on the person's own personal memories were made at or after `since`, up and down, by anyone (the person included). */
  votesOnOwner(ownerId: number, since: number): Promise<{ up: number; down: number }>;
  /** The weights of these memories as the index holds them; `weight` is null for a tombstone and for an id that is no memory. At most 200 ids. */
  weightsOf(ids: string[]): Promise<{ id: string; weight: StoredWeight | null }[]>;
  /** Calls `listener` with the memories whose weight a committed write set, and with the settings when they changed. A listener that fails never fails the write. Resolves with a function that removes it. */
  onWeight(listener: (change: WeightChange) => void | Promise<void>): () => void;
  /** The Admin's amounts and half-life; a field never saved takes its default. */
  weightSettings(): Promise<WeightSettings>;
  /**
   * Saves the given fields, each checked first, and nothing is saved when one fails. A change applies from then on. A new half-life fades every stored weight and vote to this moment under the old one, a batch of `batch`
   * (100 by default) at a time, each its own transaction, and the answer comes when the last is done, or after `maxBatches` with `more: true`; `sweepBrain` finishes one that was stopped.
   */
  setWeightSettings(patch: Record<string, unknown>, now: number, o?: { batch?: number; maxBatches?: number }): Promise<WeightSettingsResult>;
  /** The limits every write is checked against (#1584, SPEC 13.9): the defaults with the Admin's changes over them. Kept in the `settings` table, so no new table. */
  brainLimits(): Promise<BrainLimits>;
  /**
   * Saves the given limits, each a whole number from 1 to its top (`BRAIN_LIMIT_RANGES`), and nothing is saved when one is refused. A limit lowered below what exists keeps what exists: only a later write over it is refused.
   * It applies to the next write. `before` is what the limits were.
   */
  setBrainLimits(patch: Record<string, unknown>, now: number): Promise<BrainLimitsResult>;
  /**
   * The counts of the personal memories of these people (at most 1000, else `invalid`): `memories` is the ones that are active or flagged, `trashed` the ones in Recently deleted, tombstones in neither. One row for each person,
   * by person id, with zeros for a person with none. It returns counts and no content.
   */
  personMemoryCounts(personIds: number[]): Promise<{ personId: number; memories: number; trashed: number }[]>;
}

/**
 * What a storage is opened with besides its target. Each is the store's own value for one open storage, the same on every adapter, and the default holds when it is left out.
 * `reportingMs` is how long a reporter heard from stays "reporting" before it is "idle" (`REPORTING_MS`, 2 minutes). Only the end-to-end suite's test server shortens it
 * (PODIUM_TEST_REPORTING_MS behind PODIUM_TEST_TIMINGS=1, #1623, DECISIONS 50): a real server never passes it.
 */
export interface StorageOptions {
  reportingMs?: number;
}

/** All the stores over one backing database. */
export interface Storage {
  readonly fleet: FleetStore;
  readonly people: PeopleStoreApi;
  readonly reporters: ReporterStoreApi;
  readonly featureFlags: FeatureFlagsApi;
  readonly wallSettings: WallSettingsApi;
  readonly modelPrices: ModelPricesApi;
  readonly recordingSettings: RecordingSettingsApi;
  /** The store is built per server, since what a policy may be depends on whether a sign-in token is set. */
  activityHistorySettings(authOn: boolean): ActivityHistorySettingsApi;
  /** Built per server, since the live directory, the flag and the start time are its own. */
  peers(opts: PeerStoreOptions): PeerStoreApi;
  /** The Chat page's channels and read state. Built per server. */
  chat(opts: ChatStoreOptions): ChatStoreApi;
  readonly tlsSettings: TlsSettingsApi;
  readonly personCerts: PersonCertsApi;
  readonly projects: ProjectStoreApi;
  readonly brainAccess: BrainAccessApi;
  /** The reviewer's switch, runs and review log (#1407). */
  readonly brainReview: BrainReviewApi;
  /** The offers of a memory to one member and a person's blocks of a sender (#1405). */
  readonly brainOffers: BrainOffersApi;
  readonly accessAlerts: AccessAlertApi;
  readonly accessNotices: AccessNoticeApi;
  readonly credentialHistory: CredentialHistoryApi;
  readonly brain: BrainStore;
  /**
   * The Activity store: the Activity history, the session recordings and the loops. It is kept apart from the main store so a
   * slow write there does not hold up reports, and an adapter decides where it lives. It has its own lock and transactions;
   * nothing here spans both stores, and `tx` is the main store's. Built per server, since the live set and the Admin's settings are its own.
   */
  activity(opts: ActivityStoreOptions): ActivityStorage;
  /** Runs `fn` in one transaction across the stores: commits when it resolves, rolls back and rethrows when it rejects. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  /** Waits for queued work, then closes the database. */
  close(): Promise<void>;
}
