// The queries of the credential history store (#1434) on SQLite. The logic is `credentialHistoryStoreOver` in `../credentialHistoryStore.ts`; this is one statement for each of its queries, each run under the connection's lock.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { CredentialHistoryDb, DbNotice, DbReplacement } from '../credentialHistoryStore.js';

const COLS = 'id, person_id, kind, t, by_name, by_id, fingerprint_replaced, first_used_at, first_used_detail';

export function sqliteCredentialHistoryDb(db: DatabaseSync, lock: AsyncLock): CredentialHistoryDb {
  const get = <T>(sql: string, ...args: SQLInputValue[]): Promise<T | undefined> => lock.run(() => db.prepare(sql).get(...args) as unknown as T | undefined);
  const all = <T>(sql: string, ...args: SQLInputValue[]): Promise<T[]> => lock.run(() => db.prepare(sql).all(...args) as unknown as T[]);
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  return {
    insert: async (r) => void (await run(`INSERT INTO credential_replacements (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, r.id, r.person_id, r.kind, r.t, r.by_name, r.by_id, r.fingerprint_replaced, r.first_used_at, r.first_used_detail)),
    insertTold: async (replacementId, personId) => void (await run('INSERT INTO credential_replacement_told (replacement_id, person_id) VALUES (?, ?) ON CONFLICT (replacement_id, person_id) DO NOTHING', replacementId, personId)),
    newestUnmarked: (personId, kinds) =>
      get<{ id: string }>(`SELECT id FROM credential_replacements WHERE person_id = ? AND first_used_at IS NULL AND kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY t DESC, id DESC LIMIT 1`, personId, ...kinds),
    markFirstUse: (id, at, detail) => run('UPDATE credential_replacements SET first_used_at = ?, first_used_detail = ? WHERE id = ? AND first_used_at IS NULL', at, detail, id),
    page: (personId, limit, offset) => all<DbReplacement>(`SELECT ${COLS} FROM credential_replacements WHERE person_id = ? ORDER BY t DESC, id DESC LIMIT ? OFFSET ?`, personId, limit, offset),
    count: async (personId) => (await get<{ n: number }>('SELECT COUNT(*) AS n FROM credential_replacements WHERE person_id = ?', personId))?.n ?? 0,
    toldSince: (personId, since, limit) =>
      all<DbNotice>(
        `SELECT c.id, c.person_id, c.kind, c.t, c.by_name, c.by_id, c.fingerprint_replaced, c.first_used_at, c.first_used_detail, p.name AS person_name
         FROM credential_replacement_told w JOIN credential_replacements c ON c.id = w.replacement_id JOIN people p ON p.id = c.person_id
         WHERE w.person_id = ? AND c.t >= ? ORDER BY c.t DESC, c.id DESC LIMIT ?`,
        personId, since, limit,
      ),
    byFingerprint: (fingerprint) => get<DbReplacement>(`SELECT ${COLS} FROM credential_replacements WHERE fingerprint_replaced = ? ORDER BY t DESC, id DESC LIMIT 1`, fingerprint),
  };
}
