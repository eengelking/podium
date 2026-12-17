// scripts/ci-in-containers.sh: the CI jobs' way to run a test command beside throwaway databases on one private network. These tests run it
// with --dry-run, which starts nothing and needs no container engine, and cover what is decided before anything starts: the arguments, the
// names, the URL each database's test variable gets (its network name as host, the container port) and what is passed to the test container.
// The real start, the wait and the removal need an engine and are run by the CI jobs (and by hand, see the script's --help).
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DB_ADAPTERS } from "./db-adapters.mjs";

const script = join(__dirname, "ci-in-containers.sh");
const run = (args: string[], env: Record<string, string> = {}) =>
  spawnSync("bash", [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });

describe("scripts/ci-in-containers.sh", () => {
  it("prints its usage", () => {
    const r = run(["--help"]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: scripts/ci-in-containers.sh");
  });

  it("refuses a missing command, an unknown option, a kind with no test server and an option without its value", () => {
    expect(run(["--dry-run", "--kinds", "postgres"]).status).toBe(2);
    expect(run(["--nope", "--", "true"]).stderr).toContain("unknown option --nope");
    const bad = run(["--dry-run", "--kinds", "sqlite", "--", "true"]);
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("sqlite has no test server");
    expect(run(["--kinds"]).stderr).toContain("--kinds needs a list");
    expect(run(["--dry-run", "--", "true"], { CI_CONTAINER_USER: "nobody" }).stderr).toContain("CI_CONTAINER_USER must be");
  });

  it("runs the test container with its SELinux label disabled on Podman, which the self-hosted runners need to write into the checkout, and not on Docker", () => {
    const podman = run(["--dry-run", "--", "true"], { CONTAINER_ENGINE: "podman" });
    expect(podman.stdout).toMatch(/^runner: .*, with --security-opt label=disable$/m);
    const docker = run(["--dry-run", "--", "true"], { CONTAINER_ENGINE: "docker" });
    expect(docker.stdout).not.toContain("label=disable");
  });

  it("limits the test container to 5 CPUs and vitest to 5 workers unless CI_CPUS says otherwise, and refuses a value that is not a number", () => {
    expect(run(["--dry-run", "--", "true"]).stdout).toContain("cpus: 5 ");
    expect(run(["--dry-run", "--", "true"], { CI_CPUS: "0" }).stdout).toContain("cpus: 0 (0 is no limit)");
    expect(run(["--dry-run", "--", "true"], { CI_CPUS: "all" }).stderr).toContain("CI_CPUS must be a whole number");
  });

  it("--sweep removes the containers and networks that carry the current job's label, so a cancelled job leaves none, and refuses to run with no job", () => {
    // A stand-in engine that records every call and lists one container and one network for the label.
    const dir = mkdtempSync(join(tmpdir(), "ci-sweep-"));
    const log = join(dir, "calls");
    const engine = join(dir, "engine");
    writeFileSync(
      engine,
      `#!/bin/sh\necho "$@" >> ${log}\ncase "$1 $2" in "ps -aq") echo abc123;; "network ls") echo net456;; "inspect -f") echo podium-ci-x-run;; esac\nexit 0\n`,
    );
    chmodSync(engine, 0o755);
    expect(run(["--sweep"], { CONTAINER_ENGINE: engine }).stderr).toContain("--sweep needs GITHUB_RUN_ID");
    const r = run(["--sweep"], { CONTAINER_ENGINE: engine, GITHUB_RUN_ID: "77", GITHUB_RUN_ATTEMPT: "2", GITHUB_JOB: "coverage" });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("removing leftover container podium-ci-x-run");
    const calls = readFileSync(log, "utf8");
    expect(calls).toContain("ps -aq --filter label=dev.podium.ci-job=77-2-coverage");
    expect(calls).toContain("rm -f -v abc123");
    expect(calls).toContain("network ls -q --filter label=dev.podium.ci-job=77-2-coverage");
    expect(calls).toContain("network rm -f net456");
  });

  it("takes what the engine is from CI_RUNTIME when the caller says, whatever the engine's name", () => {
    expect(run(["--dry-run", "--", "true"], { CONTAINER_ENGINE: "docker", CI_RUNTIME: "podman" }).stdout).toContain("with --security-opt label=disable");
    expect(run(["--dry-run", "--", "true"], { CONTAINER_ENGINE: "podman", CI_RUNTIME: "docker" }).stdout).not.toContain("label=disable");
  });

  it("names the network and the containers from the run, attempt and job, and makes the password from the run", () => {
    const r = run(["--dry-run", "--kinds", "postgres", "--", "npm", "test"], { GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2", GITHUB_JOB: "test postgres" });
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^network: podium-ci-123-2-test-postgres-\d+-\d+$/m);
    expect(r.stdout).toMatch(/^runner: podium-ci-123-2-test-postgres-\d+-\d+-run /m);
    // The password (ci + run id + attempt) is in the URL and never printed.
    expect(r.stdout).toContain("postgres://postgres:***@postgres-db:5432/postgres");
    expect(r.stdout).not.toContain("ci1232");
  });

  it("gives each kind its own URL with '<kind>-db' as host (not the bare kind, which can equal the user in the URL) and the container's port, from the table", () => {
    const r = run(["--dry-run", "--kinds", "postgres,mariadb", "--", "true"], { GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "1" });
    expect(r.status).toBe(0);
    for (const a of DB_ADAPTERS.filter((x) => x.testVar)) {
      expect(r.stdout).toContain(`${a.testVar}=${a.kind}://`);
      expect(r.stdout).toContain(`@${a.kind}-db:${a.port}/`);
      expect(r.stdout).toContain(`--network-alias ${a.kind}-db `);
      expect(r.stdout).toContain(a.test!.image);
    }
    expect(r.stdout).not.toMatch(/localhost|127\.0\.0\.1/);
    // The data folder is memory for a kind whose table entry says so, and every object carries the sweep's label.
    expect(r.stdout).toMatch(/--tmpfs \/var\/lib\/postgresql\/data:rw,size=1g/);
    expect(r.stdout).toContain("--label dev.podium.test-db=");
  });

  it("starts no database when no kind is given, and passes CI, the PODIUM_ variables and the --env names to the command", () => {
    const r = run(["--dry-run", "--env", "FOO", "--workdir", "server", "--", "npm", "test", "-w", "server"], { PODIUM_TEST_ONLY: "sqlite,postgres", FOO: "1", OTHER: "2" });
    expect(r.status).toBe(0);
    expect(r.stdout).not.toContain("database:");
    expect(r.stdout).toContain("env: CI=true PODIUM_TEST_ONLY FOO");
    expect(r.stdout).not.toContain("OTHER");
    expect(r.stdout).toMatch(/\(docker\.io\/library\/node:26\) in \S+\/server, mounting /);
    expect(r.stdout).toContain("command: npm test -w server");
  });

  it("takes the node image from --node-image", () => {
    expect(run(["--dry-run", "--node-image", "example/node:1", "--", "true"]).stdout).toContain("(example/node:1)");
  });
});
