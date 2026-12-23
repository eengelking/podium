// scripts/podium-demo.mjs and podium-demo-seed.mjs (#1614): the throwaway server that fills the eight views of the docs carousel. The
// seed is run against a stand-in server that answers every call with success, so these tests hold what is sent and in which order; that
// the real server accepts the reports is held by ingesting them, and that each view shows its data by the run itself, which saves no
// picture of a view whose data is missing.
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ingestReport } from "../server/src/fleet/ingest.ts";
import { validateReport } from "../server/src/fleet/protocol.ts";
import { openStorage } from "../server/src/storage/index.ts";
import { HELP, VIEWS, browserCookies, cli, freePort, main, parseArgs, portFree, readyScript, serverEnv, step, takeShots } from "./podium-demo.mjs";
import { GROUPS, MACHINES, MAINTAINERS, ME, PEOPLE, PROJECTS, RENAMES, beatOf, demoSessions, reportOf, seedFleet, seedPeople } from "./podium-demo-seed.mjs";

type Call = { who: string; method: string; path: string; body?: any };
const servers: http.Server[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "podium-demo-test-"));
  dirs.push(d);
  return d;
};

/** A stand-in Admin and reporters that record each call, and a server for the people's own browsers. */
async function standIn(fail?: (c: Call) => boolean, port = 0) {
  const calls: Call[] = [];
  let n = 0;
  const answer = (c: Call) => {
    calls.push(c);
    if (fail?.(c)) return { status: 500, body: { ok: false } };
    n += 1;
    const person = c.path === "/people" ? { person: { id: n, name: c.body.name }, token: `t${n}`, config: { content: `config-${c.body.name}` } } : {};
    return { status: 200, body: { ok: true, id: n, reporters: [{ key: `k${n}`, machine: "studio-mac" }], peerDeliveries: [{ kind: "message", id: `d${n}` }], ...person } };
  };
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      const out = answer({ who: "browser", method: req.method!, path: req.url!.replace("/api/fleet/respond", ""), body: text ? JSON.parse(text) : undefined });
      // As the real sign-ins do: the cookie that is kept, and one being cleared (no value).
      res.writeHead(out.status, { "content-type": "application/json", "set-cookie": ["podium=abc=; Path=/; HttpOnly", "old=; Max-Age=0"] });
      res.end(JSON.stringify(out.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const admin = {
    admin: async (method: string, p: string, body?: unknown) => answer({ who: "admin", method, path: p, body }),
    mod: async (config: string, method: string, p: string, body?: unknown) => answer({ who: config, method, path: p, body }),
  };
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, admin, calls };
}

/** A child process that does what a test says; the server one stops on the signals it does not ignore. */
function child(ignores: string[] = []) {
  const c = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    exitCode: null as number | null,
    signalCode: null as string | null,
    signals: [] as string[],
    kill(sig: string) {
      c.signals.push(sig);
      if (ignores.includes(sig)) return true;
      c.signalCode = sig;
      queueMicrotask(() => c.emit("exit", null, sig));
      return true;
    },
  });
  return c;
}

/** A checkout that looks built, and everything the demo reaches outside itself: the server it starts is a stand-in on the port it was given. */
function world(opts: { ignores?: string[]; fail?: (c: Call) => boolean } = {}) {
  const root = tmp();
  for (const dir of ["server/dist/index.js", "frontend/dist/index.html"]) {
    mkdirSync(path.join(root, path.dirname(dir)), { recursive: true });
    writeFileSync(path.join(root, dir), "");
  }
  const w = {
    root,
    server: child(opts.ignores),
    env: {} as Record<string, string>,
    api: undefined as Awaited<ReturnType<typeof standIn>> | undefined,
    spawned: [] as string[][],
    shots: [] as any[],
    out: [] as string[],
    err: [] as string[],
    signals: new Map<string, () => void>(),
    beat: () => {},
    beating: false,
    exited: undefined as Promise<number> | undefined,
    deps: {} as Record<string, unknown>,
  };
  let exit!: (code: number) => void;
  w.exited = new Promise((r) => (exit = r));
  let listening: Promise<unknown> | undefined;
  let admin: Awaited<ReturnType<typeof standIn>>["admin"];
  w.deps = {
    root,
    spawn: (_bin: string, args: string[], o: { env: Record<string, string> }) => {
      w.spawned.push(args);
      if (args[0]!.endsWith(path.join("server", "dist", "index.js"))) {
        w.env = o.env;
        listening = standIn(opts.fail, Number(o.env.PORT)).then((s) => {
          w.api = s;
          admin = s.admin;
        });
        return w.server;
      }
      const c = child();
      queueMicrotask(() => c.emit("exit", 0));
      return c;
    },
    client: () => ({ admin: (...a: Parameters<typeof admin.admin>) => admin.admin(...a), mod: (...a: Parameters<typeof admin.mod>) => admin.mod(...a) }),
    findChrome: () => "/a/chrome",
    shoot: async (o: unknown, chrome: string) => void w.shots.push({ ...(o as object), chrome }),
    // No wait is timed: a pause ends as soon as the stand-in server listens.
    sleep: async () => void (await listening),
    every: (fn: () => void) => {
      w.beat = fn;
      w.beating = true;
      return () => (w.beating = false);
    },
    onSignal: (sig: string, fn: () => void) => w.signals.set(sig, fn),
    exit,
    killAfterMs: 0,
    log: (line: string) => w.out.push(line),
    error: (line: string) => w.err.push(line),
  };
  return w;
}

