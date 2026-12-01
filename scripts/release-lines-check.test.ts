// A release never ships a "next" release line (#1394, DECISIONS 84): the check ci.yml runs on a PR into main and on a push to main.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { releaseLinesProblem, run } from "./release-lines-check.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "release-lines-check.mjs");

describe("release-lines-check", () => {
  it("passes when the list ends at the version's line", () => {
    expect(releaseLinesProblem("1.8.0", ["1.7", "1.8"])).toBeNull();
    expect(releaseLinesProblem("2.0.3", ["1.7", "1.8", "2.0"])).toBeNull();
  });

  it("fails a list that holds an unreleased next line, and one that lacks the version's line", () => {
    expect(releaseLinesProblem("1.8.1", ["1.7", "1.8", "1.9"])).toContain("ends at 1.9, but version 1.8.1 is on the 1.8 line");
    expect(releaseLinesProblem("1.9.0", ["1.7", "1.8"])).toContain("ends at 1.8");
    expect(releaseLinesProblem("unknown", ["1.7", "1.8"])).toContain("not MAJOR.MINOR.PATCH");
  });

  it("reads the repo's package.json, and plain node can load the list", () => {
    const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version as string;
    const r = spawnSync("node", [SCRIPT], { encoding: "utf8" });
    const direct = run([]);
    expect(r.status, r.stderr).toBe(direct.code);
    expect(`${r.stdout}${r.stderr}`).toContain(version);
  });

  it("prints usage, and refuses an argument it does not know", () => {
    expect(run(["--help"])).toMatchObject({ code: 0, out: expect.stringContaining("Usage:") });
    expect(run(["-h"]).code).toBe(0);
    expect(run(["--nope"]).err).toContain('Unknown argument "--nope"');
  });

  it("runs in ci.yml on a PR into main and a push to main only", () => {
    const ci = readFileSync(join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
    expect(ci).toMatch(/if: github\.base_ref == 'main' \|\| github\.ref == 'refs\/heads\/main'\n\s+run: npm run release:lines:check\n/);
  });
});
