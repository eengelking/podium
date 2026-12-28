// Podium reporter: hook wiring only. Every hook observes: it calls next(e) once and returns what that
// resolved to, unchanged; its own work is wrapped so a failure is recorded and never reaches the
// session; and no hook on the tool path awaits the network (reports go out from a timer). The exceptions answer the
// mod's own tools: the messaging tools (#414) wait, at most 8 s, for a call the flush timer makes for them.
//
// The engine reads this file's use of `$` statically: `$` is only ever passed to functions declared
// at the top of the file and always spelled `$.noun.event(...)`. So every helper that touches `$` is
// a top-level function taking `$`, and the runtime lives in module variables (a hot reload re-runs
// register, which resets them, and session.start rebuilds the state from the engine).
import { modBuild, modNightly } from '../../core/build.ts';
import { versionsLine } from '../../core/versionLabel.ts';
import type { OutputFs, OutputStat } from '../../core/background.ts';
import { backgroundStartOf, bgEnded, bgFile, bgListed, bgStarted, taskEndOf, readBackground, setTasksDir, setWatchedBackground, tasksDirOf } from './background.ts';
import type { EngineInterface, Register } from 'claude-code';
import { lastSegment, readChanges, readGitState } from '../../core/git.ts';
import { readAppTitle } from './agentName.ts';
import { readFileDiff } from '../../core/fileDiff.ts';
import { follow } from './place.ts';
import { shortName } from './models.ts';
import { buildReport, repoFromRemote } from './report.ts';
import { originFromRemote } from '../../core/place.ts';
import {
  addEvent,
  agentRequested,
  agentSpawned,
  compaction,
  drainEvents,
  measure,
  noteAgentWaits,
  newSession,
  notification,
  permissionRequest,
  permissionAsked,
  reconcile,
  resetForNewId,
  describeBackground,
  setBackground,
  sessionEnd,
  NO_FILES,
  setAttached,
  setFiles,
  setGit,
  setExplanation,
  markTextSent,
  type SentTexts,
  setIdentity,
  addActivity,
  finishActivity,
  isWatched,
  isWatchedOutput,
  setWatched,
  setWatchedOutput,
  skillLoaded,
  step,
  toolResult,
  toolStarted,
  turnComplete,
  turnStart,
  type ListedAgent,
  type SessionState,
} from './state.ts';
import { nextCronAt } from './cron.ts';
import { Transport, type FetchLike } from '../../core/transport.ts';
import { Responder, newResponderState, sessionPath } from '../../core/respond.ts';
import { bumpSignals, reportSignals, type Signals } from '../../core/signals.ts';
import { CLAUDE_FIELDS } from './signals.ts';
import { findLinkConfig, startLink, unusableLink, type Link } from './tlsLink.ts';
import { readHome } from '../../core/tls/findConfig.ts';
import { NO_CONFIG_PROBLEM } from '../../core/tls/problems.ts';
import { contextArgs } from '../../core/podiumCommand.ts';
import { isConfigArgs } from '../../core/settingsWindow.ts';
import { registerConfigPane } from './configPane.tsx';
import { contextCommand, type ContextIO } from '../../core/tls/contexts.ts';
import { activityText, cap, explainPrompt } from '../../core/failures.ts';
import { activityEntry, finishedCall, type BashResult } from './activityDetail.ts';
import { nameArg, pickIdentity, worthHolding, type Identity } from './identity.ts';
import { pinnedMachineName, readOsName, type HostIO } from '../../core/machineHost.ts';
import { OfflineSessions, statusLine } from '../../core/brainOffline.ts';
import { hostOfflineFs } from './offlineFs.ts';
import { MemoryMode, type MemoryHost } from './memoryMode.ts';
import { findMemoryFolder } from './memoryFolder.ts';
import { importListing } from './memoryImport.ts';
import { SyncSession, tookSave, type SyncPlace, type SyncSessionHost } from './syncSession.ts';
import { hostSyncFs, syncHostIO, type SyncEngineSubset } from './syncHost.ts';
import { hostSyncState } from './syncState.ts';
import { SYNC_TOOL, syncToolDefinition } from './syncTool.ts';
import { claudeSettingsPath, resumeWindowFromSettings } from '../../core/resumeWindow.ts';
import { chooseMachineId, sharedPodiumDir, sharedMachineIdPath, isMachineId, MACHINE_ID_KEY, machineIdPath, machineNamePath, machineInfo, newMachineId, platformRandom, type RandomSource, parseMachineIdFile, trimTrailingSlashes } from '../../core/machine.ts';
import { brainModeOf, MAIN_LOOP, RECORDING_LIMITS, type ActivityEntry, type BrainMode, type Ask, type Delivery, type DeliveryResult, type MachineInfo, type PeerDelivery, type PeerRequest, type PeerResult, type RecordingGrant, type RespondInfo, type RespondKind, type RespondLevel } from '../../core/protocol.ts';
import { connectFailed, isRecordingGrant } from '../../core/transport.ts';
import { forSession, makeHeld, withHeldContext } from './midTurn.ts';
import { limitLine, Recorder, refusedLine, startLine, stoppedLine, unframeSent } from './recording.ts';
import {
  deliveredLine,
  endedNoticePrompt,
  isAccessAnswer,
  isEndedNotice,
  noticePrompt,
  oneLine,
  openRequestsLine,
  parseAnswer,
  peerPrompt,
  refusalAnswer,
  requestLine,
  requestToast,
  REQUEST_TOAST_MS,
  podiumPrompt,
  withChatHint,
  shortId,
} from '../../core/peers.ts';
import { peerPath, peerToolDefinitions, RequestBook, runPeerTool, type PeerCallOutcome, type PeerToolName } from '../../core/peerTools.ts';
import { BRAIN_TOOL_NAMES, brainToolDefinitions, isBrainTool, runBrainTool, type BrainToolName } from '../../core/brainTools.ts';
import { ADMIN_NOTICE_TOAST_MS, AdminNoticeSeen, adminNoticeLine, adminNoticeToast } from '../../core/adminNotice.ts';
import { rankOfSeverity, ToastBatch, TOAST_RANK, type Toast, type ToastRank } from '../../core/toastBatch.ts';
import { connectionLine, messagingLine, optionProblem, messagingOffReason, nonBooleanOptions, type MessagingFacts } from './messagingStatus.ts';
import {
  answeredLine,
  answersMap,
  decisionRecord,
  LINE_MESSAGES_ON,
  LINE_OPEN,
  planApproval,
  planAsk,
  planFeedback,
  planRejection,
  questionAsk,
  respondInfo,
  respondLevel,
  terminalAnswers,
  toolAsk,
  toolDecision,
  toolDenied,
} from './respond.ts';

export const VERSION = '1.8.1';
const GIT_POLL_MS = 10_000;
/** The app's title is read on every third git poll, so about every 30 s: it costs a process each time (#595). */
const APP_TITLE_EVERY = 3;
/** session.end has one ~1.5 s bound for every hook and core together; stay well inside it. */
const END_FLUSH_MS = 1000;
/** The courtesy sync of a session's end, made before the final report (the server refuses a sync once that report marks the session done), has this much of `END_FLUSH_MS` at most. The report keeps the rest. */
const END_COURTESY_MS = 500;
/** The courtesy sync stops its calls this long before `END_COURTESY_MS` is spent, so its lock on the memory folder is let go of. */
const END_SYNC_MARGIN_MS = 200;
const ERRORS_KEPT = 20;
/** Text read from one watched step before the rest is let through unread: far more than one 300-character entry needs. */
const STEP_TEXT_MAX = 8000;

type Engine = EngineInterface;

interface Options {
  flushIntervalMs: number;
  heartbeatMs: number;
  sessionName: string;
  userName: string;
  showStatus: boolean;
  explainFailures: boolean;
  fullPrompts: boolean;
  activityFeed: boolean;
  /** A Bash call's output may go out with its entry, for a loop a viewer has the feed open on (#431). Needs `activityFeed`. */
  activityOutput: boolean;
  /** A background shell's whole command and output may go out, for a loop a viewer has the Background tab open on (#897). Needs `activityFeed`. */
  backgroundOutput: boolean;
  /** Answer requests for one file's diff (#319). */
  fileDiff: boolean;
  /** Tell the console it may read every changed file's diff while its page is open (#631). On unless set to false. */
  fileDiffPreload: boolean;
  /** What this session accepts from Podium (#206). */
  respond: RespondLevel;
  /** Message the owner's other orchestrators through Podium (#347, #414). */
  peers: boolean;
  /** The owner's consent to a recording of this machine's sessions (#353): off by default, enforced here and never by the server. */
  sessionRecording: boolean;
  /** What this machine allows the brain to do (#1395): `off`, `sync` or `memory`. A value that is none of the three reads as `off`. The server does the lower of it and the person's mode for this reporter. */
  brain: BrainMode;
}

interface HookStat {
  calls: number;
  totalMs: number;
  maxMs: number;
}

interface Runtime {
  state: SessionState;
  transport: Transport;
  timers: { cancel: () => void }[];
  /**
   * Runs a flush PEER_KICK_MS from now on the engine the timers run on (session.start's), so one a tool asks for runs as
   * the timer's does (#414). `first` runs just before it.
   */
  flushSoon: (first: () => void) => { cancel: () => void };
  /**
   * The brain's offline copy and outbox in `memory` mode (#1432, SPEC 13.12), kept in `~/.podium/brain`, the reporter's own folder and never Claude Code's; null where there is no home folder. Its files and its calls go
   * through the engine the timers run on (session.start's), because what it sends from the outbox outlives the tool call that started it.
   */
  offline: OfflineSessions | null;
  /** One call to Podium from that engine: what the offline copy sends with. */
  callOn: (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, waitMs?: number) => Promise<PeerCallOutcome>;
  /** Until when Podium is remembered as not reached by memory mode's own calls (the load and the search): they are not tried and the offline copy answers at once (#1430). */
  downUntil: number;
  /** What memory mode needs of the engine outside the hook that asked (#1430): its load can outlive that hook, so these run on session.start's engine, as the timers do. */
  engine: {
    /** The engine's clock (the one the deadlines run on). */
    now: () => Promise<number>;
    sleep: (ms: number) => Promise<unknown>;
    /** How many surfaces draw the session now. */
    surfaces: () => Promise<number>;
    /** A notice for the person: a toast and a line in the transcript. */
    tell: (text: string) => void;
    /** A report now (`flush`). */
    flush: () => Promise<void>;
    /** The status line, drawn again. */
    status: () => void;
    /** The engine asks `prompt.section` and `prompt.context` again. */
    invalidate: () => void;
    /** One call to Podium by the flush timer, giving up after `waitMs` (the sync of the memory files, #1409). */
    call: (method: 'GET' | 'POST' | 'PUT', path: string, body: unknown, waitMs: number) => Promise<PeerCallOutcome>;
    /** The memory folder of this session's project, with its files and the reporter's state of it, or null (#1409). */
    place: () => Promise<SyncPlace | null>;
    /** Whether `CLAUDE_CODE_DISABLE_AUTO_MEMORY` turns Claude Code's auto memory off. */
    autoMemoryOff: () => Promise<boolean>;
  };
  /** The flush a tool asked for, waiting to run; null when none waits (`kickFlush`). */
  kick: { cancel: () => void } | null;
  storedName: string | null;
  /** Claude Code's own name for a session, from a hook's `session_title`, with the id it was taken under; null until a hook carries one (#322). It counts only while that id is the session being reported, so a /clear or resume never inherits it. The hook's own `session_id` is not used: the reporter keys everything on `$.session.id()`. */
  claudeName: { id: string; name: string } | null;
  /** The name `claude agents --json` lists for the session (the title the desktop app shows), with the id it was read under (#595). It names the session while no hook has carried a `session_title` for that id (a Team or Enterprise login has Claude Code's guard skip those hooks), and a change in it is a rename, which replaces the hook's title (#1503). */
  appName: { id: string; name: string } | null;
  /** Git polls run so far; the app's title is read on the first and every APP_TITLE_EVERY-th after it. */
  polls: number;
  engineVersion: string | null;
  hostSurface: string | null;
  /** Whether the session started on the desktop surface or a desktop client has been on its roster; the app keeps such a session open while another is on screen (#594). */
  sawDesktop: boolean;
  /** The commit of a dev build of this mod, found once per load (#400); null for a release. */
  build: string | null;
  /** The day (YYYYMMDD) of the nightly this build is, from its stamp (#1394); null otherwise. */
  nightly: string | null;
  /** The days Claude Code lets a person resume a closed session, from its `cleanupPeriodDays` (#1113). Read when the runtime is made. */
  resumeWindowDays: number;
  flushing: boolean;
  /** A tool's early run is making calls (`flushPeers`); kept apart from `flushing` so a slow report never holds it. */
  peerFlushing: boolean;
  lastStatus: string | null;
  toastedOk: boolean;
  toastedFail: boolean;
  /** The refusal notice last toasted, so a later refusal is news again once a report has gone through. */
  toastedRefusal: string | null;
  /** The version notice last toasted, so each distinct one shows once. */
  toastedVersion: string | null;
  /** Skill tool calls in flight: a skill.prompt during one belongs to that call's loop. */
  skillCalls: number;
  /** This machine, read only when a userName is set; null otherwise, so nothing identifying is sent. */
  machine: MachineInfo | null;
  /** The session this one continues after a /clear (#206); sent with every report under the new id. */
  clearedFrom: string | null;
  /** The context token count the old session had when a /clear began the new one (#1014). The host keeps answering with it until the next prompt, so it is not reported under the new id; it stops counting once the host answers with another. */
  staleContext: number | null;
  /** When the compaction window was last read, on the engine's clock; null has the next flush read it (#1561). */
  windowReadAt: number | null;
  /** Whether a person's client is on this session: false for a `claude -p` run, which never responds. */
  interactive: boolean;
  /** What `$.session.cwd()` last answered, so a move it reports is told apart from an answer that stayed put while the hooks carry the new folder (#382). */
  sessionCwd: string | null;
}

export function readOptions(o: Record<string, unknown>): Options {
  const s = (v: unknown, d: string) => (typeof v === 'string' ? v : d);
  const n = (v: unknown, d: number, min: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(min, v) : d);
  return {
    flushIntervalMs: n(o.flushIntervalMs, 1000, 200),
    heartbeatMs: n(o.heartbeatMs, 5000, 1000),
    sessionName: s(o.sessionName, ''),
    userName: s(o.userName, ''),
    showStatus: typeof o.showStatus === 'boolean' ? o.showStatus : true,
    explainFailures: o.explainFailures === true,
    fullPrompts: o.fullPrompts === true,
    activityFeed: o.activityFeed === true,
    activityOutput: o.activityOutput === true,
    backgroundOutput: o.backgroundOutput === true,
    fileDiff: o.fileDiff === true,
    fileDiffPreload: o.fileDiffPreload !== false,
    respond: respondLevel(o.respond),
    peers: o.peers === true,
    sessionRecording: o.sessionRecording === true,
    brain: brainModeOf(o.brain),
  };
}

// ---- module state (reset by register) -----------------------------------------------------------

let opts: Options = readOptions({});
/** The switch options whose value was not true or false, as the mod got them: `/podium` names each (#825). `readOptions` stays strict, so a mistyped consent option never turns itself on. */
let badOptions: { name: string; got: string }[] = [];
/** The name this session reports as: taken once at session.start and held (#226), never read live from the options. */
let who: Identity = { userName: '' };
const IDENTITY = { plugin: 'podium-reporter', key: 'identity' } as const;
const CHOSEN_CONFIG = { plugin: 'podium-reporter', key: 'chosenConfig' } as const;
let rt: Runtime | null = null;
/** Where the name in `who` came from, for the wrong-config message (#647); empty when `who` has none. */
let nameSource = '';
/** True when that name is a setting the person can empty (the option or PODIUM_USER), false for the held identity. */
let nameIsSetting = false;
/** The helper that makes the TLS connection, when a reporter config file exists (#584). With none, nothing is sent (#683): a stand-in link says what is missing. */
let link: Link | null = null;
/** The context the link was chosen by and the reason a named one was not used (#606); both belong to the link and end with it. */
let linkContext: { name: string | null; problem: string | null } = { name: null, problem: null };
/** The home folder the reporter config was looked for in, the variable it came from, and why none was found (#834); shown by `/podium`. */
let linkHome: { home: string | undefined; from: string | undefined; note: string | null } = { home: undefined, from: undefined, note: null };
/** The start of `link` that is under way, so two overlapping session.start events share it. */
let linking: Promise<void> | null = null;
/** Bumped by each register (a reload, or a new test): a wait for an answer started under an older one stops. */
let generation = 0;
let errors: { at: number; where: string; message: string }[] = [];
let stats: Record<string, HookStat> = {};
/** What the engine sent this reporter: each hook that ran and the fields the reporter reads from its event, as counts (#724). Sent with every report of the session. */
let signals: Signals = {};
/** Agents whose failure was sent for an explanation: at most one call per failure, never retried. */
let explained = new Set<string>();

// ---- responding (#206, SPEC 5.3) --------------------------------------------------------------

