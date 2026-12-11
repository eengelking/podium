// A small in-memory stand-in for /api/admin, shared by the Admin tests and the standards pages' Admin screens (#354).
import { vi } from "vitest";
import type { CertInfo, CertsView } from "./certFormat";
import type { ActivityHistoryPreview, ActivityHistoryState, StoredDeleteResult, StoredSessionRow } from "./adminApi";
import type { RecordingAdminRow, RecordingSettings } from "../types";
import { groupRoutes, listed, membershipOf, type FakeGroup, type FakeMemberships, type FakePerson } from "./fakeGroups";

interface PriceSet {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
}
type P = FakePerson;

/** Orchestrator messaging as the fake server keeps it (#416): one owner's reporters, the stored rights and the open requests. */
export interface FakePeerRef {
  key: string;
  machine: string;
  owner: string | null;
  adminSecret: boolean;
  os: string | null;
  peers: boolean | null;
  version: string;
  reporterName?: string;
}
interface FakeRight {
  from: string;
  to: string;
  owner: string;
  level: "none" | "see" | "ask" | "send";
  paused: boolean;
  setAt: number;
}
export interface FakePeers {
  reporters: FakePeerRef[];
  rights: FakeRight[];
  requests: { id: string; kind: string; fromKey: string; toKey: string; level: string | null; [k: string]: unknown }[];
  trust: boolean;
  /** The reporter is the signed-in Administrator's own (#1389). */
  own?: boolean;
  /** The name a read would be told under. */
  viewer?: string;
}

/** The words of a request: a held message's text or an agent's reason. A proposal has none. */
function wordsOf(r: FakePeers["requests"][number]): string {
  const words = r.kind === "message" ? r.text : r.kind === "access" ? r.reason : null;
  return typeof words === "string" ? words : "";
}

/** The Admin's read of one reporter, as GET /reporters/:key/peers answers it: the requests newest first, a page at a time, without their words. */
function peersRead(P: FakePeers, key: string, params = new URLSearchParams()) {
  const ref = P.reporters.find((r) => r.key === key)!;
  const mine = ref.adminSecret || !ref.owner ? [] : P.reporters.filter((r) => !r.adminSecret && r.owner === ref.owner);
  const row = (a: string, b: string) => P.rights.find((r) => r.from === a && r.to === b);
  const eff = (a: string, b: string) => ({ from: a, to: b, level: P.trust ? "send" : (row(a, b)?.level ?? "none"), paused: row(a, b)?.paused ?? false });
  // Every pair of the owner's reporters, as the server reads them (#416); the effective levels are this reporter's pairs only.
  const keys = new Set(mine.map((r) => r.key));
  return {
    reporter: ref,
    peers: mine,
    trust: mine.length > 0 && P.trust,
    rights: P.rights.filter((r) => keys.has(r.from) && keys.has(r.to)),
    effective: mine.flatMap((o) => [eff(key, o.key), ...(o.key === key ? [] : [eff(o.key, key)])]),
    proposals: P.requests.filter((r) => r.kind === "proposal" && keys.has(r.fromKey) && keys.has(r.toKey)),
    requests: requestPage(P.requests.filter((r) => keys.has(r.fromKey) && keys.has(r.toKey)), Number(params.get("page") ?? 1), Number(params.get("pageSize") ?? 50)),
    own: P.own ?? false,
    viewer: P.viewer ?? "Admin secret",
  };
}

function requestPage(all: FakePeers["requests"], page: number, pageSize: number) {
  const rows = [...all].reverse().slice((page - 1) * pageSize, page * pageSize);
  return {
    total: all.length,
    page,
    pageSize,
    rows: rows.map((r) => ({ id: r.id, kind: r.kind, at: r.at, from: r.from, to: r.to, fromKey: r.fromKey, toKey: r.toKey, level: r.level, by: r.by, hasWords: wordsOf(r) !== "" })),
  };
}

/** Pause all links: every direction between `key` and the owner's reporters, a `none` row holding a pause with no right. */
function pauseAll(P: FakePeers, key: string, paused: boolean) {
  for (const o of peersRead(P, key).peers) {
    for (const [f, t] of key === o.key ? [[key, key]] : [[key, o.key], [o.key, key]]) {
      const had = P.rights.find((r) => r.from === f && r.to === t);
      if (had) had.paused = paused;
      else if (paused) P.rights.push({ from: f!, to: t!, owner: o.owner!, level: "none", paused: true, setAt: 1 });
    }
  }
  if (!paused) P.rights = P.rights.filter((r) => r.level !== "none");
}

const USAGE_COLS = [
  { key: "period", label: "Day", unit: "date" },
  { key: "people", label: "People", unit: "count" },
  { key: "reporters", label: "Reporters", unit: "count" },
  { key: "sessions", label: "Sessions", unit: "count" },
  { key: "peakLive", label: "Most live", unit: "count" },
];
const SPEND_COLS = [
  { key: "period", label: "Day", unit: "date" },
  { key: "key", label: "Model", unit: "text" },
  { key: "sessions", label: "Sessions", unit: "count" },
  { key: "tokIn", label: "Tokens in", unit: "tokens" },
  { key: "tokOut", label: "Tokens out", unit: "tokens" },
  { key: "costUsd", label: "Spend", unit: "usd" },
  { key: "unpricedSessions", label: "Unpriced sessions", unit: "count" },
];

const col = (key: string, label: string, unit: string) => ({ key, label, unit });

