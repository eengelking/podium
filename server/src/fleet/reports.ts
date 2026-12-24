// The reports behind Admin > Reporting (#484), the Spend breakdown (#482) and the Spend projection (#483), SPEC 7.1 "Reports".
// Pure over the database: today is read live with the rollup builder, every earlier day from the rollup tables.
import { startOfDay } from './derive.js';
import { ROLLUP_KEEP_MS, nameKey, type CostOf, type RetentionPolicy } from '../storage/rows.js';
import type { FleetStore } from '../storage/types.js';
import type { RollupRaw, RollupTable } from '../storage/reportQueries.js';
import type { ReporterPlatformCount } from '../storage/rows.js';
import { checkReporter, supportFor } from './compat.js';
import { canonicalReporterName, OPENCODE_REPORTER_NAME } from './reporterNames.js';
import type { ModelUsage } from './protocol.js';
import type { Pricing } from './pricing.js';
import {
  addDays,
  buildRollups,
  costFn,
  dayStart,
  daysBetween,
  localDay,
  parseDay,
  peakLiveByDay,
  serverZone,
  type DayRollups,
  type FailureDay,
  type FleetDay,
  type FeatureVersionDay,
  type PlaceDay,
  type SkillDay,
  type HarnessVersionDay,
  type SessionsDay,
  type ToolDay,
  type ToolSessionDay,
  type ToolStatDay,
  type UsageDay,
  type AgentDay,
  type AnswerDay,
  type HourPeakDay,
  type PersonDay,
  type SessionTimeDay,
  type CostDay,
  type ToolCostDay,
  peaksByHour,
} from './rollups.js';
import { bucketMs } from './protocol.js';
import { detectStopped, effectOf, harnessName, type VersionFacts } from './harnessUpdates.js';

export interface ReportDeps {
  db: FleetStore;
  /** Runs `fn` in one storage transaction, so a report reads the rollups, the live build and the sessions as of one moment. */
  tx<T>(fn: () => Promise<T>): Promise<T>;
  now: () => number;
  pricing: () => Pricing | undefined;
  retention: RetentionPolicy;
  /**
   * Whether the viewer may open a stored session in History (#721). A failure row links only to the sessions the viewer may open, and shows its count
   * without a link when it may open none. Absent means the viewer may open every session, as the Admin may.
   */
  mayOpenSession?: (sessionId: string) => boolean;
  /** The reporters heard from since a time, by name, version and operating system (#724). Absent where there is no reporter store, which leaves the platform figures out. */
  platforms?: (since: number) => Promise<ReporterPlatformCount[]>;
  /** Brings the stored rollups up to date when the day has changed since they were written (#1665). Absent where nothing writes them hourly, as in a test of one report. */
  rollUpNewDay?: () => Promise<void>;
}

/** Runs a report that reads the rollups: they are brought up to date for a new day first, outside the report's own transaction. */
async function readRollups<T>(deps: ReportDeps, fn: () => Promise<T>): Promise<T> {
  await deps.rollUpNewDay?.();
  return deps.tx(fn);
}

/** A report was asked for something it cannot give: the route answers 400 with the message. */
export class ReportError extends Error {}

export type ReportName = 'usage' | 'spend' | 'people' | 'sessions' | 'failures' | 'tools' | 'sessiontime' | 'workload' | 'costs' | 'harness' | 'activity';
const ROLLUP_TABLES: readonly RollupTable[] = ['usage_daily', 'sessions_daily', 'failures_daily', 'fleet_daily', 'tools_daily', 'tool_sessions_daily', 'harness_versions_daily', 'tool_stats_daily', 'session_time_daily', 'agents_daily', 'person_sessions_daily', 'hour_peaks_daily', 'cost_daily', 'tool_cost_daily', 'feature_versions_daily', 'skills_daily', 'person_places_daily', 'answers_daily'];

export const REPORT_NAMES: readonly ReportName[] = ['usage', 'spend', 'people', 'sessions', 'failures', 'tools', 'sessiontime', 'workload', 'costs', 'harness', 'activity'];

export interface Column {
  key: string;
  label: string;
  unit: 'date' | 'text' | 'count' | 'tokens' | 'usd' | 'seconds' | 'percent' | 'time';
}

export type Row = Record<string, string | number | null | string[]>;

export interface ReportReply {
  report: string;
  from: string;
  to: string;
  by: string | null;
  tz: string;
  basedOn: string;
  oldestDay: string;
  partial: boolean;
  columns: Column[];
  rows: Row[];
  total: Row;
  [extra: string]: unknown;
}

const MAX_SPAN_DAYS = 400;
const NAME_MAX = 200;
const BREAKDOWNS: Record<'spend' | 'sessions' | 'failures' | 'tools' | 'sessiontime' | 'workload' | 'costs' | 'harness', readonly string[]> = {
  spend: ['none', 'person', 'group', 'model', 'project'],
  sessions: ['outcome', 'model', 'effort', 'plan'],
  failures: ['class', 'tool', 'person'],
  tools: ['tool', 'session', 'version', 'failures', 'prompts', 'duration', 'skills'],
  // how long sessions ran and waited by period, what they waited for, which agents they launched, how deep the chains went (#722), the answers sent from Podium and how long
  // the sessions had waited for them (#725)
  sessiontime: ['time', 'reason', 'agents', 'depth', 'answers', 'answerwait'],
  // each person's sessions per active day, and the most sessions live at once in each hour of the day (#722)
  workload: ['person', 'hour', 'places'],
  // what sessions cost per call and session by model, what sessions that used each tool cost, the token split and cache hit rate, the model or effort mix, and how full the context was at the end (#723)
  costs: ['model', 'tool', 'tokens', 'mix', 'context'],
  // what a version of a harness stopped sending, and how many reporters were behind the newest version each period (#724)
  harness: ['stopped', 'behind', 'platform'],
};

const round = (n: number, places = 6): number => Math.round(n * 10 ** places) / 10 ** places;
/** An empty name is shown as a dash, and a dash in a filter means the empty name. */
const label = (s: string): string => (s === '' ? '-' : s);
const unlabel = (s: string): string => (s === '-' ? '' : s);
const col = (key: string, name: string, unit: Column['unit']): Column => ({ key, label: name, unit });

type Query = Record<string, unknown>;

const one = (q: Query, k: string): string | undefined => {
  const v = q[k];
  if (v === undefined) return undefined;
  if (typeof v !== 'string') throw new ReportError(`${k} must be a single value`);
  return v;
};

function filterOf(q: Query, k: 'person' | 'group' | 'model'): string | null {
  const v = one(q, k);
  if (v === undefined || v === '') return null;
  if (v.length > NAME_MAX) throw new ReportError(`${k} is too long`);
  return unlabel(v);
}

interface Params {
  from: string;
  to: string;
  by: 'day' | 'week' | 'month';
  person: string | null;
  group: string | null;
  model: string | null;
  today: string;
}

function parseParams(q: Query, today: string): Params {
  const to = one(q, 'to') ?? today;
  const from = one(q, 'from') ?? addDays(to, -29);
  if (!parseDay(from)) throw new ReportError('from must be a day as YYYY-MM-DD');
  if (!parseDay(to)) throw new ReportError('to must be a day as YYYY-MM-DD');
  if (to > today) throw new ReportError('to must not be after today');
  if (from > to) throw new ReportError('from must not be after to');
  if (daysBetween(from, to) > MAX_SPAN_DAYS) throw new ReportError(`the period must be at most ${MAX_SPAN_DAYS} days`);
  const by = one(q, 'by') ?? 'day';
  if (by !== 'day' && by !== 'week' && by !== 'month') throw new ReportError('by must be day, week or month');
  return { from, to, by, person: filterOf(q, 'person'), group: filterOf(q, 'group'), model: filterOf(q, 'model'), today };
}

function pick(q: Query, name: 'spend' | 'sessions' | 'failures' | 'tools' | 'sessiontime' | 'workload' | 'costs' | 'harness'): string {
  const v = one(q, 'breakdown') ?? BREAKDOWNS[name][0]!;
  if (!BREAKDOWNS[name].includes(v)) throw new ReportError(`breakdown must be ${BREAKDOWNS[name].join(', ')}`);
  return v;
}

/** The first day of the week, month or day `day` falls in; weeks start on Monday. */
export function bucketOf(day: string, by: 'day' | 'week' | 'month'): string {
  if (by === 'day') return day;
  if (by === 'month') return day.slice(0, 7);
  const p = parseDay(day)!;
  const dow = (new Date(p.y, p.m - 1, p.d).getDay() + 6) % 7;
  return addDays(day, -dow);
}

// ---- reading the facts ----------------------------------------------------------------------------

interface Facts {
  usage: UsageDay[];
  sessions: SessionsDay[];
  failures: FailureDay[];
  fleet: FleetDay[];
  tools: ToolDay[];
  toolSessions: ToolSessionDay[];
  harnessVersions: HarnessVersionDay[];
  featureVersions: FeatureVersionDay[];
  skills: SkillDay[];
  places: PlaceDay[];
  toolStats: ToolStatDay[];
  sessionTime: SessionTimeDay[];
  agentTypes: AgentDay[];
  personDays: PersonDay[];
  hourPeaks: HourPeakDay[];
  costDays: CostDay[];
  toolCosts: ToolCostDay[];
  oldestDay: string;
  live: DayRollups;
}

type Raw = RollupRaw;

const usageOf = (r: Raw): UsageDay => ({ day: String(r.day), ownerId: Number(r.owner_id), owner: String(r.owner), groupId: Number(r.group_id ?? 0), group: String(r.group_name), model: String(r.model), project: String(r.project), sessions: Number(r.sessions), agents: Number(r.agents), costUsd: Number(r.cost_usd), unpricedSessions: Number(r.unpriced_sessions), tokIn: Number(r.tok_in), tokOut: Number(r.tok_out), tokCr: Number(r.tok_cr), tokCw: Number(r.tok_cw) });
const sessionsOf = (r: Raw): SessionsDay => ({ day: String(r.day), outcome: String(r.outcome), model: String(r.model), effort: String(r.effort), plan: String(r.plan), sessions: Number(r.sessions), durationS: Number(r.duration_s), maxDurationS: Number(r.max_duration_s), agents: Number(r.agents), blowouts: Number(r.blowouts), maxContextPct: Number(r.max_context_pct) });
const failureOf = (r: Raw): FailureDay => ({ day: String(r.day), ownerId: Number(r.owner_id), owner: String(r.owner), cls: String(r.class), tool: String(r.tool), count: Number(r.count) });
const fleetOf = (r: Raw): FleetDay => ({ day: String(r.day), activePeople: Number(r.active_people), activeReporters: Number(r.active_reporters), sessionsStarted: Number(r.sessions_started), peakLive: Number(r.peak_live_sessions), reporterVersions: JSON.parse(String(r.reporter_versions_json)) as Record<string, number>, engineVersions: JSON.parse(String(r.engine_versions_json)) as Record<string, number> });

const toolOf = (r: Raw): ToolDay => ({ day: String(r.day), harness: String(r.harness), tool: String(r.tool), calls: Number(r.calls) });
const toolSessionOf = (r: Raw): ToolSessionDay => ({ day: String(r.day), harness: String(r.harness), bucket: Number(r.bucket), sessions: Number(r.sessions) });
const toolStatOf = (r: Raw): ToolStatDay => ({ day: String(r.day), harness: String(r.harness), tool: String(r.tool), failed: Number(r.failed), asked: Number(r.asked), allowed: Number(r.allowed), denied: Number(r.denied), podium: Number(r.podium), timesJson: String(r.times_json) });
const sessionTimeOf = (r: Raw): SessionTimeDay => ({ day: String(r.day), harness: String(r.harness), sessions: Number(r.sessions), durationS: Number(r.duration_s), maxDurationS: Number(r.max_duration_s), trackedSessions: Number(r.tracked_sessions), trackedS: Number(r.tracked_s), permissionS: Number(r.permission_s), permissionN: Number(r.permission_n), questionS: Number(r.question_s), questionN: Number(r.question_n), planS: Number(r.plan_s), planN: Number(r.plan_n) });
const agentOf = (r: Raw): AgentDay => ({ day: String(r.day), harness: String(r.harness), type: String(r.type), depth: Number(r.depth), agents: Number(r.agents) });
const personDayOf = (r: Raw): PersonDay => ({ day: String(r.day), ownerId: Number(r.owner_id), owner: String(r.owner), groupId: Number(r.group_id ?? 0), group: String(r.group_name), harness: String(r.harness), sessions: Number(r.sessions) });
const costDayOf = (r: Raw): CostDay => ({ day: String(r.day), harness: String(r.harness), model: String(r.model), effort: String(r.effort), sessions: Number(r.sessions), pricedSessions: Number(r.priced_sessions), calls: Number(r.calls), pricedCalls: Number(r.priced_calls), costUsd: Number(r.cost_usd), callCostUsd: Number(r.call_cost_usd), tokIn: Number(r.tok_in), tokOut: Number(r.tok_out), tokCr: Number(r.tok_cr), tokCw: Number(r.tok_cw), endedLow: Number(r.ended_low), endedMid: Number(r.ended_mid), endedHigh: Number(r.ended_high), endedUnknown: Number(r.ended_unknown), compacted: Number(r.compacted), cleared: Number(r.cleared) });
const toolCostOf = (r: Raw): ToolCostDay => ({ day: String(r.day), harness: String(r.harness), tool: String(r.tool), sessions: Number(r.sessions), pricedSessions: Number(r.priced_sessions), costUsd: Number(r.cost_usd), calls: Number(r.calls) });
const hourPeakOf = (r: Raw): HourPeakDay => ({ day: String(r.day), harness: String(r.harness), hour: Number(r.hour), peak: Number(r.peak) });
const skillOf = (r: Raw): SkillDay => ({ day: String(r.day), ownerId: Number(r.owner_id), owner: String(r.owner), harness: String(r.harness), skill: String(r.skill), sessions: Number(r.sessions) });
const placeOf = (r: Raw): PlaceDay => ({ day: String(r.day), ownerId: Number(r.owner_id), owner: String(r.owner), groupId: Number(r.group_id ?? 0), group: String(r.group_name), harness: String(r.harness), project: String(r.project), branch: String(r.branch), sessions: Number(r.sessions) });
const featureVersionOf = (r: Raw): FeatureVersionDay => ({ day: String(r.day), harness: String(r.harness), version: String(r.version), feature: String(r.feature), sessions: Number(r.sessions) });
const harnessVersionOf = (r: Raw): HarnessVersionDay => ({ day: String(r.day), harness: String(r.harness), version: String(r.version), reporters: Number(r.reporters) });

