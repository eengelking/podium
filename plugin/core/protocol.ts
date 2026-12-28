// Podium wire protocol, the one copy (SPEC 6.2, 7.4, 7.7): the Report a reporter POSTs, the view types the server
// sends to the UI, and the limits and small pure helpers both sides read. It is imported by the server, the UI
// (#551) and every reporter, so it imports nothing at all: no Node module and no other file. A test
// (server/src/plugin.test.ts) walks its imports to keep it so. The validator that enforces these limits is server-only
// and lives in server/src/fleet/protocol.ts, which re-exports this file.

/*
 * Report versions (#850). v1 is Claude Code only: closed lists for effort, plan source and agent kind. v2 adds a
 * `harness` block and a `capabilities` declaration and takes those three as free strings, so another harness can report.
 * The server reads both; a v1 report means Claude Code.
 *
 * Absence, written down once: a field that is OMITTED is not supported by that reporter or harness (a capability key left out is
 * NOT DECLARED instead, #940: the console falls back to what it knows of the harness, and only `false` means no). `null`
 * means it is supported but has no value right now (an effort not chosen, a cost not yet known). Nothing else is
 * guessed from an omission, and a reader never turns one into the other.
 */
const REPORT_VERSIONS = [1, 2] as const;
export type ReportVersion = (typeof REPORT_VERSIONS)[number];
/** The harness a v1 report comes from, since v1 has no block to say so. */
const CLAUDE_CODE_HARNESS = 'claude-code';
/** The id of the harness a report comes from: its block, else the session's own field (#851), else Claude Code. */
export function harnessOf(r: { harness?: { id: string }; session: { harness?: string } }): string {
  return r.harness?.id ?? r.session.harness ?? CLAUDE_CODE_HARNESS;
}

/** The efforts Claude Code has. A v2 report may send any string, so a field is typed `string`; this is the list v1 enforces. */
export type KnownEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Effort = string;
/** Who worked out a session's cost: the harness reported it, or the reporter estimated it from the tokens (#851). */
export type CostSource = 'harness' | 'estimate';

/** How many characters of a session id the console and the logs show: enough to tell sessions apart, and the id shown whole is what is copied. */
const SHORT_ID_LENGTH = 8;

/**
 * A session id shortened for display (#853): its first eight characters, counted after a short word prefix such as `ses_`, which is kept.
 * A prefixed id (OpenCode's `ses_…`) would otherwise keep only four informative characters. A UUID has no prefix and is cut as before.
 */
export function shortId(id: string): string {
  const prefix = /^[A-Za-z]{2,5}_(?=.)/.exec(id)?.[0] ?? '';
  return prefix + id.slice(prefix.length, prefix.length + SHORT_ID_LENGTH);
}

export type AgentStatus = 'queued' | 'running' | 'done' | 'failed' | 'aborted';

export type FailureClass =
  | 'Tool error'
  | 'Blocked by permission'
  | 'Model API error'
  | 'Refusal'
  | 'Context window exhausted'
  | 'Aborted'
  | 'Unknown';

export type EventKind =
  | 'start' | 'end' | 'spawn' | 'skill' | 'done' | 'fail' | 'blow' | 'compact' | 'plan' | 'wait' | 'note';

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** `cacheWrite` is the 5-minute cache write; `cacheWrite1h` the 1-hour one (0 when the reporter cannot split them). */
interface UsageTokens extends TokenCounts {
  cacheWrite1h: number;
}

/**
 * One model's token totals, so the server prices them with the Admin's prices (issue #117). `tier` is `long`
 * for requests whose prompt (input + cache reads + cache writes) is over 100,000 tokens.
 */
export interface ModelUsage {
  model: string;
  tier: 'std' | 'long';
  tokens: UsageTokens;
}

export interface ContextFill {
  tokens: number | null;
  window: number | null;
  percent: number | null;
}

export interface GitInfo {
  branch: string | null;
  detached: boolean;
  isWorktree: boolean;
  worktreePath: string | null;
  ahead: number;
  behind: number;
  dirty: number;
}

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed';

/** One file the session changed. `added` and `removed` are null for a binary file. */
export interface ChangedFile {
  path: string;
  status: FileStatus;
  added: number | null;
  removed: number | null;
  /** The old path of a renamed file. */
  from: string | null;
  /** The git hash of the file's content on disk (#631), so an edit that leaves the counts alone still shows. Absent for a deleted file, an older reporter, or when git could not hash it. */
  rev?: string;
}

/**
 * What the session changed in its repository: the files (at most 200, by path) and the totals over
 * all of them. `since` says what the diff is against: the commit HEAD was at when the session began,
 * the merge base with the upstream branch when that commit is gone, or HEAD alone.
 */
export interface FilesReport {
  files: ChangedFile[];
  total: number;
  added: number;
  removed: number;
  since: 'start' | 'upstream' | 'worktree';
}

export interface RateLimit {
  kind: string;
  percentUsed: number;
  resetsAt: string | null;
}

export interface PlanStep {
  id: string;
  text: string;
  state: 'pending' | 'active' | 'done' | 'blocked';
  activeText: string | null;
  ownerAgentId: string | null;
  ownerLabel: string | null;
}

export interface Plan {
  title: string | null;
  /** Claude Code sends `TaskCreate`, `TodoWrite` or `podium_plan`; a v2 report may send any string. */
  source: string;
  steps: PlanStep[];
}

export interface Failure {
  class: FailureClass;
  at: number;
  tool: string | null;
  call: string | null;
  exitCode: number | null;
  outputTail: string[];
  evidence: string[];
  explanation: string | null;
  retriedAs: string | null;
}

/**
 * What one tool did in one loop, as counts only (#721): never an argument, a path, a command or an error's text. Every field is omitted when it is 0.
 * `asked` is the permission prompts the tool raised; `allowed` and `denied` are how they ended, and an ask with neither is still open or never
 * answered. `podium` is the asks answered from Podium, whether it allowed or denied. `times` is calls by length: a key is a `timeBucket` and the value
 * is how many calls fell in it.
 */
export interface ToolStat {
  failed?: number;
  asked?: number;
  allowed?: number;
  denied?: number;
  podium?: number;
  times?: Record<string, number>;
}

/** Each call length bucket is this much longer than the one before, so a percentile read from the buckets is within 10% of the call's real length. */
const TIME_BUCKET_RATIO = 1.1;
/** The longest call that is told apart: an hour. Longer calls count in the last bucket. */
const TIME_BUCKET_MAX_MS = 3_600_000;

/** The bucket a call of `ms` milliseconds counts in: 0 up to 1 ms, then one step for each 10% more. */
export function timeBucket(ms: number): number {
  const capped = Math.min(Math.max(ms, 0), TIME_BUCKET_MAX_MS);
  return capped <= 1 ? 0 : Math.ceil(Math.log(capped) / Math.log(TIME_BUCKET_RATIO));
}