/** A report as the server would answer it (docs/spec/ "Reports (#484)"), with the query echoed back. */
function fakeReport(report: string, url: URL) {
  const from = url.searchParams.get("from") ?? "2026-10-01";
  const to = url.searchParams.get("to") ?? "2026-10-20";
  const base = { report, from, to, tz: "Europe/Berlin", basedOn: "rollups and live", oldestDay: "2026-03-02" };
  const by = url.searchParams.get("by") ?? "day";
  if (report === "usage") {
    return {
      ...base,
      by,
      columns: USAGE_COLS,
      rows: [
        { period: "2026-10-19", people: 9, reporters: 13, sessions: 69, peakLive: 8 },
        { period: "2026-10-12", people: 10, reporters: 15, sessions: 88, peakLive: 9 },
      ],
      total: { period: null, people: 11, reporters: 16, sessions: 157, peakLive: 9 },
    };
  }
  if (report === "spend") {
    const rows: Record<string, unknown>[] = url.searchParams.get("breakdown") === "model" ? [{ period: "2026-10", key: "Sonnet 5.5", sessions: 181, tokIn: 88_600_000, tokOut: 5_400_000, costUsd: 301.15, unpricedSessions: 0 }, { period: "2026-10", key: "mystery-model", sessions: 3, tokIn: 400_000, tokOut: 100_000, costUsd: null, unpricedSessions: 3 }] : [{ period: "2026-10", sessions: 184, tokIn: 89_000_000, tokOut: 5_500_000, costUsd: 301.15, unpricedSessions: 3 }];
    return { ...base, by, columns: SPEND_COLS.filter((c) => c.key !== "key" || rows[0]!.key !== undefined), rows, total: { sessions: 184, tokIn: 89_000_000, tokOut: 5_500_000, costUsd: 301.15, unpricedSessions: 3 } };
  }
  if (report === "people") {
    return {
      ...base,
      columns: [{ key: "person", label: "Person", unit: "text" }, { key: "group", label: "Group", unit: "text" }, { key: "sessions", label: "Sessions", unit: "count" }, { key: "lastReportAt", label: "Last report", unit: "time" }, { key: "state", label: "State", unit: "text" }],
      rows: [
        { person: "Maya Okafor", group: "Platform", sessions: 40, lastReportAt: 1_760_000_000_000, state: "active" },
        { person: "Jonas Weber", group: null, sessions: 0, lastReportAt: null, state: "never" },
      ],
      total: null,
      summary: { people: 2, groups: 1, reporters: 3, reporterVersions: { "1.2.2": 3 }, engineVersions: { "2.1.299": 2 } },
    };
  }
  if (report === "sessions") {
    return { ...base, by, columns: [{ key: "period", label: "Day", unit: "date" }, { key: "key", label: "Outcome", unit: "text" }, { key: "sessions", label: "Sessions", unit: "count" }, { key: "avgDurationS", label: "Average duration", unit: "seconds" }, { key: "maxContextPct", label: "Fullest window", unit: "percent" }], rows: [{ period: "2026-10-19", key: "ended", sessions: 12, avgDurationS: 754, maxContextPct: 91 }], total: { sessions: 12, blowouts: 1 } };
  }
  if (report === "harness") {
    const harness = url.searchParams.get("harness") ?? "";
    const harnesses = ["claude-code", "opencode"];
    const cols = (...k: [string, string, string][]) => k.map(([key, label, unit]) => ({ key, label, unit }));
    if (url.searchParams.get("breakdown") === "platform") {
      const rows = [
        { harness: "claude-code", platform: "macOS", version: "1.5.1", reporters: 4, status: "Current" },
        { harness: "claude-code", platform: "Linux", version: "1.4.0", reporters: 1, status: "Update available" },
        { harness: "opencode", platform: "Not reported", version: "1.5.1", reporters: 1, status: "Current" },
      ].filter((x) => harness === "" || x.harness === harness);
      return { ...base, by: null, harnesses, columns: cols(["harness", "Harness", "text"], ["platform", "Platform", "text"], ["version", "Reporter version", "text"], ["reporters", "Reporters", "count"], ["status", "Status", "text"]), rows, total: { reporters: rows.reduce((n, r) => n + r.reporters, 0) } };
    }
    if (url.searchParams.get("breakdown") === "behind") {
      const all = [
        { period: "2026-10-12", harness: "claude-code", newest: "2.1.319", reporters: 10, onNewest: 5, behind: 5 },
        { period: "2026-10-12", harness: "opencode", newest: "1.4.2", reporters: 3, onNewest: 3, behind: 0 },
        { period: "2026-10-19", harness: "claude-code", newest: "2.1.319", reporters: 6, onNewest: 4, behind: 2 },
        { period: "2026-10-19", harness: "opencode", newest: "1.4.2", reporters: 2, onNewest: 2, behind: 0 },
      ].filter((x) => harness === "" || x.harness === harness);
      return { ...base, by, harnesses, columns: cols(["period", "Period", "date"], ["harness", "Harness", "text"], ["newest", "Newest seen", "text"], ["reporters", "Reporters", "count"], ["onNewest", "On the newest", "count"], ["behind", "Behind", "count"]), rows: all, total: {} };
    }
    const all = [
      { harness: "claude-code", version: "2.1.319", previous: "2.1.305", feature: "field:tool_response.duration_ms", kind: "field", before: 98, now: 0, reporters: 4, effect: "Call duration on Tools shows a dash." },
      { harness: "claude-code", version: "2.1.319", previous: "2.1.305", feature: "hook:tool.check", kind: "hook", before: 96, now: 0, reporters: 4, effect: "Permission prompts are not counted." },
      { harness: "opencode", version: "1.4.2", previous: "1.3.9", feature: "tool:webfetch", kind: "tool", before: 31, now: 2, reporters: 2, effect: "Calls by tool shows no webfetch for OpenCode. A person may simply have stopped using it." },
    ].filter((x) => harness === "" || x.harness === harness);
    const versions = new Set(all.map((x) => `${x.harness}${x.version}`)).size;
    return { ...base, by: null, harnesses, columns: cols(["harness", "Harness", "text"], ["version", "Version", "text"], ["previous", "Compared with", "text"], ["feature", "What stopped", "text"], ["kind", "Kind", "text"], ["before", "Seen before", "percent"], ["now", "Seen now", "percent"], ["reporters", "Reporters on it", "count"], ["effect", "What it affects", "text"]), rows: all, total: { features: all.length, versions, reporters: harness === "opencode" ? 2 : harness === "claude-code" ? 4 : 6 } };
  }
  if (report === "workload" && url.searchParams.get("breakdown") === "places") {
    const rows = [
      { person: "Maya Okafor", group: "Platform", projects: 4, branches: 19, topProject: "acme/podium" },
      { person: "Jonas Weber", group: "Research", projects: 3, branches: 11, topProject: "acme/eval" },
      { person: "Cai Lindqvist", group: "Platform", projects: 0, branches: 0, topProject: null },
    ];
    return { ...base, by: null, harnesses: ["claude-code", "opencode"], columns: [col("person", "Person", "text"), col("group", "Group", "text"), col("projects", "Projects", "count"), col("branches", "Branches", "count"), col("topProject", "Most used project", "text")], rows, total: { people: 3, projects: 6, branches: 27 } };
  }
  if (report === "tools") {
    const harness = url.searchParams.get("harness") ?? "";
    const breakdown = url.searchParams.get("breakdown") ?? "tool";
    const harnesses = ["claude-code", "opencode"];
    if (breakdown === "skills") {
      const rows = [
        { skill: "code-review", harness: "claude-code", sessions: 38, people: 5 },
        { skill: "code-review", harness: "opencode", sessions: 4, people: 1 },
        { skill: "simplify", harness: "claude-code", sessions: 17, people: 3 },
      ].filter((x) => harness === "" || x.harness === harness);
      return { ...base, by: null, harnesses, columns: [col("skill", "Skill", "text"), col("harness", "Harness", "text"), col("sessions", "Sessions that used it", "count"), col("people", "People", "count")], rows, total: { skills: 2 }, bySkill: [{ skill: "code-review", sessions: 42, people: 5 }, { skill: "simplify", sessions: 17, people: 3 }] };
    }
    if (breakdown === "session") {
      const all = [{ period: "2026-10-19", harness: "claude-code", sessions: 14, median: 58, p90: 214 }, { period: "2026-10-19", harness: "opencode", sessions: 6, median: 49, p90: 171 }];
      const rows = all.filter((x) => harness === "" || x.harness === harness);
      return { ...base, by, harnesses, columns: [{ key: "period", label: "Period", unit: "date" }, { key: "harness", label: "Harness", unit: "text" }, { key: "sessions", label: "Sessions", unit: "count" }, { key: "median", label: "Median calls", unit: "count" }, { key: "p90", label: "90th percentile calls", unit: "count" }], rows, total: { sessions: rows.reduce((n, x) => n + x.sessions, 0), median: 55, p90: 203 }, byHarness: all.map(({ harness: h, sessions, median, p90 }) => ({ harness: h, sessions, median, p90 })) };
    }
    const keyed = (x: { harness: string }) => harness === "" || x.harness === harness;
    const cols = (...k: [string, string, string][]) => k.map(([key, label, unit]) => ({ key, label, unit }));
    const toolCols = cols(["period", "Period", "date"], ["harness", "Harness", "text"], ["server", "MCP server", "text"], ["tool", "Tool", "text"]);
    if (breakdown === "failures") {
      const all = [
        { period: "2026-10-19", harness: "claude-code", server: "", tool: "Bash", calls: 4310, failed: 150, rate: 3.5, stored: 2, sessionIds: ["s1", "s2"] },
        { period: "2026-10-19", harness: "opencode", server: "", tool: "Bash", calls: 1594, failed: 64, rate: 4, stored: 0 },
        { period: "2026-10-19", harness: "claude-code", server: "", tool: "Read", calls: 3602, failed: 22, rate: 0.6, stored: 3 },
        { period: "2026-10-19", harness: "claude-code", server: "github", tool: "search_code", calls: 900, failed: 12, rate: 1.3, stored: 1, sessionIds: ["s3"] },
        { period: "2026-10-19", harness: "claude-code", server: "github", tool: "get_file", calls: 400, failed: 11, rate: 2.8, stored: 0 },
      ].filter(keyed);
      const sum = (k: "calls" | "failed") => rows.reduce((n, x) => n + x[k], 0);
      const rows = all;
      return { ...base, by, harnesses, columns: [...toolCols, ...cols(["calls", "Calls", "count"], ["failed", "Failures", "count"], ["rate", "Failure rate", "percent"], ["stored", "Sessions in History", "count"], ["sessionIds", "Sessions", "text"])], rows, total: { calls: sum("calls"), failed: sum("failed") } };
    }
    if (breakdown === "prompts") {
      const rows = [
        { period: "2026-10-19", harness: "claude-code", server: "", tool: "Bash", calls: 4310, asked: 500, allowed: 430, denied: 50, noAnswer: 20, podium: 100 },
        { period: "2026-10-19", harness: "opencode", server: "", tool: "Bash", calls: 1594, asked: 140, allowed: 118, denied: 21, noAnswer: 1, podium: 39 },
        { period: "2026-10-19", harness: "claude-code", server: "github", tool: "search_code", calls: 900, asked: 52, allowed: 49, denied: 2, noAnswer: 1, podium: 9 },
      ].filter(keyed);
      const sum = (k: "asked" | "allowed" | "denied" | "noAnswer" | "podium") => rows.reduce((n, x) => n + x[k], 0);
      return { ...base, by, harnesses, columns: [...toolCols, ...cols(["calls", "Calls", "count"], ["asked", "Asked", "count"], ["allowed", "Allowed", "count"], ["denied", "Denied", "count"], ["noAnswer", "No answer", "count"], ["podium", "Answered in Podium", "count"])], rows, total: { calls: 10806, asked: sum("asked"), allowed: sum("allowed"), denied: sum("denied"), noAnswer: sum("noAnswer"), podium: sum("podium") } };
    }
    if (breakdown === "duration") {
      const timed = harness === "" || harness === "claude-code";
      const rows = timed ? [{ period: "2026-10-19", harness: "claude-code", server: "", tool: "Bash", timed: 4310, p50Ms: 1800, p95Ms: 41000 }] : [];
      const byTool = timed ? [
        { server: "", tool: "Bash", timed: 4310, p50Ms: 1800, p95Ms: 41000 },
        { server: "github", tool: "", timed: 1300, p50Ms: 900, p95Ms: 4200 },
        { server: "github", tool: "search_code", timed: 900, p50Ms: 800, p95Ms: 3900 },
        { server: "", tool: "Read", timed: 3602, p50Ms: 40, p95Ms: 310 },
      ] : [];
      return { ...base, by, harnesses, timedHarnesses: timed ? ["claude-code"] : [], byTool, columns: [...toolCols, ...cols(["timed", "Calls timed", "count"], ["p50Ms", "Median (ms)", "count"], ["p95Ms", "95th percentile (ms)", "count"])], rows, total: timed ? { timed: 9212, p50Ms: 80, p95Ms: 9400 } : { timed: 0, p50Ms: 0, p95Ms: 0 } };
    }
    if (breakdown === "version") {
      const all = [
        { period: "2026-10-12", harness: "claude-code", version: "2.1.305", reporters: 3, newest: "Older" }, { period: "2026-10-12", harness: "claude-code", version: "2.1.319", reporters: 5, newest: "Newest seen" },
        { period: "2026-10-19", harness: "claude-code", version: "2.1.305", reporters: 2, newest: "Older" }, { period: "2026-10-19", harness: "claude-code", version: "2.1.319", reporters: 4, newest: "Newest seen" },
        { period: "2026-10-19", harness: "opencode", version: "1.4.2", reporters: 2, newest: "Newest seen" },
      ];
      const rows = all.filter((x) => harness === "" || x.harness === harness);
      return { ...base, by, harnesses, columns: [{ key: "period", label: "Period", unit: "date" }, { key: "harness", label: "Harness", unit: "text" }, { key: "version", label: "Version", unit: "text" }, { key: "reporters", label: "Reporters", unit: "count" }, { key: "newest", label: "Newest", unit: "text" }], rows, total: {}, behind: [{ harness: "claude-code", newest: "2.1.319", behind: 2, reporters: 6 }, { harness: "opencode", newest: "1.4.2", behind: 0, reporters: 2 }].filter((x) => harness === "" || x.harness === harness) };
    }
    const all = [
      { period: "2026-10-12", harness: "claude-code", server: "", tool: "Bash", calls: 4310 }, { period: "2026-10-12", harness: "opencode", server: "", tool: "Bash", calls: 1594 },
      { period: "2026-10-19", harness: "claude-code", server: "", tool: "Read", calls: 3602 }, { period: "2026-10-19", harness: "claude-code", server: "github", tool: "search_code", calls: 900 },
      { period: "2026-10-19", harness: "opencode", server: "github", tool: "search_code", calls: 220 }, { period: "2026-10-19", harness: "claude-code", server: "github", tool: "get_file", calls: 400 },
    ];
    const rows = all.filter((x) => harness === "" || x.harness === harness);
    return { ...base, by, harnesses, columns: [{ key: "period", label: "Period", unit: "date" }, { key: "harness", label: "Harness", unit: "text" }, { key: "server", label: "MCP server", unit: "text" }, { key: "tool", label: "Tool", unit: "text" }, { key: "calls", label: "Calls", unit: "count" }], rows, total: { calls: rows.reduce((n, x) => n + x.calls, 0) } };
  }
  if (report === "sessiontime") {
    const harness = url.searchParams.get("harness") ?? "";
    const breakdown = url.searchParams.get("breakdown") ?? "time";
    const harnesses = ["claude-code", "opencode"];
    const keep = <T extends { harness: string }>(all: T[]): T[] => all.filter((x) => harness === "" || x.harness === harness);
    const col = (key: string, label: string, unit: string) => ({ key, label, unit });
    const extra = { harnesses, waitSince: "2026-10-12" };
    if (breakdown === "reason") {
      return {
        ...base, ...extra, by: null, columns: [col("reason", "Waiting for", "text"), col("harness", "Harness", "text"), col("waits", "Waits", "count"), col("waitS", "Time waiting", "seconds"), col("avgWaitS", "Average wait", "seconds"), col("sharePct", "Share", "percent")],
        rows: keep([{ reason: "permission", harness: "claude-code", waits: 640, waitS: 1865, avgWaitS: 175, sharePct: 56 }, { reason: "question", harness: "opencode", waits: 186, waitS: 1120, avgWaitS: 361, sharePct: 34 }]),
        total: { waits: 826, waitS: 2985, avgWaitS: 217 },
        byReason: [{ reason: "permission", waits: 640, waitS: 1865, avgWaitS: 175, sharePct: 62.5 }, { reason: "question", waits: 186, waitS: 1120, avgWaitS: 361, sharePct: 37.5 }, { reason: "plan", waits: 0, waitS: 0, avgWaitS: null, sharePct: 0 }],
      };
    }
    // answers sent from Podium and how long sessions had waited for them (#725): counting began on 2026-10-05, so the first two weeks are dashes
    if (breakdown === "answers") {
      const kinds = (permission: number, question: number, plan: number, message: number) => ({ permission, question, plan, message, all: permission + question + plan + message });
      const all = [{ period: "2026-10-05", harness: "claude-code", ...kinds(33, 13, 5, 7) }, { period: "2026-10-05", harness: "opencode", ...kinds(0, 0, 0, 0) }, { period: "2026-10-12", harness: "claude-code", ...kinds(20, 7, 2, 5) }, { period: "2026-10-12", harness: "opencode", ...kinds(5, 2, 0, 3) }];
      const dash = { permission: null, question: null, plan: null, message: null, all: null };
      const total = harness === "opencode" ? kinds(5, 2, 0, 3) : harness === "claude-code" ? kinds(53, 20, 7, 12) : kinds(58, 22, 7, 15);
      return {
        ...base, harnesses, answersSince: "2026-10-05", by, partial: true,
        columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col("permission", "Permission", "count"), col("question", "Question", "count"), col("plan", "Plan", "count"), col("message", "Message", "count"), col("all", "All", "count")],
        rows: keep(all), total,
        periods: [{ period: "2026-09-21", ...dash }, { period: "2026-09-28", ...dash }, { period: "2026-10-05", ...kinds(33, 13, 5, 7) }, { period: "2026-10-12", ...kinds(25, 9, 2, 8) }],
        byHarness: keep([{ harness: "claude-code", ...kinds(53, 20, 7, 12) }, { harness: "opencode", ...kinds(5, 2, 0, 3) }]),
      };
    }
    if (breakdown === "answerwait") {
      const all = [{ period: "2026-10-05", harness: "claude-code", answers: 51, medianS: 40, p90S: 380 }, { period: "2026-10-12", harness: "opencode", answers: 7, medianS: 45, p90S: 390 }];
      const mine = harness === "opencode" ? { answers: 7, medianS: 45, p90S: 390 } : harness === "claude-code" ? { answers: 51, medianS: 30, p90S: 300 } : { answers: 58, medianS: 32, p90S: 320 };
      return {
        ...base, harnesses, answersSince: "2026-10-05", by, partial: true,
        columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col("answers", "Answers with a wait", "count"), col("medianS", "Median wait", "seconds"), col("p90S", "90th percentile wait", "seconds")],
        rows: keep(all), total: mine,
        periods: [{ period: "2026-09-21", answers: null, medianS: null, p90S: null }, { period: "2026-09-28", answers: null, medianS: null, p90S: null }, { period: "2026-10-05", answers: 51, medianS: 40, p90S: 380 }, { period: "2026-10-12", answers: 7, medianS: 45, p90S: 390 }],
        kinds: [{ kind: "permission", answers: 58, medianS: 18, p90S: 130 }, { kind: "question", answers: 22, medianS: 100, p90S: 540 }, { kind: "plan", answers: 7, medianS: 185, p90S: 660 }, { kind: "message", answers: 15, medianS: null, p90S: null }],
        byHarness: keep([{ harness: "claude-code", answers: 51, medianS: 30, p90S: 300 }, { harness: "opencode", answers: 7, medianS: 45, p90S: 390 }]),
      };
    }
    if (breakdown === "agents") {
      const rows = keep([
        { type: "general-purpose", harness: "claude-code", agents: 520, sharePct: 42.8 }, { type: "general-purpose", harness: "opencode", agents: 96, sharePct: 7.9 }, { type: "Explore", harness: "claude-code", agents: 310, sharePct: 25.5 },
        { type: "Plan", harness: "claude-code", agents: 96, sharePct: 7.9 }, { type: "Review", harness: "claude-code", agents: 60, sharePct: 4.9 }, { type: "build", harness: "opencode", agents: 46, sharePct: 3.8 },
      ]);
      return { ...base, ...extra, by: null, columns: [col("type", "Agent type", "text"), col("harness", "Harness", "text"), col("agents", "Agents launched", "count"), col("sharePct", "Share", "percent")], rows, total: { agents: rows.reduce((n, x) => n + x.agents, 0), sessions: 312, agentsPerSession: 3.9 } };
    }
    if (breakdown === "depth") {
      const rows = keep([{ depth: 1, harness: "claude-code", agents: 1010, sharePct: 83 }, { depth: 1, harness: "opencode", agents: 124, sharePct: 10.2 }, { depth: 2, harness: "claude-code", agents: 58, sharePct: 4.8 }, { depth: 3, harness: "opencode", agents: 2, sharePct: 0.2 }]);
      return { ...base, ...extra, by: null, columns: [col("depth", "Chain depth", "count"), col("harness", "Harness", "text"), col("agents", "Agents", "count"), col("sharePct", "Share", "percent")], rows, total: { agents: rows.reduce((n, x) => n + x.agents, 0), deepest: 4 } };
    }
    const all = [
      { period: "2026-10-05", harness: "claude-code", sessions: 60, avgDurationS: 3400, maxDurationS: 25_500, waitS: 72_360, waitSharePct: 24 }, { period: "2026-10-12", harness: "claude-code", sessions: 50, avgDurationS: 3000, maxDurationS: 17_700, waitS: 39_240, waitSharePct: 19 },
      { period: "2026-10-12", harness: "opencode", sessions: 19, avgDurationS: 2700, maxDurationS: 13_200, waitS: 9000, waitSharePct: 17 },
    ];
    const rows = keep(all);
    return {
      ...base, ...extra, by, columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col("sessions", "Sessions", "count"), col("avgDurationS", "Average length", "seconds"), col("maxDurationS", "Longest", "seconds"), col("waitS", "Time waiting on people", "seconds"), col("waitSharePct", "Share of time waiting", "percent")],
      rows, total: { sessions: 129, avgDurationS: 3100, maxDurationS: 25_500, waitS: 120_600, waitSharePct: 21 },
      periods: [{ period: "2026-10-05", sessions: 60, avgDurationS: 3400, maxDurationS: 25_500, waitS: 72_360, waitSharePct: 24 }, { period: "2026-10-12", sessions: 69, avgDurationS: 2950, maxDurationS: 17_700, waitS: 48_240, waitSharePct: 18 }],
      byHarness: keep([{ harness: "claude-code", sessions: 110, avgDurationS: 3200, maxDurationS: 25_500, waitS: 111_600, waitSharePct: 21 }, { harness: "opencode", sessions: 19, avgDurationS: 2700, maxDurationS: 13_200, waitS: 9000, waitSharePct: 17 }]),
    };
  }
  if (report === "costs") {
    const harness = url.searchParams.get("harness") ?? "";
    const breakdown = url.searchParams.get("breakdown") ?? "model";
    const harnesses = ["claude-code", "opencode"];
    const col = (key: string, label: string, unit: string) => ({ key, label, unit });
    const keep = <T extends { harness: string }>(all: T[]): T[] => all.filter((x) => harness === "" || x.harness === harness);
    const extra = { harnesses };
    if (breakdown === "tool") {
      const tools = [{ tool: "Bash", sessions: 248, avgSpendUsd: 2.71, avgCalls: 31 }, { tool: "Edit", sessions: 231, avgSpendUsd: 2.94, avgCalls: 19 }, { tool: "WebFetch", sessions: 52, avgSpendUsd: null, avgCalls: 27 }];
      return { ...base, ...extra, by: null, columns: [col("tool", "Tool", "text"), col("harness", "Harness", "text"), col("sessions", "Sessions that called it", "count"), col("avgSpendUsd", "Average spend of those sessions", "usd"), col("avgCalls", "Average calls of it in a session", "count")], rows: tools.map((t) => ({ ...t, harness: "claude-code" })), total: { tools: tools.length }, tools };
    }
    if (breakdown === "tokens") {
      const periods = [{ period: "2026-10-05", tokIn: 10_200_000, tokOut: 1_400_000, tokCr: 49_900_000, tokCw: 5_800_000, cacheHitPct: 76 }, { period: "2026-10-12", tokIn: 8_400_000, tokOut: 1_100_000, tokCr: 41_600_000, tokCw: 4_900_000, cacheHitPct: 76 }];
      return {
        ...base, ...extra, by, columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col("tokIn", "Input tokens", "tokens"), col("tokOut", "Output tokens", "tokens"), col("tokCr", "Cache read tokens", "tokens"), col("tokCw", "Cache write tokens", "tokens"), col("cacheHitPct", "Cache hit rate", "percent")],
        rows: keep(periods.map((p) => ({ ...p, harness: "claude-code" }))), total: { tokIn: 18_600_000, tokOut: 2_500_000, tokCr: 91_500_000, tokCw: 10_700_000, cacheHitPct: 76 }, periods,
        byHarness: keep([{ harness: "claude-code", tokIn: 14_000_000, tokOut: 2_000_000, tokCr: 80_000_000, tokCw: 9_000_000, cacheHitPct: 78 }, { harness: "opencode", tokIn: 4_600_000, tokOut: 500_000, tokCr: 11_500_000, tokCw: 1_700_000, cacheHitPct: 65 }]),
      };
    }
    if (breakdown === "mix") {
      const mixOf = url.searchParams.get("mixof") ?? "model";
      const names = mixOf === "effort" ? ["high", "-"] : ["Opus 5.5", "Sonnet 5.5", "-"];
      const combined = ["2026-10-05", "2026-10-12"].flatMap((period) => names.map((n, i) => ({ period, [mixOf]: n, sessions: [30, 20, 10][i] ?? 0, sharePct: [50, 33, 17][i] ?? 0 })));
      return { ...base, ...extra, by, mixOf, columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col(mixOf, mixOf === "model" ? "Model" : "Effort", "text"), col("sessions", "Sessions", "count"), col("sharePct", "Share of sessions", "percent")], rows: keep(combined.map((c) => ({ ...c, harness: "claude-code" }))), total: { sessions: 120 }, combined, periods: [{ period: "2026-10-05", sessions: 60 }, { period: "2026-10-12", sessions: 60 }] };
    }
    if (breakdown === "context") {
      return {
        ...base, ...extra, by, columns: [col("period", "Period", "date"), col("harness", "Harness", "text"), col("sessions", "Sessions", "count")], rows: keep([{ period: "2026-10-05", harness: "claude-code", sessions: 60 }, { period: "2026-10-05", harness: "opencode", sessions: 30 }]),
        total: { sessions: 120, endedLow: 60, endedMid: 40, endedHigh: 14, endedUnknown: 6, endedHighPct: 12.3, compacted: 18, cleared: 7 },
        byHarness: keep([{ harness: "claude-code", sessions: 90, endedLow: 40, endedMid: 30, endedHigh: 14, endedUnknown: 6, endedHighPct: 16.7, compacted: 18, cleared: 7 }, { harness: "opencode", sessions: 30, endedLow: 20, endedMid: 10, endedHigh: 0, endedUnknown: 0, endedHighPct: 0, compacted: 0, cleared: 0 }]),
      };
    }
    const models = [{ model: "Opus 5.5", sessions: 96, calls: 4118, spendUsd: 412.8, perCallUsd: 0.1, perSessionUsd: 4.3 }, { model: "mystery-model", sessions: 3, calls: 122, spendUsd: null, perCallUsd: null, perSessionUsd: null }];
    return {
      ...base, ...extra, by: null, columns: [col("model", "Model", "text"), col("harness", "Harness", "text"), col("sessions", "Sessions", "count"), col("calls", "Tool calls", "count"), col("spendUsd", "Spend", "usd"), col("perCallUsd", "Per tool call", "usd"), col("perSessionUsd", "Per session", "usd")],
      rows: keep(models.map((m) => ({ ...m, harness: "claude-code" }))), total: { sessions: 99, pricedSessions: 96, pricedCalls: 4118, unpricedCalls: 122, spendUsd: 412.8, perCallUsd: 0.1, perSessionUsd: 4.3 }, models,
    };
  }
  if (report === "workload") {
    const harness = url.searchParams.get("harness") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const col = (key: string, label: string, unit: string) => ({ key, label, unit });
    const harnesses = ["claude-code", "opencode"];
    if (url.searchParams.get("breakdown") === "hour") {
      const peaks = [0, 0, 0, 0, 0, 0, 1, 2, 4, 7, 8, 9, 6, 7, 9, 8, 7, 5, 3, 2, 2, 1, 1, 0];
      const rows = peaks.map((p, h) => ({ hour: `${String(h).padStart(2, "0")}:00`, harness: harness === "" ? "all" : harness, peak: harness === "opencode" ? Math.round(p * 0.3) : p }));
      return { ...base, harnesses, by: null, columns: [col("hour", "Hour", "text"), col("harness", "Harness", "text"), col("peak", "Most sessions live at once", "count")], rows, total: { peak: 9, busiestHour: "11:00" } };
    }
    const all = [
      { person: "Maya Okafor", group: "Platform", activeDays: 22, sessions: 118, perActiveDay: 5.4, busiestDay: "2026-10-07", busiestDaySessions: 11 },
      { person: "Jonas Weber", group: "Research", activeDays: 19, sessions: 74, perActiveDay: 3.9, busiestDay: "2026-10-14", busiestDaySessions: 8 },
      { person: "Cai Lindqvist", group: "Platform", activeDays: 9, sessions: 31, perActiveDay: 3.4, busiestDay: "2026-10-02", busiestDaySessions: 7 },
      { person: "-", group: "-", activeDays: 6, sessions: 14, perActiveDay: 2.3, busiestDay: "2026-10-09", busiestDaySessions: 4 },
    ];
    const rows = all.filter((x) => group === "" || x.group === group);
    return {
      ...base, harnesses, by: null, columns: [col("person", "Person", "text"), col("group", "Group", "text"), col("activeDays", "Days active", "count"), col("sessions", "Sessions", "count"), col("perActiveDay", "Per active day", "count"), col("busiestDay", "Busiest day", "date"), col("busiestDaySessions", "Sessions on busiest day", "count")],
      rows: harness === "opencode" ? rows.slice(0, 1) : rows, total: { people: rows.length, activeDays: 56, sessions: 237, perActiveDay: 4.2, busiestDay: "2026-10-07", busiestDaySessions: 21 },
    };
  }
  if (report === "failures") {
    return {
      ...base,
      by,
      columns: [{ key: "period", label: "Day", unit: "date" }, { key: "key", label: "Class", unit: "text" }, { key: "count", label: "Count", unit: "count" }, { key: "people", label: "People", unit: "count" }],
      rows: [
        { period: "2026-10-19", key: "Command failed", count: 38, people: 7, sessionIds: ["s1", "s2"] },
        { period: "2026-03-05", key: "Timeout", count: 6, people: 3 },
      ],
      total: { count: 44, people: 8 },
    };
  }
  const kind = url.searchParams.get("kind");
  const entries = [{ t: 1_760_000_000_000, kind: "unlock_failed", detail: "Wrong secret (1)", source: "10.0.0.1" }, { t: 1_759_000_000_000, kind: "person_created", detail: "Created Priya", source: "10.0.0.2" }]; // NOSONAR S1313: made-up private addresses in a fake server, never connected to
  return { ...base, columns: [{ key: "t", label: "When", unit: "time" }, { key: "kind", label: "Kind", unit: "text" }, { key: "detail", label: "What happened", unit: "text" }, { key: "source", label: "From", unit: "text" }], rows: entries.filter((e) => !kind || e.kind === kind), total: null };
}

