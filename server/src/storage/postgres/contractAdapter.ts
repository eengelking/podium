// The PostgreSQL adapter as the storage tests see it (#1008): one entry of the registry in `../index.ts`, like any other adapter.
// Each storage gets a database of its own on the server `PODIUM_TEST_PG` names, copied from one migrated template (#1620); closing the storage drops it,
// and `dispose` drops what a failed test left and the template.
import pg from 'pg';
import type { ContractAdapter, SchemaNames } from '../contractAdapter.js';
import type { Storage } from '../types.js';
import { countCalls } from '../statementCount.js';
import { PgDb } from './conn.js';
import { openPostgresStorage } from './index.js';
import { openUpgradedPostgres } from './upgradeTesting.js';
import { postgresSamplesPerf } from './samplesPerf.js';
import { TEST_PG, createTestDatabase, type TestDatabase } from './testing.js';
import { urlReachTargets } from '../contractReach.js';

// Every statement the stores send goes through `PgDb.statement` (#1309), and so does every row they get back (#1729). A script of several statements answers with a list of results.
countCalls(PgDb.prototype, ['statement'], (r: pg.QueryResult | pg.QueryResult[]) => [r].flat().reduce((n, x) => n + x.rows.length, 0));

const target = (td: TestDatabase): string => td.url.replace(/^postgres:\/\//, '');

export function postgresContractAdapter(): ContractAdapter {
  const open: { td: TestDatabase; storage: Storage }[] = [];
  /**
   * A database that `openPostgresStorage` has opened (and so migrated) and closed, made once for this adapter and dropped by `dispose` (#1620).
   * `open` copies it with `CREATE DATABASE ... TEMPLATE`, which is a copy of the files and not a second run of every migration step, and
   * then opens the copy, whose migration finds every step applied. The copy holds what a fresh open holds and nothing more: the Activity
   * tables are still built on demand. Nobody connects to it after it is made, which `TEMPLATE` needs. The name is random, so two runs or
   * two workers never share one. A failure to make it drops what was made and is not kept, so the next `open` tries again.
   */
  let template: Promise<TestDatabase> | null = null;
  const makeTemplate = async (): Promise<TestDatabase> => {
    const td = await createTestDatabase();
    await openPostgresStorage(target(td), 0).then((s) => s.close()).catch(async (err: unknown) => { await td.drop(); throw err; });
    return td;
  };
  const migrated = (): Promise<TestDatabase> => (template ??= makeTemplate().catch((err: unknown) => { template = null; throw err; }));
  /** The URL of the database a storage this adapter opened uses, which `countWhere` reads. It is a plain property, so the wrapper that notes calls passes it through. */
  const urlOf = (s: Storage): string => (s as unknown as { testDatabaseUrl: string }).testDatabaseUrl;
  const track = (td: TestDatabase, storage: Storage): Storage => {
    const entry = { td, storage };
    open.push(entry);
    const tracked: Storage = {
      ...storage,
      close: async () => {
        await storage.close();
        await td.drop();
        open.splice(open.indexOf(entry), 1);
      },
    };
    return Object.assign(tracked, { testDatabaseUrl: td.url });
  };
  /** A fresh database with every table made, the Activity ones too (they are built on demand), read through a connection by `read` and dropped. */
  const onFresh = async <T>(read: (c: pg.Client) => Promise<T>): Promise<T> => {
    const td = await createTestDatabase();
    const storage = await openPostgresStorage(target(td), 0);
    storage.activity({ history: { now: () => 0, settings: () => ({ policy: 'default' }) as never, isLive: () => true, authOn: true, agentsOf: async () => [] }, recordings: { now: () => 0, settings: () => ({}) as never, flagOn: () => false, authOn: true, isLive: () => true, loopsOf: async () => [] } });
    const c = new pg.Client({ connectionString: td.url });
    await c.connect();
    try {
      return await read(c);
    } finally {
      await c.end();
      await storage.close();
      await td.drop();
    }
  };
  return {
    name: 'postgres',
    serverVar: 'PODIUM_TEST_PG',
    available: () => Boolean(TEST_PG),
    open: async (options) => {
      const td = await createTestDatabase((await migrated()).name);
      return track(td, await openPostgresStorage(target(td), 0, undefined, undefined, options));
    },
    openUpgraded: async (rows, reporters, sessions, messages, rights, adminReads, publicMessages, extras, chat, daily) => {
      const { storage, td } = await openUpgradedPostgres(rows, reporters, sessions, messages, rights, adminReads, publicMessages, extras, chat, daily);
      return track(td, storage);
    },
    countWhere: async (s, table, column, value) => {
      const c = new pg.Client({ connectionString: urlOf(s) });
      await c.connect();
      try {
        return Number(((await c.query(`SELECT COUNT(*) AS n FROM podium."${table}" WHERE "${column}" = $1`, [value])).rows[0] as { n: string }).n);
      } finally {
        await c.end();
      }
    },
    layouts: () =>
      onFresh(async (c) => {
        // A table that is unlogged, partitioned or made with a storage option (a fill factor and the like), in either schema.
        const rows = await c.query(
          "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname IN ('podium', 'podium_activity') AND c.relkind IN ('r', 'p') AND (c.relkind = 'p' OR c.relispartition OR c.relpersistence <> 'p' OR c.reloptions IS NOT NULL) ORDER BY c.relname",
        );
        return (rows.rows as { relname: string }[]).map((r) => r.relname);
      }),
    // None: PostgreSQL keeps a key beside its row and has no layout that stores it once, so no table needs another (DECISIONS 78).
    physical: [],
    schema: () =>
      onFresh(async (c) => {
        const out: SchemaNames = { tables: {}, indexes: [] };
        const cols = await c.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema IN ('podium', 'podium_activity') ORDER BY table_name, column_name");
        for (const r of cols.rows as { table_name: string; column_name: string }[]) {
          if (r.table_name === 'schema_migrations') continue;
          (out.tables[r.table_name] ??= []).push(r.column_name);
        }
        // An index a primary key or unique constraint made for itself is the constraint's, as SQLite's autoindexes are left out on the other side.
        const idx = await c.query("SELECT indexname FROM pg_indexes WHERE schemaname IN ('podium', 'podium_activity') AND indexname NOT IN (SELECT conname FROM pg_constraint) ORDER BY indexname");
        out.indexes = (idx.rows as { indexname: string }[]).map((r) => r.indexname);
        return out;
      }),
    samplesPerf: postgresSamplesPerf,
    known: [
      // Accepted by the maintainer (#1007): no typed validation layer is built. A NaN is not in this list: both adapters store it as NULL.
      { id: 'non-integer number', issue: '#1007', why: 'a fraction, an infinity or a number of 1e21 or more is sent to an integer column or compared with one: PostgreSQL throws and SQLite accepts it (the report validator and the query-number check refuse it before any store is called, so this is not reachable over HTTP)', input: (x) => typeof x === 'number' && !Number.isNaN(x) && !Number.isSafeInteger(x) },
    ],
    // The test server has no TLS, so asking for it is refused (#1624).
    reach: () => urlReachTargets('postgres', TEST_PG!, '?sslmode=require', () => createTestDatabase()),
    dispose: async () => {
      for (const { td, storage } of open.splice(0)) {
        await Promise.race([storage.close().catch(() => undefined), new Promise((r) => setTimeout(r, 2000))]);
        await td.drop();
      }
      const made = template;
      template = null;
      if (made) await (await made.catch(() => null))?.drop();
    },
  };
}
