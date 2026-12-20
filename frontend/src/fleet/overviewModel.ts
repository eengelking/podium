// What the Overview of My memories works out from the server's dashboard (#1673, mockup/podium-align-my-memories.html section 7): the tiles that wait on the person, the chart's scale and tones, and the words of the
// dates. Pure functions, so the page and its tests share one definition.
import { dayWord } from "./memoryListModel";
import type { MemoryOverview, MemoryOverviewDashboard } from "./respondApi";
import type { MemoriesView } from "./memoriesView";

export type Needs = NonNullable<MemoryOverview["needs"]>;
export const noNeeds: Needs = { requests: 0, offers: 0, conflicts: 0, imports: 0, paused: 0, review: 0, total: 0 };

export interface NeedTile {
  key: keyof Omit<Needs, "total">;
  label: string;
  /** What the tile says when something waits. */
  sub: string;
  view: MemoriesView;
}

/** The six tiles, in the board's order. `requests` opens the Requests page of the project to decide in (the page across projects is #1680's), which the caller names. */
export function needTiles(requestsTo: MemoriesView): NeedTile[] {
  return [
    { key: "requests", label: "Changes to approve", sub: "Members and agents ask to change project memories.", view: requestsTo },
    { key: "offers", label: "Offers in your Inbox", sub: "Memories other members offered you.", view: { view: "inbox" } },
    { key: "conflicts", label: "Conflicts to resolve", sub: "A memory changed in two places at once.", view: { view: "conflicts" } },
    { key: "imports", label: "Import to check", sub: "A first sync is waiting for you to look at it.", view: { view: "import" } },
    { key: "paused", label: "Paused syncs", sub: "A sync stopped before deleting many memories.", view: { view: "paused" } },
    { key: "review", label: "Review proposals", sub: "Fixes your review agent proposes.", view: { view: "review" } },
  ];
}

/** The people-facing sum: what the menu's Overview shows. */
export const totalOf = (n: Omit<Needs, "total">): number => n.requests + n.offers + n.conflicts + n.imports + n.paused + n.review;

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Nov 22, 6:10 PM UTC": the board's stamp, in UTC so it reads the same for every viewer. */
export function stampOf(t: number): string {
  const d = new Date(t);
  const h = d.getUTCHours();
  return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"} UTC`;
}

export interface ChartModel {
  /** The top of the y axis, a multiple of 10 (so its half is a whole number). */
  top: number;
  bars: { day: number; use: number; notRelevant: number; fresh: boolean; height: number }[];
  /** Where "Your last visit" stands, as a share of the width; null for a first visit. */
  mark: number | null;
}

/** The bars of the 30 days: a bar is "since your last visit" when its day starts after the visit. */
export function chartOf(usage: MemoryOverviewDashboard["usage"], lastVisit: number | null): ChartModel {
  const max = Math.max(0, ...usage.map((u) => u.use));
  const top = Math.max(10, Math.ceil(max / 10) * 10);
  const bars = usage.map((u) => ({ ...u, fresh: lastVisit !== null && u.day > lastVisit, height: (u.use / top) * 100 }));
  const first = bars.findIndex((b) => b.fresh);
  const mark = lastVisit === null || usage.length === 0 ? null : ((first === -1 ? usage.length : first) / usage.length) * 100;
  return { top, bars, mark };
}

/** "3 uses", "1 use". */
export const usesWord = (n: number): string => `${n} ${n === 1 ? "use" : "uses"}`;

/** "Nov 22" for a day of the chart. */
export const chartDay = dayWord;

/** What a "What changed" row says under its name: the project, who changed it and when. */
export function changedLine(project: string, by: string, byKind: string, byYou: boolean, at: number): string {
  const who = byYou ? "you" : byKind === "agent" ? `your agent ${by}` : byKind === "review" ? "a review proposal you approved" : byKind === "request" ? `${by}, through a request` : by;
  return `${project}. Changed by ${who}, ${dayWord(at)}.`;
}