const FP = "3F:9A:C4:1D:7E:52:B8:06:A1:EE:90:4B:D3:68:2C:F7:0B:5D:E1:93:4A:8C:27:BE:61:D0:F5:39:AC:12:84:6E";
/** A certificate that ends `days` whole days from now (and half a day over, so a test run never crosses the day), or has ended. */
export function fakeCert(days: number, over: Partial<CertInfo> = {}, lasts = 365): CertInfo {
  const end = Date.now() + days * 86_400_000 + (days < 0 ? -43_200_000 : 43_200_000);
  return { fingerprintSha256: FP, subject: "CN=Podium", notBefore: new Date(end - lasts * 86_400_000).toISOString(), notAfter: new Date(end).toISOString(), serial: "01AB", ...over };
}
/** What GET /certificates answers, healthy: a CA with ten years, a serving certificate with 307 days, six names, one earlier certificate. */
export function fakeCerts(over: Partial<CertsView> = {}): CertsView {
  return {
    ca: fakeCert(3650, { subject: "CN=Podium CA", serial: "CA01" }, 3650),
    serving: fakeCert(307),
    names: { dns: ["localhost", "podium.lan"], ip: ["127.0.0.1", "192.0.2.12"] },
    certificateNames: { dns: ["localhost", "podium.lan"], ip: ["127.0.0.1", "192.0.2.12"] },
    previous: [fakeCert(-60, { serial: "0001" })],
    settings: { lifetimeDays: 365, renewBeforeDays: 30, headerCountdown: true },
    reporter: { lifetimeDays: 90 },
    lastRenewed: null,
    lastFailure: null,
    ...over,
  };
}