const select = (db: FleetStore, table: RollupTable, from: string, to: string): Promise<RollupRaw[]> => db.rollupRows(table, from, to);

/** The first day the rollups hold, or today when they hold none yet (today is always read live). */
async function oldestRollupDay(db: FleetStore, today: string): Promise<string> {
  let oldest = today;
  for (const t of ROLLUP_TABLES) {
    const d = await db.rollupOldestDay(t);
    if (d !== null && d < oldest) oldest = d;
  }
  return oldest;
}

/**
 * Whose figures a report reads. Every report asks for one explicitly, so a report cannot be whole-fleet by leaving something out:
 * the Admin's reports pass `FLEET`, My usage (#726) passes the signed-in person through `personScope`.
 */
export interface Scope {
  /** The person's name: the text of their rows, and the match for the admin secret, which has no id. */
  readonly owner: string | null;
  /** The person's `people.id` (#1284), which is what a stored row is matched by; null for the admin secret, with no person. */
  readonly ownerId: number | null;
}
const FLEET: Scope = { owner: null, ownerId: null };
export function personScope(person: { name: string; id: number | null }): Scope {
  if (person.name.trim() === '') throw new Error('a person scope needs the person');
  return { owner: person.name, ownerId: person.id };
}

/** The first day a person's stored sessions can still reach back to: the Admin's session retention, and one day over for the day it ends in (#726). */
function storedSessionsFloor(deps: ReportDeps, today: string): string {
  return addDays(today, -(Math.ceil(deps.retention.sessionsMs / 86_400_000) + 1));
}

async function loadFacts(deps: ReportDeps, scope: Scope, from: string, to: string, today: string, cost: CostOf, withSessions = false, withTools = false, withTime = false, withHours = false, withCost = false, withFeatures = false, withSkills = false, withPlaces = false): Promise<Facts> {
  const { db } = deps;
  const stored = to < today ? to : addDays(today, -1);
  // For a person only the rollups that carry an owner are read from storage. The others (sessions, tools, time, cost) are built from that person's stored sessions, the last 30 days.
  const mine = scope.owner === null ? null : nameKey(scope.owner);
  // A row is a person's by their id (#1284). The admin secret has none: its rows are the ones that belong to no person under its own name.
  const ownedBy = <T extends { owner: string; ownerId: number }>(rows: T[]): T[] =>
    mine === null ? rows : rows.filter((r) => (scope.ownerId !== null ? r.ownerId === scope.ownerId : r.ownerId === 0 && nameKey(r.owner) === mine));
  const f: Facts = { usage: [], sessions: [], failures: [], fleet: [], tools: [], toolSessions: [], harnessVersions: [], featureVersions: [], skills: [], places: [], toolStats: [], sessionTime: [], agentTypes: [], personDays: [], hourPeaks: [], costDays: [], toolCosts: [], oldestDay: await oldestRollupDay(db, today), live: { usage: [], sessions: [], failures: [], fleet: [], tools: [], toolSessions: [], harnessVersions: [], featureVersions: [], skills: [], places: [], toolStats: [], sessionTime: [], agentTypes: [], personDays: [], costDays: [], toolCosts: [], failureSessions: [] } };
  if (from <= stored) {
    f.usage = ownedBy((await select(db, 'usage_daily', from, stored)).map(usageOf));
    f.failures = ownedBy((await select(db, 'failures_daily', from, stored)).map(failureOf));
    if (mine === null) {
      f.sessions = (await select(db, 'sessions_daily', from, stored)).map(sessionsOf);
      f.fleet = (await select(db, 'fleet_daily', from, stored)).map(fleetOf);
      if (withTools) {
        f.tools = (await select(db, 'tools_daily', from, stored)).map(toolOf);
        f.toolSessions = (await select(db, 'tool_sessions_daily', from, stored)).map(toolSessionOf);
        f.harnessVersions = (await select(db, 'harness_versions_daily', from, stored)).map(harnessVersionOf);
        f.toolStats = (await select(db, 'tool_stats_daily', from, stored)).map(toolStatOf);
      }
      if (withTime) {
        f.sessionTime = (await select(db, 'session_time_daily', from, stored)).map(sessionTimeOf);
        f.agentTypes = (await select(db, 'agents_daily', from, stored)).map(agentOf);
      }
      if (withCost) {
        f.costDays = (await select(db, 'cost_daily', from, stored)).map(costDayOf);
        f.toolCosts = (await select(db, 'tool_cost_daily', from, stored)).map(toolCostOf);
      }
      if (withFeatures) {
        f.harnessVersions = (await select(db, 'harness_versions_daily', from, stored)).map(harnessVersionOf);
        f.featureVersions = (await select(db, 'feature_versions_daily', from, stored)).map(featureVersionOf);
      }
      if (withHours) f.hourPeaks = (await select(db, 'hour_peaks_daily', from, stored)).map(hourPeakOf);
    }
    if (withTime) f.personDays = ownedBy((await select(db, 'person_sessions_daily', from, stored)).map(personDayOf));
    if (withSkills) f.skills = ownedBy((await select(db, 'skills_daily', from, stored)).map(skillOf));
    if (withPlaces) f.places = ownedBy((await select(db, 'person_places_daily', from, stored)).map(placeOf));
  }
  // The samples of the last day have not been rolled up yet: the peak of each hour in them is read live, and the larger of it and the stored one counts.
  if (mine === null && withHours && to >= addDays(today, -1)) {
    const merged = new Map<string, HourPeakDay>(f.hourPeaks.map((r) => [`${r.day}\u0000${r.harness}\u0000${r.hour}`, r]));
    for (const r of await peaksByHour(db)) {
      if (r.day < from || r.day > to) continue;
      const k = `${r.day}\u0000${r.harness}\u0000${r.hour}`;
      const have = merged.get(k);
      merged.set(k, have ? { ...have, peak: Math.max(have.peak, r.peak) } : r);
    }
    f.hourPeaks = [...merged.values()];
  }
  // Failures keep which sessions had them only while the sessions are stored, so the History link reads those live.
  const floor = addDays(today, -31);
  // A period that ends before today needs nothing live unless the History links want the stored sessions.
  if (mine !== null) {
    const reach = storedSessionsFloor(deps, today);
    f.live = await buildRollups(db, cost, dayStart(from > reach ? from : reach), { owner: scope.owner, ownerId: scope.ownerId });
  }
  else if (to === today || withSessions) f.live = await buildRollups(db, cost, dayStart(withSessions ? (from > floor ? from : floor) : today));
  if (to === today) {
    const keep = (d: string) => d === today;
    f.usage.push(...f.live.usage.filter((r) => keep(r.day)));
    f.failures.push(...f.live.failures.filter((r) => keep(r.day)));
    if (mine === null) {
      const peaks = await peakLiveByDay(db);
      f.sessions.push(...f.live.sessions.filter((r) => keep(r.day)));
      if (withTools) {
        f.tools.push(...f.live.tools.filter((r) => keep(r.day)));
        f.toolSessions.push(...f.live.toolSessions.filter((r) => keep(r.day)));
        f.harnessVersions.push(...f.live.harnessVersions.filter((r) => keep(r.day)));
        f.toolStats.push(...f.live.toolStats.filter((r) => keep(r.day)));
      }
      if (withTime) {
        f.sessionTime.push(...f.live.sessionTime.filter((r) => keep(r.day)));
        f.agentTypes.push(...f.live.agentTypes.filter((r) => keep(r.day)));
      }
      if (withFeatures) {
        f.harnessVersions.push(...f.live.harnessVersions.filter((r) => keep(r.day)));
        f.featureVersions.push(...f.live.featureVersions.filter((r) => keep(r.day)));
      }
      if (withCost) {
        f.costDays.push(...f.live.costDays.filter((r) => keep(r.day)));
        f.toolCosts.push(...f.live.toolCosts.filter((r) => keep(r.day)));
      }
      const storedPeak = (await db.storedPeak(today)) ?? 0;
      const liveFleet = f.live.fleet.find((r) => keep(r.day));
      if (liveFleet) f.fleet.push({ ...liveFleet, peakLive: Math.max(storedPeak, peaks.get(today) ?? 0) });
      else if (storedPeak || peaks.get(today)) f.fleet.push({ day: today, activePeople: 0, activeReporters: 0, sessionsStarted: 0, peakLive: Math.max(storedPeak, peaks.get(today) ?? 0), reporterVersions: {}, engineVersions: {} });
    }
    if (withTime) f.personDays.push(...f.live.personDays.filter((r) => keep(r.day)));
    if (withSkills) f.skills.push(...f.live.skills.filter((r) => keep(r.day)));
    if (withPlaces) f.places.push(...f.live.places.filter((r) => keep(r.day)));
  }
  if (mine !== null) {
    // The person's own sessions, every day of the window: what the rollups cannot say because they do not keep who (#726).
    const within = (d: string): boolean => d >= from && d <= to;
    f.sessions = f.live.sessions.filter((r) => within(r.day));
    if (withTools) {
      f.tools = f.live.tools.filter((r) => within(r.day));
      f.toolSessions = f.live.toolSessions.filter((r) => within(r.day));
      f.toolStats = f.live.toolStats.filter((r) => within(r.day));
    }
    if (withTime) {
      f.sessionTime = f.live.sessionTime.filter((r) => within(r.day));
      f.agentTypes = f.live.agentTypes.filter((r) => within(r.day));
    }
    if (withCost) {
      f.costDays = f.live.costDays.filter((r) => within(r.day));
      f.toolCosts = f.live.toolCosts.filter((r) => within(r.day));
    }
  }
  await nameGroups(db, [...f.usage, ...f.personDays, ...f.places]);
  return f;
}

/**
 * A daily row names its group by id (#1505), so a rename, an archive or an unarchive of the group moves no row: each row shows the name its group has now, and an archived group shows as `<name>-<archiveEpoch>`, as stored.
 * A row with group id 0, or whose group no longer exists, keeps the name written with it.
 */
async function nameGroups(db: FleetStore, all: { groupId: number; group: string }[]): Promise<void> {
  const rows = all.filter((r) => r.groupId > 0);
  if (rows.length === 0) return;
  const names = new Map((await db.groupNamesById()).map((g) => [g.id, g.name]));
  for (const r of rows) r.group = names.get(r.groupId) ?? r.group;
}

const ownerGroups = async (db: FleetStore): Promise<Map<string, string>> => new Map((await db.ownerGroupNames()).map((r) => [r.n, r.g]));

function envelope(p: Params, report: string, by: string | null, f: Facts, columns: Column[], rows: Row[], total: Row): ReportReply {
  return {
    report,
    from: p.from,
    to: p.to,
    by,
    tz: serverZone(),
    basedOn: p.to === p.today ? 'rollups and live' : 'rollups',
    oldestDay: f.oldestDay,
    partial: p.from < f.oldestDay,
    columns,
    rows,
    total,
  };
}

// ---- the reports ----------------------------------------------------------------------------------

const keyedSort = <T extends Row>(rows: T[]): T[] => rows.sort((a, b) => String(a.period ?? '').localeCompare(String(b.period ?? '')) || String(a.key ?? '').localeCompare(String(b.key ?? '')));

async function usageReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost);
  const match = (r: UsageDay) => (p.person === null || r.owner === p.person) && (p.group === null || r.group === p.group) && (p.model === null || r.model === p.model);
  const filtered = p.person !== null || p.group !== null || p.model !== null;
  interface Acc { people: Set<string>; reporters: number; sessions: number; peak: number }
  const buckets = new Map<string, Acc>();
  const all: Acc = { people: new Set(), reporters: 0, sessions: 0, peak: 0 };
  const at = (day: string): Acc => {
    const k = bucketOf(day, p.by);
    let a = buckets.get(k);
    if (!a) buckets.set(k, (a = { people: new Set(), reporters: 0, sessions: 0, peak: 0 }));
    return a;
  };
  for (const r of f.usage.filter(match)) {
    for (const a of [at(r.day), all]) {
      if (r.owner) a.people.add(r.owner);
      if (filtered) a.sessions += r.sessions;
    }
  }
  for (const r of f.fleet) {
    for (const a of [at(r.day), all]) {
      a.reporters = Math.max(a.reporters, r.activeReporters);
      a.peak = Math.max(a.peak, r.peakLive);
      if (!filtered) a.sessions += r.sessionsStarted;
    }
  }
  const rows: Row[] = [...buckets].map(([period, a]) => ({ period, people: a.people.size, reporters: a.reporters, sessions: a.sessions, peakLive: a.peak }));
  keyedSort(rows);
  return envelope(p, 'usage', p.by, f, [col('period', 'Period', 'date'), col('people', 'People', 'count'), col('reporters', 'Reporters', 'count'), col('sessions', 'Sessions', 'count'), col('peakLive', 'Peak live', 'count')], rows, { people: all.people.size, reporters: all.reporters, sessions: all.sessions, peakLive: all.peak });
}

function spendKey(r: UsageDay, breakdown: string): string {
  switch (breakdown) {
    case 'person':
      return r.owner;
    case 'group':
      return r.group;
    case 'model':
      return r.model;
    default:
      return r.project;
  }
}

async function spendReport(deps: ReportDeps, q: Query, cost: CostOf, scope: Scope): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  const breakdown = pick(q, 'spend');
  const f = await loadFacts(deps, scope, p.from, p.to, p.today, cost);
  interface Acc { sessions: number; tokIn: number; tokOut: number; costUsd: number; unpriced: number }
  const add = (a: Acc, r: UsageDay) => {
    a.sessions += r.sessions;
    a.tokIn += r.tokIn;
    a.tokOut += r.tokOut;
    a.costUsd += r.costUsd;
    a.unpriced += r.unpricedSessions;
  };
  const row = (period: string | null, key: string | null, a: Acc): Row => {
    const out: Row = {};
    if (period !== null) out.period = period;
    if (key !== null) out.key = label(key);
    // A money field is null when no priced model was involved.
    return { ...out, sessions: a.sessions, tokIn: a.tokIn, tokOut: a.tokOut, costUsd: a.sessions > 0 && a.unpriced === a.sessions ? null : round(a.costUsd), unpricedSessions: a.unpriced };
  };
  const buckets = new Map<string, Acc & { period: string; key: string }>();
  const all: Acc = { sessions: 0, tokIn: 0, tokOut: 0, costUsd: 0, unpriced: 0 };
  for (const r of f.usage) {
    if ((p.person !== null && r.owner !== p.person) || (p.group !== null && r.group !== p.group) || (p.model !== null && r.model !== p.model)) continue;
    const period = bucketOf(r.day, p.by);
    const key = breakdown === 'none' ? '' : spendKey(r, breakdown);
    const k = `${period}\u0000${key}`;
    let a = buckets.get(k);
    if (!a) buckets.set(k, (a = { period, key, sessions: 0, tokIn: 0, tokOut: 0, costUsd: 0, unpriced: 0 }));
    add(a, r);
    add(all, r);
  }
  const rows = keyedSort([...buckets.values()].map((a) => row(a.period, breakdown === 'none' ? null : a.key, a)));
  const columns = [col('period', 'Period', 'date'), ...(breakdown === 'none' ? [] : [col('key', breakdown[0]!.toUpperCase() + breakdown.slice(1), 'text')]), col('sessions', 'Sessions', 'count'), col('tokIn', 'Tokens in', 'tokens'), col('tokOut', 'Tokens out', 'tokens'), col('costUsd', 'Cost (USD)', 'usd'), col('unpricedSessions', 'Sessions without a price', 'count')];
  return envelope(p, 'spend', p.by, f, columns, rows, row(null, null, all));
}