/** The length a bucket stands for: the longest call that counts in it, in milliseconds. */
export function bucketMs(bucket: number): number {
  return bucket <= 0 ? 1 : Math.round(TIME_BUCKET_RATIO ** bucket);
}

/** The number of buckets there are, so a report that names more is refused. */
export const TIME_BUCKETS = timeBucket(TIME_BUCKET_MAX_MS) + 1;

/**
 * What the orchestrator's main loop reports about its own work, in the shapes an AgentReport uses for
 * the fields of the same name. Calls made by agents it launched are not counted here.
 */
export interface LoopReport {
  skills: string[];
  lastTool: string | null;
  toolCalls: number;
  toolCounts: Record<string, number>;
  /** What each tool did beyond being called (#721). Absent from a reporter that does not send it. */
  toolStats?: Record<string, ToolStat>;
  steps: { done: number; total: null };
}

/** The loop key of the orchestrator's own feed, in the report reply's `watch` list and the activity route (#118). Engine agent ids never start with `@`. */
export const MAIN_LOOP = '@orchestrator';

/** The status of one file's diff, as the mod answers a request for it (#319, SPEC 6.4). */
export const FILE_DIFF_STATUSES = ['ok', 'binary', 'withheld', 'too-large', 'unavailable'] as const;
type FileDiffStatus = (typeof FILE_DIFF_STATUSES)[number];

/** A diff the session's owner is waiting for, in the report reply's `diffs` list. */
export interface DiffRequest {
  id: string;
  path: string;
}

/** The mod's answer to a DiffRequest. `text` is a unified diff, redacted by the mod, and null for any status but `ok`. */
export interface FileDiffReply {
  path: string;
  status: FileDiffStatus;
  text: string | null;
  /** The mod cut the diff at a line or byte limit. */
  truncated: boolean;
  shownLines: number;
  totalLines: number;
  /** How many values the mod replaced with [redacted]. */
  redactions: number;
  /** What the diff is against: the short starting commit, the upstream merge base, or "worktree". null when there is none. */
  base: string | null;
}

/** `reasoning` is reserved for the model's thinking; the reporter does not send it. */
export type ActivityKind = 'tool' | 'text' | 'reasoning';

/**
 * One entry of a loop's activity feed (#118): a tool call (the tool's name, a space, and a short summary of its
 * arguments) or the text the model wrote in one step. Redacted and cut to 300 characters by the reporter. Sent only
 * with the `activityFeed` option on, and only for a loop the server's reply lists as watched.
 */
export interface ActivityEntry {
  at: number;
  kind: ActivityKind;
  text: string;
  /**
   * The tool call's id, so the output of a call that was running when its entry first went out can be matched to that entry
   * later (#431). Sent with the fields below.
   */
  id?: string;
  /**
   * A Bash call's whole command, redacted, line breaks kept, cut to 20,000 characters with a "[cut off at 20,000 characters]"
   * marker (#431). Rides the `activityFeed` option and is stored in the Activity history (#432). Only on a `tool` entry.
   */
  command?: string;
  /** The mod cut the command at its limit. */
  commandCut?: boolean;
  /**
   * The call's output, stdout then stderr, redacted and cut like `command` (#431). Sent only with the `activityOutput` option on
   * and only while a viewer has the loop's feed open (the reply's `watchOutput`); the server holds it in memory and never stores
   * it. Absent while the call runs and when the output was not captured; an empty string is a call that printed nothing.
   */
  output?: string;
  /** The mod cut the output at its limit. */
  outputCut?: boolean;
  /**
   * The call has finished (#598). Sent with `activityFeed` on, with or without `output`; absent while it runs. It is not output:
   * it needs neither the `activityOutput` option nor the Admin flag, and an older mod sends it only with `output`.
   */
  done?: boolean;
  /** The command's exit status, when the mod can read it. Sent with `done`, never kept in the Activity history. */
  exitCode?: number;
  /** The call failed. Sent with `done` when the exit status says so, whether or not `exitCode` is known. */
  failed?: boolean;
}

/** Who sent a v2 report (#850). `id` is a short slug (letters, digits, `-`, `_`) the server keys on; the rest is for people. */
export interface HarnessInfo {
  id: string;
  name: string;
  version: string;
  /** Where it runs, such as `tui` or `desktop`. Free text. */
  surface: string | null;
}

/** What a harness's reporter can send (#850). A key left out is not declared; see the note at the top of this file. */
export interface Capabilities {
  effort?: boolean;
  plan?: boolean;
  agents?: boolean;
  cost?: boolean;
  context?: boolean;
  git?: boolean;
  respond?: boolean;
  /**
   * The reporter shows its person the Admin callout (`adminNotices` in a report's reply) and frames a person's text as a person's (#1051). Podium sends a person's
   * text to an agent across owners only when its reporter declares this as an explicit `true`; a reporter that does not say counts as not showing it.
   */
  adminNotices?: boolean;
  /** The slash commands Podium may send to the session (for example `/clear`). Empty when none. */
  commands: string[];
}

/** The capability keys a v2 report may declare, besides `commands`. */
export const CAPABILITY_KEYS = ['effort', 'plan', 'agents', 'cost', 'context', 'git', 'respond', 'adminNotices'] as const;

export interface AgentReport {
  id: string;
  parentId: string | null;
  /** Claude Code sends `subagent`, `fork` or `teammate`; a v2 report may send any string. */
  kind: string;
  type: string;
  name: string | null;
  description: string;
  model: string | null;
  /** The company or service behind the model, such as `anthropic` (v2). Omitted when the harness does not say. */
  modelProvider?: string | null;
  /** The model's name as the harness shows it (v2). Omitted when the harness does not say. */
  modelLabel?: string | null;
  effort: Effort | null;
  effortSource: 'requested' | 'observed' | 'inherited' | 'unknown';
  status: AgentStatus;
  startedAt: number;
  endedAt: number | null;
  context: ContextFill;
  tokens: TokenCounts;
  costUsdEst: number | null;
  /** Tokens per model and prompt-size tier. Absent when the reporter is too old to send it. */
  usageByModel?: ModelUsage[];
  skills: string[];
  lastTool: string | null;
  toolCalls: number;
  /** Finished calls per tool name. null when the reporter is too old to send it. */
  toolCounts: Record<string, number> | null;
  /** What each tool did beyond being called (#721). Absent from a reporter that does not send it. */
  toolStats?: Record<string, ToolStat>;
  blowouts: number;
  steps: { done: number; total: number | null } | null;
  promptExcerpt: string;
  answerExcerpt: string | null;
  /**
   * The whole task prompt and final answer, redacted, line breaks kept. Sent only when the reporter's
   * `fullPrompts` option is on, and only once per text (the server keeps what it was given).
   */
  promptText?: string;
  answerText?: string;
  /**
   * What an agent or fork that has stopped is still waiting on: its own running shells and monitors (#1267). It stays `running` while this is set, and it is
   * sent whether or not anyone watches. Absent otherwise, and from an older reporter.
   */
  background?: BackgroundWait | null;
  /** The agent's last 20 activity entries, oldest first: only while someone watches it, with the `activityFeed` option on (0.13.0 and later). */
  activity?: ActivityEntry[];
  /** The background shells and monitors this agent started (#897): only while someone watches it, with the `activityFeed` option on. Absent from a reporter older than the release that adds it. */
  backgroundItems?: BackgroundItem[];
  failure: Failure | null;
}