/** The reporter config file the server makes for a person (#587), with a short stand-in for the PEM. */
const fakeConfig = (name: string) => ({ filename: `reporter-config-${name.toLowerCase()}-1760000000.pem`, content: "# podium-reporter-config v1\n", expires: "2027-01-19T00:00:00.000Z", fingerprint: "AA:BB" });

/** A small in-memory stand-in for /api/admin. */
export function fakeServer(opts: { people?: number; enabled?: boolean; unlocked?: boolean; respondAdmin?: boolean; build?: string | null; nightly?: string | null } = {}) {
  const state = {
    enabled: opts.enabled ?? true,
    unlocked: opts.unlocked ?? false,
    respondAdmin: opts.respondAdmin ?? false,
    /** True once another sign-in to the console ended this browser's Admin session (#1547): GET /session says so while it is locked. */
    endedByAnother: false,
    build: opts.build ?? null,
    nightly: opts.nightly ?? null,
    unlockBodies: [] as unknown[],
    people: Array.from({ length: opts.people ?? 0 }, (_, i): P => ({ id: i + 1, name: `person-${String(i).padStart(3, "0")}`, groupIds: [], revokedAt: null })),
    groups: [] as FakeGroup[],
    me: null as number | null,
    membershipError: null as FakeMemberships["membershipError"],
    listsFail: false,
    groupsFail: false,
    groupError: null as FakeMemberships["groupError"],
    lapsed: false,
    renames: [] as FakeMemberships["renames"],
    archived: [] as FakeMemberships["archived"],
    /** While set, creating a person fails with this status and message. */
    createError: null as { status: number; error: string } | null,
    createBodies: [] as { name: string; groupIds?: number[] }[],
    calls: [] as string[],
    /** The calls that said the page made them by itself. */
    background: [] as string[],
    /** While set, the session ends this long after the last thing a person did, as the server's idle lock does (a test with fake timers). */
    idleMs: null as number | null,
    activeAt: Date.now(),
    /** True makes GET /about fail with a 500. */
    aboutFails: false,
    /** What GET /about answers (#862). */
    about: {
      server: { version: "1.1.0", build: null as string | null, nightly: null as string | null, runtime: "standalone", startedAt: 1_000_000, system: "darwin arm64" },
      stack: { node: "24.11.0", express: "5.3.0" },
      database: { engine: "SQLite", version: "3.50.4", schemaVersion: 52, sizeBytes: 432_013_312 as number | null },
      reporters: [
        { reporterName: "podium-reporter-claudecode", version: "1.5.0", machines: 5, compat: "ok", support: { min: "0.2.0", max: "1.5.0" } },
        { reporterName: "podium-reporter-claudecode", version: "1.3.2", machines: 2, compat: "outdated", support: { min: "0.2.0", max: "1.5.0" } },
        { reporterName: "podium-reporter-opencode", version: "1.5.0", machines: 1, compat: "ok", support: { min: "1.4.0", max: "1.5.0" } },
      ] as unknown[],
      serverTime: 1_000_000 + 3 * 86_400_000 + 4 * 3_600_000,
    },
    expire: false,
    notices: { "background-sessions": true } as Record<string, boolean>,
    features: { "activity-feed": true } as Record<string, boolean>,
    bodies: [] as unknown[],
    showBackground: false,
    cardTitleMachine: false,
    prices: {
      "sonnet-5-5": { std: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } } as { std: PriceSet; long?: PriceSet },
      "haiku-5-5": { std: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, cacheWrite1h: 0.2 }, long: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } } as { std: PriceSet; long?: PriceSet },
    } as Record<string, { std: PriceSet; long?: PriceSet }>,
    builtin: { "sonnet-5-5": 2, "haiku-5-5": 0.1 } as Record<string, number>,
    priceError: "" as string,
    removeBodies: [] as unknown[],
    deleteBodies: [] as { ids: number[] }[],
    deleteError: "",
    /** While set, a person's rotate, revoke or reissue is refused with this message and a 400 (such as the last administrator). */
    personError: "",
    pageLimit: 50,
    rules: [] as { id: number; kind: string; pattern: string; createdAt: number }[],
    forget: { enabled: false, days: 30 },
    /** Certificates (#586): what the Certificates page reads. A test changes it; null answers 404, as a route that is not there does. */
    certs: fakeCerts() as CertsView | null,
    certBodies: [] as Record<string, unknown>[],
    /** While set, saving a certificate setting is refused with this message and a 400; a renewal fails with it and a 500. */
    certError: "",
    renewals: 0,
    /** Orchestrator messaging (#416): off unless a test sets it. */
    peers: null as FakePeers | null,
    peerLimits: null as Record<string, number> | null,
    chatRetainDays: null as number | null,
    chatError: "",
    featureError: "",
    peerLimitError: "",
    proposeError: "",
    proposeBodies: [] as unknown[],
    /** An Admin's read of a request's words (#1389), and its ping: refused with this status and error while set; `offline` makes the ping get no answer. */
    readRefusal: null as { status: number; error: string } | null,
    pingRefusal: null as { status: number; error: string } | null,
    pingOffline: false,
    /** While true, a read's answer waits in `held` too: a read still out. */
    holdRead: false,
    /** While true, a read of a reporter's messaging waits in `held` until a test calls it: a read slower than the interval. */
    holdPeers: false,
    /** While true, the sign-in to respond's answer waits in `held`: the network, between the lock and being let back in. */
    holdReopen: false,
    held: [] as (() => void)[],
    /** Reporting (#484): a test replaces a report's reply by name, or makes the next reads fail with this status. */
    reports: {} as Record<string, unknown>,
    reportStatus: 0,
    /** `GET reports/spend/today/:owner` replies by owner (#482), and the projection (#483). */
    breakdowns: {} as Record<string, unknown>,
    projection: {
      columns: [{ key: "key", label: "Person", unit: "text" }],
      rows: [
        { key: "Maya Okafor", runRatePerDay: 14.8, spentThisMonth: 290.1, projected: 452.9 },
        { key: "Cai Lindqvist", runRatePerDay: null, spentThisMonth: 11.75, projected: null, reason: "history" },
      ],
      total: { runRatePerDay: 38.4, spentThisMonth: 712.4, projected: 1134.8 },
      window: { from: "2026-10-06", to: "2026-10-19", days: 14 },
      horizon: "month",
      unpricedSessions: 3,
      historyDays: 40,
    } as unknown,
    retention: {
      tables: [{ name: "Usage", rows: 2418, oldestDay: "2026-03-02", keptDays: 395 }],
      detail: [{ name: "Per-second samples", keptDays: 1 }, { name: "Admin log", keptDays: 90 }],
    } as unknown,
    /** Activity history (#432): the Data page's state, the preview a save gets, and the stored sessions the second page lists. */
    activity: { settings: { policy: "default", n: 30, unit: "days", capGb: null }, totals: { entries: 0, bytes: 0, sessions: 0, fileBytes: 0 }, lastPurge: null, authOn: true } as ActivityHistoryState,
    activityError: "",
    /** While set, reading the settings fails with this message. */
    settingsError: "",
    previewBodies: [] as unknown[],
    preview: { entries: 0, bytes: 0, sessions: 0, stopsCapturing: false } as ActivityHistoryPreview,
    previewError: "",
    stored: [] as StoredSessionRow[],
    storedDeleteBodies: [] as unknown[],
    storedDeleteResult: null as StoredDeleteResult | null,
    storedError: "",
    /** While set, a delete is refused with this message and a 400. */
    storedBadRequest: "",
    /** Session recording (#353): off unless a test sets it. `recordings` are the Admin table's rows, `storedRecordings` what Source = Recordings lists. */
    recording: null as { settings: RecordingSettings; totals: { recordings: number; bytes: number; running: number }; authOn: boolean } | null,
    recordings: [] as RecordingAdminRow[],
    storedRecordings: [] as StoredSessionRow[],
    recordingError: "",
    reporters: [
      { key: "9f3a1c7d2e40", state: "reporting", name: "studio-m2", named: true, who: "Dana", credential: "pdm_3f9a1c07b2e4", adminSecret: false, version: "0.13.0", reporterName: "podium-reporter", compat: "ok", firstSeenAt: 1_000, lastSeenAt: 40_000, sessions: 142, live: 3 },
      { key: "addr:10.4.0.52", state: "silent", name: "10.4.0.52", named: false, who: "Admin", credential: "admin secret", adminSecret: true, version: "0.9.2", reporterName: "podium-reporter", compat: "outdated", firstSeenAt: 1_000, lastSeenAt: 1_000, sessions: 9, live: 0 }, // NOSONAR S1313: a made-up private address in a fake server, never connected to
    ] as { key: string; state: string; name: string; named: boolean; who: string; credential: string | null; adminSecret: boolean; version: string; reporterName: string; compat: string; firstSeenAt: number; lastSeenAt: number; sessions: number; live: number }[],
  };
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const row = (p: P) => ({ ...membershipOf(state, p), credential: "pdm_0123456789ab", createdAt: 1, rotatedAt: null, lastReportAt: null, machineCount: p.machines?.length ?? 0, certificate: p.certificate ?? null });
  /** The sessions of one page of a reporter's details: session-1 is the newest. */
  const recentPage = (total: number, url: URL) => {
    const size = Number(url.searchParams.get("pageSize") ?? 50);
    const from = (Number(url.searchParams.get("page") ?? 1) - 1) * size;
    return Array.from({ length: Math.max(0, Math.min(size, total - from)) }, (_, i) => ({ id: `s${from + i + 1}`, name: `session-${from + i + 1}`, status: "ended", lastSeenAt: 99_000 - from - i, costUsd: 1.84 }));
  };
  const fetchFn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "https://x");
    const method = init?.method ?? "GET";
    const path = url.pathname.replace(/^.*\/api\/admin/, "");
    state.calls.push(`${method} ${path}${url.search}`);
    if (path === "/session") return json(200, { enabled: state.enabled, unlocked: state.unlocked, personId: state.unlocked ? state.me : null, ...(!state.unlocked && state.endedByAnother ? { ended: "another-sign-in" } : {}), version: "1.1.0", build: state.build, nightly: state.nightly });
    if (path === "/unlock/from-respond") {
      if (!state.respondAdmin) return json(401, { ok: false, error: "not signed in as an Administrator" });
      const reopen = () => {
        state.unlocked = true;
        state.activeAt = Date.now();
        return json(200, { ok: true });
      };
      return state.holdReopen ? new Promise<void>((go) => state.held.push(go)).then(reopen) : reopen();
    }
    if (path === "/unlock") {
      const body = JSON.parse(String(init?.body)) as { name?: string; token?: string };
      state.unlockBodies.push(body);
      if (body.name === "Priya" && body.token === "right") {
        state.unlocked = true;
        return json(200, { ok: true });
      }
      return json(401, { ok: false, error: "wrong name or token" });
    }
    if (state.idleMs !== null && Date.now() - state.activeAt > state.idleMs) state.unlocked = false;
    if (state.expire || !state.unlocked) return json(401, { ok: false, error: "locked" });
    // As the server counts activity: not the header's count, not a read's ping, and not what a page asks again by itself.
    const background = (init?.headers as Record<string, string> | undefined)?.["X-Podium-Background"] !== undefined;
    if (background) state.background.push(`${method} ${path}`);
    else if (url.pathname.includes("/api/admin/") && path !== "/notice" && !path.endsWith("/reading")) state.activeAt = Date.now();
    if (path === "/lock") {
      state.unlocked = false;
      return json(200, { ok: true });
    }
    if (path === "/people" && method === "GET") {
      const list = listed(url, state.people.map(row), { groups: (p) => p.groupCount, machines: (p) => p.machineCount, token: (p) => (p.revokedAt === null ? 0 : 1) });
      return json(200, { ...list, groups: state.groups });
    }
    const grouped = groupRoutes(state, url, path, method, () => JSON.parse(String(init?.body)) as unknown);
    if (grouped) return json(...grouped);
    if (path === "/people/delete" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { ids: number[] };
      state.deleteBodies.push(b);
      if (state.deleteError) return json(400, { ok: false, error: state.deleteError });
      const before = state.people.length;
      state.people = state.people.filter((p) => !b.ids.includes(p.id));
      return json(200, { ok: true, removed: before - state.people.length });
    }
    if (path === "/people" && method === "POST") {
      const body = JSON.parse(String(init?.body)) as { name: string; groupIds?: number[] };
      state.createBodies.push(body);
      if (state.createError) return json(state.createError.status, { ok: false, error: state.createError.error });
      const { name } = body;
      const p: P = { id: state.people.length + 1, name, groupIds: body.groupIds ?? [], revokedAt: null };
      state.people.push(p);
      return json(201, { ok: true, person: row(p), token: "pdm_aaaaaaaaaaaa_" + "b".repeat(48), config: fakeConfig(name) });
    }
    const act = /^\/people\/(\d+)\/(rotate|revoke|revoke-all|certificate\/revoke|certificate\/reissue)$/.exec(path);
    if (act && method === "POST") {
      const who = state.people.find((x) => x.id === Number(act[1]))!;
      if (state.personError) return json(400, { ok: false, error: state.personError });
      if (act[2] === "rotate") {
        who.revokedAt = null;
        return json(200, { ok: true, person: row(who), token: "pdm_cccccccccccc_" + "d".repeat(48) });
      }
      if (act[2] === "certificate/reissue") {
        who.certificate = { notAfter: "2027-01-19T00:00:00.000Z", revoked: false };
        return json(200, { ok: true, config: fakeConfig(who.name) });
      }
      if (act[2] !== "certificate/revoke") who.revokedAt = 5;
      if (act[2] !== "revoke") who.certificate = { notAfter: who.certificate?.notAfter ?? "2027-01-19T00:00:00.000Z", revoked: true };
      return json(200, { ok: true });
    }
    if (path === "/about" && method === "GET") {
      if (state.aboutFails) return json(500, { ok: false, error: "HTTP 500" });
      return json(200, state.about);
    }
    if (path === "/reporters" && method === "GET") {
      const st = url.searchParams.get("state") ?? "";
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const adminOnly = url.searchParams.get("admin") === "1";
      const rows = state.reporters.filter((r) => (!st || r.state === st) && (!q || r.name.toLowerCase().includes(q)) && (!adminOnly || r.adminSecret));
      const counts = { all: state.reporters.length, reporting: 0, idle: 0, silent: 0, restart: 0 } as Record<string, number>;
      for (const r of state.reporters) counts[r.state]! += 1;
      return json(200, { total: rows.length, page: 1, pageSize: state.pageLimit, rows: rows.slice(0, state.pageLimit), counts, adminSecret: state.reporters.filter((r) => r.adminSecret).length, serverTime: 100_000, serverStartedAt: 50_000 });
    }
    if (path === "/reporters/remove" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { keys?: string[]; state?: string; match?: { state?: string; q?: string } };
      state.removeBodies.push(b);
      const before = state.reporters.length;
      state.reporters = state.reporters.filter((r) => !(b.keys?.includes(r.key) || (b.state && r.state === b.state) || (b.match && (!b.match.state || r.state === b.match.state) && (!b.match.q || r.name.toLowerCase().includes(b.match.q)))));
      return json(200, { ok: true, removed: before - state.reporters.length });
    }
    if (path === "/reporters/ignores" && method === "GET") return json(200, { rules: state.rules });
    if (path === "/reporters/ignores" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { kind: string; pattern: string };
      const rule = { id: state.rules.length + 1, kind: b.kind, pattern: b.pattern, createdAt: 90_000 };
      state.rules.push(rule);
      const field = b.kind === "key" ? "key" : b.kind === "version" ? "version" : "name";
      const re = new RegExp("^" + b.pattern.split("*").map((part) => part.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "i");
      const before = state.reporters.length;
      state.reporters = state.reporters.filter((r) => !re.test(r[field]));
      return json(200, { ok: true, rule, removed: before - state.reporters.length });
    }
    if (path.startsWith("/reporters/ignores/") && method === "DELETE") {
      const id = Number(path.slice("/reporters/ignores/".length));
      if (!state.rules.some((r) => r.id === id)) return json(404, { ok: false, error: "unknown rule" });
      state.rules = state.rules.filter((r) => r.id !== id);
      return json(200, { ok: true });
    }
    const rm = /^\/reporters\/([^/]+)\/peers\/requests\/([^/]+)\/(read|reading)$/.exec(path);
    if (rm) {
      const ping = rm[3] === "reading";
      if (ping && state.pingOffline) return Promise.reject(new TypeError("offline"));
      const refusal = ping ? state.pingRefusal : state.readRefusal;
      if (refusal) return json(refusal.status, { ok: false, error: refusal.error });
      const r = state.peers?.requests.find((x) => x.id === decodeURIComponent(rm[2]!));
      if (!r) return json(404, { ok: false, error: "no such request" });
      const answer = () => json(200, ping ? { ok: true } : { ok: true, own: state.peers!.own ?? false, requestId: r.id, kind: r.kind === "message" ? "message" : "access", text: wordsOf(r) });
      if (!ping && state.holdRead) return new Promise<void>((go) => state.held.push(go)).then(answer);
      return answer();
    }
    const pm = /^\/reporters\/([^/]+)\/peers(\/propose|\/pause)?$/.exec(path);
    if (pm) {
      const key = decodeURIComponent(pm[1]!);
      const P = state.peers;
      if (!P?.reporters.some((r) => r.key === key)) return json(404, { ok: false, error: "unknown reporter" });
      if (pm[2] === "/propose") {
        const b = JSON.parse(String(init?.body)) as { from: string; to: string; level: string };
        state.proposeBodies.push(b);
        if (state.proposeError) return json(403, { ok: false, error: state.proposeError });
        const machine = (k: string) => P.reporters.find((r) => r.key === k)?.machine ?? k;
        const open = P.requests.find((r) => r.kind === "proposal" && r.fromKey === b.from && r.toKey === b.to);
        if (open) open.level = b.level;
        else P.requests.push({ id: `prq_${P.requests.length + 1}`, kind: "proposal", at: 90_000, from: { machine: machine(b.from), name: null }, to: { machine: machine(b.to), name: null }, level: b.level, by: "Admin", reason: null, text: null, fromKey: b.from, toKey: b.to, messageId: null });
        return json(202, { ok: true, requestId: open?.id ?? P.requests[P.requests.length - 1]!.id });
      }
      if (pm[2] === "/pause") {
        if (state.proposeError) return json(403, { ok: false, error: state.proposeError });
        pauseAll(P, key, (JSON.parse(String(init?.body)) as { paused: boolean }).paused);
        return json(200, { ok: true, links: 1 });
      }
      if (state.holdPeers) return new Promise<void>((go) => state.held.push(go)).then(() => (state.unlocked ? json(200, peersRead(P, key, url.searchParams)) : json(401, { ok: false, error: "locked" })));
      return json(200, peersRead(P, key, url.searchParams));
    }
    if (path.startsWith("/reporters/")) {
      const key = decodeURIComponent(path.slice("/reporters/".length));
      const r = state.reporters.find((x) => x.key === key);
      if (!r) return json(404, { ok: false, error: "unknown reporter" });
      if (method === "DELETE") {
        state.reporters = state.reporters.filter((x) => x.key !== key);
        return json(200, { ok: true });
      }
      return json(200, { ...r, kind: "mod", machineId: key.includes(":") ? null : key, source: "192.168.1.24", credential: "pdm_3f9a1c07b2e4", engineVersion: "2.1.299", recent: recentPage(r.sessions, url), recentTotal: r.sessions, recentPage: Number(url.searchParams.get("page") ?? 1), recentPageSize: Number(url.searchParams.get("pageSize") ?? 50), rejected: [{ t: 50_000, reason: "wrong token" }], serverTime: 100_000, serverStartedAt: 50_000 }); // NOSONAR S1313: a made-up private address in a fake server, never connected to
    }
    if (path.startsWith("/reports/")) {
      if (state.reportStatus) return json(state.reportStatus, { ok: false, error: "nope" });
      const name = path.slice("/reports/".length);
      if (name === "retention") return json(200, state.retention);
      if (name === "spend/projection") return json(200, state.projection);
      const today = /^spend\/today\/(.+)$/.exec(name);
      if (today) {
        const b = state.breakdowns[decodeURIComponent(today[1]!)];
        return b ? json(200, b) : json(404, { ok: false, error: "unknown owner" });
      }
      if (url.searchParams.get("format") === "csv") return Promise.resolve(new Response(`period,sessions\n2026-10-19,69\n`, { status: 200, headers: { "Content-Type": "text/csv" } }));
      return json(200, state.reports[name] ?? fakeReport(name, url));
    }
    if (path.startsWith("/certificates")) {
      const c = state.certs;
      if (!c) return json(404, { ok: false, error: "not found" });
      if (path === "/certificates/renew" && method === "POST") {
        state.renewals += 1;
        if (state.certError) return json(500, { ok: false, error: state.certError });
        return json(200, { ok: true, ...c });
      }
      if (path === "/certificates/rotate-ca" && method === "POST") {
        const b = JSON.parse(String(init?.body)) as { endOverlap: boolean };
        state.certBodies.push(b);
        if (state.certError) return json(409, { ok: false, error: state.certError });
        c.rotation = b.endOverlap ? null : { previousCa: c.ca!, cross: fakeCert(120, { serial: "CR01" }, 120), startedAt: Date.now(), reporters: { onOldCa: 2, total: 6 } };
        return json(200, { ok: true, ...c });
      }
      if (path === "/certificates/retire-ca" && method === "POST") {
        state.certBodies.push({ retire: true });
        if (!c.rotation) return json(409, { ok: false, error: "there is no old CA to retire" });
        const refused = c.rotation.reporters.onOldCa;
        c.rotation = null;
        return json(200, { ok: true, refused, connectionsClosed: 1, ...c });
      }
      if (path === "/certificates" && method === "PUT") {
        const b = JSON.parse(String(init?.body)) as Record<string, number | boolean>;
        state.certBodies.push(b);
        if (state.certError) return json(400, { ok: false, error: state.certError });
        for (const [k, v] of Object.entries(b)) {
          if (k === "tls.header.countdown") c.settings.headerCountdown = v as boolean;
          else if (k === "tls.serving.lifetimeDays") c.settings.lifetimeDays = v as number;
          else if (k === "tls.serving.renewBeforeDays") c.settings.renewBeforeDays = v as number;
          else if (k === "tls.reporter.lifetimeDays") c.reporter.lifetimeDays = v as number;
        }
        return json(200, { ok: true, ...c });
      }
      return json(200, { ok: true, ...c });
    }
    if (path === "/log") return json(200, { retainMs: 90 * 86_400_000, total: 1, page: 1, pageSize: 50, rows: [{ id: 1, t: 1, kind: "unlock_failed", detail: "Wrong secret (1)", source: "10.0.0.1" }] }); // NOSONAR S1313: a made-up private address in a fake server, never connected to
    if (path === "/settings" && method === "PUT") {
      const b = JSON.parse(String(init?.body));
      state.bodies.push(b);
      if (b.features && state.featureError) return json(400, { ok: false, error: state.featureError });
      if (b.features) for (const [id, on] of Object.entries(b.features)) state.features[id] = on as boolean;
      if (b.notices) for (const [id, on] of Object.entries(b.notices)) state.notices[id] = on as boolean;
      if ("showBackgroundSessions" in b) state.showBackground = b.showBackgroundSessions;
      if ("cardTitleMachine" in b) state.cardTitleMachine = b.cardTitleMachine;
      if (b.forgetReporters) state.forget = { ...state.forget, ...b.forgetReporters };
      if (b.peerMessaging) {
        if (state.peerLimitError) return json(400, { ok: false, error: state.peerLimitError });
        state.peerLimits = { ...state.peerLimits, ...b.peerMessaging };
      }
      if (b.chat) {
        if (state.chatError) return json(400, { ok: false, error: state.chatError });
        state.chatRetainDays = b.chat.retainDays;
      }
      if (b.activityHistory) {
        if (state.activityError) return json(400, { ok: false, error: state.activityError });
        state.activity = { ...state.activity, settings: b.activityHistory };
      }
      if (b.recording) {
        if (state.recordingError) return json(400, { ok: false, error: state.recordingError });
        if (state.recording) state.recording = { ...state.recording, settings: { ...state.recording.settings, ...b.recording } };
      }
      if (b.modelPrice) {
        if (state.priceError) return json(400, { ok: false, error: state.priceError });
        state.prices[b.modelPrice.key] = { std: b.modelPrice.std, ...(b.modelPrice.long ? { long: b.modelPrice.long } : {}) };
      }
      if (b.resetModelPrice) {
        if (state.builtin[b.resetModelPrice] === 2) state.prices["sonnet-5-5"] = { std: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } };
        else delete state.prices[b.resetModelPrice];
      }
      return json(200, { ok: true });
    }
    if (path === "/activity-history/preview" && method === "POST") {
      state.previewBodies.push(JSON.parse(String(init?.body)));
      return state.previewError ? json(400, { ok: false, error: state.previewError }) : json(200, state.preview);
    }
    if (path === "/recordings" && method === "GET") {
      if (state.storedError) return json(500, { ok: false, error: state.storedError });
      const size = Number(url.searchParams.get("pageSize") ?? 25);
      const page = Number(url.searchParams.get("page") ?? 1);
      return json(200, { total: state.recordings.length, page, pageSize: size, rows: state.recordings.slice((page - 1) * size, page * size), totals: state.recording?.totals });
    }
    const recStop = path.match(/^\/recordings\/([^/]+)\/stop$/);
    if (recStop && method === "POST") {
      if (state.recordingError) return json(500, { ok: false, error: state.recordingError });
      const r = state.recordings.find((x) => x.sessionId === decodeURIComponent(recStop[1]!));
      if (!r) return json(404, { ok: false, error: "this session has no recording" });
      r.state = "stopped";
      return json(200, { ok: true });
    }
    const recOne = path.match(/^\/recordings\/([^/]+)$/);
    if (recOne && method === "DELETE") {
      if (state.recordingError) return json(500, { ok: false, error: state.recordingError });
      state.recordings = state.recordings.filter((x) => x.sessionId !== decodeURIComponent(recOne[1]!));
      return json(200, { ok: true, entries: 1, bytes: 1 });
    }
    if (path === "/stored-activity" && method === "GET") {
      if (state.storedError) return json(500, { ok: false, error: state.storedError });
      const q = (url.searchParams.get("q") ?? "").toLowerCase();
      const project = url.searchParams.get("project");
      const owner = url.searchParams.get("owner");
      const source = url.searchParams.get("source") === "recordings" ? state.storedRecordings : state.stored;
      const hit = source.filter((r) => (!q || r.name.toLowerCase().includes(q)) && (!project || r.project === project) && (!owner || r.owner === owner));
      const sum = (rows: StoredSessionRow[]) => ({ entries: rows.reduce((n, r) => n + r.entries, 0), bytes: rows.reduce((n, r) => n + r.bytes, 0), sessions: rows.length });
      const size = Number(url.searchParams.get("pageSize") ?? 25);
      const page = Number(url.searchParams.get("page") ?? 1);
      return json(200, { total: hit.length, page, pageSize: size, rows: hit.slice((page - 1) * size, page * size), totals: { ...sum(source), fileBytes: sum(source).bytes + 1_048_576 }, match: sum(hit), projects: [...new Set(source.map((r) => r.project).filter(Boolean))], owners: [...new Set(source.map((r) => r.owner).filter(Boolean))] });
    }
    if (path === "/stored-activity/delete" && method === "POST") {
      const b = JSON.parse(String(init?.body)) as { ids?: string[]; all?: true; source?: string; match?: { q?: string; project?: string; owner?: string; source?: string } };
      state.storedDeleteBodies.push(b);
      if (state.storedError) return json(500, { ok: false, error: state.storedError });
      if (state.storedBadRequest) return json(400, { ok: false, error: state.storedBadRequest });
      const m = b.match;
      const recs = (b.source ?? m?.source) === "recordings";
      const pool = recs ? state.storedRecordings : state.stored;
      const gone = pool.filter((r) => b.all || b.ids?.includes(r.sessionId) || (m && (!m.q || r.name.toLowerCase().includes(m.q.toLowerCase())) && (!m.project || r.project === m.project) && (!m.owner || r.owner === m.owner)));
      if (recs) state.storedRecordings = pool.filter((r) => !gone.includes(r));
      else state.stored = pool.filter((r) => !gone.includes(r));
      const result = state.storedDeleteResult ?? { entries: gone.reduce((n, r) => n + r.entries, 0), sessions: gone.length, bytes: gone.reduce((n, r) => n + r.bytes, 0), freed: 1_048_576 };
      return json(200, result);
    }
    if (path === "/settings" && state.settingsError) return json(500, { ok: false, error: state.settingsError });
    if (path === "/settings") {
      const notices = Object.entries(state.notices).map(([id, on]) => ({ id, name: "Background sessions", description: "Says how many are set aside.", on }));
      const models = Object.entries(state.prices).map(([key, p]) => {
        const builtin = key in state.builtin;
        const base = key === "sonnet-5-5" ? { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } : undefined;
        return {
          key,
          label: key === "sonnet-5-5" ? "Sonnet 5.5" : key === "haiku-5-5" ? "Haiku 5.5" : key,
          builtin,
          overridden: !!base && p.std.input !== base.input,
          std: p.std,
          ...(p.long ? { long: p.long } : {}),
          ...(base ? { builtinStd: base } : {}),
        };
      });
      const features = Object.entries(state.features).map(([id, on]) =>
        id === "brain"
          ? { id, name: "Brain", description: "Lets agents keep and find memories, which a person turns on in My reporters.", on }
          : id === "peer-messaging"
          ? { id, name: "Orchestrator messaging", description: "Lets a person's orchestrators find and message each other, on the machines they choose, through this server.", on }
          : id === "background-output"
            ? { id, name: "Background shell output in the activity modal", description: "Lets a person open a background shell or monitor in the Activity modal to see its whole command and what it printed.", on }
            : id === "activity-output"
            ? { id, name: "Bash output in the activity feed", description: "Lets a person open a Bash row in the Activity feed to see what the command printed and how it exited.", on }
            : id === "session-recording"
            ? { id, name: "Session recording", description: "Lets a session's owner, or an Admin, record everything an orchestrator and its agents do, so a run can be replayed to see what happened and why.", on }
            : { id, name: "Agent activity feed", description: "Shows an agent's recent tool calls and text in its panel while someone watches.", on },
      );
      return json(200, { features, notices, showBackgroundSessions: state.showBackground, cardTitleMachine: state.cardTitleMachine, forgetReporters: state.forget, modelPrices: { asOf: "2026-10-13", models }, activityHistory: state.activity, ...(state.peerLimits ? { peerMessaging: state.peerLimits } : {}), ...(state.chatRetainDays !== null ? { chat: { retainDays: state.chatRetainDays } } : {}), ...(state.recording ? { recording: state.recording } : {}) });
    }
    return json(404, { ok: false, error: "nope" });
  });
  vi.stubGlobal("fetch", fetchFn);
  return state;
}
