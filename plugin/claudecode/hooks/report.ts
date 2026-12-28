// SessionState -> Report (SPEC 6.2). Pure. Every free-text field passes through redaction and is cut
// to its limit here, so nothing leaves the machine unredacted.
import { MAIN_LOOP } from '../../core/protocol.ts';
import { withinBackgroundBudget } from '../../core/background.ts';
import { effectiveWindow, pct } from '../../core/contextFill.ts';
import { feedOf as feed, MAX_ACTIVITY_PER_REPORT, MAX_FULL_TEXT_PER_REPORT, withinActivityBudget, withinDetailBudget, withinSize, withinTextBudget } from '../../core/feed.ts';
import { cap, clip, excerpt, reportedFailure } from '../../core/failures.ts';
import { lastSegment } from '../../core/git.ts';
import { resumeWindowDays } from '../../core/resumeWindow.ts';
import { compactWindowFor, family, windowOf } from './models.ts';
import { reportStats } from '../../core/toolStats.ts';
import { toPlan } from '../../core/plan.ts';
import type { ActivityEvent, AgentReport, Ask, BackgroundItem, BrainMode, BrainStateReport, Failure, LoopReport, MachineInfo, ModelUsage, Report, RespondInfo } from '../../core/protocol.ts';
import { bgItems } from './background.ts';
import { agentWait, mergeUsage, resolveOwners,type AgentState, type LoopStats, type SessionState } from './state.ts';

/** v1 keeps the legacy name, which every server reads as the Claude Code reporter, so a reporter updated before its server is not refused (#967). The new name arrives with v2. */
export const REPORTER_NAME = 'podium-reporter';
export const MAX_EVENTS_PER_REPORT = 100;
export const MAX_AGENTS_PER_REPORT = 200;
export { MAX_ACTIVITY_PER_REPORT, MAX_FULL_TEXT_PER_REPORT };

export interface ReportMeta {
  version: string;
  engineVersion: string | null;
  hostSurface: string | null;
  /** The commit of a dev build of the mod (#400); null or absent for a release. */
  build?: string | null;
  /** The day (YYYYMMDD) of the nightly a dev build is (#1394); null or absent otherwise. */
  nightly?: string | null;
  now: number;
  /** Set with `/podium name`, kept in $.store per session id. */
  storedName: string | null;
  /** The session's own name in Claude Code (`/rename`, or its title), from a hook's `session_title` (#322). */
  claudeName?: string | null;
  /** The `sessionName` option. */
  optionName: string | null;
  /** The days Claude Code lets a person resume a closed session (its `cleanupPeriodDays`, #1113); absent means the default. */
  resumeWindowDays?: number | null;
  /** The `userName` option: the person this reporter is configured as. The server checks it against the certificate's person. */
  userName?: string | null;
  /** This machine; sent only together with a userName. */
  machine?: MachineInfo | null;
  /** What the engine sent this reporter in this session (#724): hooks that ran and the fields their events carried, as counts. Names and counts only. */
  signals?: Record<string, number>;
  /** The `fullPrompts` option: send each agent's whole prompt and answer, once. */
  fullText?: boolean;
  /** The `activityFeed` option: send the feed of each loop the server says is watched (#118). */
  activity?: boolean;
  /** The `activityOutput` option: a Bash call's output may go out with its entry, for a loop the reply lists in `watchOutput` (#431). */
  activityOutput?: boolean;
  /** The `backgroundOutput` option: a background shell's whole command and output may go out, for a loop the reply lists in `watchBackground` (#897). */
  backgroundOutput?: boolean;
  /** The `fileDiff` option: answer requests for one file's diff (#319). */
  fileDiff?: boolean;
  /** The `fileDiffPreload` option: the console may ask for every changed file's diff while its page is open (#631). */
  fileDiffPreload?: boolean;
  /** The `sessionRecording` option: the owner's consent to be recorded (#353). */
  sessionRecording?: boolean;
  /** Whether and how far the session can be answered from Podium (#206); omitted by nothing that responds. */
  respond?: RespondInfo | null;
  /** The asks open now, sent only while the server takes answers (#206). */
  asks?: Ask[] | null;
  /** The session this one continues after a /clear. */
  clearedFrom?: string | null;
  /** The `peers` option, for an interactive session (#347, #414): whether this orchestrator may take part in messaging. */
  peers?: boolean;
  /** The `brain` option, `off`, `sync` or `memory` (#1395): what this machine allows the brain to do. Sent in every report. */
  brain?: BrainMode;
  /** The offline copy, outbox and status line (#1693); absent with the brain off. */
  brainState?: BrainStateReport;
}

