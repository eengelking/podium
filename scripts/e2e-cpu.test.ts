// The CPU limit of an end-to-end run's containers (#1656). E2E_CPUS limits the database, server and Cypress containers of scripts/e2e-up.sh, and the run says at its end
// what limit the Cypress container was really under and how often it was held back, read from the container's own cgroup, because an engine that cannot limit CPU may
// ignore --cpus. The real script runs against a fake engine that records its arguments, so nothing starts a container.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

// The fake engine: it logs each call, answers the health poll with the version, and for the Cypress container writes the counters in $FAKE_CPU to the mounted
// control folder, as the container does while it runs.
const FAKE_ENGINE = `#!/usr/bin/env bash
echo "$*" | tr '\\n' ' ' >> "$FAKE_CALLS"; echo >> "$FAKE_CALLS"
case "$1" in
  exec) case "$*" in *api/fleet/health*) printf '%s' "$FAKE_VERSION" ;; esac ;;
  run)
    case "$*" in *--rm*)
      for a in "$@"; do case "$a" in *:/ctl) [ -n "$FAKE_CPU" ] && printf '%s\\n' "$FAKE_CPU" > "\${a%:/ctl}/cpu" ;; esac; done
      echo "  (Run Finished)" ;;
    esac ;;
esac
exit 0
`;

/** Runs e2e-up.sh on SQLite with the fake engine; `cpu` is what the Cypress container's cgroup files say. */
function run(env: Record<string, string>, cpu: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "e2e-cpu-")));
  made.push(dir);
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "podman"), FAKE_ENGINE);
  chmodSync(join(dir, "bin", "podman"), 0o755);
  const calls = join(dir, "calls");
  const { E2E_CPUS: _cpus, E2E_MEMORY: _memory, GITHUB_ACTIONS: _actions, ...clean } = process.env;
  const r = spawnSync("bash", [join(REPO, "scripts", "e2e-up.sh"), "run", "--no-build", "--engine", "podman", "--out", join(dir, "out")], {
    encoding: "utf8",
    env: {
      ...clean,
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      TMPDIR: dir,
      E2E_DB: "sqlite",
      FAKE_CALLS: calls,
      FAKE_CPU: cpu,
      FAKE_VERSION: JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version,
      ...env,
    },
  });
  const started = readFileSync(calls, "utf8").split("\n").filter((l) => l.startsWith("run "));
  return { status: r.status, out: r.stdout + r.stderr, started };
}

const COUNTERS = "usage_usec 14200000\nuser_usec 9000000\nsystem_usec 5200000\nnr_periods 240\nnr_throttled 18\nthrottled_usec 800000";

describe("the CPU limit of an end-to-end run (#1656)", () => {
  it("gives the server and the Cypress container the limit, and says what the Cypress container was held to", () => {
    const r = run({ E2E_CPUS: "2" }, `200000 100000\n${COUNTERS}`);
    expect(r.status, r.out).toBe(0);
    expect(r.started).toHaveLength(2);
    for (const l of r.started) expect(l).toContain("--cpus 2 ");
    expect(r.out).toMatch(/^e2e: Cypress container CPU: limit 2 CPUs, used 14\.2 CPU-seconds in \d+s, held back in 18 of 240 periods \(7\.5%\)$/m);
  });

  it("reads a limit that is not a whole number", () => {
    expect(run({ E2E_CPUS: "1.5" }, `150000 100000\n${COUNTERS}`).out).toContain("Cypress container CPU: limit 1.5 CPUs, ");
  });

  it("limits nothing by default, so a local run is not slowed", () => {
    const r = run({}, `max 100000\n${COUNTERS}`);
    expect(r.status, r.out).toBe(0);
    for (const l of r.started) expect(l).not.toContain("--cpus");
    expect(r.out).toMatch(/^e2e: Cypress container CPU: no limit, used 14\.2 CPU-seconds in \d+s$/m);
  });

  it("says so when the engine ignored the limit", () => {
    const r = run({ E2E_CPUS: "2" }, `max 100000\n${COUNTERS}`);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Cypress container CPU: no limit, although E2E_CPUS=2 was asked for, used 14.2 CPU-seconds");
  });

  it("does not fail a run whose counters cannot be read", () => {
    const r = run({ E2E_CPUS: "2" }, "");
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain("Cypress container CPU: not known (no cgroup v2 counters)");
  });

  it("limits every container the script starts, the database's too, and the workflow sets the limit", () => {
    const text = readFileSync(join(REPO, "scripts", "e2e-up.sh"), "utf8");
    const starts = text.split("\n").filter((l) => /^\s*\$E run /.test(l));
    expect(starts).toHaveLength(3);
    for (const l of starts) expect(l, l.trim()).toContain('${LIMITS[@]+"${LIMITS[@]}"}');
    expect(readFileSync(join(REPO, ".github", "workflows", "e2e.yml"), "utf8")).toMatch(/^ +E2E_CPUS: \$\{\{ inputs\.cpus \|\| vars\.E2E_CPUS \|\| 2 \}\}$/m);
  });
});
