// The fleet service: owns the live set, turns ingests and timer sweeps into SSE messages, and
// answers the read endpoints. Storage is the async `Storage` (#313); rules are in ingest.ts and derive.ts. The clock is
// injected so the lifecycle tests can move time without waiting.
import { ROLLUP_KEEP_MS, SAME_USAGE, BRAIN, ACTIVITY_FEED, ACTIVITY_OUTPUT, BACKGROUND_OUTPUT, FILE_DIFF, PEER_MESSAGING, RESPOND, SESSION_RECORDING, UPDATE_CHECK, type AgentRow, type BlowoutRow, type CostOf, type RetentionPolicy, type SampleRow, type SessionRow, type SessionMeta } from '../storage/rows.js';
import { costFn, localDay, writeRollups } from './rollups.js';
import { redact } from './secretPatterns.js';
import { scrubStored } from '../logging/redact.js';
import type { ActivityHistoryApi, FleetStore, PeerStoreApi, SessionRecordingsApi, Storage } from '../storage/types.js';
import { activityView, computeKpis, family, isUnused, repriced, sessionStatus, sessionView, shortenHome, staleAfterFor, startOfDay, type DeriveConfig } from './derive.js';
import { serverBuild, serverNightly } from './build.js';
import { DEFAULT_REPORTER, serverVersion, supportFor } from './compat.js';
import { canonicalReporterName } from './reporterNames.js';
import { ingestReport, type IngestResult } from './ingest.js';
import { hookSessionId, hookToReport } from './hookIngest.js';
import { validateReport } from './protocol.js';
import type { ActivityView, BackgroundWait, HistoryRow,Kpis, RemovedReason, RecordingView, Report, ReporterSupport, SessionStatusView, SessionView, StateBody, WallSettingsView } from './protocol.js';
import { formatSse, SseHub, type SseEventName, type SseSink } from './sse.js';
import { Serializer } from './serial.js';
import { LiveActivityHistorySettings, LiveFeatureFlags, LiveModelPrices, LiveRecordingSettings, LiveWallSettings } from './liveSettings.js';
import { ActivityStore } from './activity.js';
import { isNewer, UpdateCheck } from './updateCheck.js';
import { DiffBroker } from './fileDiffs.js';
import { BrainSwitches } from '../brain/switches.js';
import { BrainSessionState } from '../brain/sessionState.js';
import { BrainWeights } from '../brain/brainWeights.js';
import { BrainSync } from './brainSync.js';
import { BrainSearch, type SearchPage, type SearchRequest } from '../brain/brainSearch.js';
import { queryWords, showsWord } from '../brain/adminSearch.js';
import type { BrainReader, NewShown } from '../storage/brainRows.js';
import { MemoryLog, auditedBrain, type AuditedBrain, type Toucher } from '../brain/memoryLog.js';
import { CredentialReplacements } from './credentialReplacements.js';
import { GroupNotices } from './groupNotices.js';
import { AccessNotices } from './accessNotices.js';
import { ProjectReads } from './projectReads.js';
import { ProjectNotices, noticeWords } from './projectNotices.js';
import type { MaintainAsk } from '../storage/projectRows.js';
import { MemoryReads } from './memoryReads.js';
import type { BrainAdminDeps } from '../admin/adminMemories.js';
import { expireDue } from './channelDelete.js';
import { RespondStore } from './respond.js';
import { ChatService } from './chat.js';
import { ChatSearch, watchChatStore, watchPeerStore } from '../brain/chatSearch.js';
import { ADMIN_PERSON_KEY, type Actor, type Refusal } from './peerTypes.js';
import { AdminActs, type AdminRef } from './adminActs.js';
import { isPersonId, type ChatHost, type ChatSignal, type ChatViewer } from './chatTypes.js';
import type { RequestSubject } from './requestReads.js';
import { MAIN_LOOP } from './protocol.js';
import { checkReporter } from './compat.js';
import { silentLogger, type Logger } from '../logging/logger.js';

export interface FleetConfig {
  staleAfterMs: number;
  /** Sessions known only from settings hooks send no heartbeat, so they get a much longer silence allowance. */
  hookStaleAfterMs: number;
  dropAfterMs: number;
  lingerMs: number;
  /** How long a session nobody is attached to stays on the wall, dimmed, before it is set aside. */
  detachedHideAfterMs: number;
  retention: RetentionPolicy;
  home: string;
  /** Minimum gap between two `session` messages for one session. */
  throttleMs: number;
  /** What names the storage in the log and the health check. A label only: it need not be a file. */
  dbPath: string;
  /** The storage kind, for the health check. */
  dbKind?: string;
  /**
   * How long an Admin's read stays live after its last ping, for a test server only (PODIUM_TEST_READ_LIVE_MS behind PODIUM_TEST_TIMINGS=1, #1623): unset on a real
   * server, which keeps `LIVE_MS`. When set, the snapshot sends the page half of it as its ping interval.
   */
  readLiveMs?: number;
}

export const DEFAULT_CONFIG: Omit<FleetConfig, 'home' | 'dbPath'> = {
  staleAfterMs: 15_000,
  hookStaleAfterMs: 600_000,
  dropAfterMs: 60_000,
  lingerMs: 8_000,
  detachedHideAfterMs: 60_000,
  retention: { samplesMs: 24 * 3600_000, eventsMs: 30 * 24 * 3600_000, sessionsMs: 30 * 24 * 3600_000, adminLogMs: 90 * 24 * 3600_000, rollupMs: ROLLUP_KEEP_MS },
  throttleMs: 500,
};

