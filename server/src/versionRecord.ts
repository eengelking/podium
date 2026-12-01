// Which version last migrated the data (#1392, SPEC 13.9). `podiumctl backup` copies it into the backup and `restore` compares
// it with the installed one, because a server that starts on an older database migrates it and cannot tell it was restored.
import fs from 'node:fs';
import path from 'node:path';
import { serverBuild, serverNightly } from './fleet/build.js';
import { serverVersion } from './fleet/compat.js';
import type { Logger } from './logging/logger.js';

/** The file in the data folder. `bin/podiumctl` reads it under the same name. */
export const VERSION_FILE = 'server-version.json';

/**
 * Runs `open` and then records the version beside the data. `open` must open, and so migrate, every database the server
 * uses. `db` names the database without a user or a password. The old record is removed before `open` runs: an upgrade that
 * fails part way leaves no record, not the old version's.
 * A record that cannot be written is logged and the server runs on; a backup then refuses until a start writes one.
 */
export async function openWithVersionRecord<T>(dir: string, db: { kind: string; label: string }, logger: Logger, open: () => Promise<T>): Promise<T> {
  if (db.label === ':memory:') return open(); // nothing to back up, and no folder of its own
  const file = path.join(dir, VERSION_FILE);
  const temp = `${file}.${process.pid}.tmp`;
  const failed = (err: unknown) => {
    const reason = (err as Error).message;
    logger.error('version_record.failed', `podium: could not update ${file}, so podiumctl backup may refuse: ${reason}`, { dir, reason });
  };
  try {
    fs.rmSync(file, { force: true });
  } catch (err) {
    failed(err);
  }
  const opened = await open();
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(temp, `${JSON.stringify({ version: serverVersion(), build: serverBuild(), nightly: serverNightly(), database: { kind: db.kind, label: db.label } })}\n`);
    fs.renameSync(temp, file);
  } catch (err) {
    failed(err);
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // the folder itself is the problem, and that is already logged
    }
  }
  return opened;
}