/** One ask open in this session, and what each of its hooks knows about it. */
interface OpenAsk {
  ask: Ask;
  sessionId: string;
  /** The questions as Claude asked them, unredacted: Podium's answers by position are turned back into these. */
  questions?: { question: string; options: { label: string }[] }[];
  /** The race is over (answered, closed, or the tool call ended): every loop on it stops. */
  done: boolean;
  announced: boolean;
  /** A plan: the approval handed to the PermissionRequest hook, and whoever waits for it. */
  approval: Delivery | null;
  approvalWaiters: ((d: Delivery | null) => void)[];
  /** The approval was reported not taken: whatever the terminal does next is the terminal's. */
  notTaken: boolean;
  /** A tool: the answer the PermissionRequest hook returned. */
  answered: Delivery | null;
  /** When the PermissionRequest hook returned that answer (the recording keeps the moment it was decided). */
  answeredAt: number;
  /**
   * Something still waits on the server for this ask's answer. Once the wait gives up (responding turned off, the ask
   * closed there) the ask stops riding in reports, so the server never learns it again and takes an answer nobody collects.
   */
  listening: boolean;
}

/** A close or a result for the server, sent from the flush timer (Esc aborts a hook's own fetches). */
interface OutItem {
  path: string;
  body: Record<string, unknown>;
}

const ACTED_KEY = 'respond:acted';
/** How long an approval has to take before it is reported not taken. */
const APPROVAL_CONFIRM_MS = 5000;
/** How long after tool.check says `ask` a PermissionRequest must fire before the hooks are taken as not running. */
const PERMISSION_CHECK_MS = 2000;
/** The `checks` key of the watch for a turn that ended with no classic hook run (#742). */
const HOOKS_CHECK = 'hooks-check';

let asks = new Map<string, OpenAsk>();
/** The calls waiting to go to the server and the acted-on delivery ids, shared by every Responder this module makes. */
let respondState = newResponderState();
/** Requests for a file's diff already answered (#319), so one listed in two replies is read once. */
const DIFFS_KEPT = 50;
let diffsDone: string[] = [];
/** null until known; false once a prompt showed with no PermissionRequest; true once one fired. */
let permissionHooks: boolean | null = null;
let lastPermissionAt = 0;
/** Whether any classic hook has run in this session; a login that skips them never sets it (#742). */
let classicSeen = false;
let checks = new Map<string, { cancel: () => void }>();
/** Each loop's latest tool call, so a PermissionRequest (which has no tool_use_id) can be paired with it. */
let lastCalls = new Map<string, { tool: string; input: string; id: string }>();
/** Permission prompts raised and not yet settled, by loop and tool, so the call that ends says how its prompt ended (#721). A PermissionRequest has no tool_use_id. */
let pendingAsks = new Map<string, number>();
/** Calls that ended while their tool.check was still waiting for a PermissionRequest: answered, so no prompt is left to show (#741). */
let endedChecks = new Set<string>();
/** The `seq` a recorded tool call got, by its tool_use_id, so an answer or approval from Podium points at its call (#353). Dropped when the call ends. */
let callSeqs = new Map<string, number>();
/** A /clear or /compact sent from Podium and running now: the first mark of that kind is Podium's, and only while the command runs (#353). */
let ranFromPodium: { command: 'clear' | 'compact'; by: string } | null = null;
let messagesLineShown = false;
const EXPLAIN_MODEL = 'haiku';

// ---- orchestrator messaging (#347, #414, SPEC 5.3) ---------------------------------------------
// Kept apart from responding: a peer message only ever becomes a framed `$.prompt.submit`, through its own functions
// below. It never reaches an ask's race, a plan's approval, a tool's decision or `$.command.run`.

/** A call a messaging tool waits on, made by the flush timer (Esc aborts a hook's own fetches). */
interface PeerCall {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  body?: unknown;
  /** The timer has started the request: the hook can no longer take it back. */
  sent: boolean;
  /** The hook stopped waiting: whatever comes back is nobody's. */
  abandoned: boolean;
  resolve: (res: { status: number; text: string } | null) => void;
}

/** How long a messaging tool waits for the flush timer's answer: inside a hook's 10-second budget, which a plain wait spends. */
const PEER_CALL_WAIT_MS = 8000;
/** How soon after a tool queues a call the flush timer runs for it: at once, but from a timer (`kickFlush`). */
const PEER_KICK_MS = 50;
/** How long Podium is remembered as not reached by memory mode's own calls (#1430). */
const UNREACHABLE_MS = 30_000;

let peerCalls: PeerCall[] = [];
/** The tools were registered in this load: once the reply first says the session takes part. */
let peerToolsRegistered = false;
/** The brain's tools were registered in this load: once the session has reported with the `brain` option on (#1401). */
let brainToolsRegistered = false;
let syncToolRegistered = false;
/** The registration of core's brain tools, which `podium_brain_sync` waits for. */
let brainRegistering: Promise<void> = Promise.resolve();
/** `memory` mode in this load (#1430): the load, the search on each prompt and what is done about Claude Code's own memory. Made by `register`. */
let memoryMode: MemoryMode | null = null;
/** The sync of the brain with Claude Code's memory files in this load (#1409, SPEC 13.5): at a session's start, by `podium_brain_sync`, after a save and, as a courtesy, at the session's end. Made by `register`. */
let syncSession: SyncSession | null = null;
/** The requests seen in this load: each new one is toasted once. */
let peerRequests = new RequestBook();
/** The callouts an Admin's reading earned, shown already (#1034). */
let adminNoticesSeen = new AdminNoticeSeen();
/** Every toast of one step, raised as one (#1157): on the notification bar a newer toast takes the place of the plugin's own waiting one, and that one is never seen. */
const newToastBatch = (): ToastBatch => new ToastBatch((fn) => void Promise.resolve().then(fn));
let toastBatch = newToastBatch();
/** Messages handed over mid-turn, waiting for the main loop's next tool result (#1264). */
const peerHeld = makeHeld();

const perf = typeof performance !== 'undefined' && typeof performance.now === 'function' ? () => performance.now() : () => Date.now();
const nowMs = () => Date.now();

/** Read-only view of the runtime, for tests and /podium. */
export function runtimeInfo(): { sessionId: string | null; errors: readonly { where: string; message: string }[]; stats: Readonly<Record<string, HookStat>> } {
  return { sessionId: rt?.state.id ?? null, errors, stats };
}

function remember(where: string, err: unknown): string {
  const message = String((err as Error)?.message ?? err).slice(0, 200);
  errors.push({ at: nowMs(), where, message });
  if (errors.length > ERRORS_KEPT) errors.shift();
  return message;
}

function record($: Engine, where: string, err: unknown): void {
  const message = remember(where, err);
  try {
    $.ui.log(`podium-reporter: ${where}: ${message}`, { to: 'debug' });
  } catch {
    // logging is best effort
  }
}

/** Counts one run of a hook and the listed fields its event carried (#724), before any reporter logic reads them, so a field that went missing shows even when the logic copes with it. */
function seen(hook: string, event: unknown): void {
  try {
    bumpSignals(signals, hook, event, CLAUDE_FIELDS[hook]);
  } catch {
    // counting is best effort and never breaks a hook
  }
}

/** How often the output files of a watched loop's background tasks are looked at (#897): a finished shell must not look alive for a whole turn. */
const BACKGROUND_POLL_MS = 3000;
let backgroundBusy = false;

/** The host's file system as core's `readTail` takes it. */
const hostFs = ($: Engine): OutputFs => ({
  stat: async (path, options) => (await $.fs.stat(path, options?.resolve ? { resolve: true } : undefined)) as OutputStat,
  read: async (path) => (await $.fs.read(path)) as string,
});

/** Reads the output files of a watched loop's background tasks and keeps what it found (#897); the reading is `readBackground`, in background.ts. */
async function refreshBackground($: Engine, r: Runtime): Promise<void> {
  if (backgroundBusy || !opts.activityFeed || !r.state.tasksDir || !r.state.bg.length) return;
  backgroundBusy = true;
  try {
    for (const { id, patch } of await readBackground(hostFs($), r.state, opts.backgroundOutput, nowMs())) r.state = bgFile(r.state, id, patch);
  } finally {
    backgroundBusy = false;
  }
}

/** Runs reporter logic for a hook: any throw is remembered, never raised. Timed for /podium. */
function safe(where: string, fn: (r: Runtime) => void): void {
  const t0 = perf();
  try {
    if (rt) fn(rt);
  } catch (err) {
    remember(where, err);
  } finally {
    const ms = perf() - t0;
    const st = (stats[where] ??= { calls: 0, totalMs: 0, maxMs: 0 });
    st.calls++;
    st.totalMs += ms;
    st.maxMs = Math.max(st.maxMs, ms);
  }
}

/**
 * What the session says about responding in its reports. Sent with level `off` too: only a reporter older than 0.14.0
 * leaves it out, which Podium reads as "Reporter can't answer" (SPEC 6.2), so off has to say so.
 */
function respondNow(r: Runtime): RespondInfo {
  return respondInfo(opts.respond, opts.activityFeed, r.interactive, permissionHooks);
}

/** Whether the mod answers anything from Podium now: its own switches, and the server's last word. */
function responding(r: Runtime | null, kind: RespondKind): boolean {
  return !!r && r.transport.respond && !r.state.ended && respondNow(r).accepts.includes(kind);
}

/** Whether this session's orchestrator may say it takes part in messaging: the option on, and a person on the session. */
function peersWanted(r: Runtime): boolean {
  return opts.peers && r.interactive;
}

/** What `/podium` and a tool's refusal say about why messaging is on or off (#825). */
function messagingFacts(r: Runtime): MessagingFacts {
  const t = r.transport;
  return {
    option: opts.peers,
    interactive: r.interactive,
    surface: r.hostSurface,
    serverSays: t.peers,
    signedIn: !!link?.headers,
    reported: t.sent > 0,
    ended: r.state.ended,
  };
}

/** Whether the mod takes part now (SPEC 5.3 "When the mod takes part"): its own switches, and the server's last word. */
function peersOn(r: Runtime | null): r is Runtime {
  return !!r && peersWanted(r) && r.transport.peers && !r.state.ended;
}

function openAsks(r: Runtime): Ask[] {
  return [...asks.values()].filter((a) => !a.done && a.listening && a.sessionId === r.state.id).map((a) => a.ask);
}

/** Keep the name Claude Code gives the session, under the id being reported. A hook with no title leaves the last one alone. */
function takeClaudeName(r: Runtime, hook: { session_title?: string }): void {
  const name = typeof hook.session_title === 'string' ? hook.session_title.trim().slice(0, 80) : '';
  const id = r.state.id;
  if (!name || (r.claudeName?.id === id && r.claudeName.name === name)) return;
  r.claudeName = { id, name };
  r.state = { ...r.state, dirty: true };
}

function metaOf(r: Runtime, now: number) {
  return {
    version: VERSION,
    engineVersion: r.engineVersion,
    hostSurface: r.hostSurface,
    build: r.build,
    nightly: r.nightly,
    resumeWindowDays: r.resumeWindowDays,
    signals: reportSignals(signals, (k) => k.slice(0, 120)),
    now,
    storedName: r.storedName,
    claudeName: (r.claudeName?.id === r.state.id ? r.claudeName.name : null) ?? (r.appName?.id === r.state.id ? r.appName.name : null),
    optionName: opts.sessionName || null,
    userName: who.userName || null,
    machine: r.machine,
    fullText: opts.fullPrompts,
    activity: opts.activityFeed,
    activityOutput: opts.activityOutput,
    backgroundOutput: opts.activityFeed && opts.backgroundOutput,
    fileDiff: opts.fileDiff,
    fileDiffPreload: opts.fileDiffPreload,
    sessionRecording: opts.sessionRecording,
    brain: opts.brain,
    respond: respondNow(r),
    asks: r.transport.respond && opts.respond !== 'off' ? openAsks(r) : null,
    clearedFrom: r.clearedFrom,
    peers: peersWanted(r),
  };
}

/** What the status line is made of: the connection, and for a session whose memory is the brain whether it reads the live brain or an offline copy and its date (#1430, SPEC 13.12). */
function statusParts(r: Runtime): { base: string; words: string | null | undefined } {
  return { base: r.transport.statusText(link?.problem()?.status, linkContext.problem ? 'context unusable' : linkContext.name), words: memoryMode?.status() };
}

function showStatus($: Engine, r: Runtime): void {
  if (!opts.showStatus) return;
  const { base, words } = statusParts(r);
  const text = statusLine(base, words);
  if (text === r.lastStatus) return;
  r.lastStatus = text;
  try {
    $.ui.status(text);
  } catch {
    // no status line on this host
  }
}

function toastOnce($: Engine, r: Runtime, ok: boolean): void {
  if (ok && !r.toastedOk) {
    r.toastedOk = true;
    toast($, `Podium: reporting to ${serverBase()}`, TOAST_RANK.status);
  } else if (!ok && !r.toastedFail) {
    r.toastedFail = true;
    toast($, `Podium: cannot reach ${serverBase()}; will keep retrying`, TOAST_RANK.status);
  }
}

function toastRefusalOnce($: Engine, r: Runtime): void {
  // The link's certificate message stands in for the generic refusal one (#646).
  const refusal = r.transport.refused && link?.problem() ? link.problem()?.text : r.transport.refusalNotice();
  const notice = refusal ?? r.transport.ownerNotice();
  if (!notice || notice === r.toastedRefusal) return;
  r.toastedRefusal = notice;
  toast($, `Podium: ${notice}`, TOAST_RANK.status);
}

function toastVersionOnce($: Engine, r: Runtime): void {
  const notice = r.transport.versionNotice();
  if (!notice) {
    r.toastedVersion = null; // matched again: a later mismatch is news again
    return;
  }
  if (notice === r.toastedVersion) return;
  r.toastedVersion = notice;
  toast($, `Podium: ${notice}`, TOAST_RANK.status);
}

/** Moves queued events to the transport and posts one report if one is due (or `force`). */
async function flushOnce($: Engine, r: Runtime, now: number, force: boolean): Promise<void> {
  // A shell that ended since the last flush changes what a stopped agent waits on (#1267).
  const [st, events] = drainEvents(noteAgentWaits(r.state, now));
  r.state = st;
  r.transport.enqueue(events);
  if (!force && !r.transport.due(now, r.state.dirty)) return;
  const snapshot = r.state;
  r.state = { ...r.state, dirty: false };
  let sentTexts: SentTexts = {};
  const build = (evs: Parameters<typeof buildReport>[1], brainState?: Parameters<typeof buildReport>[2]['brainState']) => {
    const report = buildReport(snapshot, evs, { ...metaOf(r, now), ...(brainState ? { brainState } : {}) });
    sentTexts = Object.fromEntries(report.agents.map((a) => [a.id, { promptText: a.promptText, answerText: a.answerText }]));
    return report;
  };
  // With the brain on, the report says what this machine keeps of it (#1693), read from the reporter's own files first.
  const offline = opts.brain === 'off' ? null : r.offline;
  const outcome = await r.transport.send(offline ? async (evs) => build(evs, await offline.report(opts.showStatus ? statusParts(r) : null)) : (evs) => build(evs), now, force);
  if (outcome === 'failed') {
    r.state = { ...r.state, dirty: true };
    toastOnce($, r, false);
  } else if (outcome === 'refused') {
    r.state = { ...r.state, dirty: true };
    toastRefusalOnce($, r);
  } else if (outcome === 'rejected') {
    toastRefusalOnce($, r); // a 409 (this session belongs to someone else) is told once; any other rejection has no notice (#209)
  } else if (outcome === 'ok') {
    if (opts.fullPrompts) r.state = markTextSent(r.state, sentTexts);
    // The reply names the loops someone is watching; with the option off nothing is ever watched (#118).
    r.state = setWatched(r.state, opts.activityFeed ? r.transport.watch : []);
    // A loop a viewer has the feed open on gets its Bash output read, with both options on (#431). Never a loop that is only in the history's list.
    r.state = setWatchedOutput(r.state, opts.activityFeed && opts.activityOutput ? r.transport.watchOutput.filter((id) => r.state.watched.includes(id)) : []);
    // The same for the Background tab (#897): its whole command and output are read for a loop a viewer has that tab open on, with both options on.
    r.state = setWatchedBackground(r.state, opts.activityFeed && opts.backgroundOutput ? r.transport.watchBackground.filter((id) => r.state.watched.includes(id)) : []);
    r.toastedRefusal = null; // accepted again: a later refusal is news again
    toastOnce($, r, true);
    handleDeliveries($, r);
    handleDiffs($, r);
    handleAdminNotices($, r);
    handlePeers($, r);
    handleBrain($, r);
    messagesLine($, r);
    takeRecording($, r.transport.recording);
  }
  // A report held back for being a large one that only counted (#752) is still owed: the next flush builds it again.
  else if (outcome === 'busy' || outcome === 'held') r.state = { ...r.state, dirty: true };
  toastVersionOnce($, r);
  showStatus($, r);
}

/** The host's context figure, or null while it is still the cleared session's (#1014); the first different figure ends the hold. */
function freshContext<T extends { tokens?: number } | null | undefined>(r: Pick<Runtime, 'staleContext'>, context: T): T | null {
  if (r.staleContext === null) return context;
  if (typeof context?.tokens === 'number' && Math.round(context.tokens) === r.staleContext) return null;
  r.staleContext = null;
  return context;
}

/**
 * The status line's figures, and the window Claude Code compacts at (#1561), which only its context breakdown says. A `summary`
 * breakdown is estimated on this machine and sends no request; it is still asked for no more than once a heartbeat, and at once
 * after a command (`/autocompact`, `/model`). A host that gives none leaves the model's own window.
 */
