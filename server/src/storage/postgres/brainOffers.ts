// The queries of the offers' store (#1405) on PostgreSQL: the same statements as SQLite's `brainOffers.ts`, over `PgDb`. The logic is `brainOffersStoreOver` in `../brainOfferStore.ts`.
import type { BrainOffersDb, DbOffer, DbOfferBlock } from '../brainOfferStore.js';
import type { PgDb } from './conn.js';

type Arg = string | number | null;

const OFFER = 'id, memory_id, version_id, project_id, sender_id, sender_name, recipient_id, recipient_name, content_json, state, created_at, expires_at, answered_at';
const BLOCK = 'person_id, blocked_id, blocked_name, created_at';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

export function pgBrainOffersDb(db: PgDb): BrainOffersDb {
  const run = (sql: string, params: Arg[]): Promise<number> => db.run(sql, params);
  const count = async (sql: string, params: Arg[]): Promise<number> => Number((await db.get<{ n: number }>(sql, params))?.n ?? 0);
  return {
    tx: (fn) => db.tx(fn),
    insertOffer: async (o) =>
      void (await run(`INSERT INTO brain_offers (${OFFER}) VALUES (${marks(13)})`, [o.id, o.memory_id, o.version_id, o.project_id, o.sender_id, o.sender_name, o.recipient_id, o.recipient_name, o.content_json, o.state, o.created_at, o.expires_at, o.answered_at])),
    offerRow: (id) => db.get<DbOffer>(`SELECT ${OFFER} FROM brain_offers WHERE id = ?`, [id]),
    countWaiting: (senderId, now) => count("SELECT COUNT(*) AS n FROM brain_offers WHERE sender_id = ? AND state IN ('open', 'blocked') AND expires_at > ?", [senderId, now]),
    receivedRows: (recipientId, now, limit, offset) =>
      db.all<DbOffer>(`SELECT ${OFFER} FROM brain_offers WHERE recipient_id = ? AND state = 'open' AND expires_at > ? ORDER BY created_at DESC, id LIMIT ? OFFSET ?`, [recipientId, now, limit, offset]),
    countReceived: (recipientId, now) => count("SELECT COUNT(*) AS n FROM brain_offers WHERE recipient_id = ? AND state = 'open' AND expires_at > ?", [recipientId, now]),
    sentRows: (senderId, limit, offset) => db.all<DbOffer>(`SELECT ${OFFER} FROM brain_offers WHERE sender_id = ? ORDER BY created_at DESC, id LIMIT ? OFFSET ?`, [senderId, limit, offset]),
    countSent: (senderId) => count('SELECT COUNT(*) AS n FROM brain_offers WHERE sender_id = ?', [senderId]),
    answerRow: (id, state, at) => run("UPDATE brain_offers SET state = ?, answered_at = ?, content_json = NULL WHERE id = ? AND state = 'open' AND expires_at > ?", [state, at, id, at]),
    deleteWaitingRow: (id, senderId) => run("DELETE FROM brain_offers WHERE id = ? AND sender_id = ? AND state IN ('open', 'blocked')", [id, senderId]),
    openIdsOutside: async (recipientId, projectIds) =>
      (await db.all<{ id: string }>(`SELECT id FROM brain_offers WHERE recipient_id = ? AND state = 'open'${projectIds.length > 0 ? ` AND project_id NOT IN (${marks(projectIds.length)})` : ''} ORDER BY created_at, id`, [recipientId, ...projectIds])).map((r) => r.id),
    voidOutsideRows: (recipientId, projectIds, at) =>
      run(`UPDATE brain_offers SET state = 'voided', answered_at = ?, content_json = NULL WHERE recipient_id = ? AND state = 'open'${projectIds.length > 0 ? ` AND project_id NOT IN (${marks(projectIds.length)})` : ''}`, [at, recipientId, ...projectIds]),
    declineFrom: (recipientId, senderId, at) =>
      run("UPDATE brain_offers SET state = 'declined', answered_at = ?, content_json = NULL WHERE recipient_id = ? AND sender_id = ? AND state = 'open'", [at, recipientId, senderId]),
    insertBlock: async (b) => (await run('INSERT INTO brain_offer_blocks (person_id, blocked_id, blocked_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [b.person_id, b.blocked_id, b.blocked_name, b.created_at])) > 0,
    deleteBlock: (personId, blockedId) => run('DELETE FROM brain_offer_blocks WHERE person_id = ? AND blocked_id = ?', [personId, blockedId]),
    blockRows: (personId) => db.all<DbOfferBlock>(`SELECT ${BLOCK} FROM brain_offer_blocks WHERE person_id = ? ORDER BY created_at, blocked_id`, [personId]),
    blockRow: (personId, blockedId) => db.get<DbOfferBlock>(`SELECT ${BLOCK} FROM brain_offer_blocks WHERE person_id = ? AND blocked_id = ?`, [personId, blockedId]),
    lapsedRows: (now, limit) => db.all<{ id: string; recipient_id: number; project_id: number; state: string }>("SELECT id, recipient_id, project_id, state FROM brain_offers WHERE state IN ('open', 'blocked') AND expires_at <= ? ORDER BY expires_at, id LIMIT ?", [now, limit]),
    expireRows: async (ids, at) => void (await run(`UPDATE brain_offers SET state = 'expired', answered_at = ?, content_json = NULL WHERE id IN (${marks(ids.length)})`, [at, ...ids])),
    deleteAnsweredBefore: (before) => run("DELETE FROM brain_offers WHERE state NOT IN ('open', 'blocked') AND COALESCE(answered_at, expires_at) < ?", [before]),
  };
}
