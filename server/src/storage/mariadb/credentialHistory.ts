// The queries of the credential history store (#1434) on MariaDB: the same statements as SQLite's `credentialHistory.ts`, over `MariaDbConn`. The logic is `credentialHistoryStoreOver` in `../credentialHistoryStore.ts`.
import type { CredentialHistoryDb, DbNotice, DbReplacement } from '../credentialHistoryStore.js';
import type { MariaDbConn } from './conn.js';

export function mariaCredentialHistoryDb(db: MariaDbConn): CredentialHistoryDb {
  return {
    insert: async (r) => void (await db.run('INSERT INTO credential_replacements (id, person_id, kind, t, by_name, by_id, fingerprint_replaced, first_used_at, first_used_detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [r.id, r.person_id, r.kind, r.t, r.by_name, r.by_id, r.fingerprint_replaced, r.first_used_at, r.first_used_detail])),
    insertTold: async (replacementId, personId) => void (await db.run('INSERT INTO credential_replacement_told (replacement_id, person_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE replacement_id = replacement_id', [replacementId, personId])),
    newest: (personId, kinds) => db.get<{ id: string; first_used_at: number | null }>('SELECT id, first_used_at FROM credential_replacements WHERE person_id = ? AND kind IN (?, ?) ORDER BY t DESC, seq DESC LIMIT 1', [personId, kinds[0], kinds[1]]),
    markFirstUse: (id, at, detail) => db.run('UPDATE credential_replacements SET first_used_at = ?, first_used_detail = ? WHERE id = ? AND first_used_at IS NULL', [at, detail, id]),
    page: (personId, limit, offset) => db.all<DbReplacement>('SELECT id, person_id, kind, t, by_name, by_id, fingerprint_replaced, first_used_at, first_used_detail FROM credential_replacements WHERE person_id = ? ORDER BY t DESC, seq DESC LIMIT ? OFFSET ?', [personId, limit, offset]),
    count: async (personId) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM credential_replacements WHERE person_id = ?', [personId]))?.n ?? 0),
    toldSince: (personId, since, limit) => db.all<DbNotice>('SELECT c.id, c.person_id, c.kind, c.t, c.by_name, c.by_id, c.fingerprint_replaced, c.first_used_at, c.first_used_detail, p.name AS person_name FROM credential_replacement_told w JOIN credential_replacements c ON c.id = w.replacement_id JOIN people p ON p.id = c.person_id WHERE w.person_id = ? AND c.t >= ? ORDER BY c.t DESC, c.seq DESC LIMIT ?', [personId, since, limit]),
    byFingerprint: (fingerprint) => db.get<DbReplacement>('SELECT id, person_id, kind, t, by_name, by_id, fingerprint_replaced, first_used_at, first_used_detail FROM credential_replacements WHERE fingerprint_replaced = ? ORDER BY t DESC, seq DESC LIMIT 1', [fingerprint]),
  };
}
