// scripts/podman-sweep.mjs (#1619): which labelled containers, volumes, networks and images are safe to remove. The decision is a pure function over what
// `podman ... --format json` printed, so it runs here with no engine, no git and no gh.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { normalize, parseWorktrees, planSweep, removeCommand, run } from "./podman-sweep.mjs";

const L = (issue: string, wt: string, extra: Record<string, string> = {}) => ({ "dev.podium.issue": issue, "dev.podium.branch": `issue/${issue}-x`, "dev.podium.worktree": wt, ...extra });
const live = "/w/issue-10-live";
const gone = "/w/issue-11-gone";
const base = { worktrees: new Set([live, "/repo"]) };
const ctr = (name: string, labels: Record<string, string>, state = "exited") => ({ type: "container", id: `id-${name}`, name, labels, running: state === "running" });
const vol = (name: string, labels: Record<string, string>) => ({ type: "volume", id: name, name, labels, running: false });

const kinds = (p: ReturnType<typeof planSweep>) => ({ remove: p.remove.map((o) => o.name), keep: p.keep.map((o) => o.name), unknown: p.unknown.map((o) => o.name) });

describe("planSweep", () => {
  it("removes an object whose worktree is no longer listed, and keeps one whose worktree is", () => {
    const p = planSweep({ ...base, objects: [ctr("a", L("11", gone)), vol("b", L("11", gone)), ctr("c", L("10", live)), vol("d", L("10", live))] });
    expect(kinds(p)).toEqual({ remove: ["a", "b"], keep: ["c", "d"], unknown: [] });
    expect(p.remove[0].reason).toMatch(/worktree .*gone.* is not in git worktree list/);
  });
  it("keeps a running container, and what shares its run label, even when its worktree is not in this checkout's list", () => {
    const run = { "dev.podium.e2e": "9-9" };
    const p = planSweep({
      ...base,
      objects: [ctr("srv", L("11", gone, run), "running"), vol("data", L("11", gone, run)), vol("other", L("11", gone, { "dev.podium.e2e": "8-8" }))],
    });
    expect(kinds(p)).toEqual({ remove: ["other"], keep: ["srv", "data"], unknown: [] });
    expect(p.keep[0].reason).toMatch(/running/);
    expect(p.keep[1].reason).toMatch(/run that is going/);
  });
  it("keeps an object whose worktree path still exists on disk even though this checkout does not list it (another clone)", () => {
    const p = planSweep({ ...base, exists: (path: string) => path === gone, objects: [ctr("clone", L("11", gone)), ctr("real", L("12", "/w/really-gone"))] });
    expect(kinds(p)).toEqual({ remove: ["real"], keep: ["clone"], unknown: [] });
    expect(p.keep[0].reason).toMatch(/exists on disk/);
  });
  it("reports an object with no dev.podium.* label as unknown and never removes it", () => {
    const p = planSweep({ ...base, objects: [ctr("hand", {}), ctr("other", { "com.acme.x": "1" }), vol("anon", {})] });
    expect(kinds(p)).toEqual({ remove: [], keep: [], unknown: ["hand", "other", "anon"] });
  });
  it("treats an object with only the old run label as unknown, because its owner cannot be proved", () => {
    const p = planSweep({ ...base, objects: [ctr("old", { "dev.podium.e2e": "1-2" }), ctr("olddb", { "dev.podium.test-db": "9" })] });
    expect(kinds(p).unknown).toEqual(["old", "olddb"]);
    expect(p.remove).toEqual([]);
  });
  it("never touches podium or podium-data, labelled or not, even with a gone worktree", () => {
    const p = planSweep({ ...base, objects: [ctr("podium", L("11", gone)), vol("podium-data", L("11", gone))] });
    expect(kinds(p)).toEqual({ remove: [], keep: ["podium", "podium-data"], unknown: [] });
  });
  it("never touches the fixed names of a database podiumctl runs, labelled or not, even with a gone worktree (#1624)", () => {
    const fixed = ["podium-postgres", "podium-postgres-data", "podium-mariadb", "podium-mariadb-data", "podium-net"];
    const p = planSweep({ ...base, objects: fixed.map((n) => (n.endsWith("-data") ? vol(n, L("11", gone)) : ctr(n, L("11", gone)))) });
    expect(kinds(p)).toEqual({ remove: [], keep: fixed, unknown: [] });
    for (const o of p.keep) expect(o.reason).toBe("the maintainer's own Podium");
  });
  it("removes an instance's objects like any other test leftover once its worktree is gone (#1624)", () => {
    const p = planSweep({ ...base, objects: [ctr("podium-t1", L("1624", gone)), vol("podium-t1-data", L("1624", gone)), ctr("podium-t1-postgres", L("1624", gone))] });
    expect(kinds(p)).toEqual({ remove: ["podium-t1", "podium-t1-data", "podium-t1-postgres"], keep: [], unknown: [] });
  });
  it("never touches an object of a worktree that still exists, whatever state its issue is in or what else is running", () => {
    // The old rule removed "done" and "vdone" because issue 10 is closed and nothing was running. A live worktree may be about to start a run.
    const objs = [ctr("done", L("10", live)), vol("vdone", L("10", live)), ctr("open", L("20", live)), ctr("none", L("none", live)), ctr("unk", L("30", live))];
    const p = planSweep({ ...base, objects: objs });
    expect(kinds(p)).toEqual({ remove: [], keep: ["done", "vdone", "open", "none", "unk"], unknown: [] });
    expect(p.keep[0].reason).toMatch(/worktree is still in git worktree list/);
  });
  it("still removes a gone worktree's objects while a run of another worktree is going", () => {
    const p = planSweep({ ...base, objects: [ctr("run", L("20", live), "running"), ctr("done", L("10", live)), ctr("orphan", L("11", gone))] });
    expect(kinds(p)).toEqual({ remove: ["orphan"], keep: ["run", "done"], unknown: [] });
  });
  it("keeps a running container of a live worktree", () => {
    const p = planSweep({ ...base, objects: [ctr("run", L("10", live), "running")] });
    expect(kinds(p).keep).toEqual(["run"]);
  });
  it("needs a worktree label to remove anything: an issue label alone is kept", () => {
    const p = planSweep({ ...base, objects: [ctr("half", { "dev.podium.issue": "11" })] });
    expect(kinds(p)).toEqual({ remove: [], keep: [], unknown: ["half"] });
  });
});

