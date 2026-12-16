import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The measurement itself needs a built server and a database server, so only the options are tested here: each refusal below happens
// before the script starts a server or opens a database (#1624).
const script = path.join(__dirname, "podium-perf-storage.mjs");
const cli = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { PATH: process.env.PATH } });

describe("podium-perf-storage --database (#1624)", () => {
  it("says in its help that --database uses a database that is already there and never drops it", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/--database <url>/);
    expect(r.stdout).toMatch(/never made, emptied or dropped/);
  });

  it("refuses --database together with --db", () => {
    const r = cli("--database", "postgres://u:p@h:5432/grown", "--db", "postgres://u:p@h:5432/postgres");
    expect(r.status).not.toBe(0);
    expect(r.stderr).toMatch(/give --db or --database, not both/);
  });

  it("refuses a --database that is not the URL of a PostgreSQL or MariaDB database", () => {
    for (const v of ["/tmp/x.sqlite", "sqlite:///x.db", "mysql://h/d"]) {
      const r = cli("--database", v);
      expect(r.status, v).not.toBe(0);
      expect(r.stderr, v).toMatch(/--database needs a postgres:\/\/ or mariadb:\/\/ URL/);
    }
  });

  it("refuses a --database URL that names no database, without printing its password", () => {
    for (const v of ["postgres://u:secret1624@db.lan:5432", "mariadb://u:secret1624@db.lan:3306/"]) {
      const r = cli("--database", v);
      expect(r.status, v).not.toBe(0);
      expect(r.stderr, v).toMatch(/--database must name a database \(db\.lan:\d+\/? names none\)/);
      expect(r.stdout + r.stderr, v).not.toContain("secret1624");
    }
  });
});
