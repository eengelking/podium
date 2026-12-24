// scripts/db-adapters.mjs (#823): the one table of the databases the tooling starts in a container. This holds it to the storage registry,
// the workflows and the end-to-end runner, so an adapter added in one place and not the others fails here, and checks the bash it prints.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { contractAdapterFor, testedStorageKinds } from "../server/src/storage/index.js";
import type { ContractAdapter } from "../server/src/storage/contractAdapter.js";
import { DB_ADAPTERS, fill, kindOf, kinds, plan, run, shellOf } from "./db-adapters.mjs";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = (f: string) => readFileSync(join(REPO, ".github", "workflows", f), "utf8");
const servers = DB_ADAPTERS.filter((a) => a.testVar);
/** The tag of an image reference: docker.io/library/mariadb:11.4 -> 11.4. */
const tag = (ref: string) => ref.slice(ref.lastIndexOf(":") + 1);

/** The jobs of a workflow, by name, each with its text (the same split as server/src/storage/adapters.test.ts). */
const jobs = (text: string): Record<string, string> => {
  const parts = text.slice(text.indexOf("\njobs:")).split(/\n {2}([a-z0-9-]+):\n/).slice(1);
  return Object.fromEntries(parts.reduce<[string, string][]>((acc, v, i) => (i % 2 ? acc : [...acc, [v, parts[i + 1] ?? ""]]), []));
};

describe("the database table", () => {
  const registered: ContractAdapter[] = [];
  afterAll(async () => {
    for (const a of registered) await a.dispose();
  });

  it("names each kind once, and gives each one with a test server everything a container needs", () => {
    expect(new Set(DB_ADAPTERS.map((a) => a.kind)).size).toBe(DB_ADAPTERS.length);
    for (const a of servers) {
      expect(a, a.kind).toMatchObject({ port: expect.any(Number), schemes: expect.arrayContaining([a.kind]), test: { image: expect.stringMatching(/:/) } });
      expect(a.ready!.length, a.kind).toBeGreaterThan(0);
      expect(a.test!.url, a.kind).toMatch(new RegExp(`^${a.kind}://\\{user\\}:\\{password\\}@\\{host\\}:\\{port\\}/`));
      expect(a.e2e, a.kind).toMatchObject({ image: expect.stringMatching(/:/), imageVar: expect.stringMatching(/^E2E_\w+_IMAGE$/), url: expect.stringContaining("{password}") });
      expect(a.e2e!.reset.join(" "), a.kind).toMatch(/DROP DATABASE.*\{db\}.*CREATE DATABASE \{db\}/);
      // One tested version per kind: the e2e image is the test image's version, pinned further or in another variant.
      expect(tag(a.e2e!.image), `${a.kind}'s e2e image must be the tested version, ${tag(a.test!.image)}`).toMatch(new RegExp(`^${tag(a.test!.image).replace(/\./g, "\\.")}[.-]`));
    }
  });

  it("has the kinds the storage registry has, with the same test server variables", async () => {
    for (const k of testedStorageKinds()) registered.push(await contractAdapterFor(k));
    const reg = registered.map((a) => ({ kind: a.name, testVar: a.serverVar ?? undefined })).sort((x, y) => x.kind.localeCompare(y.kind));
    const table = DB_ADAPTERS.map((a) => ({ kind: a.kind, testVar: a.testVar })).sort((x, y) => x.kind.localeCompare(y.kind));
    expect(table, "scripts/db-adapters.mjs and server/src/storage/index.ts must list the same kinds and variables").toEqual(reg);
  });

  it("is what the end-to-end workflow runs: every database in its default list, and the list holds every kind", () => {
    const list = /DATABASES: \$\{\{ inputs\.databases \|\| '([^']*)' \}\}/.exec(workflow("e2e.yml"))?.[1]?.split(" ") ?? [];
    expect([...list].sort()).toEqual(kinds("e2e").sort());
  });

  // The runners cannot reach a service container's published port, so the jobs start each database with scripts/ci-in-containers.sh, which reads the
  // image, the variable and the URL from the table: a job names only the kind, and there is no image or variable here to compare.
  const forkSafeRunner = /^\s*runs-on: \$\{\{ github\.event\.pull_request\.head\.repo\.fork && 'ubuntu-latest' \|\| fromJSON\('\["self-hosted","Linux","X64"\]'\) \}\}$/m;

  it("has a CI job for each test server that starts it with scripts/ci-in-containers.sh, on the runners a fork's code stays off, and sets no condition on it", () => {
    const all = jobs(workflow("ci.yml"));
    for (const a of servers) {
      const job = Object.entries(all).find(([, text]) => text.includes(`scripts/ci-in-containers.sh --kinds ${a.kind} --`));
      expect(job, `no job in ci.yml starts ${a.kind} with scripts/ci-in-containers.sh`).toBeTruthy();
      expect(job![1], `${job![0]} must use the fork-safe runs-on`).toMatch(forkSafeRunner);
      expect(job![1], `${job![0]} has no service container: a published port is not reachable from the runners`).not.toMatch(/^\s*services:/m);
      expect(job![1], `${job![0]} must not name a test server URL: the script makes it`).not.toContain(`${a.testVar}:`);
      expect(job![1], `${job![0]} must run one version, not a matrix`).not.toMatch(/matrix/);
      expect(job![1], `${job![0]} must leave out only the kinds that have their own job`).toMatch(new RegExp(`PODIUM_TEST_ONLY: sqlite,${a.kind}\\n`));
    }
  });

  it("gives Sonar's coverage run every test server, so a line no adapter's test reaches is not counted as covered", () => {
    const coverage = jobs(workflow("sonar.yml")).coverage ?? "";
    const started = /scripts\/ci-in-containers\.sh --kinds "([^"]*)" --/.exec(coverage)?.[1]?.split(" ") ?? [];
    expect([...started].sort(), "sonar.yml's coverage job must start every kind that has a test server").toEqual(servers.map((a) => a.kind).sort());
    expect(coverage, "the coverage job must use the fork-safe runs-on").toMatch(forkSafeRunner);
    expect(coverage, "the coverage job has no service container: a published port is not reachable from the runners").not.toMatch(/^\s*services:/m);
    // The one step that limits the run is a push to development's, which runs on SQLite only (the full run is its own step and sets no limit).
    const limited = coverage.split(/\n      - /).filter((s) => /PODIUM_TEST_ONLY/.test(s));
    expect(limited).toHaveLength(1);
    expect(limited[0]).toMatch(/PODIUM_TEST_ONLY: sqlite\n/);
    expect(limited[0]).toMatch(/if: \$\{\{ github\.event_name == 'push' && github\.ref == 'refs\/heads\/development' \}\}/);
  });

  it("gives the Nightly's test job every test server at the tested version, and leaves no adapter out (#1178)", () => {
    const test = jobs(workflow("nightly.yml")).test ?? "";
    for (const a of servers) {
      expect(test, `nightly.yml's test job must set ${a.testVar}`).toContain(`${a.testVar}:`);
      expect(test, `nightly.yml's test job must run ${a.kind} ${tag(a.test!.image)}`).toContain(`image: ${a.kind}:${tag(a.test!.image)}\n`);
    }
    expect(test, "a nightly that leaves an adapter out publishes a snapshot that was not fully tested").not.toMatch(/PODIUM_TEST_ONLY:/);
    expect(test, "the self-hosted runners cannot reach a service container as localhost").toMatch(/^\s*runs-on: ubuntu-latest$/m);
  });

  it("is the list scripts/e2e-up.sh accepts and names in its help", () => {
    const help = spawnSync("bash", [join(REPO, "scripts", "e2e-up.sh"), "--help"], { encoding: "utf8" });
    expect(help.stdout).toContain(`One of: ${kinds("e2e").join(", ")} (default sqlite`);
    for (const a of servers) expect(help.stdout).toContain(a.e2e!.imageVar);
    const bad = spawnSync("bash", [join(REPO, "scripts", "e2e-up.sh"), "--not-an-option"], { encoding: "utf8", env: { ...process.env, E2E_DB: "mysql" } });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain(`E2E_DB must be one of ${kinds("e2e").join(" ")}, not "mysql"`);
  });
});

