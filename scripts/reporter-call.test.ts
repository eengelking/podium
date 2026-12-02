// scripts/reporter-call.mjs: how a script gets its reporter client (#683). The configs are fixtures written into a scratch folder that HOME
// points at; nothing here reads, copies or sends the real ~/.podium. The certificates are made with `openssl`, as plugin/core/tls/config.node.test.ts does.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ReporterSetupError, exitOnSetupError, findReporterConfig, openClient, optionValue, reporterClient, reporterFor, reporterOptionsHelp, serverOf } from "./reporter-call.mjs";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "podium-reporter-call-"));
afterAll(() => fs.rmSync(work, { recursive: true, force: true }));
const run = (...a: string[]) => execFileSync("openssl", a, { cwd: work, stdio: "pipe" });
const read = (n: string) => fs.readFileSync(path.join(work, n), "utf8");

/** A CA, and from it a person's certificate (CN `person`) and a serving certificate for 127.0.0.1. */
function pki(name: string) {
  fs.writeFileSync(path.join(work, "ca.cnf"), "[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n");
  fs.writeFileSync(path.join(work, "leaf.cnf"), "[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
  fs.writeFileSync(path.join(work, "srv.cnf"), "[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:localhost\n");
  for (const n of ["ca", "leaf", "srv"]) run("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", `${name}-${n}.key`);
  run("req", "-new", "-x509", "-key", `${name}-ca.key`, "-subj", `/CN=Podium CA ${name}/O=podium`, "-config", "ca.cnf", "-extensions", "v3_ca", "-days", "3650", "-out", `${name}-ca.crt`);
  for (const [n, ext] of [["leaf", "leaf.cnf"], ["srv", "srv.cnf"]] as const) {
    run("req", "-new", "-key", `${name}-${n}.key`, "-subj", `/CN=${n}-${name}/O=podium`, "-out", `${name}-${n}.csr`);
    run("x509", "-req", "-in", `${name}-${n}.csr`, "-CA", `${name}-ca.crt`, "-CAkey", `${name}-ca.key`, "-days", "90", "-extfile", ext, "-extensions", "v3", "-out", `${name}-${n}.crt`);
  }
  return { ca: read(`${name}-ca.crt`), leaf: read(`${name}-leaf.crt`), leafKey: read(`${name}-leaf.key`), srv: read(`${name}-srv.crt`), srvKey: read(`${name}-srv.key`) };
}
const A = pki("a");
const B = pki("b");

const configText = (server: string, ca: string, leaf: string, key: string, user = "Dana") => `# podium-reporter-config v1\n# user: ${user}\n# server: ${server}\n# issued-at: 1800000000\n${ca}${leaf}${key}`;

let server: https.Server;
let port = 0;
let connections = 0;
beforeAll(async () => {
  server = https.createServer({ key: A.srvKey, cert: A.srv, ca: [A.ca], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, who: (req.socket as any).getPeerCertificate().subject.CN, sent: body ? JSON.parse(body) : null }));
    });
  });
  server.on("secureConnection", () => connections++);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

/** A scratch home with a .podium folder holding these config files (name -> text), each mode 0600. Returns the env that points at it. */
let homes = 0;
function homeWith(files: Record<string, string>, extra: Record<string, string> = {}): { env: Record<string, string>; dir: string } {
  const home = path.join(work, `home-${++homes}`);
  fs.mkdirSync(path.join(home, ".podium"), { recursive: true });
  for (const [n, t] of Object.entries(files)) fs.writeFileSync(path.join(home, ".podium", n), t, { mode: 0o600 });
  return { env: { HOME: home, PATH: "", ...extra }, dir: path.join(home, ".podium") };
}
const good = () => configText(`https://127.0.0.1:${port}`, A.ca, A.leaf, A.leafKey);
const url = () => `http://127.0.0.1:${port - 1}`;
const message = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ReporterSetupError);
    return (e as Error).message;
  }
  throw new Error("expected a ReporterSetupError");
};