async function peopleReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost);
  const db = deps.db;
  const sessions = new Map<string, number>();
  const groupOf = new Map<string, string>();
  for (const r of f.usage) {
    if (!r.owner) continue;
    sessions.set(r.owner, (sessions.get(r.owner) ?? 0) + r.sessions);
    if (r.group) groupOf.set(r.owner, r.group);
  }
  const known = await db.knownPeople();
  const rows: Row[] = known.map((k) => ({ person: k.name, group: k.grp, sessions: sessions.get(k.name) ?? 0, lastReportAt: k.last, state: sessions.has(k.name) ? 'active' : k.last === null ? 'never' : 'quiet' }));
  const names = new Set(known.map((k) => k.name));
  // Someone the rollups name who is no longer a person (the Admin, or a deleted account) is still a row.
  for (const [name, n] of sessions) if (!names.has(name)) rows.push({ person: name, group: groupOf.get(name) ?? null, sessions: n, lastReportAt: null, state: 'active' });
  const kept = rows.filter((r) => (p.person === null || r.person === p.person) && (p.group === null || (r.group ?? '') === p.group));
  kept.sort((a, b) => String(a.person).localeCompare(String(b.person)));
  const versions = (pick: (d: FleetDay) => Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const d of f.fleet) for (const [v, n] of Object.entries(pick(d))) out[v] = Math.max(out[v] ?? 0, n);
    return out;
  };
  const reporters = await db.countReporters();
  const groups = await db.countGroups();
  const out = envelope(p, 'people', null, f, [col('person', 'Person', 'text'), col('group', 'Group', 'text'), col('sessions', 'Sessions', 'count'), col('lastReportAt', 'Last report', 'time'), col('state', 'State', 'text')], kept, { people: kept.length, sessions: kept.reduce((n, r) => n + Number(r.sessions), 0) });
  out.summary = { people: known.length, groups, reporters, reporterVersions: versions((d) => d.reporterVersions), engineVersions: versions((d) => d.engineVersions) };
  return out;
}

async function sessionsReport(deps: ReportDeps, q: Query, cost: CostOf, scope: Scope): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  const breakdown = pick(q, 'sessions');
  const f = await loadFacts(deps, scope, p.from, p.to, p.today, cost);
  interface Acc { sessions: number; dur: number; max: number; agents: number; blow: number; ctx: number }
  const fresh = (): Acc => ({ sessions: 0, dur: 0, max: 0, agents: 0, blow: 0, ctx: 0 });
  const add = (a: Acc, r: SessionsDay) => {
    a.sessions += r.sessions;
    a.dur += r.durationS;
    a.max = Math.max(a.max, r.maxDurationS);
    a.agents += r.agents;
    a.blow += r.blowouts;
    a.ctx = Math.max(a.ctx, r.maxContextPct);
  };
  const row = (period: string | null, key: string | null, a: Acc): Row => ({
    ...(period === null ? {} : { period }),
    ...(key === null ? {} : { key: label(key) }),
    sessions: a.sessions,
    avgDurationS: a.sessions ? Math.round(a.dur / a.sessions) : null,
    maxDurationS: a.max,
    agentsPerSession: a.sessions ? round(a.agents / a.sessions, 2) : null,
    blowouts: a.blow,
    maxContextPct: round(a.ctx, 1),
  });
  const buckets = new Map<string, Acc & { period: string; key: string }>();
  const all = fresh();
  for (const r of f.sessions) {
    if (p.model !== null && r.model !== p.model) continue;
    const period = bucketOf(r.day, p.by);
    const key = breakdown === 'outcome' ? r.outcome : breakdown === 'model' ? r.model : breakdown === 'effort' ? r.effort : r.plan;
    const k = `${period}\u0000${key}`;
    let a = buckets.get(k);
    if (!a) buckets.set(k, (a = { ...fresh(), period, key }));
    add(a, r);
    add(all, r);
  }
  const rows = keyedSort([...buckets.values()].map((a) => row(a.period, a.key, a)));
  const columns = [col('period', 'Period', 'date'), col('key', breakdown[0]!.toUpperCase() + breakdown.slice(1), 'text'), col('sessions', 'Sessions', 'count'), col('avgDurationS', 'Average duration', 'seconds'), col('maxDurationS', 'Longest duration', 'seconds'), col('agentsPerSession', 'Agents per session', 'count'), col('blowouts', 'Context blowouts', 'count'), col('maxContextPct', 'Fullest context', 'percent')];
  return envelope(p, 'sessions', p.by, f, columns, rows, row(null, null, all));
}

const SESSION_IDS_MAX = 10;

async function failuresReport(deps: ReportDeps, q: Query, cost: CostOf, scope: Scope): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  const breakdown = pick(q, 'failures');
  const f = await loadFacts(deps, scope, p.from, p.to, p.today, cost, true);
  const groups = await ownerGroups(deps.db);
  const match = (owner: string) => (p.person === null || owner === p.person) && (p.group === null || (groups.get(owner) ?? '') === p.group);
  const keyOf = (r: { owner: string; cls: string; tool: string }) => (breakdown === 'class' ? r.cls : breakdown === 'tool' ? r.tool : r.owner);
  const buckets = new Map<string, { period: string; key: string; count: number; people: Set<string>; ids: Set<string> }>();
  let total = 0;
  const everyone = new Set<string>();
  const at = (period: string, key: string) => {
    const k = `${period}\u0000${key}`;
    let b = buckets.get(k);
    if (!b) buckets.set(k, (b = { period, key, count: 0, people: new Set(), ids: new Set() }));
    return b;
  };
  for (const r of f.failures) {
    if (!match(r.owner)) continue;
    const b = at(bucketOf(r.day, p.by), keyOf(r));
    b.count += r.count;
    if (r.owner) {
      b.people.add(r.owner);
      everyone.add(r.owner);
    }
    total += r.count;
  }
  for (const s of f.live.failureSessions) {
    if (s.day < p.from || s.day > p.to || !match(s.owner)) continue;
    const b = buckets.get(`${bucketOf(s.day, p.by)}\u0000${keyOf(s)}`);
    if (b && b.ids.size < SESSION_IDS_MAX) b.ids.add(s.sessionId);
  }
  const rows: Row[] = keyedSort([...buckets.values()].map((b) => ({ period: b.period, key: label(b.key), count: b.count, people: b.people.size, ...(b.ids.size ? { sessionIds: [...b.ids] } : {}) })));
  const heading = breakdown === 'class' ? 'Failure class' : breakdown === 'tool' ? 'Tool' : 'Person';
  return envelope(p, 'failures', p.by, f, [col('period', 'Period', 'date'), col('key', heading, 'text'), col('count', 'Failures', 'count'), col('people', 'People', 'count'), col('sessionIds', 'Sessions', 'text')], rows, { count: total, people: everyone.size });
}

// ---- tools (#720) -----------------------------------------------------------------------------------

const HARNESS_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;

function harnessFilter(q: Query): string | null {
  const v = one(q, 'harness');
  if (v === undefined || v === '') return null;
  if (!HARNESS_ID.test(v)) throw new ReportError('harness must be the id of a harness, such as claude-code or opencode');
  return v;
}

/** An MCP tool is `mcp__<server>__<tool>`; every other name has no server. */
function mcpSplit(name: string): { server: string; tool: string } {
  if (!name.startsWith('mcp__')) return { server: '', tool: name };
  const end = name.indexOf('__', 5);
  return end > 5 && end + 2 < name.length ? { server: name.slice(5, end), tool: name.slice(end + 2) } : { server: '', tool: name };
}

const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Dotted parts compared one by one: numbers as numbers (2.1.10 is after 2.1.9), anything else as text, a missing part as 0. */
function compareParts(pa: string[], pb: string[]): number {
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '0';
    const y = pb[i] ?? '0';
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    const c = nx !== null && ny !== null ? nx - ny : byCode(x, y);
    if (c !== 0) return c < 0 ? -1 : 1;
  }
  return 0;
}

/** `a` against `b` as versions: 2.1.10 is after 2.1.9, and a release is after its own pre-release (2.1.0 after 2.1.0-beta). Build metadata after `+` is ignored. */
export function compareVersions(a: string, b: string): number {
  const [coreA = '', preA] = a.split('+')[0]!.split(/-(.*)/s);
  const [coreB = '', preB] = b.split('+')[0]!.split(/-(.*)/s);
  const core = compareParts(coreA.split('.'), coreB.split('.'));
  if (core !== 0) return core;
  if (preA === undefined && preB === undefined) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  return compareParts(preA.split('.'), preB.split('.'));
}

/** The calls-per-session class that holds the `share` of sessions, counting from the smallest (the nearest rank). */
function nearestRank(sizes: Map<number, number>, share: number): number {
  let total = 0;
  for (const n of sizes.values()) total += n;
  if (total === 0) return 0;
  const need = Math.ceil(total * share);
  let seen = 0;
  for (const bucket of [...sizes.keys()].sort((a, b) => a - b)) {
    seen += sizes.get(bucket)!;
    if (seen >= need) return bucket;
  }
  return 0;
}

const addSizes = (into: Map<number, number>, bucket: number, sessions: number): void => void into.set(bucket, (into.get(bucket) ?? 0) + sessions);

/** The oldest day the tool counts cover, or today when none exist yet: they started later than the other rollups, and a gap is never drawn as zeros. */
async function oldestToolDay(db: FleetStore, today: string): Promise<string> {
  let oldest = today;
  for (const t of ['tools_daily', 'tool_sessions_daily', 'harness_versions_daily', 'tool_stats_daily'] as const) {
    const d = await db.rollupOldestDay(t);
    if (d !== null && d < oldest) oldest = d;
  }
  return oldest;
}

/** One row per period, harness and tool, with the calls beside what a breakdown adds up. */
interface ToolKey {
  period: string;
  harness: string;
  server: string;
  tool: string;
  name: string;
}
const toolKeyOf = (period: string, harness: string, name: string): ToolKey => ({ period, harness, name, ...mcpSplit(name) });
const toolRowOrder = (a: ToolKey, b: ToolKey): number => byCode(a.period, b.period) || byCode(a.harness, b.harness) || byCode(a.server, b.server) || byCode(a.tool, b.tool);

/** The share of `whole` that `part` is, in percent to one decimal place; 0 when there is no whole. */
const pct = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** The failure rate (#721) and the permission prompts (#721) of each tool: both are counts beside the tool's calls. */
function toolOutcomesReport(deps: ReportDeps, p: Params, f: Facts, breakdown: 'failures' | 'prompts', extra: Record<string, unknown>, keep: (h: string) => boolean): ReportReply {
  interface Acc extends ToolKey {
    calls: number;
    failed: number;
    asked: number;
    allowed: number;
    denied: number;
    podium: number;
    ids: Set<string>;
    stored: Set<string>;
  }
  const acc = new Map<string, Acc>();
  const at = (period: string, h: string, name: string): Acc => {
    const k = `${period}\u0000${h}\u0000${name}`;
    let a = acc.get(k);
    if (!a) acc.set(k, (a = { ...toolKeyOf(period, h, name), calls: 0, failed: 0, asked: 0, allowed: 0, denied: 0, podium: 0, ids: new Set(), stored: new Set() }));
    return a;
  };
  for (const r of f.tools) if (keep(r.harness)) at(bucketOf(r.day, p.by), r.harness, r.tool).calls += r.calls;
  for (const r of f.toolStats) {
    if (!keep(r.harness)) continue;
    const a = at(bucketOf(r.day, p.by), r.harness, r.tool);
    a.failed += r.failed;
    a.asked += r.asked;
    a.allowed += r.allowed;
    a.denied += r.denied;
    a.podium += r.podium;
  }
  if (breakdown === 'failures') {
    // The sessions that recorded a failure in a tool and are still stored: the row links to those the viewer may open, and counts them either way.
    for (const s of f.live.failureSessions) {
      if (s.day < p.from || s.day > p.to || !keep(s.harness) || s.tool === '') continue;
      const a = acc.get(`${bucketOf(s.day, p.by)}\u0000${s.harness}\u0000${s.tool}`);
      if (!a) continue;
      a.stored.add(s.sessionId);
      if (a.ids.size < SESSION_IDS_MAX && (deps.mayOpenSession?.(s.sessionId) ?? true)) a.ids.add(s.sessionId);
    }
  }
  const noAnswer = (a: { asked: number; allowed: number; denied: number }): number => Math.max(0, a.asked - a.allowed - a.denied);
  const all = [...acc.values()].sort(toolRowOrder);
  let calls = 0;
  for (const a of all) calls += a.calls;
  if (breakdown === 'failures') {
    const rows: Row[] = all.map((a) => ({ period: a.period, harness: a.harness, server: a.server, tool: a.tool, calls: a.calls, failed: a.failed, rate: pct(a.failed, a.calls), stored: a.stored.size, ...(a.ids.size ? { sessionIds: [...a.ids] } : {}) }));
    const failed = all.reduce((n, a) => n + a.failed, 0);
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('server', 'MCP server', 'text'), col('tool', 'Tool', 'text'), col('calls', 'Calls', 'count'), col('failed', 'Failures', 'count'), col('rate', 'Failure rate', 'percent'), col('stored', 'Sessions in History', 'count'), col('sessionIds', 'Sessions', 'text')];
    return { ...envelope(p, 'tools', p.by, f, cols, rows, { calls, failed }), ...extra };
  }
  const asking = all.filter((a) => a.asked > 0 || a.allowed > 0 || a.denied > 0);
  const rows: Row[] = asking.map((a) => ({ period: a.period, harness: a.harness, server: a.server, tool: a.tool, calls: a.calls, asked: a.asked, allowed: a.allowed, denied: a.denied, noAnswer: noAnswer(a), podium: a.podium }));
  const sum = (k: 'asked' | 'allowed' | 'denied' | 'podium'): number => asking.reduce((n, a) => n + a[k], 0);
  const total = { calls, asked: sum('asked'), allowed: sum('allowed'), denied: sum('denied'), noAnswer: asking.reduce((n, a) => n + noAnswer(a), 0), podium: sum('podium') };
  const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('server', 'MCP server', 'text'), col('tool', 'Tool', 'text'), col('calls', 'Calls', 'count'), col('asked', 'Asked', 'count'), col('allowed', 'Allowed', 'count'), col('denied', 'Denied', 'count'), col('noAnswer', 'No answer', 'count'), col('podium', 'Answered in Podium', 'count')];
  return { ...envelope(p, 'tools', p.by, f, cols, rows, total), ...extra };
}

