import { describe, expect, it } from "vitest";
import { ReporterSetupError } from "./reporter-call.mjs";
import { HELP, build, buildAll, loadSample, main } from "./podium-compaction-seed.mjs";

const NOW = 1_800_000_000_000;
const autoCompacts = (r: any) => r.events.filter((e: any) => e.kind === "compact" && e.data?.trigger === "auto");

describe("podium-compaction-seed: the sessions it builds (#805)", () => {
  it("makes three sessions: compacted only, compacted and blown out, and neither", () => {
    const [only, blown, never] = buildAll(loadSample(), NOW) as any[];
    expect(only.session.name).toBe("compacted-only");
    expect(autoCompacts(only).map((e: any) => e.data.percent)).toEqual([22, 25]);
    expect(only.events.some((e: any) => e.kind === "blow")).toBe(false);
    expect(only.session.blowouts).toBe(0);
    expect(only.agents.every((a: any) => a.blowouts === 0)).toBe(true);
    expect(autoCompacts(blown)).toHaveLength(1);
    expect(blown.events.some((e: any) => e.kind === "blow")).toBe(true);
    expect(autoCompacts(never)).toHaveLength(0);
    expect(new Set([only, blown, never].map((r) => r.session.id)).size).toBe(3);
  });

  it("gives every event an id of its own session and shifts the times to now", () => {
    const sample = loadSample();
    const r = build(sample, "x", { compactions: [30], blowouts: true }, NOW) as any;
    expect(r.sentAt).toBe(NOW);
    expect(r.events.every((e: any) => e.id.startsWith(`${r.session.id}:`))).toBe(true);
    expect(new Set(r.events.map((e: any) => e.id)).size).toBe(r.events.length);
    expect(r.events.every((e: any) => e.t > NOW - 3_600_000 && e.t <= NOW)).toBe(true);
  });
});

describe("podium-compaction-seed: running it", () => {
  /** A stand-in for the reporter client: every call is recorded and answered with `reply`. */
  const client = (calls: { method: string; path: string; body: any }[], reply: () => { status: number; body: unknown } = () => ({ status: 200, body: { ok: true } })) => ({
    call: async (method: string, path: string, body: any) => {
      calls.push({ method, path, body });
      return reply();
    },
    close: () => {},
  });
  const run = async (args: string[], over: Record<string, unknown> = {}) => {
    const out: string[] = [];
    const err: string[] = [];
    const calls: { method: string; path: string; body: any }[] = [];
    const asked: { argv: string[]; url: string }[] = [];
    const code = await main(args, {
      log: (s: string) => out.push(s),
      error: (s: string) => err.push(s),
      now: () => NOW,
      reporterFn: async (argv: string[], o: { url: string }) => (asked.push({ argv, url: o.url }), client(calls)),
      every: () => 0,
      ...over,
    });
    return { code, out, err, calls, asked };
  };

  it("prints its help, and refuses to run without --url", async () => {
    expect((await run(["--help"])).out).toEqual([HELP]);
    const none = await run([]);
    expect(none.code).toBe(2);
    expect(none.err[0]).toContain("--url is required");
    expect(none.calls).toHaveLength(0);
    expect(HELP).toContain("--config FILE");
    expect(HELP).toContain("--open");
    expect(HELP).not.toContain("--token");
  });

  it("posts the three sessions to the report endpoint through the reporter client", async () => {
    const r = await run(["--url", "http://127.0.0.1:9", "--config", "c.pem"]);
    expect(r.code).toBe(0);
    expect(r.asked).toEqual([{ argv: ["--url", "http://127.0.0.1:9", "--config", "c.pem"], url: "http://127.0.0.1:9" }]);
    expect(r.calls.map((c) => [c.method, c.path])).toEqual(Array(3).fill(["POST", "/api/fleet/report"]));
    expect(r.calls.map((c) => c.body.session.name)).toEqual(["compacted-only", "compacted-blown", "never-compacted"]);
    expect(r.calls.every((c) => c.body.sentAt === NOW)).toBe(true);
    expect(r.out).toEqual(["posted 3 sessions to http://127.0.0.1:9"]);
  });

  it("stops before sending anything, and says why, when there is no usable config", async () => {
    const r = await run(["--url", "http://127.0.0.1:9"], { reporterFn: async () => { throw new ReporterSetupError("No reporter config found.\nNothing was sent."); } });
    expect(r.code).toBe(2);
    expect(r.err).toEqual(["No reporter config found.\nNothing was sent."]);
    expect(r.calls).toHaveLength(0);
  });

  it("passes any other setup error on", async () => {
    await expect(run(["--url", "http://127.0.0.1:9"], { reporterFn: async () => { throw new Error("boom"); } })).rejects.toThrow("boom");
  });

  it("stops on a refusal in the first round, naming the session", async () => {
    const calls: any[] = [];
    const r = await run(["--url", "http://127.0.0.1:9"], { reporterFn: async () => client(calls, () => ({ status: 401, body: { error: "no" } })) });
    expect(r.code).toBe(1);
    expect(r.err[0]).toBe('compacted-only: 401 {"error":"no"}');
    expect(calls).toHaveLength(1);
  });

  it("with --keep reports again on the timer, and says what a refusal was", async () => {
    let tick: (() => void) | null = null;
    const kept = await run(["--url", "http://127.0.0.1:9", "--keep"], { every: (fn: () => void) => ((tick = fn), 7) });
    expect(kept.out[1]).toContain("every 8 seconds");
    tick!();
    await new Promise((r) => setTimeout(r, 0));
    expect(kept.calls.length).toBeGreaterThan(3);

    const errors: string[] = [];
    let status = 200;
    let timer: (() => void) | null = null;
    const calls: any[] = [];
    await main(["--url", "http://127.0.0.1:9", "--keep"], {
      log: () => {},
      error: (s: string) => errors.push(s),
      now: () => NOW,
      reporterFn: async () => client(calls, () => ({ status, body: "no" })),
      every: (fn: () => void) => ((timer = fn), 7),
    });
    status = 401;
    timer!();
    await new Promise((r) => setTimeout(r, 0));
    expect(errors[0]).toBe("compacted-only: 401 no");
  });

  it("with --keep, stops the timer when the server turns the certificate away, and says so once", async () => {
    const errors: string[] = [];
    let first = true;
    let timer: (() => void) | null = null;
    const cleared: unknown[] = [];
    await main(["--url", "http://127.0.0.1:9", "--keep"], {
      log: () => {},
      error: (s: string) => errors.push(s),
      now: () => NOW,
      reporterFn: async () => ({ call: async () => { if (first) return { status: 200, body: null }; throw new ReporterSetupError("did not accept the certificate"); }, close: () => {} }),
      every: (fn: () => void) => ((timer = fn), 7),
      stop: (h: unknown) => cleared.push(h),
    });
    first = false;
    timer!();
    await new Promise((r) => setTimeout(r, 0));
    expect(errors).toEqual(["did not accept the certificate"]);
    expect(cleared).toEqual([7]);
  });
});
