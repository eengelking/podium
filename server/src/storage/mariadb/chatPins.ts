// The queries of Chat's pins and their notices (#1036) on MariaDB: the same statements as SQLite's `chatPins.ts`, over `MariaDbConn`. The logic is `chatPinStoreOver` in `../chatPinStore.ts`. It also holds the
// two pieces of SQL the message stores of this adapter use to keep a pinned message from a retention sweep and to take the pins of the messages they remove.
import type { ChatPinDb, DbPin, DbPinNotice } from '../chatPinStore.js';
import type { MariaDbConn, Param } from './conn.js';

/** The `WHERE` part that leaves a pinned message out of a sweep: `id` is the message table's key, and `chat_pins.message_id` is never null. */
export const NOT_PINNED = 'id NOT IN (SELECT message_id FROM chat_pins)';

/** Removes the pins of the messages of `table` that `where` matches, before they are removed: run with the same values as the delete it goes with. */
export async function dropPinsOf(db: MariaDbConn, table: string, where: string, args: readonly Param[]): Promise<void> {
  await db.run(`DELETE FROM chat_pins WHERE message_id IN (SELECT id FROM ${table} WHERE ${where})`, args);
}

/** Removes the notices of a thread that is gone, with who acknowledged them. */
export async function dropNoticesOf(db: MariaDbConn, thread: string): Promise<void> {
  await db.run('DELETE FROM chat_pin_notice_acks WHERE notice_id IN (SELECT id FROM chat_pin_notices WHERE thread = ?)', [thread]);
  await db.run('DELETE FROM chat_pin_notices WHERE thread = ?', [thread]);
}

/** Whether a message is pinned: what a delete checks last, after the author and the state. */
export async function isPinned(db: MariaDbConn, messageId: string): Promise<boolean> {
  return (await db.get('SELECT 1 AS x FROM chat_pins WHERE message_id = ?', [messageId])) !== undefined;
}

const PIN_COLS = 'message_id, thread, pinned_by_id, pinned_by_name, pinned_at';
const NOTICE_COLS = 'n.id, n.thread, n.message_id, n.by_id, n.by_name, n.by_admin, n.person_id, n.created_at';

export function mariaChatPinDb(db: MariaDbConn): ChatPinDb {
  return {
    tx: (fn) => db.tx(fn),
    pin: (messageId) => db.get<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE message_id = ?`, [messageId]),
    // `seq` is the next number in the table: the gate in `MariaDbConn.tx` lets one transaction at a time reach this insert.
    insertPin: async (r) =>
      void (await db.run(`INSERT INTO chat_pins (message_id, thread, pinned_by_id, pinned_by_name, pinned_at, seq) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_pins))`, [
        r.message_id, r.thread, r.pinned_by_id, r.pinned_by_name, r.pinned_at,
      ])),
    deletePin: (messageId) => db.run('DELETE FROM chat_pins WHERE message_id = ?', [messageId]),
    pinnedOf: async (ids) =>
      ids.length === 0 ? [] : (await db.all<{ message_id: string }>(`SELECT message_id FROM chat_pins WHERE message_id IN (${ids.map(() => '?').join(', ')}) ORDER BY message_id`, [...ids])).map((r) => r.message_id),
    newest: (thread, limit, offset) => db.all<DbPin>(`SELECT ${PIN_COLS} FROM chat_pins WHERE thread = ? ORDER BY pinned_at DESC, seq DESC LIMIT ? OFFSET ?`, [thread, limit, offset]),
    countThread: async (thread) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM chat_pins WHERE thread = ?', [thread]))?.n ?? 0),
    deleteThread: (thread) => db.run('DELETE FROM chat_pins WHERE thread = ?', [thread]),
    nextNoticeId: async () => Number((await db.get<{ id: number }>('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM chat_pin_notices'))?.id ?? 1),
    insertNotice: async (r) =>
      void (await db.run('INSERT INTO chat_pin_notices (id, thread, message_id, by_id, by_name, by_admin, person_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        r.id, r.thread, r.message_id, r.by_id, r.by_name, r.by_admin, r.person_id, r.created_at,
      ])),
    owed: (personId, threads, since, limit) =>
      db.all<DbPinNotice>(
        `SELECT ${NOTICE_COLS} FROM chat_pin_notices n
         WHERE n.created_at >= ? AND (n.person_id = ?${threads.length ? ` OR n.thread IN (${threads.map(() => '?').join(', ')})` : ''})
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