/** Display name (SPEC 6.6): /podium name, Claude Code's session name, the option, a worktree's branch or folder, the repo folder, the id. */
export function displayName(s: Pick<SessionState, 'id' | 'git' | 'projectRoot' | 'cwd'>, storedName: string | null, claudeName: string | null | undefined, optionName: string | null): string {
  const pick = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  const name =
    pick(storedName) ??
    pick(claudeName) ??
    pick(optionName) ??
    (s.git?.isWorktree ? pick(s.git.branch && !s.git.detached ? lastSegment(s.git.branch) : null) ?? pick(s.git.worktreePath ? lastSegment(s.git.worktreePath) : null) : null) ??
    pick(s.projectRoot ? lastSegment(s.projectRoot) : null) ??
    `session-${s.id.slice(0, 6)}`;
  return clip(name, 80);
}

export { repoFromRemote } from '../../core/place.ts';

function cleanFailure(f: Failure | null): Failure | null {
  if (!f) return null;
  return {
    ...f,
    tool: f.tool ? cap(f.tool, 120) : null,
    call: f.call ? clip(f.call, 300) : null,
    outputTail: f.outputTail.slice(-12).map((l) => clip(l, 240)),
    evidence: f.evidence.slice(0, 5).map((l) => clip(l, 240)),
    explanation: f.explanation ? clip(f.explanation, 400) : null,
  };
}

/** The fields an agent entry and the main loop's block share: skills, last tool, call counts and steps. */
function loopFields(l: LoopStats): LoopReport {
  return {
    skills: l.skills.slice(0, 50).map((k) => cap(k, 120)),
    lastTool: l.lastTool,
    toolCalls: l.toolCalls,
    toolCounts: Object.fromEntries(Object.entries(l.toolCounts).map(([k, n]) => [cap(k, 120), n])),
    toolStats: reportStats(l.toolStats, (k) => cap(k, 120)),
    steps: { done: l.steps, total: null },
  };
}

/** The rows the server accepts: model ids clipped, and no more than it takes. */
function usageRows(rows: ModelUsage[]): ModelUsage[] {
  return rows.slice(0, 40).map((r) => ({ ...r, model: cap(r.model, 120) }));
}

export function agentReport(a: AgentState, fullText = false, activity = false, activityOutput = false, background?: BackgroundItem[], compactWindow: number | null = null): AgentReport {
  const window = effectiveWindow(a.window ?? (a.model ? windowOf(a.model) : null), compactWindow);
  return {
    id: cap(a.id, 200),
    parentId: a.parentId,
    kind: a.kind,
    type: cap(a.type, 120),
    name: a.name ? clip(a.name, 80) : null,
    description: clip(a.description, 240),
    model: a.model,
    effort: a.effort,
    effortSource: a.effortSource,
    status: a.status,
    startedAt: a.startedAt,
    endedAt: a.endedAt,
    context: { tokens: a.ctxTokens, window, percent: pct(a.ctxTokens, window) },
    tokens: { ...a.tokens },
    costUsdEst: a.model && family(a.model) === 'other' ? null : Math.round(a.cost * 1e6) / 1e6,
    usageByModel: usageRows(mergeUsage(a.usage)),
    ...loopFields(a),
    blowouts: a.blowouts,
    promptExcerpt: excerpt(a.promptExcerpt),
    answerExcerpt: a.answerExcerpt ? excerpt(a.answerExcerpt) : null,
    ...(fullText && a.promptText && !a.promptSent ? { promptText: a.promptText } : {}),
    ...(fullText && a.answerText && !a.answerSent ? { answerText: a.answerText } : {}),
    ...(activity && a.activity.length ? { activity: feed(a.activity, activityOutput) } : {}),
    ...(background ? { backgroundItems: background } : {}),
    failure: cleanFailure(reportedFailure(a.status, a.failure)),
  };
}