export interface ActivityEvent {
  id: string;
  t: number;
  kind: EventKind;
  agentId: string | null;
  text: string;
  data: Record<string, unknown> | null;
}

/** What a session idle between turns is still waiting on: background work in flight, or a scheduled wake-up (#119). */
export type BackgroundKind = 'shell' | 'agent' | 'monitor' | 'workflow' | 'wakeup' | 'other';

export interface BackgroundTask {
  type: BackgroundKind;
  /** A short description; never a whole shell command. */
  description: string;
  status: string;
}

export interface BackgroundWait {
  tasks: BackgroundTask[];
  /** When the next scheduled wake-up fires (epoch ms); null when there is none or its time is unknown. */
  wakeAt: number | null;
}

/** What a loop started in the background that the Background tab of the Activity modal lists (#897). Monitors exist on Claude Code only. */
export type BackgroundItemKind = 'shell' | 'monitor';

/**
 * One background shell or monitor of a loop (#897): its state, its times and, with the output switches on, its whole command and
 * its newest output. It belongs to the loop that started it: the orchestrator, or the agent or fork whose id the report carries
 * it under. Sent with the `activityFeed` option on and only for a loop the reply lists in `watch`; `command` and `output` also
 * need the `backgroundOutput` option and the loop in `watchBackground`. The server holds all of it in memory and never stores it.
 */
export interface BackgroundItem {
  /** The harness's own id for the task, stable for its life. */
  id: string;
  kind: BackgroundItemKind;
  state: 'running' | 'exited';
  /** The exit code, when the harness knows it. An `exited` item with none ended without one (a signal, for example); it is not called killed. */
  exitCode?: number;
  /** When the item started (epoch ms): the harness's own time, or the time the reporter first saw it (`startedKnown` false). */
  startedAt: number;
  /** True when `startedAt` is the harness's own time; false when it is the time the reporter first saw the item. */
  startedKnown: boolean;
  /** When the item last printed (epoch ms); absent when it has printed nothing or the harness does not say. */
  lastOutputAt?: number;
  /** When the item ended, as the reporter learned it (OpenCode's event time; Claude Code: when the reporter first saw it ended). Absent while it runs, so the run time of a finished item is `endedAt - startedAt`. */
  endedAt?: number;
  /** The command's first word, redacted and cut: what the list shows with the output switches off. */
  label: string;
  /** The loop that started the item, when it is not the loop this list belongs to: a list holds its own loop's items and those of every agent under it (#1242). Absent for the loop's own. */
  ownerId?: string;
  /** The whole command, redacted, cut with a visible marker. Needs the `backgroundOutput` option and the loop in `watchBackground`. */
  command?: string;
  commandCut?: boolean;
  /** The newest output, redacted, cut with a visible marker. Same switches as `command`. An empty string is an item that printed nothing. */
  output?: string;
  outputCut?: boolean;
}

export interface SessionReport {
  id: string;
  name: string;
  status: 'running' | 'waiting' | 'done';
  waitReason: 'permission' | 'input' | null;
  waitNote: string | null;
  endReason: string | null;
  resumeId: string | null;
  /** The days the harness lets a person resume this session once it is closed (#1113). Podium keeps the session's chat that long. Absent when the reporter is too old to send it. */
  resumeWindowDays?: number;
  startedAt: number;
  cwd: string;
  projectRoot: string | null;
  repoName: string | null;
  /**
   * The name of the repository behind the `origin` remote (`podium` for `git@github.com:eengelking/podium.git`), as its own field (#1396), or null when the directory has no `origin`.
   * `repoName` above is for display and falls back to the folder's name; this never does, because a folder is not a repository. Absent from a reporter older than the release that adds it.
   * The server takes the session's project from this field and a person's directory rule, never from a tool's argument.
   */
  originRepo?: string | null;
  git: GitInfo | null;
  model: string | null;
  /** The company or service behind the model, such as `anthropic` (v2). Omitted when the harness does not say. */
  modelProvider?: string | null;
  /** The model's name as the harness shows it (v2). Omitted when the harness does not say. */
  modelLabel?: string | null;
  effort: Effort | null;
  context: ContextFill;
  costUsd: number | null;
  /** The harness that runs the session (#851); absent means Claude Code. */
  harness?: string;
  /** Who worked out `costUsd`: `harness` when the harness reported it (Podium keeps it as it is, even for a model it has no price for), `estimate` (the default) when the reporter priced it. */
  costSource?: CostSource;
  tokens: TokenCounts;
  /** Tokens per model and tier for the whole session, agents included. Absent when the reporter is too old to send it. */
  usageByModel?: ModelUsage[];
  rateLimits: RateLimit[];
  blowouts: number;
  plan: Plan | null;
  /** The main loop's steps, tools and skills. null when the reporter is too old to send it. */
  loop: LoopReport | null;
  /** The files the session changed. null when the reporter is too old to send it. */
  files: FilesReport | null;
  /** Whether any client (a terminal, a phone) is attached. false for a background session left running after /exit. null when unknown: a reporter too old to send it. */
  attached: boolean | null;
  /** Background work the session is idle on. Absent from a reporter older than 0.11.0 and when there is none. */
  background?: BackgroundWait | null;
  /** Whether the reporter's `activityFeed` option is on. Absent from a reporter older than 0.13.0. */
  activityFeed?: boolean;
  /** Whether the reporter's `activityOutput` option is on (#431): a Bash command's output may go out, only while a viewer has the feed open. Absent from a reporter older than the release that adds it. */
  activityOutput?: boolean;
  /** Whether the reporter's `backgroundOutput` option is on (#897): a background shell's whole command and output may go out, only while a viewer has the Background tab open. Absent from a reporter older than the release that adds it, which sends no background items. */
  backgroundOutput?: boolean;
  /** The background shells and monitors the orchestrator started (#897); see `backgroundItems` on an agent. */
  backgroundItems?: BackgroundItem[];
  /** Whether the reporter's `fileDiff` option is on (#319). Absent from a reporter older than the release that adds it. */
  fileDiff?: boolean;
  /** Whether the reporter's `fileDiffPreload` option is on (#631): the console may ask for every changed file's diff while its page is open. Absent from a reporter older than the release that adds it. */
  fileDiffPreload?: boolean;
  /** The main loop's last 20 activity entries, as on an agent: only while someone watches the orchestrator. */
  activity?: ActivityEntry[];
  /** Whether and how far the session can be answered from Podium (#206). Absent from a reporter older than 0.14.0. */
  respond?: RespondInfo;
  /** The asks open now, at most 8; sent only while the last reply said `respond: true`. */
  asks?: Ask[];
  /** The session id this one continues after a /clear (SPEC 5.8). */
  clearedFrom?: string | null;
  /** Whether the reporter's `peers` option is on (#347). Absent from a reporter older than the release that adds it, whose sessions are never listed as peers. */
  peers?: boolean;
  /** Whether the reporter's `sessionRecording` option is on (#353): the owner's consent to be recorded. Absent from a reporter older than the release that adds it. */
  sessionRecording?: boolean;
  /** The reporter's `brain` option (#1395, SPEC 13.1): what this machine allows the brain to do for the session. Sent in every report; absent from a reporter older than the release that adds it, which has the brain off. */
  brain?: BrainMode;
  /** The offline copy, outbox and status line of this reporter (#1693), sent while its `brain` option is not `off`. It names memories, so the server keeps it apart from the session. */
  brainState?: BrainStateReport;
}

