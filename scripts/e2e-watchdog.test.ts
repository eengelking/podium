// A run that hangs ends with a message that names its spec and test (#1461): twice a shard printed nothing for 31 and 35 minutes, with every process idle, until a person stopped it.
// The watchdog is outside the browser, because a page that does not run cannot end its own test, and it counts the time itself, so a Mac that slept or a clock that was set is not a hang.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, vi } from "vitest";
import { HANG_S, MAX_STEP_MS, Silence, hangMessage, main, readAt } from "./e2e-watchdog.mjs";

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const ROOT = join(SCRIPTS, "..");
const text = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const made: string[] = [];
const tmp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "podium-e2e-watchdog-test."));
  made.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

describe("Silence", () => {
  /** Ticks once a second for `s` seconds and says whether any tick called it a hang. */
  const pass = (q: Silence, t: { at: number }, s: number): boolean => {
    let hung = false;
    for (let i = 0; i < s; i++) hung = q.tick((t.at += 1000)) || hung;
    return hung;
  };

  it("is a hang only when nothing was printed for the whole limit", () => {
    const t = { at: 0 };
    const q = new Silence(360_000, 0);
    expect(pass(q, t, 359)).toBe(false);
    q.output("    ✓ sorts by Cost (301ms)");
    expect(pass(q, t, 359)).toBe(false);
    expect(pass(q, t, 1)).toBe(true);
  });

  it("does not take a sleeping machine, a suspended process or a clock set forward for a hang", () => {
    const t = { at: 0 };
    const q = new Silence(360_000, 0);
    pass(q, t, 30);
    t.at += 8 * 3600_000;
    expect(q.tick(t.at)).toBe(false);
    expect(q.silentMs).toBe(30_000 + MAX_STEP_MS);
    // And one set back takes nothing away.
    t.at -= 3600_000;
    expect(q.tick(t.at)).toBe(false);
    expect(q.silentMs).toBe(30_000 + MAX_STEP_MS);
  });

  it("keeps the longest silence of the run and the line that ended it", () => {
    const t = { at: 0 };
    const q = new Silence(360_000, 0);
    pass(q, t, 31);
    q.output("\n    ✓ waits for three notices (31079ms)\n");
    pass(q, t, 4);
    q.output("    ✓ quick (12ms)");
    expect(q.longestMs).toBe(31_000);
    expect(q.longestBefore).toBe("✓ waits for three notices (31079ms)");
  });
});

describe("the message of a hang", () => {
  const at = (body?: string): ReturnType<typeof readAt> => {
    const file = join(tmp(), "at.json");
    if (body !== undefined) writeFileSync(file, body);
    return readAt(file);
  };
  const msg = (body?: string) => hangMessage({ silentMs: 360_000, at: at(body), lastLine: "✓ sorts by Model (210ms)" });

  it("names the spec and the last test that started, how long nothing was printed, and the last line", () => {
    const m = msg('{"spec":"cypress/e2e/wall/toolbar.cy.js","test":"wall: toolbar > sorts by Newest"}');
    expect(m).toContain("nothing was printed for 360 s");
    expect(m).toContain("cypress/e2e/wall/toolbar.cy.js");
    expect(m).toContain('"wall: toolbar > sorts by Newest"');
    expect(m).toContain("✓ sorts by Model (210ms)");
  });

  it("says when no test of the spec had started, when the spec had ended, and when no spec had started", () => {
    expect(msg('{"spec":"cypress/e2e/a.cy.js"}')).toMatch(/cypress\/e2e\/a\.cy\.js, before its first test/);
    expect(msg('{"spec":"cypress/e2e/a.cy.js","ended":true}')).toMatch(/after cypress\/e2e\/a\.cy\.js had ended/);
    for (const body of [undefined, "", "{ half", "null"]) expect(msg(body)).toMatch(/before the first spec/);
  });
});

