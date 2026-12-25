// The E2E workflow's "Run the suite" step (DECISIONS 93). A run that is not a pull request carries on past a failing database group, names every
// failing database and spec, and runs one failing spec again alone: if it passes alone the run stays green with a warning, and in every other
// case (two failing specs, a failing shard with no spec named, a spec that fails alone) it fails. A pull request stays fail-fast. This runs the
// step's own text from e2e.yml in a scratch folder, with scripts/e2e-all.sh, the host sampler and the spec list stood in for, so no container runs.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The `run: |` text of the named step of a workflow, dedented. */
function stepScript(file: string, name: string): string {
  const lines = readFileSync(join(REPO, ".github", "workflows", file), "utf8").split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|$/.test(l));
  expect(at, `${file} has no step named ${name}`).toBeGreaterThan(-1);
  const indent = (lines[run + 1].match(/^ */) ?? [""])[0].length;
  const out: string[] = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== "" && (l.match(/^ */) ?? [""])[0].length < indent) break;
    out.push(l.slice(indent));
  }
  return out.join("\n");
}

// The stand-in for scripts/e2e-all.sh. FAILING is "<database>.<shard>:<spec>,..." (a spec's row is printed as Cypress prints it, with a ✖), BROKEN
// is "<database>.<shard>" for a shard that fails and names no spec, HUNG for one that scripts/e2e-watchdog.mjs stopped (#1461), and RERUN is pass or fail for the run of one spec alone.
const FAKE_E2E_ALL = `#!/usr/bin/env bash
out=""; dbs=""; spec=""
while (($#)); do case "$1" in --out) out="$2"; shift 2;; --databases) dbs="$2"; shift 2;; --spec) spec="$2"; shift 2;; *) shift;; esac; done
mkdir -p "$out"
if [ -n "$spec" ]; then
  echo "rerun $spec on $dbs" >> "$CALLS"
  if [ "$RERUN" = pass ]; then echo "E2E RESULT: PASS $dbs=PASS"; exit 0; fi
  echo "E2E RESULT: FAIL $dbs=FAIL(1)"; exit 1
fi
echo "run $dbs" >> "$CALLS"
res=""; code=0
for db in $dbs; do
  for k in 1 2; do
    name="$db.$k"; : > "$out/$name.log"
    for f in \${FAILING//,/ }; do
      if [ "\${f%%:*}" = "$name" ]; then echo "token $E2E_SECRET"; echo "│ ✖  \${f#*:}   00:12   5   4   1   -   - │"; fi >> "$out/$name.log"
    done
    n=$(grep -c '│ ✖' "$out/$name.log" || true)
    if [ "$n" -gt 0 ]; then echo "  ✖  $n of 3 failed (33%)   00:12   5   4   1   -   -" >> "$out/$name.log"; fi
    if [ "\${HUNG:-}" = "$name" ]; then
      echo 'e2e: FAIL  the run hung: nothing was printed for 360 s. It stopped in cypress/e2e/admin/a.cy.js, test "a > b" (the last one that started).' > "$out/$name.log"
      res+=" $name=FAIL(2)"; code=2; continue
    fi
    if [ -s "$out/$name.log" ] || [[ ",\${BROKEN:-}," == *",$name,"* ]]; then res+=" $name=FAIL(1)"; code=1; else res+=" $name=PASS"; fi
  done
done
if ((code)); then echo "E2E RESULT: FAIL$res"; else echo "E2E RESULT: PASS$res"; fi
exit "$code"
`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "e2e-gate-"));
  const work = join(dir, "work");
  mkdirSync(join(work, "scripts"), { recursive: true });
  writeFileSync(join(work, "scripts", "e2e-all.sh"), FAKE_E2E_ALL);
  writeFileSync(join(work, "scripts", "e2e-host-sample.sh"), "#!/usr/bin/env bash\nexit 0\n");
  // The spec counts of the logs given, in order, from COUNTS ("2,1": the first log ran 2 specs, the second 1); the three specs on disk are the list above.
  writeFileSync(
    join(work, "scripts", "e2e-shards.mjs"),
    `const a = process.argv.slice(2);
if (a[0] === "--counts") {
  const c = (process.env.COUNTS ?? "2,1").split(",");
  a.slice(1).forEach((_, i) => console.log("specs=" + (c[i] ?? 0) + " tests=5 passing=4 failing=1"));
} else console.log(["cypress/e2e/admin/a.cy.js", "cypress/e2e/admin/b.cy.js", "cypress/e2e/chat/c.cy.js"].join("\\n"));
`,
  );
  writeFileSync(join(work, "scripts", "db-adapters.mjs"), 'console.log("sqlite postgres mariadb");\n');
  writeFileSync(join(dir, "step.sh"), stepScript("e2e.yml", "Run the suite"));
  mkdirSync(join(dir, "tmp"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(env: Record<string, string>) {
  chmodSync(join(dir, "work", "scripts", "e2e-all.sh"), 0o755);
  const r = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    cwd: join(dir, "work"),
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      EVENT: "workflow_dispatch",
      PR_DBS: "",
      DATABASES: "sqlite postgres mariadb",
      SHARDS: "2",
      AT_ONCE: "2",
      PR_SHARDS: "2",
      REPEAT: "1",
      E2E_CPUS: "2",
      RUNNER_TEMP: join(dir, "tmp"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"),
      CALLS: join(dir, "calls"),
      RERUN: "pass",
      E2E_SECRET: "s3cretvalue0123",
      ...env,
    },
  });
  const read = (f: string) => {
    try {
      return readFileSync(join(dir, f), "utf8");
    } catch {
      return "";
    }
  };
  return {
    status: r.status,
    out: r.stdout + r.stderr,
    calls: read("calls"),
    summary: read("summary.md"),
    marker: read("tmp/e2e-flaky/flaky-spec.txt"),
  };
}