/** The call lengths (#721) as a median and a 95th percentile per tool, read from buckets, so they are within 10% of the real length. */
function toolDurationReport(p: Params, f: Facts, extra: Record<string, unknown>, keep: (h: string) => boolean): ReportReply {
  const parse = (json: string): Map<number, number> => {
    const out = new Map<number, number>();
    let o: unknown = null;
    try {
      o = JSON.parse(json);
    } catch {
      return out;
    }
    if (o && typeof o === 'object') for (const [b, n] of Object.entries(o)) if (Number.isInteger(Number(b)) && typeof n === 'number' && n > 0) out.set(Number(b), n);
    return out;
  };
  const add = (into: Map<number, number>, from: Map<number, number>): void => void from.forEach((n, b) => into.set(b, (into.get(b) ?? 0) + n));
  const size = (m: Map<number, number>): number => [...m.values()].reduce((n, v) => n + v, 0);
  const lengths = (m: Map<number, number>): { timed: number; p50Ms: number; p95Ms: number } => ({ timed: size(m), p50Ms: bucketMs(nearestRank(m, 0.5)), p95Ms: bucketMs(nearestRank(m, 0.95)) });
  const per = new Map<string, ToolKey & { m: Map<number, number> }>();
  const byTool = new Map<string, { server: string; tool: string; m: Map<number, number> }>();
  const whole = new Map<number, number>();
  const timedBy = new Set<string>();
  for (const r of f.toolStats) {
    if (!keep(r.harness)) continue;
    const m = parse(r.timesJson);
    if (m.size === 0) continue;
    timedBy.add(r.harness);
    const key = toolKeyOf(bucketOf(r.day, p.by), r.harness, r.tool);
    const k = `${key.period}\u0000${key.harness}\u0000${r.tool}`;
    const a = per.get(k) ?? { ...key, m: new Map<number, number>() };
    add(a.m, m);
    per.set(k, a);
    const t = byTool.get(r.tool) ?? { server: key.server, tool: key.tool, m: new Map<number, number>() };
    add(t.m, m);
    byTool.set(r.tool, t);
    add(whole, m);
  }
  const rows: Row[] = [...per.values()].sort(toolRowOrder).map((a) => ({ period: a.period, harness: a.harness, server: a.server, tool: a.tool, ...lengths(a.m) }));
  // An MCP server has a row of its own, read from every call of its tools: a percentile of the server is not a figure of its tools.
  const servers = new Map<string, Map<number, number>>();
  for (const t of byTool.values()) if (t.server !== '') add(servers.get(t.server) ?? servers.set(t.server, new Map()).get(t.server)!, t.m);
  const slowest = [...[...byTool.values()].map((t) => ({ server: t.server, tool: t.tool, m: t.m })), ...[...servers].map(([server, m]) => ({ server, tool: '', m }))]
    .map((t) => ({ server: t.server, tool: t.tool, ...lengths(t.m) })).sort((a, b) => b.p95Ms - a.p95Ms || b.timed - a.timed || byCode(a.server, b.server) || byCode(a.tool, b.tool));
  const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('server', 'MCP server', 'text'), col('tool', 'Tool', 'text'), col('timed', 'Calls timed', 'count'), col('p50Ms', 'Median (ms)', 'count'), col('p95Ms', '95th percentile (ms)', 'count')];
  return { ...envelope(p, 'tools', p.by, f, cols, rows, whole.size ? lengths(whole) : { timed: 0, p50Ms: 0, p95Ms: 0 }), ...extra, byTool: slowest, timedHarnesses: [...timedBy].sort(byCode) };
}

async function toolsReport(deps: ReportDeps, q: Query, cost: CostOf, scope: Scope): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  // The tool counts are kept per harness and day, not per person, so a person, group or model filter cannot be honored and is not ignored quietly.
  if (p.person !== null || p.group !== null || p.model !== null) throw new ReportError('the tools report cannot be filtered by person, group or model');
  const breakdown = pick(q, 'tools');
  const harness = harnessFilter(q);
  const f = await loadFacts(deps, scope, p.from, p.to, p.today, cost, breakdown === 'failures', true, false, false, false, false, breakdown === 'skills');
  f.oldestDay = await oldestToolDay(deps.db, p.today);
  const harnesses = [...new Set([...f.tools.map((r) => r.harness), ...f.toolSessions.map((r) => r.harness), ...f.harnessVersions.map((r) => r.harness), ...f.toolStats.map((r) => r.harness)])].sort(byCode);
  const keep = (h: string): boolean => harness === null || h === harness;
  const extra = { harnesses };

  if (breakdown === 'session') {
    const sizes = new Map<string, { period: string; harness: string; sizes: Map<number, number>; sessions: number }>();
    const whole = new Map<number, number>();
    const perHarness = new Map<string, Map<number, number>>();
    let sessions = 0;
    for (const r of f.toolSessions) {
      if (!keep(r.harness)) continue;
      const period = bucketOf(r.day, p.by);
      const k = `${period}\u0000${r.harness}`;
      let b = sizes.get(k);
      if (!b) sizes.set(k, (b = { period, harness: r.harness, sizes: new Map(), sessions: 0 }));
      addSizes(b.sizes, r.bucket, r.sessions);
      b.sessions += r.sessions;
      addSizes(whole, r.bucket, r.sessions);
      const h = perHarness.get(r.harness) ?? new Map<number, number>();
      addSizes(h, r.bucket, r.sessions);
      perHarness.set(r.harness, h);
      sessions += r.sessions;
    }
    const count = (m: Map<number, number>): number => [...m.values()].reduce((n, v) => n + v, 0);
    const rows: Row[] = [...sizes.values()]
      .sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness))
      .map((b) => ({ period: b.period, harness: b.harness, sessions: b.sessions, median: nearestRank(b.sizes, 0.5), p90: nearestRank(b.sizes, 0.9) }));
    const byHarness: Row[] = [...perHarness].sort(([a], [b]) => byCode(a, b)).map(([h, m]) => ({ harness: h, sessions: count(m), median: nearestRank(m, 0.5), p90: nearestRank(m, 0.9) }));
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('sessions', 'Sessions', 'count'), col('median', 'Median calls', 'count'), col('p90', '90th percentile calls', 'count')];
    return { ...envelope(p, 'tools', p.by, f, cols, rows, { sessions, median: nearestRank(whole, 0.5), p90: nearestRank(whole, 0.9) }), ...extra, byHarness };
  }

  if (breakdown === 'version') {
    const seen = new Map<string, { period: string; harness: string; version: string; reporters: number }>();
    for (const r of f.harnessVersions) {
      if (!keep(r.harness)) continue;
      const period = bucketOf(r.day, p.by);
      const k = `${period}\u0000${r.harness}\u0000${r.version}`;
      const b = seen.get(k) ?? { period, harness: r.harness, version: r.version, reporters: 0 };
      // the most reporters on one day: a reporter seen on two days of a period is still one
      b.reporters = Math.max(b.reporters, r.reporters);
      seen.set(k, b);
    }
    const newestOf = new Map<string, string>();
    for (const b of seen.values()) {
      const have = newestOf.get(b.harness);
      if (have === undefined || compareVersions(b.version, have) > 0) newestOf.set(b.harness, b.version);
    }
    const ordered = [...seen.values()].sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness) || compareVersions(a.version, b.version) || byCode(a.version, b.version));
    const rows: Row[] = ordered.map((b) => ({ period: b.period, harness: b.harness, version: b.version, reporters: b.reporters, newest: b.version === newestOf.get(b.harness) ? 'Newest seen' : 'Older' }));
    // how many reporters of each harness run an older version than its newest, in the last period that harness reported in
    const behind: Row[] = [...newestOf].sort(([a], [b]) => byCode(a, b)).map(([h, newest]) => {
      const mine = ordered.filter((b) => b.harness === h);
      const last = mine[mine.length - 1]!.period;
      const inLast = mine.filter((b) => b.period === last);
      return { harness: h, newest, behind: inLast.filter((b) => b.version !== newest).reduce((n, b) => n + b.reporters, 0), reporters: inLast.reduce((n, b) => n + b.reporters, 0) };
    });
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('version', 'Version', 'text'), col('reporters', 'Reporters', 'count'), col('newest', 'Newest', 'text')];
    return { ...envelope(p, 'tools', p.by, f, cols, rows, {}), ...extra, behind };
  }

  if (breakdown === 'skills') {
    f.oldestDay = await oldestDayOf(deps.db, ['skills_daily'], p.today);
    // each skill by harness: the sessions that used it and the people who ran them. A person is counted once per skill however many sessions or days.
    const by = new Map<string, { skill: string; harness: string; sessions: number; people: Set<string> }>();
    const whole = new Map<string, { sessions: number; people: Set<string> }>();
    for (const r of f.skills) {
      if (!keep(r.harness)) continue;
      const k = `${r.skill}\u0000${r.harness}`;
      const b = by.get(k) ?? { skill: r.skill, harness: r.harness, sessions: 0, people: new Set<string>() };
      b.sessions += r.sessions;
      if (r.owner) b.people.add(r.owner);
      by.set(k, b);
      const w = whole.get(r.skill) ?? { sessions: 0, people: new Set<string>() };
      w.sessions += r.sessions;
      if (r.owner) w.people.add(r.owner);
      whole.set(r.skill, w);
    }
    const rows: Row[] = [...by.values()].sort((a, b) => byCode(a.skill, b.skill) || byCode(a.harness, b.harness)).map((b) => ({ skill: b.skill, harness: b.harness, sessions: b.sessions, people: b.people.size }));
    const bySkill: Row[] = [...whole].sort(([a], [b]) => byCode(a, b)).map(([skill, w]) => ({ skill, sessions: w.sessions, people: w.people.size }));
    const cols = [col('skill', 'Skill', 'text'), col('harness', 'Harness', 'text'), col('sessions', 'Sessions that used it', 'count'), col('people', 'People', 'count')];
    return { ...envelope(p, 'tools', null, f, cols, rows, { skills: whole.size }), ...extra, bySkill };
  }

  if (breakdown === 'failures' || breakdown === 'prompts') return toolOutcomesReport(deps, p, f, breakdown, extra, keep);
  if (breakdown === 'duration') return toolDurationReport(p, f, extra, keep);

  const calls = new Map<string, { period: string; harness: string; server: string; tool: string; calls: number }>();
  let total = 0;
  for (const r of f.tools) {
    if (!keep(r.harness)) continue;
    const period = bucketOf(r.day, p.by);
    const { server, tool } = mcpSplit(r.tool);
    const k = `${period}\u0000${r.harness}\u0000${server}\u0000${tool}`;
    const b = calls.get(k) ?? { period, harness: r.harness, server, tool, calls: 0 };
    b.calls += r.calls;
    calls.set(k, b);
    total += r.calls;
  }
  const rows: Row[] = [...calls.values()]
    .sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness) || byCode(a.server, b.server) || byCode(a.tool, b.tool))
    .map((b) => ({ period: b.period, harness: b.harness, server: b.server, tool: b.tool, calls: b.calls }));
  const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('server', 'MCP server', 'text'), col('tool', 'Tool', 'text'), col('calls', 'Calls', 'count')];
  return { ...envelope(p, 'tools', p.by, f, cols, rows, { calls: total }), ...extra };
}

// ---- session time and workload (#722) ------------------------------------------------------------------

const TIME_TABLES: readonly RollupTable[] = ['session_time_daily', 'agents_daily'];

/** The oldest day any of `tables` covers, or today when none does yet: they started later than the other rollups, and a gap is never drawn as zeros. */
async function oldestDayOf(db: FleetStore, tables: readonly RollupTable[], today: string): Promise<string> {
  let oldest = today;
  for (const t of tables) {
    const d = await db.rollupOldestDay(t);
    if (d !== null && d < oldest) oldest = d;
  }
  return oldest;
}

const shareOf = (part: number, whole: number): number | null => (whole > 0 ? round((part / whole) * 100, 1) : null);

/** The first day any session had its waiting recorded (stored days and today), or null when none has yet. */
async function waitRecordedSince(deps: ReportDeps, f: Facts, today: string): Promise<string | null> {
  let first: string | null = null;
  for (const r of (await select(deps.db, 'session_time_daily', '0000-01-01', addDays(today, -1))).map(sessionTimeOf)) if (r.trackedSessions > 0 && (first === null || r.day < first)) first = r.day;
  for (const r of f.live.sessionTime) if (r.trackedSessions > 0 && r.day === today && (first === null || r.day < first)) first = r.day;
  return first;
}

const REASONS = ['permission', 'question', 'plan'] as const;
type Reason = (typeof REASONS)[number];
const waitOf = (r: SessionTimeDay, k: Reason): { s: number; n: number } => (k === 'permission' ? { s: r.permissionS, n: r.permissionN } : k === 'question' ? { s: r.questionS, n: r.questionN } : { s: r.planS, n: r.planN });

// ---- answers sent from Podium and how long sessions waited for them (#725) --------------------------------------

const ANSWER_KINDS = ['permission', 'question', 'plan', 'message'] as const;
type AnswerKind = (typeof ANSWER_KINDS)[number];
/** The row `writeRollups` leaves for each day it ran, so "recorded since" is the day Podium began counting and not the day of the first answer. It holds no answer. */
const ANSWER_MARKER = 'none';
const answerOf = (r: Raw): Omit<AnswerDay, 'kind'> & { kind: string } => ({ day: String(r.day), harness: String(r.harness), kind: String(r.kind), bucket: Number(r.bucket), answers: Number(r.count) });

/**
 * Answers sent from the console, by period, harness and kind (`answers`), and how long the session had waited when each was sent (`answerwait`: a median and a 90th percentile
 * read from wait classes, so within 10%). Only answers to an ask have a wait: a message goes to a session that is not waiting. The counts are written as each answer is taken, so
 * today is stored too, and a day before Podium began counting is a dash and not a zero.
 */