/** The names a reporter sends in `reporter.name` (#967): `podium-reporter` is the Claude Code reporter before it had a name of its own, and still accepted. */
export type ReporterName = 'podium-reporter' | 'podium-reporter-claudecode' | 'podium-reporter-opencode';

export interface Report {
  v: ReportVersion;
  sentAt: number;
  /** Who sent it (v2 only). A v1 report has none and means Claude Code, unless its session names a harness (#851): use `harnessOf`. */
  harness?: HarnessInfo;
  /** What the reporter can send (v2). Absent from a v1 report, which means everything Claude Code has. */
  capabilities?: Capabilities;
  /**
   * The `adminNotices` capability for a v1 report, which has no capabilities block (and whose absent block means every command Claude Code has): an explicit
   * `true` when the reporter shows the Admin callout. A v2 report declares it in `capabilities`. Absent means no (#1051).
   */
  adminNotices?: boolean;
  /** `build` is the commit hash of a dev build of the mod (#400). `nightly` is the day (YYYYMMDD) of the nightly it was built for (#1394). A release, and a mod that predates either, leave it out. */
  reporter: { name: ReporterName; version: string; engineVersion: string | null; hostSurface: string | null; build?: string | null; nightly?: string | null };
  session: SessionReport;
  agents: AgentReport[];
  events: ActivityEvent[];
  /** The person this reporter is configured as. The server checks it against the certificate's person and refuses a mismatch. Omitted or null when none is set. */
  userName?: string | null;
  /** The machine the session runs on. Sent only with a userName, so nothing identifying leaves an unnamed reporter. Omitted or null from a reporter older than 0.9.0. */
  machine?: MachineInfo | null;
  /**
   * What the harness sent this reporter in this session (#724): `hook:<hook>` for each hook that ran and `field:<hook>.<field>` for each field its event
   * carried, as counts (at most 64 names). Names and counts only, so the server can tell which version of a harness stopped sending something. Absent from
   * a reporter older than 1.6.0, which the comparison leaves out.
   */
  signals?: Record<string, number>;
}

/** Which machine a session runs on: its host name, and a random id the reporter keeps so two machines with one host name stay apart. */
export interface MachineInfo {
  name: string;
  id: string;
  /** The machine's OS and version as the mod read it, such as `macOS 27.0.1` (#347). Free text, never parsed; absent or null when it could not be read. */
  os?: string | null;
}
/** "1 shell, 1 agent": the counts of a background wait by kind. The activity feed's wait row is read from it. */
export function backgroundSummary(b: BackgroundWait): string {
  const n = new Map<string, number>();
  for (const t of b.tasks) n.set(t.type, (n.get(t.type) ?? 0) + 1);
  return [...n].map(([k, c]) => `${c} ${k}`).join(', ');
}

/** A waiting session whose only wait is on background work or a wake-up, not on the person (#119). */
export function idleOnBackground<T extends { status: string; waitReason: string | null; background?: BackgroundWait | null }>(s: T): s is T & { background: BackgroundWait } {
  return s.status === 'waiting' && s.waitReason === null && !!s.background;
}

// ---- The brain's switches (#1395, SPEC 13.1) ----------------------------------------------------

/** How far the brain goes for a session: `off` (the default), `sync` (the tools and file sync, the harness keeps its own memory) or `memory` (the brain takes the harness's place). Lowest first. */
export type BrainMode = 'off' | 'sync' | 'memory';
export const BRAIN_MODES: readonly BrainMode[] = ['off', 'sync', 'memory'];

/**
 * What `memory` mode does in a session, as the reporter does it and the console says it (#1430, SPEC 13.12): the load is cut to `loadChars` characters (about 25 KB), a prompt's search attaches at most `matches` summaries, and the
 * text of a search is kept `queryDays` days for the person only (the server's `QUERY_KEEP_DAYS`, held equal by a test). The console's words read these, so a sentence it says is never a number the code does not use.
 */
export const MEMORY_MODE_LIMITS = { loadChars: 25_000, matches: 5, queryDays: 30 } as const;

/** The mode a stored or typed value names; anything that is not exactly one of the three is `off`, so a mistyped value never turns the brain on. */
export function brainModeOf(v: unknown): BrainMode {
  return v === 'sync' || v === 'memory' ? v : 'off';
}

/** The lower of two modes, as a session does of the machine's option and the console's switch (`off`, then `sync`, then `memory`). */
export function lowerBrainMode(a: BrainMode, b: BrainMode): BrainMode {
  return BRAIN_MODES.indexOf(a) <= BRAIN_MODES.indexOf(b) ? a : b;
}

// ---- What a reporter says of its brain (#1693) ---------------------------------------------------

/** What a change waiting in a reporter's outbox does. */
export const BRAIN_OUTBOX_KINDS = ['create', 'save', 'request'] as const;

/** The most entries of an outbox a report may name (the server rejects a longer list whole, so a reporter cuts it), and the most characters of a memory's name and of the status line. */
export const BRAIN_REPORT_OUTBOX_MAX = 100;
export const BRAIN_REPORT_TEXT_MAX = 200;

/** A change waiting in the outbox: the memory's name, what it does, when it was saved and, for a change request, the project it asks in when that is known. Never its text or a path. */
interface BrainOutboxEntry { name: string; kind: (typeof BRAIN_OUTBOX_KINDS)[number]; at: number; project?: string }

/**
 * What a reporter last said of its brain: the status line its session shows, the offline copy it keeps and what waits in its outbox. The outbox holds memory names, so this is read only by the person whose
 * reporter it is: no Admin route, wall, recording or log carries it.
 */
export interface BrainReporterStatus {
  line: string | null;
  copy: { at: number; memories: number } | null;
  waiting: number;
  outbox: BrainOutboxEntry[];
}

