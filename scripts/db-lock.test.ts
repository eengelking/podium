// scripts/db-lock.sh (#1284): the machine's database lock. Every case runs with its own TMPDIR, so it never touches the real lock
// of the person running the tests, and leaves no lock folder behind.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const LOCK_SH = join(REPO, "scripts", "db-lock.sh");
const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "db-lock-test-")));
  made.push(d);
  return d;
}
/** Single-quotes a string for bash. */
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const uid = String(process.getuid?.() ?? 0);
const lockDir = (t: string) => join(t, `podium-db-lock-${uid}`);
/** A clean environment: the suite may itself run under CI or hold the real lock. */
const env = (t: string, extra: Record<string, string> = {}) => ({
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  TMPDIR: t,
  PODIUM_DB_LOCK_POLL_S: "0.1",
  ...extra,
});
/** A bash script that sources the lock, takes it, then runs `body`. */
const script = (body: string, name = "job") => `source ${JSON.stringify(LOCK_SH)}\ndb_lock_acquire ${name}\n${body}\n`;
const sh = (t: string, body: string, extra: Record<string, string> = {}, name = "job") =>
  spawnSync("bash", ["-c", script(body, name)], { encoding: "utf8", env: env(t, extra), timeout: 20000 });

const running: ChildProcess[] = [];
afterEach(() => running.splice(0).forEach((c) => c.kill("SIGKILL"))); // only a failed case leaves one running
/** Starts a bash script and collects its output, for the cases where two scripts run at once. */
function start(t: string, body: string, extra: Record<string, string> = {}) {
  const child = spawn("bash", ["-c", body], { env: env(t, extra) });
  running.push(child);
  const run = { out: "", err: "", code: new Promise<number | null>((res) => child.on("close", res)) };
  child.stdout.on("data", (d) => (run.out += d));
  child.stderr.on("data", (d) => (run.err += d));
  return run;
}
/** For a hung script, not a slow one. Under vitest's 30 s limit, so a failure says what was awaited. */
const AWAIT = { timeout: 20_000, interval: 50 };
/** Takes the lock and keeps it until `letGo`, not for a set time, so a caller that is slow to start still finds it held (#1741). */
async function holdLock(t: string) {
  const run = start(t, script(`touch "$TMPDIR/first-in"; until test -e "$TMPDIR/go"; do sleep 0.05; done; touch "$TMPDIR/first-out"`, "first"));
  await vi.waitFor(() => expect(existsSync(join(t, "first-in"))).toBe(true), AWAIT);
  return { pid: readFileSync(join(lockDir(t), "pid"), "utf8").trim(), code: run.code, letGo: () => writeFileSync(join(t, "go"), "") };
}