async function answersReport(deps: ReportDeps, p: Params, breakdown: 'answers' | 'answerwait', harness: string | null): Promise<ReportReply> {
  const all = (await select(deps.db, 'answers_daily', p.from, p.to)).map(answerOf);
  const oldestDay = await oldestDayOf(deps.db, ['answers_daily'], p.today);
  const f = { oldestDay } as Facts;
  const counted = all.filter((r): r is AnswerDay => r.kind !== ANSWER_MARKER);
  const harnesses = [...new Set(counted.map((r) => r.harness))].sort(byCode);
  const mine = counted.filter((r) => harness === null || r.harness === harness);
  // every period of the range, so one before the counting began is a row with dashes
  const spans = new Map<string, boolean>();
  for (let d = p.from; d <= p.to; d = addDays(d, 1)) {
    const k = bucketOf(d, p.by as 'day' | 'week' | 'month');
    spans.set(k, (spans.get(k) ?? false) || d >= oldestDay);
  }
  const periodsInRange = [...spans.keys()].sort(byCode);
  // `oldestDay` starts at today and only goes down, so it is always a day: counting has begun by the time anyone reads the report
  const extra = { harnesses, answersSince: oldestDay };
  const periodOf = (r: AnswerDay): string => bucketOf(r.day, p.by as 'day' | 'week' | 'month');
  // group once, so no period or harness re-reads every row
  const per = (rs: typeof mine, key: (r: AnswerDay) => string): Map<string, typeof mine> => {
    const m = new Map<string, typeof mine>();
    for (const r of rs) {
      const g = m.get(key(r));
      if (g) g.push(r);
      else m.set(key(r), [r]);
    }
    return m;
  };
  const byPeriod = per(mine, periodOf);
  const ofHarness = per(mine, (r) => r.harness);

  if (breakdown === 'answers') {
    const kinds = (): Record<AnswerKind, number> => ({ permission: 0, question: 0, plan: 0, message: 0 });
    const cut = (rows: typeof mine): Record<AnswerKind, number> => {
      const c = kinds();
      for (const r of rows) if (ANSWER_KINDS.includes(r.kind)) c[r.kind] += r.answers;
      return c;
    };
    const out = (c: Record<AnswerKind, number>): Row => ({ permission: c.permission, question: c.question, plan: c.plan, message: c.message, all: c.permission + c.question + c.plan + c.message });
    const rows: Row[] = [...per(mine, (r) => `${periodOf(r)}\u0000${r.harness}`).entries()].sort(([a], [b]) => byCode(a, b)).map(([k, rs]) => ({ period: k.split('\u0000')[0]!, harness: k.split('\u0000')[1]!, ...out(cut(rs)) }));
    const periods: Row[] = periodsInRange.map((period): Row => (spans.get(period) ? { period, ...out(cut(byPeriod.get(period) ?? [])) } : { period, permission: null, question: null, plan: null, message: null, all: null }));
    const byHarness: Row[] = harnesses.filter((h) => harness === null || h === harness).map((h) => ({ harness: h, ...out(cut(ofHarness.get(h) ?? [])) }));
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('permission', 'Permission', 'count'), col('question', 'Question', 'count'), col('plan', 'Plan', 'count'), col('message', 'Message', 'count'), col('all', 'All', 'count')];
    return { ...envelope(p, 'sessiontime', p.by, f, cols, rows, out(cut(mine))), ...extra, periods, byHarness };
  }

  // a wait is only an answer to an ask, so a message has none
  const waited = mine.filter((r) => r.kind !== 'message' && r.bucket >= 0);
  const classes = (rs: typeof mine): Map<number, number> => {
    const m = new Map<number, number>();
    for (const r of rs) m.set(r.bucket, (m.get(r.bucket) ?? 0) + r.answers);
    return m;
  };
  const stat = (rs: typeof mine): Row => {
    const m = classes(rs);
    const n = [...m.values()].reduce((a, v) => a + v, 0);
    return { answers: n, medianS: n ? Math.round(bucketMs(nearestRank(m, 0.5)) / 1000) : null, p90S: n ? Math.round(bucketMs(nearestRank(m, 0.9)) / 1000) : null };
  };
  const rows: Row[] = [...per(waited, (r) => `${periodOf(r)}\u0000${r.harness}`).entries()].sort(([a], [b]) => byCode(a, b)).map(([k, rs]) => ({ period: k.split('\u0000')[0]!, harness: k.split('\u0000')[1]!, ...stat(rs) }));
  const waitedByPeriod = per(waited, periodOf);
  const periods: Row[] = periodsInRange.map((period): Row => (spans.get(period) ? { period, ...stat(waitedByPeriod.get(period) ?? []) } : { period, answers: null, medianS: null, p90S: null }));
  const kindRows: Row[] = ANSWER_KINDS.map((kind) => {
    const of = mine.filter((r) => r.kind === kind);
    return { kind, answers: of.reduce((a, r) => a + r.answers, 0), ...(kind === 'message' ? { medianS: null, p90S: null } : (({ medianS, p90S }) => ({ medianS, p90S }))(stat(of))) };
  });
  const byHarness: Row[] = harnesses.filter((h) => harness === null || h === harness).map((h) => ({ harness: h, ...stat(waited.filter((r) => r.harness === h)) }));
  const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('answers', 'Answers with a wait', 'count'), col('medianS', 'Median wait', 'seconds'), col('p90S', '90th percentile wait', 'seconds')];
  return { ...envelope(p, 'sessiontime', p.by, f, cols, rows, stat(waited)), ...extra, periods, kinds: kindRows, byHarness };
}

async function sessionTimeReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  // Time, agents and waits are kept per harness and day, not per person, group or model, so those filters cannot be honored and are not ignored quietly.
  if (p.person !== null || p.group !== null || p.model !== null) throw new ReportError('the session time report cannot be filtered by person, group or model');
  const breakdown = pick(q, 'sessiontime');
  const harness = harnessFilter(q);
  if (breakdown === 'answers' || breakdown === 'answerwait') return answersReport(deps, p, breakdown, harness);
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost, false, false, true);
  f.oldestDay = await oldestDayOf(deps.db, TIME_TABLES, p.today);
  const harnesses = [...new Set([...f.sessionTime.map((r) => r.harness), ...f.agentTypes.map((r) => r.harness)])].sort(byCode);
  const keep = (h: string): boolean => harness === null || h === harness;
  const extra = { harnesses };

  if (breakdown === 'reason') {
    interface Acc { reason: Reason; harness: string; waits: number; waitS: number }
    const acc = new Map<string, Acc>();
    for (const r of f.sessionTime) {
      if (!keep(r.harness)) continue;
      for (const reason of REASONS) {
        const w = waitOf(r, reason);
        const k = `${reason}\u0000${r.harness}`;
        const a = acc.get(k) ?? { reason, harness: r.harness, waits: 0, waitS: 0 };
        a.waits += w.n;
        a.waitS += w.s;
        acc.set(k, a);
      }
    }
    const all = [...acc.values()];
    const totalS = all.reduce((n, a) => n + a.waitS, 0);
    const totalN = all.reduce((n, a) => n + a.waits, 0);
    const rows: Row[] = all
      .filter((a) => a.waits > 0 || a.waitS > 0)
      .sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || byCode(a.harness, b.harness))
      .map((a) => ({ reason: a.reason, harness: a.harness, waits: a.waits, waitS: a.waitS, avgWaitS: a.waits ? Math.round(a.waitS / a.waits) : null, sharePct: shareOf(a.waitS, totalS) }));
    const byReason: Row[] = REASONS.map((reason) => {
      const mine = all.filter((a) => a.reason === reason);
      const waits = mine.reduce((n, a) => n + a.waits, 0);
      const waitS = mine.reduce((n, a) => n + a.waitS, 0);
      return { reason, waits, waitS, avgWaitS: waits ? Math.round(waitS / waits) : null, sharePct: shareOf(waitS, totalS) };
    });
    const cols = [col('reason', 'Waiting for', 'text'), col('harness', 'Harness', 'text'), col('waits', 'Waits', 'count'), col('waitS', 'Time waiting', 'seconds'), col('avgWaitS', 'Average wait', 'seconds'), col('sharePct', 'Share', 'percent')];
    return { ...envelope(p, 'sessiontime', null, f, cols, rows, { waits: totalN, waitS: totalS, avgWaitS: totalN ? Math.round(totalS / totalN) : null }), ...extra, byReason };
  }

  if (breakdown === 'agents') {
    const acc = new Map<string, { type: string; harness: string; agents: number }>();
    for (const r of f.agentTypes) {
      if (!keep(r.harness)) continue;
      const k = `${r.type}\u0000${r.harness}`;
      const a = acc.get(k) ?? { type: r.type, harness: r.harness, agents: 0 };
      a.agents += r.agents;
      acc.set(k, a);
    }
    const total = [...acc.values()].reduce((n, a) => n + a.agents, 0);
    const perType = new Map<string, number>();
    for (const a of acc.values()) perType.set(a.type, (perType.get(a.type) ?? 0) + a.agents);
    const rows: Row[] = [...acc.values()]
      .sort((a, b) => (perType.get(b.type) ?? 0) - (perType.get(a.type) ?? 0) || byCode(a.type, b.type) || byCode(a.harness, b.harness))
      .map((a) => ({ type: label(a.type), harness: a.harness, agents: a.agents, sharePct: shareOf(a.agents, total) }));
    const sessions = f.sessionTime.filter((r) => keep(r.harness)).reduce((n, r) => n + r.sessions, 0);
    const cols = [col('type', 'Agent type', 'text'), col('harness', 'Harness', 'text'), col('agents', 'Agents launched', 'count'), col('sharePct', 'Share', 'percent')];
    return { ...envelope(p, 'sessiontime', null, f, cols, rows, { agents: total, sessions, agentsPerSession: sessions ? round(total / sessions, 1) : null }), ...extra };
  }

  if (breakdown === 'depth') {
    // a chain of three or more levels is one row; `deepest` says how far the longest one went
    const acc = new Map<string, { depth: number; harness: string; agents: number }>();
    let deepest = 0;
    for (const r of f.agentTypes) {
      if (!keep(r.harness)) continue;
      deepest = Math.max(deepest, r.depth);
      const depth = Math.min(r.depth, 3);
      const k = `${depth}\u0000${r.harness}`;
      const a = acc.get(k) ?? { depth, harness: r.harness, agents: 0 };
      a.agents += r.agents;
      acc.set(k, a);
    }
    const total = [...acc.values()].reduce((n, a) => n + a.agents, 0);
    const rows: Row[] = [...acc.values()].sort((a, b) => a.depth - b.depth || byCode(a.harness, b.harness)).map((a) => ({ depth: a.depth, harness: a.harness, agents: a.agents, sharePct: shareOf(a.agents, total) }));
    const cols = [col('depth', 'Chain depth (3 is three or deeper)', 'count'), col('harness', 'Harness', 'text'), col('agents', 'Agents', 'count'), col('sharePct', 'Share', 'percent')];
    return { ...envelope(p, 'sessiontime', null, f, cols, rows, { agents: total, deepest }), ...extra };
  }

  // length and waiting, by period and harness
  interface Acc { period: string; harness: string; sessions: number; durationS: number; maxS: number; tracked: number; waitS: number }
  const fresh = (period: string, h: string): Acc => ({ period, harness: h, sessions: 0, durationS: 0, maxS: 0, tracked: 0, waitS: 0 });
  const add = (a: Acc, r: SessionTimeDay): void => {
    a.sessions += r.sessions;
    a.durationS += r.durationS;
    a.maxS = Math.max(a.maxS, r.maxDurationS);
    a.tracked += r.trackedSessions;
    a.waitS += r.permissionS + r.questionS + r.planS;
  };
  // the time the tracked sessions ran, which a share of waiting is taken over, is kept apart from the duration of every session
  const trackedS = new Map<Acc, number>();
  const accFor = (m: Map<string, Acc>, k: string, make: () => Acc): Acc => {
    let a = m.get(k);
    if (!a) m.set(k, (a = make()));
    return a;
  };
  const byPeriod = new Map<string, Acc>();
  const periods = new Map<string, Acc>();
  const perHarness = new Map<string, Acc>();
  const whole = fresh('', '');
  for (const r of f.sessionTime) {
    if (!keep(r.harness)) continue;
    const period = bucketOf(r.day, p.by);
    for (const a of [accFor(byPeriod, `${period}\u0000${r.harness}`, () => fresh(period, r.harness)), accFor(periods, period, () => fresh(period, '')), accFor(perHarness, r.harness, () => fresh('', r.harness)), whole]) {
      add(a, r);
      trackedS.set(a, (trackedS.get(a) ?? 0) + r.trackedS);
    }
  }
  const row = (a: Acc, withPeriod: boolean, withHarness: boolean): Row => ({
    ...(withPeriod ? { period: a.period } : {}),
    ...(withHarness ? { harness: a.harness } : {}),
    sessions: a.sessions,
    avgDurationS: a.sessions ? Math.round(a.durationS / a.sessions) : null,
    maxDurationS: a.maxS,
    // no session of the period had its waiting recorded: a dash, never zero
    waitS: a.tracked > 0 ? a.waitS : null,
    waitSharePct: a.tracked > 0 ? shareOf(a.waitS, trackedS.get(a) ?? 0) : null,
  });
  const rows: Row[] = [...byPeriod.values()].sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness)).map((a) => row(a, true, true));
  const periodRows: Row[] = [...periods.values()].sort((a, b) => byCode(a.period, b.period)).map((a) => row(a, true, false));
  const byHarness: Row[] = [...perHarness.values()].sort((a, b) => byCode(a.harness, b.harness)).map((a) => row(a, false, true));
  const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('sessions', 'Sessions', 'count'), col('avgDurationS', 'Average length', 'seconds'), col('maxDurationS', 'Longest', 'seconds'), col('waitS', 'Time waiting on people', 'seconds'), col('waitSharePct', 'Share of time waiting', 'percent')];
  // the first day any session had its waiting recorded: only this table says where waiting begins, so only this answer looks it up
  return { ...envelope(p, 'sessiontime', p.by, f, cols, rows, row(whole, false, false)), ...extra, waitSince: await waitRecordedSince(deps, f, p.today), periods: periodRows, byHarness };
}