describe("db-adapters.mjs", () => {
  it("lists the kinds, those with a test server and those the end-to-end runner takes", () => {
    expect(kinds()).toEqual(["sqlite", "postgres", "mariadb"]);
    expect(kinds("server")).toEqual(["postgres", "mariadb"]);
    expect(kinds("e2e")).toEqual(["sqlite", "postgres", "mariadb"]);
    expect(() => kinds("other")).toThrow(/all, server or e2e/);
  });

  it("tells the kind of a PODIUM_DB value", () => {
    expect(kindOf("/data/podium.sqlite")).toBe("sqlite");
    expect(kindOf("sqlite:///x.db")).toBe("sqlite");
    expect(kindOf(undefined)).toBe("sqlite");
    expect(kindOf("postgresql://h/d")).toBe("postgres");
    expect(kindOf("MariaDB://u:p@h:3306/d")).toBe("mariadb");
    expect(kindOf("mysql://h/d")).toBeNull();
  });

  it("fills a template's names and leaves an unknown one", () => {
    expect(fill("{user}@{host}:{port}/{other}", { user: "u", host: "h", port: 1 })).toBe("u@h:1/{other}");
  });

  it("plans a test container with its test image, and an e2e one with its image variable", () => {
    const t = plan("mariadb", "test", { password: "pw", host: "127.0.0.1", port: 4000 });
    expect(t).toMatchObject({ image: "docker.io/library/mariadb:11.4", url: "mariadb://root:pw@127.0.0.1:4000/podium_test", testVar: "PODIUM_TEST_MARIADB" });
    expect(t.env).toContain("MARIADB_ROOT_PASSWORD=pw");
    expect(plan("postgres", "test").image).toBe("docker.io/library/postgres:17");
    expect(plan("mariadb", "test", {}, { image: "x/y:1" }).image).toBe("x/y:1");
    const e = plan("mariadb", "e2e", { password: "pw", user: "podium", db: "podium_e2e", host: "db" }, { env: {} });
    expect(e).toMatchObject({ image: "docker.io/library/mariadb:11.4.13", url: "mariadb://podium:pw@db:3306/podium_e2e" });
    expect(e.reset.join(" ")).not.toContain("pw");
    expect(plan("postgres", "e2e", {}, { env: { E2E_PG_IMAGE: "x/pg:13" } }).image).toBe("x/pg:13");
    expect(() => plan("sqlite", "test")).toThrow(/sqlite has no test container/);
    expect(() => plan("oracle", "test")).toThrow(/unknown database kind "oracle"/);
  });

  it("prints bash that sets the plan, with the password taken from the environment and quoted safely", () => {
    const out: string[] = [];
    expect(run(["shell", "postgres", "e2e", "--set", "user=podium", "--set", "db=podium_e2e", "--set", "host=it's"], (s) => out.push(s), { DB_PASSWORD: "p'w" })).toBe(0);
    const script = `${out.join("\n")}\nprintf '%s\\n' "$DB_URL" "\${DB_ENV[1]}" "\${#DB_RESET[@]}" "$DB_IMAGE"`;
    const r = spawnSync("bash", ["-c", script], { encoding: "utf8" });
    expect(r.stdout.trim().split("\n")).toEqual(["postgres://podium:p'w@it's:5432/podium_e2e", "POSTGRES_PASSWORD=p'w", "12", "docker.io/library/postgres:17-alpine"]);
    expect(shellOf(plan("mariadb", "test"))).toMatch(/^DB_LABEL='MariaDB'$/m);
    // The data folder each image declares a VOLUME, so a script mounts a tmpfs there, or a named, labelled volume where the part has no dataTmpfs, and leaves no anonymous one (#1619, #1621).
    expect(shellOf(plan("mariadb", "test"))).toMatch(/^DB_DATA_DIR='\/var\/lib\/mysql'$/m);
    expect(shellOf(plan("postgres", "e2e"))).toMatch(/^DB_DATA_DIR='\/var\/lib\/postgresql\/data'$/m);
  });

  it("gives every adapter with a test server the data folder to mount as a named volume (#1619)", () => {
    for (const a of servers) expect(a.dataDir, `${a.kind} needs dataDir in scripts/db-adapters.mjs, or its container leaves an anonymous volume`).toMatch(/^\//);
  });

  it("puts a test or e2e container's data folder in memory only where it was measured faster (#1621)", () => {
    const tmpfs = (kind: string, use: "test" | "e2e") => /^DB_DATA_TMPFS='(.*)'$/m.exec(shellOf(plan(kind, use)))?.[1];
    // Every test and e2e container of PostgreSQL and MariaDB uses a tmpfs of a set size (PostgreSQL's e2e one is a win on the CI runner, not on a Mac).
    expect(tmpfs("postgres", "test")).toBe("rw,size=1g");
    expect(tmpfs("mariadb", "test")).toBe("rw,size=1g");
    expect(tmpfs("mariadb", "e2e")).toBe("rw,size=1g");
    expect(tmpfs("postgres", "e2e")).toBe("rw,size=1g");
    for (const a of servers) for (const part of [a.test, a.e2e]) if (part?.dataTmpfs) expect(part.dataTmpfs, `${a.kind} needs a size, or the tmpfs is half the VM's memory`).toMatch(/(^|,)size=\d+[kmg]($|,)/);
  });

  it("answers its commands, and refuses a bad one", () => {
    const out: string[] = [];
    const say = (s: string) => out.push(s);
    expect(run(["kinds", "--server"], say)).toBe(0);
    expect(run(["kind-of", "mariadb://h/d"], say)).toBe(0);
    expect(run(["kind-of", "mysql://h/d"], say)).toBe(1);
    expect(run(["--help"], say)).toBe(0);
    expect(out.slice(0, 2)).toEqual(["postgres mariadb", "mariadb"]);
    expect(out[2]).toContain("Usage: node scripts/db-adapters.mjs kinds");
    expect(() => run(["shell", "mariadb"], say)).toThrow(/test or e2e/);
    expect(() => run(["shell", "mariadb", "test", "--bad"], say)).toThrow(/unknown argument/);
    expect(() => run(["shell", "mariadb", "test", "--floor"], say)).toThrow(/unknown argument "--floor"/);
    expect(() => run(["nope"], say)).toThrow(/unknown command/);
    const cli = spawnSync(process.execPath, [join(REPO, "scripts", "db-adapters.mjs"), "shell", "oracle", "test"], { encoding: "utf8" });
    expect(cli.status).toBe(2);
    expect(cli.stderr).toContain('db-adapters: unknown database kind "oracle"');
  });
});