/** What `session.brainState` says in a report: the status line is left out when the session shows none. */
export type BrainStateReport = Omit<BrainReporterStatus, 'line'> & { line?: string };

// ---- The brain's reporter routes: read and save (#1398, SPEC 13.11) ------------------------------

/** What an answer says of a memory beside its text: the reporter's frame names who wrote it, and says first when it is doubted (SPEC 13.7). */
export interface BrainAbout {
  kind: 'personal' | 'project';
  /** The project it belongs to, and null for a Global memory. */
  project: { id: number; name: string } | null;
  flagged: boolean;
  /** Who wrote the current version. The name is for display. */
  writtenBy: { kind: 'person' | 'agent' | 'request' | 'review'; name: string };
  weight: number;
}

type BrainMemoryType = 'user' | 'feedback' | 'project' | 'reference';
type BrainLinkKind = 'related' | 'supersedes';

/** `GET .../brain/memories/:memoryId` answers `{ ok: true, memory }`. A resource's content is not in it: it is read one at a time. */
export interface BrainMemory extends BrainAbout {
  id: string;
  type: BrainMemoryType;
  name: string;
  description: string;
  body: string;
  tags: string[];
  /** `size` is the length of the content in characters. */
  resources: { id: string; name: string; description: string; size: number }[];
  /** The current version, which a change names. */
  version: string;
  updatedAt: number;
  /** When someone last confirmed it is still true, and null for never (SPEC 13.2). */
  checkedAt: number | null;
  /** The linked memories the reader may read. `to` is a link this memory makes, `from` one made to it: `supersedes` `from` means the other replaces this one. */
  links: { kind: BrainLinkKind; direction: 'to' | 'from'; id: string; name: string; description: string }[];
  /** The memories that supersede this one. */
  supersededBy: string[];
}

/** `GET .../brain/memories/:memoryId/resources/:resourceId`: one resource of the current version. */
export interface BrainResourceAnswer extends BrainAbout {
  ok: true;
  memoryId: string;
  version: string;
  resource: { id: string; name: string; description: string; content: string };
}

/** A resource as a save writes it: with no `id` a new one; with the `id` of a current one, that one, and what is left out is kept. */
export interface BrainResourceInput {
  id?: string;
  name?: string;
  description?: string;
  content?: string;
}

/** A link a save makes from the memory saved to another of the person's own. */
export interface BrainLinkInput {
  kind: BrainLinkKind;
  id: string;
}

/** `POST .../brain/memories`: a new memory of the person's, in the session's project unless `global` is true. `anyway` creates it although similar ones exist. */
export interface BrainCreateRequest {
  type: BrainMemoryType;
  name: string;
  description: string;
  body: string;
  tags?: string[];
  resources?: BrainResourceInput[];
  links?: BrainLinkInput[];
  global?: boolean;
  anyway?: boolean;
}

/** `PUT .../brain/memories/:memoryId`: a change made from `version`. A field that is left out is kept; `resources`, when named, is the whole list. */
export interface BrainSaveRequest {
  version: string;
  type?: BrainMemoryType;
  name?: string;
  description?: string;
  body?: string;
  tags?: string[];
  resources?: BrainResourceInput[];
  links?: BrainLinkInput[];
}

/** One summary of the session-start load (#1430): the header and the words of a memory, never its body. */
export interface BrainLoadItem {
  id: string;
  kind: 'personal' | 'project';
  /** The project it belongs to, and null for a Global memory. */
  projectId: number | null;
  type: BrainMemoryType;
  state: 'active' | 'flagged';
  name: string;
  description: string;
  tags: string[];
  /** The person pinned it (a personal memory only): it leads the load. */
  pinned: boolean;
  weight: number;
  writtenBy: { kind: 'person' | 'agent' | 'request' | 'review'; name: string };
}

/**
 * `GET .../brain/load`: the summaries a `memory` mode session starts with, pinned first and then by weight, at most 200. `total` is how many the person may read in all, so the reporter can say how many it left out. In any
 * other mode `items` is empty and `mode` says which mode the session has.
 */
export interface BrainLoadAnswer {
  ok: true;
  mode: 'sync' | 'memory';
  project: { id: number; name: string } | null;
  items: BrainLoadItem[];
  total: number;
  /** In `memory` mode, set when this reporter's person asked it to list its memory files once (#1411, SPEC 13.12): the reporter uploads the list with `POST .../brain/sync/uploads` (`kind: import`) and the person approves it in the console. Never a reason to write a file. Absent from an older server and for a reporter nobody asked. */
  importAsked?: true;
}

export interface BrainSimilar {
  id: string;
  type: BrainMemoryType;
  name: string;
  description: string;
  tags: string[];
  global: boolean;
  flagged: boolean;
}

/** What a save answers: it was saved (`unlinked` names a link that could not be made), or a create was held back and nothing was written, with the memories the new one looks like. */
export type BrainSaveAnswer =
  | { ok: true; created: boolean; id: string; version: string; changed?: boolean; unlinked?: string[] }
  | { ok: true; created: false; similar: BrainSimilar[] };

/** The longest reason a trashed memory keeps: an agent's for its delete (#1697), or an Admin's (#1584). */
export const TRASH_REASON_MAX = 300;
/** What a delete with no reason is told, by the tool before it calls and by the server (#1697). */
export const DELETE_REASON_NEEDED = `A delete needs a reason: send "reason", one line of at most ${TRASH_REASON_MAX} characters that says why, with no secrets.`;

/**
 * `DELETE .../brain/memories/:memoryId?version=<id>` with `{ reason }` in the body: the memory goes to the trash, from the version named. Restoring it is its person's, in the console (#1402). `reason` is why the agent deletes it
 * (#1697): one line of 1 to `TRASH_REASON_MAX` characters with no secret, kept on the memory until it is restored. It is in the body and not the query because it is free text. Deleting one already there changes nothing and answers
 * the same, with the time of the first delete.
 */
export interface BrainDeleteAnswer {
  ok: true;
  id: string;
  trashedAt: number;
}

/** `POST .../brain/memories/:memoryId/checked`, with no body: a memory of the person's is recorded as still true. */
export interface BrainCheckedAnswer {
  ok: true;
  id: string;
  checkedAt: number;
}

// ---- Responding (#206, SPEC 5.3, 6.2, 7.1) --------------------------------------------------

/** The reporter's `respond` option: what this session accepts from Podium. */
export type RespondLevel = 'off' | 'questions' | 'questions-and-plans' | 'everything';
export const RESPOND_LEVELS: readonly RespondLevel[] = ['off', 'questions', 'questions-and-plans', 'everything'];

/** One kind of answer a session can take from Podium. */
export type RespondKind = 'question' | 'plan-approve' | 'plan-feedback' | 'permission' | 'message' | 'command';
export const RESPOND_KINDS: readonly RespondKind[] = ['question', 'plan-approve', 'plan-feedback', 'permission', 'message', 'command'];

