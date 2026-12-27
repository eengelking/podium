// The PostgreSQL storage (#822): the stores of `types.ts` over the `pg` driver. The main schema (`podium`) holds the fleet, people, reporters
// and settings; the Activity history and the recordings live in their own schema (`podium_activity`) on their own pool, as the SQLite
// adapter keeps them in their own file. Only this folder knows PostgreSQL; the registry loads this module when a `postgres://` target is chosen.
import type { Storage, StorageOptions } from '../types.js';
import { reportingMsOf } from '../rows.js';
import { PgDb } from './conn.js';
import { ACTIVITY_SCHEMA, ACTIVITY_STEPS, MAIN_SCHEMA, MAIN_STEPS, migrate } from './schema.js';
import { acquireSingleProcessLock, exitOnLockLost, type LockOptions } from './singleProcess.js';
import { PgActivityConnection } from './activity.js';
import { pgFleet } from './fleet.js';
import { pgPeople } from './people.js';
import { pgReporters } from './reporters.js';
import { pgPeers } from './peers.js';
import { pgChat } from './chat.js';
import { pgFeatureFlags } from './featureFlags.js';
import { pgWallSettings } from './wallSettings.js';
import { pgModelPrices } from './modelPrices.js';
import { pgRecordingSettings } from './recordingSettings.js';
import { pgActivityHistorySettings } from './activityHistorySettings.js';
import { pgTlsSettings } from './tlsSettings.js';
import { pgPersonCerts } from './personCerts.js';
import { brainAccessStoreOver } from '../brainAccessStore.js';
import { brainReviewStoreOver } from '../brainReviewStore.js';
import { brainOffersStoreOver } from '../brainOfferStore.js';
import { accessAlertStoreOver } from '../accessAlertStore.js';
import { accessNoticesOver, peopleWithAccessNotices, projectsWithAccessNotices } from '../accessNoticeCore.js';
import { pgAccessNoticeDb } from './accessNotices.js';
import { credentialHistoryStoreOver } from '../credentialHistoryStore.js';
import { pgCredentialHistoryDb } from './credentialHistory.js';
import { projectStoreOver } from '../projectStore.js';
import { brainStoreOver } from '../brainStore.js';
import { pgBrainDb } from './brain.js';
import { pgBrainSyncDb } from './brainSync.js';
import { pgBrainAccessDb } from './brainAccess.js';
import { pgBrainReviewDb } from './brainReview.js';
import { pgBrainOffersDb } from './brainOffers.js';
import { pgAccessAlertDb } from './accessAlerts.js';
import { pgProjectDb } from './projects.js';

const MAIN_POOL = 10;
const ACTIVITY_POOL = 4;

/**
 * Opens the database `target` names (what follows `postgres://`), takes the single-process lock and brings both schemas up to date.
 * If the lock is lost later (its connection dropped and could not be taken again, or another server took it) every call rejects and
 * `onLockLost` is called once; the default stops the process through its normal shutdown. `lockOptions` tunes the retries. `options` are the
 * store's own values (#1623); a bad one throws before any connection is made.
 */
export async function openPostgresStorage(target: string, now: number = Date.now(), onLockLost: (err: Error) => void = exitOnLockLost, lockOptions: Omit<LockOptions, 'onLost'> = {}, options: StorageOptions = {}): Promise<Storage> {
  const reportingMs = reportingMsOf(options.reportingMs);
  const url = `postgres://${target}`;
  const dbs: PgDb[] = [];
  const lock = await acquireSingleProcessLock(url, {
    ...lockOptions,
    onLost: (err) => {
      for (const d of dbs) d.fail(err);
      onLockLost(err);
    },
  });
  const main = new PgDb({ connectionString: url, schema: MAIN_SCHEMA, max: MAIN_POOL, name: 'main' });
  const activityDb = new PgDb({ connectionString: url, schema: ACTIVITY_SCHEMA, max: ACTIVITY_POOL, name: 'activity' });
  dbs.push(main, activityDb);
  try {
    await migrate(main, MAIN_SCHEMA, MAIN_STEPS);
    await migrate(activityDb, ACTIVITY_SCHEMA, ACTIVITY_STEPS);
  } catch (err) {
    await main.close().catch(() => undefined);
    await activityDb.close().catch(() => undefined);
    await lock.release();
    throw err;
  }
  // The activity services are built when the first is asked for (at startup), over the pool opened above.
  let connection: PgActivityConnection | null = null;
  const activityOf = (): PgActivityConnection => (connection ??= new PgActivityConnection(activityDb));
  let closed = false;
  const brain = brainStoreOver({ ...pgBrainDb(main), ...pgBrainSyncDb(main) });
  const tx: Storage['tx'] = (fn) => main.tx(fn);
  const notices = accessNoticesOver(pgAccessNoticeDb(main));
  const projects = projectsWithAccessNotices(projectStoreOver(pgProjectDb(main), { memoryCount: (id) => brain.projectMemoryCount(id), requestCount: (id) => brain.projectRequestCount(id), memoryStates: (id) => brain.projectMemoryStates(id) }), notices.core, tx);
  return {
    activity: (opts) => activityOf().build(opts),
    fleet: pgFleet(main),
    people: peopleWithAccessNotices(pgPeople(main), notices.core, tx),
    reporters: pgReporters(main, now, reportingMs),
    featureFlags: pgFeatureFlags(main),
    wallSettings: pgWallSettings(main),
    modelPrices: pgModelPrices(main),
    recordingSettings: pgRecordingSettings(main),
    activityHistorySettings: (authOn) => pgActivityHistorySettings(main, authOn),
    peers: (opts) => pgPeers(main, opts, reportingMs),
    chat: (opts) => pgChat(main, opts),
    tlsSettings: pgTlsSettings(main),
    personCerts: pgPersonCerts(main),
    projects,
    accessNotices: notices.api,
    brain,
    brainAccess: brainAccessStoreOver(pgBrainAccessDb(main), tx),
    brainReview: brainReviewStoreOver(pgBrainReviewDb(main)),
    brainOffers: brainOffersStoreOver(pgBrainOffersDb(main)),
    accessAlerts: accessAlertStoreOver(pgAccessAlertDb(main)),
    credentialHistory: credentialHistoryStoreOver(pgCredentialHistoryDb(main)),
    tx,
    close: async () => {
      if (closed) return;
      closed = true;
      // The activity side first: its chunked removals stop at their next chunk, and nothing there waits on the main pool.
      if (connection) await connection.close();
      else await activityDb.close();
      await main.close();
      await lock.release();
    },
  };
}
