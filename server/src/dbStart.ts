// Reaching the database at start (#1624, SPEC 7.2): reads PODIUM_DB and the password file once, then waits until a database on the network
// answers, before the server migrates anything or opens a port. Every line names the database by its label, never a user or a password.
import { reachStorage, storageTarget, type StorageTarget } from './storage/index.js';
import type { ReachOptions } from './storage/reach.js';
import type { Logger } from './logging/logger.js';

const seconds = (ms: number): number => Math.round(ms / 100) / 10;

/**
 * The database the server opens, once it answers. Throws when the settings are refused (a password given two ways, a password file for a
 * kind that takes none, a file that cannot be read or is empty), when the database refuses the connection for good, or when it did not
 * answer in time. The message of what it throws never holds a password; the caller logs it as the one line that says why it stops.
 */
export async function databaseAtStart(env: NodeJS.ProcessEnv, logger: Logger, opts: Omit<ReachOptions, 'log'> = {}): Promise<StorageTarget> {
  const t = storageTarget(env);
  const db = t.label;
  await reachStorage(t, {
    ...opts,
    log: {
      waiting: (reason) => logger.warn('db.waiting', `podium: waiting for the database ${db} to answer: ${reason}`, { db, reason }),
      answered: (waitedMs) => logger.info('db.answered', `podium: the database ${db} answered after ${seconds(waitedMs)} s`, { db, waitedMs }),
    },
  });
  return t;
}