/** Why a kind the level allows is missing from `accepts`. `no-reply-in-place` removes no kind: the session takes no typed reply in place of a question's answer (#968). */
export type RespondLimit = 'no-permission-hooks' | 'not-interactive' | 'no-reply-in-place';
export const RESPOND_LIMIT_NAMES: readonly RespondLimit[] = ['no-permission-hooks', 'not-interactive', 'no-reply-in-place'];

/** The kinds each level allows. Each level allows what the one before it does. */
export const LEVEL_KINDS: Record<RespondLevel, readonly RespondKind[]> = {
  off: [],
  questions: ['question', 'message'],
  'questions-and-plans': ['question', 'message', 'plan-approve', 'plan-feedback'],
  everything: ['question', 'message', 'plan-approve', 'plan-feedback', 'permission', 'command'],
};

/** Whether and how far a session can be answered from Podium (Report.session.respond). */
export interface RespondInfo {
  level: RespondLevel;
  /** What the session takes now: the level's kinds, less what `limits` removes; empty while the activityFeed option is off. */
  accepts: RespondKind[];
  limits: RespondLimit[];
}

/** The kinds a level allows once the limits are applied. */
export function acceptsFor(level: RespondLevel, limits: readonly RespondLimit[], activityFeed: boolean): RespondKind[] {
  if (!activityFeed || limits.includes('not-interactive')) return [];
  const drop: RespondKind[] = limits.includes('no-permission-hooks') ? ['plan-approve', 'permission'] : [];
  return LEVEL_KINDS[level].filter((k) => !drop.includes(k));
}

export type AskKind = 'question' | 'plan' | 'permission';

interface AskOption {
  label: string;
  description: string;
  preview: string | null;
}

export interface AskQuestion {
  question: string;
  header: string;
  multiSelect: boolean;
  options: AskOption[];
}

/**
 * One thing a session waits on its person for that Podium can answer. Its id is the tool call's `tool_use_id`.
 * Redacted by the reporter, and cut to RESPOND_LIMITS with a visible marker.
 */
export interface Ask {
  id: string;
  kind: AskKind;
  /** The loop that asked: set for a subagent's permission prompt; null for the main loop. */
  agentId: string | null;
  openedAt: number;
  questions?: AskQuestion[];
  plan?: { text: string; filePath: string | null };
  /** The tool and its arguments; `cut` when anything was cut off, and then Podium cannot allow it. */
  tool?: { name: string; input: Record<string, unknown>; cut: boolean };
}

export const RESPOND_LIMITS = {
  asks: 8,
  questions: 4,
  options: 4,
  question: 1000,
  header: 40,
  label: 200,
  description: 1000,
  preview: 4000,
  plan: 40_000,
  toolInput: 20_000,
  /** A typed answer, a deny reason, a close's answer summary. */
  answer: 2000,
  /** A message, a reply in place of an answer, plan feedback. */
  message: 20_000,
  /** Messages and commands waiting for one session. */
  deliveries: 20,
  /** The longest a held request for an answer waits, in seconds ($.http.fetch gives up at 30). */
  holdSeconds: 20,
} as const;

/** True when a question has more options than Podium carries. Such a question is left to the terminal by every harness, never cut to the first few (#1012). */
export const tooManyOptions = (count: number): boolean => count > RESPOND_LIMITS.options;

/** What a delivery carries. `reply` is a message sent in place of an answer. */
export type DeliveryKind = 'question' | 'reply' | 'plan-approve' | 'plan-feedback' | 'allow-once' | 'deny' | 'message' | 'command';

/** One question's answer by position: the chosen options' indexes, a typed answer, or null for skipped. */
export type QuestionAnswer = { options: number[] } | { text: string } | null;

export type PlanMode = 'auto' | 'acceptEdits' | 'default';
export const PLAN_MODES: readonly PlanMode[] = ['auto', 'acceptEdits', 'default'];

export type PodiumCommand = 'clear' | 'compact';

/** One answer or message sent from Podium, as the server hands it to the mod. */
export interface Delivery {
  id: string;
  /** The ask it answers; null for a message or a command. */
  askId: string | null;
  /** Who sent it: a person's name, or `Admin` for the admin secret. */
  by: string;
  at: number;
  kind: DeliveryKind;
  answers?: QuestionAnswer[];
  mode?: PlanMode;
  text?: string;
  command?: PodiumCommand;
  /** Set on a message that is the owner's own Chat Direct Message to this agent (#1034): the agent may answer it in the thread with `podium_send` to `person:<by>`. Older reporters ignore it. */
  chat?: true;
  /** Set on a message from an `@` in a Chat channel (#1034), to a session whose reporter has peer tools: the channel's name (`General` or `My group`). The reporter adds where to read what was said around it. Older reporters ignore it. */
  channel?: string;
  /** Set on a message written in a Direct Message of people and agents (#1299): that conversation's id. The agent answers it with `podium_send` to `convo:<id>`, because `person:<name>` names a person and may be in several conversations with the agent. Older reporters ignore it. */
  convo?: string;
  /** Where a message was written (#1251): `chat` is the owner's own Chat message to this agent, `channel` an `@` in a Chat channel, `console` the session page's message box. Set on every message from a server that frames them; a reporter that finds it absent keeps the text as it was. */
  via?: 'chat' | 'channel' | 'console';
  /** Set on a message an Administrator sent to a person's session after the person allowed it (#1251). `owner` is that person. */
  admin?: true;
  owner?: string;
}

/** What became of a delivery, as the mod reports it. */
export type DeliveryResult = 'took' | 'queued' | 'not-taken' | 'refused' | 'closed';
export const DELIVERY_RESULTS: readonly DeliveryResult[] = ['took', 'queued', 'not-taken', 'refused', 'closed'];

/** How an ask closed without an answer from Podium. */
export type AskCloseOutcome = 'terminal' | 'closed' | 'ended';

export interface AskClose {
  outcome: AskCloseOutcome;
  at: number;
  /** A short summary of the terminal's answer: a question's answers joined with "; ", `No, keep planning`, `allowed` or `denied`. */
  answer?: string | null;
  /** True for a plan approved in the terminal (which mode is not known). */
  planApproved?: boolean;
}

// ---- Orchestrator messaging (#347, SPEC 5.3, 6.2, 7.7) --------------------------------------

export const PEER_LIMITS = {
  /** The longest message the server takes; the Admin's limit is at most this. */
  message: 20_000,
  /** An orchestrator's reason when it asks for a right. */
  reason: 1000,
  /** A `to` address, `name@machine`. */
  address: 200,
  /** Peer deliveries in one reply. */
  deliveries: 20,
  /** Open requests in one reply. */
  requests: 20,
  /** The OS string in a report. */
  os: 80,
} as const;