describe("e2e.yml's Run the suite step (DECISIONS 93)", () => {
  it("passes when every database passes", () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(r.calls).not.toContain("rerun");
  });

  it("runs one failing spec again alone on its database and stays green with a warning when it passes alone", () => {
    const r = run({ FAILING: "postgres.1:admin/a.cy.js" });
    expect(r.status, r.out).toBe(0);
    expect(r.calls).toContain("rerun cypress/e2e/admin/a.cy.js on postgres");
    expect(r.out).toContain("::warning::flaky spec cypress/e2e/admin/a.cy.js on postgres");
    expect(r.summary).toContain("`cypress/e2e/admin/a.cy.js` on `postgres`");
    expect(r.summary).toContain("flaky-test");
    // The marker an agent finds as the artifact e2e-flaky-spec: spec, database, the log's tail, and no secret.
    expect(r.marker).toContain("spec: cypress/e2e/admin/a.cy.js");
    expect(r.marker).toContain("database: postgres");
    expect(r.marker).toContain("✖");
    expect(r.marker).not.toContain("s3cretvalue0123");
    expect(r.marker).toContain("token ***");
  });

  it("writes no marker on a clean pass or on a hard failure", () => {
    expect(run({}).marker).toBe("");
    expect(run({ FAILING: "postgres.1:admin/a.cy.js", RERUN: "fail" }).marker).toBe("");
    expect(run({ FAILING: "postgres.1:admin/a.cy.js,mariadb.2:chat/c.cy.js" }).marker).toBe("");
    expect(run({ BROKEN: "postgres.2" }).marker).toBe("");
  });

  it("refuses a flaky pass when the failed database's shards did not run every spec file on disk", () => {
    const r = run({ FAILING: "postgres.1:admin/a.cy.js", COUNTS: "1,1" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain("ran 2 of 3 spec files");
    expect(r.marker).toBe("");
  });

  it("refuses a flaky pass when a shard log has no Cypress summary to count", () => {
    const r = run({ FAILING: "postgres.1:admin/a.cy.js", COUNTS: "x" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
  });

  it("fails when a failing spec has a wrapped name that is not read, even if the one spec that was read passes alone", () => {
    // Cypress wraps a long name onto a second row, so "admin/long-name.cy" is cut before its extension and names no spec file; a.cy.js is read.
    // The totals row says 2 failed, the log names 1: the run must not rerun a.cy.js and call the run green.
    const r = run({ FAILING: "postgres.1:admin/a.cy.js,postgres.1:admin/long-name.cy", RERUN: "pass" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain("Cypress counts 2 failing spec(s) and the log names 1");
    expect(r.marker).toBe("");
  });

  it("fails when the databases input holds nothing", () => {
    const r = run({ DATABASES: "  " });
    expect(r.status).toBe(1);
    expect(r.out).toContain("no database to run on");
    expect(r.calls).toBe("");
  });

  it("fails when the one spec fails alone too, and names it", () => {
    const r = run({ FAILING: "postgres.1:admin/a.cy.js", RERUN: "fail" });
    expect(r.status).toBe(1);
    expect(r.out).toContain("failing spec on postgres: admin/a.cy.js");
    expect(r.out).toContain("the suite failed on postgres");
    expect(r.summary).toContain("`admin/a.cy.js` on `postgres`");
  });

  it("fails on two failing specs, runs none again, and names every failing database and spec", () => {
    const r = run({ FAILING: "postgres.1:admin/a.cy.js,mariadb.2:chat/c.cy.js" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain("the suite failed on postgres");
    expect(r.out).toContain("the suite failed on mariadb");
    expect(r.out).not.toContain("the suite failed on sqlite");
    expect(r.out).not.toContain("no passing run of the suite on sqlite");
  });

  it("fails on a failing shard that names no spec, and never reruns it", () => {
    const r = run({ BROKEN: "postgres.2" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain("its log names no failing spec");
  });

  it("fails on a shard that hung, says which spec and test it hung in, and never reruns it (#1461)", () => {
    const r = run({ HUNG: "postgres.1" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain('::error::postgres.1=FAIL(2) is not a failing spec: the run hung: nothing was printed for 360 s. It stopped in cypress/e2e/admin/a.cy.js, test "a > b"');
    expect(r.out).toContain("the suite failed on postgres");
  });

  it("goes on to the next database group after a failure, so one run names every failing database", () => {
    // sqlite and postgres are one group, mariadb the next.
    const r = run({ FAILING: "postgres.1:admin/a.cy.js,mariadb.1:admin/b.cy.js" });
    expect(r.calls).toContain("run mariadb");
    expect(r.out).toContain("the suite failed on mariadb");
  });

  it("stops at the first failing group on a pull request, and blames the database that failed, not sqlite", () => {
    const r = run({ EVENT: "pull_request", FAILING: "postgres.1:admin/a.cy.js" });
    expect(r.status).toBe(1);
    expect(r.calls).not.toContain("run mariadb");
    expect(r.calls).not.toContain("rerun");
    expect(r.out).toContain("the suite failed on postgres");
    expect(r.out).not.toContain("no passing run of the suite on sqlite");
  });

  it("runs only the databases and shards a PR into development is given", () => {
    const r = run({ EVENT: "pull_request", PR_DBS: "sqlite", PR_SHARDS: "4", SHARDS: "2" });
    expect(r.status).toBe(0);
    expect(r.calls.trim()).toBe("run sqlite");
    expect(r.out).toContain("sqlite: run 1 of 1, 4 shard(s)");
  });
});