async function readUsage($: Engine, r: Runtime, now: number): Promise<void> {
  try {
    let due = r.windowReadAt === null || now - r.windowReadAt >= opts.heartbeatMs;
    let u: Awaited<ReturnType<Engine['session']['usage']>> | null = null;
    if (due) {
      r.windowReadAt = now;
      try {
        u = await $.session.usage({ breakdown: 'summary' });
      } catch (err) {
        record($, 'session.usage', err);
        due = false;
      }
    }
    u ??= await $.session.usage();
    r.state = measure(r.state, { context: freshContext(r, u.context), cost: u.cost ?? null, rateLimits: u.rateLimits, startedAt: u.startedAt, ...(due ? { compactWindow: u.context.breakdown?.rawMaxTokens ?? null } : {}) });
  } catch (err) {
    record($, 'session.usage', err);
  }
}

/**
 * The roster of attached clients. An empty one is a background session with nobody on it, unless the desktop app has
 * attached to it before: it only attaches the session on screen and keeps the rest open (#594). A failed read says nothing.
 */
async function readSurfaces($: Engine, r: Runtime): Promise<void> {
  try {
    const clients = await $.session.surfaces();
    if (clients.includes('desktop')) r.sawDesktop = true;
    // A client that attaches after `session.start` (Desktop does, #408) shows a person is on the session; the start's null surface was only a snapshot.
    if (clients.length > 0 && !r.interactive) {
      r.interactive = true;
      void attempt(() => $.store.set(`${INTERACTIVE_KEY}${r.state.id}`, true), undefined);
    }
    r.state = setAttached(r.state, clients.length > 0 || r.sawDesktop);
  } catch (err) {
    record($, 'session.surfaces', err);
  }
}

async function readAgents($: Engine, r: Runtime, now: number): Promise<void> {
  try {
    const list = (await $.agent.list()) as ListedAgent[];
    r.state = reconcile(r.state, list, now);
  } catch (err) {
    record($, 'agent.list', err);
  }
}

/** Take the folder the session has moved to (#382; place.ts decides). Returns whether the place changed. */
async function movePlace($: Engine, r: Runtime, hookCwd?: string): Promise<boolean> {
  const m = await follow($, { sessionCwd: r.sessionCwd, cwd: r.state.cwd, projectRoot: r.state.projectRoot }, hookCwd);
  r.sessionCwd = m.sessionCwd;
  if (m.place) r.state = setIdentity(r.state, m.place);
  return !!m.place;
}

/** The day of the nightly this mod was built for (#1394), from the stamp in its folder; null when it is not one. */
async function findNightly($: Engine): Promise<string | null> {
  const root = await attempt<string | null>(() => Promise.resolve($.plugin.root), null);
  if (!root) return null;
  return modNightly(root, async (path) => {
    if (!(await $.fs.exists(path).catch(() => false))) return null;
    const t = await $.fs.read(path);
    return typeof t === 'string' ? t : null;
  });
}

/** The commit this mod runs from when that is a dev checkout (#400) or a stamped build, such as a nightly's archive (#1394); null for a release. */
async function findBuild($: Engine): Promise<string | null> {
  const root = await attempt<string | null>(() => Promise.resolve($.plugin.root), null);
  if (!root) return null;
  return modBuild(async (argv) => {
    const res = await $.process.run(argv, { timeoutMs: 5000 });
    return { exitCode: res.exitCode, stdout: res.stdout };
  }, root, async (path) => {
    if (!(await $.fs.exists(path).catch(() => false))) return null;
    const t = await $.fs.read(path);
    return typeof t === 'string' ? t : null;
  });
}

/** Read the name Claude Code lists for the session (#595). A failed read keeps the last one. No hook fires for a rename, so a name that changed here is newer than the title a hook carried, and that title is dropped (#1503). */
async function pollAppTitle($: Engine, r: Runtime): Promise<void> {
  const id = r.state.id;
  const name = await readAppTitle(async (argv) => {
    const res = await $.process.run(argv, { timeoutMs: 5000 });
    return { exitCode: res.exitCode, stdout: res.stdout };
  }, id);
  const before = r.appName?.id === id ? r.appName.name : null;
  if (!name || r.state.id !== id || before === name) return;
  if (before !== null) r.claudeName = null;
  r.appName = { id, name };
  r.state = { ...r.state, dirty: true };
}

async function pollGit($: Engine, r: Runtime): Promise<void> {
  try {
    if (r.polls++ % APP_TITLE_EVERY === 0) void pollAppTitle($, r); // not awaited: a slow `claude` must not hold up the git reads
    await movePlace($, r);
    const cwd = r.state.cwd;
    const run = async (argv: string[]) => {
      const res = await $.process.run(argv, { cwd, timeoutMs: 5000 });
      return { exitCode: res.exitCode, stdout: res.stdout };
    };
    const gs = await readGitState(run, cwd);
    const git = gs?.info ?? null;
    r.state = setGit(r.state, git);
    const id = r.state.id;
    let base = r.state.gitBase ?? (await loadBase($, id));
    // Tried even when readGit gave null: a repository with no commits yet fails that (no HEAD) but has files to list.
    const changes = await readChanges(run, cwd, base, gs ?? undefined);
    if (!changes) {
      if (!git) r.state = setFiles(r.state, NO_FILES, r.state.gitBase);
      return;
    }
    if (r.state.id !== id) return;
    if (changes.base !== base) await attempt(() => $.store.set(`base:${id}`, changes.base), undefined);
    base = changes.base;
    r.state = setFiles(r.state, changes.files, base);
  } catch (err) {
    record($, 'git', err);
  }
}

/** The starting commit saved by an earlier run of this session (a hot reload keeps the process, a restart does not). */
async function loadBase($: Engine, id: string): Promise<string | null> {
  try {
    const v = await $.store.get(`base:${id}`);
    return typeof v === 'string' && v ? v : null;
  } catch {
    return null;
  }
}

/** The store key prefix for a session a client was seen on, so a reload or a later start keeps it interactive (#408). */
const INTERACTIVE_KEY = 'interactive:';

async function wasInteractive($: Engine, id: string): Promise<boolean> {
  return (await attempt<unknown>(() => $.store.get(`${INTERACTIVE_KEY}${id}`), undefined)) === true;
}

async function loadName($: Engine, id: string): Promise<string | null> {
  try {
    const v = await $.store.get(`name:${id}`);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  } catch {
    return null;
  }
}

/** A /clear happened: the old id gets its final report, then reporting starts under the new id. */
async function switchSession($: Engine, r: Runtime, newId: string, now: number): Promise<void> {
  const oldId = r.state.id;
  const cleared = !r.state.ended || r.state.endReason === 'clear';
  for (const a of asks.values()) if (a.sessionId === oldId) a.done = true;
  if (!r.state.ended) {
    recorder.clear(MAIN_LOOP, nowMs(), takePodiumCommand('clear'));
    r.state = sessionEnd(r.state, 'clear', r.state.id, now);
    await r.transport.idle();
    await flushOnce($, r, now, true);
  }
  // What the old id recorded goes under the old id, then the new one starts over: it is recorded only if its own replies say so.
  recorder.close();
  await sendRecording($, now);
  recorder.begin(newId);
  r.transport.queue = [];
  let startedAt = now;
  try {
    startedAt = (await $.session.usage()).startedAt || now;
  } catch {
    // keep now
  }
  r.staleContext = r.state.context.tokens;
  r.windowReadAt = null;
  const effort = r.state.main.effort;
  r.state = addEvent(resetForNewId(r.state, newId, startedAt), 'start', null, `session.start · ${shortName(r.state.main.model)}${effort ? ` ${effort}` : ''}`, now);
  r.storedName = await loadName($, newId);
  r.clearedFrom = cleared ? oldId : null;
  messagesLineShown = false;
}

/**
 * The flush timer: notice a session id change, refresh usage and agents, post a report if due. `peersOnly` is the early
 * run a tool asks for (`kickFlush`): it makes the tools' calls and nothing else, so the report keeps its interval.
 */
async function flush($: Engine, peersOnly = false): Promise<void> {
  const r = rt;
  if (!r) return;
  if (peersOnly) return flushPeers($, r);
  if (r.flushing) return;
  r.flushing = true;
  let now: number | null = null;
  try {
    // Scheduling (heartbeat, backoff) runs on the engine's clock; hooks stamp events with Date.now().
    now = await engineNow($);
    let id: string | null = null;
    try {
      id = await $.session.id();
    } catch (err) {
      record($, 'session.id', err);
    }
    if (id && id !== r.state.id) await switchSession($, r, id, now);
    // A tool's call first: it waits seconds at most, and the outbox can hold 50 results after an outage (#414).
    await sendPeerCalls($, r, now);
    await sendOutbox($, r, now);
    if (r.state.ended) return;
    await readUsage($, r, now);
    await readSurfaces($, r);
    await readAgents($, r, now);
    if (opts.explainFailures) requestExplanations($, r);
    await flushOnce($, r, now, false);
    await sendRecording($, now);
  } catch (err) {
    record($, 'flush', err);
  } finally {
    r.flushing = false;
    // A tool queued a call after this flush made its calls: flush again soon rather than at the next tick.
    if (now !== null && !peerCallsHeld(r, now) && peerCalls.some((c) => !c.abandoned)) kickFlush(r);
  }
}

/**
 * A tool's early run: only the tools' calls, under its own guard, so it goes while a regular flush is still reading
 * usage or posting a slow report, which can take longer than the tool's wait. Both drain the same queue, one call at a
 * time each, and both hold back while the report backs off.
 */
async function flushPeers($: Engine, r: Runtime): Promise<void> {
  if (r.peerFlushing) return;
  r.peerFlushing = true;
  let now: number | null = null;
  try {
    now = await engineNow($);
    await sendPeerCalls($, r, now);
  } catch (err) {
    record($, 'flush', err);
  } finally {
    r.peerFlushing = false;
    if (now !== null && !peerCallsHeld(r, now) && peerCalls.some((c) => !c.abandoned)) kickFlush(r);
  }
}

/** The engine's time; Date.now() where the host has no clock noun. */
async function engineNow($: Engine): Promise<number> {
  try {
    return await $.clock.now();
  } catch {
    return nowMs();
  }
}

/** T5.2, off by default: one small-model explanation per new failure, from the redacted record only. */
function requestExplanations($: Engine, r: Runtime): void {
  for (const id of r.state.order) {
    const a = r.state.agents[id];
    // Keyed by the failure itself (its time), not just the agent: a retried agent that fails again is a new failure.
    const key = a?.failure ? `${r.state.id}:${id}:${a.failure.at}` : '';
    if (!a?.failure || a.failure.explanation || explained.has(key)) continue;
    explained.add(key);
    void explain($, r.state.id, id, explainPrompt(a.failure));
  }
}

async function explain($: Engine, sessionId: string, agentId: string, prompt: string): Promise<void> {
  try {
    const res = await $.model.complete({ model: EXPLAIN_MODEL, effort: 'low', prompt, maxTokens: 200, timeoutMs: 30_000 });
    if (!res.isAnswered || !rt || rt.state.id !== sessionId) return;
    rt.state = setExplanation(rt.state, agentId, res.text, res.usage, EXPLAIN_MODEL);
  } catch (err) {
    record($, 'model.complete', err);
  }
}

/** A random number in [0, 1): the platform's generator where the sandbox has one. */
function random(): number {
  return platformRandom((globalThis as { crypto?: RandomSource }).crypto);
}

/**
 * The machine's id, one for every load of the mod on it (#267). The file under the Claude config directory decides,
 * then the id this load's store already holds (so an install keeps its row, #967), then the shared `~/.podium` file
 * another reporter made; the winner is written to the shared file. Else a new one is made and shared. The file is read back after a write. Two loads
 * that start in the same instant can still each keep the id they wrote for that session (the last write is
 * the file's), and agree from their next session on. Where the file cannot be used, the store alone
 * keeps the id, as before.
 */
async function machineId($: Engine): Promise<string> {
  const home = (await readHome($)).home;
  const path = machineIdPath(await attempt(() => $.env.get('CLAUDE_CONFIG_DIR'), undefined), home);
  // The id every reporter on this machine shares (#856); the Claude file, then the store, stay as the way back to an id made before it.
  const sharedPath = sharedMachineIdPath(home);
  const readFile = async (p: string | null) => (p ? parseMachineIdFile(await attempt(async () => (await $.fs.read(p)) as string, null)) : null);
  const current = async () => (await readFile(path)) ?? (await readFile(sharedPath));
  const kept = await attempt(() => $.store.get(MACHINE_ID_KEY), undefined);
  // An id this install already made wins over the shared file (#967): the legacy file, then the store, then whatever another reporter shared.
  const legacyFile = await readFile(path);
  const fromFile = chooseMachineId({ legacyFile, shared: await readFile(sharedPath) });
  if (legacyFile || (fromFile && !isMachineId(kept))) {
    const id = fromFile!;
    // Keep this load's store in step, so the id survives the files being deleted.
    if (id !== kept) await attempt(() => $.store.set(MACHINE_ID_KEY, id), undefined);
    if (sharedPath && id !== (await readFile(sharedPath))) await attempt(() => $.fs.write(sharedPath, `${id}\n`), undefined);
    return id;
  }
  const id = isMachineId(kept) ? kept : newMachineId(random);
  if (id !== kept) await attempt(() => $.store.set(MACHINE_ID_KEY, id), undefined);
  if (!path && !sharedPath) return id;
  if (sharedPath) await attempt(() => $.fs.write(sharedPath, `${id}\n`), undefined);
  if (path) await attempt(() => $.fs.write(path, `${id}\n`), undefined);
  return (await current()) ?? id;
}

/** The days Claude Code keeps a session resumable: `cleanupPeriodDays` in its user settings, else 30. A Desktop or Cowork session has no expiry by default, and no expiry is 30 as well (#1113). */
async function readResumeWindow($: Engine): Promise<number> {
  const path = claudeSettingsPath(await attempt(() => $.env.get('CLAUDE_CONFIG_DIR'), undefined), (await readHome($)).home);
  return resumeWindowFromSettings(path ? await attempt(async () => (await $.fs.read(path)) as string, null) : null);
}

/**
 * The machine's short host name, pinned (#715). `hostname` follows the network on a Mac with no `HostName` set (a
 * DHCP or reverse-DNS answer such as `Mac`, or the stable `LocalHostName`), and can change on Linux with a DHCP
 * hostname or a recreated container, so one machine showed two names. The first name read is kept in the shared
 * `~/.podium/machine-name` (this file beside the id file is the fallback) and every later load reports it, as the OpenCode
 * reporter does too (#967). Where no file can be used, the live name is reported as before. Delete the file to take a new name.
 */
async function machineName($: Engine): Promise<string | null> {
  const home = (await readHome($)).home;
  const path = machineNamePath(await attempt(() => $.env.get('CLAUDE_CONFIG_DIR'), undefined), home);
  return pinnedMachineName(hostIO($), home, path, { ownFirst: true });
}

/** What the shared machine readers (`core/machineHost.ts`) use here: this engine's files and processes, a missing executable rejecting. */
function hostIO($: Engine): HostIO {
  return {
    read: async (p) => (await $.fs.read(p)) as string,
    write: (p, text) => $.fs.write(p, text) as Promise<void>,
    run: async (argv) => {
      const res = await $.process.run(argv, { timeoutMs: 2000 });
      return res.exitCode === 0 ? res.stdout : null;
    },
  };
}

/**
 * This machine's short host name and the random id the mod keeps for it in its own store (made on first
 * use). Read only when a userName is set: an unnamed reporter sends nothing that identifies the machine.
 */
async function readMachine($: Engine): Promise<MachineInfo | null> {
  if (!who.userName.trim()) return null;
  try {
    const id = await machineId($);
    // The host name and the OS at once: session.start waits on both, and each can take a process's timeout.
    const [host, os] = await Promise.all([machineName($), readOs($)]);
    return machineInfo(host, id, os);
  } catch (err) {
    record($, 'machine', err);
    return null;
  }
}

/**
 * The machine's OS and version (#414, SPEC 5.3 "The OS"): the first of `sw_vers` (macOS), `/etc/os-release` (Linux)
 * and `cmd /c ver` (Windows) that works. A missing executable rejects, so each is tried in turn. Null when none does.
 */
async function readOs($: Engine): Promise<string | null> {
  return readOsName(hostIO($));
}

async function attempt<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

// ---- responding: talking to the server (#206) -------------------------------------------------

function serverBase(): string {
  return trimTrailingSlashes(link?.serverUrl ?? '');
}

/** The shared answering client over this hook's own fetch (Esc aborts a hook's fetches, so each call brings its own) and clock. */
function responderFor($: Engine, afterSend?: () => Promise<void>): Responder {
  return new Responder(
    (url, init) => (link ? link.fetch(url, init) : Promise.reject(new Error(NO_CONFIG_PROBLEM.text))),
    responderConfig,
    { now: nowMs, sleep: (ms) => pause($, ms) },
    respondState,
    {
      onActed: (ids) => void attempt(() => $.store.set(ACTED_KEY, ids), undefined),
      afterSend,
      // The first time an ask lands (also when a wait announces it again), the terminal says it is open in Podium too.
      onAnnounce: (ask, status) => {
        const a = asks.get(ask.id);
        if (status === 200 && a && !a.announced) {
          a.announced = true;
          transcriptLine($, LINE_OPEN);
        }
      },
    },
  );
}

