// The in-memory model of one session, and the pure reducers the hooks feed it (SPEC 5.3, 5.6).
// Every reducer returns a new state and leaves its input alone. No `$` here, and nothing UI: a pane
// added later can read this state as it is.
import {
  buildFailure,
  candidateFrom,
  classify,
  evidence,
  excerpt,
  fullText,
  cap,
  clip,
  whole,
  type EndReason,
  type FailureCandidate,
} from '../../core/failures.ts';
import { compactWindowFor, costOf, shortName, windowOf } from './models.ts';
import { effectiveWindow } from '../../core/contextFill.ts';
import { assignOwners, emptyPlan, setTitle, taskCreate, taskUpdate, todoWrite, type PlanState } from '../../core/plan.ts';
import { askEndedEvent, bumpStat, callEndedEvent, copyStats, MAX_TOOL_NAMES } from '../../core/toolStats.ts';
import { waitOf } from '../../core/background.ts';
import { backgroundSummary, MAIN_LOOP,type ToolStat, type ActivityEntry, type ActivityEvent, type AgentStatus, type BackgroundKind, type BackgroundTask, type BackgroundWait, type Effort, type Failure, type FilesReport, type GitInfo, type ModelUsage, type RateLimit } from '../../core/protocol.ts';

const BLOWOUT_DEDUP_MS = 2000;
/** An automatic compaction counts as a blowout only when the context was at least this full (#803). Claude Code also compacts early, after a quiet stretch. */
export const AUTO_COMPACT_BLOWOUT_FILL = 0.8;
const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const EVENT_QUEUE_MAX = 500;
/** Nothing changed yet (also what a session that is not in a repository reports). */
export const NO_FILES: FilesReport = { files: [], total: 0, added: 0, removed: 0, since: 'start' };
const PLAN_TOOL = 'mcp__podium-reporter__plan';
/** Activity entries a watched loop keeps (#118). */
export const ACTIVITY_KEPT = 20;

interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  /** Where Claude Code gives it: the cache writes split by how long the cache entry lives. */
  cache_creation?: { ephemeral_5m_input_tokens?: number; ephemeral_1h_input_tokens?: number } | null;
  model?: string;
}

/** A request whose prompt (input + cache reads + cache writes) is over this is priced at a model's long-prompt tier. */
const LONG_PROMPT_TOKENS = 100_000;

const usageKey = (model: string, tier: 'std' | 'long') => `${model}\u0000${tier}`;

/** Adds one request's tokens to a loop's per-model, per-tier totals (issue #117). The server prices them. */
function addUsage(usage: Record<string, ModelUsage> | undefined, model: string | null, u: Usage): Record<string, ModelUsage> {
  const prior = usage ?? {};
  if (!model) return prior;
  const input = whole(u.input_tokens || 0);
  const cacheRead = whole(u.cache_read_input_tokens || 0);
  const written = whole(u.cache_creation_input_tokens || 0);
  // The 1-hour part, when Claude Code says; the rest of the cache writes is the 5-minute rate.
  const hour = Math.min(written, Math.max(0, whole(u.cache_creation?.ephemeral_1h_input_tokens || 0)));
  const tier = input + cacheRead + written > LONG_PROMPT_TOKENS ? 'long' : 'std';
  const key = usageKey(model, tier);
  const was = prior[key]?.tokens ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  return {
    ...prior,
    [key]: {
      model,
      tier,
      tokens: {
        input: was.input + input,
        output: was.output + whole(u.output_tokens || 0),
        cacheRead: was.cacheRead + cacheRead,
        cacheWrite: was.cacheWrite + (written - hour),
        cacheWrite1h: was.cacheWrite1h + hour,
      },
    },
  };
}

/** Folds several loops' totals into one list, one row per model and tier, in a stable order. */
export function mergeUsage(...sets: (Record<string, ModelUsage> | undefined)[]): ModelUsage[] {
  const out = new Map<string, ModelUsage>();
  for (const set of sets) {
    for (const row of Object.values(set ?? {})) {
      const key = usageKey(row.model, row.tier);
      const was = out.get(key)?.tokens;
      out.set(key, {
        model: row.model,
        tier: row.tier,
        tokens: {
          input: (was?.input ?? 0) + row.tokens.input,
          output: (was?.output ?? 0) + row.tokens.output,
          cacheRead: (was?.cacheRead ?? 0) + row.tokens.cacheRead,
          cacheWrite: (was?.cacheWrite ?? 0) + row.tokens.cacheWrite,
          cacheWrite1h: (was?.cacheWrite1h ?? 0) + row.tokens.cacheWrite1h,
        },
      });
    }
  }
  return [...out.values()].sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : a.tier < b.tier ? -1 : a.tier > b.tier ? 1 : 0));
}

export interface LoopStats {
  model: string | null;
  effort: Effort | null;
  ctxTokens: number | null;
  window: number | null;
  tokens: Tokens;
  /** Tokens per model and prompt-size tier, for the server to price (issue #117). */
  usage: Record<string, ModelUsage>;
  cost: number;
  /** Model requests seen. */
  steps: number;
  toolCalls: number;
  /** Finished calls per tool name; at most MAX_TOOL_NAMES distinct names. */
  toolCounts: Record<string, number>;
  /** What each tool did beyond being called (#721): failed calls, permission asks and call lengths; the same names as toolCounts, at most MAX_TOOL_NAMES. */
  toolStats: Record<string, ToolStat>;
  lastTool: string | null;
  /** When the loop last took a step or ran a tool; read to say how long it was quiet before a compaction (#803). */
  lastActiveAt: number | null;
  skills: string[];
  blowouts: number;
  blowTimes: number[];
  lastStopReason: string | null;
  candidate: FailureCandidate | null;
  failedCalls: Record<string, number>;
  reads: Record<string, number>;
  /** The loop's last 20 activity entries (#118), oldest first. Empty unless the loop is watched. */
  activity: ActivityEntry[];
}

export interface AgentState extends LoopStats {
  id: string;
  parentId: string | null;
  kind: 'subagent' | 'fork' | 'teammate';
  type: string;
  name: string | null;
  description: string;
  effortSource: 'requested' | 'observed' | 'inherited' | 'unknown';
  status: AgentStatus;
  startedAt: number;
  endedAt: number | null;
  promptExcerpt: string;
  answerExcerpt: string | null;
  /** The whole redacted text, kept so the `fullPrompts` option can send it; null until known. */
  promptText: string | null;
  answerText: string | null;
  /** The current text has gone out in an accepted report; it is not sent again. */
  promptSent: boolean;
  answerSent: boolean;
  failure: Failure | null;
  toolUseId: string | null;
  /** Its turn ended while a shell or monitor of its own ran, and it has not worked since (#1267). It stays `running`. */
  stopped?: boolean;
  /** What the last feed row for that wait said it waits on ("1 shell"); null or absent when there is none. */
  waitSummary?: string | null;
}

interface PendingSpawn {
  effort: Effort | null;
  model: string | null;
  subagentType: string | null;
  description: string | null;
  name: string | null;
  at: number;
}

