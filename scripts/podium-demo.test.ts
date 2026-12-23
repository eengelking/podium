// scripts/podium-demo.mjs and podium-demo-seed.mjs (#1614): the throwaway server that fills the eight views of the docs carousel. The
// seed is run against a stand-in server that answers every call with success, so these tests hold what is sent and in which order; that
// the real server accepts the reports is held by ingesting them, and that each view shows its data by the run itself, which saves no
// picture of a view whose data is missing.
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ingestReport } from "../server/src/fleet/ingest.ts";
import { validateReport } from "../server/src/fleet/protocol.ts";
import { openStorage } from "../server/src/storage/index.ts";
import { HELP, VIEWS, parseArgs, portFree, readyScript, serverEnv } from "./podium-demo.mjs";
import { GROUPS, MACHINES, MAINTAINERS, ME, PEOPLE, PROJECTS, RENAMES, beatOf, demoSessions, reportOf, seedFleet, seedPeople } from "./podium-demo-seed.mjs";

type Call = { who: string; method: string; path: string; body?: any };
const servers: http.Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** A stand-in Admin and reporters that record each call, and a server for the people's own browsers. */
async function standIn(fail?: (c: Call) => boolean) {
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
      res.writeHead(out.status, { "content-type": "application/json" });
      res.end(JSON.stringify(out.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const admin = {
    admin: async (method: string, p: string, body?: unknown) => answer({ who: "admin", method, path: p, body }),
    mod: async (config: string, method: string, p: string, body?: unknown) => answer({ who: config, method, path: p, body }),
  };
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, admin, calls };
}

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