function envMs(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const v = env[name];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Lifecycle and retention settings from the environment (SPEC 7.2, 7.5). */
export function configFromEnv(env: NodeJS.ProcessEnv, base: { home: string; dbPath: string; dbKind?: string }): FleetConfig {
  const d = DEFAULT_CONFIG;
  // A containerised server cannot see the host's home, so podiumctl passes it in. Anything but an absolute
  // path other than `/` is ignored: a home of `/` would turn every path into `~/...`.
  const hostHome = env.PODIUM_HOST_HOME;
  return {
    ...base,
    home: hostHome && hostHome.startsWith('/') && hostHome !== '/' ? hostHome : base.home,
    staleAfterMs: envMs(env, 'STALE_AFTER_MS', d.staleAfterMs),
    hookStaleAfterMs: envMs(env, 'HOOK_STALE_AFTER_MS', d.hookStaleAfterMs),
    dropAfterMs: envMs(env, 'DROP_AFTER_MS', d.dropAfterMs),
    lingerMs: envMs(env, 'LINGER_MS', d.lingerMs),
    detachedHideAfterMs: envMs(env, 'DETACHED_HIDE_AFTER_MS', d.detachedHideAfterMs),
    throttleMs: d.throttleMs,
    retention: {
      samplesMs: envMs(env, 'RETAIN_SAMPLES_MS', d.retention.samplesMs),
      eventsMs: envMs(env, 'RETAIN_EVENTS_MS', d.retention.eventsMs),
      sessionsMs: envMs(env, 'RETAIN_SESSIONS_MS', d.retention.sessionsMs),
      adminLogMs: envMs(env, 'RETAIN_ADMIN_LOG_MS', d.retention.adminLogMs),
      rollupMs: envMs(env, 'RETAIN_ROLLUP_MS', ROLLUP_KEEP_MS),
    },
  };
}

/** How many session ids a `sweep.removed` line names; the rest are counted in `session_ids_omitted`. */
const SWEEP_IDS_LOGGED = 10;

/** Reporters remembered for `reporter.connected`; the oldest is forgotten past this. */
const MAX_REPORTERS = 1000;

/** How many events /state returns and the UI keeps. */
const STATE_EVENTS = 150;

interface LiveEntry {
  /** Reported since this server process started. */
  heard: boolean;
  /** The status last broadcast, to notice stale transitions. */
  status: SessionStatusView | null;
}

/** Whether the viewer asking may know that a session has a recording (its owner or an Admin, signed in). */
export type RecordingKnown = (row: SessionRow) => boolean;

export function metaOfRow(row: SessionRow): SessionMeta;
export function metaOfRow(row: SessionRow | undefined): SessionMeta | undefined;
export function metaOfRow(row: SessionRow | undefined): SessionMeta | undefined {
  return row ? { name: row.name, project: row.repo_name ?? row.project_root, owner: row.owner } : undefined;
}

/** When a session ended: dropped, else ended, else last seen. */
const endedAtOf = (row: SessionRow): number => row.dropped_at ?? row.ended_at ?? row.last_seen_at;

/** What `liveViews` read for many sessions at once, so `viewOf` does not read it again for each. */
interface Prefetched {
  now: number;
  agents: AgentRow[];
  blowouts: BlowoutRow[];
  compactions: number;
  samples: SampleRow[];
  ownerGroup: string | null;
  ownerGroups: { id: number; name: string }[];
  recording: RecordingView | null;
}

/** The loops of a session: its orchestrator and each agent, named as the Activity layer shows them. */
function loopsOfAgents(agents: readonly AgentRow[]): { loop: string; name: string }[] {
  return [{ loop: MAIN_LOOP, name: 'Orchestrator' }, ...agents.map((a) => ({ loop: a.id, name: a.name ?? a.type }))];
}

/** How long a session view may show an owner's allow for an Admin without reading it again (#1251). */
const ADMIN_ALLOW_TTL_MS = 10_000;

export class Fleet {
  readonly hub = new SseHub();
  /** The wall's notice switches and background-session setting; a change reaches open browsers at once. */
  readonly wall: LiveWallSettings;
  /** The Admin's model prices; every cost figure follows them (issue #117). */
  readonly prices: LiveModelPrices;
  /** The agent activity feed (#118): in memory only, and only for loops a viewer is watching. */
  readonly activity: ActivityStore;
  /** The Admin's Activity history choice (#432): kept in the main database's settings table. */
  readonly activityHistorySettings: LiveActivityHistorySettings;
  /** The Activity history (#432): the feed kept in the Activity store under a keep policy. Idle under the default policy. */
  readonly activityHistory: ActivityHistoryApi;
  /** The Admin's session recording limits (#353): kept in the main database's settings table. */
  readonly recordingSettings: LiveRecordingSettings;
  /** Session recordings (#353): whole prompts, tool inputs and results of the loops someone chose, in the activity file. */
  readonly recordings: SessionRecordingsApi;
  /** A file's diff on demand (#319): in memory only, held just while the owner's browser waits. */
  readonly diffs = new DiffBroker();
  /** The Admin's feature flags. Turning the activity feed off drops what it held; any change reaches open browsers. */
  readonly features: LiveFeatureFlags;
  /** The brain's switches (#1395): whether a session has the brain, from the Admin's flag, its machine's option and its person's mode. */
  readonly brain: BrainSwitches;
  /** The brain's search (#1399): an in-process index fed from the store. Built and kept up to date once `start()` is called (the server does it at boot). */
  readonly brainSearch: BrainSearch;
  /** What a session opened and rejected in the brain (#1400), in memory and gone when the session ends. */
  readonly brainSessions = new BrainSessionState();
  /** Who may vote on and flag a memory, and what that does (#1400). A route reaches a memory's weight only through it. */
  readonly brainWeights: BrainWeights;
  /** The server's side of a sync of the brain with a harness's memory files (#1408). It holds the store's `internal` methods, which no route is given. */
  readonly brainSync: BrainSync;
  /** The memory log's write path (#1427): entries are noted in memory and written in batches. A route reaches a memory only through `brainFor`, which notes them. */
  readonly memoryLog: MemoryLog;
  /** Replaced credentials (#1434): the record, the people told and the first use of each new credential. */
  readonly credentials: CredentialReplacements;
  /** The notices of a group channel's membership lines (#1488): what a person is owed and the callouts of their reporter sessions. */
  readonly groupNotices: GroupNotices;
  /** The notices of a change to who can read a project, and the join, read and leave alert (#1433). */
  readonly accessNotices: AccessNotices;
  /** The notices of project requests, flags and asks to maintain (#1404): what a requester is told of an outcome, and what a project's maintainers and the Admins are told. */
  readonly projectNotices: ProjectNotices;
  /** An Admin's reads of a project's memories and of sessions shown them, told to its maintainers (#1433). */
  readonly projectReads: ProjectReads;
  /** An Admin's reads of a person's memories, and the deletes and purges of memories, told to the people they belong to (#1403). */
  readonly memoryReads: MemoryReads;
  /** What the Admin's routes over the memories reach (#1403). */
  readonly brainAdmin: BrainAdminDeps;
  /** Responding from Podium (#206): asks, answers and messages, in memory only. */
  readonly respond: RespondStore;
  /** Orchestrator messaging (#347, #412): rights, requests and messages, in the database. */
  readonly peers: PeerStoreApi;
  /** Chat (#1034): the channels, the direct messages a person adds to, and their counts. */
  readonly chat: ChatService;
  /** Chat's search (#1036): an in-process index fed from `Storage`, one search for each audience. Its check of what it holds runs once `start()` is called (the server does it at boot). */
  readonly chatSearch: ChatSearch;
  /** Tells a person when an Admin stops or deletes their recording, stored activity, session, access or reporter (#1078). */
  readonly adminActs: AdminActs;
  /** The daily check for a newer Podium release (#499); the wall's update notice reads its answer. */
  readonly updates: UpdateCheck;
  /** Runs each read-then-write sequence on a session one at a time, and a sweep or retention alone (#313). */
  private readonly serial = new Serializer();
  /** An owner's allow for an Admin to respond, by reporter key, so a session view does not read the store each time (#1251). Dropped when the owner changes it and after `ADMIN_ALLOW_TTL_MS`, so a link paused or removed another way shows within seconds. What lets an Admin act never reads it (`fresh`). */
  private readonly adminAllow = new Map<string, { on: boolean; at: number }>();
  /** Every SSE message goes out through this chain, in the order it was asked for, so a slow read never reorders them (#313). */
  private out: Promise<void> = Promise.resolve();
  /** The Podium-entry writes to the stored activity (an answer, a note, a take-back) go out through this chain, in the order they were asked for, so an entry's update never overtakes its add. */
  private historyTail: Promise<void> = Promise.resolve();
  /** Bumped by a price change, so a cost-per-minute read that began before it does not keep the old prices in the cache. */
  private priceEpoch = 0;
  /** Bumped when a setting that a snapshot or the wall message carries has changed, so one that began before it is made again (#313). */
  private settingsEpoch = 0;
  private initDone: Promise<void> | null = null;
  private readonly live = new Map<string, LiveEntry>();
  private readonly pending = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly startedAt: number;
  /** The day (server's zone) the daily rollups were last written on (#1665). Null when they are due whatever the day is: before the first run, once a new session has started on a day already written (#1716), and once a session has reported on a later day than before (#1798). */
  private rolledDay: string | null = null;
  private readonly clockSkew = new Map<string, number>();
  /**
   * What each stopped agent of a session waits on (#1267), from its newest report. Held in memory, as the options a report names are: every report repeats it,
   * and a session not heard since a restart reads stale until the next one.
   */
  private readonly agentWaits = new Map<string, Map<string, BackgroundWait>>();
  private costMinuteCache: { at: number; rows: { m: number; v: number }[] } | null = null;
  /** Today's spend as the two-second tick last read it, reused for 5 s (#749). A snapshot or `/api/fleet/state` always reads it fresh. */
  private spendCache: { at: number; day: number; epoch: number; spend: { total: number; byOwner: { owner: string | null; group: string | null; costUsd: number }[] } } | null = null;
  /** When each reporter (owner, machine, kind) last reported, for `reporter.connected` (#140). */
  private readonly reporters = new Map<string, number>();

  /**
   * The constructor builds the in-memory parts. `init()` reads what the database holds (the sessions that were live when the
   * server last stopped) and must finish before the server listens.
   */
  constructor(
    readonly storage: Storage,
    readonly cfg: FleetConfig,
    readonly now: () => number = Date.now,
    /** Lifecycle events (#140): session.started/ended, reporter.connected/silent, sweep.removed. Silent by default. */
    readonly logger: Logger = silentLogger,
    /** Whether the server has a sign-in token; a keep policy needs one. `secret` is that token, replaced wherever a recording would store it. */
    history: { authOn?: boolean; secret?: string | null } = {},
  ) {
    this.startedAt = now();
    this.hub.onSlowClient = (reason) => this.logger.warn('stream.slow_client_ended', `podium: ended a stream client that was not reading: ${reason}`, { reason });
    this.features = new LiveFeatureFlags(storage.featureFlags, (id, on) => {
      this.settingsEpoch++;
      if (id === ACTIVITY_FEED && !on) this.activity.clear();
      if (id === FILE_DIFF && !on) this.diffs.clear();
      // Output going off drops every output held on a lease (#431). The commands, the leases and the history are untouched.
      if (id === ACTIVITY_OUTPUT && !on) this.activity.dropOutput();
      // The same for a background item's command and output (#897): its list, its state and its times stay.
      if (id === BACKGROUND_OUTPUT && !on) this.activity.dropBackgroundDetail();
      // Responding needs both flags: either going off drops every ask and answer the server holds.
      if ((id === ACTIVITY_FEED || id === RESPOND) && !on) this.respond.clear();
      // Messaging going off drops every message still waiting; the rights stay.
      if (id === PEER_MESSAGING && !on) this.peers.dropAll().catch((err: Error) => this.logger.error('peers.drop_failed', `podium: could not drop the held messages: ${err.message}`, { reason: err.message }));
      // Recording going off stops every recording and keeps what it holds until it expires (#353).
      // The flag is already off in memory, so nothing more is accepted from this moment; the stop marks are written in the step this asks for.
      if (id === SESSION_RECORDING && !on) {
        this.recordings.stopAll('Admin').then(
          (ids) => ids.forEach((sid) => this.recordingChanged(sid)),
          (err: Error) => this.logger.error('recording.stop_failed', `podium: could not stop the recordings: ${err.message}`, { reason: err.message }),
        );
      }
      // The release check going on looks straight away instead of waiting for the next daily run.
      if (id === UPDATE_CHECK && on) void this.updates.check();
      void this.broadcastSnapshot();
    });
    this.brain = new BrainSwitches(storage.brainAccess, () => this.features.featureOn(BRAIN), () => this.brainAccessChanged());
    this.brainSearch = new BrainSearch(storage.brain, this.logger, now);
    this.brainSearch.onState = () => this.brainAccessChanged();
    this.memoryLog = new MemoryLog(storage.brain, this.logger, now);
    // A memory changed (a write, a vote, a flag): open consoles are told that something did, never what (#1402).
    this.offBrainEvents = [storage.brain.onChange((ids) => this.brainChanged(ids).catch(() => undefined)), storage.brain.onWeight((c) => this.brainChanged(c.ids).catch(() => undefined))];
    this.brainSync = new BrainSync(storage.brain, storage.brainAccess, now);
    this.brainWeights = new BrainWeights(storage.brain, (who) => this.brainFor(who), this.brainSessions, now, (projectId, personId) => storage.projects.maintainerOf(projectId, personId), this.logger);
    this.credentials = new CredentialReplacements(storage, now, () => this.credentialsChanged());
    this.groupNotices = new GroupNotices(storage, now, () => {
      this.groupNoticesChanged();
      this.accessNotices.drop();
    });
    this.accessNotices = new AccessNotices(storage, this.groupNotices, now, () => this.accessNoticesChanged());
    this.projectNotices = new ProjectNotices({
      now,
      brain: () => this.brainFor({ personId: null }),
      projectName: async (projectId) => (await storage.projects.get(projectId))?.name,
      changed: () => this.accessNoticesChanged(),
      warn: (what, err) => this.logger.warn('brain.project_notice_failed', `podium: ${what}: ${(err as Error).message}`, { reason: (err as Error).message }),
    });
    const authOn = history.authOn ?? true;
    this.activityHistorySettings = new LiveActivityHistorySettings(storage.activityHistorySettings(authOn));
    this.recordingSettings = new LiveRecordingSettings(storage.recordingSettings);
    // The settings, the flags and the live set the two services read are memory (the live settings are write-through caches and
    // `live` is updated before anything can ask), so those callbacks stay synchronous. What lives in the main database, a session's
    // agents, is read from the fleet store before the service takes its step.
    const stored = storage.activity({
      history: {
        now,
        settings: () => this.activityHistorySettings.get(),
        featureOn: () => this.features.featureOn(ACTIVITY_FEED),
        isLive: (sid) => this.live.has(sid),
        agentsOf: async (sid) => (await this.db.getAgents(sid)).filter((a) => a.status === 'running').map((a) => a.id),
        authOn,
      },
      recordings: {
        now,
        settings: () => this.recordingSettings.get(),
        flagOn: () => this.features.featureOn(SESSION_RECORDING),
        authOn,
        isLive: (sid) => this.live.has(sid),
        loopsOf: async (sid) => loopsOfAgents(await this.db.getAgents(sid)),
        secrets: () => (history.secret ? [history.secret] : []),
      },
    });
    this.activityHistory = stored.history;
    this.recordings = stored.recordings;
    // The loops the stored history wants are added to the report reply by `watchedLoops`, which can wait for the agents.
    this.activity = new ActivityStore(
      now,
      () => this.features.featureOn(ACTIVITY_FEED),
      () => [],
      () => this.features.featureOn(ACTIVITY_OUTPUT),
      () => this.features.featureOn(BACKGROUND_OUTPUT),
    );
    this.respond = new RespondStore(
      now,
      (sid) => {
        if (this.live.has(sid)) this.scheduleSession(sid);
      },
      {
        // The live feed is updated first and cannot fail. The history write is best effort: a full disk or a locked file is
        // logged and never reaches the answer, ask or message that caused it.
        add: (sid, loop, ref, e, delivery) => {
          // The feed, the history and the recordings are the reporter's activityFeed option's to fill (#1051): a reporter that has it off, or has not said, gets no Podium entry.
          if (this.activity.feedOn(sid) !== true) return;
          // What is shown and stored is redacted, whole and before any cut (#1818); what the session is handed stays as it was typed.
          // Podium's own credentials go first, then the reporter's rules.
          const kept = { ...e, text: redact(scrubStored(e.text, history.secret ? [history.secret] : [], false)) };
          this.activity.addPodium(sid, loop ?? MAIN_LOOP, ref, kept);
          this.historySafely('add', sid, async () => {
            const meta = await this.historyMeta(sid);
            if (meta) await this.activityHistory.addPodium(sid, loop ?? MAIN_LOOP, ref, kept, meta);
          });
          // A message's prompt entry, when it arrives from the mod, gets the sender as its marker (#353), when its text matches exactly. An answer, an
          // approval, a permission decision and /clear and /compact are recorded by the mod itself, where it takes them. A Chat message has no text here to match.
          if (delivery.kind === 'message' && !delivery.chat && !delivery.channel) this.historySafely('add', sid, () => this.recordings.notePodiumPrompt(sid, loop ?? MAIN_LOOP, e, ref));
        },
        update: (sid, ref, note) => {
          this.activity.updatePodium(sid, ref, note);
          this.historySafely('update', sid, () => this.activityHistory.updatePodium(sid, ref, note));
        },
        remove: (sid, ref) => {
          this.activity.removePodium(sid, ref);
          this.historySafely('remove', sid, () => this.activityHistory.removePodium(sid, ref));
          this.historySafely('remove', sid, () => this.recordings.forgetPodiumPrompt(sid, ref));
        },
      },
    );
    // Chat's search (#1036) reads Chat's stores and the Direct Messages through `Storage`, and hears of every write that changes what it finds through the stores the server uses, which tell it.
    const peerStore = storage.peers({ now, flagOn: () => this.features.featureOn(PEER_MESSAGING), startedAt: this.startedAt });
    const chatStore = storage.chat({ now });
    this.chatSearch = new ChatSearch({ chat: chatStore, direct: peerStore.messages, people: storage.people }, this.logger);
    this.peers = watchPeerStore(peerStore, this.chatSearch);
    const host: ChatHost = {
      now,
      peers: this.peers,
      respond: this.respond,
      respondFlagsOn: () => this.respondFlagsOn(),
      featureOn: (id) => this.features.featureOn(id),
      isLive: (id) => this.live.has(id),
      sessionOf: async (id) => {
        const row = await this.db.getSession(id);
        return row ? { name: row.name, owner: row.owner, ownerId: row.owner_id, ended: row.status === 'done' } : null;
      },
      liveIds: () => [...this.live.keys()],
      secrets: () => (history.secret ? [history.secret] : []),
      readLiveMs: cfg.readLiveMs,
      // The stream goes to every open console, so it carries a change counter and a coarse scope only: no name, count or id (#1034).
      signal: (s: ChatSignal) => void this.emit(() => ['chat', { rev: s.rev, scope: s.scope }]),
      warn: (what, err) => this.logger.warn('chat.failed', `podium: ${what}: ${(err as Error).message}`, { reason: (err as Error).message }),
    };
    this.chat = new ChatService(host, watchChatStore(chatStore, this.chatSearch));
    const reads = this.chat.adminReads;
    this.projectReads = new ProjectReads({
      storage,
      shown: async (sessionId) => {
        // What was shown a moment ago may not be written yet: write it first, and refuse the read when it cannot be, so that no read goes by on a record that is missing an entry (#1406).
        await this.memoryLog.flush();
        // Entries of it that were dropped unwritten leave a record that may be missing a memory, so the read is refused until the session is deleted.
        if (this.memoryLog.pendingShown(sessionId) > 0 || this.memoryLog.shownIncomplete(sessionId)) throw new Error('what this session was shown could not be written, so it cannot be checked');
        return storage.brain.projectsShown(sessionId);
      },
      reads,
      now,
      changed: () => this.accessNoticesChanged(),
      sessionOf: async (id) => {
        const row = await this.db.getSession(id);
        return row ? { name: row.name, owner: row.owner } : undefined;
      },
      log: (kind, detail, actor) => storage.people.log(kind, detail, 'podium', now(), actor),
    });
    this.memoryReads = new MemoryReads({
      storage,
      reads,
      projectReads: this.projectReads,
      now,
      changed: () => this.accessNoticesChanged(),
      log: (kind, detail, actor) => storage.people.log(kind, detail, 'podium', now(), actor),
    });
    this.brainAdmin = {
      memoryReads: this.memoryReads,
      projectReads: this.projectReads,
      brainFor: (who) => this.brainFor(who),
      adminMemoryList: (who, reader, q, page, weightOf) => this.brainFor(who).listReadable(reader, q, page, weightOf),
      adminMemorySearch: (who, projectId, reader, req, typed) => this.searchProjectForAdmin(who, projectId, reader, req, typed),
      adminMemoryOpen: async (who, id) => {
        const b = this.brainFor(who);
        const view = await b.memoryView(id);
        return { view, versions: view ? await b.memoryVersions(id) : [] };
      },
      weightAt: (id) => this.brainSearch.index.weightAt(id, now()),
      flush: () => this.memoryLog.flush(),
      brainOn: () => this.brain.adminOn(),
    };
    this.adminActs = new AdminActs({
      mark: (thread, admin, kind, people) => reads.record(thread, admin.name, admin.id, kind, people),
      tell: (sessionId, text) => reads.tell(sessionId, text),
      sessionsOf: (ownerId) => reads.sessionsOf(ownerId),
      sessionOf: (id) => host.sessionOf(id),
    });
    this.wall = new LiveWallSettings(storage.wallSettings, () => {
      this.settingsEpoch++;
      void this.broadcastWall();
    });
    this.updates = new UpdateCheck({
      current: serverVersion(),
      enabled: () => this.features.featureOn(UPDATE_CHECK),
      onChange: () => this.broadcastWall(),
      logger,
    });
    // A price change moves every cost on the wall, so open browsers get a fresh snapshot.
    this.prices = new LiveModelPrices(storage.modelPrices, storage.tx, () => {
      this.settingsEpoch++;
      this.costMinuteCache = null; // the sparkline follows the prices too (#270)
      this.priceEpoch++;
      void this.broadcastSnapshot();
    });
  }

  /** The sessions, agents, events and spend. */
  get db(): FleetStore {
    return this.storage.fleet;
  }

  /**
   * On start every stored session that has not ended is treated as stale until it reports again;
   * a done session still inside its linger window stays until the window closes. Safe to call twice.
   */
  init(): Promise<void> {
    this.initDone ??= Promise.all([
      this.db.liveCandidates(this.startedAt - this.cfg.lingerMs),
      this.features.load(),
      this.wall.load(),
      this.prices.load(),
      this.activityHistorySettings.load(),
      this.recordingSettings.load(),
    ]).then(([rows]) => {
      for (const row of rows) this.live.set(row.id, { heard: false, status: null });
    });
    return this.initDone;
  }

  // ---- messages -------------------------------------------------------------------------------

  /**
   * Runs `job` after every earlier job, so messages leave in the order they were asked for however long each one's reads take.
   * A job that fails is logged and never stalls the ones after it. Resolves with the job's result, or undefined when it failed.
   */
  private enqueue<T>(job: () => Promise<T>): Promise<T | undefined> {
    const run = this.out.then(job);
    this.out = run.then(
      () => undefined,
      (err: Error) => this.logger.error('broadcast.failed', `podium: could not send a message to the consoles: ${err.message}`, { reason: err.message }),
    );
    return run.then((v) => v, () => undefined);
  }

  /** Runs `make` again until no setting changed while it ran, so a message never leaves carrying a value that has already been replaced. */
  private async settled<T>(make: () => Promise<T> | T): Promise<T> {
    for (;;) {
      const at = this.settingsEpoch;
      const made = await make();
      if (at === this.settingsEpoch) return made;
    }
  }

  /** Sends one message to every client once `make` has read what it carries. `make` returns null to send nothing. */
  private emit(make: () => Promise<[SseEventName, unknown] | null> | [SseEventName, unknown] | null): Promise<void> {
    return this.enqueue(async () => {
      const m = await this.settled(make);
      if (m) this.hub.broadcast(m[0], m[1]);
    }).then(() => undefined);
  }

  private broadcastSnapshot(): Promise<void> {
    return this.emit(async () => ['snapshot', await this.state()]);
  }

  private broadcastWall(): Promise<void> {
    return this.emit(() => ['wall', this.wallView()]);
  }

  /** Adds an SSE client with a snapshot as its first message. Messages asked for after this call reach it after the snapshot. Resolves with its id, or null when the client is gone or the hub is full. */
  attach(sink: SseSink): Promise<number | null> {
    return this.enqueue(async () => this.hub.add(sink, [await this.settled(() => this.snapshotMessage())])).then((id) => id ?? null);
  }

  /** The reporter's offline copy served a session these project memories (#1406, #1432): noted in the record of what the session was shown, written a moment later. */
  noteShown(entry: NewShown): void {
    this.memoryLog.noteShown(entry);
  }

  /**
   * The brain's store for a route (#1427): each call that returns a memory's text or changes a memory writes its entry in the memory log for `who`. A route never reaches the raw store, and
   * `brainGuard.test.ts` fails one that does, so a new route cannot touch a memory and leave none.
   */
  brainFor(who: Toucher): AuditedBrain {
    return auditedBrain(this.storage.brain, this.memoryLog, who);
  }

  /**
   * A memory search for a route (#1427): the index's page, and one `search` entry in the memory log with the ids it returned and never the query. A route searches through this and never through `brainSearch`,
   * and `brainGuard.test.ts` fails one that does. A search that is refused (the index is building, a bad cursor) touched nothing and leaves none.
   */
  async searchBrain(who: Toucher, session: { id: string | null; ownerId: number }, reader: BrainReader, req: SearchRequest, o: { keep?: boolean } = {}): Promise<SearchPage> {
    const began = performance.now();
    const page = await this.brainSearch.search(reader, req);
    const ms = performance.now() - began;
    const now = this.now();
    const ids = page.items.map((i) => i.id);
    const brain = this.brainFor(who);
    brain.searched({ sessionId: session.id, ownerId: session.ownerId, projectId: reader.projectId, returned: ids, shown: page.items.flatMap((i) => (i.kind === 'project' && i.projectId !== null ? [{ id: i.id, projectId: i.projectId }] : [])), now });
    // What an agent asked for is kept for its person (#1428, SPEC 13.13): the Memory tab of the session's Activity window reads it, and no one else does. A later page of one (a cursor) is the same search, and one that is the server's own (the check for a look-alike on a save) or the
    // console's (no session) is not an agent's. A failure to keep it is logged with no text and does not fail a search that was answered.
    if (o.keep === true && session.id !== null && req.cursor === undefined) {
      try {
        await brain.recordQuery({ ownerId: session.ownerId, t: now, sessionId: session.id, projectId: reader.projectId, text: req.query, resultIds: ids, ms });
      } catch (err) {
        this.logger.warn('brain.query_not_kept', 'podium: a memory search was answered but its query was not kept', { session_id: session.id, person_id: session.ownerId, reason: (err as Error).name });
      }
    }
    return page;
  }

  /**
   * An Admin's search of a project's memories (#1587, DECISIONS 82), through the same index and ranking as `searchBrain`. A memory is shown only for a word its name, description or tags hold (`showsWord`), and the one
   * `search` entry in the project's memory log counts what the Admin was shown. The entry has no owner, so no person's own log holds it, and `typed` is what the Admin typed, the one words the log keeps. A search that is
   * refused (the index is building) touched nothing and leaves none.
   */
  async searchProjectForAdmin(who: Toucher, projectId: number, reader: BrainReader, req: SearchRequest, typed: string): Promise<SearchPage> {
    const page = await this.brainSearch.search(reader, req);
    const words = queryWords(req.query);
    const items = words.length === 0 ? page.items : page.items.filter((m) => showsWord(m, words));
    this.brainFor(who).searched({ sessionId: null, ownerId: null, projectId, returned: items.map((i) => i.id), shown: [], now: this.now(), query: typed });
    return { ...page, items };
  }

  /** Resolves when every message asked for so far has been sent, and the memory log's entries written. */
  async flush(): Promise<void> {
    await this.memoryLog.flush();
    await this.historyTail;
    let seen: Promise<void>;
    do {
      seen = this.out;
      await seen;
    } while (seen !== this.out); // promise-ok: compares the identity of the output chain to see whether more was queued while waiting; it never reads a promise as a value
  }

  private get derive(): DeriveConfig {
    return { staleAfterMs: this.cfg.staleAfterMs, hookStaleAfterMs: this.cfg.hookStaleAfterMs, home: this.cfg.home };
  }

  /** Whether the Admin's switches let anyone respond: the respond and activity-feed flags. Authentication is the routes' check. */
  respondFlagsOn(): boolean {
    return this.features.featureOn(RESPOND) && this.features.featureOn(ACTIVITY_FEED);
  }

  isLive(id: string): boolean {
    return this.live.has(id);
  }

  liveIds(): string[] {
    return [...this.live.keys()];
  }

  /** How many live sessions are on the wall: what the reporter's status line and /health report. */
  async visibleCount(): Promise<number> {
    // Two reads however many sessions are live (#906): their rows, then the agents of the rows that pass every other test of `isUnused`.
    const ids = [...this.live.keys()];
    // A live id with no row counts as on the wall, as it did when each was read alone.
    return ids.length - (await this.unusedAmong(await this.db.getSessions(ids))).size;
  }

  /** The ids among `rows` of sessions that have done nothing yet (see `isUnused`): two reads however many rows there are. */
  private async unusedAmong(rows: readonly SessionRow[]): Promise<Set<string>> {
    const maybe = rows.filter((row) => isUnused(row, 0));
    const agents = maybe.length ? await this.db.getAgentsOf(maybe.map((row) => row.id)) : new Map<string, AgentRow[]>();
    return new Set(maybe.filter((row) => (agents.get(row.id) ?? []).length === 0).map((row) => row.id));
  }

  /** A session that has done nothing yet is kept off the wall and out of every feed (see `isUnused`). */
  private async unused(row: SessionRow | undefined): Promise<boolean> {
    return !!row && (await this.unusedAmong([row])).has(row.id);
  }

  // ---- ingest ---------------------------------------------------------------------------------

  /** Stores one report and brings the live set, the feeds and the consoles up to date. Reports for one session are handled one at a time. */
  ingest(report: Report, owner: string | null = null, ownerId: number | null = null): Promise<IngestResult> {
    return this.serial.run(report.session.id, () => this.ingestNow(report, owner, ownerId));
  }

  /** `ingest` for a caller that already holds the session's turn. */
  private async ingestNow(report: Report, owner: string | null, ownerId: number | null): Promise<IngestResult> {
    const res = await ingestReport(this.storage, report, this.now(), owner, ownerId);
    this.clockSkew.set(res.sessionId, res.clockSkewMs);
    const waits = new Map(report.agents.flatMap((a) => (a.background ? [[a.id, a.background] as const] : [])));
    if (waits.size) this.agentWaits.set(res.sessionId, waits);
    else this.agentWaits.delete(res.sessionId);
    this.activity.ingest(report, res.clockSkewMs);
    // The stored session, read once: the Stored activity table and a recording's carry-over start from it, and so does the live set below.
    const row = await this.db.getSession(res.sessionId);
    const meta = metaOfRow(row);
    // A reported start is believed up to two minutes back, so just after midnight a new session can have started yesterday, which the rollups already hold without it (#1716).
    // The same for a session that reports on a later day than before: the rollup of the day it left still counts it (#1798).
    if (res.leftDay || (res.created && row && localDay(row.started_at) < localDay(row.last_seen_at))) this.rolledDay = null;
    // The report is already saved: a failure of the second file (a full disk, say) is logged and must not refuse the report.
    try {
      if (this.activityHistory.enabled()) await this.activityHistory.ingest(report, res.clockSkewMs, meta ?? { name: report.session.name, project: null, owner });
    } catch (err) {
      this.logger.error('activity.ingest_failed', `podium: could not store the activity of session ${res.sessionId}: ${(err as Error).message}`, { session_id: res.sessionId, reason: (err as Error).message });
    }
    if (typeof report.session.fileDiff === 'boolean') this.diffs.noteOption(res.sessionId, report.session.fileDiff);
    if (typeof report.session.fileDiffPreload === 'boolean') this.diffs.notePreload(res.sessionId, report.session.fileDiffPreload);
    // The owner's consent to be recorded, from this report (#353). After a /clear the new session inherits a running recording.
    this.recordings.noteOption(res.sessionId, report.session.sessionRecording);
    if (res.created && report.session.clearedFrom) {
      try {
        if (meta) await this.recordings.carryOver(report.session.clearedFrom, res.sessionId, meta);
      } catch (err) {
        this.logger.error('recording.carry_failed', `podium: could not carry a recording over to session ${res.sessionId}: ${(err as Error).message}`, { session_id: res.sessionId, reason: (err as Error).message });
      }
    }
    this.respond.noteReport(report, this.respondFlagsOn());
    this.noteReporter(report, owner);
    const entry = this.live.get(res.sessionId);
    if (entry) {
      entry.heard = true;
    } else if (!(res.ended && res.wasDone)) {
      // New, revived, or back after leaving the live set. A repeated final report for a session that
      // already left is stored but does not bring it back.
      this.live.set(res.sessionId, { heard: true, status: null });
      this.logger.info('session.started', `podium: session ${res.sessionId} ${res.created ? 'started' : 'is reporting again'}`, {
        session_id: res.sessionId,
        owner,
        created: res.created,
        revived: res.revived,
        model: row?.model ?? null,
        reporter: report.reporter.hostSurface === 'settings-hooks' ? 'hooks' : 'mod',
      });
    }
    if (res.ended && !res.wasDone) {
      this.logger.info('session.ended', `podium: session ${res.sessionId} ended${row?.end_reason ? ` (${row.end_reason})` : ''}`, {
        session_id: res.sessionId,
        owner,
        reason: 'done',
        end_reason: row?.end_reason ?? null,
      });
    }
    if (!(await this.unused(row))) {
      for (const e of res.newEvents.slice().sort((x, y) => x.t - y.t)) {
        await this.emit(() => ['activity', activityView(e, row)]);
      }
    }
    if (this.live.has(res.sessionId)) this.scheduleSession(res.sessionId);
    return res;
  }

  /** What the Stored activity table shows about a session; undefined when the main database does not hold it. */
  async historyMeta(sessionId: string): Promise<SessionMeta | undefined> {
    return metaOfRow(await this.db.getSession(sessionId));
  }

  /**
   * Runs a write to the Activity history or the recordings for a Podium entry; a failure is logged as `activity.podium_failed` and
   * never thrown. The respond store cannot wait, so the writes queue and run one after the other in the order they were asked for.
   */
  private historySafely(what: 'add' | 'update' | 'remove', sessionId: string, fn: () => unknown): void {
    this.historyTail = this.historyTail.then(async () => {
      try {
        await fn();
      } catch (err) {
        this.logger.error('activity.podium_failed', `podium: could not ${what} a Podium entry in the activity history of session ${sessionId}: ${(err as Error).message}`, { session_id: sessionId, op: what, reason: (err as Error).message });
      }
    });
  }

  /** The report reply's `watch`: the loops under a viewer's lease, and those the stored history wants for a session whose reporter sends the feed. */
  async watchedLoops(sessionId: string): Promise<string[]> {
    const stored = this.activityHistory.enabled() && this.activity.feedOn(sessionId) === true ? await this.activityHistory.loopsToWatch(sessionId) : [];
    return this.activity.watched(sessionId, stored);
  }

  /** `reporter.connected` the first time a reporter is heard, and again when it comes back after going quiet. */
  private noteReporter(report: Report, owner: string | null): void {
    const kind = report.reporter.hostSurface === 'settings-hooks' ? 'hooks' : 'mod';
    const key = `${owner ?? ''}\u0000${report.machine?.id ?? ''}\u0000${kind}\u0000${report.reporter.name}`;
    const now = this.now();
    const last = this.reporters.get(key);
    this.reporters.delete(key); // re-insert so the oldest entry is the one forgotten at the cap
    this.reporters.set(key, now);
    if (this.reporters.size > MAX_REPORTERS) this.reporters.delete(this.reporters.keys().next().value as string);
    if (last !== undefined && now - last <= this.cfg.staleAfterMs) return;
    const who = [owner, report.machine?.name].filter(Boolean).join(' on ') || 'an unnamed reporter';
    this.logger.info('reporter.connected', `podium: ${kind === 'hooks' ? 'settings hooks' : 'reporter'} ${report.reporter.version} connected (${who})`, {
      owner,
      machine: report.machine?.name ?? null,
      machine_id: report.machine?.id ?? null,
      reporter: kind,
      reporter_name: canonicalReporterName(report.reporter.name),
      reporter_version: report.reporter.version,
      reporter_compat: checkReporter(report.reporter.version, report.reporter.name),
      returning: last !== undefined,
    });
  }

  /** A classic settings-hook payload (T5.1): merged with what is stored, then ingested as a report. */
  ingestHook(payload: unknown, owner: string | null = null, ownerId: number | null = null): Promise<{ ok: true; sessionId: string } | { ok: false; error: string; path: string }> {
    // What a hook is merged with is read and the report written under the session's one turn, so two hooks cannot both start from the same stored state.
    const sid = hookSessionId(payload);
    return sid ? this.serial.run(sid, () => this.ingestHookNow(payload, owner, ownerId, sid)) : this.ingestHookNow(payload, owner, ownerId, '');
  }

  private async ingestHookNow(payload: unknown, owner: string | null, ownerId: number | null, sid: string): Promise<{ ok: true; sessionId: string } | { ok: false; error: string; path: string }> {
    const stored = sid ? { session: await this.db.getSession(sid), agents: await this.db.getAgents(sid) } : { agents: [] };
    const res = hookToReport(payload, stored, this.now());
    if (!res.ok) return res;
    if ('ignored' in res) return { ok: true, sessionId: res.sessionId };
    const v = validateReport(res.report);
    if (!v.ok) return v;
    await this.ingestNow(v.report, owner, ownerId);
    return { ok: true, sessionId: v.report.session.id };
  }

  /** Coalesces `session` messages: at most one per session per throttle window, carrying the latest state. */
  private scheduleSession(id: string): void {
    if (this.pending.has(id)) return;
    const timer = setTimeout(() => {
      this.pending.delete(id);
      void this.emit(async () => {
        const view = await this.view(id);
        if (view && this.live.has(id) && !(await this.unused(await this.db.getSession(id)))) {
          const entry = this.live.get(id);
          if (entry) entry.status = view.status;
          return ['session', view];
        }
        return null;
      });
    }, this.cfg.throttleMs);
    timer.unref?.();
    this.pending.set(id, timer);
  }

  // ---- reads ----------------------------------------------------------------------------------

  /** Whether the owner of this reporter has allowed an Admin to respond to its sessions: an open link from the Admin to it. False for no reporter (#1251). */
  async adminAllowedFor(reporterKey: string | undefined, fresh = false): Promise<boolean> {
    if (!reporterKey) return false;
    const known = fresh ? undefined : this.adminAllow.get(reporterKey);
    if (known && this.now() - known.at < ADMIN_ALLOW_TTL_MS) return known.on;
    const link = await this.peers.rights.personLink(ADMIN_PERSON_KEY, reporterKey);
    const on = link !== null && link.level === 'send' && !link.paused;
    this.adminAllow.set(reporterKey, { on, at: this.now() });
    return on;
  }

  /** The same, for a live session, by the reporter that reports it. */
  adminAllowedForSession(sessionId: string, fresh = false): Promise<boolean> {
    return this.adminAllowedFor(this.peers.messages.live(sessionId)?.reporterKey, fresh);
  }

  /** The owner gives or takes back the allow for one of their reporters. Taking back what was never given is the state asked for. */
  async setAdminAllowed(reporterKey: string, allow: boolean, actor: Actor): Promise<{ ok: true } | Refusal> {
    const out = await this.peers.setPersonLink(ADMIN_PERSON_KEY, reporterKey, allow ? 'allow' : 'remove', actor);
    if (!out.ok && !(out.status === 404 && !allow)) return out;
    // Read again from the store next time, not assumed from what was asked.
    this.adminAllow.delete(reporterKey);
    return { ok: true };
  }

  /** One session's view, live or historical. */
  view(id: string): Promise<SessionView | undefined> {
    // One transaction, so the session, its agents and its samples are read as of one moment even while a report is being stored.
    return this.storage.tx(async () => {
      const row = await this.db.getSession(id);
      return row ? this.viewOf(row) : undefined;
    });
  }

  /** `pre` holds what `liveViews` already read for many sessions in one step each; without it the session's own reads run here. */
  private async viewOf(row: SessionRow, pre?: Prefetched): Promise<SessionView> {
    const now = pre?.now ?? this.now();
    const agents = pre?.agents ?? (await this.db.getAgents(row.id));
    const blowouts = pre?.blowouts ?? (await this.db.getBlowouts(row.id));
    const compactions = pre?.compactions ?? (await this.db.countAutoCompactions(row.id));
    const samples = pre?.samples ?? (await this.db.samplesSince(row.id, Math.floor(now / 1000) - 61));
    const ownerGroup = pre ? pre.ownerGroup : await this.db.groupOfOwner(row.owner_id);
    const ownerGroups = pre ? pre.ownerGroups : row.owner_id === null ? [] : ((await this.db.allGroupsOfOwners([row.owner_id])).get(row.owner_id) ?? []);
    const entry = this.live.get(row.id);
    return sessionView(
      {
        row,
        agents,
        blowouts,
        compactions,
        samples,
        heard: entry ? entry.heard : true,
        dropAt: entry ? this.dropAtFor(row, entry.heard, now) : null,
        hideAt: row.attached === 0 && row.detached_at !== null ? row.detached_at + this.cfg.detachedHideAfterMs : null,
        ownerGroup,
        ownerGroups,
        pricing: this.prices.pricing(),
        agentWaits: this.agentWaits.get(row.id),
        activityFeed: this.activity.feedOn(row.id),
        activityOutput: this.activity.outputOptionOn(row.id),
        backgroundOutput: this.activity.backgroundOptionOn(row.id),
        fileDiff: this.diffs.optionOn(row.id),
        fileDiffPreload: this.diffs.preloadOn(row.id),
        respond: this.respond.info(row.id),
        adminRespond: await this.adminAllowedForSession(row.id),
        asks: this.respond.summaries(row.id),
        recording: pre ? pre.recording : await this.recordings.view(row.id),
      },
      now,
      this.derive,
    );
  }

  /**
   * When a stale live session leaves the wall by itself, or null if it is not stale. The drop clock starts
   * when the session went stale, but for one not heard since this server started it starts no earlier than
   * the server's start (SPEC 7.5). `sweep` and the view both use this, so the card says what will happen.
   */
  private dropAtFor(row: SessionRow, heard: boolean, now: number = this.now()): number | null {
    const staleAfterMs = staleAfterFor(row, this.derive);
    if (sessionStatus(row, heard, now, staleAfterMs) !== 'stale') return null;
    const base = row.last_seen_at + staleAfterMs;
    return (heard ? base : Math.max(base, this.startedAt)) + this.cfg.dropAfterMs;
  }

  liveViews(): Promise<SessionView[]> {
    // The sessions are read in one transaction, so the wall is one moment's state, as it was when the reads were synchronous.
    // One read of each kind for all the live sessions (#906), grouped here, so the number of statements does not grow with the wall.
    return this.storage.tx(async () => {
      const rows = await this.db.getSessions([...this.live.keys()]);
      const agentsOf = await this.db.getAgentsOf(rows.map((r) => r.id));
      const shown = rows.filter((r) => !isUnused(r, (agentsOf.get(r.id) ?? []).length));
      const ids = shown.map((r) => r.id);
      const now = this.now();
      const blowouts = await this.db.getBlowoutsOf(ids);
      const compactions = await this.db.countAutoCompactionsOf(ids);
      const samples = await this.db.samplesSinceOf(ids, Math.floor(now / 1000) - 61);
      const groups = await this.db.groupsOfOwners(shown.map((r) => r.owner_id));
      const owners = shown.map((r) => r.owner_id).filter((o): o is number => o !== null);
      const allGroups = await this.db.allGroupsOfOwners(owners);
      const recordings = await this.recordings.viewMany(ids.map((sessionId) => ({ sessionId, loops: loopsOfAgents(agentsOf.get(sessionId) ?? []) })));
      const out: SessionView[] = [];
      for (const row of shown) {
        out.push(
          await this.viewOf(row, {
            now,
            agents: agentsOf.get(row.id) ?? [],
            blowouts: blowouts.get(row.id) ?? [],
            compactions: compactions.get(row.id) ?? 0,
            samples: samples.get(row.id) ?? [],
            ownerGroup: groups.get(row.owner_id) ?? null,
            ownerGroups: (row.owner_id === null ? undefined : allGroups.get(row.owner_id)) ?? [],
            recording: recordings.get(row.id) ?? null,
          }),
        );
      }
      return out;
    });
  }

  /** `cached` lets today's spend be up to 5 s old (the tick); without it the spend is read now (a snapshot, a state read). */
  async kpis(views?: readonly SessionView[], cached = false): Promise<Kpis> {
    const live = views ?? (await this.liveViews());
    const now = this.now();
    const nowSec = Math.floor(now / 1000);
    const pricing = this.prices.pricing();
    const cost: CostOf = (r) => repriced(pricing, r.usage_json, r.cost_usd);
    let cache = this.costMinuteCache;
    if (!cache || now - cache.at > 5000) {
      const epoch = this.priceEpoch;
      cache = { at: now, rows: await this.db.fleetCostPerMinute((Math.floor(nowSec / 60) - 59) * 60, cost) };
      // A price change while this was reading cleared the cache; these rows used the old prices, so they serve this call only.
      if (epoch === this.priceEpoch) this.costMinuteCache = cache;
    }
    const day = startOfDay(now);
    let spend: Awaited<ReturnType<typeof this.db.spendTotals>>;
    const held = this.spendCache;
    if (cached && held && held.day === day && held.epoch === this.priceEpoch && now >= held.at && now - held.at <= 5000) {
      spend = held.spend;
    } else {
      const epoch = this.priceEpoch;
      spend = await this.db.spendTotals(day, cost);
      // A price change while this was reading made `spend` use the old prices, so it serves this call only.
      if (epoch === this.priceEpoch) this.spendCache = { at: now, day, epoch, spend };
    }
    return computeKpis(
      {
        views: live,
        costToday: spend.total,
        costTodayByOwner: spend.byOwner,
        tokensPerSecond: await this.db.fleetTokensPerSecond(nowSec - 61),
        costPerMinute: cache.rows,
      },
      now,
    );
  }

  async clearedToday(): Promise<number> {
    const now = this.now();
    let n = 0;
    for (const s of await this.db.endedBetween(startOfDay(now), now + 1)) if (!this.live.has(s.id) && !(await this.unused(s))) n++;
    return n;
  }

  async events(opts: { sessionId?: string | null; before?: number | null; limit: number }): Promise<ActivityView[]> {
    const rows = await this.db.listEvents(opts);
    // The sessions the events belong to are read together (#906), and the agents only of those that pass every other test of `isUnused`.
    const sessions = new Map((await this.db.getSessions([...new Set(rows.map((e) => e.session_id))])).map((r) => [r.id, r]));
    const unused = await this.unusedAmong([...sessions.values()]);
    const out: ActivityView[] = [];
    for (const e of rows) if (!unused.has(e.session_id)) out.push(activityView(e, sessions.get(e.session_id)));
    return out;
  }

  /** Sessions that ended or were dropped in [from, to), as summary rows, newest first. */
  async history(from: number, to: number, mayKnow?: RecordingKnown): Promise<HistoryRow[]> {
    const out: HistoryRow[] = [];
    for (const row of await this.historyRows(from, to)) out.push(await this.historyRow(row, mayKnow));
    return out;
  }

  /**
   * One page of `history`, with the day's total. The filter and the sort use the session rows alone; the agents
   * query and the repricing run for the rows on the page only. A page past the end is the last page.
   */
  async historyPage(from: number, to: number, page: number, pageSize: number, mayKnow?: RecordingKnown): Promise<{ rows: HistoryRow[]; total: number; page: number }> {
    const all = await this.historyRows(from, to);
    const at = Math.min(page, Math.max(1, Math.ceil(all.length / pageSize)));
    const rows: HistoryRow[] = [];
    for (const row of all.slice((at - 1) * pageSize, at * pageSize)) rows.push(await this.historyRow(row, mayKnow));
    return { rows, total: all.length, page: at };
  }

  /** The day's sessions that did something, newest end first, with the id breaking ties so a row never moves between pages. */
  private async historyRows(from: number, to: number): Promise<SessionRow[]> {
    const kept: SessionRow[] = [];
    for (const row of await this.db.endedBetween(from, to)) if (!(await this.unused(row))) kept.push(row);
    return kept.sort((a, b) => endedAtOf(b) - endedAtOf(a) || (a.id < b.id ? -1 : 1));
  }

  private async historyRow(row: SessionRow, mayKnow?: RecordingKnown): Promise<HistoryRow> {
    const agents = await this.db.getAgents(row.id);
    const clearedInto = await this.db.clearedInto(row.id);
    const end = endedAtOf(row);
    const kept = await this.keptMark(row, mayKnow);
    return {
      id: row.id,
      name: row.name,
      project: shortenHome(row.project_root ?? row.cwd, this.cfg.home),
      model: row.model,
      modelFamily: family(row.model),
      startedAt: row.started_at,
      endedAt: end,
      durationSec: Math.max(0, Math.round((end - row.started_at) / 1000)),
      costUsd: repriced(this.prices.pricing(), row.usage_json, row.cost_usd),
      harness: row.harness,
      costSource: row.cost_source === 'harness' ? 'harness' : 'estimate',
      modelLabel: row.model_label,
      blowouts: row.blowouts + agents.reduce((n, a) => n + a.blowouts, 0),
      agents: agents.length,
      endReason: row.dropped_at !== null ? 'heartbeat lost' : row.end_reason,
      clearedFrom: row.cleared_from ?? null,
      clearedInto,
      ...kept,
    };
  }

  /** The History row's recording marker (#353): only for a viewer `mayKnow` says may know of the session's recording, and only while one is held. */
  private async keptMark(row: SessionRow, mayKnow?: RecordingKnown): Promise<Pick<HistoryRow, 'recording'>> {
    // With the Admin's flag off the replay routes answer 404, so the marker would point at nothing.
    if (!this.recordings.enabled() || !mayKnow?.(row)) return {};
    const keptUntil = await this.recordings.keptUntilOf(row.id);
    return keptUntil === null ? {} : { recording: { keptUntil } };
  }

  /** The wall's settings plus the update notice: a release newer than this server that nobody has closed the notice for (#499). */
  private wallView(): WallSettingsView {
    const found = this.updates.latest();
    const dismissed = this.wall.updateDismissed();
    const update = found && (dismissed === null || isNewer(found.latest, dismissed)) ? found : null;
    return { ...this.wall.view(), update };
  }

  async state(): Promise<StateBody> {
    const sessions = await this.liveViews();
    const serverTime = this.now();
    const kpis = await this.kpis(sessions);
    const clearedToday = await this.clearedToday();
    const events = await this.events({ limit: STATE_EVENTS });
    return {
      serverTime,
      config: {
        staleAfterMs: this.cfg.staleAfterMs, dropAfterMs: this.cfg.dropAfterMs, lingerMs: this.cfg.lingerMs, detachedHideAfterMs: this.cfg.detachedHideAfterMs,
        // Only a test server shortens the read window, and only then is the page told to ping faster: half the window, as 15 seconds is of 30 (#1623).
        ...(this.cfg.readLiveMs === undefined ? {} : { readPingMs: Math.max(1, Math.floor(this.cfg.readLiveMs / 2)) }),
      },
      sessions,
      kpis,
      clearedToday,
      events,
      server: { version: serverVersion(), build: serverBuild(), nightly: serverNightly(), reporterSupport: supportFor(DEFAULT_REPORTER)! },
      wall: this.wallView(),
      // `activity-history` is derived, not an Admin flag: the console reads it to offer the sign-in that stored history needs.
      features: { ...this.features.view(), 'activity-history': this.activityHistory.enabled() },
    };
  }

  /** A recording was started, stopped, deleted or changed: the session's card and page learn of it at the next broadcast. */
  recordingChanged(sessionId: string): void {
    if (this.live.has(sessionId)) this.scheduleSession(sessionId);
  }

  private sessionReadsRev = 0;

  /**
   * An Admin opened, paged or left content of someone's session (#1073, #1074): open consoles are told with a counter and nothing else, so the owner's console
   * reads who is reading and nobody else's learns anything. The stream never names the Admin, the person or the session.
   */
  sessionReadsChanged(): void {
    void this.emit(() => ['reads', { rev: ++this.sessionReadsRev }]);
  }

  /** An Admin's reads of the words of a request (#1389): recorded and told through Chat's read records, and the owner's console woken by the reads counter. */
  readonly requestReads = {
    note: async (viewer: ChatViewer, ownerId: number, requestId: string, subject: RequestSubject): Promise<number> => {
      const told = await this.chat.adminReads.noteRequest(viewer, ownerId, requestId, subject);
      this.sessionReadsChanged();
      return told;
    },
    ping: (viewer: ChatViewer, ownerId: number, requestId: string): Promise<boolean> => this.chat.adminReads.pingRequest(viewer, ownerId, requestId),
  };

  /**
   * A group changed (#1491): a person was added to or taken out of one, or a group was deleted (the rename and unarchive routes of #1487 and #1511 call it as well). Every open console gets a fresh snapshot, so each person is under the groups they are in now with no
   * refresh. The sessions carry each group by id, so a rename never moves anyone. The snapshot holds only what the wall already shows.
   */
  groupsChanged(): Promise<void> {
    return this.broadcastSnapshot();
  }

  private brainAccessRev = 0;

  /**
   * A person's brain switches changed (#1395): a reporter stated an option it had not, a mode was saved or a maintainer's permission changed. Open consoles are told with a counter and nothing
   * else, so My reporters reads again, and nobody else's learns anything: the stream never carries a person, a machine, an option or a mode.
   */
  brainAccessChanged(): void {
    void this.emit(() => ['brain-access', { rev: ++this.brainAccessRev }]);
  }

  private brainRev = 0;
  private offBrainEvents: (() => void)[] = [];

  /**
   * A memory changed, was voted on, flagged, checked or pinned (#1402, SPEC 13.8 and 13.11). Open consoles are told `{ rev, scope }` and nothing else: no id, name, person or count, so a console
   * that has My memories open asks the gated routes again. The scope says whether a project's memory was among them. A header that cannot be read is not a reason to say nothing: the event goes out as `personal`.
   */
  async brainChanged(ids: readonly string[]): Promise<void> {
    let scope: 'personal' | 'project' = ids.length === 0 ? 'project' : 'personal';
    for (const id of ids.slice(0, 20)) {
      if ((await this.brainFor({ personId: null }).memoryHeader(id).catch(() => undefined))?.kind === 'project') scope = 'project';
    }
    await this.emit(() => ['brain', { rev: ++this.brainRev, scope }]);
  }

  private credentialsRev = 0;

  /**
   * A credential was replaced or its first use was marked (#1434). Open consoles are told with a counter and nothing else, so My reporters reads its notices and history again, and nobody
   * else's learns anything: the stream never carries a person, an Admin or a credential.
   */
  credentialsChanged(): void {
    void this.emit(() => ['credentials', { rev: ++this.credentialsRev }]);
  }

  private groupNoticesRev = 0;

  /**
   * A notice of a group channel's membership lines was written or acknowledged (#1488). Open consoles are told with a counter and nothing else, so each reads its own person's notices again, and nobody
   * else's learns anything: the stream never carries a person, a group, an Admin or a change.
   */
  groupNoticesChanged(): void {
    void this.emit(() => ['group-notices', { rev: ++this.groupNoticesRev }]);
  }

  /**
   * An Admin appointed a maintainer, which ended some asks to maintain the project (#1404): the notices of each are taken back from the Admins and the maintainers, and a person whose ask ended because another person was
   * appointed is told. The one appointed is told by the notice of the appointment.
   */
  async projectAsksEnded(projectId: number, asks: MaintainAsk[], appointed: string): Promise<void> {
    const project = (await this.storage.projects.get(projectId))?.name ?? '';
    for (const ask of asks) {
      await this.projectNotices.withdraw(`ask:${ask.id}`);
      if (ask.howEnded === 'other-appointed') await this.projectNotices.tell([ask.personId], noticeWords.askEnded(project, appointed, { label: 'Open the project', page: 'project', projectId }));
    }
  }

  private accessNoticesRev = 0;

  /**
   * A notice of a change to who can read a project was written, or an alert was raised (#1433). Open consoles are told with a counter and nothing else, so each reads its own person's notices again, and nobody
   * else's learns anything: the stream never carries a person, a project, an Admin or a change.
   */
  accessNoticesChanged(): void {
    void this.emit(() => ['access-notices', { rev: ++this.accessNoticesRev }]);
  }

  private replayRev = 0;

  /**
   * An Admin opened, paged or left a replay of someone's recorded session (#1075): open consoles are told, with a counter and nothing else, so the owner's
   * console reads who is replaying and nobody else's learns anything. The stream never names the Admin or the session.
   */
  replayChanged(): void {
    void this.emit(() => ['replay', { rev: ++this.replayRev }]);
  }

  /** The Admin changed the Activity history setting: open consoles learn whether a sign-in is now offered. */
  activityHistoryChanged(): Promise<void> {
    this.settingsEpoch++;
    return this.broadcastSnapshot();
  }

  /** The first message a new SSE client gets. */
  async snapshotMessage(): Promise<string> {
    return formatSse('snapshot', await this.state());
  }

  async health(): Promise<{ ok: true; dbPath: string; dbKind: string; liveSessions: number; uptimeSec: number; reporterVersionsSeen: string[]; serverVersion: string; serverBuild: string | null; serverNightly: string | null; reporterSupport: ReporterSupport; sseClients: number; maxClockSkewMs: number }> {
    let skew = 0;
    for (const id of this.live.keys()) skew = Math.max(skew, Math.abs(this.clockSkew.get(id) ?? 0));
    return {
      ok: true,
      dbPath: this.cfg.dbPath,
      dbKind: this.cfg.dbKind ?? 'unknown',
      liveSessions: await this.visibleCount(),
      uptimeSec: Math.floor((this.now() - this.startedAt) / 1000),
      reporterVersionsSeen: await this.db.distinctReporterVersions(),
      serverVersion: serverVersion(),
      serverBuild: serverBuild(),
      serverNightly: serverNightly(),
      reporterSupport: supportFor(DEFAULT_REPORTER)!,
      sseClients: this.hub.size,
      maxClockSkewMs: skew,
    };
  }

  // ---- writes ---------------------------------------------------------------------------------

  /**
   * Puts the reporting orchestrator in the peer directory, in the session's own turn and only if the session is still there: a delete or an end
   * that ran after this report was stored, or a done report that followed it, is not undone by a note that arrives late (#313).
   */
  noteOrchestrator(sessionId: string, reporterKey: string, owner: string, ownerId: number | null, report: Report): Promise<void> {
    return this.serial.run(sessionId, async () => {
      if (!this.live.has(sessionId)) return;
      const row = await this.db.getSession(sessionId);
      if (!row || (row.status === 'done' && report.session.status !== 'done')) return;
      await this.peers.note(sessionId, reporterKey, owner, ownerId, report);
      await this.chatSafely('a session reported', () => this.chat.sessionSeen(sessionId, owner));
    });
  }

  /** A session that ended or was deleted has no review run any more: the run is bound to that one session (SPEC 13.6, #1407). A failure is logged and never stops the session from leaving. */
  private async reviewRunEnded(sessionId: string): Promise<void> {
    try {
      if (await this.storage.brainReview.endRunOfSession(sessionId, 'session', this.now())) await this.brainChanged([]);
    } catch (err) {
      this.logger.warn('brain.review_not_ended', `podium: a review run could not be ended with its session: ${(err as Error).message}`, { reason: (err as Error).message });
    }
  }

  /**
   * Offers that waited 30 days lapsed (SPEC 13.9, #1405): each recipient gets a line in their own log, and the notice that an offer waited for them is taken back. The sender's log holds none, because a sender is never told how an offer
   * ended. A failure is logged and never stops the sweep.
   */
  async offersLapsed(expired: readonly { id: string; recipientId: number; projectId: number }[]): Promise<void> {
    try {
      const t = this.now();
      for (const e of expired) {
        this.memoryLog.note({ t, act: 'offer-expire', memoryId: null, ownerId: e.recipientId, projectId: null, personId: null, agentId: null, agentName: null, sessionId: null, loaded: null });
        await this.projectNotices.withdraw(`offer:${e.id}`);
      }
    } catch (err) {
      this.logger.warn('brain.offers_not_noted', `podium: the lapse of an offer could not be noted: ${(err as Error).message}`, { reason: (err as Error).message });
    }
  }

  /** Chat follows the live set, but a failure in it never stops a report, a sweep or a delete. */
  private async chatSafely(what: string, job: () => Promise<void>): Promise<void> {
    try {
      await job();
    } catch (err) {
      this.logger.warn('chat.failed', `podium: Chat could not follow ${what}: ${(err as Error).message}`, { reason: (err as Error).message });
    }
  }

  /** Deletes a session after any report for it that was already taken in; a report taken in later stores it again, as ever. */
  deleteSession(id: string): Promise<boolean> {
    return this.serial.run(id, async () => (await this.deleteNow(id, null)) === 'deleted');
  }

  /**
   * The Delete route (#1051): looks the session up first, so an id that is no session (a `person:` id included) changes
   * nothing, and lets only the session's owner delete it. `asOwnerId` is the caller's `people.id` (#1284), or undefined for the admin
   * secret and for a server with no sign-in, which may delete any session. A session with no owner is anyone's; one whose person was deleted (a name but no id) is nobody's, so only the admin secret deletes it.
   */
  deleteSessionAs(id: string, asOwnerId: number | undefined, byAdmin?: AdminRef): Promise<'deleted' | 'unknown' | 'forbidden'> {
    return this.serial.run(id, () => this.deleteNow(id, { asOwnerId, byAdmin }));
  }

  /** `check` null deletes whatever is left of the id with no lookup (the server's own cleanup); otherwise the row must exist and `check.asOwnerId` must own it. */
  private async deleteNow(id: string, check: { asOwnerId: number | undefined; byAdmin?: AdminRef } | null): Promise<'deleted' | 'unknown' | 'forbidden'> {
    const row = await this.db.getSession(id);
    if (check) {
      if (!row) return 'unknown';
      if (check.asOwnerId !== undefined && row.owner && row.owner_id !== check.asOwnerId) return 'forbidden';
    }
    const owner = row?.owner ?? null;
    // An Admin deleting a person's session tells the person first, so a failure to record it stops the delete (#1078).
    if (check?.byAdmin !== undefined) await this.adminActs.onSession(check.byAdmin, 'session_deleted', id);
    const wasLive = this.live.delete(id);
    this.clockSkew.delete(id);
    this.agentWaits.delete(id);
    this.activity.dropSession(id);
    // The rows go in chunks, after this returns; a failure is logged, and the session is gone from the main database regardless.
    this.activityHistory.deleteSession(id).catch((err: Error) => this.logger.error('activity.delete_failed', `podium: could not remove the activity history of session ${id}: ${err.message}`, { session_id: id, reason: err.message }));
    this.recordings.forgetSession(id);
    // Its recording goes with it, in chunks after this returns; a failure is logged.
    this.recordings.removeSession(id).catch((err: Error) => this.logger.error('recording.delete_failed', `podium: could not remove the recording of session ${id}: ${err.message}`, { session_id: id, reason: err.message }));
    this.brain.forget(id);
    this.memoryLog.forgetShown(id);
    this.brainSessions.forget(id);
    await this.reviewRunEnded(id);
    this.diffs.drop(id);
    this.respond.dropSession(id);
    // `person:<name>` is how Chat names a person's end, never a session; deleting by it would wipe that person's conversations (#1051).
    if (!isPersonId(id.toLowerCase())) await this.peers.deleted([id]);
    await this.chatSafely('a session being deleted', () => this.chat.sessionLeft(id, owner, row?.owner_id ?? null, true));
    const t = this.pending.get(id);
    if (t) clearTimeout(t);
    this.pending.delete(id);
    const existed = await this.db.deleteSession(id);
    if (wasLive) await this.emit(() => ['removed', { sessionId: id, reason: 'deleted' satisfies RemovedReason }]);
    if (existed) this.logger.info('session.deleted', `podium: session ${id} deleted`, { session_id: id, live: wasLive });
    return existed ? 'deleted' : 'unknown';
  }

  /**
   * The Remove button on a heartbeat-lost card: the same exit as the automatic drop, run now. The session
   * stays in History, and comes back live if it reports again.
   */
  dropSession(id: string): Promise<'dropped' | 'unknown' | 'not-stale'> {
    return this.serial.run(id, async () => {
      const entry = this.live.get(id);
      const row = entry ? await this.db.getSession(id) : undefined;
      if (!entry || !row) return 'unknown';
      if (sessionStatus(row, entry.heard, this.now(), staleAfterFor(row, this.derive)) !== 'stale') return 'not-stale';
      await this.leave(row, 'dropped', 'heartbeat lost', 'remove');
      return 'dropped';
    });
  }

  /** The exit of a session from the wall. The caller holds the session's turn (or the sweep's), so the row it read is still the stored one. */
  private async leave(row: SessionRow, reason: 'done' | 'dropped', text: string, by: 'sweep' | 'remove' = 'sweep'): Promise<void> {
    const now = this.now();
    if (reason === 'dropped') {
      this.logger.info('session.ended', `podium: session ${row.id} ended: heartbeat lost${by === 'remove' ? ' (removed from the wall)' : ''}`, {
        session_id: row.id,
        owner: row.owner,
        reason: 'heartbeat lost',
        by,
        silent_s: Math.round((now - row.last_seen_at) / 1000),
      });
    }
    this.live.delete(row.id);
    this.clockSkew.delete(row.id);
    this.agentWaits.delete(row.id);
    this.activity.dropSession(row.id);
    this.activityHistory.forgetSession(row.id);
    this.recordings.forgetSession(row.id);
    this.brain.forget(row.id);
    this.brainSessions.forget(row.id);
    await this.reviewRunEnded(row.id);
    this.diffs.drop(row.id);
    this.respond.endSession(row.id);
    this.respond.dropSession(row.id);
    await this.peers.ended(row.id);
    // A finished session ends for good (and a /clear is the old one finishing); a lost heartbeat may be undone by a report, so it only hides (#1283).
    await this.chatSafely('a session leaving', () => this.chat.sessionLeft(row.id, row.owner, row.owner_id, reason === 'done', reason === 'done' && row.end_reason === 'clear'));
    const t = this.pending.get(row.id);
    if (t) clearTimeout(t);
    this.pending.delete(row.id);
    if (reason === 'dropped') await this.db.setDropped(row.id, now);
    const marker = reason === 'done' ? row.ended_at ?? now : row.last_seen_at;
    const ev = {
      id: `${row.id}:server:end:${reason}:${marker}`,
      session_id: row.id,
      agent_id: null,
      t: now,
      kind: 'end',
      text,
      data_json: JSON.stringify({ reason }),
    };
    const inserted = await this.db.insertEvent(ev);
    // A session that never reached the wall gets no activity line on its way out. 'removed' is always sent:
    // a card shown while the session was running must still go when it ends with no usage.
    if (inserted && !(await this.unused(row))) await this.emit(() => ['activity', activityView(ev, row)]);
    await this.emit(() => ['removed', { sessionId: row.id, reason }]);
  }

  // ---- timers (driven by sweeper.ts) ------------------------------------------------------------

  /** Once a second: stale transitions, drops, lingering done sessions, carry-forward samples. */
  sweep(): Promise<void> {
    // Every session the sweep ends is one change to Chat's lists, so the consoles hear of the sweep once (#1296).
    return this.serial.exclusive(() => this.chat.batch(() => this.sweepNow()));
  }

  private async sweepNow(): Promise<void> {
    const now = this.now();
    this.activity.expire();
    this.respond.expire();
    const nowSec = Math.floor(now / 1000);
    const removed = { done: [] as string[], dropped: [] as string[] };
    // One read for every live session's row and one for the latest sample of those that get a copy, then the copies are
    // written in one transaction: a statement or a commit per session each second was the sweep's whole cost (#750).
    const ids = [...this.live.keys()];
    const rows = new Map((await this.db.getSessions(ids)).map((r) => [r.id, r]));
    const statuses = new Map<string, ReturnType<typeof sessionStatus>>();
    for (const [id, entry] of this.live) {
      const row = rows.get(id);
      if (row && row.status !== 'done') statuses.set(id, sessionStatus(row, entry.heard, now, staleAfterFor(row, this.derive)));
    }
    const live = ids.filter((id) => statuses.has(id) && statuses.get(id) !== 'stale');
    const latest = await this.db.latestSamplesOf(live);
    const copies: SampleRow[] = [];
    for (const id of live) {
      const last = latest.get(id);
      if (last && last.t < nowSec) {
        // The copy repeats the usage as "same as before", except at the start of a minute, which needs it in full (#270).
        const usage = last.usage_json == null ? null : Math.floor(last.t / 60) === Math.floor(nowSec / 60) ? SAME_USAGE : rows.get(id)!.usage_json;
        copies.push({ ...last, t: nowSec, tokens_delta: 0, usage_json: usage });
      }
    }
    // A live session that reports less often than once a second still gets one sample per
    // second, so its charts do not fall to zero between heartbeats.
    if (copies.length > 0) await this.storage.tx(async () => { for (const c of copies) await this.db.insertSampleIfAbsent(c); });
    // Only the sessions read above. A report cannot land during a sweep (they run apart), but a session with no row here is never dropped from the live set for it.
    for (const id of ids) {
      const entry = this.live.get(id);
      if (!entry) continue;
      const row = rows.get(id);
      if (!row) {
        this.live.delete(id);
        continue;
      }
      if (row.status === 'done') {
        if (now - (row.ended_at ?? now) >= this.cfg.lingerMs) {
          await this.leave(row, 'done', 'session ended');
          removed.done.push(id);
        }
        continue;
      }
      const status = statuses.get(id)!;
      if (status === 'stale' && now >= (this.dropAtFor(row, entry.heard, now) ?? Infinity)) {
        await this.leave(row, 'dropped', 'heartbeat lost');
        removed.dropped.push(id);
        continue;
      }
      if (entry.status !== null && entry.status !== status) {
        if (status === 'stale') {
          this.logger.warn('reporter.silent', `podium: session ${id} went quiet (no report for ${Math.round((now - row.last_seen_at) / 1000)} s)`, {
            session_id: id,
            owner: row.owner,
            silent_s: Math.round((now - row.last_seen_at) / 1000),
            was: entry.status,
          });
        }
        entry.status = status;
        if (!(await this.unused(row))) {
          const view = await this.viewOf(row);
          await this.emit(() => ['session', view]);
        }
      } else if (entry.status === null) {
        entry.status = status;
      }
    }
    const n = removed.done.length + removed.dropped.length;
    if (n > 0) {
      // A sweep after a long outage can remove hundreds; the line names the first few and the count it left out.
      const ids = [...removed.done, ...removed.dropped];
      this.logger.info('sweep.removed', `podium: sweep removed ${n} session${n === 1 ? '' : 's'} from the wall (${removed.done.length} ended, ${removed.dropped.length} heartbeat lost)`, {
        removed: n,
        done: removed.done.length,
        dropped: removed.dropped.length,
        session_ids: ids.slice(0, SWEEP_IDS_LOGGED).join(','),
        ...(ids.length > SWEEP_IDS_LOGGED ? { session_ids_omitted: ids.length - SWEEP_IDS_LOGGED } : {}),
      });
    }
  }

  /** Every 2 s: KPIs to every client; doubles as the keepalive. */
  tick(): Promise<void> {
    // With nobody connected the message would be dropped by the hub, so the KPIs are not computed (#749). The check runs
    // inside the queued step, so a client that attached just before this tick is counted.
    return this.emit(async () => (this.hub.size === 0 ? null : ['tick', { serverTime: this.now(), kpis: await this.kpis(undefined, true) }]));
  }

  /** Hourly: retention. It runs alone, so no report is half stored while the old rows go. */
  retain(): Promise<{ samples: number; events: number; sessions: number; adminLog: number; peerMessages: number; peerRequests: number }> {
    return this.serial.exclusive(() => this.retainNow());
  }

  /** Writes the daily rollups and keeps the day they were written on. A failure is logged, and the next hourly run tries again. */
  private async rollUp(): Promise<void> {
    const now = this.now();
    try {
      await writeRollups(this.storage, now, costFn(this.prices.pricing()), this.cfg.retention);
    } catch (err) {
      this.logger.error('retention.rollups_failed', `podium: could not write the daily rollups: ${(err as Error).message}`, { reason: (err as Error).message });
    }
    // Set last, so a report that asks while they are being written waits for them.
    this.rolledDay = localDay(now);
  }

  /**
   * Before a report reads: writes the rollups when none have been written since midnight (#1665). A report takes every day before today from them, so without this
   * what yesterday added after its last hourly run is in no report until the next one. At start they are due until the first run is done, so a report waits for it: a server that
   * was stopped has whole days no run has written (#1716).
   */
  async rollUpNewDay(): Promise<void> {
    const due = () => this.rolledDay !== localDay(this.now());
    if (due()) await this.serial.exclusive(async () => void (due() && (await this.rollUp())));
  }

  private async retainNow(): Promise<{ samples: number; events: number; sessions: number; adminLog: number; peerMessages: number; peerRequests: number }> {
    // The daily rollups first (#484), so what retention is about to delete is counted before it goes.
    // A failure here must not stop the pruning below, or every table would grow without limit.
    await this.rollUp();
    const out = await this.db.retain(this.now(), this.cfg.retention);
    // What an access notice and an alert no longer owe: the windows older than 24 hours, who was told of a notice or an alert more than 30 days ago (#1433). The record lines stay.
    try {
      await this.storage.accessNotices.sweep(this.now());
      await this.storage.accessAlerts.sweep(this.now());
    } catch (err) {
      this.logger.error('retention.access_notices_failed', `podium: could not sweep the access notices: ${(err as Error).message}`, { reason: (err as Error).message });
    }
    // A request to delete an archived channel that passed its seven days lapses here too (#1496): every Admin is told, and the Admin log records it as the server.
    try {
      const people = this.storage.people;
      await expireDue(
        { storage: this.storage, people, now: this.now, changed: () => { this.groupNotices.changed(); void this.groupsChanged(); } },
        (kind, detail, _fields, actor) => people.log(kind, detail, 'podium', this.now(), actor ?? 'Podium'),
      );
    } catch (err) {
      this.logger.error('retention.channel_delete_failed', `podium: could not lapse the requests to delete archived channels: ${(err as Error).message}`, { reason: (err as Error).message });
    }
    // A session's retention ends its activity history too, whatever the policy: the shorter wins (#432). The rows go in
    // chunks in the background, so the hourly retention never waits for them; a failure is logged.
    // Each asks the fleet store whether a session is still there, again just before it removes that session's rows.
    const exists = async (id: string) => (await this.db.getSession(id)) !== undefined;
    this.activityHistory.dropMissingSessions(exists).catch((err: Error) => {
      this.logger.error('retention.activity_failed', `podium: could not remove the activity history of expired sessions: ${err.message}`, { reason: err.message });
    });
    this.recordings.dropMissingSessions(exists).catch((err: Error) => {
      this.logger.error('retention.recording_failed', `podium: could not remove the recordings of expired sessions: ${err.message}`, { reason: err.message });
    });
    // What a session was shown lasts as long as anything of it an Admin could read (SPEC 13.9, #1406): the memory log's own sweep leaves it, and it goes here, with the session's activity and recordings, once the main database no longer holds the session.
    this.storage.brain.dropMissingShown(exists, this.now()).catch((err: Error) => {
      this.logger.error('retention.shown_failed', `podium: could not remove the record of what expired sessions were shown: ${err.message}`, { reason: err.message });
    });
    const peers = await this.peers.retain();
    await this.chatSafely('retention', () => this.chat.maintain());
    return { ...out, peerMessages: peers.messages, peerRequests: peers.requests };
  }

  close(): void {
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    for (const off of this.offBrainEvents) off();
    this.offBrainEvents = [];
    this.brainSearch.stop();
    this.chatSearch.stop();
    this.memoryLog.stop();
    this.hub.closeAll();
  }
}
