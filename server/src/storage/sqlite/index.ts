import type { DatabaseSync } from 'node:sqlite';
import { FleetDb, openDb } from './db.js';
import { PeopleStore } from './people.js';
import { ReporterStore } from './reporters.js';
import type { Async, AsyncPeerReporterLookup, Storage, StorageOptions, WallSettingsApi } from '../types.js';
import { reportingMsOf } from '../rows.js';
import { FeatureFlags } from './featureFlags.js';
import { WallSettings } from './wallSettings.js';
import { ModelPriceStore } from './modelPrices.js';
import { RecordingSettingsStore } from './recordingSettings.js';
import { ActivityHistorySettingsStore } from './activityHistorySettings.js';
import { TlsSettingsStore } from './tlsSettings.js';
import { PersonCertStore } from './personCerts.js';
import { AsyncLock } from '../lock.js';
import { brainAccessStoreOver } from '../brainAccessStore.js';
import { brainReviewStoreOver } from '../brainReviewStore.js';
import { brainOffersStoreOver } from '../brainOfferStore.js';
import { accessAlertStoreOver } from '../accessAlertStore.js';
import { accessNoticesOver, peopleWithAccessNotices, projectsWithAccessNotices } from '../accessNoticeCore.js';
import { sqliteAccessNoticeDb } from './accessNotices.js';
import { credentialHistoryStoreOver } from '../credentialHistoryStore.js';
import { sqliteCredentialHistoryDb } from './credentialHistory.js';
import { projectStoreOver } from '../projectStore.js';
import { brainStoreOver } from '../brainStore.js';
import { sqliteBrainDb } from './brain.js';
import { sqliteBrainSyncDb } from './brainSync.js';
import { sqliteBrainAccessDb } from './brainAccess.js';
import { sqliteBrainReviewDb } from './brainReview.js';
import { sqliteBrainOffersDb } from './brainOffers.js';
import { sqliteAccessAlertDb } from './accessAlerts.js';
import { sqliteProjectDb } from './projects.js';
import { SqliteReportQueries } from './reportQueries.js';
import { asyncLookupOver, peerStoreOver } from './peers.js';
import { chatStoreOver } from './chat.js';
import { ActivityConnection } from './activity.js';
import { activityDbPath, openActivityDb } from './activityDb.js';

const NOT_WRAPPED = new Set(['constructor', 'tx', 'close']);

/** Each method of `target` as an async one that runs the synchronous call under the connection's lock. */
function wrap<T extends object>(target: T, lock: AsyncLock): Async<T> {
  const out: Record<string, unknown> = {};
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(target))) {
    if (NOT_WRAPPED.has(name)) continue;
    const fn = (target as Record<string, unknown>)[name];
    if (typeof fn === 'function') out[name] = (...args: unknown[]) => lock.run(() => fn.apply(target, args));
  }
  return out as Async<T>;
}

/** The wall's settings. The class reports a change through its callback, which fires inside the call, so it is read back there. */
function wallSettingsOver(db: DatabaseSync, lock: AsyncLock): WallSettingsApi {
  let changed = false;
  const wall = new WallSettings(db, () => {
    changed = true;
  });
  const run = <T>(fn: () => T): Promise<[T, boolean]> =>
    lock.run(() => {
      changed = false;
      return [fn(), changed];
    });
  return {
    view: () => lock.run(() => wall.view()),
    updateDismissed: () => lock.run(() => wall.updateDismissed()),
    setNotice: async (id, on) => {
      const [known, did] = await run(() => wall.setNotice(id, on));
      return { known, changed: did };
    },
    setShowBackgroundSessions: async (on) => (await run(() => wall.setShowBackgroundSessions(on)))[1],
    setCardTitleMachine: async (on) => (await run(() => wall.setCardTitleMachine(on)))[1],
    dismissUpdate: async (version) => (await run(() => wall.dismissUpdate(version)))[1],
  };
}

