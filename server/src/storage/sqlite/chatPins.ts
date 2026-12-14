// The queries of Chat's pins and their notices (#1036) on SQLite. The logic is `chatPinStoreOver` in `../chatPinStore.ts`; this is one statement for each of its queries, each run under the
// connection's lock, and a transaction that holds the lock for its callback as `Storage.tx` does. It also holds the two pieces of SQL the message stores of this adapter use to keep a pinned message
// from a retention sweep and to take the pins of the messages they remove.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { ChatPinDb, DbPin, DbPinNotice } from '../chatPinStore.js';

/** The `WHERE` part that leaves a pinned message out of a sweep: `id` is the message table's key, and `chat_pins.message_id` is never null. */
export const NOT_PINNED = 'id NOT IN (SELECT message_id FROM chat_pins)';

/** Removes the pins of the messages of `table` that `where` matches, before they are removed: run with the same values as the delete it goes with. */
export function dropPinsOf(db: DatabaseSync, table: string, where: string, ...args: SQLInputValue[]): void {
  db.prepare(`DELETE FROM chat_pins WHERE message_id IN (SELECT id FROM ${table} WHERE ${where})`).run(...args);
}

/** Removes the notices of a thread that is gone, with who acknowledged them. */
export function dropNoticesOf(db: DatabaseSync, thread: string): void {
  db.prepare('DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE thread = ?)').run(thread);
  db.prepare('DELETE FROM chat_pin_notices WHERE thread = ?').run(thread);
}

/** Runs `fn` in a savepoint, so the pins and the messages they go with are removed together or not at all, inside a transaction already open or as one of its own. */
export function inSavepoint<T>(db: DatabaseSync, name: string, fn: () => T): T {
  db.exec(`SAVEPOINT ${name}`);
  try {
    const out = fn();
    db.exec(`RELEASE ${name}`);
    return out;
  } catch (err) {
    db.exec(`ROLLBACK TO ${name}`);
    db.exec(`RELEASE ${name}`);
    throw err;
  }
}

/** Whether a message is pinned: what a delete checks last, after the author and the state. */
export function isPinned(db: DatabaseSync, messageId: string): boolean {
  return db.prepare('SELECT 1 AS x FROM chat_pins WHERE message_id = ?').get(messageId) !== undefined;
}

const PIN_COLS = 'message_id, thread, pinned_by_id, pinned_by_name, pinned_at';
const NOTICE_COLS = 'n.id, n.thread, n.message_id, n.by_id, n.by_name, n.by_admin, n.person_id, n.created_at';

export function sqliteChatPinDb(db: DatabaseSync, lock: AsyncLock): ChatPinDb {
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  return {
    tx: (fn) =>
      lock.inside()
        ? fn()
        : lock.run(async () => {
            db.exec('BEGIN');
            try {
              const out = await fn();
              db.exec('COMMIT');
              return out;
            } catch (err) {
              db.exec('ROLLBACK');
              throw err;
            }
          }),
    pin: (messageId) => lock.run(() => db.prepare(`SELECT ${PIN_COLS} FROM chat_pins WHERE message_id = ?`).get(messageId) as unknown as DbPin | undefined),
    insertPin: async (r) =>
      void (await run(
        `INSERT INTO chat_pins (message_id, thread, pinned_by_id, pinned_by_name, pinned_at, seq) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_pins))`,
        r.message_id, r.thread, r.pinned_by_id, r.pinned_by_name, r.pinned_at,
      )),
    deletePin: (messageId) => run('DELETE FROM chat_pins WHERE message_id = ?', messageId),
    pinnedOf: (ids) =>
      ids.length === 0
        ? Promise.resolve([])
        : lock.run(() => (db.prepare(`SELECT message_id FROM chat_pins WHERE message_id IN (${ids.map(() => '?').join(', ')}) ORDER BY message_id`).all(...ids) as unknown as { message_id: string }[]).map((r) => r.message_id)),
    newest: (thread, limit, offset) => lock.run(() => db.prepare(`SELECT ${PIN_COLS} FROM chat_pins WHERE thread = ? ORDER BY pinned_at DESC, seq DESC LIMIT ? OFFSET ?`).all(thread, limit, offset) as unknown as DbPin[]),
    countThread: (thread) => lock.run(() => Number((db.prepare('SELECT COUNT(*) AS n FROM chat_pins WHERE thread = ?').get(thread) as { n: number }).n)),
    deleteThread: (thread) => run('DELETE FROM chat_pins WHERE thread = ?', thread),
    nextNoticeId: () => lock.run(() => Number((db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM chat_pin_notices').get() as { id: number }).id)),
    insertNotice: async (r) =>
      void (await run(
        'INSERT INTO chat_pin_notices (id, thread, message_id, by_id, by_name, by_admin, person_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        r.id, r.thread, r.message_id, r.by_id, r.by_name, r.by_admin, r.person_id, r.created_at,
      )),
    owed: (personId, threads, since, limit) =>
      lock.run(
        () =>
          db
            .prepare(
              `SELECT ${NOTICE_COLS} FROM chat_pin_notices n
               WHERE n.created_at >= ? AND (n.person_id = ?${threads.length ? ` OR n.thread IN (${threads.map(() => '?').join(', ')})` : ''})
               AND (n.by_id IS NULL OR n.by_id <> ?)
               AND NOT EXISTS (SELECT 1 FROM chat_pin_notice_acks a WHERE a.notice_id = n.id AND a.person_id = ?)
               ORDER BY n.created_at DESC, n.id DESC LIMIT ?`,
            )
            .all(since, personId, ...threads, personId, personId, limit) as unknown as DbPinNotice[],
      ),
    noticeExists: (id) => lock.run(() => db.prepare('SELECT 1 AS x FROM chat_pin_notices WHERE id = ?').get(id) !== undefined),
    acked: (id, personId) => lock.run(() => db.prepare('SELECT 1 AS x FROM chat_pin_notice_acks WHERE notice_id = ? AND person_id = ?').get(id, personId) !== undefined),
    insertAck: async (id, personId, at) => void (await run('INSERT INTO chat_pin_notice_acks (notice_id, person_id, acknowledged_at) VALUES (?, ?, ?)', id, personId, at)),
    deleteNoticesBefore: async (olderThan) => {
      await run('DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE created_at < ?)', olderThan);
      return run('DELETE FROM chat_pin_notices WHERE created_at < ?', olderThan);
    },
  };
}
