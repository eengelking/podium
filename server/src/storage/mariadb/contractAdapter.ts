// The MariaDB adapter as the storage tests see it (#1008, #823): one entry of the registry in `../index.ts`, like any other adapter.
// Each storage gets a database of its own on the server `PODIUM_TEST_MARIADB` names, in its migrated state; closing the storage brings the database
// back to that state for the next one (#1620), and `dispose` drops them all, with what a failed test left.
import type { ContractAdapter, SchemaNames } from '../contractAdapter.js';
import type { Storage } from '../types.js';
import { countCalls } from '../statementCount.js';
import { MariaDbConn } from './conn.js';
import { openMariaDbStorage } from './index.js';
import { openUpgradedMariaDb } from './upgradeTesting.js';
import { mariadbSamplesPerf } from './samplesPerf.js';
import { ACTIVITY_MIGRATIONS, CONSTRAINT_INDEX, MAIN_MIGRATIONS } from './schema.js';
import { urlReachTargets } from '../contractReach.js';
import { TEST_MARIADB, createTestDatabase, readPristine, resetTo, withConnection, type Pristine, type TestDatabase } from './testing.js';

// Every statement the stores send goes through `MariaDbConn.statement` (#1309), and so does every row they get back (#1729). A read answers with a list of rows, a write with an object that has none.
countCalls(MariaDbConn.prototype, ['statement'], (r: unknown) => (Array.isArray(r) ? r.length : 0));

