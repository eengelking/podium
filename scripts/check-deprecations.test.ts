import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { deprecatedRows, deprecationProblems, run } from "./check-deprecations.mjs";

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

const page = (rows: string[]) =>
  `---\ntitle: "D"\n---\n\n## Deprecated now\n\n| Feature | Announced | Removed | Use instead |\n|---|---|---|---|\n${rows.join("\n")}\n\n## Removed\n\n| Old | 1.1 | 1.2 | x |\n`;

function repo(version: string, rows: string[], text?: string) {
  const root = mkdtempSync(join(tmpdir(), "deprec-"));
  made.push(root);
  mkdirSync(join(root, "docs"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
  if (text !== null) writeFileSync(join(root, "docs/DEPRECATIONS.md"), text ?? page(rows));
  return root;
}

const ROW = "| [Tokens over HTTP](#x) | 1.5 | 1.8 | TLS |";
const errors = (root: string) => deprecationProblems(root).errors;
const overdue = (root: string) => deprecationProblems(root).overdue;

describe("deprecatedRows", () => {
  it("reads the table under Deprecated now and not the one under Removed", () => {
    expect(deprecatedRows(page([ROW]))?.map((r) => [r.feature, r.announced, r.removed])).toEqual([["[Tokens over HTTP](#x)", "1.5", "1.8"]]);
  });
  it("is null with no such section", () => {
    expect(deprecatedRows("# Nothing\n")).toBeNull();
  });
});

describe("deprecationProblems", () => {
  it("finds nothing while removal is still ahead", () => {
    expect(deprecationProblems(repo("1.5.0", [ROW]))).toEqual({ errors: [], overdue: [] });
    expect(deprecationProblems(repo("1.7.3", [ROW]))).toEqual({ errors: [], overdue: [] });
  });
  it("lists a removal as overdue once the version reaches its release, and after it", () => {
    expect(overdue(repo("1.8.0", [ROW]))[0]).toMatch(/removal is due in 1\.8 and the version is 1\.8/);
    expect(overdue(repo("2.0.0", [ROW]))).toHaveLength(1);
    expect(errors(repo("1.8.0", [ROW]))).toEqual([]);
  });
  it("finds nothing with nothing listed", () => {
    expect(deprecationProblems(repo("1.8.0", []))).toEqual({ errors: [], overdue: [] });
  });
  it("errs on a removal more than three minor releases out, one that is not after the announcement, and another major", () => {
    expect(errors(repo("1.5.0", ["| a | 1.5 | 1.9 | x |"]))[0]).toMatch(/more than 3 minor/);
    expect(errors(repo("1.5.0", ["| a | 1.5 | 1.5 | x |"]))[0]).toMatch(/must be after/);
    expect(errors(repo("1.5.0", ["| a | 1.5 | 2.1 | x |"]))[0]).toMatch(/another major/);
  });
  it("errs on a version that is not MAJOR.MINOR", () => {
    expect(errors(repo("1.5.0", ["| a | v1.5 | 1.8 | x |"]))[0]).toMatch(/must each be MAJOR\.MINOR/);
  });
  it("errs on a missing file and a missing section", () => {
    expect(errors(repo("1.5.0", [], null as unknown as string))[0]).toMatch(/file is missing/);
    expect(errors(repo("1.5.0", [], "# x\n"))[0]).toMatch(/no "Deprecated now"/);
  });
});

describe("run", () => {
  it("passes an overdue removal with a warning that names the feature", () => {
    const r = run(["--root", repo("1.8.0", [ROW, "| Old page | 1.6 | 1.8 | x |"])], "/");
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^warning: .*Tokens over HTTP.*removal is due/m);
    expect(r.out).toMatch(/^warning: .*Old page.*removal is due/m);
    expect(r.out).toContain("2 removal(s) overdue");
  });
  it("fails an overdue removal for a release", () => {
    const r = run(["--release", "--root", repo("1.8.0", [ROW])], "/");
    expect(r.code).toBe(1);
    expect(r.out).toContain("Tokens over HTTP");
    expect(r.out).not.toContain("warning:");
  });
  it("fails a row that breaks the policy with and without --release", () => {
    const root = repo("1.5.0", ["| a | 1.5 | 1.9 | x |"]);
    expect(run(["--root", root], "/").code).toBe(1);
    expect(run(["--release", "--root", root], "/").code).toBe(1);
  });
  it("exits 0 when clean, for a release too, and prints help", () => {
    expect(run(["--root", repo("1.5.0", [ROW])], "/")).toEqual({ code: 0, out: "docs/DEPRECATIONS.md agrees with the version" });
    expect(run(["--release", "--root", repo("1.5.0", [ROW])], "/").code).toBe(0);
    expect(run(["--help"], "/").out).toMatch(/^Usage:/);
  });
});

describe("this repository", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");

  // npm test is not a release check: a removal that is due is printed, so every run says it, and CI fails it on the way to main.
  it("lists no row that breaks the policy, and warns of each removal that is due", () => {
    const found = deprecationProblems(root);
    for (const o of found.overdue) console.warn(`warning: ${o}`);
    expect(found.errors).toEqual([]);
  });

  it("is checked as a release in ci.yml on a PR into main and a push to main only", () => {
    const ci = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
    expect(ci).toMatch(/if: github\.base_ref == 'main' \|\| github\.ref == 'refs\/heads\/main'\n\s+run: node scripts\/check-deprecations\.mjs --release\n/);
  });
});
