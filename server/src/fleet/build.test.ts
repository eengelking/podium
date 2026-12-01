import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStorage } from "../storage/sqlite/index.js";
import { DEFAULT_CONFIG, Fleet } from "./fleet.js";
import { readBuild, readNightly, serverBuild, serverNightly } from "./build.js";

describe("readBuild", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const dir = () => {
    const d = mkdtempSync(path.join(tmpdir(), "podium-build-"));
    dirs.push(d);
    return d;
  };

  it("reads build.json, which a stand-alone build writes and the container image holds", () => {
    const d = dir();
    writeFileSync(path.join(d, "build.json"), JSON.stringify({ build: "a1b2c3d4-dirty" }));
    expect(readBuild(d)).toBe("a1b2c3d4-dirty");
  });

  // The image of a release, and of a plain `podman build`, holds `{"build":""}`.
  it("is null with no file, with an empty or null value (a release), with no commit hash and with an unreadable file", () => {
    const d = dir();
    expect(readBuild(d)).toBeNull();
    for (const body of [JSON.stringify({ build: "" }), JSON.stringify({ build: null }), JSON.stringify({ build: "not a hash" }), "not json"]) {
      writeFileSync(path.join(d, "build.json"), body);
      expect(readBuild(d), body).toBeNull();
    }
  });
});

describe("readNightly (#1394)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const dirWith = (body: string | null) => {
    const d = mkdtempSync(path.join(tmpdir(), "podium-nightly-"));
    dirs.push(d);
    if (body !== null) writeFileSync(path.join(d, "build.json"), body);
    return d;
  };

  it("is the day a nightly's build.json records beside its commit", () => {
    expect(readNightly(dirWith(JSON.stringify({ build: "a1b2c3d4", nightly: "20261201" })))).toBe("20261201");
  });

  it("is null for an older file with no day, a day that is not a day, a day with no build, and no readable file", () => {
    expect(readNightly(dirWith(JSON.stringify({ build: "a1b2c3d4" })))).toBeNull();
    expect(readNightly(dirWith(JSON.stringify({ build: "a1b2c3d4", nightly: "2026-12-01" })))).toBeNull();
    expect(readNightly(dirWith(JSON.stringify({ build: "a1b2c3d4", nightly: 20261201 })))).toBeNull();
    expect(readNightly(dirWith(JSON.stringify({ build: "", nightly: "20261201" })))).toBeNull();
    expect(readNightly(dirWith(JSON.stringify({ build: null, nightly: "20261201" })))).toBeNull();
    expect(readNightly(dirWith("not json"))).toBeNull();
    expect(readNightly(dirWith(null))).toBeNull();
  });
});

describe("serverBuild", () => {
  it("is in the state body next to the version, null when this server was not built from a dev commit", async () => {
    const fleet = new Fleet(openSqliteStorage(":memory:"), { ...DEFAULT_CONFIG, home: "/Users/dev", dbPath: ":memory:" }, () => 1_791_648_000_000);
    await fleet.init();
    expect((await fleet.state()).server).toMatchObject({ version: expect.any(String), build: serverBuild() });
    expect((await fleet.health()).serverBuild).toBe(serverBuild());
    expect((await fleet.state()).server.nightly).toBe(serverNightly());
    expect((await fleet.health()).serverNightly).toBe(serverNightly());
  });
});