describe("reporter-call: options and the config text", () => {
  it("reads --name value and --name=value", () => {
    expect(optionValue(["--config", "f.pem", "--x"], "--config")).toBe("f.pem");
    expect(optionValue(["--config=g.pem"], "--config")).toBe("g.pem");
    expect(optionValue(["--config"], "--config")).toBeNull();
    expect(optionValue(["--other", "x"], "--config")).toBeNull();
  });
  it("reads the server line, and says nothing when there is none", () => {
    expect(serverOf("# user: A\n# server: https://h:4318\n")).toBe("https://h:4318");
    expect(serverOf("# user: A\n")).toBeNull();
  });
  it("words the two options for a script's own --help, with --open only where the script has it", () => {
    expect(reporterOptionsHelp()).toContain("--config FILE");
    expect(reporterOptionsHelp()).toContain("--open");
    expect(reporterOptionsHelp()).toContain("--reporter-url");
    expect(reporterOptionsHelp({ open: false })).not.toContain("--open");
  });
});

describe("reporter-call: finding the person's config the way a reporter does", () => {
  it("takes --config before PODIUM_REPORTER_CONFIG, and that before the newest file in ~/.podium", async () => {
    const f = path.join(work, "named.pem");
    fs.writeFileSync(f, good().replace("Dana", "Named"), { mode: 0o600 });
    const g = path.join(work, "env.pem");
    fs.writeFileSync(g, good().replace("Dana", "FromEnv"), { mode: 0o600 });
    const h = homeWith({ "reporter-config-Old-1800000001.pem": good().replace("Dana", "Old"), "reporter-config-New-1800000009.pem": good().replace("Dana", "New") });
    expect((await findReporterConfig({ flag: f, env: { ...h.env, PODIUM_REPORTER_CONFIG: g } })).path).toBe(f);
    expect((await findReporterConfig({ env: { ...h.env, PODIUM_REPORTER_CONFIG: g } })).path).toBe(g);
    const def = await findReporterConfig({ env: h.env });
    expect(def.path).toBe(path.join(h.dir, "reporter-config-New-1800000009.pem"));
    expect(def.text).toContain("# user: New");
  });

  it("stops with what was looked for, where, and how to get a config, when there is none", async () => {
    const h = homeWith({});
    const m = await message(findReporterConfig({ env: h.env }));
    expect(m).toContain("No reporter config found");
    expect(m).toContain("PODIUM_REPORTER_CONFIG (not set)");
    expect(m).toContain(`${h.dir}/`);
    expect(m).toContain("Admin > People > Reissue config");
    expect(m).toContain("podiumctl person add <name>");
    expect(m).toContain("Nothing was sent.");
  });

  it("says so when there is no home folder to look in", async () => {
    expect(await message(findReporterConfig({ env: {} }))).toContain("the home folder (none is set)");
  });

  it("names a --config or PODIUM_REPORTER_CONFIG file that is missing or is not a reporter config", async () => {
    const h = homeWith({});
    const junk = path.join(work, "junk.pem");
    fs.writeFileSync(junk, "not a config\n", { mode: 0o600 });
    expect(await message(findReporterConfig({ flag: path.join(work, "nope.pem"), env: h.env }))).toMatch(/--config names .*nope\.pem, which is missing or is not a Podium reporter config file/);
    expect(await message(findReporterConfig({ env: { ...h.env, PODIUM_REPORTER_CONFIG: junk } }))).toMatch(/PODIUM_REPORTER_CONFIG names .*junk\.pem/);
  });

  it("repeats a context problem in the explanation", async () => {
    const h = homeWith({ "contexts.json": "not json" });
    expect(await message(findReporterConfig({ env: h.env }))).toContain("not a valid contexts file");
  });
});