describe("node scripts/e2e-watchdog.mjs", () => {
  /** Runs `main` and keeps what it prints. */
  const capture = async (argv: string[], env: NodeJS.ProcessEnv) => {
    const printed = { stdout: "", stderr: "" };
    const spies = (["stdout", "stderr"] as const).map((to) => vi.spyOn(process[to], "write").mockImplementation((chunk) => { printed[to] += String(chunk); return true; }));
    try {
      return { status: await main(argv, { ...process.env, ...env }), ...printed };
    } finally {
      for (const s of spies) s.mockRestore();
    }
  };
  /** The watchdog on a shell command, with a fake engine that logs its calls and ends the command when it is told to kill the container. */
  const run = async (sh: string, limitS: number) => {
    const dir = tmp();
    const engine = join(dir, "podman");
    writeFileSync(engine, `#!/bin/sh\necho "$*" >>"${dir}/calls"\n[ "$1" = kill ] && kill -9 "$(cat "${dir}/pid")"\nexit 0\n`);
    chmodSync(engine, 0o755);
    writeFileSync(join(dir, "calls"), "");
    writeFileSync(join(dir, "at.json"), '{"spec":"cypress/e2e/a.cy.js","test":"a > b"}');
    const r = await capture(["--engine", engine, "--container", "podium-e2e-1-cy", "--at", join(dir, "at.json"), "--log", join(dir, "log"), "--out", join(dir, "out"), "--", "sh", "-c", `echo $$ >"${dir}/pid"; ${sh}`], { E2E_HANG_S: String(limitS) });
    return { ...r, calls: readFileSync(join(dir, "calls"), "utf8"), log: readFileSync(join(dir, "log"), "utf8"), dir };
  };

  it("passes a healthy command's output, log and exit code through, and never calls the engine", async () => {
    const r = await run("echo one; sleep 1; echo two; exit 3", 30);
    expect(r.status).toBe(3);
    expect(r.log).toBe("one\ntwo\n");
    expect(r.stdout).toContain("one\ntwo\n");
    expect(r.stdout).toMatch(/longest time with nothing printed: \d+ s of the 30 s that count as a hang/);
    expect(r.calls).toBe("");
  });

  it("stops the one container it was given, says where the run hung and returns 124", async () => {
    const r = await run("echo one; exec sleep 50", 2);
    expect(r.status).toBe(124);
    expect(r.stderr).toMatch(/FAIL {2}the run hung: nothing was printed for 2 s/);
    expect(r.stderr).toContain('cypress/e2e/a.cy.js, test "a > b"');
    expect(r.log).toBe("one\n");
    // Every call names this container, and only `kill` changes anything: nothing is removed and no other container is touched.
    const calls = r.calls.trim().split("\n");
    for (const c of calls) expect(c).toMatch(/^(exec|kill) podium-e2e-1-cy\b/);
    expect(calls.at(-1)).toBe("kill podium-e2e-1-cy");
    expect(readdirSync(join(r.dir, "out"))).toEqual(["hang.txt"]);
  });

  it("returns 127 when the engine cannot be started, and 128 and the signal when it was killed", async () => {
    const dir = tmp();
    const options = ["--engine", "x", "--container", "x", "--at", "x", "--log", join(dir, "log"), "--out", dir, "--"];
    const missing = await capture([...options, join(dir, "no-such-engine")], {});
    expect(missing.status).toBe(127);
    expect(missing.stderr).toContain("could not be started");
    expect((await capture([...options, "sh", "-c", "kill -9 $$"], {})).status).toBe(137);
  });

  it("refuses a limit that is not a whole number of seconds and a missing option, and prints its help", async () => {
    const options = ["--engine", "x", "--container", "x", "--at", "x", "--log", "x", "--out", "x"];
    for (const bad of ["0", "soon", "-1"]) {
      const r = await capture([...options, "--", "true"], { E2E_HANG_S: bad });
      expect(r.status, bad).toBe(2);
      expect(r.stderr).toContain("E2E_HANG_S");
    }
    expect(await capture(options, {})).toMatchObject({ status: 2, stderr: expect.stringContaining("a command is needed") });
    expect(await capture(["--", "true"], {})).toMatchObject({ status: 2, stderr: expect.stringContaining("--engine is needed") });
    expect(await capture(["--help"], {})).toMatchObject({ status: 0, stdout: expect.stringContaining("Usage: node scripts/e2e-watchdog.mjs") });
  });
});

