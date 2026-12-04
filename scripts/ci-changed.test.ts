import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { docsOnly, isDoc, run } from "./ci-changed.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "ci-changed.mjs");
const PR = ["pull_request", "development"] as const;

describe("isDoc", () => {
  it("accepts Markdown in docs/ and at the root", () => {
    for (const f of ["changelog.d/1484-x.added.md", "changelog.d/README.md", "docs/SERVER.md", "docs/decisions/12-x.md","docs/templates/page.md", "README.md", "CONTRIBUTING.md", "CHANGELOG.md", "./README.md", "docs\\REPORTER.md"]) expect(isDoc(f), f).toBe(true);
  });
  it("rejects what tests outside the docs checks read", () => {
    for (const f of ["docs/standards/index.html", "docs/standards/README.md", "docs/atlas/ATLAS.md", "docs/atlas/podium-atlas.html", "docs/e2e/COVERAGE.md", "docs/fixtures/report.sample.json", "docs/images/a.png", "docs/downloads/podium-hook.mjs"]) expect(isDoc(f), f).toBe(false);
  });
  it("rejects code and Markdown that is not documentation", () => {
    for (const f of ["server/src/a.ts", "package.json", "docs/data.json", "docs/diagram.png", "changelog.d/sub/1.added.md", "changelog.d/x.txt",".claude/skills/x/SKILL.md", ".github/pull_request_template.md", "plugin/opencode/README.md", "scripts/x.md", "site/x.md", "demo/x.md", "mockup/x.md", "dist/opencode/README.md", "server/README.md"]) expect(isDoc(f), f).toBe(false);
  });
});

describe("docsOnly", () => {
  it("is true when every file of a PR into development is documentation", () => {
    expect(docsOnly(...PR, ["docs/SERVER.md", "README.md", "docs/decisions/1-a.md"])).toBe(true);
  });
  it("counts a changelog fragment as documentation", () => {
    expect(docsOnly(...PR, ["changelog.d/1.added.md"])).toBe(true);
    expect(docsOnly(...PR, ["changelog.d/1.added.md", "docs/SERVER.md"])).toBe(true);
    expect(docsOnly(...PR, ["changelog.d/1.added.md", "scripts/a.mjs"])).toBe(false);
  });
  it("is false when one file is code", () => {
    expect(docsOnly(...PR, ["docs/SERVER.md", "scripts/a.mjs"])).toBe(false);
    expect(docsOnly(...PR, ["docs/SERVER.md", "docs/standards/components.html"])).toBe(false);
  });
  it("is false for an empty list, and ignores blank lines", () => {
    expect(docsOnly(...PR, [])).toBe(false);
    expect(docsOnly(...PR, ["", "  "])).toBe(false);
    expect(docsOnly(...PR, ["", "docs/A.md", ""])).toBe(true);
  });
  it("is false for every event and base but a PR into development", () => {
    const files = ["docs/SERVER.md"];
    expect(docsOnly("pull_request", "main", files)).toBe(false);
    expect(docsOnly("push", "development", files)).toBe(false);
    expect(docsOnly("schedule", undefined, files)).toBe(false);
    expect(docsOnly("workflow_dispatch", "", files)).toBe(false);
    expect(docsOnly(undefined, undefined, files)).toBe(false);
  });
});

describe("run", () => {
  const go = (argv: string[], stdin = "") => {
    const out: string[] = [];
    const err: string[] = [];
    const code = run(argv, () => stdin, (s: string) => out.push(s), (s: string) => err.push(s));
    return { code, out, err };
  };
  it("prints the usage for --help and -h", () => {
    expect(go(["--help"]).out[0]).toContain("docs_only=true or docs_only=false");
    expect(go(["-h"]).code).toBe(0);
  });
  it("reads the file list from the arguments", () => {
    expect(go(["--event", "pull_request", "--base", "development", "docs/A.md"]).out).toEqual(["docs_only=true"]);
    expect(go(["--event", "pull_request", "--base", "development", "docs/A.md", "a.ts"]).out).toEqual(["docs_only=false"]);
  });
  it("reads the file list from stdin when there are no file arguments", () => {
    expect(go(["--event", "pull_request", "--base", "development"], "docs/A.md\nREADME.md\n").out).toEqual(["docs_only=true"]);
    expect(go(["--event", "pull_request", "--base", "development"], "").out).toEqual(["docs_only=false"]);
  });
  it("answers false with no event or base", () => {
    expect(go(["docs/A.md"]).out).toEqual(["docs_only=false"]);
  });
  it("refuses a bad argument", () => {
    expect(go(["--base"]).code).toBe(2);
    expect(go(["--event"]).err[0]).toContain("needs a value");
    expect(go(["--nope"]).err[0]).toContain("Unknown option");
  });
  it("runs as a command and reads stdin", () => {
    const r = spawnSync("node", [SCRIPT, "--event", "pull_request", "--base", "development"], { input: "docs/A.md\n", encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("docs_only=true\n");
  });
});