const target = (td: TestDatabase): string => td.url.replace(/^mariadb:\/\//, '');

/** The CLIENT_SSL capability bit, in the low two bytes of the server's capabilities. */
const CLIENT_SSL = 0x0800;

/**
 * The server's greeting (its first packet) with the CLIENT_SSL capability cleared, so a client that asks for TLS is told the server has
 * none. The packet: a 4-byte header, the protocol version, the server version ending in a NUL, a 4-byte connection id, 8 bytes of
 * scramble, a filler byte, then the low two bytes of the capabilities, little-endian.
 */
function withoutTlsFlag(greeting: Buffer): Buffer {
  const out = Buffer.from(greeting);
  const at = out.indexOf(0, 5) + 1 + 4 + 8 + 1;
  out.writeUInt16LE(out.readUInt16LE(at) & ~CLIENT_SSL, at);
  return out;
}

/** What the database holds, by name, read from its catalog: every table but the two records of applied steps, and every index a constraint did not make. */
export async function readSchema(url: string, database: string): Promise<SchemaNames> {
  return withConnection(url, async (c) => {
    const out: SchemaNames = { tables: {}, indexes: [] };
    const cols = await c.query<{ table_name: string; column_name: string }[]>(
      'SELECT table_name AS table_name, column_name AS column_name FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, column_name',
      [database],
    );
    for (const r of cols) {
      if (r.table_name === MAIN_MIGRATIONS || r.table_name === ACTIVITY_MIGRATIONS) continue;
      (out.tables[r.table_name] ??= []).push(r.column_name);
    }
    // An index MariaDB made for a primary key, a unique constraint or a foreign key is the constraint's, as SQLite's autoindexes are left out on the other side.
    const idx = await c.query<{ index_name: string }[]>('SELECT DISTINCT index_name AS index_name FROM information_schema.statistics WHERE table_schema = ? ORDER BY index_name', [database]);
    out.indexes = idx.map((r) => r.index_name).filter((n) => !CONSTRAINT_INDEX.test(n));
    return out;
  });
}

/** The tables whose layout is not an InnoDB table made with no options (DECISIONS 78): another engine, or one with a row format, a page compression or the like set. */
async function readLayouts(url: string, database: string): Promise<string[]> {
  return withConnection(url, async (c) => {
    const rows = await c.query<{ table_name: string }[]>(
      "SELECT table_name AS table_name FROM information_schema.tables WHERE table_schema = ? AND table_type = 'BASE TABLE' AND (engine <> 'InnoDB' OR (create_options IS NOT NULL AND create_options <> '')) ORDER BY table_name",
      [database],
    );
    return rows.map((r) => r.table_name);
  });
}

export function mariadbContractAdapter(): ContractAdapter {
  const open: { td: TestDatabase; storage: Storage }[] = [];
  /** The URL of the database a storage this adapter opened uses, which `countWhere` reads. It is a plain property, so the wrapper that notes calls passes it through. */
  const urlOf = (s: Storage): string => (s as unknown as { testDatabaseUrl: string }).testDatabaseUrl;
  /** A fresh database with every table made, the Activity ones too (they are built on demand), read by `read` and dropped. */
  const onFresh = async <T>(read: (td: TestDatabase) => Promise<T>): Promise<T> => {
    const td = await createTestDatabase();
    const storage = await openMariaDbStorage(target(td), 0);
    try {
      storage.activity({ history: { now: () => 0, settings: () => ({ policy: 'default' }) as never, isLive: () => true, authOn: true, agentsOf: async () => [] }, recordings: { now: () => 0, settings: () => ({}) as never, flagOn: () => false, authOn: true, isLive: () => true, loopsOf: async () => [] } });
      return await read(td);
    } finally {
      await storage.close();
      await td.drop();
    }
  };
  /**
   * Databases a closed storage used, brought back to their migrated state, for `open` to take before it makes a new one (#1620). MariaDB has
   * no template database, and making a database and migrating it costs about 190 ms; bringing a used one back costs a few. `pristine` is a
   * database migrated once and never used, which `resetTo` copies the migration's rows from and checks the result against. `dispose` drops them all.
   */
  const free: TestDatabase[] = [];
  let pristine: Promise<Pristine & { td: TestDatabase }> | null = null;
  const makePristine = async (): Promise<Pristine & { td: TestDatabase }> => {
    const td = await createTestDatabase();
    await openMariaDbStorage(target(td), 0).then((s) => s.close()).catch(async (err: unknown) => { await td.drop(); throw err; });
    return { td, ...(await readPristine(td, [MAIN_MIGRATIONS, ACTIVITY_MIGRATIONS])) };
  };
  const pristineOf = (): Promise<Pristine & { td: TestDatabase }> => (pristine ??= makePristine().catch((err: unknown) => { pristine = null; throw err; }));
  /** Puts a closed storage's database back for the next `open`, or drops it when it cannot be brought back. */
  const recycle = async (td: TestDatabase): Promise<void> => {
    await resetTo(td, await pristineOf()).catch(async (err: unknown) => { await td.drop(); throw err; });
    free.push(td);
  };
  /** `reuse` is false for a database made at an old schema and upgraded: it is dropped, never handed to a case that expects a new one. */
  const track = (td: TestDatabase, storage: Storage, reuse: boolean): Storage => {
    const entry = { td, storage };
    open.push(entry);
    const tracked: Storage = {
      ...storage,
      close: async () => {
        // A second close must not put the same database on `free` twice: two cases would then share one, and a reset would end the other's connections.
        const at = open.indexOf(entry);
        if (at < 0) return;
        open.splice(at, 1);
        await storage.close().catch(async (err: unknown) => { await td.drop(); throw err; });
        await (reuse ? recycle(td) : td.drop());
      },
    };
    return Object.assign(tracked, { testDatabaseUrl: td.url });
  };
  return {
    name: 'mariadb',
    serverVar: 'PODIUM_TEST_MARIADB',
    available: () => Boolean(TEST_MARIADB),
    open: async (options) => {
      const td = free.pop() ?? (await createTestDatabase());
      return track(td, await openMariaDbStorage(target(td), 0, undefined, undefined, options), true);
    },
    openUpgraded: async (rows, reporters, sessions, messages, rights, adminReads, publicMessages, extras, chat, daily) => {
      const { storage, td } = await openUpgradedMariaDb(rows, reporters, sessions, messages, rights, adminReads, publicMessages, extras, chat, daily);
      return track(td, storage, false);
    },
    countWhere: (s, table, column, value) =>
      withConnection(urlOf(s), async (c) => Number((await c.query<{ n: bigint | number }[]>(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE \`${column}\` = ?`, [value]))[0]!.n)),
    schema: () => onFresh((td) => readSchema(td.url, td.name)),
    layouts: () => onFresh((td) => readLayouts(td.url, td.name)),
    // None: InnoDB keeps a row once, in its primary key, so no table needs another layout (DECISIONS 78).
    physical: [],
    samplesPerf: mariadbSamplesPerf,
    known: [
      // As on PostgreSQL (#1007), no typed validation layer is built. What MariaDB does with such a number (#823): a fraction sent to an
      // integer column is rounded half away from zero and stored with no error (1.5 is stored as 2, -2.5 as -3), a number of 1e21 or more
      // is refused (out of range), and an infinity is refused before it is sent (`bound()` in conn.ts). SQLite stores the fraction as it is
      // and PostgreSQL throws for all three. The report validator and the query-number check refuse them before any store is called, so this
      // is not reachable over HTTP. A NaN is not in this list: every adapter stores it as NULL.
      { id: 'non-integer number', issue: '#823', why: 'a fraction, an infinity or a number of 1e21 or more is sent to an integer column or compared with one: MariaDB rounds a fraction to the nearest whole number and refuses the others, SQLite accepts each as it is (not reachable over HTTP)', input: (x) => typeof x === 'number' && !Number.isNaN(x) && !Number.isSafeInteger(x) },
    ],
    // The check before start and the password file (#1624). MariaDB 11.4 turns TLS on by itself, so a refused TLS connection is made by a
    // stand-in whose greeting says the server has none.
    reach: () => urlReachTargets('mariadb', TEST_MARIADB!, '?ssl=true', () => createTestDatabase(), withoutTlsFlag),
    dispose: async () => {
      for (const { td, storage } of open.splice(0)) {
        await Promise.race([storage.close().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
        await td.drop();
      }
      for (const td of free.splice(0)) await td.drop();
      const made = pristine;
      pristine = null;
      if (made) await (await made.catch(() => null))?.td.drop();
    },
  };
}