async function workloadReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  if (p.person !== null || p.model !== null) throw new ReportError('the workload report cannot be filtered by person or model');
  const breakdown = pick(q, 'workload');
  const harness = harnessFilter(q);
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost, false, false, true, breakdown === 'hour', false, false, false, breakdown === 'places');
  const harnesses = [...new Set([...f.places.map((r) => r.harness), ...f.personDays.map((r) => r.harness), ...f.hourPeaks.map((r) => r.harness).filter((h) => h !== '')])].sort(byCode);
  const extra = { harnesses };

  if (breakdown === 'hour') {
    // the peak of an hour counts every session, so it cannot be cut by group
    if (p.group !== null) throw new ReportError('the busiest hours cannot be filtered by group');
    f.oldestDay = await oldestDayOf(deps.db, ['hour_peaks_daily'], p.today);
    const want = harness ?? '';
    const peak = new Array<number>(24).fill(0);
    for (const r of f.hourPeaks) if (r.harness === want && r.hour >= 0 && r.hour < 24) peak[r.hour] = Math.max(peak[r.hour]!, r.peak);
    const most = Math.max(...peak);
    const hh = (h: number): string => `${String(h).padStart(2, '0')}:00`;
    const rows: Row[] = peak.map((v, h) => ({ hour: hh(h), harness: want === '' ? 'all' : want, peak: v }));
    const cols = [col('hour', 'Hour', 'text'), col('harness', 'Harness', 'text'), col('peak', 'Most sessions live at once', 'count')];
    return { ...envelope(p, 'workload', null, f, cols, rows, { peak: most, busiestHour: most > 0 ? hh(peak.indexOf(most)) : null }), ...extra };
  }

  if (breakdown === 'places') {
    f.oldestDay = await oldestDayOf(deps.db, ['person_places_daily'], p.today);
    // the projects and git branches each person ran in: a branch counts once per person and project however many days or sessions. The total counts each project and branch once, not the sum of the rows.
    interface Place { owner: string; group: string; lastDay: string; projects: Map<string, number>; branches: Set<string> }
    const people = new Map<string, Place>();
    const allProjects = new Set<string>();
    const allBranches = new Set<string>();
    for (const r of f.places) {
      if (harness !== null && r.harness !== harness) continue;
      if (p.group !== null && r.group !== p.group) continue;
      const a = people.get(r.owner) ?? { owner: r.owner, group: r.group, lastDay: r.day, projects: new Map<string, number>(), branches: new Set<string>() };
      if (r.day >= a.lastDay) {
        a.lastDay = r.day;
        a.group = r.group;
      }
      if (r.project !== '') {
        a.projects.set(r.project, (a.projects.get(r.project) ?? 0) + r.sessions);
        allProjects.add(r.project);
        if (r.branch !== '') {
          a.branches.add(`${r.project}\u0000${r.branch}`);
          allBranches.add(`${r.project}\u0000${r.branch}`);
        }
      }
      people.set(r.owner, a);
    }
    const top = (m: Map<string, number>): string | null => {
      let best: string | null = null;
      for (const [k, n] of [...m].sort(([a], [b]) => byCode(a, b))) if (best === null || n > m.get(best)!) best = k;
      return best;
    };
    const rows: Row[] = [...people.values()]
      .sort((x, y) => y.projects.size - x.projects.size || y.branches.size - x.branches.size || byCode(x.owner, y.owner))
      .map((a) => ({ person: label(a.owner), group: label(a.group), projects: a.projects.size, branches: a.branches.size, topProject: top(a.projects) }));
    const cols = [col('person', 'Person', 'text'), col('group', 'Group', 'text'), col('projects', 'Projects', 'count'), col('branches', 'Branches', 'count'), col('topProject', 'Most used project', 'text')];
    return { ...envelope(p, 'workload', null, f, cols, rows, { people: rows.length, projects: allProjects.size, branches: allBranches.size }), ...extra };
  }

  f.oldestDay = await oldestDayOf(deps.db, ['person_sessions_daily'], p.today);
  interface Acc { owner: string; group: string; lastDay: string; days: Map<string, number> }
  const people = new Map<string, Acc>();
  const everyone = new Map<string, number>();
  for (const r of f.personDays) {
    if (harness !== null && r.harness !== harness) continue;
    if (p.group !== null && r.group !== p.group) continue;
    const a = people.get(r.owner) ?? { owner: r.owner, group: r.group, lastDay: r.day, days: new Map<string, number>() };
    // the group a person is in now is the one on their latest day
    if (r.day >= a.lastDay) {
      a.lastDay = r.day;
      a.group = r.group;
    }
    a.days.set(r.day, (a.days.get(r.day) ?? 0) + r.sessions);
    people.set(r.owner, a);
    everyone.set(r.day, (everyone.get(r.day) ?? 0) + r.sessions);
  }
  const busiest = (days: Map<string, number>): { day: string; sessions: number } | null => {
    let best: { day: string; sessions: number } | null = null;
    for (const [day, sessions] of [...days].sort(([a], [b]) => byCode(a, b))) if (best === null || sessions > best.sessions) best = { day, sessions };
    return best;
  };
  const stats = (a: Acc): { sessions: number; activeDays: number } => ({ sessions: [...a.days.values()].reduce((n, v) => n + v, 0), activeDays: a.days.size });
  const rows: Row[] = [...people.values()]
    .map((a) => ({ a, ...stats(a) }))
    .sort((x, y) => y.sessions - x.sessions || byCode(x.a.owner, y.a.owner))
    .map(({ a, sessions, activeDays }) => {
      const b = busiest(a.days);
      return { person: label(a.owner), group: label(a.group), activeDays, sessions, perActiveDay: activeDays ? round(sessions / activeDays, 1) : null, busiestDay: b?.day ?? null, busiestDaySessions: b?.sessions ?? null };
    });
  const personDays = rows.reduce((n, r) => n + Number(r.activeDays), 0);
  const sessions = rows.reduce((n, r) => n + Number(r.sessions), 0);
  const top = busiest(everyone);
  const cols = [col('person', 'Person', 'text'), col('group', 'Group', 'text'), col('activeDays', 'Days active', 'count'), col('sessions', 'Sessions', 'count'), col('perActiveDay', 'Per active day', 'count'), col('busiestDay', 'Busiest day', 'date'), col('busiestDaySessions', 'Sessions on busiest day', 'count')];
  return { ...envelope(p, 'workload', null, f, cols, rows, { people: rows.length, activeDays: personDays, sessions, perActiveDay: personDays ? round(sessions / personDays, 1) : null, busiestDay: top?.day ?? null, busiestDaySessions: top?.sessions ?? null }), ...extra };
}

/** The most entries the Admin activity report returns; a longer log is cut and says so (`truncated`). */
const ACTIVITY_MAX = 1000;

async function activityReport(deps: ReportDeps, q: Query): Promise<ReportReply> {
  const today = localDay(deps.now());
  const p = parseParams({ ...q, by: undefined }, today);
  const kind = one(q, 'kind');
  if (kind !== undefined && kind !== '' && !/^[A-Za-z0-9_.-]{1,64}$/.test(kind)) throw new ReportError('kind is not a kind of Admin log entry');
  const found = (await deps.db.adminLogRows(dayStart(p.from), dayStart(addDays(p.to, 1)), kind || undefined, ACTIVITY_MAX + 1)) as unknown as Row[];
  const truncated = found.length > ACTIVITY_MAX;
  const rows = truncated ? found.slice(0, ACTIVITY_MAX) : found;
  const facts = { oldestDay: await oldestRollupDay(deps.db, today) } as Facts;
  const out = envelope(p, 'activity', null, facts, [col('t', 'Time', 'time'), col('kind', 'Kind', 'text'), col('detail', 'Detail', 'text'), col('source', 'Source', 'text')], rows, { count: rows.length });
  out.partial = false;
  out.truncated = truncated;
  out.basedOn = 'admin log';
  return out;
}

// ---- cost, tokens, mix and context (#723) -------------------------------------------------------------

const COST_TABLES: readonly RollupTable[] = ['cost_daily', 'tool_cost_daily'];
const MIX_OF = ['model', 'effort'] as const;

/** Spend per unit, or null when nothing priced stands behind it: a dash, never a zero. */
const perUnit = (usd: number, n: number): number | null => (n > 0 ? round(usd / n, 6) : null);

const sumOf = <T>(rows: T[], k: (r: T) => number): number => rows.reduce((a, r) => a + k(r), 0);

function groupRows<T>(rows: T[], keyOf: (r: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = keyOf(r);
    const list = m.get(k);
    if (list) list.push(r);
    else m.set(k, [r]);
  }
  return m;
}

/** The platform figures count the reporters heard from in this long (#724), so someone who works a few days a week is still counted. */
const PLATFORM_WINDOW_MS = 30 * 86_400_000;

/** The oldest day the harness update figures cover, or today when none exist yet: they started later than the other rollups, and a gap is never drawn as zeros. */
async function oldestHarnessDay(db: FleetStore, today: string): Promise<string> {
  let oldest = today;
  for (const t of ['feature_versions_daily', 'harness_versions_daily'] as const) {
    const d = await db.rollupOldestDay(t);
    if (d !== null && d < oldest) oldest = d;
  }
  return oldest;
}

/**
 * What a version of a harness stopped sending, and how many reporters were behind the newest version (#724). Kept per harness and version, not per person,
 * so a person, group or model filter is refused. `stopped` compares each version with the nearest earlier one of the same harness (see `detectStopped`);
 * `behind` counts, for each period and harness, the reporters on a version older than the newest seen up to that period.
 */
