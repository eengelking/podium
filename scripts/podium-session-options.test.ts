// scripts/podium-session-options.mjs (#931): every option of the mod is set for a test session, and a session showing another value fails the check.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildOptions, check, main, mismatches, parseValue, sessionsOf } from "./podium-session-options.mjs";

const manifest = { options: { peers: { default: false }, respond: { default: "off" }, heartbeatMs: { default: 5000 } } };

describe("podium-session-options", () => {
  it("parses booleans, numbers and text", () => {
    expect([parseValue("true"), parseValue("false"), parseValue("3000"), parseValue("everything"), parseValue("")]).toEqual([true, false, 3000, "everything", ""]);
  });

  it("sets every option of the manifest, with the overrides on top", () => {
    expect(buildOptions(manifest, ["peers=true", "heartbeatMs=3000"])).toEqual({ peers: true, respond: "off", heartbeatMs: 3000 });
  });

  it("refuses a key the mod does not have, and a word with no key", () => {
    expect(() => buildOptions(manifest, ["nope=1"])).toThrow(/not an option/);
    expect(() => buildOptions(manifest, ["=1"])).toThrow(/not an option/);
  });

  it("reads the manifest of the real mod", () => {
    const real = JSON.parse(readFileSync(path.join(__dirname, "../plugin/claudecode/.claude-plugin/plugin.json"), "utf8"));
    const out = buildOptions(real, []);
    for (const k of ["respond", "peers", "activityFeed", "activityOutput", "fileDiff", "fileDiffPreload", "fullPrompts", "sessionRecording", "explainFailures", "userName", "serverUrl"]) expect(k in out).toBe(true);
  });

  it("finds the sessions that carry option fields", () => {
    expect(sessionsOf({ sessions: [{ name: "a", activityFeed: true }, { name: "b" }, null] })).toEqual([{ name: "a", activityFeed: true }]);
    expect(sessionsOf({})).toEqual([]);
    expect(sessionsOf({ sessions: [{ name: "o", activityFeed: true, harness: "opencode" }, { name: "c", activityFeed: true, harness: "claude-code" }] })).toEqual([{ name: "c", activityFeed: true, harness: "claude-code" }]);
  });

  it("expects fileDiffPreload only with fileDiff on, as the reporter sends it", () => {
    const off = { fileDiff: false, fileDiffPreload: true };
    expect(mismatches([{ name: "a", fileDiff: false, fileDiffPreload: false }], off)).toEqual([]);
    expect(mismatches([{ name: "a", fileDiff: false, fileDiffPreload: true }], off)).toEqual(["a: fileDiffPreload is true, the script set false"]);
    expect(mismatches([{ name: "a", fileDiff: true, fileDiffPreload: true }], { fileDiff: true, fileDiffPreload: true })).toEqual([]);
  });

  it("reports an option that differs, skips one not told yet, and compares respond's level", () => {
    const expected = { activityFeed: true, fileDiff: false, respond: "everything" };
    expect(mismatches([{ name: "a", activityFeed: true, fileDiff: null, respond: { level: "everything" } }], expected)).toEqual([]);
    expect(mismatches([{ name: "b", activityFeed: false, fileDiff: true, respond: { level: "off" } }], expected)).toEqual([
      "b: activityFeed is false, the script set true",
      "b: fileDiff is true, the script set false",
      "b: respond is off, the script set everything",
    ]);
  });
});

// The two commands, run in this process against a stand-in server that answers /api/fleet/state (and the Admin unlock) the way Podium does.
describe("podium-session-options commands", () => {
  const servers: http.Server[] = [];
  afterEach(() => {
    for (const s of servers.splice(0)) s.close();
    vi.restoreAllMocks();
  });

  const serve = async (state: unknown, status = 200): Promise<{ url: string; unlocks: string[] }> => {
    const unlocks: string[] = [];
    const server = http.createServer((req, res) => {
      if (req.url === "/api/admin/unlock") {
        unlocks.push(String(req.headers.origin));
        res.setHeader("Set-Cookie", "admin=1; Path=/");
        res.end("{}");
        return;
      }
      res.statusCode = status;
      res.end(JSON.stringify(state));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    servers.push(server);
    return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, unlocks };
  };
  const exitThrows = () => vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit ${code}`); }) as never);
  const quiet = () => ({ log: vi.spyOn(console, "log").mockImplementation(() => {}), err: vi.spyOn(console, "error").mockImplementation(() => {}) });

  it("check passes when every session shows what the script set", async () => {
    const { url, unlocks } = await serve({ sessions: [{ name: "a", activityFeed: true, fileDiff: false, respond: { level: "everything" } }] });
    const { log } = quiet();
    await check(["--url", url, "--secret", "s", "--expect", '{"activityFeed":true,"fileDiff":false,"respond":"everything"}']);
    expect(log).toHaveBeenCalledWith("options check passed for 1 session(s)");
    expect(unlocks).toEqual([url]);
  });

  it("check exits 1 and names the option when a session shows another value", async () => {
    const { url } = await serve({ sessions: [{ name: "a", activityFeed: true }] });
    const { err } = quiet();
    exitThrows();
    await expect(check(["--url", url, "--expect", '{"activityFeed":false}'])).rejects.toThrow("exit 1");
    expect(String(err.mock.calls[0][0])).toContain("a: activityFeed is true, the script set false");
  });

  it("check refuses to pass with no session, a bad status or missing arguments", async () => {
    const empty = await serve({ sessions: [] });
    await expect(check(["--url", empty.url, "--expect", "{}"])).rejects.toThrow(/no session has reported/);
    const down = await serve({}, 500);
    await expect(check(["--url", down.url, "--expect", "{}"])).rejects.toThrow(/answered 500/);
    await expect(check([])).rejects.toThrow(/needs --url and --expect/);
  });

  it("options prints the whole set, check is routed, and anything else prints the help", async () => {
    const { log } = quiet();
    await main(["options", "peers=true"]);
    expect(JSON.parse(String(log.mock.calls[0][0])).peers).toBe(true);
    const { url } = await serve({ sessions: [{ name: "a", activityFeed: true }] });
    await main(["check", "--url", url, "--expect", '{"activityFeed":true}']);
    exitThrows();
    await expect(main(["--help"])).rejects.toThrow("exit 0");
    await expect(main([])).rejects.toThrow("exit 1");
  });
});

describe("podium-session-options as a program", () => {
  it("runs from a path with a space, and fails loudly on a refused unlock", async () => {
    const { execFileSync, spawnSync } = await import("node:child_process");
    const { mkdtempSync, symlinkSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(path.join(tmpdir(), "options with space-"));
    const link = path.join(dir, "link.mjs");
    symlinkSync(path.join(__dirname, "podium-session-options.mjs"), link);
    expect(JSON.parse(execFileSync("node", [link, "options", "peers=true"], { encoding: "utf8" })).peers).toBe(true);
    const bad = spawnSync("node", [link, "check", "--url", "http://127.0.0.1:1", "--expect", "{}"], { encoding: "utf8" });
    expect(bad.status).toBe(1);
  });

  it("the unlock refusal is named", async () => {
    const server = http.createServer((_q, res) => { res.statusCode = 401; res.end("{}"); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      await expect(check(["--url", `http://127.0.0.1:${(server.address() as AddressInfo).port}`, "--secret", "x", "--expect", "{}"])).rejects.toThrow(/Admin unlock was refused \(401\)/);
    } finally {
      server.close();
    }
  });
});