/** A right one reporter has to another: none, can see, can send with approval (`ask`), can send. Sending includes seeing. */
export type PeerLevel = 'none' | 'see' | 'ask' | 'send';
export const PEER_LEVELS: readonly PeerLevel[] = ['none', 'see', 'ask', 'send'];

/** One orchestrator, as a message names its sender. */
export interface PeerParty {
  name: string;
  machine: string;
  owner: string;
  /** The sender's short session id, for `name@machine#id`; absent from a server older than #500. */
  id?: string;
  /**
   * True when `name` is a person, not an orchestrator (#1034): another person who wrote to this one's agent through Podium Chat, with their owner's say-so.
   * Then `machine` is empty and `owner` is the person who owns this session, so the frame can say the text is not theirs.
   */
  person?: boolean;
}

/**
 * Something for this session's orchestrator from the messaging side, in the report reply. `message` is another
 * orchestrator's text, to be framed by the mod (SPEC 5.3); `notice` is Podium's own sentence about one of this
 * orchestrator's messages or requests (dropped, declined, answered), with `from` null. Its result goes to the peer
 * result route, never responding's.
 */
export interface PeerDelivery {
  id: string;
  kind: 'message' | 'notice';
  at: number;
  from: PeerParty | null;
  text: string;
}

/**
 * What every notice that tells an orchestrator a direct message it was in has ended begins with (#1283). The server writes it and every reporter reads it, so a
 * reporter turns that one notice into a turn in Podium's own words (the agent must not continue the conversation or open a new one) while any other notice stays a log line.
 */
export const ENDED_NOTICE_MARK = 'A direct message you were in has ended.';

/** What became of a peer delivery, as the mod reports it. */
export type PeerResult = 'took' | 'queued' | 'refused';
export const PEER_RESULTS: readonly PeerResult[] = ['took', 'queued', 'refused'];

/** A request the owner answers: an Admin's proposed right, an orchestrator's request for one, a message waiting for approval. */
export type PeerRequestKind = 'proposal' | 'access' | 'message';

/** How an owner answers a request: allow a proposal or an access request, deliver a message, or decline either. */
export type PeerAnswer = 'allow' | 'decline' | 'deliver';
export const PEER_ANSWERS: readonly PeerAnswer[] = ['allow', 'decline', 'deliver'];

/** One open request, as the owner's sessions on the machine it concerns are told of it. A reporter is named by its machine, an orchestrator by its name too. */
export interface PeerRequest {
  id: string;
  kind: PeerRequestKind;
  at: number;
  /** The reporter that would get the right, or the sender of a message. */
  from: { machine: string; name: string | null };
  /** The reporter the right is to, or the receiver of a message. */
  to: { machine: string; name: string | null };
  /** The right proposed or asked for; null for a message. */
  level: PeerLevel | null;
  /** Who asked: `Admin` for a proposal, the orchestrator's name for an access request or a message. */
  by: string;
  /** An orchestrator's reason, for an access request. */
  reason: string | null;
  /** The message's text, for a message waiting for approval. */
  text: string | null;
}

/**
 * A callout for this session's person (#1034): an Admin started reading, or paused, resumed or removed all messages of, one of their Podium conversations.
 * One content-free sentence naming the Admin, never any message text. The server hands the same one over for a few minutes; `id` lets the mod show it once.
 * It is for the person only: a mod shows it as a toast and a transcript line and never submits it to the model. Not gated by the `peers` option.
 */
export interface AdminNotice {
  id: string;
  at: number;
  text: string;
  /** The id of an earlier line this one takes the place of (#1460): a read's "read on" line names its "is reading" one. A reporter takes the earlier one down where it can, and never shows it after this one. */
  replaces?: string;
  /** Where a time is in `text` (#1434): `text.slice(span[0], span[1])` is the time as the server told it, in UTC, and `at` is the instant. A reporter that knows it tells the time in its machine's local time; one that does not shows `text` as it is. */
  span?: [number, number];
  /** How the console grades the notice (#1686). Only `info` may fold into a count, here or on OpenCode's board. Absent (an Admin's stop, a read that ended, an older server): it never folds. */
  severity?: 'info' | 'warning' | 'critical';
  /** The count line of a long reply for a reporter that keeps only 8 of it (#1686). The transport skips it. */
  legacy?: true;
}

/**
 * Session recording (#353, SPEC 6.4 "Session recording"). Everything an orchestrator and the agents under it do, whole, for
 * troubleshooting. Three yes answers are needed before anything leaves the machine: the Admin's `session-recording` flag,
 * a choice by the session's owner or an Admin, and the reporter's `sessionRecording` option (off by default).
 */
export const RECORDING_KINDS = ['prompt', 'text', 'tool', 'result', 'thinking', 'clear', 'compact', 'decision', 'gap', 'stopped', 'limit'] as const;
/**
 * What one recorded entry is. The mod writes `prompt` (a task prompt, a person's prompt or a message from Podium), `text` (what the
 * model wrote), `tool` (a call with its whole input), `result` (that call's whole output, `name` the tool, `failed` when it failed),
 * `thinking` (a mark where the model thought; its text is not available, see SPEC 6.4), `clear` and `compact` (the transcript was
 * emptied or compacted; `by` when Podium ran it), `decision` (an answer or approval sent from Podium and taken by the harness: `name`
 * is `question`, `plan` or `permission`, `callSeq` the call it answers, `by` who sent it, `failed` when it refused: a deny, a plan sent
 * back) and `gap` (`lost` entries never reached the server). The server writes `stopped` and `limit` itself.
 */
export type RecordingKind = (typeof RECORDING_KINDS)[number];

/** One recorded entry, as the mod sends it. `(loop, seq)` is the entry's identity: a resend of an entry the server holds is dropped. */
export interface RecordingEntry {
  /** The loop it belongs to: `@orchestrator` (MAIN_LOOP) or an agent id. */
  loop: string;
  /** Counts up from 1 per session and loop, assigned by the mod when the entry happens. */
  seq: number;
  /** When it happened on the machine, epoch ms. */
  at: number;
  kind: RecordingKind;
  /** The whole text, redacted on the machine and cut at RECORDING_LIMITS.text with a visible marker. An empty string for `thinking`, `clear`, `compact` and `gap`. */
  text: string;
  /** The tool's name, for `tool` and `result`. */
  name?: string;
  /** The `seq` of the `tool` entry a `result` answers, in the same loop. */
  callSeq?: number;
  /** A `result` of a call that failed. */
  failed?: boolean;
  /** The text was cut at the limit. */
  cut?: boolean;
  /** For `gap`: how many entries of this loop were dropped on the machine (the queue was full during an outage). */
  lost?: number;
  /** For `decision`, `clear` and `compact`: who sent it from Podium. Taken from the mod for these kinds only; a `prompt` is marked by the server (SPEC 6.4). */
  by?: string;
}

