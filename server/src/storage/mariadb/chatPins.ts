// The queries of Chat's pins and their notices (#1036) on MariaDB: the same statements as SQLite's `chatPins.ts`, over `MariaDbConn`. The logic is `chatPinStoreOver` in `../chatPinStore.ts`. It also holds the
// pieces of SQL the message stores of this adapter use to keep a pinned message from a retention sweep, to keep a message unpinned in its fresh retention period (#1515), and to take the pins of the messages they
// remove (keeping a release of each that held a memory or a request).
import type { ChatPinDb, DbPin, DbPinNotice, DbPinRelease } from '../chatPinStore.js';
import type { MariaDbConn, Param } from './conn.js';

/** The `WHERE` part that leaves a pinned message out of a sweep: `id` is the message table's key, and `chat_pins.message_id` is never null. */
export const NOT_PINNED = 'id NOT IN (SELECT message_id FROM chat_pins) AND (thread_of IS NULL OR thread_of NOT IN (SELECT message_id FROM chat_pins))';

/**
 * The `WHERE` part that picks the replies of a thread whose root is no longer in `table` (#1608), the sweep that goes with a retention delete, so no reply is left with no root. A reply that is itself pinned stays, and so
 * does one unpinned at or after the sweep's cutoff (its own fresh period, #1515); it binds the cutoff once. A reply whose root was only deleted (a tombstone) is not picked, because the root's row is still there.
 */
export const orphanWhere = (table: string): string =>
  `thread_of IS NOT NULL AND thread_of NOT IN (SELECT id FROM (SELECT id FROM ${table}) roots) AND id NOT IN (SELECT message_id FROM chat_pins) AND NOT EXISTS (SELECT 1 FROM chat_unpins WHERE unpinned_at >= ? AND message_id = id)`;

/** The statement that removes them; it binds the cutoff once. */
export const orphanReplies = (table: string): string => `DELETE FROM ${table} WHERE ${orphanWhere(table)}`;

/** The `WHERE` part of a retention sweep (#1515): not pinned, and not unpinned within the period. It binds the cutoff once, after the values of the statement's own part before it. */
export const NOT_KEPT = `${NOT_PINNED} AND NOT EXISTS (SELECT 1 FROM chat_unpins WHERE unpinned_at >= ? AND message_id IN (id, thread_of))`;

/** Removes the pins of the messages of `table` that `where` matches, before they are removed, keeping a release of each that held a memory or a request (#1515). Run with the same values as the delete it goes with. */
export async function dropPinsOf(db: MariaDbConn, table: string, where: string, args: readonly Param[]): Promise<void> {
  const of = `message_id IN (SELECT id FROM ${table} WHERE ${where})`;
  await db.run(
    `INSERT INTO chat_pin_releases (message_id, thread, memory_id, request_id, pinned_by_id, pinned_by_name)
     SELECT message_id, thread, memory_id, request_id, pinned_by_id, pinned_by_name FROM chat_pins WHERE ${of} AND (memory_id IS NOT NULL OR request_id IS NOT NULL)`,
    args,
  );
  await db.run(`DELETE FROM chat_pins WHERE ${of}`, args);
  await db.run(`DELETE FROM chat_unpins WHERE ${of}`, args);
}

/** Removes the notices of a thread that is gone, with who acknowledged them: a notice that names its person (a release, an assignment) stays. */
export async function dropNoticesOf(db: MariaDbConn, thread: string): Promise<void> {
  await db.run("DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE thread = ? AND kind = 'removed')", [thread]);
  await db.run("DELETE FROM chat_pin_notices WHERE thread = ? AND kind = 'removed'", [thread]);
}

/** Whether a message is pinned: what a delete checks last, after the author and the state. */
export async function isPinned(db: MariaDbConn, messageId: string): Promise<boolean> {
  return (await db.get('SELECT 1 AS x FROM chat_pins WHERE message_id = ?', [messageId])) !== undefined;
}

const PIN_COLS = 'message_id, thread, pinned_by_id, pinned_by_name, pinned_at, memory_id, request_id, shared';
const NOTICE_COLS = 'n.id, n.kind, n.thread, n.message_id, n.by_id, n.by_name, n.by_admin, n.person_id, n.created_at';
/** Each person with a pin, the name on their newest pin, and how many (#1515). */
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

