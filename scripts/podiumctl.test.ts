import { execFile, spawn, spawnSync } from "node:child_process";
import crypto, { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import * as modContexts from "../plugin/core/tls/contexts.ts";
import { storageSpec } from "../server/src/storage/index.ts";
import { parseConfigHeaders } from "../plugin/core/tls/reporterConfig.ts";
import { versionLabel } from "../plugin/core/versionLabel.ts";
import {
  bootUnitStale, credentialCounts, credentialLine, firstPersonHint, buildId, changeContexts, configHeaders, dbLabel, isNetworkDb, parseContexts, serializeContexts, containerRunArgs, ENGINES, gitBuild, buildFile, nightlyBuild, launchdPlist, maskConfig, OWN_KEYS, RETIRED_KEYS, parseArgs, parseEnvFile, PASSTHROUGH, resolveConfig, serializeEnv, serverEnv, sqliteFile, standaloneDataDir, stableNodePath, systemdUnit, tlsStorageWarning, tlsRefusal, containerStartVerdict, backupData, dataFiles, dataRunArgs, dataTarget, releaseCheck, restoreData, versionLabel as podiumctlLabel, objectNames, checkoutLabels, readCheckout,
  DB_IMAGES, DB_SETTINGS, DB_LABEL, dbRunArgs, managedServerArgs, managedUrl, scramVerifier, pgRoleSql,
  dumpLooksLike, lastLine, imageMajor, pgVersionArgs,
// @ts-expect-error bin/podiumctl has no extension, so tsc cannot find it; vitest loads it as ESM
} from "../bin/podiumctl";

const BIN = path.join(__dirname, "..", "bin", "podiumctl");
function ctl(home: string, ...args: string[]) {
  return spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home } });
}

