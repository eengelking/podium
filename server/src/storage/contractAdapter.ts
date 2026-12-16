// What the storage tests need from an adapter (#1008). Every adapter registers one (the `testing` loader of its kind in `index.ts`), and
// the contract, the upgrade cases and the differential test all run over the list of them, so a new adapter is added in one place and no
// adapter is the reference for another. Types only: this file names no database.
import type { LegacyAdminRead, LegacyChat, LegacyDaily, LegacyExtras, LegacyMessage, LegacyPublicMessage, LegacyReporter, LegacyRequest, LegacyRight, LegacySession } from './contractUpgrade.js';
import type { Storage, StorageOptions } from './types.js';

/** What an adapter's database holds, by name: each table with its columns, and the indexes. Names only; the types differ between databases. */
export interface SchemaNames {
  tables: Record<string, string[]>;
  indexes: string[];
}

/**
 * A defect of this adapter that another issue owns, found by the contract or the differential test (#1008). It is listed in the adapter's own folder with the
 * issue that fixes it, so the test keeps running and warns instead of failing; `PODIUM_DIFF_STRICT=1` makes it fail. It is never a way to make an adapter pass.
 */
export interface KnownDefect {
  /** Names a case (`outside call waits for the transaction`) or an input class. */
  id: string;
  issue: string;
  why: string;
  /** For an input class: true for a value that makes a call diverge. Absent for a case. */
  input?: (value: unknown) => boolean;
}

/**
 * A way one adapter lays a table out on disk that another does not, which no store call can see (DECISIONS 78). It is declared in the adapter's own folder, with the table, the option,
 * the reason, the gain as measured and the contract case that proves the data is the same, and `adapters.test.ts` reads each adapter's layouts from its database and fails for one that is
 * declared and not there or there and not declared. It never covers a table, column, index, key, constraint, default, collation, order, value or error, or durability or isolation.
 */
export interface PhysicalDifference {
  id: string;
  table: string;
  /** What is set, in the adapter's own words. */
  option: string;
  why: string;
  issue: string;
  /** What it saves, as measured. */
  gain: string;
  /** The contract case that holds the data the same: a file in `server/src/storage/` and the title of the case in it. */
  case: { file: string; title: string };
}

/**
 * A throwaway database of one adapter with the `samples` table to measure (#755), for `scripts/podium-perf-samples-index.ts`. The SQL that seeds the table, drops
 * and creates the index and reads its size is the adapter's own, so nothing outside the adapter folders writes SQL or imports a driver.
 */
export interface SamplesPerf {
  /** The value of PODIUM_DB that opens this database as a Storage. */
  podiumDb: string;
  /** Fills `samples` with `sessions` sessions of one sample a second for `seconds` seconds, the newest at second `endSec`. */
  seed(sessions: number, seconds: number, endSec: number): Promise<void>;
  dropIndex(): Promise<void>;
  createIndex(): Promise<void>;
  /** Bytes the `samples_t` index takes as the database reports them, or null when it cannot say. */
  indexBytes(): Promise<number | null>;
  rows(): Promise<number>;
  /** Closes the connection and removes the database. */
  close(): Promise<void>;
}

/**
 * The adapter's test server, for the check before start and the password file (#1624). A target is what follows the kind's `scheme://`, and
 * none of them holds a password: the cases put it in a file and give the file to PODIUM_DB_PASSWORD_FILE, as a server is given it.
 */
export interface ReachTargets {
  /** The test server's own database. */
  target: string;
  password: string;
  /** Where the test server listens, for a stand-in that comes up late in front of it. */
  server: { host: string; port: number };
  /** `target` on another host and port. */
  at(host: string, port: number): string;
  /** `target` with another user. */
  otherUser(user: string): string;
  /** `target` naming another database. */
  otherDatabase(name: string): string;
  /** A target asking for TLS from a server that refuses it: the test server, or a stand-in in front of it when it accepts TLS. `close` stops what was started. */
  tlsRefused(): Promise<{ target: string; close(): Promise<void> }>;
  /** A fresh, empty database on the test server; `drop` removes it. */
  database(): Promise<{ target: string; drop(): Promise<void> }>;
}

export interface ContractAdapter {
  /** The registry name of the kind. Failures name it. */
  name: string;
  /** The environment variable naming the server its tests run against, or null when the adapter needs none (a file or memory). */
  serverVar: string | null;
  /** True when its server is configured, so its tests can run. */
  available(): boolean;
  /** A fresh, empty storage, opened with `options` (the defaults when none are given, #1623). Its `close()` also removes whatever the adapter made for it. */
  open(options?: StorageOptions): Promise<Storage>;
  /** A storage over a database made at the oldest supported schema and holding the given rows, opened (and so migrated). Closing it removes what was made. */
  openUpgraded(rows: LegacyRequest[], reporters?: LegacyReporter[], sessions?: LegacySession[], messages?: LegacyMessage[], rights?: LegacyRight[], adminReads?: LegacyAdminRead[], publicMessages?: LegacyPublicMessage[], extras?: LegacyExtras, chat?: LegacyChat, daily?: LegacyDaily[]): Promise<Storage>;
  /**
   * How many rows of `table` hold `value` in `column`, in the database `s` (a storage this adapter opened) uses. For a case that proves a delete removed every row kept under an id (#1496), which no store call can read back.
   * `table` and `column` are names from the schema, never input.
   */
  countWhere(s: Storage, table: string, column: string, value: string | number): Promise<number>;
  /** The names of the tables, columns and indexes of a freshly opened database, both the main and the Activity one. Read from the database itself, not from the code that makes it. */
  schema(): Promise<SchemaNames>;
  /** A throwaway database with the `samples` table to measure (#755). Optional: only the measurement script asks for it. */
  samplesPerf?(): Promise<SamplesPerf>;
  /** The tables of a freshly opened database whose layout is not the database's default, read from the database itself (DECISIONS 78). */
  layouts(): Promise<string[]>;
  /** The physical differences this adapter declares. Empty when there are none. Each is read back by `layouts`. */
  physical: PhysicalDifference[];
  /** Defects of this adapter that another issue owns. Empty when there are none. */
  known: KnownDefect[];
  /** Its test server for the check before start (#1624), or null for a kind with no server to reach (a file): opening it is the check, and it takes no password. */
  reach(): ReachTargets | null;
  /** Removes anything a failed test left behind. Called once after the adapter's suites. */
  dispose(): Promise<void>;
}