// The whole script on a fake engine: the Cypress container prints a line and then nothing, as it did twice.
describe("scripts/e2e-up.sh on a run that hangs", () => {
  it("exits 2 with the spec and test, stops only its own Cypress container, and still tears down and saves the server's log", () => {
    const dir = tmp();
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const version = (JSON.parse(text("package.json")) as { version: string }).version;
    // `run --rm` is the Cypress container: it writes where it is as the specs do, and then hangs. `exec` answers the health poll with the version.
    writeFileSync(join(bin, "podman"), `#!/bin/bash
echo "$*" >>"${dir}/calls"
case "$1 $2" in
  "run --rm")
    echo $$ >"${dir}/pid"
    for a in "$@"; do case "$a" in *:/ctl) echo '{"spec":"cypress/e2e/wall/toolbar.cy.js","test":"wall: toolbar > sorts by Newest"}' >"\${a%:/ctl}/at.json" ;; esac; done
    echo "    ✓ sorts by Model"
    exec sleep 100 ;;
  "kill "*) kill -9 "$(cat "${dir}/pid")" ;;
  "exec "*) printf %s "${version}" ;;
  "logs "*) echo "the server's log" ;;
  "inspect "*) echo true ;;
esac
exit 0
`);
    chmodSync(join(bin, "podman"), 0o755);
    const out = join(dir, "out");
    const r = spawnSync("bash", [join(SCRIPTS, "e2e-up.sh"), "run", "--no-build", "--engine", "podman", "--out", out], {
      encoding: "utf8", timeout: 60_000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, E2E_HANG_S: "2", E2E_DB: "sqlite", E2E_KEEP: "0", TMPDIR: dir, GITHUB_ACTIONS: "" },
    });
    expect(r.stderr).toMatch(/FAIL {2}the run hung: nothing was printed for 2 s.*cypress\/e2e\/wall\/toolbar\.cy\.js, test "wall: toolbar > sorts by Newest"/);
    expect(r.status).toBe(2);
    const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
    const kills = calls.filter((c) => c.startsWith("kill "));
    expect(kills).toHaveLength(1);
    expect(kills[0]).toMatch(/^kill podium-e2e-.*-cy$/);
    expect(readFileSync(join(out, "server.log"), "utf8")).toContain("the server's log");
    expect(readFileSync(join(out, "hang.txt"), "utf8")).toContain("sorts by Newest");
    expect(r.stdout).toMatch(/removed every container, network and volume of run/);
  }, 70_000);
});

describe("the limits of a hang", () => {
  const config = text("e2e/cypress.config.cjs");
  const testTimeout = Number(/testTimeout: ([\d_]+)/.exec(config)?.[1].replaceAll("_", ""));

  it("leave 5 times the longest silence of a healthy run, and let Cypress's own limit on a test end it first", () => {
    // Cypress waits 60 s for a browser to connect and then says it tries again: the longest silence seen. The longest test takes 31 s.
    expect(HANG_S).toBeGreaterThanOrEqual(5 * 60);
    expect(testTimeout).toBeGreaterThanOrEqual(5 * 31_000);
    expect(testTimeout).toBeGreaterThan(130_000); // cy.resetServer's own limit, which names what did not answer
    expect(HANG_S * 1000).toBeGreaterThanOrEqual(testTimeout + 60_000);
  });

  it("never follow the wall clock", () => {
    expect(text("scripts/e2e-watchdog.mjs")).not.toMatch(/Date\.now|new Date/);
  });

  it("know where the run is: every spec and test says so as it starts", () => {
    expect(text("e2e/support/tasks.cjs")).toMatch(/on\('before:spec'/);
    expect(text("e2e/support/tasks.cjs")).toMatch(/'test:started'/);
    expect(text("e2e/support/e2e.js")).toMatch(/cy\.task\('test:started', Cypress\.currentTest\.titlePath/);
  });
});
