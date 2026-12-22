// What a project's list in My memories does with its rows (#1674, mockup/podium-align-my-memories.html section 8): the words of the search, the filters, the quick filters, the sort and the page. Pure functions over
// the rows the server sent, so the page and its tests share one definition of "Checked", "Never used" and the rest.
import type { MemoryListRow } from "./respondApi";

const DAY_MS = 86_400_000;
/** A memory not checked for this many days is "Not checked in 90 days". */
const STALE_DAYS = 90;

export type StateWord = "Active" | "Checked" | "Change waiting" | "Conflict" | "Flagged";
export const STATES: StateWord[] = ["Active", "Checked", "Change waiting", "Conflict", "Flagged"];

/** What a search box holds: the words, and the tags written as #tag. A lone # is nothing. */
export function parseSearch(text: string): { words: string[]; tags: string[] } {
  const words: string[] = [];
  const tags: string[] = [];
  for (const tok of text.trim().split(/\s+/).filter(Boolean)) {
    if (tok.startsWith("#")) {
      if (tok.length > 1) tags.push(tok.slice(1).toLowerCase());
    } else words.push(tok);
  }
  return { words, tags };
}

/** The search box's text with its tags replaced by the one picked (or none): the words stay in their order. */
export function withTag(text: string, tag: string): string {
  const keep = text.split(/\s+/).filter((w) => w !== "" && !w.startsWith("#"));
  return [...(tag === "" ? [] : [`#${tag}`]), ...keep].join(" ");
}

/** The state a row shows. A conflict, a flag and a change that waits come first, in that order; then "Checked" while the last check is younger than 90 days; otherwise Active. */
export function stateOf(m: MemoryListRow, conflict: boolean, now: number): StateWord {
  if (conflict && m.state === "active" && m.hidden !== true) return "Conflict";
  if (m.state === "flagged" || m.hidden === true) return "Flagged";
  if (m.changeWaiting === true) return "Change waiting";
  if (m.checkedAt !== null && now - m.checkedAt <= STALE_DAYS * DAY_MS) return "Checked";
  return "Active";
}

export type QuickKey = "stale" | "down" | "never" | "since";
/** `lastVisit` is the end of the person's visit before this one (ms), or null for a first visit, when nothing changed since it (#1673). */
export const QUICK: { key: QuickKey; label: string; test: (m: MemoryListRow, now: number, lastVisit?: number | null) => boolean }[] = [
  { key: "stale", label: "Not checked in 90 days", test: (m, now) => m.checkedAt === null || now - m.checkedAt > STALE_DAYS * DAY_MS },
  { key: "down", label: "Voted down", test: (m) => m.votedDown === true },
  { key: "never", label: "Never used", test: (m) => m.lastUsed === null },
  { key: "since", label: "Changed since your last visit", test: (m, _now, lastVisit = null) => lastVisit !== null && m.updatedAt > lastVisit },
];

export interface View {
  words: string[];
  tags: string[];
  type: string;
  state: "" | StateWord;
  scope: "" | "personal" | "project";
  by: "" | "mine" | "others";
  quick: QuickKey[];
}

export const noView: View = { words: [], tags: [], type: "", state: "", scope: "", by: "", quick: [] };

export const isFiltered = (v: View): boolean => v.words.length > 0 || v.tags.length > 0 || v.type !== "" || v.state !== "" || v.scope !== "" || v.by !== "" || v.quick.length > 0;

/** The rows that pass the filters (not the search words, which the index decides). A row's own tags must hold every #tag. */
export function filterRows(rows: MemoryListRow[], v: View, conflicts: ReadonlySet<string>, now: number, lastVisit: number | null = null): MemoryListRow[] {
  return rows.filter(
    (m) =>
      v.tags.every((t) => m.tags.includes(t)) &&
      (v.type === "" || m.type === v.type) &&
      (v.scope === "" || m.kind === v.scope) &&
      (v.by === "" || (v.by === "mine") === (m.mine === true)) &&
      (v.state === "" || stateOf(m, conflicts.has(m.id), now) === v.state) &&
      v.quick.every((k) => QUICK.find((q) => q.key === k)!.test(m, now, lastVisit)),
  );
}

export type SortKey = "name" | "type" | "scope" | "state" | "weight" | "changed" | "used";
export const COLUMNS: [SortKey, string][] = [
  ["name", "Memory"],
  ["type", "Type"],
  ["scope", "Scope"],
  ["state", "State"],
  ["weight", "Weight"],
  ["changed", "Changed"],
  ["used", "Last used"],
];

const keyOf = (m: MemoryListRow, k: SortKey, conflicts: ReadonlySet<string>, now: number): string | number => {
  switch (k) {
    case "name":
      return m.name.toLowerCase();
    case "type":
      return m.type;
    case "scope":
      return m.kind;
    case "state":
      return stateOf(m, conflicts.has(m.id), now);
    case "weight":
      return m.weight;
    case "changed":
      return m.updatedAt;
    default:
      // Never used is the oldest.
      return m.lastUsed ?? -Infinity;
  }
};

/** Sorts a copy by a column, up (1) or down (-1); a tie goes to the heavier memory, then to the name, so the order never wobbles. A pinned memory leads the weight sort, as it leads the server's. */
export function sortRows(rows: MemoryListRow[], k: SortKey, dir: 1 | -1, conflicts: ReadonlySet<string>, now: number): MemoryListRow[] {
  return rows
    .map((m, i) => ({ m, i, v: keyOf(m, k, conflicts, now) }))
    .sort((a, b) => {
      const lead = k === "weight" ? Number(b.m.pinned) - Number(a.m.pinned) : 0;
      const c = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
      return lead || c * dir || b.m.weight - a.m.weight || a.i - b.i;
    })
    .map((x) => x.m);
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Nov 25", the day a memory last changed, in UTC so a row reads the same for every viewer; "Never" for none. */
export const dayWord = (t: number | null): string => {
  if (t === null) return "Never";
  const d = new Date(t);
  return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

/** The words of the match line: "2 of 26 memories match, tagged [a] and with “b”, not checked in 90 days." pieces, so the page draws the tag chips and marks itself. */
export function quickWords(v: View): string[] {
  return v.quick.map((k) => QUICK.find((q) => q.key === k)!.label.toLowerCase());
}

/** How long ago an agent last used a memory, as the board words it: "Never", "5 minutes ago", "3 hours ago", "yesterday", "4 days ago", "last week", "3 weeks ago", "last month". */
export function agoWord(t: number | null, now: number): string {
  if (t === null) return "Never";
  const h = Math.max(0, now - t) / 3_600_000;
  if (h < 1) {
    const m = Math.max(1, Math.round(h * 60));
    return `${m} ${m === 1 ? "minute" : "minutes"} ago`;
  }
  if (h < 20) return `${Math.round(h)} ${Math.round(h) === 1 ? "hour" : "hours"} ago`;
  if (h < 36) return "yesterday";
  if (h < 160) return `${Math.round(h / 24)} days ago`;
  if (h < 300) return "last week";
  if (h < 600) return `${Math.round(h / 168)} weeks ago`;
  if (h < 1100) return "last month";
  // Past what the board's example data reaches: an old date is not "last month".
  if (h < 8760) return `${Math.round(h / 730)} months ago`;
  return "over a year ago";
}