/** A full snapshot of the session plus the events given (at most 100). */
export function buildReport(s0: SessionState, events: readonly ActivityEvent[], meta: ReportMeta): Report {
  const s = resolveOwners(s0);
  const modelWindow = s.context.window ?? s.main.window ?? (s.main.model ? windowOf(s.main.model) : null);
  const ctxWindow = effectiveWindow(modelWindow, s.compactWindow);
  const ctxTokens = s.context.tokens ?? s.main.ctxTokens;
  // The harness's percent counts against the model's window, so it stands only when that is the window sent (#1561).
  const ctxPercent = (ctxWindow === modelWindow ? s.context.percent : null) ?? pct(ctxTokens, ctxWindow);
  // Most recent agents win if a session ever has more than the server accepts.
  const agents = s.order.map((id) => s.agents[id]).filter((a): a is AgentState => !!a).slice(-MAX_AGENTS_PER_REPORT);
  const activity = meta.activity === true;
  // A loop's background shells go only with the feed on and only for a loop the server says is watched; their command and output need the lease and the option as well (#897).
  const background = (loop: string): BackgroundItem[] | undefined => (activity && s.watched.includes(loop) ? bgItems(s, loop, meta.backgroundOutput === true && s.watchedBackground.includes(loop)) : undefined);
  const mainBackground = background(MAIN_LOOP);
  const report = withinBackgroundBudget(withinDetailBudget(withinActivityBudget({
    v: 1,
    sentAt: meta.now,
    // A v1 report has no capabilities block, so Claude Code declares this one itself: it shows the Admin callout as a toast and a transcript line (#1051).
    adminNotices: true,
    reporter: { name: REPORTER_NAME, version: meta.version, engineVersion: meta.engineVersion, hostSurface: meta.hostSurface, ...(meta.build ? { build: meta.build } : {}), ...(meta.build && meta.nightly ? { nightly: meta.nightly } : {}) },
    ...(meta.userName && meta.userName.trim() ? { userName: clip(meta.userName.trim(), 80), ...(meta.machine ? { machine: { ...meta.machine } } : {}) } : {}),
    ...(meta.signals && Object.keys(meta.signals).length ? { signals: { ...meta.signals } } : {}),
    session: {
      id: s.id,
      name: displayName(s, meta.storedName, meta.claudeName, meta.optionName),
      status: s.status,
      waitReason: s.status === 'waiting' ? s.waitReason : null,
      waitNote: s.status === 'waiting' && s.waitNote ? clip(s.waitNote, 160) : null,
      endReason: s.status === 'done' ? s.endReason : null,
      resumeId: s.resumeId,
      resumeWindowDays: resumeWindowDays(meta.resumeWindowDays),
      startedAt: s.startedAt,
      cwd: s.cwd,
      projectRoot: s.projectRoot,
      repoName: s.repoName,
      originRepo: s.originRepo,
      git: s.git,
      model: s.main.model,
      effort: s.main.effort,
      context: { tokens: ctxTokens, window: ctxWindow, percent: ctxPercent === null ? null : Math.max(0, Math.min(100, ctxPercent)) },
      costUsd: s.main.model && family(s.main.model) === 'other' ? null : s.costUsd,
      tokens: { ...s.main.tokens },
      usageByModel: usageRows(mergeUsage(s.main.usage, ...s.order.map((id) => s.agents[id]?.usage))),
      rateLimits: s.rateLimits.slice(0, 10),
      blowouts: s.main.blowouts,
      plan: toPlan(s.plan),
      loop: loopFields(s.main),
      attached: s.attached,
      ...(s.status === 'waiting' && s.background ? { background: s.background } : {}),
      files: { ...s.files, files: s.files.files.map((f) => ({ ...f, path: clip(f.path, 300), from: f.from === null ? null : clip(f.from, 300) })) },
      activityFeed: activity,
      activityOutput: meta.activityOutput === true,
      backgroundOutput: meta.backgroundOutput === true,
      fileDiff: meta.fileDiff === true,
      fileDiffPreload: meta.fileDiff === true && meta.fileDiffPreload !== false,
      sessionRecording: meta.sessionRecording === true,
      brain: meta.brain ?? 'off',
      ...(meta.brainState ? { brainState: meta.brainState } : {}),
      ...(activity && s.main.activity.length ? { activity: feed(s.main.activity, meta.activityOutput === true) } : {}),
      ...(mainBackground ? { backgroundItems: mainBackground } : {}),
      ...(meta.respond ? { respond: meta.respond } : {}),
      ...(meta.asks ? { asks: meta.asks.slice(0, 8) } : {}),
      ...(meta.clearedFrom ? { clearedFrom: meta.clearedFrom } : {}),
      peers: meta.peers === true,
    },
    agents: withinTextBudget(agents.map((a) => {
      const row = agentReport(a, meta.fullText === true, activity, meta.activityOutput === true, background(a.id), compactWindowFor(a.model, s.main.model, s.compactWindow));
      const wait = agentWait(s, a);
      return wait ? { ...row, background: wait } : row;
    })),
    events: events.slice(0, MAX_EVENTS_PER_REPORT).map((e) => ({ ...e, text: clip(e.text, 240) })),
  })));
  withinSize(report);
  return report;
}