/** The server is read when a call is made, because it is settled after register. */
const responderConfig = {
  get serverUrl(): string {
    return serverBase();
  },
};

/** For queueing only: a call waiting for the flush timer needs no engine, and this one cannot make a call or wait. */
const queuer = (): Responder => new Responder(() => Promise.reject(new Error('queue only')), responderConfig, { now: nowMs, sleep: async () => false }, respondState);

/** One request to the server over the reporter's certificate connection; null when it could not be made (offline, or aborted by Esc). */
function podiumCall($: Engine, method: string, path: string, body?: unknown): Promise<{ status: number; text: string } | null> {
  return responderFor($).call(method, path, body);
}

/** A line in the transcript; the engine draws it as `podium-reporter: <text>`. */
function transcriptLine($: Engine, text: string): void {
  try {
    $.ui.log(text);
  } catch {
    // no transcript on this host
  }
}

/** A toast for the person. The toasts of one step are raised together, as one, once the step is over, a request first and then the weightiest (#1157). */
function toast($: Engine, text: string, rank: ToastRank, timeoutMs?: number): void {
  toastBatch.add(text, rank, timeoutMs, (t) => raiseToast($, t));
}

function raiseToast($: Engine, t: Toast): void {
  try {
    if (t.timeoutMs === undefined) $.ui.toast(t.text);
    else $.ui.toast(t.text, { timeoutMs: t.timeoutMs });
  } catch {
    // no toasts on this host
  }
}

function queueOut(item: OutItem): void {
  queuer().queue(item);
}

function queueResult(sessionId: string, deliveryId: string, result: DeliveryResult): void {
  queuer().queueResult(sessionId, deliveryId, result);
}

function queueClose(a: OpenAsk, outcome: 'terminal' | 'closed' | 'ended', extra: { answer?: string | null; planApproved?: boolean } = {}): void {
  queuer().queueClose(a.sessionId, a.ask.id, outcome, extra);
}

/**
 * The flush timer sends what the hooks queued. A failure keeps the rest for the next tick; a refusal drops the item.
 * A call a tool queued meanwhile goes between items, ahead of the rest (#414).
 */
function sendOutbox($: Engine, r: Runtime, now: number): Promise<void> {
  return responderFor($, () => sendPeerCalls($, r, now)).flush();
}

