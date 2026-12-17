// hookCommand.mjs: the command a Claude Code settings hook runs to post its event over mutual TLS (#686, DECISIONS 85). It runs against a
// real local https server that asks for a client certificate, with certificates made by `openssl` as client.node.test.ts does.
import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import type { AddressInfo, Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, test } from "claude-code/testing";
import { BUDGET_MS, HOOK_PATH, main, runHook } from "./hookCommand.mjs";
import { parseConfig } from "./config.mjs";

const made: string[] = [];
process.on("exit", () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "podium-hook-"));
  made.push(d);
  return d;
};
const DAY = 86_400_000;
const POSIX = process.platform !== "win32";

const work = tmp();
const run = (...a: string[]) => execFileSync("openssl", a, { cwd: work, stdio: "pipe" });
const read = (n: string) => fs.readFileSync(path.join(work, n), "utf8");
fs.writeFileSync(path.join(work, "ca.cnf"), "[v3_ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n");
fs.writeFileSync(path.join(work, "leaf.cnf"), "[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\n");
fs.writeFileSync(path.join(work, "serving.cnf"), "[v3]\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n");
for (const n of ["ca", "serving", "leaf"]) run("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", `${n}.key`);
run("req", "-new", "-x509", "-key", "ca.key", "-subj", "/CN=Podium CA/O=podium", "-config", "ca.cnf", "-extensions", "v3_ca", "-days", "3650", "-out", "ca.crt");
let serial = 2000;
function issue(out: string, subj: string, ext: string, days: number, key = out.replace(/\.crt$/, ""), pub = ""): void {
  if (!pub) run("pkey", "-in", `${key}.key`, "-pubout", "-out", `${key}.pub`);
  run("x509", "-new", "-force_pubkey", pub || `${key}.pub`, "-subj", subj, "-CA", "ca.crt", "-CAkey", "ca.key", "-set_serial", String(serial++), "-days", String(days), "-extfile", ext, "-extensions", "v3", "-out", out);
}
issue("serving.crt", "/CN=localhost", "serving.cnf", 90);
issue("leaf.crt", "/CN=pdm_a1b2c3d4e5f6/O=podium", "leaf.cnf", 90);
const CA = read("ca.crt");
const SERVING = { cert: read("serving.crt"), key: read("serving.key") };
const LEAF = { cert: read("leaf.crt"), key: read("leaf.key") };
const signFor = (spki: string, days: number): string => {
  const pub = path.join(work, `renew-${serial}.pub`);
  fs.writeFileSync(pub, spki);
  const out = `renewed-${serial}.crt`;
  issue(out, "/CN=pdm_a1b2c3d4e5f6/O=podium", "leaf.cnf", days, "", pub);
  return read(out);
};

const SECRET = /BEGIN|PRIVATE|MII[A-Za-z0-9+/]{20}/;
/** A reporter config as the server writes it: the headers, then the CA, the person's certificate and the key. */
const configText = (server: string) => `# podium-reporter-config v1\n# user: Dana Lee\n# server: ${server}\n# issued-at: x ${Math.floor(Date.now() / 1000)}\n${CA}${LEAF.cert}${LEAF.key}`;
function writeConfig(dir: string, name: string, server: string, mode = 0o600): string {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, name);
  fs.writeFileSync(f, configText(server), { mode });
  fs.chmodSync(f, mode);
  return f;
}

interface Hit {
  method?: string;
  url?: string;
  body: string;
  peer: string | null;
}
/** An https server that asks for a client certificate signed by `CA`; `answer` decides the reply to each request. */
async function upstream<T>(answer: (hit: Hit, res: import("node:http").ServerResponse) => void, body: (url: string, hits: Hit[]) => Promise<T>): Promise<T> {
  const hits: Hit[] = [];
  const sockets = new Set<Socket>();
  const server = https.createServer({ cert: SERVING.cert, key: SERVING.key, ca: [CA], requestCert: true, rejectUnauthorized: true }, (req, res) => {
    const raw = (req.socket as unknown as { getPeerCertificate: () => { raw?: Buffer } }).getPeerCertificate().raw;
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (c) => (text += c));
    req.on("end", () => {
      const hit: Hit = { method: req.method, url: req.url, body: text, peer: raw ? new X509Certificate(raw).fingerprint256 : null };
      hits.push(hit);
      answer(hit, res);
    });
  });
  server.on("connection", (s: Socket) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    return await body(`https://127.0.0.1:${(server.address() as AddressInfo).port}`, hits);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
const ok = (hit: Hit, res: import("node:http").ServerResponse) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
};

