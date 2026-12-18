// The queries of the offers' store (#1405) on SQLite. The logic is `brainOffersStoreOver` in `../brainOfferStore.ts`; this is one statement for each of its queries, each run under the connection's lock, and a
// transaction that holds the lock for its callback.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { BrainOffersDb, DbOffer, DbOfferBlock } from '../brainOfferStore.js';

const OFFER = 'id, memory_id, version_id, project_id, sender_id, sender_name, recipient_id, recipient_name, content_json, state, created_at, expires_at, answered_at';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

export function sqliteBrainOffersDb(db: DatabaseSync, lock: AsyncLock): BrainOffersDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  const count = async (sql: string, ...args: SQLInputValue[]): Promise<number> => Number((await get<{ n: number }>(sql, ...args))?.n ?? 0);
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
    insertOffer: async (o) =>
      void (await run(`INSERT INTO brain_offers (${OFFER}) VALUES (${marks(13)})`, o.id, o.memory_id, o.version_id, o.project_id, o.sender_id, o.sender_name, o.recipient_id, o.recipient_name, o.content_json, o.state, o.created_at, o.expires_at, o.answered_at)),
    offerRow: (id) => get<DbOffer>(`SELECT ${OFFER} FROM brain_offers WHERE id = ?`, id),
    countWaiting: (senderId, now) => count("SELECT COUNT(*) AS n FROM brain_offers WHERE sender_id = ? AND state IN ('open', 'blocked') AND expires_at > ?", senderId, now),
    receivedRows: (recipientId, now, limit, offset) =>
      lock.run(() => db.prepare(`SELECT ${OFFER} FROM brain_offers WHERE recipient_id = ? AND state = 'open' AND expires_at > ? ORDER BY created_at DESC, id LIMIT ? OFFSET ?`).all(recipientId, now, limit, offset) as unknown as DbOffer[]),
    countReceived: (recipientId, now) => count("SELECT COUNT(*) AS n FROM brain_offers WHERE recipient_id = ? AND state = 'open' AND expires_at > ?", recipientId, now),
    sentRows: (senderId, limit, offset) => lock.run(() => db.prepare(`SELECT ${OFFER} FROM brain_offers WHERE sender_id = ? ORDER BY created_at DESC, id LIMIT ? OFFSET ?`).all(senderId, limit, offset) as unknown as DbOffer[]),
    countSent: (senderId) => count('SELECT COUNT(*) AS n FROM brain_offers WHERE sender_id = ?', senderId),
    answerRow: (id, state, at) => run("UPDATE brain_offers SET state = ?, answered_at = ?, content_json = NULL WHERE id = ? AND state = 'open' AND expires_at > ?", state, at, id, at),
    deleteWaitingRow: (id, senderId) => run("DELETE FROM brain_offers WHERE id = ? AND sender_id = ? AND state IN ('open', 'blocked')", id, senderId),
    openIdsOutside: async (recipientId, projectIds) =>
      (await lock.run(() => db.prepare(`SELECT id FROM brain_offers WHERE recipient_id = ? AND state = 'open'${projectIds.length > 0 ? ` AND project_id NOT IN (${marks(projectIds.length)})` : ''} ORDER BY created_at, id`).all(recipientId, ...projectIds) as unknown as { id: string }[])).map((r) => r.id),
    voidOutsideRows: (recipientId, projectIds, at) =>
      run(`UPDATE brain_offers SET state = 'voided', answered_at = ?, content_json = NULL WHERE recipient_id = ? AND state = 'open'${projectIds.length > 0 ? ` AND project_id NOT IN (${marks(projectIds.length)})` : ''}`, at, recipientId, ...projectIds),
    declineFrom: (recipientId, senderId, at) =>
      run("UPDATE brain_offers SET state = 'declined', answered_at = ?, content_json = NULL WHERE recipient_id = ? AND sender_id = ? AND state = 'open'", at, recipientId, senderId),
    insertBlock: async (b) => (await run('INSERT INTO brain_offer_blocks (person_id, blocked_id, blocked_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', b.person_id, b.blocked_id, b.blocked_name, b.created_at)) > 0,
    deleteBlock: (personId, blockedId) => run('DELETE FROM brain_offer_blocks WHERE person_id = ? AND blocked_id = ?', personId, blockedId),
    blockRows: (personId) => lock.run(() => db.prepare('SELECT person_id, blocked_id, blocked_name, created_at FROM brain_offer_blocks WHERE person_id = ? ORDER BY created_at, blocked_id').all(personId) as unknown as DbOfferBlock[]),
    blockRow: (personId, blockedId) => get<DbOfferBlock>('SELECT person_id, blocked_id, blocked_name, created_at FROM brain_offer_blocks WHERE person_id = ? AND blocked_id = ?', personId, blockedId),
    lapsedRows: (now, limit) => lock.run(() => db.prepare("SELECT id, recipient_id, project_id, state FROM brain_offers WHERE state IN ('open', 'blocked') AND expires_at <= ? ORDER BY expires_at, id LIMIT ?").all(now, limit) as unknown as { id: string; recipient_id: number; project_id: number; state: string }[]),
    expireRows: async (ids, at) => void (await run(`UPDATE brain_offers SET state = 'expired', answered_at = ?, content_json = NULL WHERE id IN (${marks(ids.length)})`, at, ...ids)),
    deleteAnsweredBefore: (before) => run("DELETE FROM brain_offers WHERE state NOT IN ('open', 'blocked') AND COALESCE(answered_at, expires_at) < ?", before),
  };
}