/** One background shell or monitor a loop started (#897). Pure data: the file it prints to is read by the register module, which patches what it found back with `bgFile`. */
export interface BgTask {
  id: string;
  kind: 'shell' | 'monitor';
  /** The agent that started it; null for the orchestrator. */
  agentId: string | null;
  /** The whole command as Claude Code gave it (a Monitor's command, for a monitor). */
  command: string;
  /** The call's or the hook's description of the task; absent when neither gave one. */
  description?: string;
  /** A call of `agentId`'s loop started it, so the owner is known and not guessed from a hook's session-wide list: only such a task holds an agent (#1267). */
  owned?: boolean;
  /** When the reporter first saw it: Claude Code reports no start time. */
  startedAt: number;
  exited: boolean;
  /** When the reporter first saw it had ended; null while it runs. */
  endedAt: number | null;
  /** From the `[exited with code N]` line its output file ends with; null while it runs and for one that ended without one. */
  exitCode: number | null;
  /** The output file's last change, as last read; null before the first read or while it has printed nothing. */
  lastOutputAt: number | null;
  /** The newest output, only while the loop's output switches are on; null otherwise. */
  output: string | null;
  outputCutAtStart: boolean;
  /** Read after it exited, so a finished task is not read again. */
  settled: boolean;
}

export interface SessionState {
  id: string;
  startedAt: number;
  cwd: string;
  projectRoot: string | null;
  repoName: string | null;
  /** The repository named by the `origin` remote, or null (#1396). */
  originRepo: string | null;
  git: GitInfo | null;
  /** The commit HEAD was at when the session began; the files list is the diff against it. */
  gitBase: string | null;
  files: FilesReport;
  /** Whether any client is attached; null until the roster has been read. */
  attached: boolean | null;
  status: 'running' | 'waiting' | 'done';
  /** The main loop is between turns (waiting for the person). */
  mainIdle: boolean;
  waitReason: 'permission' | 'input' | null;
  waitNote: string | null;
  /** The loop whose permission prompt `waitReason` holds: an agent id, or null for the main loop (#1252). */
  waitAgentId: string | null;
  /** Background work or a scheduled wake-up the idle main loop is waiting on (#119); null when none. */
  background: BackgroundWait | null;
  endReason: string | null;
  resumeId: string | null;
  ended: boolean;
  main: LoopStats;
  /** The main loop's context as the status line reads it (preferred over step usage). */
  context: { tokens: number | null; window: number | null; percent: number | null };
  /** The window Claude Code compacts the main loop at, which can be under the model's own (#1561); absent or null when unknown. */
  compactWindow?: number | null;
  costUsd: number | null;
  rateLimits: RateLimit[];
  plan: PlanState;
  agents: Record<string, AgentState>;
  /** Agent ids in spawn order. */
  order: string[];
  /** Agents still running here that the engine's list stopped naming, by the time it first did not (#1262). Cleared when it names one again. */
  unlisted: Record<string, number>;
  /** Agent tool calls seen before (or after) their spawn, by tool_use_id. */
  pending: Record<string, PendingSpawn>;
  events: ActivityEvent[];
  evSeq: number;
  dirty: boolean;
  /** The loops the server last said someone is watching (agent ids, MAIN_LOOP for the main loop); always empty with the activityFeed option off. */
  watched: string[];
  /** The loops of `watched` the server's reply says a viewer has the feed open on (#431); a Bash call's output is read only for these. Empty with the activityOutput option off. */
  watchedOutput: string[];
  /** The loops of `watched` a viewer has the Background tab open on (#897); a task's whole command and output go out only for these, with the backgroundOutput option on. */
  watchedBackground: string[];
  /** The background shells and monitors this session's loops started (#897), at most 200, oldest first. */
  bg: BgTask[];
  /**
   * The folder Claude Code writes task output files in: the one a background Bash call's result named (#1157), else the one beside a hook payload's
   * `scratchpad_dir`; null until either is known (the output is then unavailable).
   */
  tasksDir: string | null;
  /** `tasksDir` came from a call's result, so a `scratchpad_dir` does not replace it. */
  tasksDirNamed: boolean;
}

function emptyLoop(model: string | null = null): LoopStats {
  return {
    model,
    effort: null,
    ctxTokens: null,
    window: null,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    usage: {},
    cost: 0,
    steps: 0,
    toolCalls: 0,
    toolCounts: {},
    toolStats: {},
    lastTool: null,
    lastActiveAt: null,
    skills: [],
    blowouts: 0,
    blowTimes: [],
    lastStopReason: null,
    candidate: null,
    failedCalls: {},
    reads: {},
    activity: [],
  };
}

export function newSession(i: { id: string; cwd: string; startedAt: number; model?: string | null }): SessionState {
  return {
    id: i.id,
    startedAt: whole(i.startedAt),
    cwd: i.cwd,
    projectRoot: null,
    repoName: null,
    originRepo: null,
    git: null,
    gitBase: null,
    files: NO_FILES,
    attached: null,
    status: 'waiting',
    mainIdle: true,
    waitReason: 'input',
    waitNote: null,
    waitAgentId: null,
    background: null,
    endReason: null,
    resumeId: null,
    ended: false,
    main: emptyLoop(i.model ?? null),
    context: { tokens: null, window: null, percent: null },
    costUsd: null,
    rateLimits: [],
    plan: emptyPlan,
    agents: {},
    order: [],
    unlisted: {},
    pending: {},
    events: [],
    evSeq: 0,
    dirty: true,
    watched: [],
    watchedOutput: [],
    watchedBackground: [],
    bg: [],
    tasksDir: null,
    tasksDirNamed: false,
  };
}

/** A fresh session under a new id (after /clear), keeping where it runs. */
export function resetForNewId(s: SessionState, id: string, startedAt: number): SessionState {
  const n = newSession({ id, cwd: s.cwd, startedAt: whole(startedAt), model: s.main.model });
  return { ...n, projectRoot: s.projectRoot, repoName: s.repoName, originRepo: s.originRepo, git: s.git, main: { ...n.main, effort: s.main.effort } };
}

// ---- helpers ------------------------------------------------------------------------------------