/** Runs the command with `env` and a home folder, collecting what it wrote to stderr. */
async function hook(env: Record<string, string>, home: string, body = '{"hook_event_name":"Stop","session_id":"s1"}', extra: { budgetMs?: number } = {}) {
  const err: string[] = [];
  const code = await runHook({ body, env, home, err: (t: string) => err.push(t), ...extra });
  return { code, err: err.join("") };
}

describe("hookCommand.mjs: posting the event", () => {
  test("posts the event as it came over mutual TLS, as the person in the certificate, and prints nothing", async () => {
    await upstream(ok, async (url, hits) => {
      const file = writeConfig(tmp(), "reporter.pem", url);
      const r = await hook({ PODIUM_REPORTER_CONFIG: file }, tmp());
      expect(r).toEqual({ code: 0, err: "" });
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ method: "POST", url: HOOK_PATH, body: '{"hook_event_name":"Stop","session_id":"s1"}' });
      expect(hits[0]!.peer).toBe(new X509Certificate(LEAF.cert).fingerprint256);
    });
  });

  test("finds the newest config file in ~/.podium the way the reporter does", async () => {
    await upstream(ok, async (url, hits) => {
      const home = tmp();
      writeConfig(path.join(home, ".podium"), "reporter-config-dana-1000.pem", "https://127.0.0.1:1");
      writeConfig(path.join(home, ".podium"), "reporter-config-dana-2000.pem", url);
      const r = await hook({}, home);
      expect(r.code).toBe(0);
      expect(hits).toHaveLength(1);
    });
  });

  test("renews a certificate with 30 days or fewer left, then posts with the new one", async () => {
    let renewals = 0;
    await upstream(
      (hit, res) => {
        if (hit.url !== "/api/reporter/renew") return ok(hit, res);
        renewals++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ cert: signFor(JSON.parse(hit.body).publicKey, 365) }));
      },
      async (url, hits) => {
        const file = writeConfig(tmp(), "reporter.pem", url);
        // 90 days issued, so 120 days left of a 90-day certificate counts as due
        const r = await hook({ PODIUM_REPORTER_CONFIG: file, PODIUM_RENEW_BEFORE_SECONDS: String(120 * 86400) }, tmp());
        expect(r).toEqual({ code: 0, err: "" });
        expect(renewals).toBe(1);
        const renewed = parseConfig(fs.readFileSync(file, "utf8"));
        const post = hits.find((h) => h.url === HOOK_PATH)!;
        expect(post.peer).toBe(new X509Certificate(renewed.cert).fingerprint256);
        expect(post.peer).not.toBe(new X509Certificate(LEAF.cert).fingerprint256);
        if (POSIX) expect(fs.statSync(file).mode & 0o777).toBe(0o600);
      },
    );
  });

  test("says so on stderr and still exits 0 when there is no config file, the server is down, the file is unreadable or the answer is an error", async () => {
    const none = await hook({}, tmp());
    expect(none.code).toBe(0);
    expect(none.err).toMatch(/no reporter config file/i);

    const named = await hook({ PODIUM_REPORTER_CONFIG: path.join(tmp(), "missing.pem") }, tmp());
    expect(named.code).toBe(0);
    expect(named.err).toMatch(/PODIUM_REPORTER_CONFIG/);

    const off = await hook({ PODIUM_REPORTER_CONFIG: "none" }, tmp());
    expect(off.code).toBe(0);
    expect(off.err).toMatch(/PODIUM_REPORTER_CONFIG=none/);

    const down = writeConfig(tmp(), "reporter.pem", "https://127.0.0.1:1");
    const r = await hook({ PODIUM_REPORTER_CONFIG: down }, tmp());
    expect(r.code).toBe(0);
    expect(r.err).toMatch(/podium-hook:.*(ECONNREFUSED|connect)/i);

    if (POSIX) {
      const open = writeConfig(tmp(), "open.pem", "https://127.0.0.1:1", 0o644);
      const p = await hook({ PODIUM_REPORTER_CONFIG: open }, tmp());
      expect(p.code).toBe(0);
      expect(p.err).toMatch(/CONFIG_PERMISSIONS/);
    }

    await upstream(
      (hit, res) => {
        res.writeHead(409, { "content-type": "application/json" });
        res.end('{"error":"that session belongs to someone else"}');
      },
      async (url) => {
        const e = await hook({ PODIUM_REPORTER_CONFIG: writeConfig(tmp(), "reporter.pem", url) }, tmp());
        expect(e.code).toBe(0);
        expect(e.err).toMatch(/409/);
      },
    );
    for (const text of [none.err, named.err, r.err]) expect(text).not.toMatch(SECRET);
  });

  test("names an expired certificate, sends nothing and never prints key material", async () => {
    await upstream(ok, async (url, hits) => {
      const file = writeConfig(tmp(), "reporter.pem", url);
      const real = Date.now;
      Date.now = () => real() + 200 * DAY;
      let r;
      try {
        r = await hook({ PODIUM_REPORTER_CONFIG: file }, tmp());
      } finally {
        Date.now = real;
      }
      expect(r.code).toBe(0);
      expect(r.err).toMatch(/expired/i);
      expect(r.err).not.toMatch(SECRET);
      expect(hits).toHaveLength(0);
    });
  });

  test("the whole command keeps to 3 seconds: a synchronous hook holds the person's turn for that long", () => {
    expect(BUDGET_MS).toBe(3000);
  });

  test("gives up inside its time budget when the server does not answer, and exits 0", async () => {
    await upstream(
      () => undefined,
      async (url) => {
        const started = Date.now();
        const r = await hook({ PODIUM_REPORTER_CONFIG: writeConfig(tmp(), "reporter.pem", url) }, tmp(), "{}", { budgetMs: 300 });
        expect(r.code).toBe(0);
        expect(r.err).toMatch(/gave up/);
        expect(Date.now() - started).toBeLessThan(5000);
      },
    );
  });

  test("scrubs a PEM block out of anything it says", async () => {
    const r: string[] = [];
    const code = await runHook({
      body: "{}",
      env: { PODIUM_REPORTER_CONFIG: writeConfig(tmp(), "reporter.pem", "https://127.0.0.1:1") },
      home: tmp(),
      err: (t: string) => r.push(t),
      createClient: () => {
        throw new Error(`broken ${LEAF.key}`);
      },
    });
    expect(code).toBe(0);
    expect(r.join("")).toMatch(/removed/);
    expect(r.join("")).not.toMatch(SECRET);
  });
});