describe("reporter-call: a config that cannot be used stops the script before anything is sent", () => {
  afterEach(() => vi.useRealTimers());
  const before = () => connections;

  it("refuses a config others can read", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": good() });
    fs.chmodSync(path.join(h.dir, "reporter-config-Dana-1800000000.pem"), 0o644);
    const m = await message(reporterFor([], { url: url(), env: h.env }));
    expect(m).toContain("cannot be used");
    expect(m).toContain("chmod 600");
    expect(m).toContain("Nothing was sent.");
  });

  it("refuses a config whose blocks do not parse", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": `# podium-reporter-config v1\n# user: Dana\n# server: https://127.0.0.1:${port}\n# issued-at: 1800000000\n${A.ca}` });
    expect(await message(reporterFor([], { url: url(), env: h.env }))).toContain("has no person certificate");
  });

  it("refuses an expired certificate, saying when it expired", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": good() });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 200 * 86_400_000);
    const m = await message(reporterFor([], { url: url(), env: h.env }));
    expect(m).toMatch(/expired on \d{4}-\d{2}-\d{2}/);
    expect(m).toContain("Reissue config");
  });

  it("refuses a certificate that is not valid yet", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": good() });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() - 200 * 86_400_000);
    expect(await message(reporterFor([], { url: url(), env: h.env }))).toContain("not valid yet");
  });

  it("refuses a config that is for another server than --url, naming both", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": configText("https://podium.example.test:4318", A.ca, A.leaf, A.leafKey) });
    const m = await message(reporterFor([], { url: url(), env: h.env }));
    expect(m).toContain("podium.example.test:4318");
    expect(m).toContain(`127.0.0.1:${port - 1}`);
    expect(m).toContain("Nothing was sent.");
  });

  it("refuses a config for another port on the same host, so a throwaway demo cannot reach the server you use", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": configText(`https://127.0.0.1:${port + 5}`, A.ca, A.leaf, A.leafKey) });
    const m = await message(reporterFor([], { url: url(), env: h.env }));
    expect(m).toContain(`127.0.0.1:${port + 5}`);
    expect(m).toContain(`whose reporter port would be 127.0.0.1:${port}`);
    expect(m).toContain("--reporter-url");
    expect(m).toContain("Nothing was sent.");
  });

  it("takes --reporter-url as the address to report to, whatever the config names", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": configText("https://127.0.0.1:1", A.ca, A.leaf, A.leafKey) });
    const c = await reporterFor(["--reporter-url", `https://127.0.0.1:${port}`], { url: "http://127.0.0.1:7", env: h.env });
    expect((await c.call("GET", "/")).body).toMatchObject({ ok: true, who: "leaf-a" });
    c.close();
    expect(await message(reporterFor(["--reporter-url", "http://127.0.0.1:1"], { url: url(), env: h.env }))).toContain("not an https address");
    expect(await message(reporterFor(["--reporter-url", "nonsense"], { url: url(), env: h.env }))).toContain("not an https address");
  });

  it("treats the loopback names as one host", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": configText(`https://localhost:${port}`, A.ca, A.leaf, A.leafKey) });
    const c = await reporterFor([], { url: url(), env: h.env });
    expect(c.user).toBe("Dana");
    c.close();
  });

  it("sends nothing in any of these cases", () => {
    expect(before()).toBe(connections);
  });

  it("asks for --url with --open", async () => {
    expect(await message(reporterFor(["--open"], { env: {} }))).toContain("--open needs --url");
  });
});