// `e2e-up.sh down` removes the e2e objects of every run on the machine, so no npm script puts it one command away. The sweep above is the way to clear leftovers.
describe("no npm script runs `e2e-up.sh down`", () => {
  it("package.json has no script that calls it, and no e2e:down", () => {
    const scripts = (JSON.parse(readFileSync(resolve(__dirname, "..", "package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
    expect(Object.keys(scripts)).not.toContain("e2e:down");
    expect(Object.values(scripts).filter((c) => /e2e-up\.sh\s+down\b/.test(c))).toEqual([]);
  });
});

describe("removeCommand", () => {
  it("removes by id or name, one object each, and never prunes", () => {
    expect(removeCommand({ type: "container", id: "c1", name: "n" })).toEqual(["rm", "-f", "-v", "c1"]);
    expect(removeCommand({ type: "volume", id: "v", name: "v" })).toEqual(["volume", "rm", "-f", "v"]);
    expect(removeCommand({ type: "network", id: "n1", name: "net" })).toEqual(["network", "rm", "-f", "net"]);
    expect(removeCommand({ type: "image", id: "i1", name: "localhost/x:1" })).toEqual(["rmi", "i1"]);
  });
});

describe("normalize and parseWorktrees", () => {
  it("reads podman's json for each kind", () => {
    expect(normalize("container", [{ Id: "c1", Names: ["n1"], Labels: { a: "b" }, State: "running" }])).toEqual([{ type: "container", id: "c1", name: "n1", labels: { a: "b" }, running: true }]);
    expect(normalize("container", [{ Id: "c2", Names: ["n2"], Labels: null, State: "exited" }])[0]).toMatchObject({ labels: {}, running: false });
    expect(normalize("volume", [{ Name: "v", Labels: { a: "1" } }])).toEqual([{ type: "volume", id: "v", name: "v", labels: { a: "1" }, running: false }]);
    expect(normalize("network", [{ name: "net", id: "n1", labels: { a: "1" } }])[0]).toMatchObject({ name: "net", id: "n1", labels: { a: "1" } });
    expect(normalize("image", [{ Id: "i1", Names: ["localhost/x:1"], Labels: { a: "1" } }, { Id: "i2", Names: null }])).toEqual([
      { type: "image", id: "i1", name: "localhost/x:1", labels: { a: "1" }, running: false },
      { type: "image", id: "i2", name: "i2", labels: {}, running: false },
    ]);
  });
  it("reads the paths of git worktree list --porcelain", () => {
    expect(parseWorktrees("worktree /repo\nHEAD abc\nbranch refs/heads/development\n\nworktree /repo/.claude/worktrees/issue-1-x\nHEAD def\nbranch refs/heads/issue/1-x\n")).toEqual(new Set(["/repo", "/repo/.claude/worktrees/issue-1-x"]));
  });
});

describe("the command", () => {
  const worktrees = "worktree /w/live\n";
  const engineOut: Record<string, unknown> = {
    "ps -a --format json": [{ Id: "c1", Names: ["podium-e2e-11-1-srv"], Labels: L("11", gone), State: "exited" }, { Id: "c2", Names: ["handmade"], Labels: null, State: "exited" }],
    "volume ls --format json": [{ Name: "podium-e2e-11-1-data", Labels: L("11", gone) }],
    "network ls --format json": [],
    "images --format json": [],
  };
  function go(args: string[]) {
    const lines: string[] = [];
    const calls: string[] = [];
    const exec = (cmd: string, a: string[]) => {
      const key = a.join(" ");
      calls.push(`${cmd} ${key}`);
      if (cmd === "git") return { status: 0, stdout: worktrees };
      if (cmd === "gh") return { status: 1, stdout: "" };
      return { status: 0, stdout: JSON.stringify(engineOut[key] ?? []) };
    };
    const code = run(args, { out: (s: string) => void lines.push(s), exec: exec as never, git: "git" });
    return { code, text: lines.join("\n"), calls };
  }
  it("--help describes the dry run", () => {
    expect(go(["--help"]).text).toMatch(/dry run/i);
  });
  it("lists what it would remove and removes nothing by default", () => {
    const r = go([]);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/would remove\s+container\s+podium-e2e-11-1-srv/);
    expect(r.text).toMatch(/unknown\s+container\s+handmade/);
    expect(r.calls.filter((c) => /\brm\b|rmi/.test(c))).toEqual([]);
  });
  it("--remove removes each by id or name and never prunes", () => {
    const r = go(["--remove"]);
    const removals = r.calls.filter((c) => /^podman (rm|rmi|volume rm|network rm)\b/.test(c));
    expect(removals).toEqual(["podman rm -f -v c1", "podman volume rm -f podium-e2e-11-1-data"]);
    expect(r.calls.some((c) => /prune|reset/.test(c))).toBe(false);
  });
  it("rejects an unknown option", () => {
    expect(() => go(["--prune"])).toThrow(/unknown/);
  });
});

describe("the command, edges", () => {
  const liveWt = "/w/live";
  type Over = { ps?: unknown; images?: unknown; inspect?: unknown; raw?: Record<string, string>; ghState?: string; rmFails?: boolean; failKey?: string; wtFails?: boolean; env?: Record<string, string> };
  function go(args: string[], over: Over = {}) {
    const lines: string[] = [];
    const calls: string[] = [];
    const exec = (cmd: string, a: string[]) => {
      const key = a.join(" ");
      calls.push(`${cmd} ${key}`);
      if (cmd === "git") return { status: over.wtFails ? 1 : 0, stdout: `worktree ${liveWt}\n` };
      if (cmd === "gh") return over.ghState ? { status: 0, stdout: `${over.ghState}\n` } : { status: 1, stdout: "" };
      if (/^(rm|rmi|volume rm|network rm)\b/.test(key)) return { status: over.rmFails ? 1 : 0, stdout: "" };
      if (over.failKey === key) return { status: 1, stdout: "" };
      if (over.raw?.[key] !== undefined) return { status: 0, stdout: over.raw[key] };
      if (key === "ps -a --format json") return { status: 0, stdout: JSON.stringify(over.ps ?? []) };
      if (key === "images --format json") return { status: 0, stdout: JSON.stringify(over.images ?? []) };
      if (key.startsWith("image inspect")) return { status: 0, stdout: JSON.stringify(over.inspect ?? []) };
      return { status: 0, stdout: "[]" };
    };
    const code = run(args, { out: (s: string) => void lines.push(s), exec: exec as never, git: "git", env: over.env ?? {} });
    return { code, text: lines.join("\n"), calls };
  }
  const orphan = { Id: "c1", Names: ["podium-e2e-11-1-srv"], Labels: L("11", gone), State: "exited" };

  it("reads an engine that prints one json object per line", () => {
    const lines = [JSON.stringify(orphan), JSON.stringify({ ...orphan, Id: "c2", Names: ["podium-e2e-11-2-srv"] })].join("\n");
    const r = go([], { raw: { "ps -a --format json": lines } });
    expect(r.text).toMatch(/would remove\s+container\s+podium-e2e-11-1-srv/);
    expect(r.text).toMatch(/would remove\s+container\s+podium-e2e-11-2-srv/);
  });
  it("fails, and removes nothing, when git or the engine cannot list", () => {
    expect(() => go([], { wtFails: true })).toThrow(/git worktree list failed/);
    expect(() => go(["--remove"], { failKey: "volume ls --format json" })).toThrow(/volume ls --format json failed/);
  });
  it("reads an image's labels with image inspect when the list has none", () => {
    const r = go([], { images: [{ Id: "i1", Names: ["localhost/podium-e2e:1"] }], inspect: [{ Id: "i1", Labels: L("11", gone) }] });
    expect(r.calls).toContain("podman image inspect --format json i1");
    expect(r.text).toMatch(/would remove\s+image\s+localhost\/podium-e2e:1/);
  });
  it("keeps an object of a live worktree even when its issue is closed, and never asks GitHub", () => {
    const mine = { Id: "c3", Names: ["podium-e2e-12-1-srv"], Labels: L("12", liveWt), State: "exited" };
    const r = go(["--remove"], { ps: [mine], ghState: "CLOSED" });
    expect(r.text).toMatch(/keep\s+container\s+podium-e2e-12-1-srv\s+its worktree is still in git worktree list/);
    expect(r.calls.some((c) => c.startsWith("gh "))).toBe(false);
    expect(r.calls.some((c) => /^podman (rm|rmi|volume rm|network rm)\b/.test(c))).toBe(false);
  });
  it("exits 1 and says which object it could not remove", () => {
    const r = go(["--remove"], { ps: [orphan], rmFails: true });
    expect(r.code).toBe(1);
    expect(r.text).toMatch(/could not remove container podium-e2e-11-1-srv/);
    expect(r.text).toMatch(/removed: 0,/);
  });
  it("uses the engine named by --engine, then by CONTAINER_ENGINE, then podman", () => {
    expect(go(["--engine", "nerdctl"]).calls[1]).toMatch(/^nerdctl ps/);
    expect(go([], { env: { CONTAINER_ENGINE: "docker" } }).calls[1]).toMatch(/^docker ps/);
    expect(go([]).calls[1]).toMatch(/^podman ps/);
  });
  it("writes to stdout when it is given no output function", () => {
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      expect(run(["--help"])).toBe(0);
      expect(write).toHaveBeenCalledWith(expect.stringContaining("dry run"));
    } finally {
      write.mockRestore();
    }
  });
});