describe("hookCommand.mjs: main", () => {
  const run1 = async (argv: string[], stdin: string, env: Record<string, string>, tty = false) => {
    const out: string[] = [];
    const err: string[] = [];
    const input = Object.assign(Readable.from([stdin]), { isTTY: tty });
    const code = await main({ argv, stdin: input, env, home: tmp(), out: (t: string) => out.push(t), err: (t: string) => err.push(t) });
    return { code, out: out.join(""), err: err.join("") };
  };

  test("reads the event from stdin and posts it", async () => {
    await upstream(ok, async (url, hits) => {
      const file = writeConfig(tmp(), "reporter.pem", url);
      const r = await run1([], '{"a":1}', { PODIUM_REPORTER_CONFIG: file });
      expect(r).toEqual({ code: 0, out: "", err: "" });
      expect(hits.map((h) => h.body)).toEqual(['{"a":1}']);
    });
  });

  test("--help prints the usage on stdout; a terminal with no event prints it on stderr; neither posts", async () => {
    const h = await run1(["--help"], "", {});
    expect(h.code).toBe(0);
    expect(h.out).toMatch(/PODIUM_REPORTER_CONFIG/);
    const t = await run1([], "", {}, true);
    expect(t.code).toBe(0);
    expect(t.out).toBe("");
    expect(t.err).toMatch(/settings\.json/);
  });

  test("an empty or oversized event is not posted", async () => {
    await upstream(ok, async (url, hits) => {
      const env = { PODIUM_REPORTER_CONFIG: writeConfig(tmp(), "reporter.pem", url) };
      expect((await run1([], "", env)).err).toMatch(/no event/i);
      expect((await run1([], "x".repeat(3 * 1024 * 1024), env)).err).toMatch(/too large/i);
      expect(hits).toHaveLength(0);
    });
  });
});