describe("reporter-call: the connection", () => {
  it("reports with the person's certificate, and answers status and parsed body", async () => {
    const h = homeWith({ "reporter-config-Dana-1800000000.pem": good() });
    const c = await reporterFor([], { url: url(), env: h.env, keepAlive: true, timeoutMs: 5000 });
    expect(c.user).toBe("Dana");
    expect(c.open).toBe(false);
    const r = await c.call("POST", "/api/fleet/report", { a: 1 });
    expect(r).toEqual({ status: 200, body: { ok: true, who: "leaf-a", sent: { a: 1 } } });
    c.close();
  });

  it("uses the config --config names", async () => {
    const f = path.join(work, "flagged.pem");
    fs.writeFileSync(f, good().replace("Dana", "Flagged"), { mode: 0o600 });
    const c = await reporterFor(["--config", f], { url: url(), env: homeWith({}).env });
    expect(c.user).toBe("Flagged");
  });

  it("says the server's CA did not issue the certificate, once, and sends nothing more", async () => {
    // The server's certificate is from CA A; this config trusts only CA B.
    const f = path.join(work, "wrong-ca.pem");
    fs.writeFileSync(f, configText(`https://127.0.0.1:${port}`, B.ca, B.leaf, B.leafKey), { mode: 0o600 });
    const c = await reporterFor(["--config", f], { url: url(), env: homeWith({}).env });
    const m = await message(c.call("POST", "/api/fleet/report", {}));
    expect(m).toContain(`127.0.0.1:${port} did not accept the reporter certificate`);
    expect(m).toContain(f);
    expect(m).toContain("this server's CA did not issue that certificate");
    expect(m).toContain("--config <file>");
    expect(m).toContain("--open");
    expect(m).toContain("It was not retried.");
    const seen = connections;
    expect(await message(c.call("GET", "/x"))).toBe(m);
    expect(connections).toBe(seen);
  });

  it("says the same when the server turns the person's certificate away", async () => {
    // The config trusts CA A (the server's) but its person certificate is from CA B, which the server does not trust.
    const f = path.join(work, "wrong-leaf.pem");
    fs.writeFileSync(f, configText(`https://127.0.0.1:${port}`, A.ca, B.leaf, B.leafKey), { mode: 0o600 });
    const c = await reporterFor(["--config", f], { url: url(), env: homeWith({}).env });
    const m = await message(c.call("POST", "/api/fleet/report", {}));
    expect(m).toContain("did not accept the reporter certificate");
    expect(m).toContain("It was not retried.");
  });

  it("passes any other connection error on as it is", async () => {
    const dead = https.createServer();
    await new Promise<void>((r) => dead.listen(0, "127.0.0.1", r));
    const p = (dead.address() as AddressInfo).port;
    await new Promise<void>((r) => dead.close(() => r()));
    const c = reporterClient(configText(`https://127.0.0.1:${p}`, A.ca, A.leaf, A.leafKey));
    await expect(c.call("GET", "/")).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("gives up on a server that does not answer, when a timeout is set", async () => {
    const silent = http.createServer(() => {});
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    const p = (silent.address() as AddressInfo).port;
    const c = openClient(`http://127.0.0.1:${p}`, { timeoutMs: 50 });
    await expect(c.call("GET", "/")).rejects.toThrow("no answer in 50 ms");
    silent.closeAllConnections();
    await new Promise<void>((r) => silent.close(() => r()));
  });
});

describe("reporter-call: --open, a server with no sign-in", () => {
  it("reports over plain HTTP with no certificate", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const open = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers["x-podium-token"] ?? null, body: body ? JSON.parse(body) : null });
        res.end("not json");
      });
    });
    await new Promise<void>((r) => open.listen(0, "127.0.0.1", r));
    const p = (open.address() as AddressInfo).port;
    // No config exists anywhere, and none is needed.
    const c = await reporterFor(["--open"], { url: `http://127.0.0.1:${p}`, env: homeWith({}).env });
    expect(c.open).toBe(true);
    expect(c.user).toBeNull();
    expect(await c.call("POST", "/api/fleet/report", { v: 1 })).toEqual({ status: 200, body: "not json" });
    expect(await c.call("GET", "/api/fleet/state")).toEqual({ status: 200, body: "not json" });
    expect(seen).toEqual([{ method: "POST", url: "/api/fleet/report", auth: null, body: { v: 1 } }, { method: "GET", url: "/api/fleet/state", auth: null, body: null }]);
    c.close();
    await new Promise<void>((r) => open.close(() => r()));
  });
});

describe("reporter-call: exitOnSetupError", () => {
  it("prints a setup error and exits 2, and throws anything else again", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => {
      throw new Error("exit");
    }) as never);
    expect(() => exitOnSetupError(new ReporterSetupError("explained"))).toThrow("exit");
    expect(err).toHaveBeenCalledWith("explained");
    expect(exit).toHaveBeenCalledWith(2);
    expect(() => exitOnSetupError(new Error("other"))).toThrow("other");
    err.mockRestore();
    exit.mockRestore();
  });
});