async function loadActed($: Engine): Promise<string[]> {
  const v = await attempt(() => $.store.get(ACTED_KEY), undefined);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/** Notes a delivery as acted on, here and in the store, so one handed over twice (a lost reply, a reload) acts once. */
function markActed($: Engine, id: string): boolean {
  return responderFor($).markActed(id);
}

/** Announces an ask (PUT). The first time it lands, the terminal says it is also open in Podium. */
async function announce($: Engine, a: OpenAsk): Promise<number> {
  return responderFor($).announce(a.sessionId, a.ask);
}

function openAsk(r: Runtime, ask: Ask, questions?: OpenAsk['questions']): OpenAsk {
  const a: OpenAsk = { ask, sessionId: r.state.id, questions, done: false, announced: false, approval: null, approvalWaiters: [], notTaken: false, answered: null, answeredAt: 0, listening: true };
  asks.set(ask.id, a);
  r.state = { ...r.state, dirty: true };
  return a;
}

function finish(a: OpenAsk): void {
  a.done = true;
  for (const w of a.approvalWaiters.splice(0)) w(null);
  asks.delete(a.ask.id);
  if (rt) rt.state = { ...rt.state, dirty: true };
}

/**
 * Waits on the server for the next answer to an ask that `wanted` takes, until one comes, the ask is done, or the server
 * stops taking answers. An answer of another kind is refused (or, for a plan, handed to `other`); one that `skip` names
 * is left alone for another wait on the same ask to act on.
 */
async function waitForAnswer($: Engine, a: OpenAsk, wanted: (d: Delivery) => boolean, other?: (d: Delivery) => void, skip?: (d: Delivery) => boolean): Promise<Delivery | null> {
  const d = await pollAnswer($, a, wanted, other, skip);
  if (!d && !a.done) {
    a.listening = false;
    if (rt) rt.state = { ...rt.state, dirty: true };
  }
  return d;
}

/**
 * Waits `ms` inside a hook that is waiting for an answer. A hook has a budget of its own time, and a `$.clock.sleep`
 * spends it, where a `$` call of any other kind in flight does not (HookBudget): a backoff slept through a long outage
 * got the PermissionRequest hook dropped, and the ask that came back answered nothing (#1564). So the wait is a process
 * that does nothing for that long, and the engine's clock only where none can be run. False when that sleep fails: the
 * hook's dispatch was aborted or let go, so the engine behind this wait is gone, and a loop that went round again would
 * never wait at all.
 */
async function pause($: Engine, ms: number): Promise<boolean> {
  const node = link?.node;
  if (node) {
    try {
      const run = await $.process.run([node, '-e', `setTimeout(() => {}, ${ms})`], { env: { NODE_OPTIONS: '' }, timeoutMs: ms + 10_000 });
      if (run.exitCode === 0) return true;
    } catch {
      // slept on the clock below
    }
  }
  try {
    await $.clock.sleep(ms);
    return true;
  } catch {
    return false;
  }
}

function pollAnswer($: Engine, a: OpenAsk, wanted: (d: Delivery) => boolean, other?: (d: Delivery) => void, skip?: (d: Delivery) => boolean): Promise<Delivery | null> {
  // `rt` is module state, so a wait from an older register would otherwise read a newer session's switches.
  const gen = generation;
  return responderFor($).wait(a.sessionId, a.ask, () => !a.done && gen === generation && !!rt?.transport.respond, wanted, { other, skip });
}

// ---- responding: the hooks' races --------------------------------------------------------------

type ToolResult = { result?: unknown; text?: string; isError?: boolean; deny?: string };
type Race = { res: ToolResult; d: null } | { res: null; d: Delivery };

/** Whichever comes first: the terminal's answer, or one from Podium. A Podium wait that ends empty leaves the terminal. */
function race(terminal: Promise<ToolResult>, podium: Promise<Delivery | null>): Promise<Race> {
  const t: Promise<Race> = terminal.then((res) => ({ res, d: null }));
  const p: Promise<Race> = podium.then((d) => (d ? { res: null, d } : t));
  return Promise.race([t, p]);
}

/** AskUserQuestion: the terminal's dialog (`next(e)`) against an answer from Podium. The first wins. */
async function questionRace($: Engine, r: Runtime, e: { tool_use_id: string; agentId?: string; questions?: unknown }, terminal: Promise<ToolResult>): Promise<ToolResult> {
  const input = e as unknown as Record<string, unknown>;
  const ask = questionAsk(e.tool_use_id, e.agentId ?? null, input, nowMs());
  if (!ask) return terminal;
  const raw = (Array.isArray(e.questions) ? e.questions : []) as OpenAsk['questions'];
  const a = openAsk(r, ask, raw);
  await announce($, a);
  const podium = waitForAnswer($, a, (d) => (d.kind === 'question' || d.kind === 'reply') && responding(rt, 'question'));
  const first = await race(terminal, podium);
  if (first.d) {
    const d = first.d;
    finish(a);
    queueResult(a.sessionId, d.id, 'took');
    transcriptLine($, answeredLine(d, nowMs()));
    recordDecision(e.agentId, e.tool_use_id, d, 'question', a.questions);
    const questions = e.questions;
    return d.kind === 'reply' ? { result: { questions, answers: {}, response: d.text ?? '' } } : { result: { questions, answers: answersMap(a.questions ?? [], d.answers ?? []) } };
  }
  const res = first.res as ToolResult;
  finish(a);
  // A rejection is Esc, an aborted turn, or the terminal's own "Chat about this": closed without an answer.
  if (res.isError || res.deny !== undefined) queueClose(a, 'closed');
  else queueClose(a, 'terminal', { answer: terminalAnswers(res) });
  return res;
}

/**
 * ExitPlanMode: one ask, two hooks. Feedback ("No, keep planning", or a message in its place) is answered here as
 * `{ deny }`; an approval is handed to the waiting PermissionRequest hook, and counts only once the call resolves as
 * approved, within APPROVAL_CONFIRM_MS.
 */
async function planRace($: Engine, r: Runtime, e: { tool_use_id: string; agentId?: string }, terminal: Promise<ToolResult>): Promise<ToolResult> {
  const a = openAsk(r, planAsk(e.tool_use_id, e.agentId ?? null, e as unknown as Record<string, unknown>, nowMs()));
  await announce($, a);
  const podium = waitForAnswer($, a, (d) => (d.kind === 'plan-feedback' || d.kind === 'reply') && responding(rt, 'plan-feedback'), (d) => takeApproval($, a, d));
  const first = await race(terminal, podium);
  if (first.d) {
    finish(a);
    queueResult(a.sessionId, first.d.id, 'took');
    transcriptLine($, answeredLine(first.d, nowMs()));
    recordDecision(e.agentId, e.tool_use_id, first.d, 'plan');
    return planFeedback(first.d);
  }
  const res = first.res as ToolResult;
  const approved = !res.isError && res.deny === undefined;
  const approval = a.notTaken ? null : a.approval;
  finish(a);
  if (approval && approved) {
    queueResult(a.sessionId, approval.id, 'took');
    // Only now, once Claude Code took it: the terminal never reads "Approved from Podium" for one that didn't.
    transcriptLine($, answeredLine(approval, nowMs()));
    recordDecision(e.agentId, e.tool_use_id, approval, 'plan');
  } else {
    if (approval) queueResult(a.sessionId, approval.id, 'closed');
    if (approved) queueClose(a, 'terminal', { planApproved: true });
    else if (planRejection(res.text) === 'feedback') queueClose(a, 'terminal', { answer: 'No, keep planning' });
    else queueClose(a, 'closed');
  }
  return res;
}

/** A plan's approval, from either wait on its ask: handed to the PermissionRequest hook, and checked that it took. */
function takeApproval($: Engine, a: OpenAsk, d: Delivery): void {
  if (d.kind !== 'plan-approve' || !responding(rt, 'plan-approve') || a.approval) {
    queueResult(a.sessionId, d.id, 'refused');
    return;
  }
  a.approval = d;
  for (const w of a.approvalWaiters.splice(0)) w(d);
  void confirmApproval($, a, d);
}

/**
 * The PermissionRequest hook's wait for a plan's approval. It polls the server itself, so a held request is in flight
 * the whole time: that stops the hook's 10-second budget (HookBudget), where waiting on a promise alone would not, and
 * an approval sent long after the dialog opened still finds the hook. An approval the tool.call hook's wait got first
 * arrives through `approvalOf`; feedback and replies are left to that wait.
 */
async function approvalFromPodium($: Engine, a: OpenAsk): Promise<Delivery | null> {
  const fromServer = waitForAnswer(
    $,
    a,
    (d) => d.kind === 'plan-approve',
    undefined,
    (d) => d.kind === 'plan-feedback' || d.kind === 'reply',
  ).then((d) => {
    if (d) takeApproval($, a, d);
    return a.approval;
  });
  return Promise.race([approvalOf(a), fromServer]);
}

/** An approval that the plan's tool call has not resolved as approved within the confirm window did not take. */
async function confirmApproval($: Engine, a: OpenAsk, d: Delivery): Promise<void> {
  await attempt(() => $.clock.sleep(APPROVAL_CONFIRM_MS), undefined);
  if (a.done) return;
  a.notTaken = true;
  queueResult(a.sessionId, d.id, 'not-taken');
}

/** The plan ask of a loop, for its PermissionRequest hook. */
function planAskOf(agentId: string | undefined): OpenAsk | undefined {
  return [...asks.values()].reverse().find((a) => !a.done && a.ask.kind === 'plan' && a.ask.agentId === (agentId ?? null));
}

/** Waits for the approval of a plan ask, or null once the ask is done. */
function approvalOf(a: OpenAsk): Promise<Delivery | null> {
  if (a.approval) return Promise.resolve(a.approval);
  if (a.done) return Promise.resolve(null);
  return new Promise((resolve) => a.approvalWaiters.push(resolve));
}

function loopKey(agentId: string | null | undefined): string {
  return agentId ?? '@main';
}

function withSortedKeys(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * A tool's arguments as one string to compare, whatever order the keys came in: a call and its PermissionRequest list
 * them differently (Edit carries `replace_all` first in the call and last in the request, #1044).
 */
function inputKey(input: unknown): string {
  try {
    return JSON.stringify(input ?? null, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? withSortedKeys(v as Record<string, unknown>) : v));
  } catch {
    return '';
  }
}

/** Any PermissionRequest shows the hooks run here: the hooks are no longer taken as missing. */
function permissionSeen(r: Runtime, id: string | null): void {
  lastPermissionAt = nowMs();
  if (id) {
    checks.get(id)?.cancel();
    checks.delete(id);
    endedChecks.delete(id);
  }
  if (permissionHooks !== true) {
    permissionHooks = true;
    r.state = { ...r.state, dirty: true };
  }
}

/** A prompt on the card, once: the PermissionRequest hook and the tool.check fallback (#742) may both report the same one. */
function recordPermission(r: Runtime, tool: string, input: unknown, agentId?: string): void {
  const next = permissionRequest(r.state, tool, input, nowMs(), agentId);
  if (r.state.waitReason === 'permission' && r.state.waitNote === next.waitNote) return;
  r.state = next;
}

/**
 * A turn ended and no classic hook has run at all: a login that skips them (#742), so a prompt cannot be answered
 * from Podium, said now and not only after the first prompt.
 */
function startHooksCheck($: Engine): void {
  checks.get(HOOKS_CHECK)?.cancel();
  try {
    checks.set(
      HOOKS_CHECK,
      $.clock.after(PERMISSION_CHECK_MS, () => {
        checks.delete(HOOKS_CHECK);
        if (classicSeen || permissionHooks !== null || !rt) return;
        permissionHooks = false;
        rt.state = { ...rt.state, dirty: true };
      }),
    );
  } catch {
    // no clock: leave it unknown
  }
}

/**
 * tool.check said a prompt is about to show: if no PermissionRequest follows, the hooks don't run here (SPEC 5.3), and
 * the prompt is put on the card from what tool.check saw (#742). Only on a login whose classic hooks never ran: where
 * they run, every prompt fires a PermissionRequest, so an `ask` with none is a call auto mode let through, and no
 * prompt is open (#1351).
 */
function startPermissionCheck($: Engine, id: string, tool: string, input: unknown, agentId?: string): void {
  const startedAt = nowMs();
  checks.get(id)?.cancel();
  try {
    const h = $.clock.after(PERMISSION_CHECK_MS, () => {
      checks.delete(id);
      if (lastPermissionAt >= startedAt || classicSeen || !rt) return;
      permissionHooks = false;
      rt.state = { ...rt.state, dirty: true };
      // The loop that asked is named, so its own calls end the wait and a subagent's prompt is not held as the main loop's (#1351).
      if (!endedChecks.delete(id)) recordPermission(rt, tool, input, agentId);
    });
    checks.set(id, h);
  } catch {
    // no clock: leave it unknown
  }
}

/**
 * A tool's permission prompt: announced under the tool call it pairs with, and answered from Podium if an answer comes
 * while it is up. The engine does not end this hook when the terminal answers first; the tool call ending does
 * (`settleToolAsk`).
 */
async function permissionAsk($: Engine, r: Runtime, e: { tool_name: string; tool_input: unknown; agent_id?: string }): Promise<{ decision: { behavior: 'allow' } | { behavior: 'deny'; message: string } } | null> {
  const call = lastCalls.get(loopKey(e.agent_id));
  if (!call || call.tool !== e.tool_name || call.input !== inputKey(e.tool_input) || asks.has(call.id)) return null;
  const a = openAsk(r, toolAsk(call.id, e.agent_id ?? null, e.tool_name, e.tool_input, nowMs()));
  await announce($, a);
  const d = await waitForAnswer($, a, (x) => (x.kind === 'allow-once' ? !a.ask.tool?.cut : x.kind === 'deny' || x.kind === 'reply') && responding(rt, 'permission'));
  if (!d || a.done) return null;
  a.answered = d;
  a.answeredAt = nowMs();
  transcriptLine($, answeredLine(d, a.answeredAt));
  return toolDecision(d.kind === 'reply' ? { ...d, kind: 'deny' } : d);
}

/**
 * The tool call of a permission ask ended: what happened is read from how it ended, since nothing else says (SPEC 5.3).
 * An answer from Podium that matches what happened took; otherwise the terminal answered first.
 */
function settleToolAsk(id: string, res: ToolResult | undefined): { podium: boolean; denied: boolean | null } {
  const a = asks.get(id);
  if (!a || a.ask.kind !== 'permission') return { podium: false, denied: null };
  const d = a.answered;
  const sent = d && d.kind !== 'allow-once' ? (toolDecision(d.kind === 'reply' ? { ...d, kind: 'deny' } : d).decision as { message?: string }).message : undefined;
  const denied = toolDenied(res, sent);
  finish(a);
  if (d && (d.kind === 'allow-once') === !denied) {
    queueResult(a.sessionId, d.id, 'took');
    // Only now, once the call ended the way the decision said: a decision the terminal beat is not recorded as Podium's.
    recordDecision(a.ask.agentId, id, d, 'permission', undefined, a.answeredAt);
    return { podium: true, denied };
  }
  if (d) queueResult(a.sessionId, d.id, 'closed');
  queueClose(a, 'terminal', { answer: denied ? 'denied' : 'allowed' });
  return { podium: false, denied };
}

// ---- file diff on request (#319) ----------------------------------------------------------------

/** The diffs the reply lists, each read and answered once. With the option off nothing is read and the list is ignored. */
function handleDiffs($: Engine, r: Runtime): void {
  const list = r.transport.diffs;
  r.transport.diffs = [];
  if (!opts.fileDiff) return;
  for (const req of list) {
    if (diffsDone.includes(req.id)) continue;
    diffsDone.push(req.id);
    if (diffsDone.length > DIFFS_KEPT) diffsDone.splice(0, diffsDone.length - DIFFS_KEPT);
    void answerDiff($, r, r.state.id, req);
  }
}

async function answerDiff($: Engine, r: Runtime, sid: string, req: { id: string; path: string }): Promise<void> {
  try {
    const cwd = r.state.cwd;
    const run = async (argv: string[]) => {
      const res = await $.process.run(argv, { cwd, timeoutMs: 15_000 });
      return { exitCode: res.exitCode, stdout: res.stdout };
    };
    const reply = await readFileDiff(run, cwd, r.state.gitBase, req.path, r.state.files);
    if (r.state.id !== sid) return; // the session was cleared while git ran
    await podiumCall($, 'PUT', `${sessionPath(sid)}/diffs/${encodeURIComponent(req.id)}`, reply);
  } catch (err) {
    record($, 'file-diff', err);
  }
}

// ---- responding: messages and commands ---------------------------------------------------------

/** Messages and commands from the reply to a report: each acted on once, within the session's own level. */
function handleDeliveries($: Engine, r: Runtime): void {
  const list = r.transport.deliveries;
  r.transport.deliveries = [];
  for (const d of list) {
    if (!markActed($, d.id)) continue;
    const sid = r.state.id;
    const running = r.state.status === 'running';
    if (d.kind === 'message' && typeof d.text === 'string' && d.text.trim() && responding(r, 'message')) {
      if (running) queueResult(sid, d.id, 'queued');
      void submitMessage($, sid, d);
    } else if (d.kind === 'command' && (d.command === 'clear' || d.command === 'compact') && responding(r, 'command')) {
      if (running) queueResult(sid, d.id, 'queued');
      void runCommand($, sid, d, d.command);
    } else queueResult(sid, d.id, 'refused');
  }
}

/** Messages from Podium this mod submitted, as submitted and as sent, not yet seen back as a turn's text (#353, #1251). */
const sentFromPodium: { framed: string; text: string }[] = [];

/** A message from Podium starts a turn of its own once the session is idle, under the plugin's name (not as the person). */
async function submitMessage($: Engine, sid: string, d: Delivery): Promise<void> {
  const text = d.text ?? '';
  // The sender, the text quoted and closed, and where to answer, the same frame in every harness (#1251, #1034). From a server that does not say where the message was written, the text as it was.
  const framed = podiumPrompt(d) ?? withChatHint(text, d);
  // Remembered for the recording: the engine frames this prompt again, and the turn that follows is recorded as the text sent (#353). The recording keeps the bare text.
  sentFromPodium.push({ framed, text });
  if (sentFromPodium.length > 20) sentFromPodium.shift();
  try {
    await $.prompt.submit({ text: framed });
    transcriptLine($, answeredLine(d, nowMs()));
    queueResult(sid, d.id, 'took');
  } catch (err) {
    record($, 'prompt.submit', err);
    queueResult(sid, d.id, 'refused');
  }
}

/** /clear or /compact, as if the person typed it, once the session is idle. Never any other command. */
async function runCommand($: Engine, sid: string, d: Delivery, command: 'clear' | 'compact'): Promise<void> {
  // While it runs, the first mark of its kind in a recording is Podium's, with the sender (#353). It ends with the command, so a
  // person's own /clear or /compact afterwards is never marked as Podium's.
  const mine = { command, by: d.by };
  ranFromPodium = mine;
  try {
    await $.command.run({ command });
    transcriptLine($, answeredLine(d, nowMs()));
    queueResult(sid, d.id, 'took');
  } catch (err) {
    record($, 'command.run', err);
    queueResult(sid, d.id, 'refused');
  } finally {
    if (ranFromPodium === mine) ranFromPodium = null;
  }
}

/** "messages from Podium are on." once, the first time the session is idle with messages allowed; again after it stopped, or after a /clear (a new, empty transcript). */
function messagesLine($: Engine, r: Runtime): void {
  const on = responding(r, 'message');
  if (!on) {
    messagesLineShown = false;
    return;
  }
  if (messagesLineShown || !r.state.mainIdle) return;
  messagesLineShown = true;
  transcriptLine($, LINE_MESSAGES_ON);
}

// ---- orchestrator messaging: the reply (#414) ------------------------------------------------------------------

/** What became of a peer delivery: through the peer route, never responding's, from the same queue of 50. */
function queuePeerResult(sessionId: string, deliveryId: string, result: PeerResult): void {
  queueOut({ path: peerPath(sessionId, `/deliveries/${encodeURIComponent(deliveryId)}/result`), body: { result, at: nowMs() } });
}

/**
 * An Admin read, paused, resumed or removed the messages of one of this person's Podium conversations (#1034): a toast and a transcript line, each once.
 * For the person only. It is not a prompt, a turn, a tool's answer or system text, so the model never reads it, and it does not depend on the messaging
 * option: the person is told whether or not their agents take part in messaging.
 */
function handleAdminNotices($: Engine, r: Runtime): void {
  const list = r.transport.adminNotices;
  r.transport.adminNotices = [];
  for (const n of adminNoticesSeen.fresh(list)) {
    toast($, adminNoticeToast(n), rankOfSeverity(n.severity), ADMIN_NOTICE_TOAST_MS);
    transcriptLine($, adminNoticeLine(n));
  }
}

/** The reply's messaging fields. Unless the mod takes part, nothing in them is taken, whatever the reply says. */
function handlePeers($: Engine, r: Runtime): void {
  const deliveries = r.transport.peerDeliveries;
  const requests = r.transport.peerRequests;
  r.transport.peerDeliveries = [];
  r.transport.peerRequests = null;
  if (!peersOn(r)) return;
  if (!peerToolsRegistered) {
    peerToolsRegistered = true;
    void registerPeerTools($);
  }
  for (const d of deliveries) peerDelivery($, r, d);
  if (requests) showRequests($, requests);
}

/**
 * The brain's tools (#1401, SPEC 13.1 and 13.7): offered only while the machine's `brain` option is not `off`, and registered once, after the session has reported once (`transport.sent`, as OpenCode's `offersBrain` does). A harness cannot take a tool back,
 * so one that stays after the option or the console turns the brain off is refused by the server in words the model reads. With the option off at the start they are never registered.
 */
function handleBrain($: Engine, r: Runtime): void {
  if (!brainOn(r) || r.transport.sent === 0) return;
  if (!brainToolsRegistered) {
    brainToolsRegistered = true;
    brainRegistering = (async () => {
      try {
        for (const def of brainToolDefinitions()) await $.tool.register(def);
      } catch (err) {
        brainToolsRegistered = false;
        record($, 'tool.register', err);
      }
    })();
  }
  // `podium_brain_sync` is Claude Code's alone (OpenCode has no memory files) and is offered only in `sync` mode (SPEC 13.7). It is registered in a step and with a flag of its own, so a failure of it is tried again alone and never registers the others a second time.
  if (opts.brain === 'sync' && !syncToolRegistered) {
    syncToolRegistered = true;
    const first = brainRegistering;
    void (async () => {
      try {
        await first; // after the others, so the tools are listed in the same order
        await $.tool.register(syncToolDefinition());
      } catch (err) {
        syncToolRegistered = false;
        record($, 'tool.register', err);
      }
    })();
  }
}

/** Whether the brain's tools may run now: the machine's option is on and the session is live. The server judges the rest (the console's switch, the Admin flag, the person). */
function brainOn(r: Runtime | null): r is Runtime {
  return !!r && opts.brain !== 'off' && !r.state.ended;
}

/** One brain tool's call: what each does is `core/brainTools.ts`; here it is the hook's own (who called, whether the brain is on, the call by the flush timer). */
async function brainTool($: Engine, name: BrainToolName, e: { agentId?: unknown }): Promise<string> {
  const r = rt;
  const io = brainOn(r) ? { sessionId: r.state.id, call: (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => peerCall($, method, path, body) } : null;
  // In `memory` mode a call that cannot reach Podium is answered from the offline copy, and a save waits in the outbox (#1432, SPEC 13.12).
  const offline = r?.offline?.for(r.state.id, r.callOn) ?? null;
  let saved = false;
  const base = io && offline ? { ...io, call: offline.call } : io;
  // A save that the server took (its reply is the raw one: this is beneath the tool's own handling) is written to its file by a sync, when this session's folder syncs (#1409, SPEC 13.5).
  const watched = base && name === 'podium_brain_save' ? { ...base, call: async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown) => {
    const out = await base.call(method, path, body);
    if (tookSave(method, path, out)) saved = true;
    return out;
  } } : base;
  const answer = await runBrainTool(name, e, {
    subagent: fromSubagent(e),
    io: watched,
    off: (prefix) => `${prefix} The brain is off on this machine (the reporter's brain option), or the session has not reported yet.`,
  });
  if (saved) syncSession?.afterSave();
  return answer;
}

/** `podium_brain_sync` (#1409): a sync now, by the session's `SyncSession`. */
async function syncTool(e: { agentId?: unknown }): Promise<string> {
  return syncSession ? syncSession.tool(fromSubagent(e)) : 'Not done. The session has not started.';
}

/** One message or notice, acted on once (responding's dedupe). A message only ever becomes a framed prompt. */
function peerDelivery($: Engine, r: Runtime, d: PeerDelivery): void {
  if (!markActed($, d.id)) return;
  const sid = r.state.id;
  if (d.kind === 'notice') {
    // Podium's own sentence: a log line. The answer to an access request is also a turn, as the tool promised.
    transcriptLine($, oneLine(d.text, 1000));
    queuePeerResult(sid, d.id, 'took');
    if (isAccessAnswer(d.text)) void submitNotice($, noticePrompt(d.text), 'peers.notice');
    // A direct message this orchestrator was in has ended (#1283): the agent is told in Podium's own words, so it neither continues it nor opens a new one.
    if (isEndedNotice(d.text)) void submitNotice($, endedNoticePrompt(d.text), 'peers.ended');
    return;
  }
  // In the middle of a turn only while the main loop works: an idle main loop with a subagent running is at its prompt (#1252).
  const text = peerPrompt(d, r.state.status === 'running' && !r.state.mainIdle);
  if (!text) {
    queuePeerResult(sid, d.id, 'refused');
    return;
  }
  const midTurn = r.state.status === 'running' && !r.state.mainIdle;
  if (r.state.status === 'running') queuePeerResult(sid, d.id, 'queued');
  // Mid-turn the host would queue a prompt behind the whole turn, so the text waits for the next tool result instead (#1264).
  if (midTurn) {
    peerHeld.hold({ sid, id: d.id, text, from: d.from });
    return;
  }
  void submitPeerMessage($, sid, d, text);
}

/** The main loop's tool result is the boundary: what is held rides on it as context, so the agent reads it before its next step (#1264). */
function readAtToolBoundary($: Engine, sid: string, agentId: string | undefined, already: string[] | undefined): string[] | undefined {
  // A subagent's tool result is not the orchestrator's: only the main loop takes the message.
  if (agentId || !peerHeld.size()) return undefined;
  const { mine, stale } = forSession(peerHeld.take(), sid);
  // One held for a session that has ended is never shown to this one (the session was cleared or restarted before its turn ended).
  for (const m of stale) queuePeerResult(m.sid, m.id, 'refused');
  for (const m of mine) {
    if (m.from) transcriptLine($, deliveredLine(m.from));
    queuePeerResult(sid, m.id, 'took');
  }
  return mine.length ? withHeldContext(already, mine) : undefined;
}

/** A tool result's answer with what is held added as context (#1264): the same answer when nothing is held, or the call is a subagent's. */
function readHeld($: Engine, e: { agent_id?: string }, out: { additionalContext?: string[] }) {
  const sid = rt?.state.id;
  const context = sid ? readAtToolBoundary($, sid, e.agent_id, out.additionalContext) : undefined;
  return context ? { ...out, additionalContext: context } : out;
}

/** A main-loop turn that ended before any tool result: what is held becomes the prompt it would have been, so no message is lost (#1264). */
function submitHeldAtStop($: Engine, sid: string): void {
  const { mine, stale } = forSession(peerHeld.take(), sid);
  for (const m of stale) queuePeerResult(m.sid, m.id, 'refused');
  for (const m of mine) {
    void submitPeerMessage($, sid, { id: m.id, kind: 'message', at: nowMs(), from: m.from, text: '' }, m.text);
  }
}

/** Another orchestrator's message: a turn of its own once the session is idle, under the plugin's name and Podium's frame. Never `asUser`. */
async function submitPeerMessage($: Engine, sid: string, d: PeerDelivery, text: string): Promise<void> {
  try {
    // The resolved value is the record that it entered: the mod's own prompt.submit hook never sees its own call.
    const res = await $.prompt.submit({ text });
    if (!res || (res as { drop?: unknown }).drop !== undefined) throw new Error('the message did not enter');
    if (d.from) transcriptLine($, deliveredLine(d.from));
    queuePeerResult(sid, d.id, 'took');
  } catch (err) {
    record($, 'peers.submit', err);
    queuePeerResult(sid, d.id, 'refused');
  }
}

/** A notice that is also a turn, in Podium's own words: the answer to this orchestrator's access request, or a direct message of its that ended. `prompt` is the finished, framed text. */
async function submitNotice($: Engine, prompt: string, where: string): Promise<void> {
  try {
    await $.prompt.submit({ text: prompt });
  } catch (err) {
    record($, where, err);
  }
}

/** The owner's open requests: each new one is a toast and a log line with its short id (the toast alone shows a message's text). */
function showRequests($: Engine, list: PeerRequest[]): void {
  for (const q of peerRequests.take(list)) {
    const s = shortId(q.id);
    toast($, requestToast(q, s), TOAST_RANK.request, REQUEST_TOAST_MS);
    transcriptLine($, requestLine(q, s));
  }
}

/** The four tools, once the reply first says this session takes part (SPEC 5.3): never offered while it does not. */
async function registerPeerTools($: Engine): Promise<void> {
  try {
    for (const def of peerToolDefinitions()) await $.tool.register(def);
  } catch (err) {
    peerToolsRegistered = false;
    record($, 'tool.register', err);
  }
}

// ---- orchestrator messaging: the tools (#414) ------------------------------------------------------------------

/** Whether the report's backoff holds the tools' calls back: Podium did not answer the last report, and its retry is not due. */
function peerCallsHeld(r: Runtime, now: number): boolean {
  return r.transport.online === false && now < r.transport.nextAttemptAt;
}

/**
 * Has the flush timer run soon for a call a tool queued, not at its next tick, which a long `flushIntervalMs` puts past
 * the tool's wait. The call is still made by a timer, through the flush, with the report's credential and backoff, and
 * never from inside the hook. One kick waits at a time, and its run (`flushPeers`) goes even while a regular flush is
 * running, since that one can spend seconds on usage and a slow report.
 */
function kickFlush(r: Runtime): void {
  if (r.kick) return;
  try {
    r.kick = r.flushSoon(() => {
      r.kick = null;
    });
  } catch {
    // no clock: the next tick makes the call
    r.kick = null;
  }
}

/** The flush timer makes the calls the tools wait on, with the report's credential, held back while the report backs off. */
async function sendPeerCalls($: Engine, r: Runtime, now: number): Promise<void> {
  if (peerCallsHeld(r, now)) return;
  while (peerCalls.length) {
    const call = peerCalls.shift()!;
    if (call.abandoned) continue;
    call.sent = true;
    call.resolve(await podiumCall($, call.method, call.path, call.body));
  }
}

/**
 * Queues a call for the flush timer and waits for its answer, at most `waitMs` (PEER_CALL_WAIT_MS unless the caller has a deadline of its own, as the brain's load and search do, #1430). One the timer never started
 * is taken back (nothing left the machine); one it started and that has not come back is `unanswered`.
 */
async function peerCall($: Engine, method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, waitMs = PEER_CALL_WAIT_MS): Promise<PeerCallOutcome> {
  let resolve: PeerCall['resolve'] = () => {};
  const answered = new Promise<{ status: number; text: string } | null>((res) => (resolve = res));
  const call: PeerCall = { method, path, body, sent: false, abandoned: false, resolve };
  peerCalls.push(call);
  if (rt) kickFlush(rt);
  const timedOut = $.clock.sleep(waitMs).then(
    () => 'timeout' as const,
    () => 'timeout' as const,
  );
  const out = await Promise.race([answered, timedOut]);
  if (out === 'timeout') {
    call.abandoned = true;
    peerCalls = peerCalls.filter((c) => c !== call);
    return call.sent ? 'unanswered' : 'unreachable';
  }
  return out ?? 'unreachable';
}

/** The person the tools name: the reporter's user name. */
function ownerName(): string {
  return who.userName.trim() || 'your person';
}

/** The mod's refusal when it does not take part now. */
function notTakingPart(prefix: string): string {
  const why = rt ? messagingOffReason(messagingFacts(rt)) : null;
  return refusalAnswer(prefix, `orchestrator messaging is off for this session${why ? ` because ${why}` : ' in Podium right now'}`);
}

/** A tool call that carries an `agentId` comes from a subagent (or one of the engine's own forks): refused, whoever it is. */
function fromSubagent(e: { agentId?: unknown }): boolean {
  return e.agentId !== undefined && e.agentId !== null;
}

/** One messaging tool's call: what each does is `core/peerTools.ts`; here it is the hook's own (who called, whether the session takes part, the call by the flush timer). */
async function peerTool($: Engine, name: PeerToolName, e: { agentId?: unknown }): Promise<string> {
  const r = rt;
  const io = peersOn(r) ? { sessionId: r.state.id, owner: ownerName(), machine: r.machine?.name ?? null, call: (method: 'GET' | 'POST', path: string, body?: unknown) => peerCall($, method, path, body) } : null;
  return runPeerTool(name, e, { subagent: fromSubagent(e), io, off: notTakingPart });
}

// ---- orchestrator messaging: answering a request in the terminal (#414) ----------------------------------------

/** `/podium allow|decline|deliver <id>`: answered through the server's route, and the answer names the id. */
function answerRequest($: Engine, answer: 'allow' | 'decline' | 'deliver', arg: string): Promise<string> {
  const r = rt;
  const io = peersOn(r) ? { sessionId: r.state.id, post: (path: string, body: unknown) => podiumCall($, 'POST', path, body) } : null;
  return peerRequests.answer(answer, arg, 'toast and log line', io);
}

/**
 * The identity this session reports as (#226): the one it already holds (a reload re-runs register with the
 * options as they are now, which may be someone else's), else this terminal's PODIUM_USER, else the shared
 * options. Held for the rest of the session once it has a name.
 */
async function takeIdentity($: Engine): Promise<Identity> {
  nameSource = '';
  nameIsSetting = false;
  let held: Identity | undefined;
  let readable = true;
  try {
    held = (await $.state.get(IDENTITY)).value ?? undefined;
  } catch (err) {
    readable = false;
    record($, 'identity', err);
  }
  const env = { user: await attempt(() => $.env.get('PODIUM_USER'), undefined) };
  const picked = pickIdentity({ held, env, options: { userName: opts.userName } });
  if (picked.userName.trim()) {
    if (held && worthHolding(held)) nameSource = 'the identity this session already holds';
    else {
      nameSource = (env.user ?? '').trim() ? 'PODIUM_USER' : 'the userName option';
      nameIsSetting = true;
    }
  }
  // When the held identity could not be read, do not overwrite what may be there.
  if (readable && worthHolding(picked) && (!held || held.userName !== picked.userName)) {
    await attempt(() => $.state.set(IDENTITY, picked), undefined);
  }
  return picked;
}

/** session.start (also after a hot reload): build the state, register /podium and the plan tool, start timers. */
async function start($: Engine, e: { cwd: string; surface: string | null }): Promise<void> {
  for (const t of rt?.timers ?? []) t.cancel();
  rt?.kick?.cancel();
  const now = nowMs();
  const id = await attempt(() => $.session.id(), `unknown-${now}`);
  who = await takeIdentity($);
  const model = await attempt<string | null>(() => $.session.model(), null);
  const root = await attempt(() => $.session.root(), e.cwd);
  const repo = await attempt(() => $.session.repo(), null);
  const version = await attempt(() => $.session.version(), null);
  const usage = await attempt(() => $.session.usage(), null);
  const projectRoot = repo?.root ?? root ?? e.cwd;
  const same = !!rt && rt.state.id === id;
  // A /clear that reaches here as a start under the new id: the host still answers with the old session's figure (#1014).
  const hold = { staleContext: same && rt ? rt.staleContext : (rt?.state.context.tokens ?? null) };
  let state = same && rt ? rt.state : newSession({ id, cwd: e.cwd, startedAt: usage?.startedAt || now, model });
  state = setIdentity(state, { cwd: e.cwd, projectRoot, repoName: repo?.name ?? repoFromRemote(repo?.remote) ?? lastSegment(projectRoot), originRepo: originFromRemote(repo?.remote), model });
  if (usage) state = measure(state, { context: freshContext(hold, usage.context), cost: usage.cost ?? null, rateLimits: usage.rateLimits, startedAt: usage.startedAt });
  if (!same) state = addEvent(state, 'start', null, `session.start · ${shortName(model)}`, now, { surface: e.surface });
  if (recorder.sessionId !== id) recorder.begin(id);
  // A /clear starts the session again under a new id; the helper goes on (#584). A file saved since this one was read is not taken up.
  // A name the identity now holds that the file is not for ends that link, so the check runs again below.
  // A stand-in for an unusable file (no headers) is dropped on every start so a file fixed since is found.
  if (link && (!link.headers || (who.userName.trim() && who.userName.trim() !== link.user))) {
    link.stop();
    link = null;
    linkContext = { name: null, problem: null };
  }
  if (!link) {
    // Two overlapping starts wait for one helper, not one each.
    linking ??= (async () => {
      // A reload starts over, so the file a context chose at the start is read back from $.state and kept: a later `use` is for the next session (#606).
      const held = (await attempt(async () => (await $.state.get(CHOSEN_CONFIG)).value, null)) ?? null;
      const found = await findLinkConfig($ as never, undefined, held).catch(() => null);
      if (found?.found?.context && found.found.path !== held?.path) await attempt(() => $.state.set(CHOSEN_CONFIG, { path: found.found!.path, context: found.found!.context! }), undefined);
      if (found?.problem) record($, 'tls', new Error(found.problem.text));
      if (found?.contextProblem) record($, 'tls', new Error(found.contextProblem.text));
      linkContext = { name: found?.found?.context ?? null, problem: found?.contextProblem?.text ?? null };
      if (found) linkHome = { home: found.env.home, from: found.env.homeFrom, note: found.homeNote };
      if (found?.problem) link = unusableLink(found.env.config ?? '', '', found.problem);
      else if (found?.found) link = await startLink($ as never, found.found, found.env, { sessionName: who.userName.trim(), nameSource, nameIsSetting, now: nowMs, log: (line) => void remember('tls', line) });
      // No config file: nothing goes out over plain HTTP any more (#683), and the link says why.
      else link = unusableLink(found?.env.config ?? '', '', NO_CONFIG_PROBLEM);
    })().finally(() => {
      linking = null;
    });
    await linking;
  }
  if (link?.headers && !who.userName.trim() && link.problem()?.code !== 'NAME_MISMATCH') who = { ...who, userName: link.user };
  const fetch: FetchLike = (url, init) => (link ? link.fetch(url, init) : Promise.reject(new Error(NO_CONFIG_PROBLEM.text)));
  // Looked up once per load: the folder does not move, and a reload starts over.
  const build = rt ? rt.build : await findBuild($);
  const nightly = rt ? rt.nightly : build ? await findNightly($) : null;
  const transport =
    rt?.transport ??
    new Transport(fetch, { serverUrl: link?.serverUrl ?? '', heartbeatMs: opts.heartbeatMs, version: VERSION, build, nightly }, (line) => remember('transport', line));
  const offlineDir = sharedPodiumDir((await readHome($)).home);
  rt = {
    state,
    transport,
    build,
    nightly,
    resumeWindowDays: await readResumeWindow($),
    timers: [],
    flushSoon: (first) =>
      $.clock.after(PEER_KICK_MS, () => {
        first();
        void flush($, true);
      }),
    offline: offlineDir ? new OfflineSessions({ fs: hostOfflineFs(hostIO($)), dir: offlineDir, now: nowMs, mode: () => opts.brain, user: () => who.userName.trim(), server: () => serverBase(), tell: tellPersonOfConflict }) : null,
    downUntil: 0,
    callOn: async (method, path, body, waitMs) => {
      // Memory mode's own calls (the load and a prompt's search) are not tried again for a while after Podium was not reached: the offline copy answers at once, and a hung server costs one deadline and not one a prompt.
      const own = /\/brain\/(load|search)$/.test(path);
      if (own && rt && rt.downUntil > (await engineNow($))) return 'unreachable';
      const out = await peerCall($, method, path, body, waitMs);
      if (own && rt) rt.downUntil = out === 'unreachable' || out === 'unanswered' || connectFailed(out) ? (await engineNow($)) + UNREACHABLE_MS : 0;
      return out;
    },
    engine: {
      now: () => engineNow($),
      sleep: (ms) => $.clock.sleep(ms),
      call: (method, path, body, waitMs) => peerCall($, method, path, body, waitMs),
      place: () => syncPlace($),
      autoMemoryOff: async () => {
        const v = await attempt(() => $.env.get('CLAUDE_CODE_DISABLE_AUTO_MEMORY'), undefined);
        return typeof v === 'string' && /^(1|true|yes|on)$/i.test(v.trim());
      },
      surfaces: async () => (await $.session.surfaces()).length,
      tell: (text) => {
        toast($, text, TOAST_RANK.warning, 30_000);
        transcriptLine($, text);
      },
      flush: () => flush($),
      status: () => {
        if (rt) showStatus($, rt);
      },
      invalidate: () => {
        try {
          $.ui.invalidate('prompt.section');
          $.ui.invalidate('prompt.context');
        } catch (err) {
          record($, 'ui.invalidate', err);
        }
      },
    },
    kick: null,
    storedName: await loadName($, id),
    claudeName: same && rt ? rt.claudeName : null,
    appName: same && rt ? rt.appName : null,
    polls: 0,
    engineVersion: version?.version ?? null,
    hostSurface: e.surface,
    sawDesktop: e.surface === 'desktop' || (same && rt ? rt.sawDesktop : false),
    flushing: false,
    peerFlushing: false,
    lastStatus: null,
    toastedOk: rt?.toastedOk ?? false,
    toastedFail: rt?.toastedFail ?? false,
    toastedRefusal: rt?.toastedRefusal ?? null,
    toastedVersion: rt?.toastedVersion ?? null,
    skillCalls: 0,
    machine: rt?.machine ?? (await readMachine($)),
    clearedFrom: same && rt ? rt.clearedFrom : null,
    staleContext: hold.staleContext,
    windowReadAt: null,
    interactive: e.surface !== null || (same && !!rt?.interactive) || (await wasInteractive($, id)),
    sessionCwd: await attempt<string | null>(() => $.session.cwd(), null),
  };
  responderFor($).seedActed(await loadActed($));
  const r = rt;
  await readAgents($, r, now);
  try {
    // immediate: an answer to a request typed during a turn runs at once, not when the turn ends (#411). The other verbs run mid-turn too.
    await $.command.register({
      name: 'podium',
      description: 'Podium fleet console: link, connection state, the settings window (config), naming this session, which Podium server (context), and answering a messaging request',
      argumentHint: '[config | name <text> | context [list|show|add|rename|remove|use] | allow <id> | decline <id> | deliver <id>]',
      immediate: true,
    });
  } catch (err) {
    record($, 'command.register', err);
  }
  try {
    await $.tool.register({
      name: 'plan',
      description: 'Names the plan this session is working through, for the Podium fleet console. Call once with a short title when you start a multi-step plan.',
      inputSchema: { type: 'object', properties: { title: { type: 'string', description: 'Short plan title' }, phase: { type: 'string', description: 'Optional phase name' } }, required: ['title'] },
    });
  } catch (err) {
    record($, 'tool.register', err);
  }
  r.timers.push($.clock.every(opts.flushIntervalMs, () => void flush($)));
  r.timers.push($.clock.every(GIT_POLL_MS, () => void pollGit($, r)));
  r.timers.push($.clock.every(BACKGROUND_POLL_MS, () => void refreshBackground($, r)));
  void pollGit($, r);
  showStatus($, r);
  // The SessionStart hook may have said so before the session was known: the sync of a start or a resume goes now, in the background.
  syncSession?.launch();
}

/** A hook carries Claude Code's current `cwd`: take it when the session has moved there, and read git in the new folder at once (#382). */
async function movedBy($: Engine, cwd: string | undefined): Promise<void> {
  // The hook's own .catch passes the event on if this ever throws; `follow` answers a failing $.session call itself.
  if (rt && typeof cwd === 'string' && (await movePlace($, rt, cwd))) void pollGit($, rt);
}

/** session.end: the final report, awaited, inside a deadline on the engine's clock. */
async function end($: Engine, e: { reason: string; sessionId: string; resume?: { id: string } }, signal: AbortSignal | undefined): Promise<void> {
  const r = rt;
  if (!r) return;
  // The server closes a finished session's asks itself; the races here just stop.
  for (const a of [...asks.values()]) if (a.sessionId === (e.sessionId || r.state.id)) finish(a);
  const now = await engineNow($);
  if (e.sessionId === r.state.id || !e.sessionId) {
    if (e.reason === 'clear') recorder.clear(MAIN_LOOP, nowMs(), takePodiumCommand('clear'));
    recorder.close();
    r.state = sessionEnd(r.state, e.reason, e.resume?.id ?? e.sessionId ?? r.state.id, now);
    // The hooks sandbox has no setTimeout: the deadline is the engine's clock. A sleep the dispatch
    // abandons rejects; either way the race is over.
    const deadline = $.clock.sleep(END_FLUSH_MS, signal ? { signal } : undefined).catch(() => undefined);
    await Promise.race([
      (async () => {
        // A courtesy sync of the memory files (SPEC 13.5) goes BEFORE the final report, because the server closes the session's sync routes (404) once that report marks it done. It has the first half of the
        // bound at most, stops its calls shortly before that half is spent so the engine lets go of the folder's lock, and says nothing; a server that does not answer cannot take the report's half. A /clear is no end.
        if (e.reason !== 'clear' && syncSession) {
          const half = $.clock.sleep(END_COURTESY_MS, signal ? { signal } : undefined).catch(() => undefined);
          await Promise.race([syncSession.courtesy(now + END_COURTESY_MS - END_SYNC_MARGIN_MS), half]);
        }
        await r.transport.idle();
        await flushOnce($, r, now, true);
        await sendRecording($, now);
      })(),
      deadline,
    ]);
  }
  // After /clear the process goes on under a new id (the flusher picks it up); otherwise it is ending.
  if (e.reason !== 'clear') {
    link?.stop();
    link = null;
    for (const t of r.timers) t.cancel();
    r.timers = [];
    r.kick?.cancel();
    r.kick = null;
  }
}

/** `/podium context ...` (#606): the files are read and written through `$.fs`; a missing file reads as null. */
async function contextVerb($: Engine, args: string): Promise<string> {
  const { home } = await readHome($);
  if (!home) return 'Podium: cannot find your home folder (HOME, USERPROFILE and HOMEDRIVE+HOMEPATH are empty), so contexts cannot be read or changed.';
  const io: ContextIO = {
    // A file that is not there reads as null; one that is there and cannot be read throws, so a command never rewrites a file it could not read.
    read: async (path) => {
      if (!(await $.fs.exists(path).catch(() => false))) return null;
      const t = await $.fs.read(path);
      return typeof t === 'string' ? t : null;
    },
    write: async (path, text) => {
      await $.fs.write(path, text);
    },
  };
  try {
    return await contextCommand(io, home, args, (await attempt(() => $.env.get('PODIUM_REPORTER_CONTEXT'), undefined)) || undefined);
  } catch (err) {
    record($, 'context', err);
    return `Podium: the context command failed (${err instanceof Error ? err.message : String(err)}).`;
  }
}

/** /podium, /podium name <text>, /podium context ..., and /podium allow|decline|deliver <id> (#414). */
async function podiumCommand($: Engine, args: string): Promise<string> {
  const r = rt;
  const verb = parseAnswer(args);
  if (verb) return answerRequest($, verb.answer, verb.id);
  // The word `context`, alone or followed by whitespace; startsWith and a one-character test, so no pattern can backtrack over the rest.
  const context = contextArgs(args);
  if (context !== null) return contextVerb($, context);
  const name = nameArg(args);
  if (name !== null && r) {
    try {
      await $.store.set(`name:${r.state.id}`, name);
    } catch (err) {
      record($, 'store.set', err);
    }
    r.storedName = name;
    r.state = { ...r.state, dirty: true };
    return `Podium: this session is now named "${name}".`;
  }
  if (!r) return 'Podium reporter is loaded but the session has not started yet.';
  const t = r.transport;
  const hooks = Object.entries(stats)
    .filter(([, s]) => s.calls)
    .map(([k, s]) => `${k} ${(s.totalMs / s.calls).toFixed(2)} ms avg, ${s.maxMs.toFixed(2)} max`)
    .slice(0, 8);
  return [
    serverBase() ? `Podium fleet console: ${serverBase()}/#/` : 'Podium fleet console: no server address, because there is no reporter config file',
    link ? `TLS: ${link.problem()?.text ?? `connected over HTTPS with the certificate in ${link.configPath}`}` : '',
    link && linkContext.name ? `Context: ${linkContext.name}${link.serverUrl ? ` (${link.serverUrl})` : ''}. Switch it for the next session with /podium context use <name>.` : '',
    linkContext.problem ? `Context problem: ${linkContext.problem}` : '',
    linkHome.home ? `Home folder: ${linkHome.home} (from ${linkHome.from})` : linkHome.note ? `Home folder: ${linkHome.note}` : '',
    `Connection: ${t.online === null ? 'not tried yet' : t.online ? 'online' : 'offline, retrying'}${t.liveSessions !== null ? ` (${t.liveSessions} live sessions)` : ''}`,
    versionsLine({ version: VERSION, build: r.build, nightly: r.nightly }, { version: t.serverVersion, build: t.serverBuild, nightly: t.serverNightly }),
    t.ownerNotice() ?? t.versionNotice() ?? t.updateNotice() ?? '',
    connectionLine({ configPath: link?.headers ? link.configPath : null }),
    messagingLine(messagingFacts(r)),
    ...badOptions.map(optionProblem),
    `Reports sent: ${t.sent}, failed: ${t.failed}, rejected: ${t.rejected}; events queued: ${t.queue.length}${t.dropped ? `, dropped: ${t.dropped}` : ''}`,
    `Last error: ${t.lastError ?? errors[errors.length - 1]?.message ?? 'none'}`,
    `Session: ${r.state.id}${r.storedName ? ` (named "${r.storedName}")` : ''}`,
    describeBackground(r.state),
    peersOn(r) ? openRequestsLine(peerRequests.opened()) : '',
    hooks.length ? `Reporter time per hook: ${hooks.join('; ')}` : '',
    'Name this session: /podium name <text>. Contexts (which Podium server): /podium context',
  ]
    .filter(Boolean)
    .join('\n');
}

// ---- session recording (#353, SPEC 5.3 "Session recording from the reporter") ----------------------
// Off unless the `sessionRecording` option is on AND the last reply's grant says this session is chosen and consented. With it off
// the recorder is never fed a thing: nothing is captured, queued or sent, and the owner is told when someone chose the session.

/** Batches one last send may take: a backlog after an outage, bounded so the session's end is not held. */
const RECORDING_FINAL_BATCHES = 20;
/** Step text read per request: one entry holds RECORDING_LIMITS.text, one more character shows it was cut. */
const RECORDING_STEP_TEXT_MAX = RECORDING_LIMITS.text + 1;

let recorder = new Recorder();

/** The loop a hook's `agentId` names; the orchestrator when it names none. */
function recLoop(agentId: string | undefined): string {
  return agentId ?? MAIN_LOOP;
}

/**
 * An answer or approval from Podium that Claude Code took, kept in a recording where the mod takes it (#353): once, marked with who
 * sent it, in order after the call it answers. The server writes nothing for it.
 */
function recordDecision(agentId: string | null | undefined, toolUseId: string, d: Delivery, askKind: Ask['kind'], questions?: OpenAsk['questions'], at: number = nowMs()): void {
  safe('decision.record', () => recorder.decided(recLoop(agentId ?? undefined), callSeqs.get(toolUseId) ?? null, decisionRecord(d, askKind, questions), at));
}

/** Who sent the /clear or /compact that is running now from Podium, once: the mark it makes is theirs. Nobody for a person's own. */
function takePodiumCommand(command: 'clear' | 'compact'): string | undefined {
  if (ranFromPodium?.command !== command) return undefined;
  const by = ranFromPodium.by;
  ranFromPodium = null;
  return by;
}

/** The grant a batch's reply carries, or null. */
function grantOf(text: string): RecordingGrant | null {
  try {
    const g = (JSON.parse(text) as { recording?: unknown }).recording;
    return isRecordingGrant(g) ? g : null;
  } catch {
    return null;
  }
}

/** Takes the server's grant and tells the owner, in the terminal, what changed. */
function takeRecording($: Engine, grant: RecordingGrant | null): void {
  const out = recorder.apply(grant, opts.sessionRecording);
  if (!grant) return;
  const now = nowMs();
  if (out.started) transcriptLine($, startLine(grant, now));
  if (out.ended === 'stopped') transcriptLine($, stoppedLine(grant, now));
  else if (out.ended === 'limit') transcriptLine($, limitLine(grant));
  if (out.refused) transcriptLine($, refusedLine(grant));
}

/**
 * Posts the recording's next batch from the flush timer (never from a hook). A closing recorder sends what it has, up to
 * RECORDING_FINAL_BATCHES requests, and then lets go of the queue.
 */
async function sendRecording($: Engine, now: number): Promise<void> {
  const rec = recorder;
  const sid = rec.sessionId;
  const rounds = rec.closing ? RECORDING_FINAL_BATCHES : 1;
  for (let i = 0; sid && i < rounds && rec.due(now); i++) {
    const out = rec.nextBatch(now);
    if (!out) break;
    const res = await podiumCall($, 'POST', `${sessionPath(sid)}/recording`, out.batch);
    if (recorder !== rec || rec.sessionId !== sid) return; // the session moved on while the request was out
    if (res?.status === 200) {
      rec.done(out.count, now);
      try {
        $.ui.log(`podium-reporter: recording: sent ${out.count} entries, ${rec.redactions} redactions`, { to: 'debug' });
      } catch {
        // logging is best effort
      }
      rec.redactions = 0;
      takeRecording($, grantOf(res.text));
    } else if (res?.status === 403) {
      rec.stop(); // the three yes answers are not all true any more: nothing is stored, nothing is captured
      return;
    } else if (res?.status === 400 || res?.status === 413) {
      rec.drop(out.count, now); // it would never be accepted
      break;
    } else {
      rec.failed(now);
      break;
    }
  }
  if (rec.closing) rec.finish();
}

// ---- memory mode (#1430) ------------------------------------------------------------------------

/** A save made offline that could not be applied (#1686): one toast and transcript line, for the person only. With no screen attached nobody would see it, so it is kept for later. */
async function tellPersonOfConflict(line: string): Promise<boolean> {
  if (!rt || (await rt.engine.surfaces()) === 0) return false
  rt.engine.tell(line)
  return true
}

/** What `MemoryMode` needs of this reporter: its session, one call to Podium (through the offline copy), a clock, and a way to tell the person. */
function memoryHost(): MemoryHost {
  return {
    wanted: () => !!rt && opts.brain === 'memory' && !rt.state.ended,
    unreachable: async () => !!rt && rt.downUntil > (await rt.engine.now()),
    markUnreachable: async () => {
      if (rt) rt.downUntil = (await rt.engine.now()) + UNREACHABLE_MS;
    },
    sessionId: () => rt?.state.id ?? null,
    reported: () => (rt?.transport.sent ?? 0) > 0,
    report: async () => {
      const r = rt;
      if (!r) return;
      await r.engine.flush();
      // A flush that was already running returns at once: wait for its report in short steps.
      for (let i = 0; i < 20 && r.transport.sent === 0; i++) await r.engine.sleep(100);
    },
    call: () => {
      const r = rt;
      if (!r) return null;
      return r.offline?.for(r.state.id, r.callOn)?.call ?? r.callOn;
    },
    sleep: (ms) => (rt ? rt.engine.sleep(ms) : Promise.resolve()),
    personThere: async () => (rt ? (await rt.engine.surfaces()) > 0 : false),
    // For the person only: a toast and a line in the transcript, never sent to the model.
    notify: (text) => rt?.engine.tell(text),
    changed: () => rt?.engine.status(),
    invalidate: () => rt?.engine.invalidate(),
    // The person asked for this machine's memory files to be listed once (#1411): the folder of the session is read and the list is uploaded for them to approve.
    listFiles: () =>
      importListing({
        sessionId: () => rt?.state.id ?? null,
        place: async () => (rt ? rt.engine.place() : null),
        call: (method, path, body, waitMs) => (rt ? rt.engine.call(method, path, body, waitMs) : Promise.resolve('unreachable')),
        notify: (text) => rt?.engine.tell(text),
      }),
    now: nowMs,
  };
}

// ---- sync with Claude Code's memory files (#1409) -----------------------------------------------

/**
 * The memory folder of the session's project, the files of a sync over it and the reporter's state of the folder (`~/.podium/brain`), or null when the home or the folder cannot be worked out. It runs on the engine of the hook that
 * made the session's `rt.engine`, as the timers do, and the engine is never kept (a hook may not assign `$`).
 */
async function syncPlace($: Engine): Promise<SyncPlace | null> {
  const r = rt;
  const home = (await readHome($)).home;
  const shared = sharedPodiumDir(home);
  if (!r || !shared) return null;
  const io = syncHostIO($ as unknown as SyncEngineSubset);
  const configDir = await attempt(() => $.env.get('CLAUDE_CONFIG_DIR'), undefined);
  const root = await findMemoryFolder(io, { configDir, home, cwd: r.state.cwd ?? r.state.projectRoot ?? '', projectRoot: r.state.projectRoot ?? r.state.cwd ?? '' });
  if (!root) return null;
  const name = (r.state.projectRoot ?? r.state.cwd ?? '').split('/').filter(Boolean).pop();
  return { root, ...(name ? { label: `The ${name} memory folder` } : {}), fs: hostSyncFs(io, () => random().toString(36).slice(2, 10)), state: hostSyncState({ io, dir: `${shared}/brain`, harness: 'claudecode', now: nowMs, random, sleep: (ms) => $.clock.sleep(ms) }) };
}

/** What `SyncSession` needs of this reporter: the session, a report, one call to Podium, the memory folder with its files and state, a clock, and a way to tell the person. */
function syncSessionHost(): SyncSessionHost {
  return {
    wanted: () => !!rt && opts.brain === 'sync',
    live: () => !!rt && !rt.state.ended,
    sessionId: () => rt?.state.id ?? null,
    reported: () => (rt?.transport.sent ?? 0) > 0,
    report: async () => {
      const r = rt;
      if (!r) return;
      await r.engine.flush();
      // A flush that was already running returns at once: wait for its report in short steps.
      for (let i = 0; i < 20 && r.transport.sent === 0; i++) await r.engine.sleep(100);
    },
    call: (method, path, body, waitMs) => (rt ? rt.engine.call(method, path, body, waitMs) : Promise.resolve('unreachable')),
    place: async () => (rt ? rt.engine.place() : null),
    autoMemoryOff: async () => (rt ? rt.engine.autoMemoryOff() : false),
    sleep: (ms) => (rt ? rt.engine.sleep(ms) : Promise.resolve()),
    now: () => (rt ? rt.engine.now() : Promise.resolve(nowMs())),
    notify: (text) => rt?.engine.tell(text),
  };
}

// ---- registration -------------------------------------------------------------------------------

export const register: Register = (on, rawOptions) => {
  opts = readOptions(rawOptions as Record<string, unknown>);
  badOptions = nonBooleanOptions(rawOptions as Record<string, unknown>);
  who = { userName: '' };
  link?.stop();
  link = null;
  linking = null;
  rt = null;
  generation++;
  errors = [];
  stats = {};
  signals = {};
  explained = new Set();
  recorder = new Recorder();
  asks = new Map();
  respondState = newResponderState();
  permissionHooks = null;
  lastPermissionAt = 0;
  classicSeen = false;
  for (const c of checks.values()) c.cancel();
  checks = new Map();
  lastCalls = new Map();
  pendingAsks = new Map();
  endedChecks = new Set();
  callSeqs = new Map();
  ranFromPodium = null;
  messagesLineShown = false;
  for (const c of peerCalls) c.resolve(null);
  peerCalls = [];
  peerToolsRegistered = false;
  brainToolsRegistered = false;
  syncToolRegistered = false;
  brainRegistering = Promise.resolve();
  memoryMode = new MemoryMode(memoryHost());
  syncSession = new SyncSession(syncSessionHost());
  peerRequests = new RequestBook();
  adminNoticesSeen = new AdminNoticeSeen();
  toastBatch = newToastBatch();

  on('session.start', async ($, e, next) => {
    seen('session.start', e);
    const res = await next(e);
    try {
      await start($, e);
    } catch (err) {
      record($, 'session.start', err);
    }
    return res;
  }).catch(($, e, next) => next(e));

  on('session.end', async ($, e, next) => {
    seen('session.end', e);
    const res = await next(e);
    try {
      await end($, e, next.signal);
    } catch (err) {
      record($, 'session.end', err);
    }
    return res;
  }).catch(($, e, next) => next(e));

  on('turn.start', async ($, e, next) => {
    seen('turn.start', e);
    safe('turn.start', (r) => {
      r.state = turnStart(r.state, e.agentId);
      recorder.prompt(recLoop(e.agentId), e.agentId ? e.text : unframeSent(e.text, sentFromPodium), nowMs());
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  // A step in progress for a watched loop (#899): the tool calls that start before its text is complete wait here, so the feed lists
  // the text first, as it happened, and the call right after it. The text keeps the time the step began.
  const steps = new Map<string, { at: number; held: ActivityEntry[] }>();
  const releaseStep = (key: string, agentId: string | undefined, text: string) => {
    const st = steps.get(key);
    if (!st) return;
    steps.delete(key);
    safe('turn.step.release', (r) => {
      if (text) r.state = addActivity(r.state, agentId, { at: st.at, kind: 'text', text });
      for (const entry of st.held) r.state = addActivity(r.state, agentId, entry);
    });
  };

  on('turn.step', async function* ($, e, next) {
    seen('turn.step', e);
    // A loop someone is watching, with the activityFeed option on (#118): read the text chunks as they pass and keep
    // the step's text as one entry. Every chunk is yielded on as it came, the same object, in order. Any other step
    // takes the plain path. `for await` drops a stream's return value, so the result is `stream.result`.
    let watching = false;
    // A loop being recorded (#353): the same chunks are read for the text the model wrote and the places it thought.
    let recording = false;
    safe('turn.step.watch', (r) => {
      watching = opts.activityFeed && isWatched(r.state, e.agentId);
      recording = recorder.want(recLoop(e.agentId));
      if (watching && !steps.has(loopKey(e.agentId))) steps.set(loopKey(e.agentId), { at: nowMs(), held: [] });
    });
    let res: Awaited<ReturnType<typeof next>['result']>;
    let text = '';
    let wrote = '';
    const thought = new Set<number>();
    try {
    if (!watching && !recording) res = yield* next(e);
    else {
      const stream = next(e);
      for await (const chunk of stream) {
        if (watching && text.length < STEP_TEXT_MAX) {
          safe('turn.step.chunk', () => {
            if (chunk.kind === 'text' && typeof chunk.text === 'string') text += chunk.text;
          });
        }
        if (recording) {
          safe('turn.step.record', () => {
            if (chunk.kind === 'text' && typeof chunk.text === 'string') {
              if (wrote.length < RECORDING_STEP_TEXT_MAX) wrote += chunk.text;
            } else if (chunk.kind === 'thinking' && !thought.has(chunk.index)) {
              // One mark for each thinking block, in order with the text around it. Its text is not recorded (SPEC 6.4).
              thought.add(chunk.index);
              recorder.said(recLoop(e.agentId), wrote, nowMs());
              wrote = '';
              recorder.thinking(recLoop(e.agentId), nowMs());
            }
          });
        }
        yield chunk;
      }
      res = await stream.result;
    }
    safe('turn.step', (r) => {
      r.state = step(r.state, { agentId: e.agentId, model: e.model, effort: e.effort, usage: res?.usage ?? null, stopReason: res?.stopReason ?? null }, nowMs());
      recorder.said(recLoop(e.agentId), wrote, nowMs());
    });
    releaseStep(loopKey(e.agentId), e.agentId, text ? activityText(text) : '');
    return res;
    } finally {
      // A step that ends in an error still lists the calls that started during it.
      releaseStep(loopKey(e.agentId), e.agentId, '');
    }
  }).catch(async function* ($, e, next) {
    return yield* next(e);
  });

  on('turn.complete', async ($, e, next) => {
    seen('turn.complete', e);
    const res = await next(e);
    safe('turn.complete', (r) => {
      r.state = turnComplete(r.state, { agentId: e.agentId, reason: e.reason, answer: e.answer }, nowMs());
    });
    if (!e.agentId && opts.respond !== 'off' && !classicSeen && permissionHooks === null) startHooksCheck($);
    // The host refuses a prompt from a Stop hook, so what a message still held when the turn ended is submitted here (#1264).
    if (!e.agentId && rt) submitHeldAtStop($, rt.state.id);
    return res;
  }).catch(($, e, next) => next(e));

  on('session.compact', async ($, e, next) => {
    seen('session.compact', e);
    const res = await next(e);
    safe('session.compact', (r) => {
      if (e.trigger === 'precompute' || !res || res.skip !== undefined || !res.messages) return;
      r.state = compaction(r.state, { agentId: e.agentId, trigger: e.trigger, tokensBefore: res.tokensBefore, tokensAfter: res.tokensAfter }, nowMs());
      recorder.compact(recLoop(e.agentId), nowMs(), e.agentId ? undefined : takePodiumCommand('compact'));
    });
    // The context is built again after a compaction: the brain's load is a new one (#1430).
    if (e.trigger !== 'precompute' && res && res.skip === undefined && res.messages && !e.agentId) memoryMode?.reset();
    // The transcript was emptied: the owner is told again that this session is being recorded.
    if (recorder.capturing && recorder.grant && e.trigger !== 'precompute' && res && res.skip === undefined && res.messages) transcriptLine($, startLine(recorder.grant, nowMs()));
    return res;
  }).catch(($, e, next) => next(e));

  // A client joining or leaving is a prompt to look at the roster now; the flush timer reads it too.
  on('session.attach', async ($, e, next) => {
    seen('session.attach', e);
    const res = await next(e);
    if (rt) await readSurfaces($, rt);
    return res;
  }).catch(($, e, next) => next(e));

  on('session.detach', async ($, e, next) => {
    seen('session.detach', e);
    const res = await next(e);
    if (rt) await readSurfaces($, rt);
    return res;
  }).catch(($, e, next) => next(e));

  // A command may have moved the compaction window (/autocompact, /model): the next flush reads it again (#1561).
  on('command.run', async ($, e, next) => {
    const res = await next(e);
    if (rt) rt.windowReadAt = null;
    return res;
  }).catch(($, e, next) => next(e));

  on('session.measure', async ($, e, next) => {
    seen('session.measure', e);
    safe('session.measure', (r) => {
      r.state = measure(r.state, { context: freshContext(r, e.context), cost: e.cost ?? null, rateLimits: e.rateLimits });
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  on('agent.spawn', async ($, e, next) => {
    seen('agent.spawn', e);
    const res = await next(e);
    safe('agent.spawn', (r) => {
      if (!res || res.deny !== undefined || !res.agentId) return;
      r.state = agentSpawned(
        r.state,
        {
          toolUseId: e.tool_use_id,
          agentId: res.agentId,
          model: res.model ?? e.model ?? null,
          subagentType: e.subagentType,
          description: e.description,
          prompt: e.prompt,
          parentAgentId: e.parentAgentId,
          fork: e.fork,
          isTeammate: e.isTeammate === true,
          name: e.name ?? res.teammateId,
          resumed: e.resume !== undefined,
        },
        nowMs(),
      );
      recorder.prompt(res.agentId, e.prompt, nowMs());
    });
    return res;
  }).catch(($, e, next) => next(e));

  on('tool.call', async ($, e, next) => {
    seen('tool.call', e);
    const tool = String(e.tool);
    const input = e as unknown as Record<string, unknown>;
    safe('tool.call', (r) => {
      r.state = toolStarted(r.state, e.agentId, tool, nowMs());
      // A brain tool's input is a memory's text or a query: it is never in the feed (SPEC 13.7); the recorder leaves it out too.
      if (opts.activityFeed && isWatched(r.state, e.agentId) && !isBrainTool(tool)) {
        const entry = activityEntry(tool, input, e.tool_use_id, nowMs());
        const st = steps.get(loopKey(e.agentId));
        if (st) st.held.push(entry);
        else r.state = addActivity(r.state, e.agentId, entry);
      }
      if (tool === 'Agent' && e.tool_use_id) r.state = agentRequested(r.state, e.tool_use_id, input, nowMs());
      if (tool === 'Skill') r.skillCalls++;
      // The arguments as a PermissionRequest will carry them: the call's own, without the event's fields.
      if (e.tool_use_id && opts.respond !== 'off') {
        const { tool: _t, tool_use_id: _id, agentId: _a, ...args } = input;
        lastCalls.set(loopKey(e.agentId), { tool, input: inputKey(args), id: e.tool_use_id });
      }
    });
    // What a recording keeps of the call: its whole input now, its whole result when it ends (#353).
    let callSeq: number | null = null;
    safe('tool.call.record', () => {
      callSeq = recorder.call(recLoop(e.agentId), tool, input, nowMs());
      if (callSeq !== null && e.tool_use_id) callSeqs.set(e.tool_use_id, callSeq);
    });
    const startedAt = nowMs();
    let res: Awaited<ReturnType<typeof next>>;
    try {
      // While the mod responds, a question or a plan races the terminal's dialog against an answer from Podium (#206).
      const r = rt;
      if (r && tool === 'AskUserQuestion' && e.tool_use_id && responding(r, 'question')) res = (await questionRace($, r, e as never, next(e) as Promise<ToolResult>)) as typeof res;
      else if (r && tool === 'ExitPlanMode' && e.tool_use_id && (responding(r, 'plan-feedback') || responding(r, 'plan-approve'))) res = (await planRace($, r, e as never, next(e) as Promise<ToolResult>)) as typeof res;
      else res = await next(e);
    } catch (err) {
      // A call that ends in an error has no result to settle: its number is not kept for good.
      if (e.tool_use_id) callSeqs.delete(e.tool_use_id);
      throw err;
    } finally {
      safe('tool.call.done', (r) => {
        if (tool === 'Skill') r.skillCalls = Math.max(0, r.skillCalls - 1);
      });
    }
    safe('tool.call.result', (r) => {
      const result = (res ?? {}) as { deny?: string; isError?: boolean; text?: string };
      if (e.tool_use_id && checks.has(e.tool_use_id)) endedChecks.add(e.tool_use_id);
      const settled = e.tool_use_id ? settleToolAsk(e.tool_use_id, res as ToolResult | undefined) : { podium: false, denied: null };
      // A prompt this call raised ends with it: allowed, or denied when the result says so (#721).
      const askKey = `${loopKey(e.agentId)}\u0000${cap(tool, 120)}`;
      const waiting = pendingAsks.get(askKey) ?? 0;
      if (waiting > 0) pendingAsks.set(askKey, waiting - 1);
      const ask = waiting > 0 ? { denied: settled.denied ?? toolDenied(result), podium: settled.podium } : null;
      r.state = toolResult(r.state, { agentId: e.agentId, tool, input, result, ms: nowMs() - startedAt, ask }, nowMs());
      // How a finished call ended goes with the feed alone (#598); its output only with the option on and a viewer on the loop.
      if (tool === 'Bash' && e.tool_use_id && opts.activityFeed) {
        const withOutput = opts.activityOutput && isWatchedOutput(r.state, e.agentId);
        const patch = finishedCall((res ?? {}) as BashResult, withOutput);
        // A call that ended before its step did is still waiting for its place in the feed: it settles there.
        const held = steps.get(loopKey(e.agentId))?.held.find((x) => x.id === e.tool_use_id);
        if (held) Object.assign(held, patch);
        else r.state = finishActivity(r.state, e.agentId, e.tool_use_id, patch);
      }
      // A shell started in the background, or a monitor, belongs to the loop whose call it was (#897). Held whatever the options say, because an
      // agent that ends its turn on one is not done (#1267); what goes out of it is the feed's business (report.ts).
      const started = backgroundStartOf(tool, input, (res ?? {}) as Record<string, unknown>);
      if (started) {
        const { tasksDir, ...task } = started;
        r.state = bgStarted(r.state, { ...task, agentId: e.agentId, now: nowMs() });
        if (opts.activityFeed) r.state = setTasksDir(r.state, tasksDir, true);
      }
      // A task the model stops itself gets no notification (#1552).
      const stopped = tool === 'TaskStop' && !result.isError ? (res as { result?: { task_id?: unknown } } | undefined)?.result?.task_id : undefined;
      if (typeof stopped === 'string') r.state = bgEnded(r.state, { id: stopped, exitCode: null }, nowMs());
      recorder.outcome(recLoop(e.agentId), tool, input, callSeq, res, nowMs());
      if (e.tool_use_id) callSeqs.delete(e.tool_use_id);
    });
    return res;
  }).catch(($, e, next) => next(e));

  // Where a prompt is about to show, a PermissionRequest should follow: if none does, the hooks don't run here (#206).
  on('tool.check', async ($, e, next) => {
    seen('tool.check', e);
    const res = await next(e);
    safe('tool.check', () => {
      const id = (e as { tool_use_id?: string }).tool_use_id;
      // Not gated on responding (#741): the wait on the card does not depend on Podium answering.
      if (id && (res as { decision?: string } | undefined)?.decision === 'ask') startPermissionCheck($, id, String(e.tool), (e as { input?: unknown }).input, (e as { agentId?: string }).agentId);
    });
    return res;
  }).catch(($, e, next) => next(e));

  // The reporter's own tool names the plan: answered here, recorded by the hook above.
  // The matcher is a literal (PLAN_TOOL) so the engine sees which tool this hook answers.
  // The result is text: Claude Code rejects any other shape as an error, and an errored call sets no title.
  const planRecorded = { result: 'Plan title recorded for the Podium fleet console.' };
  on('tool.call', { tool: 'mcp__podium-reporter__plan' }, () => planRecorded).catch(() => planRecorded);

  // Orchestrator messaging (#414): each tool answered here in plain words, recorded by the hook above. A call with an
  // agentId is a subagent's and is refused. With the option off they are never registered; one left from before a
  // reload that turned it off is refused.
  // Reached on the hook's timeout and on any error in the tool, so it claims neither: it says what to check.
  const peerFallback = { result: 'podium-reporter could not finish this call, so it may not have gone. podium_peers and Podium > Chat show what arrived; /podium shows the connection.' };
  on('tool.call', { tool: 'mcp__podium-reporter__podium_peers' }, async ($, e) => ({ result: await peerTool($, 'podium_peers', e as never) })).catch(() => peerFallback);
  on('tool.call', { tool: 'mcp__podium-reporter__podium_send' }, async ($, e) => ({ result: await peerTool($, 'podium_send', e as never) })).catch(() => peerFallback);
  on('tool.call', { tool: 'mcp__podium-reporter__podium_chat_read' }, async ($, e) => ({ result: await peerTool($, 'podium_chat_read', e as never) })).catch(() => peerFallback);
  on('tool.call', { tool: 'mcp__podium-reporter__podium_request_access' }, async ($, e) => ({ result: await peerTool($, 'podium_request_access', e as never) })).catch(() => peerFallback);

  // The brain's tools (#1401): answered here the same way. A refusal from the server is the answer in its own words and is never retried.
  const brainFallback = { result: 'podium-reporter could not finish this call, so the brain may not have taken it. /podium shows the connection.' };
  for (const name of BRAIN_TOOL_NAMES) {
    on('tool.call', { tool: `mcp__podium-reporter__${name}` }, async ($, e) => ({ result: await brainTool($, name, e as never) })).catch(() => brainFallback);
  }
  // `podium_brain_sync` (#1409) is Claude Code's alone: it is not in core's list, which OpenCode registers whole.
  on('tool.call', { tool: `mcp__podium-reporter__${SYNC_TOOL}` }, async (_$, e) => ({ result: await syncTool(e as never) })).catch(() => brainFallback);

  on('skill.prompt', async ($, e, next) => {
    seen('skill.prompt', e);
    safe('skill.prompt', (r) => {
      // A Skill tool call records its own loop; an agent may be preloading it: skip when ambiguous.
      const agentsRunning = Object.values(r.state.agents).some((a) => a.status === 'running');
      if (r.skillCalls === 0 && !agentsRunning) r.state = skillLoaded(r.state, undefined, e.skill, nowMs());
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  on('classic.PermissionRequest', async ($, e, next) => {
    seen('classic.PermissionRequest', e);
    const agentId = (e as { agent_id?: string }).agent_id;
    classicSeen = true;
    safe('classic.PermissionRequest', (r) => {
      recordPermission(r, e.tool_name, e.tool_input, agentId);
      // A plan's approval and a question are not permissions; every other prompt is counted for its tool (#721).
      if (e.tool_name !== 'ExitPlanMode' && e.tool_name !== 'AskUserQuestion') {
        r.state = permissionAsked(r.state, agentId, e.tool_name);
        const askKey = `${loopKey(agentId)}\u0000${cap(e.tool_name, 120)}`;
        pendingAsks.set(askKey, (pendingAsks.get(askKey) ?? 0) + 1);
      }
      const call = lastCalls.get(loopKey(agentId));
      permissionSeen(r, call && call.tool === e.tool_name ? call.id : null);
    });
    const r = rt;
    if (!r || e.tool_name === 'AskUserQuestion') return next(e);
    // A plan's approval from Podium (#206): `updatedInput` is the event's own tool_input, unchanged (SPEC 5.3).
    if (e.tool_name === 'ExitPlanMode') {
      const a = responding(r, 'plan-approve') ? planAskOf(agentId) : undefined;
      const d = a ? await approvalFromPodium($, a) : null;
      if (!d || !d.mode) return next(e);
      // The transcript line waits for the call to resolve approved (planRace), so it never claims one that didn't take.
      return planApproval(e.tool_input, d.mode);
    }
    if (!responding(r, 'permission')) return next(e);
    const decision = await permissionAsk($, r, { tool_name: e.tool_name, tool_input: e.tool_input, agent_id: agentId });
    return decision ?? next(e);
  }).catch(($, e, next) => next(e));

  // A message handed over mid-turn is read at the main loop's next tool result (#1264), a failed one included.
  on('classic.PostToolUse', async ($, e, next) => readHeld($, e, await next(e))).catch(($, e, next) => next(e));
  on('classic.PostToolUseFailure', async ($, e, next) => readHeld($, e, await next(e))).catch(($, e, next) => next(e));

  on('classic.Notification', async ($, e, next) => {
    seen('classic.Notification', e);
    classicSeen = true;
    safe('classic.Notification', (r) => {
      r.state = notification(r.state, e.notification_type, e.message, nowMs());
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  // Memory mode (#1430, SPEC 13.12): the brain takes the place of Claude Code's own memory. Each hook leaves the engine's answer as it is when the brain is not this session's memory, and a hook that fails leaves native memory on.
  on('prompt.section', { name: 'memory' }, async ($, e, next) => {
    seen('prompt.section', e);
    const out = await next(e);
    // Core's text is null when Claude Code's auto memory is off: then the files a sync writes are not loaded, which the person is told (#1409).
    syncSession?.nativeMemory(out.text !== null);
    return memoryMode ? memoryMode.section(out) : out;
  }).catch(($, e, next) => next(e));

  on('prompt.context', async ($, e, next) => {
    seen('prompt.context', e);
    const out = await next(e);
    return (await memoryMode?.context(out)) ?? out;
  }).catch(($, e, next) => next(e));

  on('prompt.submit', async ($, e, next) => {
    seen('prompt.submit', e);
    const context = await memoryMode?.submit(e);
    return next(context ? { ...e, context } : e);
  }).catch(($, e, next) => next(e));

  // Claude Code's own session name (#322): the title rides on these two hooks, so a rename shows from the next prompt.
  on('classic.SessionStart', async ($, e, next) => {
    seen('classic.SessionStart', e);
    classicSeen = true;
    safe('classic.SessionStart', (r) => takeClaudeName(r, e));
    // A resumed or forked session keeps the brain's load it started with until /compact or /clear (SPEC 13.5): the person is told; a /clear starts the load again.
    if (e.source === 'clear') memoryMode?.reset();
    else if (e.source) memoryMode?.resumed(e.source);
    await movedBy($, e.cwd);
    // A start or a resume syncs the memory files, in the background (SPEC 13.5; after the hook's own folder is taken); a compaction and a /clear do not.
    syncSession?.begin(e.source);
    return next(e);
  }).catch(($, e, next) => next(e));

  on('classic.UserPromptSubmit', async ($, e, next) => {
    seen('classic.UserPromptSubmit', e);
    classicSeen = true;
    safe('classic.UserPromptSubmit', (r) => takeClaudeName(r, e));
    await movedBy($, e.cwd);
    return next(e);
  }).catch(($, e, next) => next(e));

  // The Stop hook lists the background work and scheduled wake-ups still in flight (#119): a session idle on
  // them is not waiting on the person.
  on('classic.Stop', async ($, e, next) => {
    seen('classic.Stop', e);
    classicSeen = true;
    safe('classic.Stop', (r) => {
      const now = nowMs();
      const crons = (e.session_crons ?? []).map((c) => ({ ...c, nextAt: nextCronAt(c.schedule, now) }));
      r.state = setBackground(r.state, { tasks: e.background_tasks ?? [], crons }, now);
      // The same list holds the session's shells and monitors, whoever started them (#897).
      if (opts.activityFeed) r.state = setTasksDir(r.state, tasksDirOf((e as { scratchpad_dir?: unknown }).scratchpad_dir));
      // A Stop with no list at all says nothing about the tasks; only a list that omits a task means it ended.
      r.state = bgListed(r.state, e.background_tasks ?? [], null, Array.isArray(e.background_tasks), now);
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  // A shell or monitor that ends is told to the conversation, a waiting subagent's too, where no hook says it (#1552). The row is read and passed on as it is.
  on('session.append', { door: ['queue', 'prompt', 'delivery'] }, async ($, e, next) => {
    seen('session.append', e);
    safe('session.append', (r) => {
      const end = taskEndOf(e);
      if (end) r.state = bgEnded(r.state, end, nowMs());
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  // A subagent's Stop lists the same session-wide tasks; one it started that was not seen starting belongs to it (#897).
  on('classic.SubagentStop', async ($, e, next) => {
    seen('classic.SubagentStop', e);
    safe('classic.SubagentStop', (r) => {
      if (opts.activityFeed) r.state = setTasksDir(r.state, tasksDirOf((e as { scratchpad_dir?: unknown }).scratchpad_dir));
      r.state = bgListed(r.state, e.background_tasks ?? [], e.agent_id ?? null, false, nowMs());
    });
    return next(e);
  }).catch(($, e, next) => next(e));

  // `/podium config` (#1001) is the settings pane's (configPane.tsx); each hook hands the other's word on, whichever runs first.
  on('command.run', { command: 'podium' }, async ($, e, next) => (seen('command.run', e), isConfigArgs(e.args) ? next(e) : { text: await podiumCommand($, e.args ?? '') }));
  registerConfigPane(on, () => ({ serverUrl: serverBase(), userName: who.userName, context: linkContext.name }));
};