export function mariaChatPinDb(db: MariaDbConn): ChatPinDb {
  return {
    tx: (fn) => db.tx(fn),
    pin: (messageId) => db.get<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE message_id = ?`, [messageId]),
    // `seq` is the next number in the table: the gate in `MariaDbConn.tx` lets one transaction at a time reach this insert.
    insertPin: async (r) =>
      void (await db.run(`INSERT INTO chat_pins (message_id, thread, pinned_by_id, pinned_by_name, pinned_at, memory_id, request_id, shared, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_pins))`, [
        r.message_id, r.thread, r.pinned_by_id, r.pinned_by_name, r.pinned_at, r.memory_id, r.request_id, r.shared,
      ])),
    deletePin: (messageId) => db.run('DELETE FROM chat_pins WHERE message_id = ?', [messageId]),
    pinnedOf: async (ids) =>
      ids.length === 0 ? [] : (await db.all<{ message_id: string }>(`SELECT message_id FROM chat_pins WHERE message_id IN (${marks(ids.length)}) ORDER BY message_id`, [...ids])).map((r) => r.message_id),
    newest: (thread, limit, offset) => db.all<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE thread = ? ORDER BY pinned_at DESC, seq DESC LIMIT ? OFFSET ?`, [thread, limit, offset]),
    countThread: async (thread) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chat_pins WHERE thread = ?', [thread]))?.n ?? 0),
    pinOfRequest: (requestId) => db.get<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE request_id = ? ORDER BY seq LIMIT 1`, [requestId]),
    setLink: (messageId, memoryId, requestId) => db.run('UPDATE chat_pins SET memory_id = ?, request_id = ? WHERE message_id = ?', [memoryId, requestId, messageId]),
    pinsBy: (personId, limit) => db.all<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE pinned_by_id = ? ORDER BY pinned_at, seq LIMIT ?`, [personId, limit]),
    pinnerRows: (limit) => db.all<{ pinned_by_id: number; name: string; n: number }>(`SELECT p.pinned_by_id AS pinned_by_id, COUNT(*) AS n, (SELECT q.pinned_by_name FROM chat_pins q WHERE q.pinned_by_id = p.pinned_by_id ORDER BY q.pinned_at DESC, q.seq DESC LIMIT 1) AS name FROM chat_pins p WHERE p.pinned_by_id IS NOT NULL GROUP BY p.pinned_by_id ORDER BY p.pinned_by_id IS NULL, p.pinned_by_id LIMIT ?`, [limit]),
    setPinner: (ids, id, name) => db.run(`UPDATE chat_pins SET pinned_by_id = ?, pinned_by_name = ?, shared = 0 WHERE message_id IN (${marks(ids.length)})`, [id, name, ...ids]),
    upsertUnpin: async (messageId, at) =>
      void (await db.run('INSERT INTO chat_unpins (message_id, unpinned_at) VALUES (?, ?) ON DUPLICATE KEY UPDATE unpinned_at = VALUES(unpinned_at)', [messageId, at])),
    // order-insensitive: the store reads the rows into a map by message id.
    deleteUnpinsBefore: (olderThan) => db.run('DELETE FROM chat_unpins WHERE unpinned_at < ?', [olderThan]),
    releaseRows: (limit) => db.all<DbPinRelease>('SELECT message_id, thread, memory_id, request_id, pinned_by_id, pinned_by_name FROM chat_pin_releases ORDER BY message_id LIMIT ?', [limit]),
    deleteReleases: (ids) => db.run(`DELETE FROM chat_pin_releases WHERE message_id IN (${marks(ids.length)})`, [...ids]),
    nextNoticeId: async () => Number((await db.get<{ id: number }>('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM chat_pin_notices'))?.id ?? 1),
    insertNotice: async (r) =>
      void (await db.run('INSERT INTO chat_pin_notices (id, kind, thread, message_id, by_id, by_name, by_admin, person_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        r.id, r.kind, r.thread, r.message_id, r.by_id, r.by_name, r.by_admin, r.person_id, r.created_at,
      ])),
    owed: (personId, threads, since, limit) =>
      db.all<DbPinNotice>(
        `SELECT ${NOTICE_COLS} FROM chat_pin_notices n
         WHERE n.created_at >= ? AND (n.person_id = ?${threads.length ? ` OR (n.kind = 'removed' AND n.thread IN (${marks(threads.length)}))` : ''})
         AND (n.by_id IS NULL OR n.by_id <> ?)
         AND NOT EXISTS (SELECT 1 FROM chat_pin_notice_acks a WHERE a.notice_id = n.id AND a.person_id = ?)
         ORDER BY n.created_at DESC, n.id DESC LIMIT ?`,
        [since, personId, ...threads, personId, personId, limit],
      ),
    noticeExists: async (id) => (await db.get('SELECT 1 AS x FROM chat_pin_notices WHERE id = ?', [id])) !== undefined,
    acked: async (id, personId) => (await db.get('SELECT 1 AS x FROM chat_pin_notice_acks WHERE notice_id = ? AND person_id = ?', [id, personId])) !== undefined,
    insertAck: async (id, personId, at) => void (await db.run('INSERT INTO chat_pin_notice_acks (notice_id, person_id, acknowledged_at) VALUES (?, ?, ?)', [id, personId, at])),
    deleteNoticesBefore: async (olderThan) => {
      await db.run('DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE created_at < ?)', [olderThan]);
      return db.run('DELETE FROM chat_pin_notices WHERE created_at < ?', [olderThan]);
    },
  };
}