async function harnessReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  if (p.person !== null || p.group !== null || p.model !== null) throw new ReportError('the harness report cannot be filtered by person, group or model');
  const breakdown = pick(q, 'harness');
  const harness = harnessFilter(q);
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost, false, false, false, false, false, true);
  f.oldestDay = await oldestHarnessDay(deps.db, p.today);
  const keep = (h: string): boolean => harness === null || h === harness;
  const harnesses = [...new Set([...f.harnessVersions.map((r) => r.harness), ...f.featureVersions.map((r) => r.harness)])].sort(byCode);
  const extra = { harnesses };

  if (breakdown === 'behind') {
    const seen = new Map<string, { period: string; harness: string; version: string; reporters: number }>();
    for (const r of f.harnessVersions) {
      if (!keep(r.harness)) continue;
      const period = bucketOf(r.day, p.by);
      const k = `${period}\u0000${r.harness}\u0000${r.version}`;
      const b = seen.get(k) ?? { period, harness: r.harness, version: r.version, reporters: 0 };
      // the most reporters on one day: a reporter seen on two days of a period is still one
      b.reporters = Math.max(b.reporters, r.reporters);
      seen.set(k, b);
    }
    const periods = [...new Set([...seen.values()].map((b) => b.period))].sort(byCode);
    const newest = new Map<string, string>();
    const rows: Row[] = [];
    for (const period of periods) {
      const inPeriod = [...seen.values()].filter((b) => b.period === period);
      // the newest version of each harness seen up to and including this period, so a version is never behind one that did not exist yet
      for (const b of inPeriod) {
        const have = newest.get(b.harness);
        if (have === undefined || compareVersions(b.version, have) > 0) newest.set(b.harness, b.version);
      }
      for (const h of [...new Set(inPeriod.map((b) => b.harness))].sort(byCode)) {
        const mine = inPeriod.filter((b) => b.harness === h);
        const top = newest.get(h)!;
        const reporters = mine.reduce((n, b) => n + b.reporters, 0);
        const onNewest = mine.filter((b) => compareVersions(b.version, top) === 0).reduce((n, b) => n + b.reporters, 0);
        rows.push({ period, harness: h, newest: top, reporters, onNewest, behind: reporters - onNewest });
      }
    }
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('newest', 'Newest seen', 'text'), col('reporters', 'Reporters', 'count'), col('onNewest', 'On the newest', 'count'), col('behind', 'Behind', 'count')];
    return { ...envelope(p, 'harness', p.by, f, cols, rows, {}), ...extra };
  }

  if (breakdown === 'platform') {
    // what each reporter runs on today: not a period report, so the period and grouping do not apply. The system is the family the reporter sent ("macOS 27.0.1" is "macOS"): no version, host name, user name or path.
    if (!deps.platforms) throw new ReportError('the platform figures need the reporter store');
    const now = deps.now();
    const counts = await deps.platforms(now - PLATFORM_WINDOW_MS);
    // Keeps the words before the first version, bracket or parenthesis: "macOS 27.0.1" and "Ubuntu 24.04.1 LTS" are "macOS" and "Ubuntu", "Microsoft Windows [Version 10.0.26100.1]" is "Microsoft Windows".
    const familyOf = (os: string | null): string => {
      const text = os ?? '';
      const open = text.search(/[[(]/);
      const words = (open === -1 ? text : text.slice(0, open)).split(' ').filter((w) => w !== '');
      const cut = words.findIndex((w) => /^v?\d/i.test(w));
      return (cut === -1 ? words : words.slice(0, cut)).join(' ').trim() || 'Not reported';
    };
    const harnessOf = (name: string): string => (canonicalReporterName(name) === OPENCODE_REPORTER_NAME ? 'opencode' : 'claude-code');
    const merged = new Map<string, { harness: string; platform: string; version: string; reporters: number; status: string }>();
    for (const c of counts) {
      const h = harnessOf(c.reporterName);
      if (!keep(h)) continue;
      const platform = familyOf(c.os);
      const k = `${h}\u0000${platform}\u0000${c.version}`;
      const have = merged.get(k);
      if (have) have.reporters += c.machines;
      else {
        const name = canonicalReporterName(c.reporterName);
        const check = checkReporter(c.version, name);
        const max = supportFor(name)?.max ?? null;
        const behindMax = max !== null && compareVersions(c.version.split('.').slice(0, 2).join('.'), max.split('.').slice(0, 2).join('.')) < 0;
        merged.set(k, { harness: h, platform, version: c.version, reporters: c.machines, status: check === 'outdated' ? 'Needs an update' : check === 'newer' ? 'Newer than the server' : check === 'ok' && behindMax ? 'Update available' : check === 'ok' ? 'Current' : 'Not checked' });
      }
    }
    const rows: Row[] = [...merged.values()].sort((a, b) => byCode(a.harness, b.harness) || byCode(a.platform, b.platform) || compareVersions(b.version, a.version)).map((r) => ({ ...r }));
    const cols = [col('harness', 'Harness', 'text'), col('platform', 'Platform', 'text'), col('version', 'Reporter version', 'text'), col('reporters', 'Reporters', 'count'), col('status', 'Status', 'text')];
    const hs = [...new Set(counts.map((c) => harnessOf(c.reporterName)))].sort(byCode);
    const reply = envelope(p, 'harness', null, f, cols, rows, { reporters: rows.reduce((n, r) => n + Number(r.reporters), 0) });
    return { ...reply, partial: false, basedOn: 'reporters heard from in the last 30 days', harnesses: hs };
  }

  // stopped: the period's sessions on each version of each harness, and how many of them sent each feature
  const versions = new Map<string, VersionFacts>();
  const factsOf = (h: string, version: string): VersionFacts => {
    const k = `${h}\u0000${version}`;
    let v = versions.get(k);
    if (!v) versions.set(k, (v = { harness: h, version, base: { signals: 0, tools: 0 }, features: new Map(), reporters: 0 }));
    return v;
  };
  for (const r of f.featureVersions) {
    if (!keep(r.harness)) continue;
    const v = factsOf(r.harness, r.version);
    if (r.feature === 'signals') v.base.signals += r.sessions;
    else if (r.feature === 'tools') v.base.tools += r.sessions;
    else v.features.set(r.feature, (v.features.get(r.feature) ?? 0) + r.sessions);
  }
  // the reporters on a version as of the last day of the period that has any
  const lastDay = new Map<string, string>();
  for (const r of f.harnessVersions) {
    if (!keep(r.harness)) continue;
    const v = factsOf(r.harness, r.version);
    const k = `${r.harness}\u0000${r.version}`;
    if ((lastDay.get(k) ?? '') <= r.day) {
      lastDay.set(k, r.day);
      v.reporters = r.reporters;
    }
  }
  const stopped = detectStopped([...versions.values()], compareVersions);
  const rows: Row[] = stopped.map((s) => ({ harness: s.harness, version: s.version, previous: s.previous, feature: s.feature, kind: s.kind, before: s.before, now: s.now, reporters: s.reporters, effect: effectOf(s.harness, s.feature) }));
  const affected = new Map<string, number>();
  for (const s of stopped) affected.set(`${s.harness}\u0000${s.version}`, s.reporters);
  const cols = [col('harness', 'Harness', 'text'), col('version', 'Version', 'text'), col('previous', 'Compared with', 'text'), col('feature', 'What stopped', 'text'), col('kind', 'Kind', 'text'), col('before', 'Seen before', 'percent'), col('now', 'Seen now', 'percent'), col('reporters', 'Reporters on it', 'count'), col('effect', 'What it affects', 'text')];
  const total = { features: stopped.length, versions: affected.size, reporters: [...affected.values()].reduce((n, c) => n + c, 0) };
  return { ...envelope(p, 'harness', null, f, cols, rows, total), ...extra, names: Object.fromEntries(harnesses.map((h) => [h, harnessName(h)])) };
}

/**
 * What sessions cost and how they ended, kept per harness, model and effort and not per person or group, so those filters are refused. A model with no price has
 * no spend, so it stays out of every cost total and says so (`unpricedCalls`). A tool has no cost of its own: the `tool` breakdown is the average spend of the
 * sessions that called it.
 */
async function costsReport(deps: ReportDeps, q: Query, cost: CostOf): Promise<ReportReply> {
  const p = parseParams(q, localDay(deps.now()));
  if (p.person !== null || p.group !== null) throw new ReportError('the costs report cannot be filtered by person or group');
  const breakdown = pick(q, 'costs');
  const mixOf = one(q, 'mixof') ?? 'model';
  if (!(MIX_OF as readonly string[]).includes(mixOf)) throw new ReportError('mixof must be model or effort');
  // one of two literals, so no request value is ever used as a property name
  const mixKey: 'model' | 'effort' = mixOf === 'effort' ? 'effort' : 'model';
  const harness = harnessFilter(q);
  const f = await loadFacts(deps, FLEET, p.from, p.to, p.today, cost, false, false, false, false, true);
  f.oldestDay = await oldestDayOf(deps.db, COST_TABLES, p.today);
  const keep = (h: string, model = ''): boolean => (harness === null || h === harness) && (p.model === null || model === p.model);
  const days = f.costDays.filter((r) => keep(r.harness, r.model));
  const extra = { harnesses: [...new Set(f.costDays.map((r) => r.harness))].sort(byCode) };
  const sessionsOf = (rows: CostDay[]): number => sumOf(rows, (r) => r.sessions);

  if (breakdown === 'tool') {
    // a model filter cannot narrow these: a tool's sessions are not kept per model
    if (p.model !== null) throw new ReportError('the tool breakdown is not kept per model, so it cannot be filtered by one (the other costs breakdowns can)');
    const tools = f.toolCosts.filter((r) => keep(r.harness));
    interface Acc { tool: string; harness: string; sessions: number; priced: number; usd: number; calls: number }
    const fold = (rows: ToolCostDay[], tool: string, h: string): Acc => ({ tool, harness: h, sessions: sumOf(rows, (r) => r.sessions), priced: sumOf(rows, (r) => r.pricedSessions), usd: sumOf(rows, (r) => r.costUsd), calls: sumOf(rows, (r) => r.calls) });
    const rowOf = (a: Acc, withHarness: boolean): Row => ({ tool: label(a.tool), ...(withHarness ? { harness: a.harness } : {}), sessions: a.sessions, avgSpendUsd: perUnit(a.usd, a.priced), avgCalls: a.sessions ? round(a.calls / a.sessions, 1) : null });
    const order = (a: Acc, b: Acc): number => b.sessions - a.sessions || byCode(a.tool, b.tool) || byCode(a.harness, b.harness);
    const rows = [...groupRows(tools, (r) => `${r.tool}\u0000${r.harness}`).values()].map((l) => fold(l, l[0]!.tool, l[0]!.harness)).sort(order).map((a) => rowOf(a, true));
    const combined = [...groupRows(tools, (r) => r.tool).values()].map((l) => fold(l, l[0]!.tool, '')).sort(order).map((a) => rowOf(a, false));
    const cols = [col('tool', 'Tool', 'text'), col('harness', 'Harness', 'text'), col('sessions', 'Sessions that called it', 'count'), col('avgSpendUsd', 'Average spend of those sessions', 'usd'), col('avgCalls', 'Average calls of it in a session', 'count')];
    return { ...envelope(p, 'costs', null, f, cols, rows, { tools: combined.length }), ...extra, tools: combined };
  }

  if (breakdown === 'model') {
    interface Acc { model: string; harness: string; sessions: number; priced: number; calls: number; pricedCalls: number; usd: number; callUsd: number }
    const fold = (rows: CostDay[], model: string, h: string): Acc => ({ model, harness: h, sessions: sessionsOf(rows), priced: sumOf(rows, (r) => r.pricedSessions), calls: sumOf(rows, (r) => r.calls), pricedCalls: sumOf(rows, (r) => r.pricedCalls), usd: sumOf(rows, (r) => r.costUsd), callUsd: sumOf(rows, (r) => r.callCostUsd) });
    const rowOf = (a: Acc, withHarness: boolean): Row => ({
      model: label(a.model),
      ...(withHarness ? { harness: a.harness } : {}),
      sessions: a.sessions,
      calls: a.calls,
      spendUsd: a.priced > 0 ? round(a.usd) : null,
      perCallUsd: perUnit(a.callUsd, a.pricedCalls),
      perSessionUsd: perUnit(a.usd, a.priced),
    });
    const order = (a: Acc, b: Acc): number => b.usd - a.usd || byCode(a.model, b.model) || byCode(a.harness, b.harness);
    const rows = [...groupRows(days, (r) => `${r.model}\u0000${r.harness}`).values()].map((l) => fold(l, l[0]!.model, l[0]!.harness)).sort(order).map((a) => rowOf(a, true));
    const models = [...groupRows(days, (r) => r.model).values()].map((l) => fold(l, l[0]!.model, '')).sort(order).map((a) => rowOf(a, false));
    const whole = fold(days, '', '');
    const cols = [col('model', 'Model', 'text'), col('harness', 'Harness', 'text'), col('sessions', 'Sessions', 'count'), col('calls', 'Tool calls', 'count'), col('spendUsd', 'Spend', 'usd'), col('perCallUsd', 'Per tool call', 'usd'), col('perSessionUsd', 'Per session', 'usd')];
    const sum: Row = {
      sessions: whole.sessions,
      pricedSessions: whole.priced,
      pricedCalls: whole.pricedCalls,
      unpricedCalls: whole.calls - whole.pricedCalls,
      spendUsd: whole.priced > 0 ? round(whole.usd) : null,
      perCallUsd: perUnit(whole.callUsd, whole.pricedCalls),
      perSessionUsd: perUnit(whole.usd, whole.priced),
    };
    return { ...envelope(p, 'costs', null, f, cols, rows, sum), ...extra, models };
  }

  if (breakdown === 'tokens') {
    interface Acc { period: string; harness: string; i: number; o: number; r: number; w: number }
    const fold = (rows: CostDay[], period: string, h: string): Acc => ({ period, harness: h, i: sumOf(rows, (x) => x.tokIn), o: sumOf(rows, (x) => x.tokOut), r: sumOf(rows, (x) => x.tokCr), w: sumOf(rows, (x) => x.tokCw) });
    const hit = (a: Acc): number | null => (a.i + a.r + a.w > 0 ? round((a.r / (a.i + a.r + a.w)) * 100, 1) : null);
    const rowOf = (a: Acc, withPeriod: boolean, withHarness: boolean): Row => ({ ...(withPeriod ? { period: a.period } : {}), ...(withHarness ? { harness: a.harness } : {}), tokIn: a.i, tokOut: a.o, tokCr: a.r, tokCw: a.w, cacheHitPct: hit(a) });
    const rows = [...groupRows(days, (r) => `${bucketOf(r.day, p.by)}\u0000${r.harness}`).values()].map((l) => fold(l, bucketOf(l[0]!.day, p.by), l[0]!.harness)).sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness));
    const periods = [...groupRows(days, (r) => bucketOf(r.day, p.by)).values()].map((l) => fold(l, bucketOf(l[0]!.day, p.by), '')).sort((a, b) => byCode(a.period, b.period));
    const byHarness = [...groupRows(days, (r) => r.harness).values()].map((l) => fold(l, '', l[0]!.harness)).sort((a, b) => byCode(a.harness, b.harness));
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col('tokIn', 'Input tokens', 'tokens'), col('tokOut', 'Output tokens', 'tokens'), col('tokCr', 'Cache read tokens', 'tokens'), col('tokCw', 'Cache write tokens', 'tokens'), col('cacheHitPct', 'Cache hit rate', 'percent')];
    return {
      ...envelope(p, 'costs', p.by, f, cols, rows.map((a) => rowOf(a, true, true)), rowOf(fold(days, '', ''), false, false)),
      ...extra,
      periods: periods.map((a) => rowOf(a, true, false)),
      byHarness: byHarness.map((a) => rowOf(a, false, true)),
    };
  }

  if (breakdown === 'mix') {
    const keyOf = (r: CostDay): string => (mixKey === 'model' ? r.model : r.effort);
    interface Cell { period: string; harness: string; key: string; sessions: number }
    const cells = (withHarness: boolean): Cell[] =>
      [...groupRows(days, (r) => `${bucketOf(r.day, p.by)}\u0000${withHarness ? r.harness : ''}\u0000${keyOf(r)}`).values()].map((l) => ({ period: bucketOf(l[0]!.day, p.by), harness: withHarness ? l[0]!.harness : '', key: keyOf(l[0]!), sessions: sessionsOf(l) }));
    const shared = (list: Cell[], withHarness: boolean): Row[] => {
      const totals = new Map<string, number>();
      for (const c of list) totals.set(`${c.period}\u0000${c.harness}`, (totals.get(`${c.period}\u0000${c.harness}`) ?? 0) + c.sessions);
      return list
        .sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness) || b.sessions - a.sessions || byCode(a.key, b.key))
        .map((c) => ({ period: c.period, ...(withHarness ? { harness: c.harness } : {}), ...(mixKey === 'model' ? { model: label(c.key) } : { effort: label(c.key) }), sessions: c.sessions, sharePct: shareOf(c.sessions, totals.get(`${c.period}\u0000${c.harness}`) ?? 0) }));
    };
    const rows = shared(cells(true), true);
    const combined = shared(cells(false), false);
    const periods = [...groupRows(days, (r) => bucketOf(r.day, p.by)).entries()].sort(([a], [b]) => byCode(a, b)).map(([period, l]) => ({ period, sessions: sessionsOf(l) }));
    const cols = [col('period', 'Period', 'date'), col('harness', 'Harness', 'text'), col(mixKey, mixKey === 'model' ? 'Model' : 'Effort', 'text'), col('sessions', 'Sessions', 'count'), col('sharePct', 'Share of sessions', 'percent')];
    return { ...envelope(p, 'costs', p.by, f, cols, rows, { sessions: sessionsOf(days) }), ...extra, mixOf: mixKey, combined, periods };
  }

  // how full the context was at the end, and how many sessions compacted on their own or continued after a /clear
  interface Acc { period: string; harness: string; sessions: number; low: number; mid: number; high: number; unknown: number; compacted: number; cleared: number }
  const fold = (rows: CostDay[], period: string, h: string): Acc => ({
    period,
    harness: h,
    sessions: sessionsOf(rows),
    low: sumOf(rows, (r) => r.endedLow),
    mid: sumOf(rows, (r) => r.endedMid),
    high: sumOf(rows, (r) => r.endedHigh),
    unknown: sumOf(rows, (r) => r.endedUnknown),
    compacted: sumOf(rows, (r) => r.compacted),
    cleared: sumOf(rows, (r) => r.cleared),
  });
  const rowOf = (a: Acc, withPeriod: boolean, withHarness: boolean): Row => ({
    ...(withPeriod ? { period: a.period } : {}),
    ...(withHarness ? { harness: a.harness } : {}),
    sessions: a.sessions,
    endedLow: a.low,
    endedMid: a.mid,
    endedHigh: a.high,
    endedUnknown: a.unknown,
    endedHighPct: shareOf(a.high, a.low + a.mid + a.high),
    compacted: a.compacted,
    cleared: a.cleared,
  });
  const rows = [...groupRows(days, (r) => `${bucketOf(r.day, p.by)}\u0000${r.harness}`).values()].map((l) => fold(l, bucketOf(l[0]!.day, p.by), l[0]!.harness)).sort((a, b) => byCode(a.period, b.period) || byCode(a.harness, b.harness));
  const byHarness = [...groupRows(days, (r) => r.harness).values()].map((l) => fold(l, '', l[0]!.harness)).sort((a, b) => byCode(a.harness, b.harness));
  const cols = [
    col('period', 'Period', 'date'),
    col('harness', 'Harness', 'text'),
    col('sessions', 'Sessions', 'count'),
    col('endedLow', 'Ended under 50% full', 'count'),
    col('endedMid', 'Ended 50% to 80% full', 'count'),
    col('endedHigh', 'Ended above 80% full', 'count'),
    col('endedUnknown', 'Ended with no context size', 'count'),
    col('endedHighPct', 'Share ended above 80%', 'percent'),
    col('compacted', 'Compacted on their own', 'count'),
    col('cleared', 'Continued after /clear', 'count'),
  ];
  return { ...envelope(p, 'costs', p.by, f, cols, rows.map((a) => rowOf(a, true, true)), rowOf(fold(days, '', ''), false, false)), ...extra, byHarness: byHarness.map((a) => rowOf(a, false, true)) };
}

