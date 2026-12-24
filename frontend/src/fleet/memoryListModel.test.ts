// What a project's list does with its rows (#1674): the search words, the state a row shows, the filters, the quick filters, the sort and the words for time.
import { describe, expect, it } from "vitest";
import { agoWord, dayWord, filterRows, isFiltered, noView, parseSearch, QUICK, quickWords, sortRows, stateOf, withTag, type View } from "./memoryListModel";
import type { MemoryListRow } from "./respondApi";

const NOW = Date.UTC(2026, 11, 18, 12);
const DAY = 86_400_000;
const row = (over: Partial<MemoryListRow> = {}): MemoryListRow => ({
  id: "a", kind: "personal", projectId: 3, type: "feedback", state: "active", name: "Alpha", description: "d", tags: [], pinned: false, updatedAt: NOW - DAY, lastUsed: NOW - DAY, checkedAt: null, weight: 1, writtenByName: "Ed", mine: true, ...over,
});
const none = new Set<string>();

describe("parseSearch and withTag", () => {
  it("splits words from #tags, lowercases tags and ignores a lone #", () => {
    expect(parseSearch("  idempotency #API   keys # #testing ")).toEqual({ words: ["idempotency", "keys"], tags: ["api", "testing"] });
    expect(parseSearch("")).toEqual({ words: [], tags: [] });
  });
  it("writes the one picked tag first and keeps the words, and none takes the tags off", () => {
    expect(withTag("keys #old #older", "api")).toBe("#api keys");
    expect(withTag("keys #old", "")).toBe("keys");
    expect(withTag("", "api")).toBe("#api");
  });
});

describe("stateOf", () => {
  it("is Conflict, then Flagged, then Change waiting, then Checked inside 90 days, else Active", () => {
    expect(stateOf(row(), true, NOW)).toBe("Conflict");
    expect(stateOf(row({ state: "flagged" }), true, NOW)).toBe("Flagged");
    expect(stateOf(row({ hidden: true }), false, NOW)).toBe("Flagged");
    expect(stateOf(row({ changeWaiting: true, checkedAt: NOW }), false, NOW)).toBe("Change waiting");
    expect(stateOf(row({ checkedAt: NOW - 90 * DAY }), false, NOW)).toBe("Checked");
    expect(stateOf(row({ checkedAt: NOW - 91 * DAY }), false, NOW)).toBe("Active");
    expect(stateOf(row(), false, NOW)).toBe("Active");
  });
});

describe("the filters", () => {
  const rows = [
    row({ id: "1", name: "Mine", tags: ["api", "testing"], type: "user", checkedAt: NOW - DAY }),
    row({ id: "2", name: "Theirs", kind: "project", mine: false, votedDown: true, lastUsed: null, checkedAt: NOW - 200 * DAY }),
    row({ id: "3", name: "Waiting", kind: "project", mine: true, changeWaiting: true }),
  ];
  const by = (v: Partial<View>) => filterRows(rows, { ...noView, ...v }, new Set(["3"]), NOW).map((m) => m.name);
  it("takes every #tag, the type, the scope, who wrote it, the state and each quick filter together", () => {
    expect(by({})).toEqual(["Mine", "Theirs", "Waiting"]);
    expect(by({ tags: ["api", "testing"] })).toEqual(["Mine"]);
    expect(by({ tags: ["api", "zzz"] })).toEqual([]);
    expect(by({ type: "user" })).toEqual(["Mine"]);
    expect(by({ scope: "project" })).toEqual(["Theirs", "Waiting"]);
    expect(by({ by: "mine" })).toEqual(["Mine", "Waiting"]);
    expect(by({ by: "others" })).toEqual(["Theirs"]);
    expect(by({ state: "Checked" })).toEqual(["Mine"]);
    expect(by({ state: "Conflict" })).toEqual(["Waiting"]);
    expect(by({ quick: ["down"] })).toEqual(["Theirs"]);
    expect(by({ quick: ["never"] })).toEqual(["Theirs"]);
    expect(by({ quick: ["stale", "never"] })).toEqual(["Theirs"]);
  });
  it("counts what each quick filter finds, and says what is filtered", () => {
    expect(QUICK.map((q) => rows.filter((m) => q.test(m, NOW)).length)).toEqual([2, 1, 1, 0]);
    expect(isFiltered(noView)).toBe(false);
    expect(isFiltered({ ...noView, quick: ["down"] })).toBe(true);
    expect(isFiltered({ ...noView, words: ["x"] })).toBe(true);
    expect(quickWords({ ...noView, quick: ["stale", "down"] })).toEqual(["not checked in 90 days", "voted down"]);
  });
});