const args = (over: Partial<{ shots: string; port: number; chrome: string }> = {}) => ({ shots: "", port: 0, chrome: "", help: false, ...over });

describe("podium-demo arguments", () => {
  it("takes --shots, --port and --chrome, and no server's address", () => {
    expect(parseArgs([])).toMatchObject({ shots: "", port: 0, help: false });
    expect(parseArgs(["--shots", "out", "--port", "4500", "--chrome", "/c"])).toMatchObject({ shots: "out", port: 4500, chrome: "/c" });
    expect(parseArgs(["-h"])).toMatchObject({ help: true });
    for (const bad of [["--url", "http://x"], ["--shots"], ["--port", "0"], ["--port", "x"], ["--shots", "--port"]]) expect(parseArgs(bad)).toHaveProperty("error");
    expect(HELP).toContain("--shots");
  });

  it("gives the server a database, ports and a secret of its own, whatever the caller's PODIUM_ settings are", () => {
    const env = serverEnv({ PATH: "/bin", PODIUM_DB: "postgres://mine", PODIUM_DB_PASSWORD_FILE: "x" }, { port: 1, tlsPort: 2, dir: "/tmp/d", secret: "s" });
    expect(env).toEqual({ PATH: "/bin", PORT: "1", PODIUM_TLS_PORT: "2", HOST: "127.0.0.1", PODIUM_TOKEN: "s", PODIUM_DB: path.join("/tmp/d", "podium.sqlite"), PODIUM_DATA_DIR: "/tmp/d" });
  });

  it("refuses a port something already listens on", async () => {
    const s = await standIn();
    const port = Number(new URL(s.origin).port);
    await expect(portFree(port)).rejects.toThrow(`port ${port} is in use`);
    servers.pop()!.close();
    await expect(portFree(port)).resolves.toBeUndefined();
  });

  it("names the eight views in the carousel's order, each with what must be on the page", () => {
    expect(VIEWS.map((v) => v.id)).toEqual(["1-fleet", "2-kanban", "3-chat", "4-admin-usage", "5-admin-memory-projects", "6-my-usage", "7-my-memories", "8-my-reporters"]);
    for (const v of VIEWS) {
      expect(v.hash.startsWith("#/")).toBe(true);
      const script = readyScript(v.ready, v.before);
      expect(script).toContain(v.ready);
      expect(() => new Function(`return ${script.replace("(async () => {", "(async () => { return;")}`)).not.toThrow();
    }
  });
});

describe("podium-demo seed data", () => {
  it("is invented: no real name, home path or address, and the history's names are the demo's", () => {
    const text = JSON.stringify(demoSessions().map((s) => [reportOf(s), s]));
    expect(text).not.toMatch(/\/Users|\/home\/|eengelking|claude\.ai|https?:\/\/|\bEd\b|\d+\.\d+\.\d+\.\d+/);
    expect(RENAMES.Ed).toBe(ME);
    expect(PEOPLE).not.toContain("Ed");
  });

  it("gives each project maintainers from the groups that reach it", () => {
    expect(Object.keys(MAINTAINERS)).toEqual(Object.keys(PROJECTS));
    for (const [name, groups] of Object.entries(PROJECTS)) {
      const members = groups.flatMap((g) => GROUPS[g as keyof typeof GROUPS]);
      for (const who of MAINTAINERS[name as keyof typeof MAINTAINERS]) expect(members, name).toContain(who);
    }
  });

  it("builds reports the server takes, and a sign of life moves a running session without repeating its activity", async () => {
    const storage = await openStorage({ PODIUM_DB: ":memory:" });
    try {
      const sessions = demoSessions();
      for (const s of sessions) {
        for (const body of [reportOf(s), beatOf(s, 3)]) {
          const v = validateReport(body);
          if (!v.ok) throw new Error(`${s.key} ${v.path}: ${v.error}`);
          await ingestReport(storage, v.report, Date.now(), s.who);
        }
      }
      const invoice = sessions[0]!;
      const beat = beatOf(invoice, 3);
      expect(beat.session.costUsd).toBeCloseTo(12.87);
      expect(beat.session).not.toHaveProperty("activity");
      expect(beat.events).toEqual([]);
      expect(reportOf(invoice).events).toEqual(reportOf(invoice).events);
      expect(reportOf(invoice).events.length).toBeGreaterThan(0);
      // A session that waits or has ended does not move.
      const done = sessions.find((s) => s.key === "search")!;
      expect(beatOf(done, 3).session.costUsd).toBe(4.62);
    } finally {
      await storage.close();
    }
  });
});