describe("db-lock.sh", () => {
  it("prints its help, and refuses to run a command", () => {
    const r = spawnSync("bash", [LOCK_SH, "--help"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    for (const word of ["PODIUM_DB_LOCK_HELD", "PODIUM_DB_LOCK=off", "PODIUM_DB_LOCK_TIMEOUT_S", "db_lock_acquire", "CI"]) expect(r.stdout).toContain(word);
    expect(spawnSync("bash", [LOCK_SH, "-h"], { encoding: "utf8" }).status).toBe(0);
    expect(spawnSync("bash", [LOCK_SH, "ls"], { encoding: "utf8" }).status).toBe(2);
  });

  it("acquires with its pid inside, exports the holder, and releases on exit", () => {
    const t = tmp();
    const r = sh(t, `echo "pid=$$ held=$PODIUM_DB_LOCK_HELD file=$(cat "$TMPDIR/podium-db-lock-$(id -u)/pid")"`);
    expect(r.status).toBe(0);
    const m = /pid=(\d+) held=(\d+) file=(\d+)/.exec(r.stdout);
    expect(m && m[1] === m[2] && m[2] === m[3]).toBe(true);
    expect(existsSync(lockDir(t))).toBe(false);
  });

  it("releases when the script is killed by TERM", () => {
    const t = tmp();
    const child = spawn("bash", ["-c", script("sleep 3 & wait")], { env: env(t) });
    const until = Date.now() + 10000;
    while (!existsSync(join(lockDir(t), "pid")) && Date.now() < until) spawnSync("sleep", ["0.1"]);
    expect(existsSync(lockDir(t))).toBe(true);
    child.kill("SIGTERM");
    const end = Date.now() + 10000;
    while (existsSync(lockDir(t)) && Date.now() < end) spawnSync("sleep", ["0.1"]);
    expect(existsSync(lockDir(t))).toBe(false);
  });

  it("makes a second caller wait, tells it who holds the lock, and lets it go once the first is done", async () => {
    const t = tmp();
    const first = await holdLock(t);
    const started = Date.now();
    // Its `sleep` writes a line to stderr, which shows that the message comes before the first pause and not some polls later.
    const second = start(t, `sleep() { echo polled >&2; command sleep "$@"; }\n${script(`test -e "$TMPDIR/first-out" && echo second-after-first`, "second")}`);
    await vi.waitFor(() => expect(second.err).toContain("polled"), AWAIT);
    const m = /^db-lock: waiting for the database test lock \(held by pid (\d+), waited (\d+)s\) for second\npolled\n/.exec(second.err);
    expect(m?.[1], second.err).toBe(first.pid);
    // Not always 0: the script subtracts whole seconds of the clock, so a slow start, or a second that ticks over, makes it 1 or more (#1741).
    expect(Number(m?.[2])).toBeLessThanOrEqual(Math.ceil((Date.now() - started) / 1000));
    expect(second.out).toBe("");
    first.letGo();
    expect(await second.code).toBe(0);
    expect(second.out).toContain("second-after-first");
    expect(await first.code).toBe(0);
    expect(existsSync(lockDir(t))).toBe(false);
  });

  it("takes the lock over from a dead holder", () => {
    const t = tmp();
    const dead = spawnSync("bash", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
    spawnSync("mkdir", [lockDir(t)]);
    writeFileSync(join(lockDir(t), "pid"), dead + "\n");
    const r = sh(t, "echo got");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("got");
    expect(r.stderr).toContain(`the holder (pid ${dead}) is gone, taking the lock over`);
    expect(existsSync(lockDir(t))).toBe(false);
  });

  it("does not wait for itself: a child of the holder goes straight in, and the holder keeps the lock", () => {
    const t = tmp();
    const child = q(script(`echo "child in, held=$PODIUM_DB_LOCK_HELD"`, "child"));
    const r = sh(t, `bash -c ${child}\necho "parent still holds: $(test -d "$TMPDIR/podium-db-lock-$(id -u)" && echo yes)"`);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/child in, held=\d+/);
    expect(r.stdout).toContain("parent still holds: yes");
    expect(r.stderr).not.toContain("waiting");
    expect(existsSync(lockDir(t))).toBe(false);
  });

  it("does not trust a stale PODIUM_DB_LOCK_HELD: a script that inherited it from a dead holder still waits for the real lock", async () => {
    const t = tmp();
    const holder = await holdLock(t);
    const r = start(t, script("echo got"), { PODIUM_DB_LOCK_HELD: "99999999" });
    await vi.waitFor(() => expect(r.err).toContain("waiting for the database test lock"), AWAIT);
    expect(r.out).toBe("");
    holder.letGo();
    expect(await r.code).toBe(0);
    expect(r.out).toContain("got");
  });

  it("is a no-op under CI or PODIUM_DB_LOCK=off, and says why once", () => {
    const t = tmp();
    spawnSync("mkdir", [lockDir(t)]);
    writeFileSync(join(lockDir(t), "pid"), `${process.pid}\n`); // held by a live process: a real caller would wait
    for (const [extra, why] of [[{ CI: "true" }, "CI is set"], [{ PODIUM_DB_LOCK: "off" }, "PODIUM_DB_LOCK=off"]] as const) {
      const r = sh(t, `bash -c ${q(script("echo inner"))}\necho done`, extra);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("done");
      expect(r.stderr.split(why).length - 1).toBe(1);
    }
    expect(readFileSync(join(lockDir(t), "pid"), "utf8").trim()).toBe(String(process.pid)); // untouched
  });

  it("gives up with exit 3 after PODIUM_DB_LOCK_TIMEOUT_S", () => {
    const t = tmp();
    spawnSync("mkdir", [lockDir(t)]);
    writeFileSync(join(lockDir(t), "pid"), `${process.pid}\n`);
    const r = sh(t, "echo should-not-run", { PODIUM_DB_LOCK_TIMEOUT_S: "1" });
    expect(r.status).toBe(3);
    expect(r.stdout).not.toContain("should-not-run");
    expect(r.stderr).toContain("gave up after");
    expect(r.stderr).toContain(`pid ${process.pid}`);
  });
});
