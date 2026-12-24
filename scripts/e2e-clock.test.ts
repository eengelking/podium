// The suite's waits count elapsed time and never the wall clock (#1580): a Mac that slept sets its containers' clock forward in one step, and on 2026-12-20 a step of
// 304 s failed a spec in each of three shards at once.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const { steadyDate, watchClock } = createRequire(import.meta.url)(join(ROOT, "e2e/support/clock.cjs")) as {
  steadyDate: (real: DateConstructor, clock: { now(): number }) => DateConstructor;
  watchClock: (say: (line: string) => void, wall: () => number, elapsed: () => number) => () => void;
};

/** A wall clock that can be set, and the elapsed time beside it. */
function clocks() {
  const t = { wall: Date.UTC(2026, 11, 20), elapsed: 5000 };
  class Wall extends Date {
    static now() {
      return t.wall;
    }
  }
  return { t, pass: (ms: number) => { t.wall += ms; t.elapsed += ms; }, Steady: steadyDate(Wall as unknown as DateConstructor, { now: () => t.elapsed }) };
}

describe("steadyDate", () => {
  it("counts the time that passed and not a step of the wall clock, forward or back", () => {
    const { t, pass, Steady } = clocks();
    const started = new Steady();
    pass(1500);
    t.wall += 304_000;
    expect(Steady.now() - started.valueOf()).toBe(1500);
    t.wall -= 600_000;
    expect(new Steady().valueOf() - started.valueOf()).toBe(1500);
  });

  it("starts at the wall clock's time, and is Date for everything else", () => {
    const { t, Steady } = clocks();
    expect(Steady.now()).toBe(t.wall);
    expect(new Steady(0).toISOString()).toBe("1970-01-01T00:00:00.000Z");
    expect(new Steady(2026, 0, 2).getDate()).toBe(2);
    expect(Steady.parse("1970-01-01T00:00:01Z")).toBe(1000);
    expect(new Steady()).toBeInstanceOf(Date);
    expect(new Date()).toBeInstanceOf(steadyDate(Date, performance));
    expect((Steady as unknown as () => string)()).toBe(new Date(t.wall).toString());
  });
});

describe("watchClock", () => {
  it("says when the clock was set, once for each step, and nothing while it only runs", () => {
    const { t, pass } = clocks();
    const said: string[] = [];
    const check = watchClock((line) => said.push(line), () => t.wall, () => t.elapsed);
    pass(1000);
    check();
    expect(said).toEqual([]);
    t.wall += 29_000;
    check();
    pass(1000);
    check();
    t.wall -= 14_707;
    check();
    expect(said).toHaveLength(2);
    expect(said[0]).toContain("set 29.0 s forward at 2026-12-20T00:00:30.000Z");
    expect(said[1]).toContain("set 14.7 s back");
  });
});

describe("the harness's own deadlines", () => {
  it("never compare a deadline with the wall clock", () => {
    for (const file of ["e2e/support/tasks.cjs", "scripts/e2e-up.sh"]) {
      expect(readFileSync(join(ROOT, file), "utf8"), file).not.toMatch(/(end = |while \(|\()Date\.now\(\) *[+<>]/);
    }
  });
});