describe("podium-demo seed calls", () => {
  it("makes every person, turns the features on, and makes the projects before the first report", async () => {
    const s = await standIn();
    const { people, groups } = await seedPeople(s.admin, "secret");
    expect(Object.keys(people)).toEqual(PEOPLE);
    expect(s.calls.find((c) => c.path === "/settings")!.body.features).toMatchObject({ brain: true, "my-usage": true, "peer-messaging": true, "update-check": false });
    const fleet = await seedFleet({ origin: s.origin, admin: s.admin, people, groups });
    const first = (f: (c: Call) => boolean) => s.calls.findIndex(f);
    expect(first((c) => c.path === "/brain/projects")).toBeLessThan(first((c) => c.path === "/report"));
    // Every view's data is sent: rights and a request, channel posts by people and an agent, project and personal memories, and a change request.
    for (const p of [/^\/peers\/rights$/, /\/peers\/access$/, /^\/chat\/channels$/, /^\/sessions\/[^/]+\/chat\/channels\/release-2-4\/messages$/, /^\/brain\/projects\/\d+\/memories$/, /^\/sessions\/[^/]+\/brain\/memories$/, /^\/brain\/projects\/\d+\/requests$/, /\/result$/]) {
      expect(s.calls.some((c) => p.test(c.path)), String(p)).toBe(true);
    }
    const before = s.calls.length;
    await fleet.beat(1);
    expect(s.calls.slice(before).map((c) => c.path)).toEqual(fleet.sessions.map(() => "/report"));
    expect(new Set(s.calls.slice(before).map((c) => c.body.machine.id))).toEqual(new Set(Object.values(MACHINES).map((m) => m.id)));
  });

  it("stops at the first call the server refuses, naming it", async () => {
    const s = await standIn((c) => c.path === "/report");
    const { people, groups } = await seedPeople(s.admin, "secret");
    await expect(seedFleet({ origin: s.origin, admin: s.admin, people, groups })).rejects.toThrow("report invoice: 500");
  });
});

describe("podium-demo's parts", () => {
  it("finds a free port", async () => {
    const port = await freePort();
    await expect(portFree(port)).resolves.toBeUndefined();
  });

  it("signs a browser in as Admin and as the person, keeping the cookies that hold a value", async () => {
    const s = await standIn();
    const cookies = await browserCookies(s.origin, "secret", { name: ME, token: "t" });
    expect(cookies).toEqual(Array(2).fill({ name: "podium", value: "abc=", url: s.origin }));
    expect(s.calls.map((c) => c.body.token)).toEqual(["secret", "t"]);
    const refused = await standIn(() => true);
    await expect(browserCookies(refused.origin, "secret", { name: ME, token: "t" })).rejects.toThrow("/api/admin/unlock: 500");
  });

  it("saves the eight views in order into a folder it makes, signed in", async () => {
    const folder = path.join(tmp(), "out", "shots");
    const taken: any[] = [];
    const out: string[] = [];
    await takeShots("http://127.0.0.1:1", [{ name: "a" }], folder, "/a/chrome", { shoot: async (o: { out: string }) => ({ out: o.out, value: taken.push(o) }), log: (l: string) => out.push(l) });
    expect(existsSync(folder)).toBe(true);
    expect(taken.map((t) => path.basename(t.out))).toEqual(VIEWS.map((v) => `${v.id}.png`));
    expect(taken[0]).toMatchObject({ url: "http://127.0.0.1:1/#/", width: 1440, viewportOnly: true, cookies: [{ name: "a" }] });
    expect(out).toHaveLength(8);
  });

  it("waits for a step and fails on a bad exit or a process that cannot start", async () => {
    await expect(step(["-e", ""], process.env)).resolves.toBeUndefined();
    await expect(step(["-e", "process.exit(3)"], process.env)).rejects.toThrow("exited 3");
    const c = child();
    const failed = step(["x"], {}, { spawn: (() => c) as never });
    c.emit("error", new Error("no node"));
    await expect(failed).rejects.toThrow("no node");
  });
});