describe("podiumctl url (#676)", () => {
  it.each([["0.0.0.0", "http://127.0.0.1:4391"], ["::", "http://127.0.0.1:4391"], ["::1", "http://[::1]:4391"], ["myhost.local", "http://myhost.local:4391"]])("calls a %s bind on %s", (bind, url) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      expect(ctl(home, "url", "--mode", "standalone", "--bind", bind, "--port", "4391").stdout.trim()).toBe(url);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("podiumctl parsing", () => {
  it("splits command, args and flags", () => {
    expect(parseArgs(["logs", "-f", "--tail", "5", "--mode=standalone"])).toEqual({
      cmd: "logs", args: [], flags: { follow: true, tail: "5", mode: "standalone" },
    });
    expect(parseArgs(["config", "set", "A=b"]).args).toEqual(["set", "A=b"]);
    expect(() => parseArgs(["start", "--port"])).toThrow(/needs a value/);
  });

  it("round-trips the env file and keeps '=' inside values", () => {
    const obj = { PODIUM_TOKEN: "abc=def", PODIUMCTL_PORT: "4400" };
    expect(parseEnvFile(serializeEnv(obj))).toEqual(obj);
  });
});

describe("podiumctl config", () => {
  it("applies defaults, then file values, then flags", () => {
    expect(resolveConfig({}, {}, ["podman"])).toMatchObject({ mode: "container", port: 4317, bind: "127.0.0.1" });
    expect(resolveConfig({}, {}, []).mode).toBe("standalone");
    expect(resolveConfig({ PODIUMCTL_PORT: "5000" }, {}).port).toBe(5000);
    expect(resolveConfig({ PODIUMCTL_PORT: "5000" }, { port: "6000" }).port).toBe(6000);
  });

  it("rejects bad mode, engine and port", () => {
    expect(() => resolveConfig({}, { mode: "docker" })).toThrow(/mode/);
    expect(() => resolveConfig({}, { engine: "nerdctl" })).toThrow(/engine must be podman or docker/);
    expect(() => resolveConfig({ PODIUMCTL_ENGINE: "lxc" })).toThrow(/engine/);
    expect(() => resolveConfig({}, { port: "99999" })).toThrow(/port/);
  });

  it("keeps an empty token (auth off) distinct from no token", () => {
    expect(resolveConfig({ PODIUM_TOKEN: "" }).token).toBe("");
    expect(resolveConfig({}).token).toBeUndefined();
  });
});

describe("podiumctl container engine", () => {
  it("prefers podman, then docker, among the installed engines", () => {
    expect(ENGINES).toEqual(["podman", "docker"]);
    expect(resolveConfig({}, {}, ["podman", "docker"]).engine).toBe("podman");
    expect(resolveConfig({}, {}, ["docker"])).toMatchObject({ mode: "container", engine: "docker" });
    expect(resolveConfig({}, {}, []).engine).toBeUndefined();
  });

  it("uses a saved engine over the detected one, and a flag over both", () => {
    expect(resolveConfig({ PODIUMCTL_ENGINE: "docker" }, {}, ["podman", "docker"]).engine).toBe("docker");
    expect(resolveConfig({ PODIUMCTL_ENGINE: "docker" }, { engine: "podman" }, ["podman", "docker"]).engine).toBe("podman");
    expect(resolveConfig({ PODIUMCTL_ENGINE: "" }, {}, ["docker"]).engine).toBe("docker");
  });

  it("maps host.docker.internal to this machine under docker only", () => {
    const docker = resolveConfig({}, {}, ["docker"]);
    const args = containerRunArgs(docker, []);
    expect(args.slice(args.indexOf("--add-host"), args.indexOf("--add-host") + 2)).toEqual(["--add-host", "host.docker.internal:host-gateway"]);
    expect(containerRunArgs(resolveConfig({}, {}, ["podman"]), [])).not.toContain("--add-host");
  });

  it("checks health on /api/health, not on the whole fleet state (#767)", () => {
    const args = containerRunArgs(resolveConfig({}, {}, ["podman"]), []);
    const cmd = args[args.indexOf("--health-cmd") + 1];
    expect(cmd).toContain("/api/health");
    expect(cmd).not.toContain("/api/fleet/state");
    // podiumctl's own healthy() (used by `health`, `status` and the start wait) calls the same light route.
    const src = fs.readFileSync(path.join(__dirname, "..", "bin", "podiumctl"), "utf8");
    const healthy = src.slice(src.indexOf("async function healthy("), src.indexOf("async function waitHealthy("));
    expect(healthy).toContain("}/api/health");
    expect(healthy).not.toContain("/api/fleet/state");
  });

  it("keeps .dockerignore the same as .containerignore, so a docker build leaves out the same files", () => {
    const rules = (f: string) => fs.readFileSync(path.join(__dirname, "..", f), "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(rules(".dockerignore")).toEqual(rules(".containerignore"));
  });

  it("can be set with `config set` and refuses an unknown one", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      expect(ctl(home, "config", "set", "PODIUMCTL_ENGINE=docker").status).toBe(0);
      expect(ctl(home, "config", "--mode", "container").stdout).toContain("engine=docker");
      const r = ctl(home, "config", "set", "PODIUMCTL_ENGINE=nerdctl");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/engine must be/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("fails clearly in container mode when neither engine is installed", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      // An empty PATH hides both engines.
      const r = spawnSync(process.execPath, [BIN, "logs", "--mode", "container"], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home, PATH: home } });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("neither podman nor docker is installed");
      const st = spawnSync(process.execPath, [BIN, "status", "--mode", "container"], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home, PATH: home } });
      expect(st.status).toBe(3);
      expect(st.stdout).toContain("engine:   none");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("podiumctl with both engines installed", () => {
  // Stand-in engines on an otherwise empty PATH: `inspect` says whether each one runs a podium container.
  function fakeEngines(home: string, engines: Record<string, { running?: boolean; info?: string }>) {
    for (const [name, { running, info }] of Object.entries(engines)) {
      const file = path.join(home, name);
      fs.writeFileSync(file, `#!/bin/sh
case "$1" in
  --version) exit 0 ;;
  info) ${info ? `echo "${info}" >&2; exit 1` : "exit 0"} ;;
  container) ${running ? 'echo "running healthy"; exit 0' : "exit 1"} ;;
  *) exit 1 ;;
esac
`);
      fs.chmodSync(file, 0o755);
    }
  }
  const run = (home: string, ...args: string[]) =>
    spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home, PATH: home } });

  it("refuses a start under one engine while the other runs the container, and names it", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      fakeEngines(home, { podman: { running: true }, docker: {} });
      const r = run(home, "start", "--mode", "container", "--engine", "docker");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("already running under podman");
      expect(r.stderr).toContain("podiumctl stop --engine podman");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("points a stop at the engine that runs the container", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      fakeEngines(home, { podman: { running: true }, docker: {} });
      const r = run(home, "stop", "--mode", "container", "--engine", "docker");
      expect(r.stdout).toContain("Not running under docker");
      expect(r.stdout).toContain("podiumctl stop --engine podman");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("shows why `docker info` failed, such as a socket the user cannot open", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      fakeEngines(home, { docker: { info: "permission denied while trying to connect to the docker API at unix:///var/run/docker.sock" } });
      const r = run(home, "logs", "--mode", "container");
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("permission denied while trying to connect");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("podiumctl config set and unset with several arguments (#156)", () => {
  const read = (home: string) => parseEnvFile(fs.readFileSync(path.join(home, "config.env"), "utf8")) as Record<string, string>;
  function withHome(body: (home: string) => void) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try { body(home); } finally { fs.rmSync(home, { recursive: true, force: true }); }
  }

  it("sets one pair", () => withHome((home) => {
    expect(ctl(home, "config", "set", "PODIUMCTL_PORT=4410").status).toBe(0);
    expect(read(home)).toEqual({ PODIUMCTL_PORT: "4410" });
  }));

  it("sets each pair when given two", () => withHome((home) => {
    const r = ctl(home, "config", "set", "PODIUM_LOG_FORMAT=json", "PODIUM_LOG_SHIP_URL=http://host:9428");
    expect(r.status).toBe(0);
    expect(read(home)).toEqual({ PODIUM_LOG_FORMAT: "json", PODIUM_LOG_SHIP_URL: "http://host:9428" });
  }));

  it("keeps '=' and spaces inside a quoted value", () => withHome((home) => {
    expect(ctl(home, "config", "set", "PODIUM_LOG_SHIP_HEADERS=Authorization=Basic a b==").status).toBe(0);
    expect(read(home)).toEqual({ PODIUM_LOG_SHIP_HEADERS: "Authorization=Basic a b==" });
  }));

  it("fails on an argument with no '=' and leaves the file unchanged", () => withHome((home) => {
    expect(ctl(home, "config", "set", "PODIUMCTL_PORT=4410").status).toBe(0);
    const before = fs.readFileSync(path.join(home, "config.env"), "utf8");
    const r = ctl(home, "config", "set", "PODIUM_LOG_FORMAT=json", "PODIUM_LOG_SHIP_URL");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/usage/);
    expect(fs.readFileSync(path.join(home, "config.env"), "utf8")).toBe(before);
  }));

  it("fails on one unknown key among several and leaves the file unchanged", () => withHome((home) => {
    const r = ctl(home, "config", "set", "PODIUM_LOG_FORMAT=json", "NOPE=1");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/unknown key "NOPE"/);
    expect(fs.existsSync(path.join(home, "config.env"))).toBe(false);
  }));

  it("fails with a usage message when no pair is given", () => withHome((home) => {
    const r = ctl(home, "config", "set");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/usage/);
  }));

  it("unsets several keys", () => withHome((home) => {
    expect(ctl(home, "config", "set", "PODIUM_LOG_FORMAT=json", "PODIUMCTL_PORT=4410").status).toBe(0);
    expect(ctl(home, "config", "unset", "PODIUM_LOG_FORMAT", "PODIUMCTL_PORT").status).toBe(0);
    expect(read(home)).toEqual({});
  }));
});

describe("podiumctl with a retired ANTHROPIC_ADMIN_API_KEY left in the config", () => {
  function homeWithOldKey() {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    fs.writeFileSync(path.join(home, "config.env"), "PODIUMCTL_PORT=4400\nANTHROPIC_ADMIN_API_KEY=sk-ant-admin-old\n");
    return home;
  }

  it("is ignored by the server settings", () => {
    const cfg = resolveConfig({ PODIUMCTL_PORT: "4400", ANTHROPIC_ADMIN_API_KEY: "sk-ant-admin-old" });
    expect(cfg.port).toBe(4400);
    expect(serverEnv(cfg, true)).not.toHaveProperty("ANTHROPIC_ADMIN_API_KEY");
  });

  it("still shows the config and lets the old key be unset", () => {
    const home = homeWithOldKey();
    try {
      expect(ctl(home, "config").status).toBe(0);
      const r = ctl(home, "config", "unset", "ANTHROPIC_ADMIN_API_KEY");
      expect(r.status).toBe(0);
      expect(fs.readFileSync(path.join(home, "config.env"), "utf8")).not.toContain("ANTHROPIC_ADMIN_API_KEY");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses to set the retired key again, and says why", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      const r = ctl(home, "config", "set", "ANTHROPIC_ADMIN_API_KEY=x");
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/no longer used/);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("podiumctl command construction", () => {
  const cfg = resolveConfig({ PODIUM_TOKEN: "s3cret", STALE_AFTER_MS: "9000" }, { port: "4400" });

  it("never puts the token on the container engine's command line", () => {
    const env = serverEnv(cfg, true);
    const args = containerRunArgs(cfg, Object.keys(env));
    expect(args.join(" ")).not.toContain("s3cret");
    expect(args).toContain("PODIUM_TOKEN");
    expect(args).toContain("127.0.0.1:4400:4317");
    expect(env).toMatchObject({ HOST: "0.0.0.0", PORT: "4317", PODIUM_DB: "/data/podium.sqlite", STALE_AFTER_MS: "9000" });
  });

  it("passes a database on the network into the container and needs no /data/podium.sqlite (#822)", () => {
    const pg = resolveConfig({ PODIUM_TOKEN: "t", PODIUM_DB: "postgres://podium:hunter2@db.lan:5432/podium" });
    const env = serverEnv(pg, true);
    expect(env).toMatchObject({ PODIUM_DB: "postgres://podium:hunter2@db.lan:5432/podium", PODIUM_DATA_DIR: "/data" });
    const args = containerRunArgs(pg, Object.keys(env));
    expect(args).toContain("PODIUM_DB");
    expect(args.join(" ")).not.toContain("hunter2");
    // A SQLite path or sqlite:// names a host file the container cannot see: the container keeps its own.
    expect(serverEnv(resolveConfig({ PODIUM_DB: "/home/me/x.sqlite" }), true)).toMatchObject({ PODIUM_DB: "/data/podium.sqlite", PODIUM_DATA_DIR: "/data" });
    expect(serverEnv(resolveConfig({ PODIUM_DB: "sqlite:///x.db" }), true).PODIUM_DB).toBe("/data/podium.sqlite");
    expect(serverEnv(resolveConfig({}), true)).toMatchObject({ PODIUM_DB: "/data/podium.sqlite", PODIUM_DATA_DIR: "/data" });
  });

  it("passes the database and the data folder to a standalone server (#822)", () => {
    const pg = resolveConfig({ PODIUM_DB: "postgres://u:p@db.lan/podium", PODIUM_DATA_DIR: "/srv/podium" }, { mode: "standalone" });
    expect(serverEnv(pg, false)).toMatchObject({ PODIUM_DB: "postgres://u:p@db.lan/podium", PODIUM_DATA_DIR: "/srv/podium" });
    expect(serverEnv(resolveConfig({}, { mode: "standalone" }), false)).not.toHaveProperty("PODIUM_DATA_DIR");
  });

  it("never prints a character of a password that breaks the URL's authority (#822)", () => {
    const cases: Array<[string, string]> = [
      ["postgres://podium:pa#ss@db.lan:5432/podium", "pa#ss"],
      ["postgres://u:p?x@h/d", "p?x"],
      ["postgres://u:a/b@h/d", "a/b"],
      ["postgres://u:1?zq@h/d", "zq"],
    ];
    for (const [url, secret] of cases) {
      const label = dbLabel(url);
      const masked = (maskConfig({ PODIUM_DB: url }) as Record<string, string>).PODIUM_DB;
      for (const out of [label, masked]) {
        expect(out).toContain("(hidden)");
        for (const part of [secret, ...secret.split(/[#?/%]/).filter((s) => s.length > 1), "podium:", "u:"]) expect(out).not.toContain(part);
      }
      expect(label).toBe(`${url.split("://")[0]}://(hidden)`);
      expect(masked).toBe(label);
    }
    expect(dbLabel("postgres://podium@db.lan/podium")).toBe("db.lan/podium");
    expect(dbLabel("postgres://db.lan:5432/podium")).toBe("db.lan:5432/podium");
    expect(dbLabel("postgres://u:p@[::1]:5432/d")).toBe("[::1]:5432/d");
    expect(dbLabel("not a url://")).toBe("not a url://");
    expect(dbLabel("postgres://")).toBe("postgres://(hidden)");
  });

  it("puts a standalone server's data folder beside a SQLite file, with or without sqlite://, and under the home for the network (#822)", () => {
    expect(standaloneDataDir("sqlite:///home/u/data/p.sqlite", "/h")).toBe("/home/u/data");
    expect(standaloneDataDir("/home/u/data/p.sqlite", "/h")).toBe("/home/u/data");
    expect(standaloneDataDir("sqlite://:memory:", "/h")).toBe(".");
    expect(standaloneDataDir(":memory:", "/h")).toBe(".");
    expect(standaloneDataDir("postgres://u:p@db.lan/podium", "/h")).toBe("/h/data");
    expect(sqliteFile("sqlite:///a/b.db")).toBe("/a/b.db");
    expect(sqliteFile("/a/b.db")).toBe("/a/b.db");
  });

  it("shows a database on the network by host:port/dbname only (#822)", () => {
    expect(dbLabel("postgres://podium:hunter2@db.lan:5432/podium")).toBe("db.lan:5432/podium");
    expect(dbLabel("postgresql://u:p@db.lan/x?sslmode=require")).toBe("db.lan/x");
    expect(dbLabel("/data/podium.sqlite")).toBe("/data/podium.sqlite");
    expect(dbLabel(undefined)).toBe("");
    expect(dbLabel("postgres://u:p@[bad")).toBe("postgres://(hidden)");
    expect(isNetworkDb("sqlite://x.db")).toBe(false);
    expect(isNetworkDb("x.db")).toBe(false);
    expect(isNetworkDb("postgres://h/d")).toBe(true);
    // MariaDB (#823) is a database on the network the same way: passed through, labelled by host:port/dbname, its password hidden.
    expect(isNetworkDb("mariadb://h/d")).toBe(true);
    expect(dbLabel("mariadb://podium:hunter2@db.lan:3306/podium")).toBe("db.lan:3306/podium");
    expect(JSON.stringify(maskConfig({ PODIUM_DB: "mariadb://podium:hunter2@db.lan:3306/podium" }))).not.toContain("hunter2");
    expect(serverEnv(resolveConfig({ PODIUM_TOKEN: "t", PODIUM_DB: "mariadb://u:p@db.lan:3306/podium" }), true)).toMatchObject({ PODIUM_DB: "mariadb://u:p@db.lan:3306/podium", PODIUM_DATA_DIR: "/data" });
    const shown = maskConfig({ PODIUM_DB: "postgres://podium:hunter2@db.lan:5432/podium" }) as Record<string, string>;
    expect(JSON.stringify(shown)).not.toContain("hunter2");
    expect(shown.PODIUM_DB).toContain("db.lan:5432/podium");
    expect((maskConfig({ PODIUM_DB: "/x.db" }) as Record<string, string>).PODIUM_DB).toBe("/x.db");
  });

  it("runs the container with no capabilities and no way to gain privileges (#249)", () => {
    const args = containerRunArgs(cfg, Object.keys(serverEnv(cfg, true)));
    const at = args.indexOf("--cap-drop");
    expect(at).toBeGreaterThan(-1);
    expect(args[at + 1]).toBe("ALL");
    const sec = args.indexOf("--security-opt");
    expect(sec).toBeGreaterThan(-1);
    expect(args[sec + 1]).toBe("no-new-privileges");
  });

  it("gives a containerised server the host's timezone so its day starts at the host's midnight (#139)", () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(serverEnv(cfg, true).TZ).toBe(zone);
    expect(containerRunArgs(cfg, Object.keys(serverEnv(cfg, true)))).toContain("TZ");
    // A TZ set in the config wins, and a standalone server already runs in the host's zone.
    expect(serverEnv(resolveConfig({ TZ: "Europe/Berlin" }), true).TZ).toBe("Europe/Berlin");
    expect(serverEnv(cfg, false)).not.toHaveProperty("TZ");
  });

  it("tells a containerised server the host's home, by name only, and leaves standalone alone", () => {
    const env = serverEnv(cfg, true);
    expect(env.PODIUM_HOST_HOME).toBe(os.homedir());
    expect(containerRunArgs(cfg, Object.keys(env))).toContain("PODIUM_HOST_HOME");
    expect(containerRunArgs(cfg, Object.keys(env)).join(" ")).not.toContain(os.homedir());
    expect(serverEnv(cfg, false)).not.toHaveProperty("PODIUM_HOST_HOME");
  });

  it("passes an empty token through so auth stays off", () => {
    expect(serverEnv(resolveConfig({ PODIUM_TOKEN: "" }), false).PODIUM_TOKEN).toBe("");
    expect("PODIUM_TOKEN" in serverEnv(resolveConfig({}), false)).toBe(false);
  });

  it("gives a standalone server the host port and bind", () => {
    expect(serverEnv(cfg, false)).toMatchObject({ HOST: "127.0.0.1", PORT: "4400", PODIUM_TOKEN: "s3cret" });
  });

  it("renders a launchd plist and systemd units", () => {
    const args = ["/usr/bin/node", "/x/podiumctl", "run", "--mode", "standalone"];
    const plist = launchdPlist({ label: "dev.podium.server", args, keepAliveOnFailure: true, logPath: "/l", env: { PATH: "/a&b" } });
    expect(plist).toContain("<string>run</string>");
    expect(plist).toContain("SuccessfulExit");
    expect(plist).toContain("/a&amp;b");
    expect(launchdPlist({ label: "x", args, keepAliveOnFailure: false, logPath: "/l", env: {} })).not.toContain("KeepAlive");
    const sa = systemdUnit({ args, stopArgs: [], standalone: true, env: { PATH: "/bin" } });
    expect(sa).toContain("Restart=on-failure");
    const co = systemdUnit({ args: ["/n", "/s p", "start"], stopArgs: ["/n", "/s p", "stop"], standalone: false, env: {} });
    expect(co).toContain('ExecStart=/n "/s p" start');
    expect(co).toContain('ExecStop=/n "/s p" stop');
  });
});

describe("podiumctl boot unit node path (#268)", () => {
  it("names Homebrew's unversioned opt link, not the Cellar directory a brew upgrade deletes", () => {
    expect(stableNodePath("/var/home/linuxbrew/.linuxbrew/Cellar/node@24/24.22.0/bin/node")).toBe("/var/home/linuxbrew/.linuxbrew/opt/node@24/bin/node");
    expect(stableNodePath("/opt/homebrew/Cellar/node/25.1.0/bin/node")).toBe("/opt/homebrew/opt/node/bin/node");
  });

  it("tells a systemd person disable stops the server in either mode, and a launchd one only standalone", () => {
    const src = fs.readFileSync(BIN, "utf8");
    expect(src).toContain("Disabled. The server the service was running is stopped with it");
    expect(src).toContain("(standalone mode) is stopped with it");
  });

  it("leaves a node that is not in a Cellar alone", () => {
    expect(stableNodePath("/usr/bin/node")).toBe("/usr/bin/node");
    expect(stableNodePath("/home/me/.nvm/versions/node/v24.0.0/bin/node")).toBe("/home/me/.nvm/versions/node/v24.0.0/bin/node");
  });
});

describe("podiumctl allowed hosts (#256)", () => {
  it("passes PODIUM_ALLOWED_HOSTS through to the server, in both modes", () => {
    expect(PASSTHROUGH).toContain("PODIUM_ALLOWED_HOSTS");
    const cfg = resolveConfig({ PODIUM_ALLOWED_HOSTS: "box.lan,fleet.example" });
    expect(serverEnv(cfg, true)).toMatchObject({ PODIUM_ALLOWED_HOSTS: "box.lan,fleet.example" });
    expect(serverEnv(cfg, false)).toMatchObject({ PODIUM_ALLOWED_HOSTS: "box.lan,fleet.example" });
  });

  it("documents the setting in the help text", () => {
    expect(fs.readFileSync(path.join(__dirname, "..", "bin", "podiumctl"), "utf8")).toContain("PODIUM_ALLOWED_HOSTS  ");
  });
});

describe("podiumctl trust proxy (#305)", () => {
  it("passes PODIUM_TRUST_PROXY through to the server, in both modes", () => {
    expect(PASSTHROUGH).toContain("PODIUM_TRUST_PROXY");
    const cfg = resolveConfig({ PODIUM_TRUST_PROXY: "10.0.0.5,loopback" });
    expect(serverEnv(cfg, true)).toMatchObject({ PODIUM_TRUST_PROXY: "10.0.0.5,loopback" });
    expect(serverEnv(cfg, false)).toMatchObject({ PODIUM_TRUST_PROXY: "10.0.0.5,loopback" });
  });

  it("documents the setting in the help text", () => {
    expect(fs.readFileSync(path.join(__dirname, "..", "bin", "podiumctl"), "utf8")).toContain("PODIUM_TRUST_PROXY    ");
  });
});

describe("podiumctl failed-request limit", () => {
  it("passes PODIUM_FAILURE_LIMIT through to the server, in both modes, and documents it", () => {
    expect(PASSTHROUGH).toContain("PODIUM_FAILURE_LIMIT");
    const cfg = resolveConfig({ PODIUM_FAILURE_LIMIT: "1200" });
    expect(serverEnv(cfg, true)).toMatchObject({ PODIUM_FAILURE_LIMIT: "1200" });
    expect(serverEnv(cfg, false)).toMatchObject({ PODIUM_FAILURE_LIMIT: "1200" });
    expect(fs.readFileSync(path.join(__dirname, "..", "bin", "podiumctl"), "utf8")).toContain("PODIUM_FAILURE_LIMIT  ");
  });
});

describe("podiumctl logging settings (#140)", () => {
  const LOG_KEYS = ["PODIUM_LOG_LEVEL", "PODIUM_LOG_FORMAT", "PODIUM_LOG_SHIP_URL", "PODIUM_LOG_SHIP_HEADERS", "PODIUM_LOG_SHIP_BUFFER"];
  const file = {
    PODIUM_LOG_LEVEL: "debug",
    PODIUM_LOG_FORMAT: "json",
    PODIUM_LOG_SHIP_URL: "http://logs.lan:9428",
    PODIUM_LOG_SHIP_HEADERS: "Authorization=Bearer hdr-s3cret;AccountID=4",
    PODIUM_LOG_SHIP_BUFFER: "500",
  };

  it("are config keys passed through to the server, in both modes", () => {
    expect(PASSTHROUGH).toEqual(expect.arrayContaining(LOG_KEYS));
    const cfg = resolveConfig(file);
    expect(serverEnv(cfg, true)).toMatchObject(file);
    expect(serverEnv(cfg, false)).toMatchObject(file);
  });

  it("never puts a header value on the podman command line", () => {
    const cfg = resolveConfig(file);
    const args = containerRunArgs(cfg, Object.keys(serverEnv(cfg, true)));
    expect(args).toContain("PODIUM_LOG_SHIP_HEADERS");
    expect(args.join(" ")).not.toContain("hdr-s3cret");
  });

  it("can be set, keep = and ; inside a value, and hide header values and URL passwords in `config`", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      expect(ctl(home, "config", "set", "PODIUM_LOG_SHIP_HEADERS=Authorization=Basic dXNlcjpwYXNz==;AccountID=4").status).toBe(0);
      expect(ctl(home, "config", "set", "PODIUM_LOG_SHIP_URL=https://vl:pa55word@logs.lan/vl").status).toBe(0);
      expect((parseEnvFile(fs.readFileSync(path.join(home, "config.env"), "utf8")) as Record<string, string>).PODIUM_LOG_SHIP_HEADERS).toBe("Authorization=Basic dXNlcjpwYXNz==;AccountID=4");
      const shown = ctl(home, "config").stdout;
      expect(shown).not.toContain("dXNlcjpwYXNz");
      expect(shown).not.toContain("pa55word");
      expect(shown).toContain("Authorization=(hidden)");
      expect(shown).toContain("AccountID=(hidden)");
      expect(shown).toContain("logs.lan/vl");
      const all = ctl(home, "config", "--show-token").stdout;
      expect(all).toContain("dXNlcjpwYXNz==");
      expect(all).toContain("pa55word");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("maskConfig hides a header pair with no '=', a URL's user name and its query values, and leaves a plain URL alone", () => {
    const shown = maskConfig({ PODIUM_LOG_SHIP_HEADERS: "Bearer abc123;AccountID=4", PODIUM_LOG_SHIP_URL: "https://vluser:pw@logs.lan/vl?apikey=XKEY123" }) as Record<string, string>;
    expect(shown.PODIUM_LOG_SHIP_HEADERS).not.toContain("abc123");
    expect(shown.PODIUM_LOG_SHIP_HEADERS).toContain("AccountID=(hidden)");
    expect(shown.PODIUM_LOG_SHIP_URL).not.toMatch(/vluser|pw@|XKEY123/);
    expect(shown.PODIUM_LOG_SHIP_URL).toContain("logs.lan/vl");
    expect(shown.PODIUM_LOG_SHIP_URL).toContain("apikey=");
    const plain = maskConfig({ PODIUM_LOG_SHIP_URL: "http://logs.lan:9428" }) as Record<string, string>;
    expect(plain.PODIUM_LOG_SHIP_URL).toBe("http://logs.lan:9428");
  });

  it("are listed in --help", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      const help = ctl(home, "--help").stdout;
      for (const k of LOG_KEYS) expect(help).toContain(k);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("podiumctl start (standalone) with the port taken", () => {
  // Async spawn: the stand-in server lives in this process, so a blocking spawnSync would starve it.
  function ctlAsync(home: string, ...args: string[]) {
    return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
      // An empty PATH hides podman, so a real "podium" container on the host cannot trip the other-mode guard.
      const p = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, PODIUMCTL_HOME: home, PATH: home } });
      let stdout = "";
      let stderr = "";
      p.stdout.on("data", (d) => (stdout += d));
      p.stderr.on("data", (d) => (stderr += d));
      p.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  }

  it("fails naming the port and leaves no pid file", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    const other = http.createServer((_req, res) => res.end("{}"));
    await new Promise<void>((r) => other.listen(0, "127.0.0.1", r));
    const port = (other.address() as { port: number }).port;
    try {
      const r = await ctlAsync(home, "start", "--mode", "standalone", "--port", String(port));
      expect(r.status).not.toBe(0);
      expect(r.stdout).not.toContain("Podium is up");
      expect(r.stderr).toContain(String(port));
      expect(r.stderr).toContain("already in use");
      expect(fs.existsSync(path.join(home, "podium.pid"))).toBe(false);
    } finally {
      await new Promise((r) => other.close(r));
      fs.rmSync(home, { recursive: true });
    }
  });
});

describe("podiumctl boot unit staleness (#227)", () => {
  it("is stale when the unit does not point at the running script", () => {
    expect(bootUnitStale("<string>/r/bin/podiumctl.old</string>", "/r/bin/podiumctl")).toBe(true);
    expect(bootUnitStale("ExecStart=/usr/bin/node /r/bin/podiumctl run", "/r/bin/podiumctl")).toBe(false);
  });
});

describe("podiumctl CLI", () => {
  it("prints help and rejects unknown commands", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    expect(ctl(home, "--help").stdout).toContain("Usage: podiumctl");
    expect(ctl(home, "bogus").status).toBe(2);
    fs.rmSync(home, { recursive: true });
  });

  it("stores config with mode 0600, hides the token, and reports stopped with exit 3", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    expect(ctl(home, "token").status).toBe(1);
    expect(ctl(home, "token", "--rotate").stdout.trim()).toMatch(/^[0-9a-f]{48}$/);
    const file = path.join(home, "config.env");
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const shown = ctl(home, "config").stdout;
    expect(shown).not.toContain(fs.readFileSync(file, "utf8").split("PODIUM_TOKEN=")[1].trim());
    expect(ctl(home, "config", "set", "NOPE=1").status).toBe(1);
    expect(ctl(home, "config", "set", "PODIUMCTL_PORT=4410").status).toBe(0);
    const st = ctl(home, "status", "--mode", "standalone");
    expect(st.status).toBe(3);
    expect(st.stdout).toContain("4410");
    fs.rmSync(home, { recursive: true });
  });
});

describe("podiumctl covers every server setting (#157)", () => {
  // Read by the server but not a user setting: podiumctl sets it itself in the container.
  // PODIUM_RUNTIME=container comes from the image (the Containerfile's ENV), so Admin > About can say how the server runs (#862).
  // PODIUM_DATA_DIR (#313) is an own key (standalone) and podiumctl sets it to /data in the container (#822).
  // PODIUM_DB_PASSWORD_FILE (#1624) points the server at the password file of a database podiumctl runs, which podiumctl makes and mounts.
  const SET_BY_PODIUMCTL = ["PODIUM_HOST_HOME", "HOST", "PORT", "PODIUM_RUNTIME", "PODIUM_TLS_PUBLIC_PORT", "PODIUM_DB_PASSWORD_FILE"];
  const serverSrc = path.join(__dirname, "..", "server", "src");
  function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) return sources(full);
      return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [full] : [];
    });
  }
  const readByServer = [...new Set(sources(serverSrc).flatMap((f) => {
    const text = fs.readFileSync(f, "utf8");
    return [...text.matchAll(/envMs\(env, '([A-Z_]+)'|\benv\.([A-Z][A-Z_]+)|process\.env\.([A-Z][A-Z_]+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  }))];

  it("finds the settings the server reads", () => {
    expect(readByServer).toEqual(expect.arrayContaining(["STALE_AFTER_MS", "DETACHED_HIDE_AFTER_MS", "PODIUM_LOG_LEVEL"]));
  });

  it("lets `config set` take every one, or names why it does not", () => {
    const settable = new Set<string>([...PASSTHROUGH, ...OWN_KEYS, ...SET_BY_PODIUMCTL]);
    expect(readByServer.filter((k) => !settable.has(k))).toEqual([]);
  });
});

describe("podiumctl build identity (#400)", () => {
  const hash = "a1b2c3d4";

  it("is a release, with no build, only at a clean vMAJOR.MINOR.PATCH tag", () => {
    expect(buildId({ hash, tag: "v1.1.0", dirty: false })).toBe("");
    expect(buildId({ hash, tag: "v12.0.31", dirty: false })).toBe("");
  });

  it("is the hash for any other commit, whatever the branch", () => {
    expect(buildId({ hash, tag: "", dirty: false })).toBe(hash);
    expect(buildId({ hash, tag: "v1.1.0-rc1", dirty: false })).toBe(hash);
    expect(buildId({ hash, tag: "latest", dirty: false })).toBe(hash);
  });

  it("marks local edits, even on a release tag", () => {
    expect(buildId({ hash, tag: "", dirty: true })).toBe(`${hash}-dirty`);
    expect(buildId({ hash, tag: "v1.1.0", dirty: true })).toBe(`${hash}-dirty`);
  });

  it("is empty when there is no git, so the footer shows the version alone", () => {
    expect(buildId({ hash: "", tag: "", dirty: false })).toBe("");
  });

  it("reads this checkout, and reads nothing outside a repository", () => {
    expect(gitBuild(path.join(__dirname, ".."))).toMatch(/^([0-9a-f]{8}(-dirty)?)?$/);
    expect(gitBuild(fs.mkdtempSync(path.join(os.tmpdir(), "podium-nogit-")))).toBe("");
  });

  it("is written into the image's server/build.json, after the layers that do not depend on it, and sets no variable (#1394)", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "Containerfile"), "utf8");
    expect(text).toMatch(/^ARG PODIUM_BUILD=$/m);
    expect(text).toMatch(/^ARG PODIUM_NIGHTLY=$/m);
    expect(text).toContain(`RUN printf '{"build":"%s","nightly":"%s"}\\n' "$PODIUM_BUILD" "$PODIUM_NIGHTLY" > server/build.json`);
    expect(text).not.toMatch(/^ENV .*PODIUM_(BUILD|NIGHTLY)/m);
    expect(text.indexOf("ARG PODIUM_BUILD")).toBeGreaterThan(text.indexOf("COPY --from=build /app/frontend/dist"));
  });
});

describe("a nightly's source tarball names its commit and day (#1394)", () => {
  const tree = (nightly: string | null) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podium-nightly-"));
    if (nightly !== null) fs.writeFileSync(path.join(dir, "nightly.json"), nightly);
    return dir;
  };
  const good = JSON.stringify({ commit: "a1b2c3d4", date: "20261201" });

  it("reads nightly.json, which the nightly workflow puts in the tarball: the commit as the build and the day", () => {
    const dir = tree(good);
    try {
      expect(nightlyBuild(dir)).toEqual({ build: "a1b2c3d4", nightly: "20261201" });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is nothing for no file, an unreadable one, a commit that is not a hash and a day that is not a day", () => {
    for (const body of [null, "not json", JSON.stringify({ commit: "main", date: "20261201" }), JSON.stringify({ commit: "a1b2c3d4", date: "2026-12-01" }), JSON.stringify({ commit: "a1b2c3d4", date: "20261301" }), JSON.stringify({ date: "20261201" })]) {
      const dir = tree(body);
      try {
        expect(nightlyBuild(dir), String(body)).toBeNull();
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("writes build.json with the day beside the commit, and a release or a plain build with neither", () => {
    expect(JSON.parse(buildFile("a1b2c3d4", "20261201"))).toEqual({ build: "a1b2c3d4", nightly: "20261201" });
    expect(JSON.parse(buildFile("a1b2c3d4-dirty", ""))).toEqual({ build: "a1b2c3d4-dirty", nightly: null });
    expect(JSON.parse(buildFile("", ""))).toEqual({ build: null, nightly: null });
    expect(buildFile("", "").endsWith("\n")).toBe(true);
  });

  // The tarball has no .git, so `podiumctl build` from it is the only place the build can be learned. A copy of podiumctl in a tree like it, with no repository above.
  it("passes the commit and the day to the image build when the tree has nightly.json and no git", () => {
    const root = tree(good);
    try {
      fs.mkdirSync(path.join(root, "bin"));
      fs.mkdirSync(path.join(root, "server"));
      fs.writeFileSync(path.join(root, "server", "package.json"), JSON.stringify({ version: "1.8.0" }));
      fs.copyFileSync(BIN, path.join(root, "bin", "podiumctl"));
      fs.writeFileSync(path.join(root, "Containerfile"), "FROM scratch\n");
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
      const bin = path.join(home, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "podman"), `#!/bin/sh\necho "$@" >> "${home}/calls"\nexit 0\n`, { mode: 0o755 });
      const r = spawnSync(process.execPath, [path.join(root, "bin", "podiumctl"), "build", "--mode", "container", "--engine", "podman"], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home, PATH: bin } });
      expect(r.status, r.stderr + r.stdout).toBe(0);
      const calls = fs.readFileSync(path.join(home, "calls"), "utf8");
      expect(calls).toContain("--build-arg PODIUM_BUILD=a1b2c3d4 --build-arg PODIUM_NIGHTLY=20261201");
      expect(r.stdout).toContain("(Podium 1.8.0-nightly.20261201+a1b2c3d4)");
      fs.rmSync(home, { recursive: true, force: true });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("podiumctl built-in TLS (#580)", () => {
  const tlsDir = "/home/me/.podium/tls";
  const on = resolveConfig({}, {}, ["podman"]);

  it("is always on (#683): there is no tls setting, a leftover PODIUM_TLS changes nothing, and the HTTPS port defaults to 4318", () => {
    expect(resolveConfig({}, {}, ["podman"])).toMatchObject({ tlsPort: 4318 });
    for (const v of ["", "off", "on", "yes"]) expect(resolveConfig({ PODIUM_TLS: v }), v).toEqual(resolveConfig({}));
    expect(resolveConfig({}, {})).not.toHaveProperty("tls");
    expect(resolveConfig({ PODIUM_TLS_PORT: "8443" }).tlsPort).toBe(8443);
  });

  it("rejects a bad HTTPS port and the HTTP port reused", () => {
    expect(() => resolveConfig({ PODIUM_TLS_PORT: "0" })).toThrow(/HTTPS port/);
    expect(() => resolveConfig({}, { port: "4318" })).toThrow(/different/);
  });

  it("an HTTP port that clashes with the HTTPS port only matters to the commands that publish ports (#684)", () => {
    expect(resolveConfig({ PODIUMCTL_PORT: "4318" }, {}, ["podman"], { strictPorts: false })).toMatchObject({ port: 4318, tlsPort: 4318 });
    expect(() => resolveConfig({ PODIUMCTL_PORT: "4318" }, {}, ["podman"], { strictPorts: true })).toThrow(/different/);
    // Still refused when the HTTPS port itself is invalid.
    expect(() => resolveConfig({ PODIUM_TLS_PORT: "0" }, {}, ["podman"], { strictPorts: false })).toThrow(/HTTPS port/);
  });

  describe("an install from before TLS was the default, with PODIUMCTL_PORT=4318 and no PODIUM_TLS", () => {
    const old = (...args: string[]) => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-clash-"));
      fs.writeFileSync(path.join(home, "config.env"), "PODIUMCTL_MODE=standalone\nPODIUMCTL_PORT=4318\nPODIUM_TOKEN=abc\n");
      const r = spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: home, PODIUMCTL_HOME: home } });
      const file = fs.readFileSync(path.join(home, "config.env"), "utf8");
      fs.rmSync(home, { recursive: true, force: true });
      return { ...r, file };
    };

    it("still runs config, stop, status, url, token, logs, health and rm", () => {
      for (const args of [["config"], ["config", "set", "PODIUM_LOG_LEVEL=debug"], ["stop"], ["status"], ["url"], ["token"], ["health"], ["logs"], ["rm"]]) {
        const r = old(...args);
        expect(r.stderr, args.join(" ")).not.toContain("must be different");
      }
    });

    it("start and restart refuse with the clear message", () => {
      for (const cmd of ["start", "restart", "run", "enable"]) {
        const r = old(cmd);
        expect(r.status, cmd).toBe(1);
        expect(r.stderr, cmd).toContain("must be different");
        expect(r.stderr, cmd).toContain("PODIUM_TLS_PORT");
      }
    });
  });

  it("no longer accepts --tls or --tls=off: TLS is always on (#683)", () => {
    for (const a of ["--tls", "--tls=off", "--tls=on"]) expect(() => parseArgs(["start", a]), a).toThrow(/--tls is no longer an option: TLS is always on/);
    const r = ctl(fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-")), "start", "--tls=off");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("TLS is always on");
  });

  it("refuses `config set PODIUM_TLS` as retired, and `config` says in one line that a leftover PODIUM_TLS is no longer used", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-left-"));
    try {
      const set = ctl(home, "config", "set", "PODIUM_TLS=off");
      expect(set.status).toBe(1);
      expect(set.stderr).toContain("PODIUM_TLS is no longer used");
      fs.writeFileSync(path.join(home, "config.env"), "PODIUMCTL_MODE=standalone\nPODIUM_TLS=off\nPODIUM_TOKEN=abc\n");
      const r = ctl(home, "config");
      expect(r.status).toBe(0);
      const lines = r.stderr.split("\n").filter((l) => l.includes("PODIUM_TLS"));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("no longer used");
      expect(lines[0]).toContain("TLS is always on");
      expect(lines[0]).toContain("podiumctl config unset PODIUM_TLS");
      // Only the commands a person reads say it: a script running `token`, `url` or `health` gets nothing on stderr.
      for (const cmd of ["token", "url", "health", "logs"]) expect(ctl(home, cmd).stderr, cmd).not.toContain("PODIUM_TLS");
      expect(ctl(home, "status").stderr).toContain("PODIUM_TLS in config.env is no longer used");
      const unset = ctl(home, "config", "unset", "PODIUM_TLS");
      expect(unset.status).toBe(0);
      expect(fs.readFileSync(path.join(home, "config.env"), "utf8")).not.toContain("PODIUM_TLS");
      expect(ctl(home, "config").stderr).not.toContain("PODIUM_TLS");
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it("takes PODIUM_TLS_PORT with `config set`, and PODIUM_TLS is retired", () => {
    expect(OWN_KEYS).toContain("PODIUM_TLS_PORT");
    expect(OWN_KEYS).not.toContain("PODIUM_TLS");
    expect(RETIRED_KEYS).toContain("PODIUM_TLS");
  });

  it("always publishes the HTTPS port and mounts the TLS folder", () => {
    const args = containerRunArgs(on, [], tlsDir);
    expect(args).toContain("127.0.0.1:4317:4317");
    expect(args).toContain("127.0.0.1:4318:4318");
    expect(args).toContain(`${tlsDir}:/data/tls:U`);
  });

  it("maps the host HTTPS port to the inner one, and uses no :U under docker", () => {
    const docker = resolveConfig({ PODIUM_TLS_PORT: "8443" }, { bind: "0.0.0.0" }, ["docker"]);
    const args = containerRunArgs(docker, [], tlsDir);
    expect(args).toContain("0.0.0.0:8443:4318");
    expect(args).toContain(`${tlsDir}:/data/tls`);
    expect(serverEnv(docker, true)).toMatchObject({ PODIUM_TLS_PORT: "4318" });
    expect(serverEnv(docker, false)).toMatchObject({ PODIUM_TLS_PORT: "8443" });
    // The container listens on 4318, but a person reaches it on the host's port, and that is what a config file must name (#649).
    expect(serverEnv(docker, true)).toMatchObject({ PODIUM_TLS_PUBLIC_PORT: "8443" });
    expect(serverEnv(docker, false)).not.toHaveProperty("PODIUM_TLS_PUBLIC_PORT");
    // TLS is always on and the server reads no PODIUM_TLS (#683): podiumctl passes none, even for a leftover one in config.env.
    expect(serverEnv(resolveConfig({ PODIUM_TLS: "off" }), true)).not.toHaveProperty("PODIUM_TLS");
    expect(serverEnv(resolveConfig({ PODIUM_TLS: "off" }), false)).not.toHaveProperty("PODIUM_TLS");
    expect(serverEnv(resolveConfig({ PODIUM_TLS: "off" }), true)).toMatchObject({ PODIUM_TLS_PORT: "4318" });
  });

  it("warns when a started container has no mount at /data/tls, and only then", () => {
    expect(tlsStorageWarning([{ Destination: "/data" }, { Destination: "/data/tls" }])).toBeNull();
    expect(tlsStorageWarning([{ Destination: "/data" }])).toMatch(/lose the CA/);
    expect(tlsStorageWarning([])).toMatch(/lose the CA/);
  });

  it("carries openssl and exposes both ports in the image", () => {
    const text = fs.readFileSync(path.join(__dirname, "..", "Containerfile"), "utf8");
    const runtime = text.slice(text.lastIndexOf("FROM "));
    expect(runtime).toMatch(/apt-get install[^\n]*\bopenssl\b/);
    expect(runtime).toMatch(/^EXPOSE 4317 4318$/m);
    expect(runtime.indexOf("openssl")).toBeLessThan(runtime.indexOf("USER node"));
  });

  it("documents the TLS folder in --help, says TLS is always on, and no longer offers --tls", () => {
    const r = ctl(fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-")), "--help");
    expect(r.stdout).not.toMatch(/--tls\b/);
    expect(r.stdout).not.toMatch(/turn it off|--tls=off|PODIUM_TLS +on/);
    expect(r.stdout).toContain("always on");
    expect(r.stdout).toContain("openssl");
    expect(r.stdout).toContain("--purge-tls");
    expect(r.stdout).toContain("PODIUM_TLS_PORT");
  });

  // Stand-in engine: records its arguments, and `container inspect --format {{json .Mounts}}` answers with MOUNTS.
  function withEngine(mounts: string, fn: (home: string, run: (...a: string[]) => ReturnType<typeof spawnSync>) => void) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-"));
    try {
      const bin = path.join(home, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(path.join(bin, "podman"), `#!/bin/sh
echo "$@" >> "${home}/calls"
case "$1" in
  --version|info|rm|rmi|volume) exit 0 ;;
  image) exit 0 ;;
  container) case "$*" in *Mounts*) echo '${mounts}'; exit 0 ;; *) echo "running healthy"; exit 0 ;; esac ;;
  run) exit 0 ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
      fn(home, (...a) => spawnSync(process.execPath, [BIN, ...a], { encoding: "utf8", env: { ...process.env, PODIUMCTL_HOME: home, PATH: bin } }));
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  }

  it("rm says the CA is kept, and keeps the folder, unless --purge-tls --yes", () => withEngine("[]", (home, run) => {
    fs.mkdirSync(path.join(home, "tls"));
    fs.writeFileSync(path.join(home, "tls", "ca.crt"), "x");
    const kept = run("rm", "--mode", "container", "--engine", "podman");
    expect(kept.status).toBe(0);
    expect(kept.stdout).toContain(`${path.join(home, "tls")} is kept`);
    expect(fs.existsSync(path.join(home, "tls", "ca.crt"))).toBe(true);
    const refused = run("rm", "--mode", "container", "--engine", "podman", "--purge-tls");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("--purge-tls --yes");
    expect(fs.existsSync(path.join(home, "tls", "ca.crt"))).toBe(true);
    const purged = run("rm", "--mode", "container", "--engine", "podman", "--purge-tls", "--yes");
    expect(purged.status).toBe(0);
    expect(purged.stdout).toContain("every reporter config must be reissued");
    expect(fs.existsSync(path.join(home, "tls"))).toBe(false);
  }));

  it("rm --purge says the database goes but the CA stays", () => withEngine("[]", (home, run) => {
    fs.mkdirSync(path.join(home, "tls"));
    const r = run("rm", "--mode", "container", "--engine", "podman", "--purge", "--yes");
    expect(r.stdout).toContain("deletes the database");
    expect(r.stdout).toContain("is kept");
    expect(fs.existsSync(path.join(home, "tls"))).toBe(true);
  }));

  it("rm says nothing about a TLS folder that does not exist", () => withEngine("[]", (_home, run) => {
    expect(run("rm", "--mode", "container", "--engine", "podman").stdout).not.toContain("tls");
  }));

  it("rm --purge-tls --yes names `unshare` when the folder cannot be deleted, instead of a stack trace", () => withEngine("[]", (home, run) => {
    fs.mkdirSync(path.join(home, "tls"));
    fs.chmodSync(home, 0o500); // the parent is read-only, so the folder cannot be removed from it
    try {
      const r = run("rm", "--mode", "container", "--engine", "podman", "--purge-tls", "--yes");
      if (process.getuid?.() === 0) return; // root deletes it anyway
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("podman unshare rm -rf");
      expect(r.stderr).not.toContain("at ");
    } finally {
      fs.chmodSync(home, 0o700);
    }
  }));
});

describe("podiumctl context (#606)", () => {
  const cfg = (user: string, server: string, issued: number) =>
    `# podium-reporter-config v1\n# user: ${user}\n# server: ${server}\n# issued-at: x ${issued}\n# expires: 2099-01-01T00:00:00.000Z\n# fingerprint: AA\n-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n`;
  // The reporter reads ~/.podium, so the contexts live there whatever PODIUMCTL_HOME says: HOME is the temp folder and PODIUMCTL_HOME is another.
  const ctx = (home: string, ...args: string[]) =>
    spawnSync(process.execPath, [BIN, ...args], { encoding: "utf8", env: { ...process.env, HOME: path.dirname(home), PODIUMCTL_HOME: path.join(path.dirname(home), "elsewhere") } });
  const withHome = (run: (home: string) => void) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-ctx-"));
    const home = path.join(root, ".podium");
    fs.mkdirSync(home);
    try {
      fs.writeFileSync(path.join(home, "reporter-config-Dana-100.pem"), cfg("Dana", "https://home.lan:4318", 100));
      fs.writeFileSync(path.join(home, "reporter-config-Dana-200.pem"), cfg("Dana", "https://work.lan:4318", 200));
      fs.writeFileSync(path.join(home, "reporter-config-Junk-1.pem"), "garbage");
      run(home);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const saved = (home: string) => JSON.parse(fs.readFileSync(path.join(home, "contexts.json"), "utf8"));

  it("keeps contexts.json where the reporter reads it, not in PODIUMCTL_HOME", () => {
    withHome((home) => {
      expect(ctx(home, "context", "add", "home", "reporter-config-Dana-100.pem").status).toBe(0);
      expect(fs.existsSync(path.join(home, "contexts.json"))).toBe(true);
      expect(fs.existsSync(path.join(path.dirname(home), "elsewhere"))).toBe(false);
    });
  });

  it("lists nothing when there are no contexts, and does not create a file or start the server", () => {
    withHome((home) => {
      const r = ctx(home, "context");
      expect(r.status).toBe(0);
      expect(r.stdout).toMatch(/No contexts/);
      expect(fs.existsSync(path.join(home, "contexts.json"))).toBe(false);
      expect(fs.existsSync(path.join(home, "config.env"))).toBe(false);
    });
  });

  it("adds, lists, switches, renames and removes, writing the file the reporter reads", () => {
    withHome((home) => {
      expect(ctx(home, "context", "add", "home", "reporter-config-Dana-100.pem").stdout).toMatch(/Added context "home"/);
      expect(ctx(home, "context", "add", "work", "reporter-config-Dana-200.pem").status).toBe(0);
      expect(saved(home)).toEqual({ current: "home", contexts: { home: "reporter-config-Dana-100.pem", work: "reporter-config-Dana-200.pem" } });
      const list = ctx(home, "context", "list").stdout;
      expect(list).toMatch(/\* home .*Dana at home\.lan:4318/);
      expect(list).toMatch(/ {2}work .*work\.lan:4318/);
      expect(ctx(home, "context", "use", "work").stdout).toMatch(/next session/);
      expect(saved(home).current).toBe("work");
      expect(ctx(home, "context", "show").stdout).toMatch(/Context: work \(current\)/);
      expect(ctx(home, "context", "rename", "work", "office").status).toBe(0);
      expect(saved(home).current).toBe("office");
      expect(ctx(home, "context", "remove", "office").stdout).toMatch(/Removed/);
      expect(saved(home)).toEqual({ current: null, contexts: { home: "reporter-config-Dana-100.pem" } });
      expect(fs.existsSync(path.join(home, "reporter-config-Dana-200.pem"))).toBe(true);
    });
  });

  it("add refuses a missing file and a file that is not a reporter config, and writes nothing", () => {
    withHome((home) => {
      const missing = ctx(home, "context", "add", "x", "reporter-config-Nobody-1.pem");
      expect(missing.status).toBe(1);
      expect(missing.stderr).toMatch(/No such file/);
      const junk = ctx(home, "context", "add", "x", "reporter-config-Junk-1.pem");
      expect(junk.status).toBe(1);
      expect(junk.stderr).toMatch(/not a Podium reporter config/);
      expect(fs.existsSync(path.join(home, "contexts.json"))).toBe(false);
    });
  });

  it("refuses to change a contexts file it cannot read, and leaves it alone", () => {
    withHome((home) => {
      fs.writeFileSync(path.join(home, "contexts.json"), "garbage");
      const r = ctx(home, "context", "use", "x");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/not a valid contexts file/);
      expect(fs.readFileSync(path.join(home, "contexts.json"), "utf8")).toBe("garbage");
    });
  });

  it("a contexts file that is there but cannot be read is reported and left alone", () => {
    withHome((home) => {
      const file = path.join(home, "contexts.json");
      fs.mkdirSync(file); // reading a directory fails with EISDIR, not ENOENT
      const r = ctx(home, "context", "add", "x", "reporter-config-Dana-100.pem");
      expect(r.status).toBe(1);
      expect(r.stderr).toMatch(/cannot be read \(EISDIR\)/);
      expect(fs.statSync(file).isDirectory()).toBe(true);
    });
  });

  it("an unknown verb and a wrong argument count are usage errors", () => {
    withHome((home) => {
      expect(ctx(home, "context", "frobnicate").status).toBe(1);
      expect(ctx(home, "context", "add", "only-a-name").stderr).toMatch(/usage: podiumctl context add/);
    });
  });

  it("a name the contexts file does not have is reported", () => {
    expect(() => changeContexts({ current: null, contexts: {} }, "use", ["nope"], () => null)).toThrow(/no context named "nope"/);
  });

  it("agrees with the reporter on the file: what one writes the other reads, and both refuse the same text", () => {
    const sample = { current: "home", contexts: { home: "reporter-config-Dana-100.pem", srv: "/srv/p.pem" } };
    expect(modContexts.parseContexts(serializeContexts(sample))).toEqual(sample);
    expect(parseContexts(modContexts.serializeContexts(sample))).toEqual(sample);
    for (const text of ["", "[]", "{\"current\":1,\"contexts\":{}}", "{\"current\":null,\"contexts\":{\"a b\":\"x.pem\"}}", "{\"current\":null,\"contexts\":{\"a\":\"../x.pem\"}}", "{\"current\":\"gone\",\"contexts\":{\"a\":\"x.pem\"}}"]) {
      expect(parseContexts(text)).toEqual(modContexts.parseContexts(text));
    }
    for (const text of [cfg("Dana", "https://h:1", 5), cfg("Dana", "http://h:1", 5), "garbage", cfg("", "https://h:1", 5)]) {
      expect(configHeaders(text) !== null).toBe(parseConfigHeaders(text) !== null);
    }
  });
});

// ---------- backup and restore (#1392) ----------

const VERSION = (JSON.parse(fs.readFileSync(path.join(__dirname, "..", "server", "package.json"), "utf8")) as { version: string }).version;
const PS = ["/bin/ps", "/usr/bin/ps"].find((p) => fs.existsSync(p))!;

/** A port nothing listens on, so the running check never reaches a server on this machine. */
async function freePort() {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as net.AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
}

const put = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const text = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
const mode = (file: string) => fs.statSync(file).mode & 0o777;
/** Every file under a folder, as relative paths. */
const files = (dir: string): string[] => (fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort() : []);
const manifestOf = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as { format: number; version: string; build: string | null; nightly?: string | null; takenAt: string; database: { kind: string; label: string }; files: { name: string; size: number; sha256: string }[] };
const editManifest = (dir: string, edit: (m: ReturnType<typeof manifestOf>) => void) => { const m = manifestOf(dir); edit(m); fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m)); };

interface Sandbox {
  root: string; home: string; bin: string; port: number;
  run: (args: string[], env?: Record<string, string>) => ReturnType<typeof spawnSync> & { stdout: string; stderr: string };
  config: (extra: string) => void;
  /** Makes the installed server a dev build of this commit, as `podiumctl build` records it in server/build.json. */
  installBuild: (build: string) => void;
}

/**
 * A home, a PATH that holds only `ps` (no container engine of this machine is ever asked), and a free port. The environment
 * is built from nothing, so no PODIUM_* of the shell reaches podiumctl. podiumctl is a copy in a folder of its own, so the
 * installed server it reads (server/package.json and build.json) is the test's, whatever this checkout has built.
 */
async function sandbox(body: (s: Sandbox) => unknown, cfg = "PODIUMCTL_MODE=standalone") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-bk-")));
  const home = path.join(root, "home");
  const bin = path.join(root, "bin");
  try {
    fs.mkdirSync(bin);
    fs.symlinkSync(PS, path.join(bin, "ps"));
    const port = await freePort();
    const config = (extra: string) => put(path.join(home, "config.env"), `PODIUMCTL_PORT=${port}\n${extra}\n`);
    config(cfg);
    const copy = path.join(root, "repo", "bin", "podiumctl");
    put(copy, fs.readFileSync(BIN, "utf8"));
    put(path.join(root, "repo", "package.json"), JSON.stringify({ type: "module" }));
    put(path.join(root, "repo", "server", "package.json"), JSON.stringify({ version: VERSION }));
    const installBuild = (build: string) => put(path.join(root, "repo", "server", "build.json"), JSON.stringify({ build }));
    const run: Sandbox["run"] = (args, env = {}) => spawnSync(process.execPath, [copy, ...args], { encoding: "utf8", cwd: root, env: { PATH: bin, HOME: root, PODIUMCTL_HOME: home, ...env } });
    await body({ root, home, bin, port, run, config, installBuild });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const record = (dir: string, over: object = {}) => put(path.join(dir, "server-version.json"), JSON.stringify({ version: VERSION, build: null, database: { kind: "sqlite", label: path.join(dir, "podium.sqlite") }, ...over }));

/** A standalone SQLite data folder with everything a backup takes, and some things it must not. */
function seed(dir: string, tag = "v1") {
  for (const f of ["podium.sqlite", "podium.sqlite-wal", "activity.sqlite", "tls/ca.key", "tls/ca.crt", "tls/previous/serving-1.crt"]) put(path.join(dir, f), `${f} ${tag}`);
  put(path.join(dir, "tls", ".new-abc", "ca.key"), "half made");
  put(path.join(dir, "unrelated.txt"), "not ours");
  record(dir);
}
const BACKED_UP = ["activity.sqlite", "podium.sqlite", "podium.sqlite-wal", "tls/ca.crt", "tls/ca.key", "tls/previous/serving-1.crt"];

/** A sandbox with seeded data and a backup of it in `<root>/backup`. */
const backedUp = (body: (s: Sandbox & { data: string; dir: string }) => unknown) => sandbox(async (s) => {
  const data = path.join(s.home, "data");
  const dir = path.join(s.root, "backup");
  seed(data);
  const r = s.run(["backup", dir]);
  expect(r.stderr).toBe("");
  expect(r.status).toBe(0);
  await body({ ...s, data, dir });
});

describe("podiumctl release check (#1392)", () => {
  const check = (a: [string, string | null], b: [string, string | null]) => releaseCheck({ version: a[0], build: a[1] }, { version: b[0], build: b[1] }) as { refusal: string | null; warning: string | null };

  it("accepts the same release, whose build is empty", () => {
    expect(check(["1.8.0", null], ["1.8.0", null])).toEqual({ refusal: null, warning: null });
    expect(check(["1.8.0", ""], ["1.8.0", null])).toEqual({ refusal: null, warning: null });
  });

  it("accepts the same clean dev build", () => {
    expect(check(["1.8.0", "a1b2c3d4"], ["1.8.0", "a1b2c3d4"])).toEqual({ refusal: null, warning: null });
  });

  it("refuses another version, naming both and what to do", () => {
    const { refusal } = check(["1.7.0", null], ["1.8.0", null]);
    expect(refusal).toContain("1.7.0");
    expect(refusal).toContain("1.8.0");
    expect(refusal).toMatch(/Install Podium 1\.7\.0.*restore.*upgrade/);
  });

  it.each([
    ["another commit", "a1b2c3d4", "99999999"],
    ["a release backup into a dev build", null, "a1b2c3d4"],
    ["a dev backup into a release", "a1b2c3d4", null],
    ["a clean build and a dirty one of the same commit", "a1b2c3d4", "a1b2c3d4-dirty"],
  ])("refuses %s, naming both builds", (_name, backup, installed) => {
    const { refusal } = check(["1.8.0", backup], ["1.8.0", installed]);
    const named = (b: string | null) => (b ? `1.8.0-dev+${b.replace("-dirty", ".dirty")}` : "1.8.0");
    expect(refusal).toContain(`taken from Podium ${named(backup)}, and the installed one is ${named(installed)}`);
    expect(refusal).toContain("Install");
  });

  it("allows the same dirty build, with a warning that the trees may differ", () => {
    const r = check(["1.8.0", "a1b2c3d4-dirty"], ["1.8.0", "a1b2c3d4-dirty"]);
    expect(r.refusal).toBeNull();
    expect(r.warning).toMatch(/uncommitted.*may differ/);
  });

  it("never matches an unknown version, even against itself", () => {
    for (const [a, b] of [["unknown", "unknown"], ["unknown", "1.8.0"], ["1.8.0", "unknown"]]) {
      expect(check([a, null], [b, null]).refusal).toMatch(/version/);
    }
  });
});

describe("podiumctl backup (#1392)", () => {
  it("copies the whole set, privately, with a manifest that records the version and each file's hash", () => backedUp(({ dir, data }) => {
    expect(files(dir)).toEqual([...BACKED_UP, "manifest.json"].sort());
    expect(mode(dir)).toBe(0o700);
    expect(mode(path.join(dir, "tls"))).toBe(0o700);
    for (const f of files(dir)) expect(mode(path.join(dir, f))).toBe(0o600);
    const m = manifestOf(dir);
    expect(m).toMatchObject({ format: 1, version: VERSION, build: null, database: { kind: "sqlite", label: path.join(data, "podium.sqlite") } });
    expect(Number.isNaN(Date.parse(m.takenAt))).toBe(false);
    expect(m.files.map((f) => f.name).sort()).toEqual(BACKED_UP);
    for (const f of m.files) {
      const bytes = fs.readFileSync(path.join(dir, f.name));
      expect(f).toEqual({ name: f.name, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
  }));

  it("records the dev build the server wrote", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    record(data, { build: "a1b2c3d4" });
    const r = run(["backup", path.join(root, "b")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Backed up Podium ${VERSION}-dev+a1b2c3d4 to`);
    expect(manifestOf(path.join(root, "b")).build).toBe("a1b2c3d4");
  }));

  it("takes a relative folder, an empty folder, and activity.sqlite from beside a database kept elsewhere", () => sandbox(({ root, home, run, config }) => {
    const db = path.join(root, "db", "fleet.db");
    const dataDir = path.join(root, "dd");
    config(`PODIUMCTL_MODE=standalone\nPODIUM_DB=sqlite://${db}\nPODIUM_DATA_DIR=${dataDir}`);
    for (const f of [db, `${db}-shm`, path.join(root, "db", "activity.sqlite-wal"), path.join(dataDir, "tls", "ca.crt")]) put(f, "x");
    record(dataDir, { database: { kind: "sqlite", label: db } });
    fs.mkdirSync(path.join(root, "out"), { mode: 0o755 });
    const r = run(["backup", "out"]);
    expect(r.stderr).toBe("");
    expect(files(path.join(root, "out"))).toEqual(["activity.sqlite-wal", "manifest.json", "podium.sqlite", "podium.sqlite-shm", "tls/ca.crt"]);
    expect(mode(path.join(root, "out"))).toBe(0o700);
    expect(files(home)).toEqual(["config.env"]);
  }));

  it("refuses with no folder, a folder with something in it, a file, or a folder inside the data", () => backedUp(({ run, dir, data, root, home }) => {
    expect(run(["backup"]).stderr).toContain("usage: podiumctl backup DIR");
    expect(run(["backup", dir]).stderr).toContain("not empty");
    put(path.join(root, "plain"), "x");
    expect(run(["backup", path.join(root, "plain")]).stderr).toContain("not a folder");
    for (const inside of [data, path.join(data, "backup"), path.join(data, "tls", "b")]) {
      expect(run(["backup", inside]).stderr).toContain("inside");
    }
    fs.symlinkSync(data, path.join(root, "alias"));
    expect(run(["backup", path.join(root, "alias", "b")]).stderr).toContain("inside");
    expect(fs.existsSync(path.join(home, "data", "backup"))).toBe(false);
  }));

  it("refuses without the server's version record, and says to start the server once", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    for (const body of [null, "not json", "{}"]) {
      if (body === null) fs.rmSync(path.join(data, "server-version.json"));
      else fs.writeFileSync(path.join(data, "server-version.json"), body);
      const r = run(["backup", path.join(root, "b")]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("Start the server once");
      expect(fs.existsSync(path.join(root, "b"))).toBe(false);
    }
  }));

  it("refuses a record written for another database", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    record(data, { database: { kind: "sqlite", label: "/elsewhere/podium.sqlite" } });
    const r = run(["backup", path.join(root, "b")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("/elsewhere/podium.sqlite");
    expect(r.stderr).toContain("Start the server once");
  }));

  it("refuses when there is no database file, and for a database in memory", () => sandbox(({ home, root, run, config }) => {
    const data = path.join(home, "data");
    record(data);
    expect(run(["backup", path.join(root, "b")]).stderr).toContain("no database at");
    config("PODIUMCTL_MODE=standalone\nPODIUM_DB=:memory:");
    expect(run(["backup", path.join(root, "b")]).stderr).toContain("in memory");
  }));

  it("refuses a link or a special file in the TLS folder, and leaves no half backup", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    fs.symlinkSync("/etc/hosts", path.join(data, "tls", "serving.key"));
    const r = run(["backup", path.join(root, "b")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("symbolic link or not a regular file");
    expect(fs.existsSync(path.join(root, "b"))).toBe(false);
  }));

  it("refuses --dump for a SQLite database", () => sandbox(({ root, run }) => {
    expect(run(["backup", path.join(root, "b"), "--dump", "x"]).stderr).toContain("--dump is for PostgreSQL and MariaDB");
  }));

  it("empties the folder again when a copy fails part way", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    fs.chmodSync(path.join(data, "tls", "ca.key"), 0o000);
    fs.mkdirSync(path.join(root, "b"));
    try {
      const r = run(["backup", path.join(root, "b")]);
      if (process.getuid?.() === 0) return; // root reads it anyway
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("EACCES");
      expect(fs.readdirSync(path.join(root, "b"))).toEqual([]);
    } finally {
      fs.chmodSync(path.join(data, "tls", "ca.key"), 0o600);
    }
  }));
});

describe("podiumctl backup and restore refuse a running server (#1392)", () => {
  const both = (s: Sandbox) => [["backup", path.join(s.root, "b2")], ["restore", path.join(s.root, "backup"), "--yes"]];

  it("by its pid file", () => backedUp(async (s) => {
    // A stand-in whose command line podiumctl takes for its own server.
    const child = spawn(process.execPath, ["-e", "process.stdout.write('up'); setInterval(() => {}, 1000)", "server/dist/index.js"]);
    try {
      await new Promise((r) => child.stdout.once("data", r));
      fs.writeFileSync(path.join(s.home, "podium.pid"), String(child.pid));
      for (const args of both(s)) {
        const r = s.run(args);
        expect(r.status).toBe(1);
        expect(r.stderr).toContain(`running (pid ${child.pid})`);
      }
    } finally {
      child.kill("SIGKILL");
    }
  }));

  it.each(["podman", "docker"])("by a running container under %s, in standalone mode too", (engine) => backedUp((s) => {
    fs.writeFileSync(path.join(s.bin, engine), `#!/bin/sh\ncase "$1" in\n  --version) exit 0 ;;\n  container) echo "running healthy" ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
    for (const args of both(s)) {
      const r = s.run(args);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`running under ${engine}`);
    }
  }));

  it("by the health check, for a server with no pid file (npm start)", () => backedUp(async (s) => {
    const server = http.createServer((req, res) => { res.statusCode = req.url === "/api/health" ? 200 : 404; res.end("ok"); });
    await new Promise<void>((r) => server.listen(s.port, "127.0.0.1", r));
    try {
      for (const args of both(s)) {
        const r = await promisify(execFile)(process.execPath, [path.join(s.root, "repo", "bin", "podiumctl"), ...args], { env: { PATH: s.bin, HOME: s.root, PODIUMCTL_HOME: s.home } }).then(() => null, (e: { stderr: string }) => e);
        expect(r?.stderr).toContain(`answers at http://127.0.0.1:${s.port}`);
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
  }));
});

describe("podiumctl restore (#1392)", () => {
  /** What the data folder looks like after a later run: other contents, and files the backup does not have. */
  function later(data: string) {
    for (const f of ["podium.sqlite", "podium.sqlite-wal", "podium.sqlite-shm", "activity.sqlite", "activity.sqlite-wal", "activity.sqlite-shm", "tls/ca.key", "tls/ca.crt", "tls/cross.crt"]) put(path.join(data, f), `${f} later`);
  }
  const aside = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith("pre-restore-"));
  const leftovers = (dir: string) => fs.readdirSync(dir).filter((n) => n.startsWith(".restore-staging-"));

  it("replaces the whole set, moving stale -wal, -shm and extra files aside with the version record", () => backedUp(({ run, dir, data }) => {
    later(data);
    const r = run(["restore", dir, "--yes"]);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    for (const f of BACKED_UP) expect(text(path.join(data, f))).toBe(`${f} v1`);
    for (const f of ["podium.sqlite-shm", "activity.sqlite-wal", "activity.sqlite-shm", "tls/cross.crt", "server-version.json", "tls/.new-abc/ca.key"]) {
      if (f.startsWith("tls/.new")) continue; // reserved names are not part of the set
      expect(fs.existsSync(path.join(data, f))).toBe(false);
    }
    expect(text(path.join(data, "unrelated.txt"))).toBe("not ours");
    const [old] = aside(data);
    expect(mode(path.join(data, old))).toBe(0o700);
    expect(files(path.join(data, old))).toEqual(["activity.sqlite", "activity.sqlite-shm", "activity.sqlite-wal", "podium.sqlite", "podium.sqlite-shm", "podium.sqlite-wal", "server-version.json"]);
    expect(text(path.join(data, old, "podium.sqlite"))).toBe("podium.sqlite later");
    const [oldTls] = aside(path.join(data, "tls"));
    expect(files(path.join(data, "tls", oldTls))).toEqual(["ca.crt", "ca.key", "cross.crt", "previous/serving-1.crt"]);
    expect(leftovers(data)).toEqual([]);
    expect(leftovers(path.join(data, "tls"))).toEqual([]);
    expect(r.stdout).toContain(path.join(data, old));
  }));

  it("restores into an empty home without --yes, and a later backup waits for the server to start", () => backedUp(({ run, dir, data, root }) => {
    fs.rmSync(data, { recursive: true });
    const r = run(["restore", dir]);
    expect(r.stderr).toBe("");
    expect(files(data)).toEqual(BACKED_UP);
    expect(aside(data)).toEqual([]);
    expect(run(["backup", path.join(root, "b2")]).stderr).toContain("Start the server once");
  }));

  it("does not put an earlier pre-restore folder into a backup", () => backedUp(({ run, dir, data, root }) => {
    expect(run(["restore", dir, "--yes"]).status).toBe(0);
    record(data);
    expect(run(["backup", path.join(root, "b2")]).status).toBe(0);
    expect(files(path.join(root, "b2"))).toEqual([...BACKED_UP, "manifest.json"].sort());
  }));

  /** Runs a restore that must be refused, and shows the data did not change. */
  function refused(s: Sandbox & { data: string; dir: string }, message: RegExp | string) {
    later(s.data);
    const before = files(s.data).map((f) => [f, text(path.join(s.data, f))]);
    const r = s.run(["restore", s.dir, "--yes"]);
    expect(r.status).toBe(1);
    if (typeof message === "string") expect(r.stderr).toContain(message);
    else expect(r.stderr).toMatch(message);
    expect(files(s.data).map((f) => [f, text(path.join(s.data, f))])).toEqual(before);
  }

  it("needs --yes to replace existing data", () => backedUp(({ run, dir, data }) => {
    const r = run(["restore", dir]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("--yes");
    expect(text(path.join(data, "podium.sqlite"))).toBe("podium.sqlite v1");
    expect(aside(data)).toEqual([]);
  }));

  it("refuses a different version, naming both", () => backedUp((s) => {
    editManifest(s.dir, (m) => { m.version = "0.0.1"; });
    refused(s, new RegExp(`0\\.0\\.1.*${VERSION.replace(/\./g, "\\.")}`));
  }));

  it("refuses an unknown version", () => backedUp((s) => {
    editManifest(s.dir, (m) => { m.version = "unknown"; });
    refused(s, "version");
  }));

  it("refuses a release backup into a dev build, and the reverse", async () => {
    await backedUp((s) => {
      s.installBuild("a1b2c3d4");
      refused(s, "-dev+a1b2c3d4");
    });
    await backedUp((s) => {
      editManifest(s.dir, (m) => { m.build = "a1b2c3d4"; });
      refused(s, "-dev+a1b2c3d4");
    });
  });

  it("restores the same dirty build with a warning", () => backedUp(({ run, dir, installBuild }) => {
    editManifest(dir, (m) => { m.build = "a1b2c3d4-dirty"; });
    installBuild("a1b2c3d4-dirty");
    const r = run(["restore", dir, "--yes"]);
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/warning: .*may differ/);
  }));

  it("refuses a different database kind", () => backedUp((s) => {
    editManifest(s.dir, (m) => { m.database.kind = "postgres"; });
    refused(s, "backup of a postgres database");
  }));

  it("refuses a changed file before anything changes", () => backedUp((s) => {
    fs.writeFileSync(path.join(s.dir, "tls", "ca.key"), "tls/ca.key v2");
    refused(s, "tls/ca.key does not match");
  }));

  it("refuses a file the manifest lists and the folder lacks, and one the folder has and the manifest does not", async () => {
    await backedUp((s) => {
      fs.rmSync(path.join(s.dir, "podium.sqlite-wal"));
      refused(s, "podium.sqlite-wal");
    });
    await backedUp((s) => {
      put(path.join(s.dir, "tls", "extra.key"), "x");
      refused(s, "tls/extra.key");
    });
  });

  it("never follows a path the manifest names", () => backedUp((s) => {
    put(path.join(s.root, "outside"), "mine");
    editManifest(s.dir, (m) => { m.files.push({ name: "../outside", size: 4, sha256: createHash("sha256").update("mine").digest("hex") }); });
    refused(s, '"../outside"');
    expect(text(path.join(s.root, "outside"))).toBe("mine");
  }));

  it.each(["podium.sqlite", "tls/ca.key", "tls", "manifest.json"])("refuses a symbolic link at %s", (name) => backedUp((s) => {
    const real = path.join(s.root, "moved");
    fs.renameSync(path.join(s.dir, name), real);
    fs.symlinkSync(real, path.join(s.dir, name));
    refused(s, "symbolic link or not a regular file");
  }));

  it("refuses something that is not a regular file", () => backedUp((s) => {
    fs.rmSync(path.join(s.dir, "podium.sqlite"));
    fs.mkdirSync(path.join(s.dir, "podium.sqlite"));
    refused(s, "not a regular file");
  }));

  it("refuses a folder that is no backup, a manifest it cannot read, another format and a backup without the database", async () => {
    await backedUp((s) => {
      expect(s.run(["restore"]).stderr).toContain("usage: podiumctl restore DIR");
      expect(s.run(["restore", path.join(s.root, "nothing")]).stderr).toContain("not a Podium backup");
      for (const body of ["garbage", "null", '{"format":1}']) {
        fs.writeFileSync(path.join(s.dir, "manifest.json"), body);
        refused(s, "not a Podium backup");
      }
    });
    await backedUp((s) => {
      editManifest(s.dir, (m) => { m.format = 2; });
      refused(s, "format 2");
    });
    await backedUp((s) => {
      fs.rmSync(path.join(s.dir, "podium.sqlite"));
      editManifest(s.dir, (m) => { m.files = m.files.filter((f) => f.name !== "podium.sqlite"); });
      refused(s, "holds no podium.sqlite");
    });
  });

  it("refuses a backup folder inside the data", () => backedUp((s) => {
    const inside = path.join(s.data, "tls", "kept");
    fs.cpSync(s.dir, inside, { recursive: true });
    const r = s.run(["restore", inside, "--yes"]);
    expect(r.stderr).toContain("inside");
    expect(aside(s.data)).toEqual([]);
  }));

  it("refuses a link where the database is, rather than replacing it", () => backedUp((s) => {
    const real = path.join(s.root, "real.sqlite");
    fs.renameSync(path.join(s.data, "podium.sqlite"), real);
    fs.symlinkSync(real, path.join(s.data, "podium.sqlite"));
    const r = s.run(["restore", s.dir, "--yes"]);
    expect(r.stderr).toContain("symbolic link");
    expect(text(real)).toBe("podium.sqlite v1");
  }));

  it("puts every file back when a move fails", () => backedUp(({ data }) => {
    later(data);
    const before = files(data).map((f) => [f, text(path.join(data, f))]);
    const tls = path.join(data, "tls");
    put(path.join(data, ".restore-staging-t", "podium.sqlite"), "new");
    put(path.join(tls, ".restore-staging-t", "ca.key"), "new");
    const plan = { roots: [{ dir: data, names: ["podium.sqlite", "podium.sqlite-wal", "server-version.json"] }, { dir: tls, names: null }], staging: ".restore-staging-t", aside: "pre-restore-t" };
    let moves = 0;
    // The fifth move on is somewhere in the middle of the aside moves; the later ones undo.
    for (const failAt of [1, 5, 8]) {
      moves = 0;
      const rename = (from: string, to: string) => { if (++moves === failAt) throw new Error("disk full"); fs.renameSync(from, to); };
      put(path.join(data, ".restore-staging-t", "podium.sqlite"), "new");
      put(path.join(tls, ".restore-staging-t", "ca.key"), "new");
      expect(() => dataFiles(fs, path, crypto).swap(plan, rename)).toThrow(/disk full.*nothing was replaced/);
      expect(files(data).filter((f) => !f.includes(".restore-staging-")).map((f) => [f, text(path.join(data, f))])).toEqual(before.filter(([f]) => !f!.includes(".restore-staging-")));
      expect(aside(data)).toEqual([]);
      expect(aside(tls)).toEqual([]);
    }
    // And when undoing fails too, it says where the originals are.
    let n = 0;
    const broken = (from: string, to: string) => { if (++n > 2) throw new Error("disk gone"); fs.renameSync(from, to); };
    expect(() => dataFiles(fs, path, crypto).swap(plan, broken)).toThrow(/could not be put back.*pre-restore-t/);
  }));

  it("does not overwrite a file that was not moved aside", () => backedUp(({ data }) => {
    put(path.join(data, ".restore-staging-t", "podium.sqlite"), "new");
    const plan = { roots: [{ dir: data, names: [] }], staging: ".restore-staging-t", aside: "pre-restore-t" };
    expect(() => dataFiles(fs, path, crypto).swap(plan)).toThrow(/already exists/);
    expect(text(path.join(data, "podium.sqlite"))).toBe("podium.sqlite v1");
  }));
});

describe("podiumctl backup and restore of a database on the network (#1392)", () => {
  const URL_ = "postgres://podium:hunter2@db.lan:5432/podium";
  const networked = (body: (s: Sandbox & { data: string; dir: string; dump: string }) => unknown, kind = "postgres", url = URL_) => sandbox(async (s) => {
    const data = path.join(s.home, "data");
    put(path.join(data, "tls", "ca.key"), "key v1");
    record(data, { database: { kind, label: "db.lan:5432/podium" } });
    const dump = path.join(s.root, "my.dump");
    put(dump, "the dump");
    await body({ ...s, data, dir: path.join(s.root, "backup"), dump });
  }, `PODIUMCTL_MODE=standalone\nPODIUM_DB=${url}`);

  it("needs the dump, and a dump that holds something", () => networked(({ run, dir, root }) => {
    expect(run(["backup", dir]).stderr).toContain("--dump FILE");
    expect(run(["backup", dir, "--dump", path.join(root, "none")]).stderr).toContain("no dump file");
    put(path.join(root, "empty"), "");
    expect(run(["backup", dir, "--dump", path.join(root, "empty")]).stderr).toContain("empty");
    expect(run(["backup", dir, "--dump", root]).stderr).toContain("no dump file");
    expect(run(["backup", dir, "--dump"]).stderr).toContain("--dump needs a value");
    expect(fs.existsSync(dir)).toBe(false);
  }));

  it.each([["postgres", URL_], ["postgres", "postgresql://podium:hunter2@db.lan:5432/podium"], ["mariadb", "mariadb://podium:hunter2@db.lan:5432/podium"]])("backs up the TLS folder and the %s dump, and restores the TLS folder (%s)", (kind, url) => networked(({ run, dir, dump, data, home }) => {
    const b = run(["backup", dir, "--dump", dump]);
    expect(b.stderr).toBe("");
    expect(files(dir)).toEqual(["database.dump", "manifest.json", "tls/ca.key"]);
    expect(manifestOf(dir).database).toEqual({ kind, label: "db.lan:5432/podium" });
    put(path.join(data, "tls", "ca.key"), "key later");
    const r = run(["restore", dir, "--yes"]);
    expect(r.stderr).toBe("");
    expect(text(path.join(data, "tls", "ca.key"))).toBe("key v1");
    expect(r.stdout).toContain(`load ${path.join(dir, "database.dump")}`);
    expect(r.stdout).toContain("db.lan:5432/podium");
    expect(r.stdout).toContain("cannot check");
    expect(text(path.join(dir, "database.dump"))).toBe("the dump");
    for (const out of [b.stdout, r.stdout, fs.readFileSync(path.join(dir, "manifest.json"), "utf8")]) expect(out).not.toMatch(/hunter2|podium:/);
    expect(fs.existsSync(path.join(home, "data", "podium.sqlite"))).toBe(false);
  }, kind, url));

  it("refuses a record from the other kind of database at the same address", () => networked(({ run, dir, dump }) => {
    expect(run(["backup", dir, "--dump", dump]).stderr).toContain("Start the server once");
  }, "mariadb"));

  it("refuses a PODIUM_DB it cannot name safely or does not know", () => sandbox(({ root, run, config }) => {
    config("PODIUMCTL_MODE=standalone\nPODIUM_DB=postgres://podium:pa#ss@db.lan/podium");
    const r = run(["backup", path.join(root, "b")]);
    expect(r.status).toBe(1);
    expect(r.stderr).not.toContain("pa#ss");
    config("PODIUMCTL_MODE=standalone\nPODIUM_DB=mysql://db.lan/podium");
    expect(run(["backup", path.join(root, "b")]).stderr).toContain("mysql");
  }));

  it("refuses a SQLite restore of a dump backup", () => networked(({ run, dir, dump, config }) => {
    expect(run(["backup", dir, "--dump", dump]).status).toBe(0);
    config("PODIUMCTL_MODE=standalone");
    expect(run(["restore", dir, "--yes"]).stderr).toContain("backup of a postgres database");
  }));
});

describe("podiumctl backup and restore in container mode (#1392)", () => {
  /**
   * A stand-in engine. `run` does what the real one would: it runs the script podiumctl sends, on this machine, with the
   * mounted paths put where this test keeps them. Every call is written down.
   */
  function fakeEngine(s: Sandbox, opts: { volume?: boolean; image?: boolean; build?: string; fail?: boolean; imageName?: string } = {}) {
    const vol = path.join(s.root, "volume");
    const app = path.join(s.root, "image-app");
    const calls = path.join(s.root, "calls");
    put(path.join(app, "package.json"), JSON.stringify({ version: VERSION }));
    put(path.join(app, "build.json"), JSON.stringify({ build: opts.build ?? "" })); // what the image holds
    fs.writeFileSync(path.join(s.bin, "podman"), `#!${process.execPath}
const fs = require('fs');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
if (argv[0] !== 'run') fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(argv) + '\\n');
if (['--version', 'info'].includes(argv[0])) process.exit(0);
if (argv[0] === 'volume') process.exit(${opts.volume === false ? 1 : 0});
if (argv[0] === 'image') process.exit(${opts.image === false ? 1 : 0});
if (argv[0] !== 'run') process.exit(1);
const at = argv.indexOf(${JSON.stringify(opts.imageName ?? "localhost/podium:latest")});
const [node, e, script, op, arg] = argv.slice(at + 1);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify([...argv.slice(0, at + 1), op]) + '\\n');
if (${!!opts.fail}) { process.stderr.write('Error: the engine broke'); process.exit(125); }
const tls = argv.find((a) => a.includes(':/data/tls'));
const mapped = arg.split('"/data/tls').join('"' + (tls ? tls.split(':')[0] : ${JSON.stringify(path.join(vol, "tls"))})).split('"/data').join('"' + ${JSON.stringify(vol)}).split('"/app/server').join('"' + ${JSON.stringify(app)});
process.exit(spawnSync(${JSON.stringify(process.execPath)}, [e, script, op, mapped], { stdio: 'inherit', env: {} }).status ?? 1);
`, { mode: 0o755 });
    return { vol, called: () => fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) };
  }
  function seedVolume(vol: string, hostTls: string) {
    for (const f of ["podium.sqlite", "activity.sqlite"]) put(path.join(vol, f), `${f} v1`);
    put(path.join(hostTls, "ca.key"), "key v1");
    record(vol, { database: { kind: "sqlite", label: "/data/podium.sqlite" } });
  }
  const container = (body: (s: Sandbox) => unknown) => sandbox(body, "PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");

  it("copies out of and back into the volume and the TLS folder through the image, passing no environment", () => container((s) => {
    const { vol, called } = fakeEngine(s);
    const hostTls = path.join(s.home, "tls");
    seedVolume(vol, hostTls);
    const dir = path.join(s.root, "backup");
    const b = s.run(["backup", dir]);
    expect(b.stderr).toBe("");
    expect(files(dir)).toEqual(["activity.sqlite", "manifest.json", "podium.sqlite", "tls/ca.key"]);
    expect(manifestOf(dir).database).toEqual({ kind: "sqlite", label: "/data/podium.sqlite" });

    put(path.join(vol, "podium.sqlite"), "later");
    put(path.join(vol, "podium.sqlite-wal"), "stale");
    fs.rmSync(hostTls, { recursive: true });
    const r = s.run(["restore", dir, "--yes"]);
    expect(r.stderr).toBe("");
    expect(text(path.join(vol, "podium.sqlite"))).toBe("podium.sqlite v1");
    expect(fs.existsSync(path.join(vol, "podium.sqlite-wal"))).toBe(false);
    expect(text(path.join(hostTls, "ca.key"))).toBe("key v1");
    expect(mode(hostTls)).toBe(0o700);
    expect(r.stdout).toContain("in the volume podium-data");

    const runs = called().filter((c) => c[0] === "run");
    expect(runs.length).toBeGreaterThan(4);
    for (const c of runs) {
      expect(c).not.toContain("-e");
      expect(c).not.toContain("--env");
      expect(c).not.toContain("-d");
      expect(c.slice(0, 10)).toEqual(["run", "--rm", "-i", "--log-driver", "none", "--network", "none", "--cap-drop", "ALL", "--security-opt"]);
      expect(c).toContain("podium-data:/data");
    }
    expect(runs.some((c) => c.includes(`${hostTls}:/data/tls:U`))).toBe(true);
    expect(called().some((c) => c[0] === "cp")).toBe(false);
  }));

  it("shows a TLS folder's pre-restore folder by its path on this machine", () => container((s) => {
    const { vol } = fakeEngine(s);
    seedVolume(vol, path.join(s.home, "tls"));
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir]).status).toBe(0);
    const r = s.run(["restore", dir, "--yes"]);
    expect(r.stdout).toContain(path.join(s.home, "tls", "pre-restore-"));
  }));

  it("backs up and restores the TLS folder beside a database on the network", () => sandbox((s) => {
    const { vol } = fakeEngine(s);
    put(path.join(s.home, "tls", "ca.key"), "key v1");
    record(vol, { database: { kind: "mariadb", label: "db.lan:3306/podium" } });
    put(path.join(s.root, "d.sql"), "the dump");
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir, "--dump", "d.sql"]).stderr).toBe("");
    expect(files(dir)).toEqual(["database.dump", "manifest.json", "tls/ca.key"]);
    put(path.join(s.home, "tls", "ca.key"), "key later");
    expect(s.run(["restore", dir, "--yes"]).stderr).toBe("");
    expect(text(path.join(s.home, "tls", "ca.key"))).toBe("key v1");
    expect(fs.existsSync(path.join(vol, "server-version.json"))).toBe(false);
  }, "PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman\nPODIUM_DB=mariadb://u:hunter2@db.lan:3306/podium"));

  it("takes the installed version and build from the image", () => container((s) => {
    const { vol } = fakeEngine(s, { build: "a1b2c3d4" });
    seedVolume(vol, path.join(s.home, "tls"));
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir]).status).toBe(0);
    const r = s.run(["restore", dir, "--yes"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("-dev+a1b2c3d4");
    expect(text(path.join(vol, "podium.sqlite"))).toBe("podium.sqlite v1");
  }));

  it("refuses with no image, and a backup with no volume", async () => {
    await container((s) => {
      fakeEngine(s, { image: false });
      expect(s.run(["backup", path.join(s.root, "b")]).stderr).toContain("podiumctl build");
      expect(s.run(["restore", path.join(s.root, "b")]).stderr).toContain("podiumctl build");
    });
    await container((s) => {
      const { called } = fakeEngine(s, { volume: false });
      expect(s.run(["backup", path.join(s.root, "b")]).stderr).toContain("no data volume");
      expect(called().some((c) => c[0] === "run")).toBe(false);
    });
  });

  it("reports the engine's own words when a copy fails", () => container((s) => {
    fakeEngine(s, { fail: true });
    const r = s.run(["backup", path.join(s.root, "b")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the engine broke");
    expect(r.stderr).not.toContain("    at ");
  }));

  it("reaches an instance's own volume and image, never the install's (#1624)", () => container((s) => {
    const { vol, called } = fakeEngine(s, { imageName: "localhost/podium-t1:latest" });
    seedVolume(vol, path.join(s.home, "tls"));
    const dir = path.join(s.root, "backup");
    const env = { PODIUMCTL_INSTANCE: "t1", PODIUM_ISSUE: "1624" };
    const b = s.run(["backup", dir], env);
    expect(b.stderr).toBe("");
    expect(b.status).toBe(0);
    const r = s.run(["restore", dir, "--yes"], env);
    expect(r.stderr).toBe("");
    expect(r.stdout).toContain("in the volume podium-t1-data");
    const runs = called().filter((c) => c[0] === "run");
    expect(runs.length).toBeGreaterThan(4);
    for (const c of runs) {
      expect(c).toContain("podium-t1-data:/data");
      expect(c).toContain("localhost/podium-t1:latest");
      expect(c).toContain("dev.podium.issue=1624");
      expect(c).not.toContain("podium-data:/data");
      expect(c).not.toContain("localhost/podium:latest");
    }
    for (const c of called()) expect(c.filter((a) => /^(podium-data|localhost\/podium:latest)$/.test(a))).toEqual([]);
  }));

  it("mounts the TLS folder as the server's container does, under each engine", () => {
    const base = { image: "img", volume: "vol" };
    expect(dataRunArgs({ ...base, engine: "podman", tlsDir: "/h/tls" })).toEqual(["run", "--rm", "-i", "--log-driver", "none", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-v", "vol:/data", "-v", "/h/tls:/data/tls:U", "img"]);
    expect(dataRunArgs({ ...base, engine: "docker", tlsDir: "/h/tls" })).toContain("/h/tls:/data/tls");
    expect(dataRunArgs({ ...base, engine: "docker", tlsDir: null }).join(" ")).not.toContain("/data/tls");
  });
});

describe("podiumctl PODIUMCTL_INSTANCE names every object for a throwaway run (#1624)", () => {
  /** The install's own objects, and the fixed names of a database podiumctl runs (SPEC 4, "A database podiumctl runs"). An instance's engine calls name none of them. */
  const FIXED = ["podium", "podium-data", "localhost/podium:latest", "podium-postgres", "podium-postgres-data", "podium-mariadb", "podium-mariadb-data", "podium-net"];
  /** Whether one engine argument names an object: the name alone, or a volume mounted as `name:/path`. */
  const names = (arg: string, name: string) => arg === name || arg.startsWith(`${name}:/`);
  const container = "PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman";

  /**
   * A stand-in podman that writes down every call. It runs nothing: a container is "running" while `<root>/running` exists, and a
   * volume exists while `<root>/volume` does (`volume create` makes it, `volume rm` removes it).
   */
  function standIn(s: Sandbox) {
    const J = JSON.stringify;
    fs.writeFileSync(path.join(s.bin, "podman"), `#!${process.execPath}
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(${J(path.join(s.root, "calls"))}, JSON.stringify(argv) + '\\n');
const [a, b] = argv;
if (a === 'container' && b === 'inspect') {
  if (!fs.existsSync(${J(path.join(s.root, "running"))})) process.exit(1);
  process.stdout.write(argv.some((x) => x.includes('Mounts')) ? '[{"Destination":"/data/tls"}]' : 'running healthy');
} else if (a === 'volume' && b === 'inspect') process.exit(fs.existsSync(${J(path.join(s.root, "volume"))}) ? 0 : 1);
else if (a === 'volume' && b === 'create') fs.writeFileSync(${J(path.join(s.root, "volume"))}, '');
else if (a === 'volume' && b === 'rm') fs.rmSync(${J(path.join(s.root, "volume"))}, { force: true });
`, { mode: 0o755 });
  }

  const COMMANDS = [["build"], ["start"], ["stop"], ["restart"], ["status"], ["logs"], ["shell"], ["health"], ["config"], ["backup", "BACKUP"], ["restore", "BACKUP", "--yes"], ["rm"], ["rm", "--purge", "--yes"]];

  /** Runs every command, with the container stopped and then running, and returns each one's engine calls. */
  function everyCommand(s: Sandbox, env: Record<string, string>) {
    const calls = path.join(s.root, "calls");
    const out: { cmd: string; calls: string[][]; stdout: string }[] = [];
    for (const state of ["stopped", "running"]) {
      if (state === "running") fs.writeFileSync(path.join(s.root, "running"), "");
      for (const args of COMMANDS) {
        // A backup needs a volume to look at; `start` under an instance has made it already, and `rm --purge` takes it away.
        if (args[0] === "backup") fs.writeFileSync(path.join(s.root, "volume"), "");
        fs.rmSync(calls, { force: true });
        const r = s.run(args.map((a) => (a === "BACKUP" ? path.join(s.root, "backup") : a)), env);
        out.push({ cmd: `${state}: ${args.join(" ")}`, calls: fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]) : [], stdout: r.stdout });
      }
    }
    return out;
  }

  it("names each object as the design's table says, the database's included", () => {
    expect(objectNames()).toEqual({
      container: "podium", volume: "podium-data", image: "localhost/podium:latest", network: "podium-net",
      db: { postgres: { container: "podium-postgres", volume: "podium-postgres-data" }, mariadb: { container: "podium-mariadb", volume: "podium-mariadb-data" } },
    });
    expect(objectNames("t1")).toEqual({
      container: "podium-t1", volume: "podium-t1-data", image: "localhost/podium-t1:latest", network: "podium-t1-net",
      db: { postgres: { container: "podium-t1-postgres", volume: "podium-t1-postgres-data" }, mariadb: { container: "podium-t1-mariadb", volume: "podium-t1-mariadb-data" } },
    });
    const all = (n: ReturnType<typeof objectNames>) => [n.container, n.volume, n.image, n.db.postgres.container, n.db.postgres.volume, n.db.mariadb.container, n.db.mariadb.volume, n.network];
    expect(all(objectNames())).toEqual(FIXED);
  });

  it("names none of the install's objects in any engine call under an instance, and names the instance's in every command that reaches the engine", () => sandbox((s) => {
    standIn(s);
    const runs = everyCommand(s, { PODIUMCTL_INSTANCE: "t1", PODIUM_ISSUE: "1624" });
    const bad = runs.flatMap((r) => r.calls.filter((c) => c.some((a) => FIXED.some((n) => names(a, n)))).map((c) => `${r.cmd}: ${c.join(" ")}`));
    expect(bad).toEqual([]);
    const mine = ["podium-t1", "podium-t1-data", "localhost/podium-t1:latest"];
    for (const r of runs.filter((x) => !/: (health|config)$/.test(x.cmd))) {
      expect(r.calls.some((c) => c.some((a) => mine.some((n) => names(a, n)))), r.cmd).toBe(true);
    }
    for (const n of mine) expect(runs.some((r) => r.calls.some((c) => c.some((a) => names(a, n)))), n).toBe(true);
  }, container));

  it("puts the issue, branch and worktree labels on everything it makes under an instance, the volume included", () => sandbox((s) => {
    standIn(s);
    const runs = everyCommand(s, { PODIUMCTL_INSTANCE: "t1", PODIUM_ISSUE: "1624" });
    const makes = runs.flatMap((r) => r.calls.filter((c) => c[0] === "run" || c[0] === "build" || (c[0] === "volume" && c[1] === "create")));
    expect(makes.filter((c) => c[0] === "run" && c.includes("-d"))).toHaveLength(2); // the stopped start and the stopped restart
    expect(makes.filter((c) => c[0] === "build")).toHaveLength(2);
    expect(makes.filter((c) => c[0] === "volume")).toEqual([["volume", "create", "--label", "dev.podium.issue=1624", "--label", "dev.podium.branch=none", "--label", `dev.podium.worktree=${path.join(s.root, "repo")}`, "podium-t1-data"]]);
    for (const c of makes) {
      expect(c, c.join(" ")).toEqual(expect.arrayContaining(["dev.podium.issue=1624", "dev.podium.branch=none", `dev.podium.worktree=${path.join(s.root, "repo")}`]));
    }
    // The volume is made, with its labels, before the container that mounts it.
    const start = runs.find((r) => r.cmd === "stopped: start")!.calls;
    expect(start.findIndex((c) => c[0] === "volume" && c[1] === "create")).toBeLessThan(start.findIndex((c) => c[0] === "run"));
  }, container));

  it("gives an install without the variable the same engine arguments as before", () => sandbox((s) => {
    standIn(s);
    const runs = everyCommand(s, {});
    const shown = runs.map((r) => [r.cmd, ...r.calls.map((c) => c.map((a) => (a.startsWith("const ops = ") ? "<data helper>" : a.split(s.root).join("<root>").split(`:${s.port}:`).join(":<port>:"))))]);
    expect(shown).toEqual(BEFORE_1624);
  }, container));

  it.each(["", "T1", "t-1", "t_1", "t 1", "a".repeat(21), "data", "net", "postgres", "mariadb", "test", "e2e"])("refuses the instance name %j before it does anything", (name) => sandbox((s) => {
    standIn(s);
    const r = s.run(["status"], { PODIUMCTL_INSTANCE: name });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("PODIUMCTL_INSTANCE");
    expect(fs.existsSync(path.join(s.root, "calls"))).toBe(false);
  }, container));

  it.each(["t1", "0", "a".repeat(20), "e2e1", "datanet"])("takes the instance name %j", (name) => sandbox((s) => {
    const r = s.run(["url"], { PODIUMCTL_INSTANCE: name });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  }));

  it("refuses an instance with no PODIUMCTL_HOME of its own, so it can never read or purge the install's config and passwords", () => sandbox((s) => {
    standIn(s);
    for (const cmd of [["status"], ["rm", "--purge", "--yes"]]) {
      const r = s.run(cmd, { PODIUMCTL_INSTANCE: "t1", PODIUMCTL_HOME: "" });
      expect(r.status, cmd.join(" ")).toBe(1);
      expect(r.stderr).toContain("PODIUMCTL_INSTANCE needs its own PODIUMCTL_HOME");
      expect(r.stderr).toContain("Nothing was done");
    }
    expect(fs.existsSync(path.join(s.root, "calls"))).toBe(false);
    expect(fs.existsSync(path.join(s.home, "config.env"))).toBe(true);
  }, container));

  it("refuses enable and disable, whose boot unit belongs to the install, and writes no unit", () => sandbox((s) => {
    for (const cmd of ["enable", "disable"]) {
      const r = s.run([cmd], { PODIUMCTL_INSTANCE: "t1" });
      expect(r.status, cmd).toBe(1);
      expect(r.stderr).toContain("PODIUMCTL_INSTANCE");
    }
    expect(fs.existsSync(path.join(s.root, "Library"))).toBe(false);
    expect(fs.existsSync(path.join(s.root, ".config"))).toBe(false);
  }));

  it("is never saved: config set refuses it, and the config file never holds it", () => sandbox((s) => {
    expect(s.run(["config", "set", "PODIUMCTL_INSTANCE=t1"]).status).toBe(1);
    expect(s.run(["url", "--port", "4999"], { PODIUMCTL_INSTANCE: "t1" }).status).toBe(0);
    expect(fs.readFileSync(path.join(s.home, "config.env"), "utf8")).not.toContain("INSTANCE");
  }));

  it("status names the instance and its objects, and says the boot unit is not the instance's; an install without one shows neither", () => sandbox((s) => {
    standIn(s);
    const r = s.run(["status"], { PODIUMCTL_INSTANCE: "t1" });
    expect(r.stdout).toContain("instance: t1 (container podium-t1, volume podium-t1-data, image localhost/podium-t1:latest)");
    expect(r.stdout).toMatch(/on boot: +not for an instance/);
    const plain = s.run(["status"]);
    expect(plain.stdout).not.toContain("instance:");
    expect(plain.stdout).toMatch(/on boot: +disabled/);
  }, container));

  it("--help describes the variable", () => sandbox((s) => {
    const help = s.run(["--help"]).stdout;
    expect(help).toContain("PODIUMCTL_INSTANCE");
    expect(help).toContain("podium-NAME-data");
    expect(help).toContain("localhost/podium-NAME:latest");
    expect(help).toMatch(/enable and disable refuse/);
  }));

  it("derives the labels as scripts/container-labels.mjs does", async () => {
    const labels = await import("./container-labels.mjs");
    for (const branch of ["issue/1624-x", "review/7-y", "hotfix/3", "development", "detached", "none", "issue/x-1"]) {
      for (const env of [{}, { PODIUM_ISSUE: "77" }, { PODIUM_ISSUE: "none" }, { PODIUM_ISSUE: "x y" }]) {
        expect(checkoutLabels({ branch, worktree: "/w/x" }, env), `${branch} ${JSON.stringify(env)}`).toEqual(labels.labelsFor({ branch, worktree: "/w/x", env }));
      }
    }
    const here = path.join(__dirname, "..");
    expect(readCheckout(here)).toEqual(labels.readCheckout(here));
  });
});

describe("podiumctl backup and restore help (#1392)", () => {
  it("says what they take, what a restore checks and what is not checked", () => sandbox(({ run }) => {
    const out = run(["--help"]).stdout;
    expect(out).toContain("backup DIR");
    expect(out).toContain("restore DIR");
    expect(out).toContain("--dump FILE");
    expect(out).toContain("--yes");
    expect(out).toContain("version and build");
    expect(out).toContain("not checked");
  }));
});

describe("podiumctl label (#1394)", () => {
  it("answers as plugin/core/versionLabel.ts does, for every kind of build and for input that is not one", () => {
    const versions = ["1.8.0", "0.2.0", "unknown", "1.8", "1.8.0-rc1"];
    const builds = [null, undefined, "", "a1b2c3d4", "a1b2c3d4-dirty", "a1b2c3d", "ABCDEF12", "not a hash", " a1b2c3d4 ", "a1b2c3d4-dirty-dirty"];
    const days = [null, undefined, "", "20261201", "20260230", "2026-12-01", "99999999", "20240229"];
    let n = 0;
    for (const v of versions) for (const b of builds) for (const d of days) {
      expect(podiumctlLabel(v, b, d), `${v} ${b} ${d}`).toBe(versionLabel(v, b, d));
      n++;
    }
    expect(n).toBe(versions.length * builds.length * days.length);
  });

  it("names the four kinds the mockup shows", () => {
    expect(podiumctlLabel("1.8.0", null, null)).toBe("1.8.0");
    expect(podiumctlLabel("1.8.0", "a1b2c3d4", null)).toBe("1.8.0-dev+a1b2c3d4");
    expect(podiumctlLabel("1.8.0", "a1b2c3d4-dirty", null)).toBe("1.8.0-dev+a1b2c3d4.dirty");
    expect(podiumctlLabel("1.8.0", "a1b2c3d4", "20261201")).toBe("1.8.0-nightly.20261201+a1b2c3d4");
  });

  it("is the label a backup of a nightly names, and installed() reads the day beside the build", () => sandbox(({ home, root, run }) => {
    const data = path.join(home, "data");
    seed(data);
    record(data, { build: "a1b2c3d4", nightly: "20261201" });
    const r = run(["backup", path.join(root, "b")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain(`Backed up Podium ${VERSION}-nightly.20261201+a1b2c3d4 to`);
    expect(manifestOf(path.join(root, "b")).nightly).toBe("20261201");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-label-"));
    try {
      put(path.join(dir, "package.json"), JSON.stringify({ version: "1.8.0" }));
      put(path.join(dir, "build.json"), '{"build":"a1b2c3d4","nightly":"20261201"}');
      expect(dataFiles(fs, path, crypto).installed(dir)).toEqual({ version: "1.8.0", build: "a1b2c3d4", nightly: "20261201" });
      put(path.join(dir, "build.json"), '{"build":null,"nightly":"20261201"}');
      expect(dataFiles(fs, path, crypto).installed(dir).nightly).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }));
});

describe("podiumctl installed version and build (#1392)", () => {
  it("reads them as the server does: from build.json, and a release when it names no build", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-installed-"));
    try {
      const installed = () => dataFiles(fs, path, crypto).installed(dir) as { version: string; build: string | null };
      expect(installed()).toEqual({ version: "unknown", build: null, nightly: null });
      put(path.join(dir, "package.json"), JSON.stringify({ version: "1.8.0" }));
      expect(installed()).toEqual({ version: "1.8.0", build: null, nightly: null }); // `npm run build` writes no build.json
      for (const [body, build] of [['{"build":null}', null], ["garbage", null], ['{"build":"not a hash"}', null], ['{"build":"a1b2c3d4-dirty"}', "a1b2c3d4-dirty"]] as const) {
        put(path.join(dir, "build.json"), body);
        expect(installed().build).toBe(build);
      }
      put(path.join(dir, "build.json"), '{"build":""}'); // a release image's
      expect(installed().build).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("podiumctl copy functions take their target (#1392)", () => {
  it("works on the data it is given, and names a volume of another name", () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-target-")));
    try {
      // Another volume, image and TLS folder than the real ones. Nothing here asks an engine.
      const other = dataTarget(resolveConfig({}, { mode: "container" }, ["podman"]), { image: "img", volume: "other-data", hostTls: path.join(root, "t") }) as { show: (f: string) => string };
      expect(other.show("/data/podium.sqlite")).toBe("/data/podium.sqlite in the volume other-data");

      const data = path.join(root, "data");
      const cfg = resolveConfig({ PODIUM_DB: path.join(data, "podium.sqlite"), PODIUM_DATA_DIR: data }, { mode: "standalone" }, []);
      const target = dataTarget(cfg) as { serverDir: string };
      seed(data);
      record(data, dataFiles(fs, path, crypto).installed(target.serverDir) as object);
      const dir = path.join(root, "backup");
      backupData(target, dir);
      put(path.join(data, "podium.sqlite"), "later");
      restoreData(target, dir, true);
      expect(text(path.join(data, "podium.sqlite"))).toBe("podium.sqlite v1");
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("podiumctl names a database as the server records it (#1392)", () => {
  // The server writes storageSpec's label into server-version.json, and a backup compares podiumctl's with it.
  const label = (url: string) => storageSpec({ PODIUM_DB: url }).label;
  const target = (url: string) => dataTarget(resolveConfig({ PODIUM_DB: url, PODIUM_DATA_DIR: "/srv/data" }, { mode: "standalone" }, [])) as { label: string };

  it.each([
    "/srv/podium.sqlite",
    "sqlite:///srv/podium.sqlite",
    "postgres://podium:s3cret@db.lan:5432/podium",
    "postgresql://db.lan/podium",
    "postgres://DB.LAN/Podium",
    "postgres://db.lan:5432/pod%20ium",
    "postgres://u:s3cret@[::1]:5432/d",
    "postgres://u:s3cret@db.lan/d?sslmode=require",
    "postgres://localhost/podium?host=/tmp",
    "postgres://db.lan/d?user=u&password=s3cret",
    "postgres:///podium",
    "postgresql:///podium",
    "postgres:///podium?host=/var/run/postgresql",
    "postgres://%2Fvar%2Frun%2Fpostgresql/podium",
    "postgres://u:s3cret@%2Ftmp/podium",
    "postgres://u@/podium?host=/var/run/postgresql",
    "postgres://u:s3cret@/podium?host=/var/run/postgresql",
    "postgresql://u:s3cret@/podium",
    "mariadb://podium:s3cret@db.lan:3306/podium",
    "mariadb://db/podium?ssl=true",
    "mariadb:///podium",
  ])("%s", (url) => {
    expect(target(url).label).toBe(label(url));
    expect(target(url).label).not.toContain("s3cret");
  });

  it.each([
    "postgres://u:s3/cret@h/d",
    "postgres://u:s3#cret@h/d",
    "postgres://u:s3?cret@h/d",
    "postgres:///u:s3cret@h/d",
    "postgres:////s3cret@b",
    "postgres://u:s3/@/cret@h/d",
    // The URLs of #1450, on both kinds: the password is in the database name.
    "postgres:///user:s3cret@host/db",
    "postgres://user:12/s3cret@host/db",
    "mariadb:///user:s3cret@host/db",
    "mariadb://user:12/s3cret@host/db",
    "postgres:///user:s3cret%40host/db",
    "mariadb:///user:s3cret%40host/db",
    "mariadb://u:s3cret@/d",
    "postgres://",
  ])("refuses %s, which could show a password or names no database", (url) => {
    expect(() => target(url)).toThrow(/cannot name the database/);
    expect(dbLabel(url)).toContain("(hidden)");
  });

  it("still shows no credentials for the socket forms in `config`", () => {
    for (const url of ["postgres://u:s3cret@/podium?host=/tmp", "postgres://u:s3cret@%2Ftmp/podium", "postgres:///podium?password=s3cret"]) {
      const shown = (maskConfig({ PODIUM_DB: url }) as Record<string, string>).PODIUM_DB;
      expect(shown).not.toContain("s3cret");
      expect(shown).not.toContain("(hidden)@postgres:");
    }
  });
});

describe("podiumctl never shows a database URL with its scheme mistyped or left out (#1450)", () => {
  it.each([
    "postgres:/u:s3cret@h/d",
    "Postgres://u:s3cret@h/d",
    "MARIADB://u:s3cret@h/d",
    "mariadb:u:s3cret@h/d",
    "u:s3cret@h/d",
  ])("%s", (url) => {
    expect(dbLabel(url)).toBe("(hidden)");
    expect((maskConfig({ PODIUM_DB: url }) as Record<string, string>).PODIUM_DB).toBe("(hidden)");
    // No folder is named after it, and a backup refuses it.
    expect(standaloneDataDir(url, "/h")).toBe(path.join("/h", "data"));
    const cfg = resolveConfig({ PODIUM_DB: url, PODIUM_DATA_DIR: "/srv/data" }, { mode: "standalone" }, []);
    expect(() => dataTarget(cfg)).toThrow(/cannot name the database/);
    expect(storageSpec({ PODIUM_DB: url }).label).toBe("sqlite://<unparseable>");
  });

  it("still shows a SQLite path as it is written", () => {
    for (const file of ["/srv/user@host:1/x.db", "data/a:b@c.db", "a:b.db", "sqlite:///srv/x.db"]) {
      expect(dbLabel(file)).toBe(file);
      expect((maskConfig({ PODIUM_DB: file }) as Record<string, string>).PODIUM_DB).toBe(file);
    }
  });
});

describe("podiumctl makes no folder from a mistyped database URL (#1450)", () => {
  it("leaves the start to the server's refusal", () => sandbox(({ home, root, run, config }) => {
    config("PODIUMCTL_MODE=standalone\nPODIUM_DB=postgres:/u:s3cret@h/d");
    // A built app whose server stops at once, as the real one does with this value.
    put(path.join(root, "repo", "server", "dist", "index.js"), "process.exit(1);\n");
    put(path.join(root, "repo", "frontend", "dist", "index.html"), "");
    const r = run(["start"]);
    expect(`${r.stdout}${r.stderr}`).toContain("the server exited");
    expect(`${r.stdout}${r.stderr}`).not.toContain("s3cret");
    for (const dir of [root, path.join(root, "repo"), home]) expect(fs.existsSync(path.join(dir, "postgres:"))).toBe(false);
  }));
});

describe("podiumctl says which folders count as the data (#1392)", () => {
  it("names the database file's folder in the refusal", () => sandbox(({ root, run, config }) => {
    const db = path.join(root, "work", "fleet.db");
    config(`PODIUMCTL_MODE=standalone\nPODIUM_DB=${db}\nPODIUM_DATA_DIR=${path.join(root, "dd")}`);
    const r = run(["backup", path.join(root, "work", "backup")]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`inside ${path.join(root, "work")}`);
    expect(r.stderr).toContain("the database file's folder");
  }));
});

describe("podiumctl person add, the first-person line and the credential counts (#684)", () => {
  const SECRET = "s3cret-admin-value";
  const KEY = "-----BEGIN PRIVATE KEY-----\nTOPSECRETKEYBODY\n-----END PRIVATE KEY-----";
  const CONFIG = `# podium-reporter-config v1\n# user: Alice\n# server: https://box.lan:4318\n# issued-at: 2026-12-01T00:00:00.000Z 1796083200\n-----BEGIN CERTIFICATE-----\nCERTBODY\n-----END CERTIFICATE-----\n${KEY}\n`;

  interface Fake {
    port: number;
    calls: { method: string; url: string; host: string | undefined; admin: string | undefined; cookie: string | undefined; body: string }[];
    close: () => Promise<void>;
  }
  /** A stand-in for the Admin API. `people` answers POST /people; `rows` and `peopleTotal` answer the two reads. */
  async function fake(o: { people?: (name: string) => [number, unknown]; rows?: unknown[]; peopleTotal?: number; pageSize?: number; lockStatus?: number } = {}): Promise<Fake> {
    const calls: Fake["calls"] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        calls.push({ method: req.method ?? "", url: req.url ?? "", host: req.headers.host, admin: req.headers["x-podium-admin"] as string | undefined, cookie: req.headers.cookie, body });
        const send = (code: number, json: unknown, extra: Record<string, string> = {}) => { res.writeHead(code, { "content-type": "application/json", ...extra }); res.end(JSON.stringify(json)); };
        const url = new URL(req.url ?? "/", "http://x");
        if (url.pathname === "/api/health") return send(200, { ok: true });
        if (url.pathname === "/api/admin/unlock") {
          const b = JSON.parse(body || "{}");
          if (b.name === "Admin" && b.token === SECRET && req.headers["x-podium-admin"] === "1") return send(200, { ok: true }, { "set-cookie": "podium_admin=sid123; Path=/api/admin; HttpOnly; SameSite=Strict" });
          return send(401, { ok: false, error: "wrong name or token" });
        }
        if (!String(req.headers.cookie).includes("podium_admin=sid123")) return send(401, { ok: false, error: "locked" });
        if (url.pathname === "/api/admin/lock" && req.method === "POST") return send(o.lockStatus ?? 200, { ok: true });
        if (url.pathname === "/api/admin/people" && req.method === "POST") {
          const [code, json] = (o.people ?? (() => [201, { ok: true, person: { id: 1, name: "Alice" }, token: "pdm_tok_ABC", config: { filename: "reporter-config-Alice-1796083200.pem", content: CONFIG, expires: "2027-12-01T00:00:00.000Z", fingerprint: "ab:cd" } }]))(JSON.parse(body).name);
          return send(code, json);
        }
        if (url.pathname === "/api/admin/people") return send(200, { rows: [], total: o.peopleTotal ?? 0, page: 1, pageSize: 1, tls: true, groups: [] });
        if (url.pathname === "/api/admin/reporters") {
          const all = o.rows ?? [];
          const size = o.pageSize ?? 100;
          const page = Number(url.searchParams.get("page") ?? 1);
          return send(200, { rows: all.slice((page - 1) * size, page * size), total: all.length, page, pageSize: size, counts: {}, adminSecret: 0 });
        }
        return send(404, { ok: false });
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { port: (server.address() as net.AddressInfo).port, calls, close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }) };
  }

  /** Runs podiumctl with its own home and its own HOME (where the reporter looks), against the fake. */
  async function run(f: Fake, args: string[], opts: { secret?: string | null } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-person-"));
    const home = path.join(root, "podium-home");
    fs.mkdirSync(home);
    const secret = opts.secret === undefined ? SECRET : opts.secret;
    fs.writeFileSync(path.join(home, "config.env"), `PODIUMCTL_MODE=standalone\nPODIUMCTL_PORT=${f.port}\n${secret === null ? "" : `PODIUM_TOKEN=${secret}\n`}`);
    const userHome = path.join(root, "user");
    fs.mkdirSync(userHome);
    const r = await promisify(execFile)(process.execPath, [BIN, ...args], { env: { PATH: process.env.PATH, HOME: userHome, PODIUMCTL_HOME: home }, encoding: "utf8" })
      .then((o) => ({ code: 0, stdout: o.stdout, stderr: o.stderr }), (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));
    return { ...r, root, userHome, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
  }
  const configsIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.startsWith("reporter-config-")) : []);

  it("makes the person, prints the console token once and saves the config at mode 0600 in a 0700 ~/.podium", async () => {
    const f = await fake();
    const r = await run(f, ["person", "add", "Alice"]);
    try {
      expect(r.code).toBe(0);
      const dir = path.join(r.userHome, ".podium");
      const [name] = configsIn(dir);
      expect(name).toBe("reporter-config-Alice-1796083200.pem");
      expect(fs.statSync(path.join(dir, name)).mode & 0o777).toBe(0o600);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
      expect(fs.readFileSync(path.join(dir, name), "utf8")).toBe(CONFIG);
      expect(r.stdout.split("pdm_tok_ABC").length - 1).toBe(1);
      expect(r.stdout).toContain("Console token (shown once");
      expect(r.stdout).toContain(path.join(dir, name));
      expect(r.stdout + r.stderr).not.toContain("TOPSECRETKEYBODY");
      expect(r.stdout + r.stderr).not.toContain(SECRET);
      expect(r.stdout).toContain("the machine that runs the reporter");
      expect(r.stdout).toContain("revokes the earlier certificate");
      // It signed in as Admin with the secret, then used the cookie, said who it is to the server, and locked the session again.
      expect(f.calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/admin/unlock", "POST /api/admin/people", "POST /api/admin/lock"]);
      expect(f.calls[2].cookie).toContain("podium_admin=sid123");
      expect(f.calls[2].admin).toBe("1");
      expect(JSON.parse(f.calls[0].body)).toEqual({ name: "Admin", token: SECRET });
      expect(JSON.parse(f.calls[1].body)).toEqual({ name: "Alice" });
      expect(f.calls[1].cookie).toContain("podium_admin=sid123");
      expect(f.calls[1].admin).toBe("1");
    } finally { r.cleanup(); await f.close(); }
  });

  it("writes to --out, which may be on another machine's path, and says where it went", async () => {
    const f = await fake();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-out-"));
    const out = path.join(root, "alice.pem");
    const r = await run(f, ["person", "add", "Alice", "--out", out]);
    try {
      expect(r.code).toBe(0);
      expect(fs.readFileSync(out, "utf8")).toBe(CONFIG);
      expect(fs.statSync(out).mode & 0o777).toBe(0o600);
      expect(r.stdout).toContain(out);
      expect(configsIn(path.join(r.userHome, ".podium"))).toEqual([]);
      expect(r.stdout).toContain("copy it into ~/.podium");
    } finally { r.cleanup(); fs.rmSync(root, { recursive: true, force: true }); await f.close(); }
  });

  it("never overwrites a file: --out that exists is refused before the server is asked, and a default name that exists gets a suffix", async () => {
    const f = await fake();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-out-"));
    const out = path.join(root, "alice.pem");
    fs.writeFileSync(out, "mine");
    const refused = await run(f, ["person", "add", "Alice", "--out", out]);
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("already exists");
    expect(fs.readFileSync(out, "utf8")).toBe("mine");
    expect(f.calls.filter((c) => c.url === "/api/admin/people")).toEqual([]);
    refused.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
    // Two adds into the same ~/.podium in the same second: the second file is a new one.
    const first = await run(f, ["person", "add", "Alice"]);
    const dir = path.join(first.userHome, ".podium");
    fs.writeFileSync(path.join(dir, "reporter-config-Alice-1796083200.pem"), "older");
    const second = await promisify(execFile)(process.execPath, [BIN, "person", "add", "Alice"], { env: { PATH: process.env.PATH, HOME: first.userHome, PODIUMCTL_HOME: path.join(first.root, "podium-home") }, encoding: "utf8" });
    try {
      expect(fs.readFileSync(path.join(dir, "reporter-config-Alice-1796083200.pem"), "utf8")).toBe("older");
      expect(configsIn(dir).length).toBe(2);
      expect(second.stdout).toContain("reporter-config-Alice-1796083200-2.pem");
    } finally { first.cleanup(); await f.close(); }
  });

  it("sends the Host header the person's machine uses with --host, so the config names that address", async () => {
    const f = await fake();
    const r = await run(f, ["person", "add", "Alice", "--host", "box.lan"]);
    try {
      expect(r.code).toBe(0);
      expect(f.calls[1].host).toBe(`box.lan:${f.port}`);
    } finally { r.cleanup(); await f.close(); }
  });

  it("uses --host NAME:PORT verbatim, for a console behind a proxy on another port", async () => {
    const f = await fake();
    const r = await run(f, ["person", "add", "Alice", "--host", "box.lan:8443"]);
    try {
      expect(r.code).toBe(0);
      expect(f.calls[1].host).toBe("box.lan:8443");
    } finally { r.cleanup(); await f.close(); }
  });

  it("locks the Admin session after status reads its facts, and a failed lock never fails the command", async () => {
    const f = await fake({ rows: [], peopleTotal: 1 });
    const r = await status(f);
    expect(r.stdout).toContain("reporters:");
    expect(f.calls.map((c) => `${c.method} ${c.url}`).filter((u) => u.includes("/api/admin/")).pop()).toBe("POST /api/admin/lock");
    expect(f.calls.filter((c) => c.url === "/api/admin/lock")[0].cookie).toContain("podium_admin=sid123");
    await f.close();
    const g = await fake({ rows: [], peopleTotal: 1, lockStatus: 500 });
    const bad = await status(g);
    expect(bad.stdout).toContain("reporters:");
    expect(g.calls.some((c) => c.url === "/api/admin/lock")).toBe(true);
    await g.close();
  });

  it("person add still succeeds when the lock fails", async () => {
    const f = await fake({ lockStatus: 500 });
    const r = await run(f, ["person", "add", "Alice"]);
    try {
      expect(r.code).toBe(0);
      expect(f.calls.some((c) => c.url === "/api/admin/lock")).toBe(true);
    } finally { r.cleanup(); await f.close(); }
  });

  it("keeps the token and says what to do when the server could not make the certificate", async () => {
    const f = await fake({ people: () => [201, { ok: true, person: { id: 1, name: "Alice" }, token: "pdm_tok_ABC", configError: "Podium could not make the certificate. Reissue the config from the person once the server log shows why." }] });
    const r = await run(f, ["person", "add", "Alice"]);
    try {
      expect(r.code).toBe(1);
      expect(r.stdout).toContain("pdm_tok_ABC");
      expect(r.stderr).toContain("Podium could not make the certificate");
      expect(r.stderr).toContain("Admin > People");
    } finally { r.cleanup(); await f.close(); }
  });

  it("reports a name that is taken, a wrong secret, no secret and a server that is not there", async () => {
    const f = await fake({ people: () => [409, { ok: false, error: "That name is already taken" }] });
    const taken = await run(f, ["person", "add", "Alice"]);
    expect(taken.code).toBe(1);
    expect(taken.stderr).toContain("That name is already taken");
    taken.cleanup();
    const wrong = await run(f, ["person", "add", "Alice"], { secret: "not-the-secret" });
    expect(wrong.code).toBe(1);
    expect(wrong.stderr).toContain("did not accept the admin secret");
    wrong.cleanup();
    const none = await run(f, ["person", "add", "Alice"], { secret: "" });
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("auth is off");
    none.cleanup();
    const noName = await run(f, ["person", "add"]);
    expect(noName.code).toBe(1);
    expect(noName.stderr).toContain("usage: podiumctl person add <name>");
    noName.cleanup();
    await f.close();
    const down = await run(f, ["person", "add", "Alice"]);
    expect(down.code).toBe(1);
    expect(down.stderr).toContain("is not answering");
    down.cleanup();
  });

  it("rejects an unknown person command", async () => {
    const f = await fake();
    const r = await run(f, ["person", "remove", "Alice"]);
    try {
      expect(r.code).toBe(1);
      expect(r.stderr).toContain("usage: podiumctl person add <name>");
    } finally { r.cleanup(); await f.close(); }
  });

  it("counts reporters by credential: a certificate, a token, and not yet known", () => {
    expect(credentialCounts([{ credentialKind: "certificate" }, { credentialKind: "certificate" }, { credentialKind: "token" }, { credentialKind: null }, {}])).toEqual({ certificate: 2, token: 1, unknown: 2 });
    expect(credentialLine({ certificate: 2, token: 1, unknown: 2 })).toBe("2 on a certificate, 1 on a token, 2 not yet known");
    expect(credentialLine({ certificate: 0, token: 0, unknown: 0 })).toBe("none yet");
    expect(credentialLine({ certificate: 1, token: 0, unknown: 0 })).toBe("1 on a certificate, 0 on a token, 0 not yet known");
  });

  it("gives the next step only for a TLS-on install with no people", () => {
    expect(firstPersonHint({ people: 0 })).toBe("No people yet. Create the first person with: podiumctl person add <name>. The default Admin is for setup and backups only, and does not use podium-reporter.");
    expect(firstPersonHint({ people: 1 })).toBeNull();
    expect(firstPersonHint({ people: null })).toBeNull();
  });

  it("decides from a container's state and log whether `start` has failed, and treats a crash-looping container as failed (#683)", () => {
    const refusal = "podium: openssl is not installed or not on PATH. Podium needs it and will not start without TLS. Install it.";
    // --restart unless-stopped keeps a container whose server exits in `restarting` or `running`, never `exited`.
    for (const state of ["exited 0", "dead", "created", "restarting", "restarting "]) expect(containerStartVerdict(state, ""), state).toEqual({ failed: true, refusal: null });
    expect(containerStartVerdict("running starting", "")).toEqual({ failed: false, refusal: null });
    expect(containerStartVerdict("running healthy", "")).toEqual({ failed: false, refusal: null });
    // A running container whose log holds the refusal is between two restarts: failed, with the line.
    expect(containerStartVerdict("running starting", `Podium started\n${refusal}\n`)).toEqual({ failed: true, refusal });
    expect(containerStartVerdict("restarting", refusal)).toEqual({ failed: true, refusal });
    // No container at all (state unknown) is failed too.
    expect(containerStartVerdict(null, "")).toEqual({ failed: true, refusal: null });
  });

  it("finds the line where the server said it will not start without TLS, in a log", () => {
    const log = "Podium server listening\npodium: openssl is not installed or not on PATH. Podium needs it to make its CA and certificates and will not start without TLS. Install it and start again.\n";
    expect(tlsRefusal(log)).toBe("podium: openssl is not installed or not on PATH. Podium needs it to make its CA and certificates and will not start without TLS. Install it and start again.");
    expect(tlsRefusal("Podium server listening\nReceived SIGTERM, shutting down\n")).toBeNull();
    expect(tlsRefusal("")).toBeNull();
  });

  it("status of a stopped standalone server shows the TLS refusal from its log as the problem, and exits 3", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-refused-"));
    try {
      fs.writeFileSync(path.join(home, "config.env"), "PODIUMCTL_MODE=standalone\nPODIUM_TOKEN=abc\n");
      fs.writeFileSync(path.join(home, "podium.log"), "podium: TLS is not started: x; Podium will not start without TLS (fix the cause and start again)\n");
      const r = ctl(home, "status");
      expect(r.status).toBe(3);
      expect(r.stdout).toContain("state:    stopped");
      expect(r.stdout).toContain("problem:  podium: TLS is not started: x; Podium will not start without TLS");
      expect(r.stdout).toContain("podiumctl logs");
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  /** A process whose command line says podiumctl, so `status` reads the pid file as a running standalone server. */
  async function status(f: Fake) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "podiumctl-status-"));
    const home = path.join(root, "podium-home");
    fs.mkdirSync(home);
    fs.writeFileSync(path.join(home, "config.env"), `PODIUMCTL_MODE=standalone\nPODIUMCTL_PORT=${f.port}\nPODIUM_TOKEN=${SECRET}\n`);
    const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)", "podiumctl"], { stdio: "ignore" });
    fs.writeFileSync(path.join(home, "podium.pid"), String(child.pid));
    try {
      const r = await promisify(execFile)(process.execPath, [BIN, "status"], { env: { PATH: process.env.PATH, HOME: root, PODIUMCTL_HOME: home }, encoding: "utf8" }).then((o) => ({ code: 0, ...o }), (e: { code: number; stdout: string; stderr: string }) => e);
      return r;
    } finally { child.kill(); fs.rmSync(root, { recursive: true, force: true }); }
  }

  it("status shows the reporters on a certificate and on a token, paging through every row, and the first-person line", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => ({ credentialKind: i < 2 ? "certificate" : i === 2 ? "token" : null }));
    const f = await fake({ rows, pageSize: 2, peopleTotal: 0 });
    const r = await status(f);
    try {
      expect(r.stdout).toContain("reporters: 2 on a certificate, 1 on a token, 2 not yet known");
      expect(r.stdout).toContain("next:     No people yet. Create the first person with: podiumctl person add <name>.");
    } finally { await f.close(); }
  });

  it("status always says TLS is on with the reporter port, even with a leftover PODIUM_TLS=off in config.env (#683)", async () => {
    const f = await fake({ rows: [{ credentialKind: "token" }], peopleTotal: 0 });
    const r = await status(f);
    expect(r.stdout).toContain("tls:      on (reporter port 4318, mutual TLS, always on)");
    expect(r.stdout).not.toMatch(/tls: +off/);
    await f.close();
  });
});

describe("podiumctl runs the database a person chooses (#1624, SPEC 4, \"A database podiumctl runs\")", () => {
  /** The install's own objects and the fixed names of a managed database; no call under an instance may name one. */
  const FIXED = ["podium", "podium-data", "localhost/podium:latest", "podium-postgres", "podium-postgres-data", "podium-mariadb", "podium-mariadb-data", "podium-net"];
  const INSTANCE = { PODIUMCTL_INSTANCE: "t1", PODIUM_ISSUE: "1624" };
  const managed = (kind: string, mode = "container") => `PODIUMCTL_MODE=${mode}\nPODIUMCTL_ENGINE=podman\nPODIUMCTL_DB=${kind}`;
  interface Call { argv: string[]; env: Record<string, string>; stdin: string }

  /**
   * A stand-in podman with state: a container, volume or network exists while a file for it does, and its content is its
   * dev.podium.podiumctl label. A database container runs once made (unless `dbExits`); the server's container is made exited, so a
   * start ends right after the server's `run` without waiting. Every call is written down with its environment and its standard input.
   * A volume's files are a folder in `vol/`: the server's data (what the Podium image's data helper, run for real here, reads and
   * writes), and a database's `db` (its whole content as text) and `PG_VERSION`. In a database container, the dump tools print a header
   * and that content, a load replaces it (and fails on a dump that holds BROKEN), and the drop statements empty it.
   */
  function dbEngine(s: Sandbox, opts: { dbExits?: boolean; dumpFails?: boolean; resetFails?: boolean } = {}) {
    const J = JSON.stringify;
    const state = path.join(s.root, "state");
    const vols = path.join(state, "vol");
    const app = path.join(s.root, "image-app");
    fs.mkdirSync(vols, { recursive: true });
    put(path.join(app, "package.json"), JSON.stringify({ version: VERSION }));
    fs.writeFileSync(path.join(s.bin, "podman"), `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const argv = process.argv.slice(2);
const at = (n) => path.join(${J(state)}, n.split('/').join('_'));
const vol = (n) => { const d = path.join(${J(vols)}, n); fs.mkdirSync(d, { recursive: true }); return d; };
const stdin = argv[0] === 'exec' && argv[1] === '-i' ? fs.readFileSync(0, 'latin1') : '';
fs.appendFileSync(${J(path.join(s.root, "calls"))}, JSON.stringify({ argv, env: process.env, stdin }) + '\\n');
const [a, b] = argv;
if (a === 'run' && argv.includes('--rm')) {
  if (argv.includes('--entrypoint')) {
    const f = path.join(vol(argv.find((x) => x.endsWith(':/var/lib/postgresql/data:ro')).split(':')[0]), 'PG_VERSION');
    if (!fs.existsSync(f)) { process.stderr.write('cat: no such file'); process.exit(1); }
    process.stdout.write(fs.readFileSync(f, 'utf8'));
    process.exit(0);
  }
  const img = argv.findIndex((x) => x.startsWith('localhost/podium'));
  const [, e, script, op, arg] = argv.slice(img + 1);
  const data = vol(argv.find((x) => x.endsWith(':/data')).split(':')[0]);
  const tls = argv.find((x) => x.includes(':/data/tls'));
  const mapped = arg.split('"/data/tls').join('"' + (tls ? tls.split(':')[0] : path.join(data, 'tls'))).split('"/data').join('"' + data).split('"/app/server').join('"' + ${J(app)});
  process.exit(spawnSync(${J(process.execPath)}, [e, script, op, mapped], { stdio: 'inherit', env: {} }).status ?? 1);
}
if (a === 'exec') {
  let k = 1;
  while (argv[k].startsWith('-')) k++;
  const name = argv[k];
  const [tool, ...rest] = argv.slice(k + 1);
  if (!fs.existsSync(at('c-' + name) + '.running')) { process.stderr.write('Error: container ' + name + ' is not running'); process.exit(125); }
  // A database still starting refuses its tools; its ready command fails once, and it is ready after.
  const health = at('c-' + name) + '.health';
  if (fs.existsSync(health)) {
    if (tool === 'pg_isready' || tool === 'healthcheck.sh') { fs.rmSync(health); process.exit(1); }
    process.stderr.write('FATAL:  the database system is starting up\\n');
    process.exit(1);
  }
  const db = path.join(vol(name + '-data'), 'db');
  const content = () => (fs.existsSync(db) ? fs.readFileSync(db, 'latin1') : '');
  if (tool === 'postgres') process.stdout.write('postgres (PostgreSQL) 17.12\\n');
  else if (tool === 'mariadbd') process.stdout.write('mariadbd  Ver 11.4.13-MariaDB-ubu2404 for debian-linux-gnu on aarch64\\n');
  else if (tool === 'pg_dump' || tool === 'mariadb-dump') {
    if (${!!opts.dumpFails}) { process.stderr.write(tool + ': error: the dump broke\\n'); process.exit(1); }
    process.stdout.write((tool === 'pg_dump' ? 'PGDMP\\n' : '/*M!999999\\\\- enable the sandbox mode */\\n-- MariaDB dump 10.19\\n') + content());
  } else if (stdin.includes('DROP DATABASE')) {
    if (${!!opts.resetFails}) { process.stderr.write('ERROR: cannot drop the database\\n'); process.exit(1); }
    fs.writeFileSync(db, '');
  } else if (tool === 'pg_restore' || (tool === 'mariadb' && rest.at(-1) === 'podium' && argv[1] === '-i')) {
    if (stdin.includes('BROKEN')) { process.stderr.write('pg_restore: error: could not execute query\\nERROR:  syntax error at or near "BROKEN"\\n'); process.exit(1); }
    fs.writeFileSync(db, stdin.split('\\n').filter((l) => !/^(PGDMP|-- MariaDB dump|\\/\\*M!)/.test(l)).join('\\n'));
  }
  process.exit(0);
}
if (a === 'start') { fs.writeFileSync(at('c-' + b) + '.running', ''); process.exit(0); }
const label = () => { const l = argv.find((x, k) => argv[k - 1] === '--label' && x.startsWith('dev.podium.podiumctl=')); return l ? l.split('=')[1] : ''; };
const kinds = { container: 'c-', volume: 'v-', network: 'n-' };
if (kinds[a] && b === 'inspect') {
  const f = at(kinds[a] + argv[2]);
  if (!fs.existsSync(f)) process.exit(1);
  const fmt = argv[argv.indexOf('--format') + 1] || '';
  if (fmt.includes('Labels')) process.stdout.write(fs.readFileSync(f, 'utf8') || '<no value>');
  else if (fmt.includes('Mounts')) process.stdout.write('[{"Destination":"/data/tls"}]');
  else process.stdout.write(fs.existsSync(f + '.running') ? 'running ' + (fs.existsSync(f + '.health') ? fs.readFileSync(f + '.health', 'utf8') : 'healthy') : 'exited (1)');
} else if (kinds[a] && b === 'create') fs.writeFileSync(at(kinds[a] + argv[argv.length - 1]), label());
else if (kinds[a] && b === 'rm') fs.rmSync(at(kinds[a] + argv[argv.length - 1]), { force: true });
else if (a === 'run') {
  const name = argv[argv.indexOf('--name') + 1];
  if (argv.indexOf('--name') < 0) process.exit(1);
  fs.writeFileSync(at('c-' + name), label());
  if (label() && !${!!opts.dbExits}) fs.writeFileSync(at('c-' + name) + '.running', '');
} else if (a === 'rm') { fs.rmSync(at('c-' + argv[argv.length - 1]), { force: true }); fs.rmSync(at('c-' + argv[argv.length - 1]) + '.running', { force: true }); }
else if (a === 'stop') fs.rmSync(at('c-' + argv[argv.length - 1]) + '.running', { force: true });
else if (a === 'logs') process.stdout.write('a line of the database log\\n');
`, { mode: 0o755 });
    const object = (type: "c" | "v" | "n", name: string, labelValue = "", running = false) => {
      fs.writeFileSync(path.join(state, `${type}-${name}`), labelValue);
      if (running) fs.writeFileSync(path.join(state, `${type}-${name}.running`), "");
    };
    const calls = (): Call[] => (fs.existsSync(path.join(s.root, "calls")) ? fs.readFileSync(path.join(s.root, "calls"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Call) : []);
    const reset = () => fs.rmSync(path.join(s.root, "calls"), { force: true });
    /** A file in a volume: read it (null when it is not there), or write it. */
    const inVolume = (volume: string, file: string, value?: string) => {
      const f = path.join(vols, volume, file);
      if (value === undefined) return fs.existsSync(f) ? fs.readFileSync(f, "latin1") : null;
      put(f, value);
      return value;
    };
    /** A running database container whose health is still `starting`: it refuses its tools until its ready command has been run. */
    const starting = (name: string) => fs.writeFileSync(path.join(state, `c-${name}.health`), "starting");
    return { object, calls, reset, inVolume, starting, exists: (type: string, name: string) => fs.existsSync(path.join(state, `${type}-${name}`)) };
  }
  const find = (calls: Call[], pred: (a: string[]) => boolean) => calls.findIndex((c) => pred(c.argv));
  const isRun = (name: string) => (a: string[]) => a[0] === "run" && a[a.indexOf("--name") + 1] === name;
  const passwords = (home: string) => fs.readdirSync(path.join(home, "db")).filter((f) => f.endsWith(".password")).map((f) => fs.readFileSync(path.join(home, "db", f), "utf8"));

  /** Fails when any password is in an engine argument, the environment an engine call got, or what podiumctl printed. */
  function noPassword(home: string, calls: Call[], printed: string[]) {
    const pws = passwords(home);
    expect(pws.length).toBeGreaterThanOrEqual(2);
    for (const pw of pws) {
      expect(pw).toMatch(/^[0-9a-f]{48}$/);
      for (const c of calls) {
        expect(c.argv.join(" ")).not.toContain(pw);
        expect(Object.values(c.env).join("\n")).not.toContain(pw);
        expect(c.stdin).not.toContain(pw);
      }
      for (const p of printed) expect(p).not.toContain(pw);
    }
  }

  it("starts PostgreSQL first, on the instance's network, then the server, which requires it, and puts no password anywhere", () => sandbox((s) => {
    const e = dbEngine(s);
    const r = s.run(["start"], INSTANCE);
    // The stand-in's server exits at once; everything before it is what is checked.
    expect(r.stderr).toContain("the server exited right after starting");
    const calls = e.calls();
    const net = find(calls, (a) => a[0] === "network" && a[1] === "create");
    const vol = find(calls, (a) => a[0] === "volume" && a[1] === "create" && a.at(-1) === "podium-t1-postgres-data");
    const db = find(calls, isRun("podium-t1-postgres"));
    const ready = find(calls, (a) => a[0] === "exec" && a.includes("pg_isready"));
    const role = find(calls, (a) => a[0] === "exec" && a[1] === "-i");
    const server = find(calls, isRun("podium-t1"));
    expect([net, vol, db, ready, role, server].every((i) => i >= 0)).toBe(true);
    expect(net).toBeLessThan(db);
    expect(vol).toBeLessThan(db);
    expect(db).toBeLessThan(ready);
    expect(ready).toBeLessThan(role);
    expect(role).toBeLessThan(server);
    // The server's old container goes before the database's is replaced (Podman refuses the reverse).
    expect(find(calls, (a) => a[0] === "rm" && a.at(-1) === "podium-t1")).toBeLessThan(find(calls, (a) => a[0] === "rm" && a.at(-1) === "podium-t1-postgres"));

    const dbArgs = calls[db].argv;
    expect(dbArgs).toEqual(dbRunArgs({ kind: "postgres", dir: path.join(s.home, "db"), n: objectNames("t1"), network: "podium-t1-net", labels: ["--label", "dev.podium.issue=1624", "--label", "dev.podium.branch=none", "--label", `dev.podium.worktree=${path.join(s.root, "repo")}`] }));
    expect(dbArgs).not.toContain("-p");
    expect(dbArgs.join(" ")).toContain("--cap-drop ALL --cap-add DAC_OVERRIDE --cap-add SETUID --cap-add SETGID --security-opt no-new-privileges");
    expect(dbArgs).toContain("--shm-size=256m");
    expect(dbArgs.slice(-3)).toEqual([DB_IMAGES.postgres, "-c", "max_connections=40"]);
    expect(dbArgs).toContain(`${path.join(s.home, "db", "postgres-superuser.password")}:/run/secrets/postgres-superuser.password:ro,z`);
    expect(dbArgs).toContain("POSTGRES_PASSWORD_FILE=/run/secrets/postgres-superuser.password");
    expect(dbArgs).toContain(`${DB_LABEL}=postgres`);

    const srv = calls[server];
    expect(srv.argv.join(" ")).toContain("--network podium-t1-net --requires podium-t1-postgres --group-add 0");
    expect(srv.argv).toContain(`${path.join(s.home, "db", "postgres.password")}:/run/secrets/postgres.password:ro,z`);
    expect(srv.argv).not.toContain(`${path.join(s.home, "db", "postgres-superuser.password")}:/run/secrets/postgres-superuser.password:ro,z`);
    expect(srv.env.PODIUM_DB).toBe("postgres://podium@podium-t1-postgres:5432/podium");
    expect(srv.env.PODIUM_DB_PASSWORD_FILE).toBe("/run/secrets/postgres.password");
    expect(srv.argv.join(" ")).toContain("-e PODIUM_DB_PASSWORD_FILE");

    // The role is made from the password's verifier, sent on standard input as the image's superuser on its own socket.
    expect(calls[role].argv).toEqual(["exec", "-i", "podium-t1-postgres", "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "postgres", "-d", "postgres"]);
    expect(calls[role].stdin).toMatch(/PASSWORD 'SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+'/);
    expect(calls[role].stdin).toContain("NOSUPERUSER NOCREATEDB");
    noPassword(s.home, calls, [r.stdout, r.stderr]);

    // The folder is 0700 and each password file 0640; the URL is never saved.
    expect(mode(path.join(s.home, "db"))).toBe(0o700);
    for (const f of ["postgres.password", "postgres-superuser.password"]) expect(mode(path.join(s.home, "db", f))).toBe(0o640);
    expect(fs.readFileSync(path.join(s.home, "config.env"), "utf8")).not.toContain("podium@");
    // Labels: everything made for the database says it is podiumctl's, and, under an instance, whose run it is.
    for (const i of [net, vol, db]) expect(calls[i].argv).toEqual(expect.arrayContaining([`${DB_LABEL}=postgres`, "dev.podium.issue=1624"]));
    // An exec names its container first; what follows is the database's own command (`-U podium` is a user, not an object).
    const objectArgs = (a: string[]) => (a[0] === "exec" ? [a.find((x, i) => i > 0 && !x.startsWith("-"))!] : a);
    const bad = calls.filter((c) => objectArgs(c.argv).some((a) => FIXED.some((n) => a === n || a.startsWith(`${n}:/`))));
    expect(bad.map((c) => c.argv.join(" "))).toEqual([]);
  }, managed("postgres")));

  it("starts MariaDB with its three files mounted, its own settings and no psql step", () => sandbox((s) => {
    const e = dbEngine(s);
    const r = s.run(["start"], INSTANCE);
    expect(r.stdout).toContain("The mariadb database is ready.");
    const calls = e.calls();
    const db = calls[find(calls, isRun("podium-t1-mariadb"))].argv;
    for (const f of ["mariadb-superuser.password", "mariadb.password", "mariadb-client.cnf"]) expect(db).toContain(`${path.join(s.home, "db", f)}:/run/secrets/${f}:ro,z`);
    expect(db).toEqual(expect.arrayContaining(["MARIADB_ROOT_PASSWORD_FILE=/run/secrets/mariadb-superuser.password", "MARIADB_PASSWORD_FILE=/run/secrets/mariadb.password", "MARIADB_USER=podium", "MARIADB_DATABASE=podium", "MARIADB_AUTO_UPGRADE=1"]));
    expect(db.slice(-2)).toEqual([DB_IMAGES.mariadb, "--max_connections=40"]);
    expect(db.join(" ")).not.toContain("shm-size");
    expect(db).toContain("healthcheck.sh --connect --innodb_initialized");
    expect(find(calls, (a) => a[0] === "exec" && a[1] === "-i")).toBe(-1);
    const srv = calls[find(calls, isRun("podium-t1"))];
    expect(srv.env.PODIUM_DB).toBe("mariadb://podium@podium-t1-mariadb:3306/podium");
    expect(srv.env.PODIUM_DB_PASSWORD_FILE).toBe("/run/secrets/mariadb.password");
    const cnf = path.join(s.home, "db", "mariadb-client.cnf");
    expect(mode(cnf)).toBe(0o640);
    expect(fs.readFileSync(cnf, "utf8")).toBe(`[client]\nuser=podium\npassword=${fs.readFileSync(path.join(s.home, "db", "mariadb.password"), "utf8")}\n`);
    noPassword(s.home, calls, [r.stdout, r.stderr]);
  }, managed("mariadb")));

  it("keeps the passwords and the volume at the next start, and recreates the database's container", () => sandbox((s) => {
    const e = dbEngine(s);
    s.run(["start"], INSTANCE);
    const before = passwords(s.home);
    e.reset();
    s.run(["start"], INSTANCE);
    expect(passwords(s.home)).toEqual(before);
    const calls = e.calls();
    expect(find(calls, (a) => a[0] === "volume" && a[1] === "create")).toBe(-1);
    expect(find(calls, (a) => a[0] === "network" && a[1] === "create")).toBe(-1);
    expect(find(calls, (a) => a[0] === "rm" && a.at(-1) === "podium-t1-postgres")).toBeLessThan(find(calls, isRun("podium-t1-postgres")));
    // The running database is stopped with 30 s, as `stop` gives it, before it is removed: `rm -f` alone gives it the engine's 10 s.
    const stop = find(calls, (a) => a.join(" ") === "stop -t 30 podium-t1-postgres");
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(stop).toBeLessThan(find(calls, (a) => a.join(" ") === "rm -f podium-t1-postgres"));
  }, managed("postgres")));

  it("runs the database beside a standalone server on a saved port of 127.0.0.1, and gives the server the file's path", () => sandbox((s) => {
    const e = dbEngine(s);
    const envOut = path.join(s.root, "server-env.json");
    put(path.join(s.root, "repo", "server", "dist", "index.js"), `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(envOut)}, JSON.stringify(process.env));\nprocess.exit(1);\n`);
    put(path.join(s.root, "repo", "frontend", "dist", "index.html"), "<p>app</p>");
    const r = s.run(["start"]);
    expect(r.stderr).toContain("the server exited right after starting");
    const saved = parseEnvFile(fs.readFileSync(path.join(s.home, "config.env"), "utf8"));
    const port = Number(saved.PODIUMCTL_DB_PORT);
    expect(Number.isInteger(port) && port > 0).toBe(true);
    expect(r.stdout).toContain(`publishes port ${port} on 127.0.0.1 (saved as PODIUMCTL_DB_PORT)`);
    const calls = e.calls();
    const db = calls[find(calls, isRun("podium-postgres"))].argv;
    expect(db.join(" ")).toContain(`-p 127.0.0.1:${port}:5432`);
    expect(db).not.toContain("--network");
    expect(find(calls, (a) => a[0] === "network")).toBe(-1);
    const env = JSON.parse(fs.readFileSync(envOut, "utf8")) as Record<string, string>;
    expect(env.PODIUM_DB).toBe(managedUrl("postgres", "127.0.0.1", port));
    expect(env.PODIUM_DB_PASSWORD_FILE).toBe(path.join(s.home, "db", "postgres.password"));
    noPassword(s.home, [...calls, { argv: [], env, stdin: "" }], [r.stdout, r.stderr]);

    // A saved port is used as it is, and status shows it.
    s.config(`${managed("postgres", "standalone")}\nPODIUMCTL_DB_PORT=5999`);
    e.reset();
    s.run(["start"]);
    expect(e.calls()[find(e.calls(), isRun("podium-postgres"))].argv.join(" ")).toContain("-p 127.0.0.1:5999:5432");
    expect(s.run(["status"]).stdout).toContain("volume podium-postgres-data; port 127.0.0.1:5999)");
    // Standalone makes no network, so there is none to delete (one left by an earlier container-mode run would be).
    e.reset();
    const purge = s.run(["rm", "--purge", "--yes"]);
    expect(purge.stdout).toContain("--purge also deletes the postgres database's volume podium-postgres-data, and the password folder");
    expect(find(e.calls(), (a) => a[0] === "network" && a[1] !== "inspect")).toBe(-1);
    expect(e.exists("v", "podium-postgres-data")).toBe(false);
  }, managed("postgres", "standalone")));

  it.each([
    ["a PODIUM_DB URL", "PODIUM_DB=postgres://u:s3cretpw@db.lan:5432/podium", "db.lan:5432/podium"],
    ["a SQLite PODIUM_DB", "PODIUM_DB=/srv/podium.sqlite", "/srv/podium.sqlite"],
  ])("refuses PODIUMCTL_DB together with %s, starts nothing and shows no password", (_what, line, shown) => sandbox((s) => {
    const e = dbEngine(s);
    const r = s.run(["start"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("never both");
    expect(r.stderr).toContain(shown);
    expect(r.stderr).not.toContain("s3cretpw");
    expect(r.stderr).not.toContain("    at ");
    expect(e.calls().filter((c) => c.argv[0] !== "--version")).toEqual([]);
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
  }, `${managed("postgres")}\n${line}`));

  it("does not save --db when the start is refused, and saves it when it is not", () => sandbox((s) => {
    dbEngine(s);
    s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman\nPODIUM_DB=mariadb://u@db.lan:3306/podium");
    expect(s.run(["start", "--db", "mariadb"], INSTANCE).status).toBe(1);
    expect(fs.readFileSync(path.join(s.home, "config.env"), "utf8")).not.toContain("PODIUMCTL_DB");
    s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
    s.run(["start", "--db", "mariadb"], INSTANCE);
    expect(parseEnvFile(fs.readFileSync(path.join(s.home, "config.env"), "utf8")).PODIUMCTL_DB).toBe("mariadb");
  }));

  it("refuses a kind it does not know, a bare --db on start, and --db <kind> where it means nothing", () => sandbox((s) => {
    dbEngine(s);
    const bad = (args: string[], text: string) => { const r = s.run(args); expect(r.status, args.join(" ")).toBe(1); expect(r.stderr).toContain(text); expect(r.stderr).not.toContain("    at "); };
    bad(["start", "--db=oracle"], 'PODIUMCTL_DB must be sqlite, postgres, mariadb, not "oracle"');
    bad(["start", "--db"], "--db takes sqlite, postgres, mariadb");
    bad(["status", "--db", "postgres"], "--db <kind> is for start");
    bad(["config", "set", "PODIUMCTL_DB=oracle"], "PODIUMCTL_DB must be");
    bad(["config", "set", "PODIUMCTL_DB_PORT=99999"], "invalid PODIUMCTL_DB_PORT");
    expect(s.run(["config", "set", "PODIUMCTL_DB=postgres"]).status).toBe(0);
    s.config("PODIUMCTL_MODE=container\nPODIUMCTL_DB=oracle");
    bad(["status"], "PODIUMCTL_DB must be");
    expect(parseArgs(["start", "--db", "postgres", "-f"]).flags).toEqual({ db: "postgres", follow: true });
    expect(parseArgs(["logs", "--db", "-f"]).flags).toEqual({ db: true, follow: true });
    expect(parseArgs(["logs", "--db", "x"])).toEqual({ cmd: "logs", args: ["x"], flags: { db: true } });
  }, "PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman"));

  it("refuses --db= with no kind, in words, and saves and starts nothing", () => sandbox((s) => {
    const e = dbEngine(s);
    expect(() => parseArgs(["start", "--db="])).toThrow("--db needs a kind: sqlite, postgres or mariadb");
    const before = fs.readFileSync(path.join(s.home, "config.env"), "utf8");
    for (const args of [["start", "--db="], ["restart", "--db="]]) {
      const r = s.run(args, INSTANCE);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toContain("podiumctl: --db needs a kind: sqlite, postgres or mariadb");
      expect(r.stderr).not.toContain("    at ");
    }
    expect(fs.readFileSync(path.join(s.home, "config.env"), "utf8")).toBe(before);
    expect(e.calls()).toEqual([]);
  }, managed("postgres")));

  it("refuses a managed database with no container engine, in standalone mode too", () => sandbox((s) => {
    const r = s.run(["start", "--db", "postgres"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("needs Podman or Docker");
    expect(r.stderr).toContain("set PODIUM_DB");
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
  }));

  it.each([["c", "podium-t1-postgres"], ["v", "podium-t1-postgres-data"], ["n", "podium-t1-net"]] as const)("never replaces or removes a %s named %s that it did not make", (type, name) => sandbox((s) => {
    const e = dbEngine(s);
    e.object(type, name);
    const r = s.run(["start"], INSTANCE);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`named ${name} that podiumctl did not make`);
    expect(e.calls().filter((c) => c.argv[0] === "run")).toEqual([]);
    e.reset();
    const rm = s.run(["rm", "--purge", "--yes"], INSTANCE);
    expect(rm.stdout).toContain(`${name} was left alone`);
    expect(e.exists(type, name)).toBe(true);
    expect(e.calls().filter((c) => c.argv.at(-1) === name && (c.argv[0] === "rm" || c.argv[1] === "rm"))).toEqual([]);
  }, managed("postgres")));

  it("stops at a database that does not come up, with its log, and never starts the server", () => sandbox((s) => {
    const e = dbEngine(s, { dbExits: true });
    const r = s.run(["start"], INSTANCE);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the postgres database (podium-t1-postgres) stopped while starting (exited (1)), so the server was not started");
    expect(r.stderr).toContain("a line of the database log");
    expect(find(e.calls(), isRun("podium-t1"))).toBe(-1);
  }, managed("postgres")));

  it("stops the server, then the database, which keeps its data", () => sandbox((s) => {
    const e = dbEngine(s);
    e.object("c", "podium-t1", "", true);
    e.object("c", "podium-t1-postgres", "postgres", true);
    const r = s.run(["stop"], INSTANCE);
    expect(r.stdout).toContain("Stopped the postgres database (podium-t1-postgres); its data is kept in the volume podium-t1-postgres-data.");
    const calls = e.calls();
    const server = find(calls, (a) => a.join(" ") === "stop -t 10 podium-t1");
    const db = find(calls, (a) => a.join(" ") === "stop -t 30 podium-t1-postgres");
    expect(server).toBeGreaterThanOrEqual(0);
    expect(server).toBeLessThan(db);
    // A database that is not running is left as it is.
    e.reset();
    s.run(["stop"], INSTANCE);
    expect(find(e.calls(), (a) => a.join(" ") === "stop -t 30 podium-t1-postgres")).toBe(-1);
  }, managed("postgres")));

  it("status shows the database: kind, version, state, health and volume, and when it runs without the server", () => sandbox((s) => {
    const e = dbEngine(s);
    expect(s.run(["status"], INSTANCE).stdout).toContain("database: postgres 17.12 (managed; podium-t1-postgres not created; volume podium-t1-postgres-data)");
    e.object("c", "podium-t1-postgres", "postgres", true);
    const r = s.run(["status"], INSTANCE);
    expect(r.stdout).toContain("database: postgres 17.12 (managed; podium-t1-postgres running, healthy; volume podium-t1-postgres-data)");
    expect(r.stdout).toContain("the database runs while the server is stopped");
    s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
    expect(s.run(["status"], INSTANCE).stdout).not.toContain("database:");
  }, managed("postgres")));

  it("logs --db and shell --db reach the database's container, and refuse when podiumctl runs none", () => sandbox((s) => {
    const e = dbEngine(s);
    expect(s.run(["logs", "--db", "--tail", "5", "-f"], INSTANCE).stdout).toContain("a line of the database log");
    expect(e.calls().some((c) => c.argv.join(" ") === "logs --tail 5 --follow podium-t1-postgres")).toBe(true);
    s.run(["shell", "--db"], INSTANCE);
    expect(e.calls().some((c) => c.argv.join(" ") === "exec -it podium-t1-postgres psql -U podium -d podium")).toBe(true);
    s.config(managed("mariadb"));
    s.run(["shell", "--db"], INSTANCE);
    expect(e.calls().some((c) => c.argv.join(" ") === "exec -it podium-t1-mariadb mariadb --defaults-extra-file=/run/secrets/mariadb-client.cnf podium")).toBe(true);
    s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
    for (const args of [["logs", "--db"], ["shell", "--db"]]) {
      const r = s.run(args, INSTANCE);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("is for a database podiumctl runs, and PODIUMCTL_DB is sqlite");
    }
  }, managed("postgres")));

  it("rm removes the server's container before the database's, which requires it, and keeps the volume; --purge also deletes the volume, the network and the passwords", () => sandbox((s) => {
    const e = dbEngine(s);
    s.run(["start"], INSTANCE);
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(true);
    e.reset();
    const r = s.run(["rm"], INSTANCE);
    expect(r.stdout).toContain("Database container podium-t1-postgres removed (its volume podium-t1-postgres-data is kept).");
    let calls = e.calls();
    expect(find(calls, (a) => a.join(" ") === "rm -f podium-t1")).toBeLessThan(find(calls, (a) => a.join(" ") === "stop -t 30 podium-t1-postgres"));
    expect(find(calls, (a) => a.join(" ") === "stop -t 30 podium-t1-postgres")).toBeLessThan(find(calls, (a) => a.join(" ") === "rm -f podium-t1-postgres"));
    expect(e.exists("v", "podium-t1-postgres-data")).toBe(true);
    expect(e.exists("c", "podium-t1-postgres")).toBe(false);
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(true);

    s.run(["start"], INSTANCE);
    e.reset();
    const p = s.run(["rm", "--purge", "--yes"], INSTANCE);
    expect(p.stdout).toContain(`--purge also deletes the postgres database's volume podium-t1-postgres-data, the network podium-t1-net and the password folder ${path.join(s.home, "db")}.`);
    calls = e.calls();
    const order = ["rm -f podium-t1", "stop -t 30 podium-t1-postgres", "rm -f podium-t1-postgres", "volume rm -f podium-t1-postgres-data", "network rm -f podium-t1-net"].map((x) => find(calls, (a) => a.join(" ") === x));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    for (const [t, n] of [["c", "podium-t1-postgres"], ["v", "podium-t1-postgres-data"], ["n", "podium-t1-net"]]) expect(e.exists(t, n), n).toBe(false);
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
  }, managed("postgres")));

  it("config shows where the password is and never the password, even with --show-token", () => sandbox((s) => {
    dbEngine(s);
    s.run(["start"], INSTANCE);
    for (const args of [["config"], ["config", "--show-token"]]) {
      const r = s.run(args, INSTANCE);
      expect(r.stdout).toContain("PODIUMCTL_DB=postgres");
      expect(r.stdout).toContain(`# database: postgres, run by podiumctl; its password is in ${path.join(s.home, "db", "postgres.password")} (never printed)`);
      for (const pw of passwords(s.home)) expect(r.stdout).not.toContain(pw);
    }
  }, managed("postgres")));

  it("gives the server's container under Docker no --requires and the person's own group", () => {
    const n = objectNames(null);
    expect(managedServerArgs({ kind: "postgres", engine: "docker", n, dir: "/h/db", gid: 20 })).toEqual(["--network", "podium-net", "--group-add", "20", "-v", "/h/db/postgres.password:/run/secrets/postgres.password:ro,z"]);
    expect(managedServerArgs({ kind: "mariadb", engine: "podman", n, dir: "/h/db" })).toEqual(["--network", "podium-net", "--requires", "podium-mariadb", "--group-add", "0", "-v", "/h/db/mariadb.password:/run/secrets/mariadb.password:ro,z"]);
    expect(dbRunArgs({ kind: "mariadb", dir: "/h/db", hostPort: 3307 }).join(" ")).toContain("--name podium-mariadb --restart unless-stopped -p 127.0.0.1:3307:3306 -v podium-mariadb-data:/var/lib/mysql");
  });

  it("makes PostgreSQL's SCRAM-SHA-256 verifier from the password, as RFC 7677 defines it", () => {
    // RFC 7677's exchange for the password "pencil": the server checks it with nothing but the stored verifier, as PostgreSQL does.
    const v = scramVerifier("pencil", Buffer.from("W22ZaJ0SNY7soEsUEjb6gQ==", "base64"));
    const m = /^SCRAM-SHA-256\$4096:W22ZaJ0SNY7soEsUEjb6gQ==\$([^:]+):(.+)$/.exec(v)!;
    const [storedKey, serverKey] = [Buffer.from(m[1], "base64"), Buffer.from(m[2], "base64")];
    const authMessage = "n=user,r=rOprNGfwEbeRWgbNEkqO,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0,s=W22ZaJ0SNY7soEsUEjb6gQ==,i=4096,c=biws,r=rOprNGfwEbeRWgbNEkqO%hvYDpWUa2RaTCAfuxFIlj)hNlF$k0";
    const proof = Buffer.from("dHzbZapWIk4jUhN+Ute9ytag9zjfMHgsqmmiz7AndVQ=", "base64");
    const clientSignature = crypto.createHmac("sha256", storedKey).update(authMessage).digest();
    const clientKey = Buffer.from(proof.map((b, i) => b ^ clientSignature[i]));
    expect(createHash("sha256").update(clientKey).digest()).toEqual(storedKey);
    expect(crypto.createHmac("sha256", serverKey).update(authMessage).digest("base64")).toBe("6rriTRBi23WpRR/wtup+mMhUZUn/dB5nLTJRsjl95G4=");
    expect(scramVerifier("pencil")).not.toBe(scramVerifier("pencil"));
    expect(pgRoleSql(v)).toContain(`PASSWORD '${v}';`);
  });

  it("pins images of the versions the tests run (PostgreSQL 17 from the e2e family, MariaDB the e2e image's patch)", async () => {
    const { DB_ADAPTERS } = await import("./db-adapters.mjs") as { DB_ADAPTERS: { kind: string; e2e?: { image: string } }[] };
    const e2e = (kind: string) => DB_ADAPTERS.find((a) => a.kind === kind)!.e2e!.image;
    const pgMajor = /postgres:(\d+)-alpine$/.exec(e2e("postgres"))![1];
    expect(DB_IMAGES.postgres).toMatch(new RegExp(`^docker\\.io/library/postgres:${pgMajor}\\.\\d+-alpine$`));
    expect(DB_IMAGES.mariadb).toBe(e2e("mariadb"));
  });

  it("applies the settings docs/SERVER.md recommends, and no other", () => {
    const md = fs.readFileSync(path.join(__dirname, "..", "docs", "SERVER.md"), "utf8");
    const section = (heading: string) => md.slice(md.indexOf(heading), md.indexOf("\n## ", md.indexOf(heading) + 1));
    const recommended = (text: string) => {
      const table = text.slice(text.indexOf("**Recommended settings.**"));
      return table.split("\n").filter((l) => l.startsWith("| `")).map((l) => l.split("|").map((c) => c.trim())).filter((c) => !c[3].startsWith("Leave"))
        .map((c) => ({ name: /`([^`]+)`/.exec(c[1])![1], value: c[3].replace(/ MB$/, "m") }));
    };
    const ours = (kind: "postgres" | "mariadb") => DB_SETTINGS[kind].map((x: { name: string; value: string }) => ({ name: x.name, value: x.value }));
    expect(recommended(section("## Using PostgreSQL"))).toEqual(ours("postgres"));
    expect(recommended(section("## Using MariaDB"))).toEqual(ours("mariadb"));
    // Durability is never turned off.
    expect(JSON.stringify(DB_SETTINGS)).not.toMatch(/fsync|synchronous_commit|full_page_writes|flush_log|doublewrite/);
  });

  it("leaves PODIUM_DB_PASSWORD_FILE to podiumctl, which makes and mounts the file: config set refuses it", () => sandbox((s) => {
    expect(PASSTHROUGH).not.toContain("PODIUM_DB_PASSWORD_FILE");
    expect(OWN_KEYS).not.toContain("PODIUM_DB_PASSWORD_FILE");
    const r = s.run(["config", "set", "PODIUM_DB_PASSWORD_FILE=/x"]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('unknown key "PODIUM_DB_PASSWORD_FILE"');
    expect(serverEnv(resolveConfig({}, {}, ["podman"]), true).PODIUM_DB_PASSWORD_FILE).toBeUndefined();
  }));

  it("--help describes the setting, the names and what was not tested", () => sandbox((s) => {
    const help = s.run(["--help"]).stdout;
    for (const text of ["PODIUMCTL_DB ", "PODIUMCTL_DB_PORT", "--db sqlite|postgres|mariadb", "--db for the log", "--db opens psql", "podium-net", "untested", "postgres:17.12-alpine", "mariadb:11.4.13", "0640"]) expect(help, text).toContain(text);
  }));

  // ---------- backup, restore, upgrade and a change of kind (#1624, SPEC 13.9 and SPEC 4) ----------

  const RECORD = (kind: string, label: string) => JSON.stringify({ version: VERSION, build: null, database: { kind, label } });
  const PG_DUMP = ["exec", "podium-t1-postgres", "pg_dump", "--format=custom", "--no-owner", "--no-privileges", "-U", "postgres", "podium"];
  const PG_RESET = ["exec", "-i", "podium-t1-postgres", "psql", "-v", "ON_ERROR_STOP=1", "-q", "-U", "postgres", "-d", "postgres"];
  const PG_LOAD = ["exec", "-i", "podium-t1-postgres", "pg_restore", "--exit-on-error", "--no-owner", "--no-privileges", "--role=podium", "-U", "postgres", "-d", "podium"];
  const same = (want: string[]) => (a: string[]) => a.join("\u0000") === want.join("\u0000");
  const preRestore = (home: string) => fs.readdirSync(home).filter((n) => n.startsWith("pre-restore-")).map((n) => path.join(home, n));
  /** A backup whose dump is replaced by `body`, with the manifest's hash made to match, so only the load can find it wrong. */
  const replaceDump = (dir: string, body: string) => {
    put(path.join(dir, "database.dump"), body);
    editManifest(dir, (m) => { m.files.find((f) => f.name === "database.dump")!.sha256 = createHash("sha256").update(body).digest("hex"); });
  };

  /** A container-mode install of the instance t1, started once on a managed database, whose server has run on it and is stopped. */
  function ranOnce(s: Sandbox, e: ReturnType<typeof dbEngine>, kind = "postgres") {
    s.run(["start"], INSTANCE);
    e.inVolume("podium-t1-data", "server-version.json", RECORD(kind, `podium-t1-${kind}:${kind === "postgres" ? 5432 : 3306}/podium`));
    e.inVolume(`podium-t1-${kind}-data`, "db", "people: ada");
    put(path.join(s.home, "tls", "ca.key"), "key v1");
    e.reset();
  }

  it("backs up a managed PostgreSQL with pg_dump inside its container, as postgres on its socket, into a format 2 manifest", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    const b = s.run(["backup", dir], INSTANCE);
    expect(b.stderr).toBe("");
    expect(b.status).toBe(0);
    expect(b.stdout).toContain("(the postgres database podiumctl runs, PostgreSQL 17.12, dumped with pg_dump)");
    expect(files(dir)).toEqual(["database.dump", "manifest.json", "tls/ca.key"]);
    expect(text(path.join(dir, "database.dump"))).toBe("PGDMP\npeople: ada");
    for (const f of ["database.dump", "manifest.json"]) expect(mode(path.join(dir, f))).toBe(0o600);
    expect(mode(dir)).toBe(0o700);
    const m = manifestOf(dir) as ReturnType<typeof manifestOf> & { database: { managed: boolean; server: string; image: string } };
    expect(m.format).toBe(2);
    // The label is the one the server recorded, which podiumctl does not compare: it depends on the mode and the port.
    expect(m.database).toEqual({ kind: "postgres", label: "podium-t1-postgres:5432/podium", managed: true, server: "17.12", image: DB_IMAGES.postgres });
    expect(m.files.find((f) => f.name === "database.dump")!.sha256).toBe(createHash("sha256").update("PGDMP\npeople: ada").digest("hex"));
    const calls = e.calls();
    // The dump goes straight to the file: an exec with no -i, so nothing is sent to it, and nothing to start or stop (it was running).
    expect(calls.filter((c) => c.argv[0] === "exec").map((c) => c.argv)).toEqual([["exec", "podium-t1-postgres", "postgres", "--version"], PG_DUMP]);
    expect(find(calls, (a) => a[0] === "stop" || a[0] === "start")).toBe(-1);
    noPassword(s.home, calls, [b.stdout, b.stderr, fs.readFileSync(path.join(dir, "manifest.json"), "utf8")]);
    expect(b.stdout).not.toContain("cannot tell");
  }, managed("postgres")));

  it("waits for a database that runs but is still starting before it dumps it, and leaves it running after", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    e.starting("podium-t1-postgres");
    const dir = path.join(s.root, "backup");
    const b = s.run(["backup", dir], INSTANCE);
    expect(b.stderr).toBe("");
    expect(b.status).toBe(0);
    expect(text(path.join(dir, "database.dump"))).toBe("PGDMP\npeople: ada");
    const calls = e.calls();
    const ready = calls.map((c, i) => (c.argv[0] === "exec" && c.argv.includes("pg_isready") ? i : -1)).filter((i) => i >= 0);
    // The first try finds it starting, the second finds it ready; only then the dump.
    expect(ready.length).toBe(2);
    expect(ready[1]).toBeLessThan(find(calls, same(PG_DUMP)));
    // It was running before, so it is not stopped after.
    expect(find(calls, (a) => a[0] === "stop" || a[0] === "start")).toBe(-1);
  }, managed("postgres")));

  it("restores a managed database after keeping a dump of what is there, and needs --yes to replace it", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir], INSTANCE).status).toBe(0);
    e.inVolume("podium-t1-postgres-data", "db", "people: ada, bob");
    put(path.join(s.home, "tls", "ca.key"), "key later");

    const no = s.run(["restore", dir], INSTANCE);
    expect(no.status).toBe(1);
    expect(no.stderr).toContain("this replaces the postgres database podiumctl runs (the volume podium-t1-postgres-data) and 1 files. Run it again with --yes");
    expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada, bob");

    e.reset();
    const r = s.run(["restore", dir, "--yes"], INSTANCE);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada");
    expect(text(path.join(s.home, "tls", "ca.key"))).toBe("key v1");
    // The record of the replaced data is moved aside, so the next start writes the restored one's.
    expect(e.inVolume("podium-t1-data", "server-version.json")).toBeNull();
    const [kept] = preRestore(s.home);
    expect(text(path.join(kept, "database.dump"))).toBe("PGDMP\npeople: ada, bob");
    expect(mode(kept)).toBe(0o700);
    expect(mode(path.join(kept, "database.dump"))).toBe(0o600);
    expect(r.stdout).toContain(`Restored the postgres database podiumctl runs from ${dir}`);
    expect(r.stdout).toContain("from PostgreSQL 17.12");
    expect(r.stdout).toContain(`The database that was there is kept as a dump in ${kept}`);
    expect(r.stdout).toContain("Start the server with: podiumctl start");
    // In order: the dump of what is there, then the drop and the new database (on standard input), then the load.
    const calls = e.calls();
    const order = [find(calls, same(PG_DUMP)), find(calls, same(PG_RESET)), find(calls, same(PG_LOAD))];
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(calls[order[1]].stdin).toBe("DROP DATABASE IF EXISTS podium WITH (FORCE);\nCREATE DATABASE podium OWNER podium;\n");
    expect(calls[order[2]].stdin).toBe("PGDMP\npeople: ada");
    noPassword(s.home, calls, [r.stdout, r.stderr]);
  }, managed("postgres")));

  it("puts the database that was there back when the load fails, and names the folder when that fails too", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir], INSTANCE).status).toBe(0);
    replaceDump(dir, "PGDMP\nBROKEN");
    e.inVolume("podium-t1-postgres-data", "db", "people: ada, bob");
    put(path.join(s.home, "tls", "ca.key"), "key later");
    const r = s.run(["restore", dir, "--yes"], INSTANCE);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('loading the backup into the postgres database failed: ERROR:  syntax error at or near "BROKEN". The database that was there is put back');
    expect(r.stderr).not.toContain("    at ");
    expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada, bob");
    // Nothing else was replaced: the TLS folder and the record are as they were, and no staging is left.
    expect(text(path.join(s.home, "tls", "ca.key"))).toBe("key later");
    expect(e.inVolume("podium-t1-data", "server-version.json")).not.toBeNull();
    expect(fs.readdirSync(path.join(s.home, "tls")).filter((n) => n.startsWith("."))).toEqual([]);
    expect(e.calls().filter((c) => same(PG_LOAD)(c.argv)).map((c) => c.stdin)).toEqual(["PGDMP\nBROKEN", "PGDMP\npeople: ada, bob"]);
  }, managed("postgres")));

  it("stops, naming the kept dump, when the database cannot be dropped and so cannot be put back", () => sandbox((s) => {
    const e = dbEngine(s, { resetFails: true });
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir], INSTANCE).status).toBe(0);
    const r = s.run(["restore", dir, "--yes"], INSTANCE);
    expect(r.status).toBe(1);
    const [kept] = preRestore(s.home);
    expect(r.stderr).toContain(`and putting back the database that was there failed too (ERROR: cannot drop the database). Its dump is kept in ${kept}: load it with pg_restore before you start the server`);
    expect(text(path.join(kept, "database.dump"))).toBe("PGDMP\npeople: ada");
  }, managed("postgres")));

  it("leaves no backup and changes nothing when the database's dump tool fails", () => sandbox((s) => {
    const e = dbEngine(s, { dumpFails: true });
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    const b = s.run(["backup", dir], INSTANCE);
    expect(b.status).toBe(1);
    expect(b.stderr).toContain("pg_dump in podium-t1-postgres failed: pg_dump: error: the dump broke");
    expect(fs.existsSync(dir)).toBe(false);
    // A restore that cannot keep a dump of what is there replaces nothing.
    const good = path.join(s.root, "good");
    put(path.join(good, "database.dump"), "PGDMP\nolder");
    put(path.join(good, "manifest.json"), JSON.stringify({ format: 2, version: VERSION, build: null, database: { kind: "postgres", label: "x", managed: true, server: "17.12", image: DB_IMAGES.postgres }, takenAt: "2026-12-15T00:00:00.000Z", files: [{ name: "database.dump", size: 11, sha256: createHash("sha256").update("PGDMP\nolder").digest("hex") }] }));
    const r = s.run(["restore", good, "--yes"], INSTANCE);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("could not keep a dump of the postgres database that is there now (pg_dump: error: the dump broke), so nothing was replaced");
    expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada");
    expect(find(e.calls(), same(PG_RESET))).toBe(-1);
    expect(preRestore(s.home)).toEqual([]);
  }, managed("postgres")));

  it("starts a stopped database for a backup and stops it again, and makes it again when its container is gone", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    expect(s.run(["stop"], INSTANCE).status).toBe(0);
    e.reset();
    const b = s.run(["backup", path.join(s.root, "b1")], INSTANCE);
    expect(b.stderr).toBe("");
    expect(b.stdout).toContain("Started the postgres database (podium-t1-postgres) for this; it is stopped again after.");
    let calls = e.calls();
    expect(find(calls, (a) => a.join(" ") === "start podium-t1-postgres")).toBeLessThan(find(calls, same(PG_DUMP)));
    expect(find(calls, same(PG_DUMP))).toBeLessThan(find(calls, (a) => a.join(" ") === "stop -t 30 podium-t1-postgres"));
    expect(e.exists("c", "podium-t1-postgres.running")).toBe(false);

    fs.rmSync(path.join(s.root, "state", "c-podium-t1-postgres"));
    e.reset();
    expect(s.run(["backup", path.join(s.root, "b2")], INSTANCE).status).toBe(0);
    calls = e.calls();
    expect(find(calls, isRun("podium-t1-postgres"))).toBeLessThan(find(calls, same(PG_DUMP)));
    // The last stop: the recreate stops a container of that name first, when there is one, before it removes it.
    expect(calls.findLastIndex((c) => c.argv.join(" ") === "stop -t 30 podium-t1-postgres")).toBeGreaterThan(find(calls, same(PG_DUMP)));
  }, managed("postgres")));

  it("refuses, before anything changes, a dump of another kind, another PostgreSQL major version, or a file that is no dump", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir], INSTANCE).status).toBe(0);
    const refused = (text_: string) => {
      e.reset();
      const r = s.run(["restore", dir, "--yes"], INSTANCE);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(text_);
      expect(e.calls().filter((c) => c.argv[0] === "exec" || c.argv[0] === "start")).toEqual([]);
      expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada");
    };
    editManifest(dir, (m) => { m.database.kind = "mariadb"; });
    refused("this is a backup of a mariadb database, and podiumctl runs a postgres database");
    editManifest(dir, (m) => { m.database.kind = "postgres"; (m.database as { server?: string }).server = "16.4"; });
    refused(`this backup is of PostgreSQL 16.4, and podiumctl runs PostgreSQL 17 (postgres:17.12-alpine). A dump is restored into the same major version only.`);
    editManifest(dir, (m) => { (m.database as { server?: string }).server = "17.12"; });
    replaceDump(dir, "-- MariaDB dump 10.19\nnot ours");
    refused("database.dump is not a postgres dump podiumctl can load (a pg_dump custom-format file, which starts with PGDMP)");
    // A format 2 manifest that does not say it is a managed backup is a format this podiumctl does not read.
    editManifest(dir, (m) => { delete (m.database as { managed?: boolean }).managed; });
    expect(s.run(["restore", dir, "--yes"], INSTANCE).stderr).toContain("this backup is format 2, which this podiumctl does not read");
  }, managed("postgres")));

  it("refuses --dump, a record of another kind and a missing volume for a backup of a managed database; a label it does not compare", () => sandbox((s) => {
    const e = dbEngine(s);
    ranOnce(s, e);
    put(path.join(s.root, "my.dump"), "PGDMP");
    const dir = path.join(s.root, "b");
    expect(s.run(["backup", dir, "--dump", path.join(s.root, "my.dump")], INSTANCE).stderr).toContain("--dump is for a database you run yourself. podiumctl dumps the postgres database it runs itself");
    e.inVolume("podium-t1-data", "server-version.json", RECORD("sqlite", "/data/podium.sqlite"));
    expect(s.run(["backup", dir], INSTANCE).stderr).toContain("was written for the sqlite database /data/podium.sqlite, and podiumctl runs a postgres database. Start the server once");
    // What a standalone server would have recorded: another host and port, the same database.
    e.inVolume("podium-t1-data", "server-version.json", RECORD("postgres", "127.0.0.1:5999/podium"));
    expect(s.run(["backup", dir], INSTANCE).status).toBe(0);
    expect(manifestOf(dir).database.label).toBe("127.0.0.1:5999/podium");
    fs.rmSync(path.join(s.root, "state", "v-podium-t1-postgres-data"));
    const r = s.run(["backup", path.join(s.root, "c")], INSTANCE);
    expect(r.stderr).toContain("there is no volume podium-t1-postgres-data for the postgres database podiumctl runs, so there is nothing to back up");
    // PODIUMCTL_DB beside PODIUM_DB is refused here too, as for start.
    s.config(`${managed("postgres")}\nPODIUM_DB=postgres://u:pw@db.lan/podium`);
    expect(s.run(["backup", dir], INSTANCE).stderr).toContain("never both");
  }, managed("postgres")));

  it("backs up and restores a managed MariaDB in standalone mode with mariadb-dump and mariadb, through the client option file", () => sandbox((s) => {
    const e = dbEngine(s);
    put(path.join(s.root, "repo", "server", "dist", "index.js"), "process.exit(1);\n");
    put(path.join(s.root, "repo", "frontend", "dist", "index.html"), "<p>app</p>");
    s.run(["start"], INSTANCE);
    put(path.join(s.home, "data", "server-version.json"), RECORD("mariadb", "127.0.0.1:3306/podium"));
    put(path.join(s.home, "data", "tls", "ca.key"), "key v1");
    e.inVolume("podium-t1-mariadb-data", "db", "people: ada");
    e.reset();
    const dir = path.join(s.root, "backup");
    const b = s.run(["backup", dir], INSTANCE);
    expect(b.stderr).toBe("");
    expect(b.stdout).toContain("MariaDB 11.4.13, dumped with mariadb-dump");
    expect(text(path.join(dir, "database.dump"))).toBe("/*M!999999\\- enable the sandbox mode */\n-- MariaDB dump 10.19\npeople: ada");
    expect((manifestOf(dir).database as { server?: string }).server).toBe("11.4.13");
    const cnf = "--defaults-extra-file=/run/secrets/mariadb-client.cnf";
    expect(e.calls().some((c) => same(["exec", "podium-t1-mariadb", "mariadb-dump", cnf, "--single-transaction", "--routines", "--triggers", "podium"])(c.argv))).toBe(true);
    e.inVolume("podium-t1-mariadb-data", "db", "people: ada, bob");
    e.reset();
    const r = s.run(["restore", dir, "--yes"], INSTANCE);
    expect(r.stderr).toBe("");
    expect(e.inVolume("podium-t1-mariadb-data", "db")).toBe("people: ada");
    const calls = e.calls();
    const reset = calls.find((c) => same(["exec", "-i", "podium-t1-mariadb", "mariadb", cnf])(c.argv))!;
    expect(reset.stdin).toBe("DROP DATABASE IF EXISTS podium;\nCREATE DATABASE podium CHARACTER SET utf8mb4 COLLATE utf8mb4_nopad_bin;\n");
    expect(calls.some((c) => same(["exec", "-i", "podium-t1-mariadb", "mariadb", cnf, "podium"])(c.argv))).toBe(true);
    expect(text(path.join(preRestore(s.home)[0], "database.dump"))).toContain("people: ada, bob");
    noPassword(s.home, calls, [b.stdout, r.stdout, r.stderr]);
  }, managed("mariadb", "standalone")));

  it("restores into a managed database a dump of the same kind taken from a database the person ran (format 1), and says it cannot tell its age", () => sandbox((s) => {
    const e = dbEngine(s);
    put(path.join(s.home, "data", "server-version.json"), RECORD("postgres", "db.lan:5432/podium"));
    put(path.join(s.root, "mine.dump"), "PGDMP\nfrom my own server");
    s.config("PODIUMCTL_MODE=standalone\nPODIUM_DB=postgres://podium:hunter2@db.lan:5432/podium");
    const dir = path.join(s.root, "backup");
    expect(s.run(["backup", dir, "--dump", path.join(s.root, "mine.dump")]).stderr).toBe("");
    expect(manifestOf(dir).format).toBe(1);
    s.config(managed("postgres", "standalone"));
    e.object("c", "podium-postgres", "postgres", true);
    e.object("v", "podium-postgres-data", "postgres");
    const r = s.run(["restore", dir, "--yes"]);
    expect(r.stderr).toBe("");
    expect(e.inVolume("podium-postgres-data", "db")).toBe("from my own server");
    expect(r.stdout).toContain("This dump was not taken by podiumctl, so it cannot tell when or from what version it was taken.");
    expect(r.stdout).not.toContain("from PostgreSQL");
  }));

  it("refuses to start on a PostgreSQL volume of another major version, before it makes anything", () => sandbox((s) => {
    const e = dbEngine(s);
    e.object("v", "podium-t1-postgres-data", "postgres");
    e.inVolume("podium-t1-postgres-data", "PG_VERSION", "16\n");
    const r = s.run(["start"], INSTANCE);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("the volume podium-t1-postgres-data holds a PostgreSQL 16 database, and podiumctl runs PostgreSQL 17 (postgres:17.12-alpine)");
    expect(r.stderr).toContain("Nothing was started.");
    const calls = e.calls();
    expect(calls.find((c) => c.argv.includes("--entrypoint"))!.argv).toEqual(pgVersionArgs({ volume: "podium-t1-postgres-data", labels: ["--label", "dev.podium.issue=1624", "--label", "dev.podium.branch=none", "--label", `dev.podium.worktree=${path.join(s.root, "repo")}`] }));
    expect(find(calls, (a) => a[0] === "network" && a[1] === "create")).toBe(-1);
    expect(find(calls, (a) => a[0] === "volume" && a[1] === "create")).toBe(-1);
    expect(find(calls, isRun("podium-t1-postgres"))).toBe(-1);
    expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
    // The same major (a patch release) starts on the volume as it is; MariaDB's volume is never read this way.
    e.inVolume("podium-t1-postgres-data", "PG_VERSION", "17\n");
    e.reset();
    s.run(["start"], INSTANCE);
    expect(find(e.calls(), isRun("podium-t1-postgres"))).toBeGreaterThanOrEqual(0);
    expect(pgVersionArgs({ volume: "v" })).toEqual(["run", "--rm", "--log-driver", "none", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "postgres", "-v", "v:/var/lib/postgresql/data:ro", "--entrypoint", "cat", DB_IMAGES.postgres, "/var/lib/postgresql/data/PG_VERSION"]);
    expect(imageMajor("postgres")).toBe("17");
    expect(imageMajor("mariadb")).toBe("11");
  }, managed("postgres")));

  describe("a change of kind (SPEC 4, \"The setting\")", () => {
    it("refuses SQLite to PostgreSQL on an install whose server ran on SQLite, unless --new-database, which starts it empty", () => sandbox((s) => {
      const e = dbEngine(s);
      put(path.join(s.root, "repo", "server", "dist", "index.js"), "process.exit(1);\n");
      put(path.join(s.root, "repo", "frontend", "dist", "index.html"), "<p>app</p>");
      const sqlite = path.join(s.home, "data", "podium.sqlite");
      put(path.join(s.home, "data", "server-version.json"), RECORD("sqlite", sqlite));
      for (const args of [["start"], ["run"]]) {
        const r = s.run(args);
        expect(r.status, args[0]).toBe(1);
        expect(r.stderr).toContain("PODIUMCTL_DB is postgres, and the server last ran on the sqlite database, which holds data. podiumctl does not move data from one kind of database to another (#1635)");
        expect(r.stderr).toContain(`To start postgres without that data, and keep it in ${sqlite}, run this again with --new-database`);
        expect(r.stderr).toContain("podiumctl config set PODIUMCTL_DB=sqlite. Nothing was started.");
        expect(find(e.calls(), (a) => a[0] === "run")).toBe(-1);
        expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
      }
      const r = s.run(["start", "--new-database"]);
      expect(r.stdout).toContain("--new-database: postgres starts without the sqlite data, empty. Left behind: every person, certificate, conversation and memory");
      expect(r.stdout).toContain(`The sqlite data is kept in ${sqlite}, and comes back if PODIUMCTL_DB is set back to sqlite.`);
      expect(find(e.calls(), isRun("podium-postgres"))).toBeGreaterThanOrEqual(0);
      // The same kind as the record, or no record at all, starts with nothing said.
      put(path.join(s.home, "data", "server-version.json"), RECORD("postgres", "127.0.0.1:5432/podium"));
      expect(s.run(["start"]).stdout).not.toContain("--new-database");
    }, managed("postgres", "standalone")));

    it("names the old volume, refuses a restart before it stops the server, and says when the new kind has a volume of its own", () => sandbox((s) => {
      const e = dbEngine(s);
      ranOnce(s, e);
      s.config(managed("mariadb"));
      e.object("c", "podium-t1", "", true);
      const r = s.run(["restart"], INSTANCE);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("PODIUMCTL_DB is mariadb, and the server last ran on the postgres database");
      expect(r.stderr).toContain("keep it in the volume podium-t1-postgres-data");
      expect(find(e.calls(), (a) => a[0] === "stop")).toBe(-1);
      expect(e.exists("c", "podium-t1.running")).toBe(true);
      fs.rmSync(path.join(s.root, "state", "c-podium-t1.running"));

      const n = s.run(["start", "--new-database"], INSTANCE);
      expect(n.stdout).toContain("--new-database: mariadb starts without the postgres data, empty.");
      expect(n.stdout).toContain("The postgres data is kept in the volume podium-t1-postgres-data, and comes back if PODIUMCTL_DB is set back to postgres.");
      expect(e.exists("v", "podium-t1-postgres-data")).toBe(true);
      // Back to PostgreSQL after the server ran on MariaDB: its volume, with what it held, is used again.
      e.inVolume("podium-t1-data", "server-version.json", RECORD("mariadb", "podium-t1-mariadb:3306/podium"));
      s.config(managed("postgres"));
      const back = s.run(["restart", "--new-database"], INSTANCE);
      expect(back.stdout).toContain("--new-database: postgres starts without the mariadb data, on its volume podium-t1-postgres-data, which holds what it held when the server last ran on postgres.");
      expect(e.inVolume("podium-t1-postgres-data", "db")).toBe("people: ada");
      // rm --purge removes the volume of each kind podiumctl ran here, not only the one set now.
      expect(e.exists("v", "podium-t1-mariadb-data")).toBe(true);
      const rm = s.run(["rm", "--purge", "--yes"], INSTANCE);
      expect(rm.stdout).toContain("Volume podium-t1-postgres-data removed.");
      expect(rm.stdout).toContain("Volume podium-t1-mariadb-data removed.");
      expect(e.exists("v", "podium-t1-postgres-data")).toBe(false);
      expect(e.exists("v", "podium-t1-mariadb-data")).toBe(false);
    }, managed("postgres")));

    it("saves --db <kind> only once the change is allowed, so a refused one leaves the boot unit's run working", () => sandbox((s) => {
      const e = dbEngine(s);
      ranOnce(s, e);
      put(path.join(s.root, "repo", "server", "dist", "index.js"), "process.exit(0);\n");
      put(path.join(s.root, "repo", "frontend", "dist", "index.html"), "<p>app</p>");
      const config = () => fs.readFileSync(path.join(s.home, "config.env"), "utf8");
      const before = config();
      for (const args of [["start", "--db", "mariadb"], ["restart", "--db", "mariadb"]]) {
        const r = s.run(args, INSTANCE);
        expect(r.status, args.join(" ")).toBe(1);
        expect(r.stderr).toContain("PODIUMCTL_DB is mariadb, and the server last ran on the postgres database");
        expect(config(), args.join(" ")).toBe(before);
      }
      // The boot unit's `run` reads the saved kind, which is still the one the data is on.
      const run = s.run(["run"], INSTANCE);
      expect(run.stderr).not.toContain("the server last ran on");
      expect(run.status).toBe(0);
      // An allowed change is saved, on restart as on start.
      e.object("c", "podium-t1", "", true);
      const n = s.run(["restart", "--db", "mariadb", "--new-database"], INSTANCE);
      expect(n.stdout).toContain("--new-database: mariadb starts without the postgres data");
      expect(find(e.calls(), isRun("podium-t1-mariadb"))).toBeGreaterThanOrEqual(0);
      expect(parseEnvFile(config()).PODIUMCTL_DB).toBe("mariadb");
      e.inVolume("podium-t1-data", "server-version.json", RECORD("mariadb", "podium-t1-mariadb:3306/podium"));
      s.run(["start", "--db", "postgres", "--new-database"], INSTANCE);
      expect(parseEnvFile(config()).PODIUMCTL_DB).toBe("postgres");
    }, managed("postgres")));

    it("enable --db <kind> runs the same check before it saves, and writes no boot unit that would refuse at every boot", () => sandbox((s) => {
      dbEngine(s);
      const sqlite = path.join(s.home, "data", "podium.sqlite");
      put(path.join(s.home, "data", "server-version.json"), RECORD("sqlite", sqlite));
      const config = () => fs.readFileSync(path.join(s.home, "config.env"), "utf8");
      const r = s.run(["enable", "--db", "postgres"]);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("PODIUMCTL_DB is postgres, and the server last ran on the sqlite database, which holds data.");
      // enable starts nothing, so the way through is a start with --new-database first.
      expect(r.stderr).toContain("start it once with podiumctl start --db postgres --new-database, then run podiumctl enable again");
      expect(r.stderr).toContain("No boot unit was written.");
      expect(parseEnvFile(config()).PODIUMCTL_DB).toBeUndefined();
      expect(fs.existsSync(path.join(s.root, "Library"))).toBe(false);
      expect(fs.existsSync(path.join(s.root, ".config"))).toBe(false);
      // A kind set with config set is checked the same way, since the boot unit reads it.
      s.config(managed("postgres", "standalone"));
      const saved = s.run(["enable"]);
      expect(saved.status).toBe(1);
      expect(saved.stderr).toContain("start it once with podiumctl start --new-database, then run podiumctl enable again");
      // --new-database stays a start's: the boot unit's start would refuse the change at every boot until the server ran on it.
      expect(s.run(["enable", "--db", "postgres", "--new-database"]).stderr).toContain("--new-database is for start, restart and run");
      // Once the server has run on the new kind, enable saves it.
      s.config("PODIUMCTL_MODE=standalone");
      put(path.join(s.home, "data", "server-version.json"), RECORD("postgres", "127.0.0.1:5432/podium"));
      s.run(["enable", "--db", "postgres"]);
      expect(parseEnvFile(config()).PODIUMCTL_DB).toBe("postgres");
    }));

    it("asks a SQLite install only when a database podiumctl ran is there, and names the SQLite file in the volume", () => sandbox((s) => {
      const e = dbEngine(s);
      ranOnce(s, e);
      s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
      const r = s.run(["start"], INSTANCE);
      expect(r.stderr).toContain("PODIUMCTL_DB is sqlite, and the server last ran on the postgres database");
      e.inVolume("podium-t1-data", "server-version.json", RECORD("sqlite", "/data/podium.sqlite"));
      s.config(managed("postgres"));
      expect(s.run(["start"], INSTANCE).stderr).toContain("keep it in /data/podium.sqlite in the volume podium-t1-data");
      // With no password folder, a SQLite install reads no record and runs nothing it did not before.
      fs.rmSync(path.join(s.home, "db"), { recursive: true });
      s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
      e.reset();
      s.run(["start"], INSTANCE);
      expect(e.calls().filter((c) => c.argv.includes("--rm"))).toEqual([]);
    }, managed("postgres")));

    it("does not take a database the person runs (PODIUM_DB) for a change to SQLite, even when podiumctl once ran one here", () => sandbox((s) => {
      const e = dbEngine(s);
      ranOnce(s, e);
      // Back to a PostgreSQL the person runs: the same kind the server last ran on, so nothing moves and nothing is asked.
      s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman\nPODIUM_DB=postgres://podium@db.example:5432/podium");
      const same = s.run(["start"], INSTANCE);
      expect(same.stderr).not.toContain("PODIUMCTL_DB is sqlite");
      expect(same.stdout).not.toContain("--new-database");
      // A database of another kind that the person runs is a change of kind, and is asked like one.
      s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman\nPODIUM_DB=mariadb://podium@db.example:3306/podium");
      const other = s.run(["start"], INSTANCE);
      expect(other.status).toBe(1);
      expect(other.stderr).toContain("the server last ran on the postgres database, which holds data");
      expect(other.stderr).toContain("--new-database");
    }, managed("postgres")));

    it("rm --purge on an install set back to SQLite still removes the database podiumctl ran for it", () => sandbox((s) => {
      const e = dbEngine(s);
      ranOnce(s, e);
      s.config("PODIUMCTL_MODE=container\nPODIUMCTL_ENGINE=podman");
      const rm = s.run(["rm", "--purge", "--yes"], INSTANCE);
      expect(rm.stdout).toContain("Volume podium-t1-postgres-data removed.");
      expect(e.exists("v", "podium-t1-postgres-data")).toBe(false);
      expect(fs.existsSync(path.join(s.home, "db"))).toBe(false);
    }, managed("postgres")));

    it("takes --new-database only where a start happens", () => sandbox((s) => {
      for (const cmd of ["status", "backup", "config", "stop"]) {
        const r = s.run([cmd, "--new-database"]);
        expect(r.status, cmd).toBe(1);
        expect(r.stderr).toContain("--new-database is for start, restart and run");
      }
    }));
  });

  it("knows a dump by its first bytes, and tells a tool's last line", () => {
    expect(dumpLooksLike("postgres", Buffer.from("PGDMP\u0001\u000f"))).toBe(true);
    expect(dumpLooksLike("postgres", Buffer.from("-- MariaDB dump"))).toBe(false);
    expect(dumpLooksLike("mariadb", Buffer.from("-- MariaDB dump 10.19  Distrib 11.4.13-MariaDB\n"))).toBe(true);
    expect(dumpLooksLike("mariadb", Buffer.from("/*M!999999\\- enable the sandbox mode */\n-- MariaDB dump 10.19\n"))).toBe(true);
    expect(dumpLooksLike("mariadb", Buffer.from("PGDMP"))).toBe(false);
    expect(dumpLooksLike("mariadb", Buffer.from("a\nb\nc\n-- MariaDB dump"))).toBe(false);
    expect(lastLine("first\nERROR: the last one\n\n")).toBe("ERROR: the last one");
    expect(lastLine("")).toBe("no message");
    // What a real failed MariaDB load printed under rootless Podman: the engine's own line comes last.
    expect(lastLine("ERROR 1064 (42000) at line 201: You have an error in your SQL syntax\nError: read unixpacket @->/proc/self/fd/15/attach: read: connection reset by peer\n")).toBe("ERROR 1064 (42000) at line 201: You have an error in your SQL syntax");
    expect(lastLine(undefined)).toBe("no message");
  });

  it("--help says how a managed database is backed up and restored, and what --new-database does", () => sandbox((s) => {
    const help = s.run(["--help"]).stdout;
    for (const text_ of ["needs no --dump", "pre-restore-<time>", "same major version only", "--new-database", "#1635", "is refused"]) expect(help, text_).toContain(text_);
  }));
});

/**
 * The engine calls of every command for an install without PODIUMCTL_INSTANCE, recorded from podiumctl as it was before #1624, against
 * the stand-in engine of "podiumctl PODIUMCTL_INSTANCE names every object". `<root>` is the sandbox, `<port>` its free port, and
 * `<data helper>` the script a data copy runs in the image (its text is dataFiles' source, which other changes may edit).
 */
const BEFORE_1624: [string, ...string[][]][] = [
  ["stopped: build",
    ["--version"],
    ["--version"],
    ["info"],
    ["build", "--build-arg", "PODIUM_BUILD=", "--build-arg", "PODIUM_NIGHTLY=", "-t", "localhost/podium:latest", "-f", "<root>/repo/Containerfile", "<root>/repo"],
  ],
  ["stopped: start",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["--version"],
    ["image", "inspect", "localhost/podium:latest"],
    ["rm", "-f", "podium"],
    ["run", "-d", "--name", "podium", "--restart", "unless-stopped", "-p", "127.0.0.1:<port>:4317", "-p", "127.0.0.1:4318:4318", "-v", "podium-data:/data", "-v", "<root>/home/tls:/data/tls:U", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--health-cmd", "node -e \"fetch('http://127.0.0.1:4317/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))\"", "--health-interval", "30s", "-e", "PODIUM_TOKEN", "-e", "TZ", "-e", "HOST", "-e", "PORT", "-e", "PODIUM_DB", "-e", "PODIUM_DATA_DIR", "-e", "PODIUM_HOST_HOME", "-e", "PODIUM_TLS_PORT", "-e", "PODIUM_TLS_PUBLIC_PORT", "localhost/podium:latest"],
    ["container", "inspect", "podium", "--format", "{{json .Mounts}}"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["logs", "--tail", "15", "podium"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["logs", "--tail", "15", "podium"],
    ["logs", "--tail", "15", "podium"],
  ],
  ["stopped: stop",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["--version"],
  ],
  ["stopped: restart",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["--version"],
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["--version"],
    ["image", "inspect", "localhost/podium:latest"],
    ["rm", "-f", "podium"],
    ["run", "-d", "--name", "podium", "--restart", "unless-stopped", "-p", "127.0.0.1:<port>:4317", "-p", "127.0.0.1:4318:4318", "-v", "podium-data:/data", "-v", "<root>/home/tls:/data/tls:U", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--health-cmd", "node -e \"fetch('http://127.0.0.1:4317/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))\"", "--health-interval", "30s", "-e", "PODIUM_TOKEN", "-e", "TZ", "-e", "HOST", "-e", "PORT", "-e", "PODIUM_DB", "-e", "PODIUM_DATA_DIR", "-e", "PODIUM_HOST_HOME", "-e", "PODIUM_TLS_PORT", "-e", "PODIUM_TLS_PUBLIC_PORT", "localhost/podium:latest"],
    ["container", "inspect", "podium", "--format", "{{json .Mounts}}"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["logs", "--tail", "15", "podium"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["logs", "--tail", "15", "podium"],
    ["logs", "--tail", "15", "podium"],
  ],
  ["stopped: status",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["--version"],
    ["logs", "--tail", "30", "podium"],
  ],
  ["stopped: logs",
    ["--version"],
    ["--version"],
    ["info"],
    ["logs", "--tail", "100", "podium"],
  ],
  ["stopped: shell",
    ["--version"],
    ["--version"],
    ["info"],
    ["exec", "-it", "podium", "/bin/sh"],
  ],
  ["stopped: health",
    ["--version"],
  ],
  ["stopped: config",
    ["--version"],
  ],
  ["stopped: backup BACKUP",
    ["--version"],
    ["--version"],
    ["info"],
    ["image", "inspect", "localhost/podium:latest"],
    ["volume", "inspect", "podium-data"],
    ["--version"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["run", "--rm", "-i", "--log-driver", "none", "--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "-v", "podium-data:/data", "-v", "<root>/home/tls:/data/tls:U", "localhost/podium:latest", "node", "-e", "<data helper>", "text", "\"/data/server-version.json\""],
  ],
  ["stopped: restore BACKUP --yes",
    ["--version"],
    ["--version"],
    ["info"],
    ["image", "inspect", "localhost/podium:latest"],
    ["--version"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["stopped: rm",
    ["--version"],
    ["--version"],
    ["info"],
    ["rm", "-f", "podium"],
  ],
  ["stopped: rm --purge --yes",
    ["--version"],
    ["--version"],
    ["info"],
    ["rm", "-f", "podium"],
    ["volume", "rm", "-f", "podium-data"],
    ["rmi", "-f", "localhost/podium:latest"],
  ],
  ["running: build",
    ["--version"],
    ["--version"],
    ["info"],
    ["build", "--build-arg", "PODIUM_BUILD=", "--build-arg", "PODIUM_NIGHTLY=", "-t", "localhost/podium:latest", "-f", "<root>/repo/Containerfile", "<root>/repo"],
  ],
  ["running: start",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["running: stop",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["stop", "-t", "10", "podium"],
  ],
  ["running: restart",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
    ["stop", "-t", "10", "podium"],
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["running: status",
    ["--version"],
    ["--version"],
    ["info"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["running: logs",
    ["--version"],
    ["--version"],
    ["info"],
    ["logs", "--tail", "100", "podium"],
  ],
  ["running: shell",
    ["--version"],
    ["--version"],
    ["info"],
    ["exec", "-it", "podium", "/bin/sh"],
  ],
  ["running: health",
    ["--version"],
  ],
  ["running: config",
    ["--version"],
  ],
  ["running: backup BACKUP",
    ["--version"],
    ["--version"],
    ["info"],
    ["image", "inspect", "localhost/podium:latest"],
    ["volume", "inspect", "podium-data"],
    ["--version"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["running: restore BACKUP --yes",
    ["--version"],
    ["--version"],
    ["info"],
    ["image", "inspect", "localhost/podium:latest"],
    ["--version"],
    ["container", "inspect", "podium", "--format", "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}"],
  ],
  ["running: rm",
    ["--version"],
    ["--version"],
    ["info"],
    ["rm", "-f", "podium"],
  ],
  ["running: rm --purge --yes",
    ["--version"],
    ["--version"],
    ["info"],
    ["rm", "-f", "podium"],
    ["volume", "rm", "-f", "podium-data"],
    ["rmi", "-f", "localhost/podium:latest"],
  ],
];
