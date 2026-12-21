// What the Overview works out from the dashboard (#1673): the tiles, the chart's scale and tones, and the words of the dates and the changed rows.
import { describe, expect, it } from "vitest";
import { changedLine, chartOf, needTiles, noNeeds, stampOf, totalOf, usesWord } from "./overviewModel";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 10, 1);
const usage = (uses: number[]) => uses.map((use, i) => ({ day: T0 + i * DAY, use, notRelevant: 0 }));

describe("the tiles", () => {
  it("are six, in the board's order, and the first opens where it is told", () => {
    const t = needTiles({ view: "requests", id: 3 });
    expect(t.map((x) => x.label)).toEqual(["Changes to approve", "Offers in your Inbox", "Conflicts to resolve", "Import to check", "Paused syncs", "Review proposals"]);
    expect(t[0]!.view).toEqual({ view: "requests", id: 3 });
  });
  it("add up to what the menu's Overview shows", () => {
    expect(totalOf({ ...noNeeds, requests: 2, offers: 1, review: 3 })).toBe(6);
    expect(totalOf(noNeeds)).toBe(0);
  });
});

describe("the chart", () => {
  it("scales to the next ten, with a floor of ten, and draws a bar as a share of it", () => {
    const m = chartOf(usage([0, 4, 23]), null);
    expect(m.top).toBe(30);
    expect(m.bars.map((b) => Math.round(b.height))).toEqual([0, 13, 77]);
    expect(chartOf(usage([0, 0]), null).top).toBe(10);
    expect(chartOf([], null)).toEqual({ top: 10, bars: [], mark: null });
  });
  it("marks the bars of days after the last visit, and where the marker stands", () => {
    const m = chartOf(usage([1, 1, 1, 1]), T0 + DAY + 1);
    expect(m.bars.map((b) => b.fresh)).toEqual([false, false, true, true]);
    expect(m.mark).toBe(50);
  });
  it("puts the marker at the right edge when no day is after the visit, and none on a first visit", () => {
    expect(chartOf(usage([1, 1]), T0 + 5 * DAY).mark).toBe(100);
    expect(chartOf(usage([1, 1]), null).mark).toBeNull();
  });
  it("says uses in the singular", () => {
    expect(usesWord(1)).toBe("1 use");
    expect(usesWord(0)).toBe("0 uses");
  });
});

describe("the words", () => {
  it("stamps in UTC with a 12-hour clock", () => {
    expect(stampOf(Date.UTC(2026, 10, 22, 18, 10))).toBe("Nov 22, 6:10 PM UTC");
    expect(stampOf(Date.UTC(2026, 0, 3, 0, 5))).toBe("Jan 3, 12:05 AM UTC");
    expect(stampOf(Date.UTC(2026, 0, 3, 12, 0))).toBe("Jan 3, 12:00 PM UTC");
  });
  it("names who changed a memory by what they were", () => {
    const at = Date.UTC(2026, 10, 25);
    expect(changedLine("podium", "Ed", "person", true, at)).toBe("podium. Changed by you, Nov 25.");
    expect(changedLine("podium", "main", "agent", false, at)).toBe("podium. Changed by your agent main, Nov 25.");
    expect(changedLine("podium", "Ed", "review", true, at)).toBe("podium. Changed by you, Nov 25.");
    expect(changedLine("podium", "Ed", "review", false, at)).toBe("podium. Changed by a review proposal you approved, Nov 25.");
    expect(changedLine("podium", "Dana", "request", false, at)).toBe("podium. Changed by Dana, through a request, Nov 25.");
    expect(changedLine("Global", "Dana", "person", false, at)).toBe("Global. Changed by Dana, Nov 25.");
  });
});
