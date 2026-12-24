// The one-file settings-hook command (#686, DECISIONS 85): docs/downloads/podium-hook.mjs is built from plugin/core/tls/hookCommand.mjs
// and the reporter's TLS client by scripts/build-podium-hook.mjs. This fails when the committed file has drifted from them.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { OUTPUT, bundle, run } from "./build-podium-hook.mjs";

const made: string[] = [];
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "podium-hook-build-"));
  made.push(d);
  return d;
};

describe("docs/downloads/podium-hook.mjs", () => {
  it("is exactly what the build makes from the source, so it cannot drift from the reporter's client", () => {
    expect(readFileSync(OUTPUT, "utf8")).toBe(bundle());
    expect(run(["--check"], OUTPUT, () => undefined, () => undefined)).toBe(0);
  });

  it("is one file that imports only Node's own modules, and names no machine path", () => {
    const text = readFileSync(OUTPUT, "utf8");
    const imports = [...text.matchAll(/^import .* from ["']([^"']+)["']/gm)].map((m) => m[1]);
    expect(imports.length).toBeGreaterThan(0);
    for (const i of imports) expect(i).toMatch(/^node:/);
    expect(text).not.toMatch(/\/Users\/|\/home\/|[A-Z]:\\\\/);
  });

  it("--check fails on a file that differs or is missing, and a build writes the file", () => {
    const dir = tmp();
    const file = join(dir, "podium-hook.mjs");
    const say: string[] = [];
    expect(run(["--check"], file, () => undefined, (t) => say.push(t))).toBe(1);
    writeFileSync(file, "// old\n");
    expect(run(["--check"], file, () => undefined, (t) => say.push(t))).toBe(1);
    expect(say).toHaveLength(2);
    expect(run([], file, () => undefined)).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(bundle());
    expect(run(["--check"], file, () => undefined)).toBe(0);
  });

  it("prints its usage for --help", () => {
    const out: string[] = [];
    expect(run(["--help"], OUTPUT, (t) => out.push(t))).toBe(0);
    expect(out.join("")).toMatch(/--check/);
  });

  it("runs as a plain node script: --help answers, and with no config file it says so on stderr and exits 0", () => {
    const home = tmp();
    const env = { HOME: home, PATH: "" };
    expect(execFileSync(process.execPath, [OUTPUT, "--help"], { env, encoding: "utf8" })).toMatch(/PODIUM_REPORTER_CONFIG/);
    const r = spawnSync(process.execPath, [OUTPUT], { env, input: "{}", encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(r.stdout).toBe("");
    expect(r.stderr).toMatch(/no reporter config file/);
  });

  it("with stderr on a pipe, the whole diagnostic line arrives before it exits 0, and it ends on its own", async () => {
    const home = tmp();
    const child = spawn(process.execPath, [OUTPUT], { env: { HOME: home, PATH: "" }, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (t: string) => (stderr += t));
    child.stdin.end("{}");
    const code = await new Promise<number | null>((done) => child.on("close", done));
    expect(code).toBe(0);
    expect(stderr).toMatch(/^podium-hook: no reporter config file[^\n]*\n$/);
  });
});