/** Each rollup table with its rows and oldest day, and how long retention keeps the other tables (Data kept). */
export const retentionReport = (deps: ReportDeps): Promise<Record<string, unknown>> => readRollups(deps, () => retentionOf(deps));

async function retentionOf(deps: ReportDeps): Promise<Record<string, unknown>> {
  const keepMs = deps.retention.rollupMs ?? ROLLUP_KEEP_MS;
  const days = (ms: number) => Math.round(ms / 86_400_000);
  const tables = [];
  for (const name of ROLLUP_TABLES) {
    const r = await deps.db.rollupStats(name);
    tables.push({ name, rows: r.n, oldestDay: r.d, keptDays: days(keepMs) });
  }
  const r = deps.retention;
  return { report: 'retention', tz: serverZone(), tables, detail: [{ name: 'samples', keptDays: round(r.samplesMs / 86_400_000, 2) }, { name: 'events', keptDays: days(r.eventsMs) }, { name: 'sessions', keptDays: days(r.sessionsMs) }, { name: 'admin_log', keptDays: days(r.adminLogMs) }] };
}

/**
 * How many features stopped in the last 30 days (#724): the count the console's top bar shows an unlocked Admin next to "reporters need an update". It is the same figure as the
 * Harness updates page, for its default period.
 */
export const stoppedFeatureCount = (deps: ReportDeps): Promise<number> =>
  readRollups(deps, async () => {
    const today = localDay(deps.now());
    const r = await harnessReport(deps, { from: addDays(today, -29), to: today, by: 'day' }, costFn(deps.pricing()));
    return Number(r.total.features ?? 0);
  });

/** Each report reads in one transaction: an hourly rollup write or a retention pass cannot land between two of its reads. */
export const runReport = (deps: ReportDeps, name: ReportName, q: Query): Promise<ReportReply> => readRollups(deps, () => reportOf(deps, name, q));

// ---- My usage (#726) --------------------------------------------------------------------------------
//
// A person's own figures. The person comes from the caller (the signed-in viewer, read on the server) and is a required argument; the query string only ever holds
// a period, a grouping, a breakdown and a harness, so there is no way to name someone else. Only reports whose every figure can be built from one person's rows are offered.

/** The reports a person may open on their own, and the breakdowns of each that hold only their own figures. */
export const MY_BREAKDOWNS = {
  spend: ['none', 'model', 'project'],
  sessions: ['outcome', 'model', 'effort', 'plan'],
  failures: ['class', 'tool'],
  tools: ['tool'],
} as const;
export type MyReportName = keyof typeof MY_BREAKDOWNS;
export const MY_REPORT_NAMES = Object.keys(MY_BREAKDOWNS) as MyReportName[];

/** The only query keys a person's report reads. Anything else (a person, a group, an owner, a session) is dropped here, before any report sees it. */
const MY_QUERY_KEYS = ['from', 'to', 'by', 'breakdown', 'harness'] as const;

export const runMyReport = (deps: ReportDeps, person: { name: string; id: number | null }, name: MyReportName, q: Query): Promise<ReportReply> => readRollups(deps, () => myReportOf(deps, personScope(person), name, q));

async function myReportOf(deps: ReportDeps, scope: Scope, name: MyReportName, q: Query): Promise<ReportReply> {
  const own: Query = {};
  for (const k of MY_QUERY_KEYS) if (q[k] !== undefined && !(k === 'harness' && name !== 'tools')) own[k] = q[k];
  const breakdown = one(own, 'breakdown') ?? MY_BREAKDOWNS[name][0];
  if (!(MY_BREAKDOWNS[name] as readonly string[]).includes(breakdown)) throw new ReportError(`breakdown must be ${MY_BREAKDOWNS[name].join(', ')}`);
  own.breakdown = breakdown;
  const cost = costFn(deps.pricing());
  const reply =
    name === 'spend' ? await spendReport(deps, own, cost, scope) : name === 'sessions' ? await sessionsReport(deps, own, cost, scope) : name === 'failures' ? await failuresReport(deps, own, cost, scope) : await toolsReport(deps, own, cost, scope);
  const out: ReportReply = { ...reply, mine: true };
  if (name === 'failures') {
    // "People" is how many different people failed: for one person it is always 1, and it would name nothing, so it is left out.
    out.columns = out.columns.filter((c) => c.key !== 'people');
    out.rows = out.rows.map(({ people: _people, ...row }) => row);
    const { people: _total, ...total } = out.total;
    out.total = total;
  }
  if (name === 'sessions' || name === 'tools') {
    // Built from the person's stored sessions, which are kept as long as the Admin's session retention says (30 days by default): an earlier day is not zero, it is not there.
    const first = storedSessionsFloor(deps, localDay(deps.now()));
    out.basedOn = 'your stored sessions';
    out.oldestDay = first;
    out.partial = out.from < first;
  }
  return out;
}

function reportOf(deps: ReportDeps, name: ReportName, q: Query): Promise<ReportReply> {
  const cost = costFn(deps.pricing());
  switch (name) {
    case 'usage':
      return usageReport(deps, q, cost);
    case 'spend':
      return spendReport(deps, q, cost, FLEET);
    case 'people':
      return peopleReport(deps, q, cost);
    case 'sessions':
      return sessionsReport(deps, q, cost, FLEET);
    case 'failures':
      return failuresReport(deps, q, cost, FLEET);
    case 'tools':
      return toolsReport(deps, q, cost, FLEET);
    case 'sessiontime':
      return sessionTimeReport(deps, q, cost);
    case 'workload':
      return workloadReport(deps, q, cost);
    case 'costs':
      return costsReport(deps, q, cost);
    case 'harness':
      return harnessReport(deps, q, cost);
    default:
      return activityReport(deps, q);
  }
}

// ---- projection (#483) -----------------------------------------------------------------------------

const PROJECTION_MIN_DAYS = 7;
const PROJECTION_MIN_ACTIVE_DAYS = 3;
const HORIZONS = ['month', '30d'] as const;
const WINDOWS = [7, 14, 30] as const;

export const projectionReport = (deps: ReportDeps, q: Query): Promise<ReportReply> => readRollups(deps, () => projectionOf(deps, q));

async function projectionOf(deps: ReportDeps, q: Query): Promise<ReportReply> {
  const now = deps.now();
  const today = localDay(now);
  const horizon = one(q, 'horizon') ?? 'month';
  if (!(HORIZONS as readonly string[]).includes(horizon)) throw new ReportError('horizon must be month or 30d');
  const windowRaw = one(q, 'window') ?? '14';
  const windowDays = Number(windowRaw);
  if (!(WINDOWS as readonly number[]).includes(windowDays)) throw new ReportError('window must be 7, 14 or 30');
  const by = one(q, 'by') ?? 'person';
  if (by !== 'person' && by !== 'group') throw new ReportError('by must be person or group');

  const winTo = addDays(today, -1);
  const winFrom = addDays(winTo, -(windowDays - 1));
  const monthFrom = `${today.slice(0, 8)}01`;
  const oldest = await oldestRollupDay(deps.db, today);
  const historyDays = Math.max(0, Math.min(windowDays, daysBetween(oldest, winTo) + 1));
  const cost = costFn(deps.pricing());
  const keyOf = (r: UsageDay) => label(by === 'person' ? r.owner : r.group);

  interface Acc { window: number; month: number; days: Set<string> }
  const keys = new Map<string, Acc>();
  const acc = (k: string): Acc => {
    let a = keys.get(k);
    if (!a) keys.set(k, (a = { window: 0, month: 0, days: new Set() }));
    return a;
  };
  const sum: Acc = { window: 0, month: 0, days: new Set() };
  let unpriced = 0;
  const rows = [
    ...(await select(deps.db, 'usage_daily', winFrom < monthFrom ? winFrom : monthFrom, winTo)).map(usageOf),
    ...(await buildRollups(deps.db, cost, dayStart(today))).usage.filter((r) => r.day === today),
  ];
  await nameGroups(deps.db, rows);
  for (const r of rows) {
    const a = acc(keyOf(r));
    for (const x of [a, sum]) {
      if (r.day >= monthFrom) x.month += r.costUsd;
      if (r.day >= winFrom && r.day <= winTo) {
        x.window += r.costUsd;
        if (r.sessions > 0) x.days.add(r.day);
      }
    }
    if (r.day >= winFrom && r.day <= winTo) unpriced += r.unpricedSessions;
  }
  const dim = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 0).getDate();
  const daysLeft = dim - Number(today.slice(8, 10));
  const make = (key: string, a: Acc, needActive: boolean): Row => {
    const enough = historyDays >= PROJECTION_MIN_DAYS && (!needActive || a.days.size >= PROJECTION_MIN_ACTIVE_DAYS);
    const run = enough ? a.window / historyDays : null;
    const projected = run === null ? null : horizon === 'month' ? a.month + run * daysLeft : 30 * run;
    return { key, runRatePerDay: run === null ? null : round(run), spentThisMonth: round(a.month), projected: projected === null ? null : round(projected), ...(run === null ? { reason: 'history' } : {}) };
  };
  const out: Row[] = [...keys].map(([k, a]) => make(k, a, true));
  out.sort((a, b) => Number(b.projected ?? -1) - Number(a.projected ?? -1) || String(a.key).localeCompare(String(b.key)));
  const reply: ReportReply = {
    report: 'spend/projection',
    from: winFrom,
    to: winTo,
    by,
    tz: serverZone(),
    basedOn: 'rollups and live',
    oldestDay: oldest,
    partial: false,
    columns: [col('key', by === 'person' ? 'Person' : 'Group', 'text'), col('runRatePerDay', 'Run rate per day', 'usd'), col('spentThisMonth', 'Spent this month', 'usd'), col('projected', 'Projected', 'usd')],
    rows: out,
    total: make('Total', sum, false),
  };
  reply.horizon = horizon;
  reply.window = { from: winFrom, to: winTo, days: windowDays };
  reply.unpricedSessions = unpriced;
  reply.historyDays = historyDays;
  return reply;
}

// ---- the Spend breakdown (#482) ---------------------------------------------------------------------

export interface SpendTodayReply {
  owner: string;
  total: number;
  bySession: { id: string; name: string; model: string | null; costUsd: number; share: number }[];
  byModel: { model: string; costUsd: number | null; share: number | null }[];
  bySource: { orchestrator: number; agents: number };
  unpriced: number;
  byPerson?: { owner: string; costUsd: number; share: number }[];
}

/**
 * One person's (or group's) spend since local midnight, cut by session, by model and by orchestrator against agents. It
 * reads the same per-session figure `kpis.costTodayByOwner` adds up, in the same order, so every cut adds up to the table's row.
 */
export const spendToday = (deps: ReportDeps, owner: string, isGroup: boolean): Promise<SpendTodayReply> => deps.tx(() => spendTodayOf(deps, owner, isGroup));

async function spendTodayOf(deps: ReportDeps, owner: string, isGroup: boolean): Promise<SpendTodayReply> {
  const since = startOfDay(deps.now());
  const pricing = deps.pricing();
  const cost = costFn(pricing);
  const want = unlabel(owner);
  const mine = (await deps.db.sessionSpendSince(since, cost)).filter((r) => {
    const name = isGroup ? r.grp : r.owner;
    return want === '' ? name === null : name === want;
  });
  const total = mine.reduce((n, r) => n + r.usd, 0);
  const share = (n: number) => (total > 0 ? n / total : 0);
  const spent = mine.filter((r) => r.priced && r.usd > 0);
  const unpriced = mine.filter((r) => !r.priced && r.lastSeenAt >= since).length;
  const agentCosts = await deps.db.agentCostsSince(since, cost);

  const bySession = spent.map((r) => ({ id: r.id, name: r.name, model: r.model, costUsd: r.usd, share: share(r.usd) })).sort((a, b) => b.costUsd - a.costUsd || a.name.localeCompare(b.name));

  const models = new Map<string, number | null>();
  let agents = 0;
  for (const r of spent) {
    const usage = r.usageJson ? safeUsage(r.usageJson) : [];
    const weights = new Map<string, number>();
    const dash: string[] = [];
    for (const u of usage) {
      const w = pricing?.costOf([u]);
      if (w === null || w === undefined) {
        if (w === null) dash.push(u.model);
        continue;
      }
      weights.set(u.model, (weights.get(u.model) ?? 0) + w);
    }
    const weighed = [...weights.values()].reduce((n, w) => n + w, 0);
    if (weighed > 0) for (const [m, w] of weights) models.set(m, (models.get(m) ?? 0) + (r.usd * w) / weighed);
    else models.set(r.model ?? '-', (models.get(r.model ?? '-') ?? 0) + r.usd);
    for (const m of dash) if (!models.has(m)) models.set(m, null);
    const whole = r.whole ?? 0;
    agents += whole > 0 ? r.usd * Math.min(1, (agentCosts.get(r.id) ?? 0) / whole) : 0;
  }
  const byModel = [...models].map(([model, usd]) => ({ model, costUsd: usd, share: usd === null ? null : share(usd) })).sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || a.model.localeCompare(b.model));

  const reply: SpendTodayReply = { owner: label(want), total, bySession, byModel, bySource: { orchestrator: Math.max(0, total - agents), agents }, unpriced };
  if (isGroup) {
    const people = new Map<string, number>();
    for (const r of mine) people.set(r.owner ?? '', (people.get(r.owner ?? '') ?? 0) + r.usd);
    reply.byPerson = [...people].map(([o, usd]) => ({ owner: label(o), costUsd: usd, share: share(usd) })).sort((a, b) => b.costUsd - a.costUsd || a.owner.localeCompare(b.owner));
  }
  return reply;
}

function safeUsage(text: string): ModelUsage[] {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? (v as ModelUsage[]) : [];
  } catch {
    return [];
  }
}

// ---- CSV --------------------------------------------------------------------------------------------

/** One cell as RFC 4180 text; a cell that starts like a formula gets a `'` in front so a spreadsheet will not run it. */
export function csvCell(v: string | number | null | string[] | undefined): string {
  if (v === null || v === undefined) return '';
  let s = Array.isArray(v) ? v.join(' ') : String(v);
  if (typeof v === 'string' && s !== '-' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** The report's `columns` as a header row and its `rows` under them, CRLF-separated. */
export function toCsv(columns: Column[], rows: Row[]): string {
  const lines = [columns.map((c) => csvCell(c.label)).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c.key])).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