function asEffort(v: unknown): Effort | null {
  return typeof v === 'string' && (EFFORTS as readonly string[]).includes(v) ? (v as Effort) : null;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

/** Recomputes the session status from its parts. */
function withStatus(s: SessionState): SessionState {
  let status: SessionState['status'];
  let waitReason = s.waitReason;
  if (s.ended) {
    status = 'done';
    waitReason = null;
  } else if (s.waitReason === 'permission') status = 'waiting';
  else if (s.mainIdle && !Object.values(s.agents).some((a) => a.status === 'running' || a.status === 'queued')) {
    status = 'waiting';
    // Idle on background work or a wake-up is not a wait on the person (#119).
    waitReason = s.background ? null : 'input';
  } else {
    status = 'running';
    waitReason = null;
  }
  const waitNote = waitReason ? s.waitNote : null;
  return { ...s, status, waitReason, waitNote, dirty: true };
}

export function addEvent(s: SessionState, kind: ActivityEvent['kind'], agentId: string | null, text: string, t: number, data: Record<string, unknown> | null = null): SessionState {
  const n = s.evSeq + 1;
  const ev: ActivityEvent = { id: `${s.id}:${agentId ?? 'main'}:${kind}:${t}:${n}`, t, kind, agentId, text: clip(text.replace(/\s+/g, ' ').trim(), 240), data };
  const events = [...s.events, ev];
  return { ...s, evSeq: n, events: events.length > EVENT_QUEUE_MAX ? events.slice(-EVENT_QUEUE_MAX) : events, dirty: true };
}

/** Takes the events queued since the last call. */
export function drainEvents(s: SessionState): [SessionState, ActivityEvent[]] {
  return [{ ...s, events: [] }, s.events];
}

function loopOf(s: SessionState, agentId: string | null | undefined): LoopStats | undefined {
  return agentId ? s.agents[agentId] : s.main;
}

/** The window a loop's context fills: its own, held to the compaction window where that applies to it (#1561). */
function loopWindow(s: SessionState, agentId: string | null | undefined, loop: LoopStats): number | null {
  return effectiveWindow(loop.window ?? null, agentId ? compactWindowFor(loop.model, s.main.model, s.compactWindow) : s.compactWindow);
}

function putLoop(s: SessionState, agentId: string | null | undefined, loop: LoopStats): SessionState {
  if (!agentId) return { ...s, main: loop, dirty: true };
  const a = s.agents[agentId];
  if (!a) return s;
  return { ...s, agents: { ...s.agents, [agentId]: { ...a, ...loop } }, dirty: true };
}

function loopLabel(s: SessionState, agentId: string | null | undefined): string {
  if (!agentId) return 'on the orchestrator';
  const a = s.agents[agentId];
  return a ? `in “${a.description}”` : 'in an agent';
}

function agentLabel(a: Pick<AgentState, 'kind' | 'type' | 'model' | 'effort'>): string {
  return `${a.kind === 'fork' ? 'fork' : a.type} · ${shortName(a.model)}${a.effort ? ` ${a.effort}` : ''}`;
}

/** An agent the engine lists that this state has not seen spawn (a reload, a missed event). */
function placeholderAgent(id: string, now: number, over: Partial<AgentState> = {}): AgentState {
  return {
    ...emptyLoop(),
    id,
    parentId: null,
    kind: 'subagent',
    type: 'general-purpose',
    name: null,
    description: 'agent',
    effortSource: 'unknown',
    status: 'running',
    startedAt: now,
    endedAt: null,
    promptExcerpt: '',
    answerExcerpt: null,
    promptText: null,
    answerText: null,
    promptSent: false,
    answerSent: false,
    failure: null,
    toolUseId: null,
    ...over,
  };
}

// ---- identity -----------------------------------------------------------------------------------

export function setIdentity(
  s: SessionState,
  i: { cwd?: string | null; projectRoot?: string | null; repoName?: string | null; originRepo?: string | null; model?: string | null; startedAt?: number | null },
): SessionState {
  return {
    ...s,
    cwd: i.cwd ?? s.cwd,
    projectRoot: i.projectRoot === undefined ? s.projectRoot : i.projectRoot,
    repoName: i.repoName === undefined ? s.repoName : i.repoName,
    originRepo: i.originRepo === undefined ? s.originRepo : i.originRepo,
    startedAt: i.startedAt == null ? s.startedAt : whole(i.startedAt),
    main: i.model ? { ...s.main, model: i.model } : s.main,
    dirty: true,
  };
}

export function setGit(s: SessionState, git: GitInfo | null): SessionState {
  if (JSON.stringify(git) === JSON.stringify(s.git)) return s;
  return { ...s, git, dirty: true };
}

/** The changed-files list; a report is due only when it differs from the last one. */
export function setFiles(s: SessionState, files: FilesReport, base: string | null): SessionState {
  const same = JSON.stringify(files) === JSON.stringify(s.files);
  if (same && base === s.gitBase) return s;
  return { ...s, files, gitBase: base, dirty: s.dirty || !same };
}

/** Whether any client is attached; a report is due only when it changes. */
export function setAttached(s: SessionState, attached: boolean): SessionState {
  if (attached === s.attached) return s;
  return { ...s, attached, dirty: true };
}

// ---- turns --------------------------------------------------------------------------------------

export function turnStart(s: SessionState, agentId?: string): SessionState {
  // A subagent's turn is its own: what the orchestrator waits on stays (#1267).
  if (agentId) return withStatus(agentResumed(s, agentId));
  // A new turn means the background work (or the wake-up) that woke it is no longer what the session waits on.
  return withStatus({ ...s, mainIdle: false, background: null, waitReason: s.waitReason === 'permission' ? 'permission' : null });
}

/** An agent that had stopped on its own work is working again (#1267). */
function agentResumed(s: SessionState, agentId: string | undefined): SessionState {
  const a = agentId ? s.agents[agentId] : undefined;
  if (!a?.stopped) return s;
  return { ...s, agents: { ...s.agents, [a.id]: { ...a, stopped: false, waitSummary: null } }, dirty: true };
}

/**
 * What a stopped agent or fork waits on: its own running shells and monitors (#1267); null when it is working, is over, or nothing of its own runs.
 * The orchestrator's wait is `s.background`, which the Stop hook lists.
 */
export function agentWait(s: SessionState, a: AgentState): BackgroundWait | null {
  if (!a.stopped || a.status !== 'running') return null;
  return waitOf(s.bg.filter((t) => t.agentId === a.id && t.owned && !t.exited));
}

/** One feed row, naming the agent, each time what a stopped agent waits on changes (#1267), as the orchestrator's wait has (#119). */
export function noteAgentWaits(s: SessionState, now: number): SessionState {
  let out = s;
  for (const id of s.order) {
    const a = out.agents[id];
    if (!a?.stopped) continue;
    const wait = agentWait(out, a);
    const summary = wait ? backgroundSummary(wait) : null;
    if (summary === (a.waitSummary ?? null)) continue;
    out = { ...out, agents: { ...out.agents, [id]: { ...a, waitSummary: summary } } };
    if (summary) out = addEvent(out, 'wait', id, `waiting on background: ${summary}`, now);
  }
  return out;
}

export interface BackgroundInput {
  /** The Stop hook's background_tasks. */
  tasks: { id?: string; type?: string; status?: string; description?: string; command?: string }[];
  /** The Stop hook's session_crons; `nextAt` is when the schedule next fires, worked out by the caller. */
  crons: { id?: string; schedule?: string; recurring?: boolean; prompt?: string; nextAt?: number | null }[];
}

export const TASK_DONE = /^(completed|complete|done|failed|killed|stopped|cancelled|canceled|error)$/i;
const TASK_KINDS: Record<string, BackgroundKind> = { shell: 'shell', bash: 'shell', subagent: 'agent', agent: 'agent', monitor: 'monitor', workflow: 'workflow' };
/** Claude Code's artifact live-update watchers (#128): they run as long as the session does, so they are not work it waits on. */
export const ARTIFACT_WATCHER = /^live updates for artifact /i;
const MAX_BACKGROUND_TASKS = 20;
const BACKGROUND_DESC = 120;

/**
 * The Stop hook's list of work still in flight. Finished tasks are dropped. A shell's command never leaves the
 * machine: a task with no description is named by the first word of its command (never an NAME=value assignment), and no more.
 */
export function setBackground(s: SessionState, i: BackgroundInput, now: number): SessionState {
  const tasks: BackgroundTask[] = [];
  for (const t of i.tasks) {
    const status = t.status || 'running';
    if (TASK_DONE.test(status) || tasks.length >= MAX_BACKGROUND_TASKS) continue;
    const type = TASK_KINDS[(t.type ?? '').toLowerCase()] ?? 'other';
    if (type === 'monitor' && ARTIFACT_WATCHER.test((t.description ?? '').trim())) continue;
    // The first word that is not an NAME=value assignment, so an inline secret (API_KEY=...) is never kept.
    const word = (t.command ?? '').trim().split(/\s+/).find((w) => w !== '' && !w.includes('='))?.split('/').pop() ?? '';
    tasks.push({ type, description: clip((t.description ?? '').replace(/\s+/g, ' ').trim() || word || type, BACKGROUND_DESC), status: cap(status, 40) });
  }
  const times: number[] = [];
  let unreadable = false;
  for (const c of i.crons) {
    if (tasks.length >= MAX_BACKGROUND_TASKS) break;
    tasks.push({ type: 'wakeup', description: clip((c.prompt ?? '').replace(/\s+/g, ' ').trim() || 'scheduled wake-up', BACKGROUND_DESC), status: 'scheduled' });
    if (typeof c.nextAt === 'number') times.push(c.nextAt);
    else unreadable = true;
  }
  // One wake-up whose time cannot be read may fire first, so no time is better than a wrong one.
  const wakeAt = times.length && !unreadable ? Math.min(...times) : null;
  const background: BackgroundWait | null = tasks.length ? { tasks, wakeAt } : null;
  if (JSON.stringify(background) === JSON.stringify(s.background)) return s;
  let next: SessionState = { ...s, background };
  // The feed gets one row each time what it waits on changes, not one per Stop.
  if (background && (!s.background || backgroundSummary(background) !== backgroundSummary(s.background))) next = addEvent(next, 'wait', null, `waiting on background: ${backgroundSummary(background)}`, now);
  return withStatus(next);
}

/** What `/podium` prints for the background work the mod holds (#128): each entry's type, status and description. */
export function describeBackground(s: SessionState): string {
  const tasks = s.background?.tasks ?? [];
  if (!tasks.length) return 'Background work: none';
  return [`Background work (${tasks.length}):`, ...tasks.map((t) => `  ${t.type}, ${t.status}: ${t.description}`)].join('\n');
}

export interface StepInput {
  agentId?: string;
  model?: string | null;
  effort?: unknown;
  usage: Usage | null;
  stopReason: string | null;
}

/** One model request finished: model, observed effort, context, tokens, cost, and stop-reason blowouts. */
export function step(s0: SessionState, i: StepInput, now: number): SessionState {
  let s = s0;
  if (i.agentId && !s.agents[i.agentId]) {
    s = { ...s, agents: { ...s.agents, [i.agentId]: placeholderAgent(i.agentId, now, { model: i.model ?? null }) }, order: [...s.order, i.agentId] };
  }
  const loop = loopOf(s, i.agentId);
  if (!loop) return s;
  const u = i.usage;
  const model = u?.model || i.model || loop.model;
  const effort = asEffort(i.effort);
  const next: LoopStats = { ...loop, model: model ?? null, steps: loop.steps + 1, lastStopReason: i.stopReason, lastActiveAt: now };
  if (effort) next.effort = effort;
  if (u) {
    const t = { input: whole(u.input_tokens || 0), output: whole(u.output_tokens || 0), cacheRead: whole(u.cache_read_input_tokens || 0), cacheWrite: whole(u.cache_creation_input_tokens || 0) };
    next.tokens = { input: loop.tokens.input + t.input, output: loop.tokens.output + t.output, cacheRead: loop.tokens.cacheRead + t.cacheRead, cacheWrite: loop.tokens.cacheWrite + t.cacheWrite };
    next.usage = addUsage(loop.usage, model ?? null, u);
    next.cost = loop.cost + (costOf(t, model) ?? 0);
    next.ctxTokens = t.input + t.cacheRead + t.cacheWrite;
    next.window = windowOf(model);
  }
  s = putLoop(s, i.agentId, next);
  if (i.agentId && effort) {
    const a = s.agents[i.agentId]!;
    if (a.kind !== 'fork') s = { ...s, agents: { ...s.agents, [a.id]: { ...a, effortSource: 'observed' } } };
  }
  if (!i.agentId && effort) s = { ...s, main: { ...s.main, effort } };
  if (i.stopReason === 'model_context_window_exceeded') s = blowout(s, i.agentId ?? null, 'window-exceeded', now, next.ctxTokens, null);
  else if (i.stopReason === 'compaction') s = blowout(s, i.agentId ?? null, 'server-compaction', now, next.ctxTokens, null);
  return s;
}

/**
 * Counts a blowout on a loop. A second signal for the same loop within 2 s (a window-exceeded stop
 * followed by the auto-compaction it triggers) is the same blowout and only adds detail.
 */
export function blowout(s: SessionState, agentId: string | null, kind: string, now: number, tokensBefore: number | null, tokensAfter: number | null, extra: Record<string, unknown> = {}): SessionState {
  const loop = loopOf(s, agentId);
  if (!loop) return s;
  const last = loop.blowTimes[loop.blowTimes.length - 1];
  if (last !== undefined && now - last < BLOWOUT_DEDUP_MS) return s;
  const n = loop.blowouts + 1;
  const ctx = tokensAfter !== null && loop.window ? tokensAfter : loop.ctxTokens;
  let next = putLoop(s, agentId, { ...loop, blowouts: n, blowTimes: [...loop.blowTimes, now].slice(-20), ctxTokens: ctx });
  const window = loopWindow(s, agentId, loop);
  const after = tokensAfter !== null && window ? `, compacted to ${Math.round((tokensAfter / window) * 100)}%` : '';
  // The window and the fill are recorded so a blowout that fired with the context far from full can be told apart (#687).
  next = addEvent(next, 'blow', agentId, `context window exceeded (blowout #${n}) ${loopLabel(s, agentId)}${after}`, now, {
    kind,
    tokensBefore,
    tokensAfter,
    window,
    percent: fillPercent(window, tokensBefore),
    ...extra,
  });
  return next;
}

export interface CompactInput {
  agentId?: string;
  trigger: string;
  tokensBefore?: number;
  tokensAfter?: number;
}

/** The whole-number percent of the window a context of `tokens` fills, or null when the window or the count is unknown. */
function fillPercent(window: number | null, tokens: number | null | undefined): number | null {
  return window && tokens != null ? Math.round((tokens / window) * 100) : null;
}

/**
 * A compaction ran. An automatic one is a blowout when the context was at least AUTO_COMPACT_BLOWOUT_FILL full or its fill is
 * unknown; an earlier one (Claude Code compacts after a quiet stretch too) is only an event, like a manual or a plugin's (#803).
 */
export function compaction(s: SessionState, input: CompactInput, now: number): SessionState {
  const i: CompactInput = { ...input, ...(typeof input.tokensBefore === 'number' && Number.isFinite(input.tokensBefore) ? { tokensBefore: whole(input.tokensBefore) } : {}), ...(typeof input.tokensAfter === 'number' && Number.isFinite(input.tokensAfter) ? { tokensAfter: whole(input.tokensAfter) } : {}) };
  const loop = loopOf(s, i.agentId);
  const idleMs = loop?.lastActiveAt != null ? Math.max(0, now - loop.lastActiveAt) : null;
  const window = loop ? loopWindow(s, i.agentId, loop) : null;
  if (i.trigger === 'auto') {
    const fill = window && typeof i.tokensBefore === 'number' && Number.isFinite(i.tokensBefore) ? i.tokensBefore / window : null;
    const last = loop?.blowTimes[loop.blowTimes.length - 1];
    // A fill we can read below the threshold is not a blowout, unless it is the tail of one just counted (a window-exceeded stop).
    const early = fill !== null && fill < AUTO_COMPACT_BLOWOUT_FILL && !(last !== undefined && now - last < BLOWOUT_DEDUP_MS);
    if (!early) return blowout(s, i.agentId ?? null, 'auto-compact', now, i.tokensBefore ?? null, i.tokensAfter ?? null, { idleMs });
  }
  if (i.trigger === 'auto' || i.trigger === 'manual' || i.trigger === 'plugin') {
    const next = loop && i.tokensAfter !== undefined ? putLoop(s, i.agentId, { ...loop, ctxTokens: i.tokensAfter }) : s;
    const percent = fillPercent(window, i.tokensBefore);
    const what = i.trigger === 'auto' ? `auto-compacted${percent === null ? '' : ` at ${percent}%`}` : `${i.trigger === 'manual' ? 'manual' : 'plugin'} compaction`;
    return addEvent(next, 'compact', i.agentId ?? null, `${what} ${loopLabel(s, i.agentId)}`, now, {
      ...(i.trigger === 'auto' ? { trigger: 'auto', window, percent, idleMs } : {}),
      tokensBefore: i.tokensBefore ?? null,
      tokensAfter: i.tokensAfter ?? null,
    });
  }
  return s;
}

export interface CompleteInput {
  agentId?: string;
  reason: EndReason;
  answer?: string;
}

/** A loop's turn ended. Main loop: idle. Agent: done, aborted or failed with a failure record. */
/** A new answer text, to be sent again even if an earlier one already went out. */
function answerText(answer: string): { answerText: string | null; answerSent: boolean } {
  return { answerText: fullText(answer) || null, answerSent: false };
}

/** The full texts an accepted report carried, by agent id. */
export type SentTexts = Record<string, { promptText?: string | undefined; answerText?: string | undefined }>;

/** The texts in an accepted report have gone out; the next reports leave them out. Without `sent`, every text held counts as sent. */
export function markTextSent(s: SessionState, sent?: SentTexts): SessionState {
  const agents: Record<string, AgentState> = {};
  let changed = false;
  for (const [id, a] of Object.entries(s.agents)) {
    // only a text that is still the one the report carried; a newer one goes out next time
    const was = sent ? sent[id] : { promptText: a.promptText ?? undefined, answerText: a.answerText ?? undefined };
    const next = {
      ...a,
      promptSent: a.promptSent || (!!was?.promptText && was.promptText === a.promptText),
      answerSent: a.answerSent || (!!was?.answerText && was.answerText === a.answerText),
    };
    if (next.promptSent !== a.promptSent || next.answerSent !== a.answerSent) changed = true;
    agents[id] = next;
  }
  return changed ? { ...s, agents } : s;
}

export function turnComplete(s: SessionState, i: CompleteInput, now: number): SessionState {
  if (!i.agentId) {
    let next: SessionState = { ...s, mainIdle: true, waitReason: s.waitReason === 'permission' ? null : s.waitReason, main: { ...s.main, candidate: i.reason === 'answer' ? null : s.main.candidate } };
    const cand = s.main.candidate && now - s.main.candidate.at <= 60_000 ? s.main.candidate : null;
    if (i.reason === 'error' && cand) {
      next = addEvent(next, 'fail', null, `orchestrator turn ended with an error after a failing call: ${cand.call}`, now, { reason: 'error', tool: cand.tool, call: cand.call, exitCode: cand.exitCode });
    } else if (i.reason === 'error') next = addEvent(next, 'fail', null, 'orchestrator turn ended with an API error', now, { reason: 'error' });
    else if (i.reason === 'refusal') next = addEvent(next, 'fail', null, 'orchestrator turn ended with a refusal', now, { reason: 'refusal' });
    return withStatus(next);
  }
  const a = s.agents[i.agentId];
  if (!a || a.status === 'done' || a.status === 'failed' || a.status === 'aborted') {
    // a teammate's later turn, or a duplicate: keep the answer only
    if (a && i.answer) return { ...s, agents: { ...s.agents, [a.id]: { ...a, answerExcerpt: excerpt(i.answer), ...answerText(i.answer) } }, dirty: true };
    return s;
  }
  // A subagent or fork that answers while its own shell or monitor runs is not done (#1267): Claude Code lists it as waiting and wakes it when the work ends.
  if (i.reason === 'answer' && s.bg.some((t) => t.agentId === a.id && t.owned && !t.exited)) {
    const waiting: AgentState = { ...a, status: 'running', stopped: true, endedAt: null, answerExcerpt: i.answer ? excerpt(i.answer) : a.answerExcerpt, ...(i.answer ? answerText(i.answer) : {}), candidate: null, failure: null };
    return noteAgentWaits(withStatus({ ...s, agents: { ...s.agents, [a.id]: waiting } }), now);
  }
  const cls = classify({ reason: i.reason, candidate: a.candidate, stopReason: a.lastStopReason, blowouts: a.blowouts, now });
  let next: AgentState;
  if (i.reason === 'answer') {
    next = { ...a, status: a.kind === 'teammate' ? 'running' : 'done', endedAt: a.kind === 'teammate' ? null : now, answerExcerpt: i.answer ? excerpt(i.answer) : a.answerExcerpt, ...(i.answer ? answerText(i.answer) : {}), candidate: null, failure: null };
  } else {
    const ev = evidence({ blowoutTimes: a.blowTimes, failedCalls: a.failedCalls, reads: a.reads, denyText: a.candidate?.denied ? a.candidate.denyText : null });
    const fresh = a.candidate && now - a.candidate.at <= 60_000 ? a.candidate : null;
    const failure = buildFailure(cls ?? 'Unknown', fresh, ev, now, cls === 'Model API error' || cls === 'Context window exhausted' ? { tool: 'model request', call: a.model ? `model request (${a.model}${a.effort ? `, effort ${a.effort}` : ''})` : 'model request' } : {});
    next = { ...a, status: i.reason === 'aborted' ? 'aborted' : 'failed', endedAt: now, failure, answerExcerpt: i.answer ? excerpt(i.answer) : a.answerExcerpt, ...(i.answer ? answerText(i.answer) : {}) };
  }
  let out: SessionState = { ...s, agents: { ...s.agents, [a.id]: next } };
  if (next.status === 'done') out = addEvent(out, 'done', a.id, `finished: ${a.description}`, now);
  else if (next.status === 'failed') out = addEvent(out, 'fail', a.id, `failed: ${a.description} (${next.failure?.class ?? 'Unknown'})`, now, { class: next.failure?.class ?? 'Unknown' });
  else if (next.status === 'aborted') out = addEvent(out, 'note', a.id, `aborted: ${a.description}`, now);
  return withStatus(out);
}

// ---- agents -------------------------------------------------------------------------------------

/** The model's Agent tool call, before the agent starts: requested effort and model, by tool_use_id. */
export function agentRequested(s: SessionState, toolUseId: string, input: Record<string, unknown>, now: number): SessionState {
  const p: PendingSpawn = {
    effort: asEffort(input.effort),
    model: str(input.model),
    subagentType: str(input.subagent_type),
    description: str(input.description),
    name: str(input.name),
    at: now,
  };
  // The spawn may have come first (either order is tolerated): merge into that agent.
  const existing = Object.values(s.agents).find((a) => a.toolUseId === toolUseId);
  if (existing) {
    if (existing.kind === 'fork' || !p.effort || existing.effortSource === 'observed') return s;
    return { ...s, agents: { ...s.agents, [existing.id]: { ...existing, effort: p.effort, effortSource: 'requested' } }, dirty: true };
  }
  return { ...s, pending: { ...s.pending, [toolUseId]: p } };
}

export interface SpawnInput {
  toolUseId: string;
  agentId: string;
  model: string | null;
  subagentType: string;
  description: string;
  prompt: string;
  parentAgentId?: string;
  fork: boolean;
  isTeammate?: boolean;
  name?: string;
  /** The event carried `resume`: this run continues an agent, and `prompt` is the message that woke it. */
  resumed?: boolean;
}

/**
 * A resumed run of an agent already seen (#1267): it is running again, on the model this run has. What its launch said (prompt, parent,
 * kind, name, description, effort, start) stays, and it adds no spawn event.
 */
function agentRespawned(s: SessionState, prev: AgentState, i: SpawnInput): SessionState {
  const model = i.model ?? prev.model;
  const a: AgentState = {
    ...prev,
    model,
    window: model === prev.model ? prev.window : windowOf(model),
    status: 'running',
    stopped: false,
    waitSummary: null,
    endedAt: null,
    candidate: null,
    failure: null,
  };
  return withStatus(resolveOwners({ ...s, agents: { ...s.agents, [a.id]: a }, pending: omit(s.pending, i.toolUseId), dirty: true }));
}

/** An agent started. Effort: requested at the Agent call; a fork inherits its parent's. */
export function agentSpawned(s: SessionState, i: SpawnInput, now: number): SessionState {
  const prev = s.agents[i.agentId];
  // Claude Code raises agent.spawn again for a resumed run. An entry with no `toolUseId` is a placeholder, not an earlier spawn.
  const spawnedBefore = prev !== undefined && prev.toolUseId !== null;
  if (spawnedBefore) return agentRespawned(s, prev, i);
  const pending = s.pending[i.toolUseId];
  const parent = i.parentAgentId ? s.agents[i.parentAgentId] : undefined;
  const parentLoop: LoopStats = parent ?? s.main;
  const kind: AgentState['kind'] = i.fork ? 'fork' : i.isTeammate ? 'teammate' : 'subagent';
  const model = i.fork ? parentLoop.model ?? i.model : i.model ?? pending?.model ?? null;
  let effort: Effort | null = null;
  let effortSource: AgentState['effortSource'] = 'unknown';
  if (i.fork) {
    effort = parentLoop.effort;
    effortSource = 'inherited';
  } else if (pending?.effort) {
    effort = pending.effort;
    effortSource = 'requested';
  }
  const a: AgentState = {
    ...(prev ?? placeholderAgent(i.agentId, now)),
    parentId: i.parentAgentId ?? null,
    kind,
    type: i.fork ? 'fork' : i.subagentType || pending?.subagentType || 'general-purpose',
    name: i.name ?? pending?.name ?? null,
    description: clip(i.description || pending?.description || 'agent', 240),
    model,
    effort: prev?.effortSource === 'observed' && !i.fork ? prev.effort : effort,
    effortSource: prev?.effortSource === 'observed' && !i.fork ? 'observed' : effortSource,
    status: 'running',
    stopped: false,
    startedAt: prev?.startedAt ?? now,
    // A resumed run of an agent not seen before has no task to show: its prompt is only the message that woke it.
    ...(i.resumed ? { endedAt: null } : { promptExcerpt: excerpt(i.prompt), promptText: fullText(i.prompt) || null, promptSent: false }),
    toolUseId: i.toolUseId,
    window: windowOf(model),
  };
  let out: SessionState = { ...s, agents: { ...s.agents, [a.id]: a }, order: prev ? s.order : [...s.order, a.id], pending: omit(s.pending, i.toolUseId), dirty: true };
  if (i.resumed) return withStatus(resolveOwners(out));
  const desc = i.fork ? `fork (inherits ${shortName(a.model)}${a.effort ? ` ${a.effort}` : ''})` : `${a.type} (${shortName(a.model)}${a.effort ? ` ${a.effort}` : ''})`;
  out = addEvent(out, 'spawn', a.id, `${i.fork ? 'forked' : 'spawned'} ${desc}: ${a.description}`, now, { kind });
  // Match plan steps while the agent runs, so a step keeps its owner after the agent finishes.
  return withStatus(resolveOwners(out));
}

/** The engine's list of agents: the authority for which exist and how each stands (SPEC 5.4). */
export interface ListedAgent {
  id: string;
  description: string;
  type: string;
  status: string;
  parentId?: string;
  name?: string;
}

/**
 * How long a running subagent may go unnamed by the engine's list before it is taken as over (#1262). The engine lists a live
 * agent whatever it does, a background one waiting on its shell included (as `waiting`), and drops a finished one, so a name
 * missing for this long means the stop event was lost.
 */
const LOST_AGENT_MS = 120_000;

export function reconcile(s: SessionState, list: readonly ListedAgent[], now: number): SessionState {
  let agents = s.agents;
  let order = s.order;
  let changed = false;
  // Agents that waited on their own work and that the list now calls completed (#1267): their finished row was held back when they stopped.
  const finished: string[] = [];
  for (const l of list) {
    const a = agents[l.id];
    const status: AgentStatus | null =
      l.status === 'completed' ? 'done' : l.status === 'failed' ? 'failed' : l.status === 'killed' ? 'aborted' : l.status === 'pending' ? 'queued' : 'running';
    if (!a) {
      agents = {
        ...agents,
        [l.id]: placeholderAgent(l.id, now, {
          description: clip(l.description || 'agent', 240),
          type: l.type === 'fork' ? 'fork' : l.type || 'general-purpose',
          kind: l.type === 'fork' ? 'fork' : l.type === 'teammate' ? 'teammate' : 'subagent',
          parentId: l.parentId ?? null,
          name: l.name ?? null,
          status: status ?? 'running',
          endedAt: status === 'done' || status === 'failed' || status === 'aborted' ? now : null,
        }),
      };
      order = [...order, l.id];
      changed = true;
      continue;
    }
    // Only move forward: a finished agent never becomes running again from the list.
    const final = a.status === 'done' || a.status === 'failed' || a.status === 'aborted';
    if (!final && status && status !== a.status && status !== 'running') {
      const failure = status === 'failed' && !a.failure ? buildFailure('Unknown', a.candidate, evidence({ blowoutTimes: a.blowTimes, failedCalls: a.failedCalls, reads: a.reads, denyText: null }), now) : a.failure;
      agents = { ...agents, [l.id]: { ...a, status, endedAt: status === 'queued' ? null : a.endedAt ?? now, failure } };
      if (a.stopped && status === 'done') finished.push(l.id);
      changed = true;
    } else if (!final && a.status === 'queued' && status === 'running') {
      agents = { ...agents, [l.id]: { ...a, status: 'running' } };
      changed = true;
    }
  }
  // A running subagent the list has not named for LOST_AGENT_MS lost its stop: it is over, not failed. A teammate's own pane is no loop
  // here and its list entry says `idle`, so it is never swept.
  const named = new Set(list.map((l) => l.id));
  let unlisted = s.unlisted;
  const lostIds: string[] = [];
  for (const [id, a] of Object.entries(agents)) {
    if (a.kind === 'teammate' || (a.status !== 'running' && a.status !== 'queued')) {
      if (id in unlisted) unlisted = omit(unlisted, id);
      continue;
    }
    if (named.has(id)) {
      if (id in unlisted) unlisted = omit(unlisted, id);
    } else if (!(id in unlisted)) unlisted = { ...unlisted, [id]: now };
    else if (now - unlisted[id]! >= LOST_AGENT_MS) {
      agents = { ...agents, [id]: { ...a, status: 'done', endedAt: now, candidate: null, failure: null } };
      unlisted = omit(unlisted, id);
      lostIds.push(id);
      changed = true;
    }
  }
  if (unlisted === s.unlisted && !changed) return s;
  let out: SessionState = { ...s, agents, order, unlisted };
  for (const id of [...finished, ...lostIds]) out = addEvent(out, 'done', id, `finished: ${agents[id]!.description}`, now);
  return withStatus(out);
}

function omit<T>(rec: Record<string, T>, id: string): Record<string, T> {
  const { [id]: _gone, ...rest } = rec;
  return rest;
}

// ---- tools --------------------------------------------------------------------------------------

/** A tool call is about to run in a loop: its last tool, and the end of any permission wait there. */
export function toolStarted(s: SessionState, agentId: string | undefined, tool: string, now: number | null = null): SessionState {
  const loop = loopOf(s, agentId);
  if (!loop) return s;
  let next = agentResumed(putLoop(s, agentId, { ...loop, lastTool: cap(tool, 120), lastActiveAt: now ?? loop.lastActiveAt }), agentId);
  if (next.waitReason === 'permission' && (!agentId || agentId === next.waitAgentId)) next = withStatus({ ...next, waitReason: null, waitNote: null });
  // A tool call in the main loop means it is working. A background agent's report wakes an idle loop with no new
  // prompt, so turnStart never runs; without this the session keeps saying "waiting" through the whole turn (#997).
  if (!agentId && next.mainIdle) next = withStatus({ ...next, mainIdle: false, background: null });
  return next;
}

export interface ToolResultInput {
  agentId?: string;
  tool: string;
  input: Record<string, unknown>;
  result: { deny?: string; isError?: boolean; text?: string; result?: unknown };
  /** How long the call took, in milliseconds (#721). */
  ms?: number;
  /** Set when the call raised a permission prompt (#721): how it ended, and whether Podium answered it. */
  ask?: { denied: boolean; podium: boolean } | null;
}

/** A tool call finished: counts, failure candidates, skills and the plan. */
export function toolResult(s0: SessionState, i: ToolResultInput, now: number): SessionState {
  let s = s0;
  const loop = loopOf(s, i.agentId);
  if (loop) {
    const tool = cap(i.tool, 120);
    const next: LoopStats = { ...loop, toolCalls: loop.toolCalls + 1, lastTool: tool, lastActiveAt: now };
    if (Object.hasOwn(loop.toolCounts, tool) || Object.keys(loop.toolCounts).length < MAX_TOOL_NAMES) {
      next.toolCounts = { ...loop.toolCounts, [tool]: (Object.hasOwn(loop.toolCounts, tool) ? loop.toolCounts[tool]! : 0) + 1 };
    }
    // A call that was denied, at the prompt or by a rule, is not a failed call: it did not run.
    const denied = typeof i.result.deny === 'string' || i.ask?.denied === true;
    const stats = copyStats(loop.toolStats);
    bumpStat(stats, tool, { ...callEndedEvent(i.result.isError === true, denied, i.ms), ...(i.ask ? askEndedEvent(i.ask.denied, i.ask.podium) : {}) }, MAX_TOOL_NAMES);
    next.toolStats = stats;
    if (i.tool === 'Read' && typeof i.input.file_path === 'string') {
      const f = cap(i.input.file_path, 200);
      next.reads = { ...loop.reads, [f]: (loop.reads[f] ?? 0) + 1 };
    }
    const cand = candidateFrom(i.tool, i.input, i.result, now);
    if (cand) {
      next.candidate = cand;
      next.failedCalls = { ...loop.failedCalls, [cand.call]: (loop.failedCalls[cand.call] ?? 0) + 1 };
    }
    s = putLoop(s, i.agentId, next);
  }
  if (s.waitReason === 'permission' && (!i.agentId || i.agentId === s.waitAgentId)) s = withStatus({ ...s, waitReason: null, waitNote: null });
  const ok = typeof i.result.deny !== 'string' && i.result.isError !== true;
  if (!ok) return s;
  if (i.tool === 'Skill' && typeof i.input.skill === 'string') s = skillLoaded(s, i.agentId, i.input.skill, now);
  else if (i.tool === 'TaskCreate') s = withPlan(s, taskCreate(s.plan, i.input, i.result), now);
  else if (i.tool === 'TaskUpdate') s = withPlan(s, taskUpdate(s.plan, i.input, i.result), now);
  else if (i.tool === 'TodoWrite' && !i.agentId) s = withPlan(s, todoWrite(s.plan, i.input), now);
  else if (i.tool === PLAN_TOOL) s = withPlan(s, setTitle(s.plan, i.input), now);
  return s;
}

function withPlan(s: SessionState, plan: PlanState, now: number): SessionState {
  if (plan === s.plan) return s;
  let out: SessionState = resolveOwners({ ...s, plan, dirty: true });
  const before = new Map(s.plan.tasks.map((t) => [t.id, t.status]));
  for (const t of plan.tasks) {
    const was = before.get(t.id);
    if (t.status === 'in_progress' && was !== 'in_progress') out = addEvent(out, 'plan', null, `step started: ${t.text}`, now);
  }
  if (plan.tasks.length && plan.tasks.every((t) => t.status === 'completed') && s.plan.tasks.some((t) => t.status !== 'completed')) {
    out = addEvent(out, 'plan', null, `plan complete: ${plan.toolTitle ?? plan.metaTitle ?? `${plan.tasks.length} steps`}`, now);
  }
  if (!s.plan.tasks.length && plan.tasks.length) out = addEvent(out, 'plan', null, `plan started (${plan.source ?? 'tasks'})`, now);
  return out;
}

/** A skill was loaded into a loop (the Skill tool, or skill.prompt for the main loop). */
export function skillLoaded(s: SessionState, agentId: string | undefined, skill: string, now: number): SessionState {
  const loop = loopOf(s, agentId);
  if (!loop || loop.skills.includes(skill)) return s;
  const next = putLoop(s, agentId, { ...loop, skills: [...loop.skills, cap(skill, 120)].slice(-50) });
  const where = agentId ? (s.agents[agentId]?.kind === 'fork' ? 'fork' : s.agents[agentId]?.type ?? 'agent') : 'orchestrator';
  return addEvent(next, 'skill', agentId ?? null, `${skill} loaded into ${where}`, now, { skill });
}

/** A call of `tool` raised a permission prompt in a loop (#721). How it ended is counted when the call does. */
export function permissionAsked(s: SessionState, agentId: string | undefined, tool: string): SessionState {
  const loop = loopOf(s, agentId);
  if (!loop) return s;
  const stats = copyStats(loop.toolStats);
  bumpStat(stats, cap(tool, 120), { asked: true }, MAX_TOOL_NAMES);
  return putLoop(s, agentId, { ...loop, toolStats: stats });
}

/** The engine raised a permission dialog. */
export function permissionRequest(s: SessionState, toolName: string, toolInput: unknown, now: number, agentId?: string): SessionState {
  let short = '';
  if (toolInput && typeof toolInput === 'object') {
    const v = (toolInput as Record<string, unknown>).command ?? (toolInput as Record<string, unknown>).file_path ?? Object.values(toolInput as Record<string, unknown>)[0];
    short = typeof v === 'string' ? v : v === undefined ? '' : JSON.stringify(v);
  }
  const note = clip(`${toolName}(${short.replace(/\s+/g, ' ').trim()})`, 160);
  const next = withStatus({ ...s, waitReason: 'permission', waitNote: note, waitAgentId: agentId ?? null });
  return addEvent(next, 'wait', null, `waiting on you: ${note}`, now);
}

/** A notification: a permission prompt or idle-for-input is a fallback signal for waiting. */
export function notification(s: SessionState, type: string, message: string, now: number): SessionState {
  if (/permission/i.test(type) && s.waitReason !== 'permission') {
    const next = withStatus({ ...s, waitReason: 'permission', waitNote: clip(message.replace(/\s+/g, ' ').trim(), 160) || null, waitAgentId: null });
    return addEvent(next, 'wait', null, `waiting on you: ${next.waitNote ?? 'permission'}`, now);
  }
  if (/idle/i.test(type)) return withStatus({ ...s, mainIdle: true });
  return s;
}

// ---- activity feed (#118) ----------------------------------------------------------------------

/** Whether the server last said someone is watching this loop (no agent id: the main loop). */
export function isWatched(s: SessionState, agentId: string | null | undefined): boolean {
  return s.watched.includes(agentId || MAIN_LOOP);
}

/**
 * The loops the server's reply says are watched. A loop that drops off the list forgets its entries, so a later
 * watch starts empty; a loop that is listed starts keeping entries from now.
 */
export function setWatched(s: SessionState, ids: readonly string[]): SessionState {
  const next = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  if (next.length === s.watched.length && next.every((id, i) => id === s.watched[i])) return s;
  const keep = new Set(next);
  const main = keep.has(MAIN_LOOP) || !s.main.activity.length ? s.main : { ...s.main, activity: [] };
  let agents = s.agents;
  for (const [id, a] of Object.entries(s.agents)) {
    if (!keep.has(id) && a.activity.length) agents = { ...agents, [id]: { ...a, activity: [] } };
  }
  // A shell started before the viewer came is listed with the next report, not a heartbeat later (#1643): a console asks a finished loop
  // for about 15 s only. A loop that is no longer watched has no output lease either.
  return setWatchedOutput({ ...s, watched: next, main, agents, dirty: s.bg.length > 0 ? true : s.dirty }, s.watchedOutput.filter((id) => keep.has(id)));
}

/** Whether the server last said a viewer has this loop's feed open (no agent id: the main loop): its Bash output may be read (#431). */
export function isWatchedOutput(s: SessionState, agentId: string | null | undefined): boolean {
  return s.watchedOutput.includes(agentId || MAIN_LOOP);
}

/** The output an entry holds (#431): it goes when the loop's output lease ends. How the call ended (`done`, `failed`, `exitCode`) is not output and stays (#598). */
const OUTPUT_KEYS = ['output', 'outputCut'] as const;

function withoutOutput(list: ActivityEntry[]): ActivityEntry[] {
  return list.map((e) => {
    if (!OUTPUT_KEYS.some((k) => k in e)) return e;
    const rest = { ...e };
    for (const k of OUTPUT_KEYS) delete rest[k];
    return rest;
  });
}

/**
 * The loops the server's reply says a viewer has the feed open on (`watchOutput`, #431). A loop that drops off the list forgets
 * the output its entries held, so nothing a viewer left behind stays in memory; the commands stay.
 */
export function setWatchedOutput(s: SessionState, ids: readonly string[]): SessionState {
  const next = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  if (next.length === s.watchedOutput.length && next.every((id, i) => id === s.watchedOutput[i])) return s;
  const keep = new Set(next);
  const main = keep.has(MAIN_LOOP) ? s.main : { ...s.main, activity: withoutOutput(s.main.activity) };
  let agents = s.agents;
  for (const [id, a] of Object.entries(s.agents)) {
    if (!keep.has(id)) agents = { ...agents, [id]: { ...a, activity: withoutOutput(a.activity) } };
  }
  return { ...s, watchedOutput: next, main, agents };
}

/** Adds what a finished call produced to its entry in the loop's feed (the one with that id). No such entry, nothing changes. */
export function finishActivity(s: SessionState, agentId: string | null | undefined, id: string, patch: Partial<ActivityEntry>): SessionState {
  const loop = loopOf(s, agentId);
  const at = loop ? loop.activity.findIndex((e) => e.id === id) : -1;
  if (!loop || at < 0) return s;
  const activity = loop.activity.map((e, i) => (i === at ? { ...e, ...patch } : e));
  return putLoop(s, agentId, { ...loop, activity });
}

/** Adds an entry to a watched loop's feed, keeping the last 20. A loop nobody watches keeps nothing. */
export function addActivity(s: SessionState, agentId: string | null | undefined, entry: ActivityEntry): SessionState {
  if (!isWatched(s, agentId)) return s;
  const loop = loopOf(s, agentId);
  if (!loop) return s;
  return putLoop(s, agentId, { ...loop, activity: [...loop.activity, entry].slice(-ACTIVITY_KEPT) });
}

// ---- usage, end ---------------------------------------------------------------------------------

export interface MeasureInput {
  context?: { tokens?: number; window?: number; percent?: number } | null;
  cost?: { usd: number } | null;
  rateLimits?: { kind: string; percentUsed: number; resetsAt?: string }[] | null;
  startedAt?: number;
  /** The window Claude Code compacts at (#1561): a number or null from a read that asked for it, absent from one that did not. */
  compactWindow?: number | null;
}

/** The status line's figures: main-loop context, the session's real cost, rate limits. */
export function measure(s: SessionState, i: MeasureInput): SessionState {
  const c = i.context;
  const context = c
    ? {
        tokens: typeof c.tokens === 'number' && Number.isFinite(c.tokens) ? whole(c.tokens) : s.context.tokens,
        window: typeof c.window === 'number' && Number.isFinite(c.window) ? whole(c.window) : s.context.window,
        percent: typeof c.percent === 'number' ? c.percent : s.context.percent,
      }
    : s.context;
  const rateLimits = Array.isArray(i.rateLimits)
    ? i.rateLimits.slice(0, 10).map((r) => ({ kind: cap(String(r.kind), 120), percentUsed: Number(r.percentUsed) || 0, resetsAt: r.resetsAt ?? null }))
    : s.rateLimits;
  const costUsd = i.cost && typeof i.cost.usd === 'number' ? i.cost.usd : s.costUsd;
  const startedAt = typeof i.startedAt === 'number' && whole(i.startedAt) > 0 ? whole(i.startedAt) : s.startedAt;
  const w = i.compactWindow;
  const compactWindow = w === undefined ? (s.compactWindow ?? null) : typeof w === 'number' && Number.isFinite(w) && w > 0 ? whole(w) : null;
  const same = JSON.stringify([context, rateLimits, costUsd, startedAt, compactWindow]) === JSON.stringify([s.context, s.rateLimits, s.costUsd, s.startedAt, s.compactWindow ?? null]);
  return same ? s : { ...s, context, rateLimits, costUsd, startedAt, compactWindow, dirty: true };
}

/** The session ended: final status, and every open agent aborted. */
export function sessionEnd(s: SessionState, reason: string, resumeId: string | null, now: number): SessionState {
  if (s.ended) return s;
  const agents: Record<string, AgentState> = {};
  for (const [id, a] of Object.entries(s.agents)) {
    agents[id] = a.status === 'running' || a.status === 'queued' ? { ...a, status: 'aborted', endedAt: now } : a;
  }
  const next = withStatus({ ...s, agents, ended: true, endReason: cap(reason, 120), resumeId });
  return addEvent(next, 'end', null, `session.end · ${reason}`, now, { reason });
}

/** Plan owners resolved against the current agents (sticky once matched). */
export function resolveOwners(s: SessionState): SessionState {
  const plan = assignOwners(
    s.plan,
    s.order.map((id) => s.agents[id]!).filter(Boolean).map((a) => ({ id: a.id, name: a.name, description: a.description, running: a.status === 'running', label: agentLabel(a) })),
  );
  return plan === s.plan ? s : { ...s, plan };
}

/** Stores a failure explanation (T5.2); its own tokens count in the agent's estimated cost. */
export function setExplanation(s: SessionState, agentId: string, text: string, usage: Usage | null, model: string): SessionState {
  const a = s.agents[agentId];
  if (!a || !a.failure) return s;
  const explanation = excerpt(text, 400);
  if (!explanation) return s;
  const cost = usage
    ? costOf({ input: usage.input_tokens || 0, output: usage.output_tokens || 0, cacheRead: usage.cache_read_input_tokens || 0, cacheWrite: usage.cache_creation_input_tokens || 0 }, model) ?? 0
    : 0;
  return { ...s, agents: { ...s.agents, [agentId]: { ...a, failure: { ...a.failure, explanation }, cost: a.cost + cost, usage: usage ? addUsage(a.usage, model, usage) : a.usage } }, dirty: true };
}
