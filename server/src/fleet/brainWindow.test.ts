// The brain's three-version window (#1394, SPEC 13.7, DECISIONS 84).
import { describe, expect, it } from "vitest";
import { brainRefusal } from "./brainWindow.js";
import { BRAIN_FLOOR, RELEASE_LINES, lineOf } from "./releaseLines.js";

const CLAUDE = "podium-reporter-claudecode";
const OPENCODE = "podium-reporter-opencode";
const HASH = "a1b2c3d4";

/** A server on 1.11: its line, 1.10 and 1.9 are inside the window. */
const FIVE = ["1.7", "1.8", "1.9", "1.10", "1.11"];
/** A server on 2.1, after a major step from 1.9. */
const MAJOR = ["1.7", "1.8", "1.9", "2.0", "2.1"];

const codeOf = (version: string | null | undefined, lines: readonly string[], build?: string | null) =>
  brainRefusal({ name: CLAUDE, version, build }, lines)?.code ?? "ok";

describe("the window", () => {
  it("accepts the server's line and the two listed before it, whatever the patch", () => {
    for (const v of ["1.11.0", "1.11.9", "1.10.0", "1.9.0", "1.9.12"]) expect(codeOf(v, FIVE), v).toBe("ok");
  });

  it("refuses the line before the window as too old", () => {
    expect(codeOf("1.8.99", FIVE)).toBe("reporter-too-old");
    expect(codeOf("1.7.0", FIVE)).toBe("reporter-too-old");
  });

  it("refuses a line after the server's as server-too-old", () => {
    for (const v of ["1.12.0", "2.0.0", "99.0.0"]) expect(codeOf(v, FIVE), v).toBe("server-too-old");
  });

  it("counts by the list's order across a major step, not by arithmetic on the numbers", () => {
    expect(codeOf("2.1.0", MAJOR)).toBe("ok");
    expect(codeOf("2.0.0", MAJOR)).toBe("ok");
    expect(codeOf("1.9.0", MAJOR)).toBe("ok");
    expect(codeOf("1.8.0", MAJOR)).toBe("reporter-too-old");
    expect(codeOf("2.2.0", MAJOR)).toBe("server-too-old");
    expect(codeOf("1.9.0", ["1.7", "1.8", "1.9", "2.0"])).toBe("ok");
  });
});

describe("the floor", () => {
  it("is 1.8, and the window never reaches below it", () => {
    expect(BRAIN_FLOOR).toBe("1.8");
    expect(codeOf("1.8.0", ["1.7", "1.8"])).toBe("ok");
    expect(codeOf("1.7.2", ["1.7", "1.8"])).toBe("reporter-too-old");
    expect(codeOf("1.7.2", ["1.7", "1.8", "1.9"])).toBe("reporter-too-old");
    expect(codeOf("1.8.0", ["1.7", "1.8", "1.9"])).toBe("ok");
  });
});

describe("a development build", () => {
  const lines = ["1.7", "1.8"];

  it("counts as the listed line after its version's line", () => {
    expect(codeOf("1.7.2", lines)).toBe("reporter-too-old");
    expect(codeOf("1.7.2", lines, HASH)).toBe("ok");
    expect(codeOf("1.7.2", lines, `${HASH}-dirty`)).toBe("ok");
    expect(codeOf("1.8.0", FIVE, HASH)).toBe("ok");
    expect(codeOf("1.8.0", FIVE)).toBe("reporter-too-old");
  });

  it("counts as its own line while no later line is listed", () => {
    expect(codeOf("1.8.0", lines, HASH)).toBe("ok");
    expect(codeOf("1.11.0", FIVE, HASH)).toBe("ok");
  });

  it("takes the next listed line across a major step", () => {
    expect(codeOf("1.9.0", ["1.7", "1.8", "1.9", "2.0", "2.1", "2.2"], HASH)).toBe("ok");
    expect(codeOf("1.9.0", ["1.7", "1.8", "1.9", "2.0", "2.1", "2.2"])).toBe("reporter-too-old");
  });

  it("is still outside the window when the next line is", () => {
    expect(codeOf("1.7.0", FIVE, HASH)).toBe("reporter-too-old");
    expect(codeOf("1.6.0", lines, HASH)).toBe("reporter-too-old");
    expect(codeOf("1.9.0", lines, HASH)).toBe("server-too-old");
  });

  it("is not made by a build that is no commit hash", () => {
    for (const build of ["", "v1.8.0", "dev", "a1b2c3d4; rm", null]) expect(codeOf("1.7.2", lines, build), String(build)).toBe("reporter-too-old");
  });
});

describe("edge inputs", () => {
  it("refuses a missing or unreadable version as too old, a build or not", () => {
    for (const v of [null, undefined, "", "1.8", "0.1.0-sim", "hooks", "1.8.0-rc1", " 1.8.0"]) {
      expect(codeOf(v, ["1.7", "1.8"]), String(v)).toBe("reporter-too-old");
      expect(codeOf(v, ["1.7", "1.8"], HASH), String(v)).toBe("reporter-too-old");
    }
  });

  it("refuses a line below the list as too old", () => {
    expect(codeOf("1.6.0", FIVE)).toBe("reporter-too-old");
    expect(codeOf("0.14.0", FIVE)).toBe("reporter-too-old");
  });

  it("judges a reporter of an unknown name too, unlike the report's warning", () => {
    expect(brainRefusal({ name: "nobody-reporter", version: "1.0.0" })?.error).toContain("Update nobody-reporter.");
    expect(brainRefusal({ name: "nobody-reporter", version: "99.0.0" })?.code).toBe("server-too-old");
  });
});

describe("what the refusal says", () => {
  const refuse = (name: string | null | undefined, version: string) => brainRefusal({ name, version }, FIVE);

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
