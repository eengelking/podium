// View fixtures for the UI tests.
import type { ActivityView, AgentView, Kpis, RecordingView, SessionView, StateBody } from "./types";

/** A session's recording as the server shows it to everyone (#353): three loops, two of them recorded, started at 11:42 local time on 2026-10-20. */
export function makeRecording(over: Partial<RecordingView> = {}): RecordingView {
  return {
    state: "recording",
    limit: null,
    startedBy: "Maya Okafor",
    startedAt: new Date(2026, 9, 20, 11, 42).getTime(),
    stoppedBy: null,
    stoppedAt: null,
    keptUntil: new Date(2026, 9, 20, 17, 42).getTime(),
    bytes: 18 * 1024 * 1024,
    loops: [
      { loop: "@orchestrator", name: "api-refactor", recorded: true },
      { loop: "p", name: "schema-writer", recorded: true },
      { loop: "c", name: "docs-agent", recorded: false },
    ],
    ownerAllows: true,
    ...over,
  };
}

export function makeAgent(over: Partial<AgentView> = {}): AgentView {
  return {
    id: "a1",
    parentId: null,
    kind: "subagent",
    type: "general-purpose",
    name: null,
    description: "Map call sites",
    model: "claude-sonnet-5-5",
    modelLabel: null,
    modelProvider: null,
    effort: "medium",
    effortSource: "requested",
    status: "running",
    startedAt: 1_000_000,
    endedAt: null,
    context: { tokens: 100_000, window: 1_000_000, percent: 10 },
    tokens: { input: 1000, output: 500, cacheRead: 8000, cacheWrite: 500 },
    costUsdEst: 0.12,
    skills: [],
    lastTool: "Read",
    toolCalls: 3,
    toolCounts: null,
    blowouts: 0,
    steps: { done: 2, total: null },
    promptExcerpt: "Find every call site.",
    answerExcerpt: null,
    promptChars: null,
    answerChars: null,
    failure: null,
    modelFamily: "sonnet",
    ...over,
  };
}

/** The ids the sample people have (#1284): a session made with one of these names and no `ownerId` of its own is owned by that person. A name not here, and `ownerId: null`, is detached. */
const SAMPLE_PEOPLE: Record<string, number> = { Ed: 1, "Ed E.": 1, Maya: 2, Priya: 3, "Priya N.": 3, Dana: 4, "Dana K.": 4, Alex: 5, Ann: 6, Root: 7, Boss: 8 };

/** A sample group's id (#1491), the same for the same name, so a test that names only `ownerGroup` still has a group to list a person under. */
const sampleGroupId = (name: string): number => 100 + [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 9973, 0);