describe("podium-demo's run", () => {
  it("with --shots seeds the server it started, takes the pictures and removes its data", async () => {
    const w = world();
    const folder = path.join(w.root, "shots");
    await main(args({ shots: folder }), w.deps);
    expect(w.spawned[1]!.join(" ")).toContain("podium-seed-history.ts");
    expect(w.spawned[1]).toContain("Ed=" + ME);
    expect(w.env.HOST).toBe("127.0.0.1");
    expect(w.api!.calls.some((c) => c.path === "/api/admin/unlock")).toBe(true);
    expect(w.shots).toHaveLength(8);
    expect(w.shots[0]).toMatchObject({ chrome: "/a/chrome" });
    expect(w.server.signals).toEqual(["SIGTERM"]);
    expect(w.beating).toBe(false);
    expect(existsSync(w.env.PODIUM_DATA_DIR!)).toBe(false);
  });

  it("without --shots keeps reporting until a signal, then stops the server, by force when it must", async () => {
    const w = world({ ignores: ["SIGTERM"] });
    const port = await freePort();
    await main(args({ port }), w.deps);
    expect(w.out.join("")).toContain(`http://127.0.0.1:${port}/`);
    expect(w.out.join("")).toContain(w.env.PODIUM_TOKEN);
    expect(existsSync(w.env.PODIUM_DATA_DIR!)).toBe(true);
    const before = w.api!.calls.length;
    w.beat();
    await vi.waitFor(() => expect(w.api!.calls.length).toBeGreaterThan(before));
    w.signals.get("SIGINT")!();
    w.signals.get("SIGTERM")!();
    await expect(w.exited).resolves.toBe(0);
    expect(w.server.signals).toEqual(["SIGTERM", "SIGKILL"]);
    expect(w.beating).toBe(false);
    expect(existsSync(w.env.PODIUM_DATA_DIR!)).toBe(false);
  });

  it("says when a report fails while it runs, and leaves a server that already exited alone", async () => {
    let down = false;
    const w = world({ fail: (c) => down && c.path === "/report" });
    await main(args(), w.deps);
    down = true;
    w.beat();
    await vi.waitFor(() => expect(w.err[0]).toContain("report failed: report"));
    w.server.exitCode = 1;
    w.signals.get("SIGINT")!();
    await w.exited;
    expect(w.server.signals).toEqual([]);
  });

  it("removes what it made when seeding is refused", async () => {
    const w = world({ fail: (c) => c.path === "/report" });
    expect(await cli([], w.deps)).toBe(1);
    expect(w.err[0]).toContain("report invoice: 500");
    expect(w.server.signals).toEqual(["SIGTERM"]);
    expect(existsSync(w.env.PODIUM_DATA_DIR!)).toBe(false);
  });

  it("reports a server that exits or never answers, with the end of its output", async () => {
    for (const exits of [true, false]) {
      const w = world();
      const server = w.server;
      let dir = "";
      // A server that never listens.
      const spawn = (_bin: string, _args: string[], o: { env: Record<string, string> }) => {
        dir = o.env.PODIUM_DATA_DIR!;
        return server;
      };
      const sleep = async () => {
        server.stdout.emit("data", "starting\n");
        server.stderr.emit("data", "boom");
        if (exits) server.exitCode = 1;
      };
      await expect(main(args(), { ...w.deps, spawn, sleep })).rejects.toThrow(/the server did not start:\nstarting\n[\s\S]*boom/);
      expect(existsSync(dir)).toBe(false);
    }
  });

  it("stops before it starts anything without a build, Chrome or its port", async () => {
    const w = world();
    await expect(main(args(), { ...w.deps, root: tmp() })).rejects.toThrow("build first");
    await expect(main(args({ shots: "x" }), { ...w.deps, findChrome: () => "" })).rejects.toThrow("--chrome");
    const taken = await standIn();
    await expect(main(args({ port: Number(new URL(taken.origin).port) }), w.deps)).rejects.toThrow("is in use");
    expect(w.spawned).toEqual([]);
  });

  it("gives an exit code for the help and for a bad option", async () => {
    const w = world();
    expect(await cli(["--help"], w.deps)).toBe(0);
    expect(w.out).toEqual([HELP]);
    expect(await cli(["--url", "x"], w.deps)).toBe(2);
    expect(w.err[0]).toContain("unknown option --url");
    expect(await cli(["--shots", path.join(w.root, "s")], w.deps)).toBeUndefined();
  });
});
