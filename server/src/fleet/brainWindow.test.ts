// The brain's three-version window (#1394, SPEC 13.7, DECISIONS 84).
import { describe, expect, it } from "vitest";
import { brainRefusal } from "./brainWindow.js";
import { RELEASE_LINES, lineOf } from "./releaseLines.js";

const CLAUDE = "podium-reporter-claudecode";
const OPENCODE = "podium-reporter-opencode";

/** A server on 1.11: its line, 1.10 and 1.9 are inside the window. */
const FOUR = ["1.8", "1.9", "1.10", "1.11"];
/** A server on 2.1, after a major step from 1.9. */
const MAJOR = ["1.8", "1.9", "2.0", "2.1"];

const codeOf = (version: string | null | undefined, lines: readonly string[]) => brainRefusal({ name: CLAUDE, version }, lines)?.code ?? "ok";

describe("the window", () => {
  it("accepts the server's line and the two listed before it, whatever the patch", () => {
    for (const v of ["1.11.0", "1.11.9", "1.10.0", "1.9.0", "1.9.12"]) expect(codeOf(v, FOUR), v).toBe("ok");
  });

  it("refuses the line before the window as too old", () => {
    expect(codeOf("1.8.99", FOUR)).toBe("reporter-too-old");
  });

  it("refuses a line after the server's as server-too-old", () => {
    for (const v of ["1.12.0", "2.0.0", "99.0.0"]) expect(codeOf(v, FOUR), v).toBe("server-too-old");
  });

  it("counts by the list's order across a major step, not by arithmetic on the numbers", () => {
    expect(codeOf("2.1.0", MAJOR)).toBe("ok");
    expect(codeOf("2.0.0", MAJOR)).toBe("ok");
    expect(codeOf("1.9.0", MAJOR)).toBe("ok");
    expect(codeOf("1.8.0", MAJOR)).toBe("reporter-too-old");
    expect(codeOf("2.2.0", MAJOR)).toBe("server-too-old");
    expect(codeOf("1.9.0", ["1.8", "1.9", "2.0"])).toBe("ok");
  });
});

// The list starts at 1.8, the first release with the brain, so a young server has fewer than three lines to accept.
describe("the floor", () => {
  it("refuses 1.7 on a 1.8 server and on a 1.9 server, whose window would otherwise reach it", () => {
    expect(codeOf("1.8.0", ["1.8"])).toBe("ok");
    expect(codeOf("1.7.2", ["1.8"])).toBe("reporter-too-old");
    expect(codeOf("1.7.2", ["1.8", "1.9"])).toBe("reporter-too-old");
    expect(codeOf("1.8.0", ["1.8", "1.9"])).toBe("ok");
  });
});

// A development or nightly build of a cycle carries that cycle's version from its first commit, so it needs no rule of its own.
describe("a development or nightly build", () => {
  it("is judged by its version alone, which is the release it precedes", () => {
    expect(codeOf("1.9.0", ["1.8", "1.9"])).toBe("ok");
    expect(codeOf("1.9.0", ["1.8", "1.9", "1.10"])).toBe("ok");
  });
});

describe("edge inputs", () => {
  it("refuses a missing or unreadable version as too old", () => {
    for (const v of [null, undefined, "", "1.8", "0.1.0-sim", "hooks", "1.8.0-rc1", " 1.8.0"]) {
      expect(codeOf(v, ["1.8"]), String(v)).toBe("reporter-too-old");
    }
  });

  it("refuses a line below the list as too old", () => {
    expect(codeOf("1.6.0", FOUR)).toBe("reporter-too-old");
    expect(codeOf("0.14.0", FOUR)).toBe("reporter-too-old");
  });

  it("judges a reporter of an unknown name too, unlike the report's warning", () => {
    expect(brainRefusal({ name: "nobody-reporter", version: "1.0.0" })?.error).toContain("Update nobody-reporter.");
    expect(brainRefusal({ name: "nobody-reporter", version: "99.0.0" })?.code).toBe("server-too-old");
  });
});

describe("what the refusal says", () => {
  const refuse = (name: string | null | undefined, version: string) => brainRefusal({ name, version }, FOUR);

  it("is a 403 that names the Claude Code reporter and how to update it", () => {
    for (const name of [CLAUDE, "podium-reporter", null, undefined]) {
      expect(refuse(name, "1.7.0")).toEqual({
        status: 403,
        code: "reporter-too-old",
        error:
          "This reporter is older than the Podium brain supports. Update the Claude Code reporter: run claude plugin update podium-reporter@eengelking-marketplace, then /reload-plugins in that session.",
      });
    }
  });

  it("names the OpenCode reporter and how to update it", () => {
    expect(refuse(OPENCODE, "1.7.0")?.error).toBe(
      "This reporter is older than the Podium brain supports. Update the OpenCode reporter: run opencode plugin update, then opencode service restart.",
    );
  });

  it("tells the person to upgrade the server when the reporter is newer", () => {
    expect(refuse(OPENCODE, "9.0.0")).toEqual({
      status: 403,
      code: "server-too-old",
      error: "This reporter is newer than this Podium server's brain supports: upgrade the Podium server.",
    });
  });
});

describe("the server's own list", () => {
  it("is what a call without one is judged by", () => {
    expect(brainRefusal({ name: CLAUDE, version: `${RELEASE_LINES.at(-1)}.0` })).toBeNull();
  });

  it("reads a version's line", () => {
    expect(lineOf("1.8.3")).toBe("1.8");
    expect(lineOf("10.0.0")).toBe("10.0");
    expect(lineOf("1.8")).toBeNull();
  });
});