/**
 * The SQLite storage, with the raw connection kept as a test-only seam: `sqliteHandle` and `activityHandle` let a test look at rows or
 * set a database up directly. A call made on them is synchronous and does not take the lock, so it can run inside another task's
 * open `tx` and see (or write) its uncommitted rows; production code goes through the async interfaces and never uses them.
 */
export interface SqliteStorage extends Storage {
  readonly sqliteHandle: DatabaseSync;
  /** The activity connection, opened on first use. For tests that look at its rows; production code reaches it through `activity`. */
  activityHandle(): DatabaseSync;
}

/**
 * Opens `file` (`:memory:` for tests) and puts the fleet, people and reporter stores on its one connection; the activity file beside it is opened by `activity`.
 * `options` are the store's own values (#1623); a bad one throws before the file is opened.
 */
export function openSqliteStorage(file: string, now: number = Date.now(), options: StorageOptions = {}): SqliteStorage {
  const reportingMs = reportingMsOf(options.reportingMs);
  const db = openDb(file);
  const lock = new AsyncLock();
  const fleet = new FleetDb(db);
  const reporters = new ReporterStore(db, now, reportingMs);
  const asyncLookup: AsyncPeerReporterLookup = asyncLookupOver(reporters.peerLookup(), lock);
  // The activity file is its own connection with its own lock, opened when the first service is built (at startup). Nothing
  // spans the two files.
  let activityConn: ActivityConnection | null = null;
  const activityOf = (): ActivityConnection => (activityConn ??= new ActivityConnection(openActivityDb(activityDbPath(file))));
  const brain = brainStoreOver({ ...sqliteBrainDb(db, lock), ...sqliteBrainSyncDb(db, lock) });
  const tx: Storage['tx'] = (fn) =>
    lock.inside() ? fn() : lock.run(async () => {
      db.exec('BEGIN');
      try {
        const out = await fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    });
  const notices = accessNoticesOver(sqliteAccessNoticeDb(db, lock));
  const projects = projectsWithAccessNotices(projectStoreOver(sqliteProjectDb(db, lock), { memoryCount: (id) => brain.projectMemoryCount(id), requestCount: (id) => brain.projectRequestCount(id), memoryStates: (id) => brain.projectMemoryStates(id) }), notices.core, tx);
  return {
    sqliteHandle: db,
    activityHandle: () => activityOf().db,
    activity: (opts) => activityOf().build(opts),
    fleet: { ...wrap(fleet, lock), ...wrap(new SqliteReportQueries(db), lock) },
    people: peopleWithAccessNotices(wrap(new PeopleStore(db), lock), notices.core, tx),
    reporters: { ...wrap(reporters, lock), peerLookup: () => asyncLookup },
    featureFlags: wrap(new FeatureFlags(db), lock),
    wallSettings: wallSettingsOver(db, lock),
    modelPrices: wrap(new ModelPriceStore(db), lock),
    recordingSettings: wrap(new RecordingSettingsStore(db), lock),
    activityHistorySettings: (authOn) => wrap(new ActivityHistorySettingsStore(db, authOn), lock),
    peers: (opts) => peerStoreOver(db, lock, opts, reportingMs),
    chat: (opts) => chatStoreOver(db, lock, opts),
    tlsSettings: wrap(new TlsSettingsStore(db), lock),
    personCerts: wrap(new PersonCertStore(db), lock),
    projects,
    accessNotices: notices.api,
    brain,
    brainAccess: brainAccessStoreOver(sqliteBrainAccessDb(db, lock), tx),
    brainReview: brainReviewStoreOver(sqliteBrainReviewDb(db, lock)),
    brainOffers: brainOffersStoreOver(sqliteBrainOffersDb(db, lock)),
    accessAlerts: accessAlertStoreOver(sqliteAccessAlertDb(db, lock)),
    credentialHistory: credentialHistoryStoreOver(sqliteCredentialHistoryDb(db, lock)),
    tx,
    close: async () => {
      // The activity file first: its chunked removals stop at their next chunk, and nothing there waits on this connection.
      await activityConn?.close();
      await lock.drain();
      db.close();
    },
  };
}
