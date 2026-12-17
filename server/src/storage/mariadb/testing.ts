// Test support for the MariaDB adapter (#823): a throwaway database on the server `PODIUM_TEST_MARIADB` names, made for one test file
// and dropped after it. A run without that variable fails in the global setup unless PODIUM_TEST_ONLY leaves MariaDB out (#1008); CI sets
// it from a container (scripts/ci-in-containers.sh), and locally it is a Podman container (see development-commands). Never point it at a database you care about.
import * as mariadb from 'mariadb';
import { randomBytes } from 'node:crypto';
import { connectionConfig, parseTarget } from './conn.js';

/** The admin URL of the test server (a user that may create and drop databases), or undefined when MariaDB tests are not wanted. */
// Destructured, not `process.env.X`: podiumctl's settings test lists the variables the server reads, and this one is for tests only.
export const { PODIUM_TEST_MARIADB: TEST_MARIADB } = process.env;

export interface TestDatabase { url: string; name: string; drop(): Promise<void> }

/** Runs `fn` on a connection of its own to `url` (no pool), and ends it. */
export async function withConnection<T>(url: string, fn: (c: mariadb.Connection) => Promise<T>): Promise<T> {
  const c = await mariadb.createConnection(connectionConfig(parseTarget(url)));
  try {
    return await fn(c);
  } finally {
    await c.end().catch(() => c.destroy());
  }
}

/** The server URL with no database named: the admin connection opens none, so a database the test made can be dropped from it. */
const serverConfig = (): mariadb.ConnectionConfig => {
  const t = parseTarget(TEST_MARIADB!);
  const c = connectionConfig(t);
  delete c.database;
  return c;
};

/** Creates `podium_test_<random>` on the test server, made with the server's own default character set (the adapter must not rely on it), and returns its URL. */
export async function createTestDatabase(): Promise<TestDatabase> {
  if (!TEST_MARIADB) throw new Error('PODIUM_TEST_MARIADB is not set');
  const name = `podium_test_${randomBytes(6).toString('hex')}`;
  const admin = await mariadb.createConnection(serverConfig());
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(TEST_MARIADB);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    name,
    drop: async () => {
      const a = await mariadb.createConnection(serverConfig());
      try {
        // MariaDB has no DROP ... FORCE: end what is still connected to it first, so the drop does not wait on a lock it holds.
        await endOthers(a, name);
        await a.query(`DROP DATABASE IF EXISTS ${name}`);
      } finally {
        await a.end();
      }
    },
  };
}

/** Ends every connection to `database` but `a`'s own. */
async function endOthers(a: mariadb.Connection, database: string): Promise<void> {
  const ids = await a.query<{ id: bigint }[]>('SELECT id FROM information_schema.processlist WHERE db = ? AND id <> CONNECTION_ID()', [database]);
  for (const { id } of ids) await a.query(`KILL CONNECTION ${Number(id)}`).catch(() => undefined);
}

/** What a case can change in a migrated database: the tables that hold a row, and each table's next AUTO_INCREMENT. */
interface Footprint { filled: string[]; next: [string, number][] }

async function footprint(a: mariadb.Connection, database: string, tables: readonly string[]): Promise<Footprint> {
  const filled = await a.query<{ t: string }[]>(tables.map((t) => `(SELECT '${t}' AS t FROM ${database}.\`${t}\` LIMIT 1)`).join(' UNION ALL '));
  const next = await a.query<{ t: string; n: bigint | number }[]>(
    "SELECT table_name AS t, auto_increment AS n FROM information_schema.tables WHERE table_schema = ? AND auto_increment IS NOT NULL ORDER BY table_name",
    [database],
  );
  return { filled: filled.map((r) => r.t).sort((x, y) => x.localeCompare(y)), next: next.filter((r) => tables.includes(r.t)).map((r) => [r.t, Number(r.n)]) };
}

/** A database the storage has migrated and nobody has used since, to bring a used one back to (#1620): its name, its tables but `skip`, and their footprint. */
export interface Pristine { name: string; tables: string[]; print: Footprint }

/** Reads `td`, just migrated, as the pristine copy. `skip` names the tables a case never writes (the records of applied steps), which are left as they are. */
export async function readPristine(td: TestDatabase, skip: readonly string[]): Promise<Pristine> {
  return withConnection(td.url, async (c) => {
    const rows = await c.query<{ t: string }[]>("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' ORDER BY table_name", [td.name]);
    const tables = rows.map((r) => r.t).filter((t) => !skip.includes(t));
    return { name: td.name, tables, print: await footprint(c, td.name, tables) };
  });
}

/**
 * Brings `td` back to what `p` holds, for the next case (#1620), at a fraction of what a new database and its migration cost. It ends every
 * connection still on `td`, empties each table that holds a row, holds a row in `p` or has its AUTO_INCREMENT moved (TRUNCATE starts it again),
 * copies back `p`'s rows, and then reads the footprint again: one that is not `p`'s throws, so a case never starts from a database another left.
 */
export async function resetTo(td: TestDatabase, p: Pristine): Promise<void> {
  const a = await mariadb.createConnection(serverConfig());
  try {
    await endOthers(a, td.name);
    const now = await footprint(a, td.name, p.tables);
    const next = new Map(p.print.next);
    const moved = new Set(now.next.filter(([t, n]) => next.get(t) !== n).map(([t]) => t));
    const dirty = p.tables.filter((t) => now.filled.includes(t) || p.print.filled.includes(t) || moved.has(t));
    await a.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of dirty) {
      await a.query(`TRUNCATE TABLE ${td.name}.\`${t}\``);
      if (p.print.filled.includes(t)) await a.query(`INSERT INTO ${td.name}.\`${t}\` SELECT * FROM ${p.name}.\`${t}\``);
    }
    await a.query('SET FOREIGN_KEY_CHECKS = 1');
    const after = await footprint(a, td.name, p.tables);
    if (JSON.stringify(after) !== JSON.stringify(p.print)) throw new Error(`the test database ${td.name} did not come back to its migrated state: ${JSON.stringify(after)}`);
  } finally {
    await a.end();
  }
}

/**
 * Empties the tables and starts their ids again, for a test that reuses one database. MariaDB truncates one table at a time and refuses
 * one another table references while the check is on, so it is off for these statements, on the one connection the transaction holds.
 */
export async function truncate(db: { tx<T>(fn: () => Promise<T>): Promise<T>; exec(sql: string): Promise<void> }, ...tables: string[]): Promise<void> {
  await db.tx(async () => {
    await db.exec('SET FOREIGN_KEY_CHECKS = 0');
    try {
      for (const t of tables) await db.exec(`TRUNCATE TABLE ${t}`);
    } finally {
      await db.exec('SET FOREIGN_KEY_CHECKS = 1');
    }
  });
}
