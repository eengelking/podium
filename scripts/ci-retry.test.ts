import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = join(__dirname, "ci-retry.sh");
const hasTimeout = spawnSync("timeout", ["1", "true"]).status === 0; // GNU coreutils; CI runs Linux

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ci-retry-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A fake command: counts its runs in a file and exits with the code for that run (the last code repeats).
// `failLines` is what a failing run prints besides "FAIL some test name" (a vitest report names its failed files); a run also echoes its arguments.
function fake(codes: number[], failLines: string[] = []): string {
  const counter = join(dir, "count");
  writeFileSync(counter, "0");
  writeFileSync(join(dir, "fail.txt"), failLines.map((l) => `${l}\n`).join(""));
  const path = join(dir, "fake.sh");
  writeFileSync(
    path,
    `#!/usr/bin/env bash
n=$(( $(cat "${counter}") + 1 )); echo $n > "${counter}"
codes=(${codes.join(" ")})
i=$(( n - 1 )); [ $i -ge \${#codes[@]} ] && i=$(( \${#codes[@]} - 1 ))
echo "fake run $n"; echo "ARGS: $*"; echo "FAIL some test name"
[ \${codes[$i]} -ne 0 ] && cat "${join(dir, "fail.txt")}"
exit \${codes[$i]}
`,
    { mode: 0o755 },
  );
  return path;
}

function run(codes: number[], extra: string[] = [], failLines: string[] = []) {
  const cmd = fake(codes, failLines);
  const summary = join(dir, "summary");
  const r = spawnSync("bash", [script, "--name", "Test step", ...extra, "--", cmd], {
    encoding: "utf8",
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary },
  });
  const count = Number(readFileSync(join(dir, "count"), "utf8"));
  let sum = "";
  try {
    sum = readFileSync(summary, "utf8");
  } catch {
    // none written
  }
  return { ...r, count, sum };
}

describe.skipIf(!hasTimeout)("scripts/ci-retry.sh", () => {
  it("runs once when the command passes", () => {
    const r = run([0]);
    expect(r.status).toBe(0);
    expect(r.count).toBe(1);
    expect(r.stdout).not.toContain("::warning");
    expect(r.sum).toBe("");
  });

  it("retries once after a failure, warns, and notes it in the summary", () => {
    const r = run([1, 0]);
    expect(r.status).toBe(0);
    expect(r.count).toBe(2);
    expect(r.stdout).toContain("::warning title=Retried Test step::Attempt 1 of 3 failed (exit 1)");
    expect(r.stdout).toContain("FAIL some test name");
    expect(r.sum).toContain("Test step: passed on attempt 2 of 3");
  });

  it("stops after 3 attempts and returns the last exit code", () => {
    const r = run([1, 2, 7]);
    expect(r.status).toBe(7);
    expect(r.count).toBe(3);
    expect(r.stdout.match(/::warning/g)?.length).toBe(2);
    expect(r.stdout).toContain("::error::Test step failed on attempt 3 of 3 (exit 7)");
    expect(r.sum).toBe("");
  });

  it("honors --attempts, and a timeout counts as a failure", () => {
    const r = run([1], ["--attempts", "2"]);
    expect(r.status).toBe(1);
    expect(r.count).toBe(2);
    const t = spawnSync("bash", [script, "--timeout", "1", "--attempts", "1", "--", "sleep", "5"], { encoding: "utf8" });
    expect(t.status).toBe(124);
  });

  it("with --rerun-failed, a retry runs only the failed test files, once each, without colors or a leading ../", () => {
    const r = run([1, 0], ["--rerun-failed"], [
      " \u001b[31mFAIL\u001b[39m  src/a.test.ts > suite > one",
      " FAIL  src/a.test.ts > suite > two",
      " FAIL  ../scripts/b.test.ts [ ../scripts/b.test.ts ]",
      " ❯ src/c.test.ts (3 tests | 1 failed)",
      " Test Files  2 failed | 1 passed (3)",
    ]);
    expect(r.status).toBe(0);
    expect(r.count).toBe(2);
    expect(r.stdout).toContain("ARGS: \n"); // the first run has none
    expect(r.stdout).toContain("ARGS: -- scripts/b.test.ts src/a.test.ts\n");
    expect(r.stdout).toContain("retrying only scripts/b.test.ts src/a.test.ts.");
    expect(r.sum).toContain("Test step: passed on attempt 2 of 3");
  });

  it("with --rerun-failed, narrows each retry to the files that failed in the last attempt", () => {
    const r = run([1, 1, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x", " Test Files  1 failed | 178 passed (179)"]);
    expect(r.status).toBe(0);
    expect(r.count).toBe(3);
    expect(r.stdout.match(/ARGS: -- src\/a\.test\.ts\n/g)?.length).toBe(2);
  });

  it("with --rerun-failed, runs the whole command again when the output names no failed file", () => {
    const r = run([1, 0], ["--rerun-failed"]);
    expect(r.status).toBe(0);
    expect(r.count).toBe(2);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command.");
  });

  it("with --rerun-failed, narrows when vitest's failed-file count equals the files named", () => {
    const r = run([1, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x", " Test Files  1 failed | 178 passed (179)"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("ARGS: -- src/a.test.ts\n");
  });

  it("with --rerun-failed, runs the whole command when the output also holds an unhandled error", () => {
    for (const marker of ["⎯⎯ Unhandled Errors ⎯⎯", "Vitest caught 1 unhandled error during the test run.", "⎯⎯ Unhandled Error ⎯⎯"]) {
      const r = run([1, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x", marker]);
      expect(r.status).toBe(0);
      expect(r.stdout).not.toContain("ARGS: --");
      expect(r.stdout).toContain("retrying the whole command (the output has an unhandled error).");
    }
  });

  it("with --rerun-failed, runs the whole command when the attempt timed out, whatever files it named", () => {
    const r = run([124, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command (the attempt timed out).");
  });

  it("with --rerun-failed, runs the whole command when vitest counts more failed files than the output names", () => {
    const r = run([1, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x", " Test Files  2 failed | 177 passed (179)"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command (vitest counts 2 failed files, the output names 1).");
  });

  it("with --rerun-failed, runs the whole command when the output has no Test Files line", () => {
    const r = run([1, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command (the output has no vitest Test Files line).");
  });

  it("with --rerun-failed, runs the whole command when the attempt did not exit 1 (a crash), whatever it printed", () => {
    const r = run([137, 0], ["--rerun-failed"], [" FAIL  src/a.test.ts > x", " Test Files  1 failed | 178 passed (179)"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command (the attempt exited with 137, not a test failure).");
  });

  it("without --rerun-failed, a retry is the whole command even when the output names a failed file", () => {
    const r = run([1, 0], [], [" FAIL  src/a.test.ts > x"]);
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("ARGS: --");
    expect(r.stdout).toContain("retrying the whole command.");
  });

  it("prints help and rejects a missing command", () => {
    expect(spawnSync("bash", [script, "--help"], { encoding: "utf8" }).stdout).toContain("Usage:");
    expect(spawnSync("bash", [script], { encoding: "utf8" }).status).toBe(2);
  });
});