describe("sortRows", () => {
  const rows = [row({ id: "1", name: "b", weight: 2, updatedAt: 5, lastUsed: null }), row({ id: "2", name: "A", weight: 5, pinned: true, updatedAt: 9, lastUsed: 3 }), row({ id: "3", name: "c", weight: 5, updatedAt: 1, lastUsed: 8, type: "user", kind: "project" })];
  const ids = (k: Parameters<typeof sortRows>[1], dir: 1 | -1) => sortRows(rows, k, dir, none, NOW).map((m) => m.id).join("");
  it("sorts every column both ways, a pinned memory leads the weight sort, and a tie goes to the heavier", () => {
    expect(ids("name", 1)).toBe("213");
    expect(ids("name", -1)).toBe("312");
    expect(ids("weight", -1)).toBe("231");
    expect(ids("changed", -1)).toBe("213");
    expect(ids("used", -1)).toBe("321");
    expect(ids("used", 1)).toBe("123");
    expect(ids("type", 1)).toBe("213");
    expect(ids("scope", 1)).toBe("213");
    expect(sortRows(rows, "state", 1, new Set(["1"]), NOW).map((m) => m.id).join("")).toBe("231");
  });
});

describe("the words for time", () => {
  it("says the day as Nov 25 in UTC and never as Never", () => {
    expect(dayWord(Date.UTC(2026, 10, 25, 23))).toBe("Nov 25");
    expect(dayWord(null)).toBe("Never");
  });
  it("says how long ago in the board's words", () => {
    const at = (h: number) => agoWord(NOW - h * 3_600_000, NOW);
    expect(agoWord(null, NOW)).toBe("Never");
    expect(at(0)).toBe("1 minute ago");
    expect(at(0.5)).toBe("30 minutes ago");
    expect(at(1)).toBe("1 hour ago");
    expect(at(5)).toBe("5 hours ago");
    expect(at(30)).toBe("yesterday");
    expect(at(72)).toBe("3 days ago");
    expect(at(200)).toBe("last week");
    expect(at(400)).toBe("2 weeks ago");
    expect(at(900)).toBe("last month");
    expect(at(2200)).toBe("3 months ago");
    expect(at(20_000)).toBe("over a year ago");
  });
});

describe("the quick filter Changed since your last visit (#1673)", () => {
  const rows = [row({ id: "new", updatedAt: NOW - DAY }), row({ id: "old", updatedAt: NOW - 5 * DAY })];
  const since = QUICK.find((q) => q.key === "since")!;
  it("keeps the rows changed after the last visit, and nothing on a first visit", () => {
    expect(filterRows(rows, { ...noView, quick: ["since"] }, none, NOW, NOW - 2 * DAY).map((m) => m.id)).toEqual(["new"]);
    expect(filterRows(rows, { ...noView, quick: ["since"] }, none, NOW, null)).toEqual([]);
    expect(filterRows(rows, { ...noView, quick: ["since"] }, none, NOW)).toEqual([]);
    expect(since.test(rows[0]!, NOW, NOW - 2 * DAY)).toBe(true);
    expect(since.test(rows[0]!, NOW)).toBe(false);
  });
  it("says it in the match line", () => {
    expect(quickWords({ ...noView, quick: ["since"] })).toEqual(["changed since your last visit"]);
  });
});