export function makeSession(over: Partial<SessionView> = {}): SessionView {
  const ownerId = "ownerId" in over ? over.ownerId! : over.owner ? SAMPLE_PEOPLE[over.owner] ?? null : null;
  return {
    id: "s1",
    name: "api-refactor",
    reporter: "mod",
    reporterVersion: "0.4.0",
    reporterBuild: null,
    reporterNightly: null,
    reporterName: "podium-reporter",
    compat: "ok",
    project: "~/dev/billing-service",
    cwd: "~/dev/billing-service/.claude/worktrees/invoice-v2",
    repoName: "acme/billing-service",
    resumeCommand: "cd /Users/dev/billing-service && claude --resume s1",
    forkCommand: "cd /Users/dev/billing-service && claude --resume s1 --fork-session",
    git: { branch: "refactor/invoice-v2", detached: false, isWorktree: true, worktreePath: "/Users/dev/billing-service/.claude/worktrees/invoice-v2", ahead: 7, behind: 0, dirty: 3 },
    model: "claude-opus-5-5",
    modelFamily: "opus",
    effort: "xhigh",
    status: "running",
    waitReason: null,
    waitNote: null,
    background: null,
    endReason: null,
    startedAt: 1_000_000,
    lastSeenAt: 2_000_000,
    secondsSinceSeen: 0,
    dropAt: null,
    attached: true,
    hideAt: null,
    owner: null,
    ownerGroup: null,
    ownerGroups: over.ownerGroup ? [{ id: sampleGroupId(over.ownerGroup), name: over.ownerGroup }] : [],
    machine: null,
    activityFeed: null,
    activityOutput: null,
    backgroundOutput: null,
    fileDiff: null,
    fileDiffPreload: null,
    respond: null,
    adminRespond: false,
    asks: [],
    clearedFrom: null,
    harness: "claude-code",
    costSource: "estimate",
    capabilities: null,
    modelLabel: null,
    modelProvider: null,
    context: { tokens: 410_000, window: 1_000_000, percent: 41 },
    costUsd: 12.84,
    tokensTotal: 2_500_000,
    blowouts: { orchestrator: 0, agents: 0, total: 0, level: 0, loopsHit: 0, loopsTotal: 1, log: [] },
    compactions: 0,
    plan: {
      title: "Migrate invoices to v2 schema",
      source: "TaskCreate",
      steps: [
        { id: "1", text: "Map invoice call sites", state: "done", activeText: null, ownerAgentId: null, ownerLabel: "Explore · Haiku low" },
        { id: "2", text: "Port invoice endpoints", state: "active", activeText: "Porting", ownerAgentId: null, ownerLabel: null },
        { id: "3", text: "Run staging backfill", state: "blocked", activeText: null, ownerAgentId: null, ownerLabel: null },
        { id: "4", text: "Write rollout notes", state: "pending", activeText: null, ownerAgentId: null, ownerLabel: null },
      ],
    },
    loop: null,
    files: {
      files: [
        { path: "frontend/src/fleet/components/PlanPanel.tsx", status: "modified", added: 17, removed: 22, from: null },
        { path: "mod/podium-reporter/hooks/git.test.ts", status: "added", added: 38, removed: 0, from: null },
        { path: "server/src/fleet/protocol.ts", status: "modified", added: 14, removed: 3, from: null },
      ],
      total: 3,
      added: 69,
      removed: 25,
      since: "start",
    },
    agents: [],
    series: { tokensPerSec: new Array(60).fill(0), peakContext: new Array(60).fill(0), running: new Array(60).fill(0), blowoutSecondsAgo: [] },
    ...over,
    ownerId,
  };
}

export function makeKpis(over: Partial<Kpis> = {}): Kpis {
  return {
    live: 1, running: 1, waiting: 0, stale: 0, agentsRunning: 0, agentsWaiting: 0, agentsTotal: 0, planDone: 1, planTotal: 4,
    costToday: 12.84, unpricedSessions: 0, tokensLastMinute: 1000, blowoutsTotal: 0, sessionsAtLevel2: 0,
    costPerMinute: new Array(60).fill(0), tokensPerSec: new Array(60).fill(0), costTodayByOwner: [], ...over,
  };
}

export function makeEvent(over: Partial<ActivityView> = {}): ActivityView {
  return { id: "e1", sessionId: "s1", sessionName: "api-refactor", modelFamily: "opus", agentId: null, t: 1_000_000, kind: "note", text: "hello", data: null, ...over };
}

/**
 * A `matchMedia` for a window wider than the width the panes stack at. jsdom (31.1.0 on) answers media queries for a fixed
 * 1024 × 768 screen, which is below that width, so a test of the side-by-side layout answers that one query as a wide window
 * would and leaves every other query to jsdom's own `real`.
 */
export function wideWindow(real: typeof globalThis.matchMedia): typeof globalThis.matchMedia {
  return (query: string) =>
    query === "(max-width: 1040px)"
      ? ({ matches: false, media: query, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false } as MediaQueryList)
      : real(query);
}

export function makeState(over: Partial<StateBody> = {}): StateBody {
  return {
    serverTime: 2_000_000,
    config: { staleAfterMs: 15_000, dropAfterMs: 60_000, lingerMs: 8_000, detachedHideAfterMs: 60_000 },
    sessions: [makeSession()],
    kpis: makeKpis(),
    clearedToday: 0,
    events: [makeEvent()],
    server: { version: "0.3.0", build: null, reporterSupport: { min: "0.2.0", max: "0.4.0" } },
    wall: { notices: { "background-sessions": true }, showBackgroundSessions: false, cardTitleMachine: false },
    features: { "activity-feed": true },
    ...over,
  };
}