/** What one request to the recording route carries. The mod splits a larger backlog so each request stays within RECORDING_LIMITS.bodyBytes. */
export interface RecordingBatch {
  v: 1;
  sentAt: number;
  /** Oldest first. At most RECORDING_LIMITS.entries. */
  entries: RecordingEntry[];
}

export const RECORDING_STATES = ['off', 'recording', 'stopped', 'limit'] as const;
/** `off`: nothing is chosen. `recording`: capturing. `stopped`: capture ended and what was recorded is kept. `limit`: the per-session cap or the disk budget stopped it. */
export type RecordingState = (typeof RECORDING_STATES)[number];

/** Which cap stopped a recording. */
export type RecordingLimit = 'session' | 'budget';

/** The three yes answers. Capture needs all three. */
interface RecordingConsent {
  /** The Admin's `session-recording` flag is on and the server has authentication on. */
  admin: boolean;
  /** Someone with the right (the session's owner or an Admin) chose to record this session. */
  chosen: boolean;
  /** The session's last report said the `sessionRecording` option is on. */
  owner: boolean;
}

/**
 * The consent state in a report's reply (`recording`) and in a batch's. The mod captures only while `state` is `recording` and
 * every `consent` answer is true, and only the loops in `loops`. When `chosen` is true but `owner` is false it captures nothing and
 * tells the owner so in the terminal. It is sent in every reply while a recording is chosen or kept, and `state: "off"` otherwise.
 */
export interface RecordingGrant {
  state: RecordingState;
  consent: RecordingConsent;
  /** The loops to capture (`@orchestrator` or agent ids). A loop that starts later under a recorded session is not in it until chosen. */
  loops: string[];
  limit: RecordingLimit | null;
  /** Who chose it (a person's name, or `Admin`), for the terminal text and the notice. */
  startedBy: string | null;
  startedAt: number | null;
  /** Who stopped it and when, once `state` is `stopped`. */
  stoppedBy: string | null;
  stoppedAt: number | null;
  /** When the oldest part still kept goes, epoch ms; null when nothing is kept. */
  keptUntil: number | null;
  /** The recording's size so far, in bytes. */
  bytes: number;
}

/** Limits for session recording. Sizes were set from a simulated-traffic measurement (#353, SPEC 6.4 "Measured write load"); the Admin's values are in RECORDING_DEFAULTS. */
export const RECORDING_LIMITS = {
  /** Entries in one batch. */
  entries: 200,
  /** Characters of one entry's text; the mod's cut-off marker comes on top (room for it is added on the server). */
  text: 100_000,
  /** Serialized bytes of one batch, below the 512 KB body limit with room for JSON escaping. */
  bodyBytes: 480_000,
  /** Bytes the mod queues while the server cannot be reached. Past it the oldest entries go and a `gap` entry says how many. */
  queueBytes: 8_000_000,
  /** Rows of one replay page, and the most a request may ask for. */
  page: 200,
} as const;

/** What the Admin sets, one JSON row `recording_settings` in `settings`. Defaults set from measurement (#353). */
export interface RecordingSettings {
  /** How long each part is kept, counted from when it was recorded. */
  keepHours: number;
  /** Disk budget for all recordings, in megabytes. At this size every recording stops, and a new one needs room for one more request (SPEC 7.7). */
  budgetMb: number;
  /** Limit for one session, in megabytes. A recording stops when its session reaches it. */
  sessionMb: number;
}
export const RECORDING_DEFAULTS: RecordingSettings = { keepHours: 6, budgetMb: 4096, sessionMb: 512 };
/** Whole numbers. `keepHours` is at most 7 days. */
export const RECORDING_RANGES = { keepHours: { min: 1, max: 168 }, budgetMb: { min: 64, max: 102_400 }, sessionMb: { min: 8, max: 4096 } } as const;

/** What a person with the right sends to start (or change) a recording: the loops to record from now on. Nothing before it is kept. */
export interface RecordingStartRequest {
  loops: string[];
}

/**
 * One stored entry as the replay reads it. `n` is the server's order; the server's own `stopped` and `limit` entries carry `by`.
 * `seq` is the entry's own number within its loop (the mod's, from 1; 0 and below for a mark the server wrote), which a result's
 * `callSeq` names.
 */
export interface RecordingRow {
  n: number;
  seq: number;
  loop: string;
  at: number;
  kind: RecordingKind;
  text: string;
  name?: string;
  callSeq?: number;
  failed?: boolean;
  cut?: boolean;
  lost?: number;
  by?: string | null;
}

/** A loop the layer and the replay's loop filter name, with whether it is recorded. */
export interface RecordingLoopInfo {
  loop: string;
  name: string;
  recorded: boolean;
}

/** One page of a replay, oldest first: the newest `RECORDING_LIMITS.page` rows, then older ones with `before` = `olderBefore`. */
export interface RecordingPage {
  entries: RecordingRow[];
  /** The `n` to pass as `before` for the next older page, or null. */
  olderBefore: number | null;
  total: number;
  grant: RecordingGrant;
  loops: RecordingLoopInfo[];
  /** The session's owner, for the refusal a viewer who may not read it is shown. */
  owner: string | null;
  /** The owner's `people.id` (#1291), which decides who the owner is: `owner` is only the name shown. Null for a session owned by the admin secret or by a person since deleted; absent from an older server, which a reader treats as null. */
  ownerId?: number | null;
}

/** A row of the Admin's Recordings table. */
export interface RecordingAdminRow {
  sessionId: string;
  name: string;
  owner: string | null;
  startedBy: string | null;
  state: RecordingState;
  limit: RecordingLimit | null;
  /** How many loops are recorded, and a short label such as "orchestrator and 3 agents". */
  loops: number;
  label: string;
  bytes: number;
  keptUntil: number | null;
}

/**
 * What everyone sees of a recording (#353): the card's band and the orchestrator page's layer. State, who started it, which loops
 * and when it goes; never any text. `SessionView.recording` is this, or null when nothing is chosen or kept.
 */
export interface RecordingView {
  state: Exclude<RecordingState, 'off'>;
  limit: RecordingLimit | null;
  startedBy: string | null;
  startedAt: number | null;
  stoppedBy: string | null;
  stoppedAt: number | null;
  keptUntil: number | null;
  bytes: number;
  /** Every loop of the session, with whether it is recorded; the layer names both groups in words. */
  loops: RecordingLoopInfo[];
  /** Whether the reporter's `sessionRecording` option is on. False while the recording is chosen means nothing is being captured. */
  ownerAllows: boolean;
}

/** Why the server let go of a held message, as its sender is told: the log rows and Traffic's delivery words (#467). */
export const PEER_DROP_WORDS: Record<string, string> = {
  'receiver-ended': 'the receiver ended first',
  'session-deleted': 'a session was deleted',
  'link-removed': 'the link was removed',
  'messaging-off': 'orchestrator messaging was turned off',
  refused: 'the receiving reporter refused it',
};
