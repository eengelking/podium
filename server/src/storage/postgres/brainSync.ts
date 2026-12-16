// The queries of sync of the brain (#1408) on PostgreSQL: the same statements as SQLite's `brainSync.ts`, over `PgDb`. The logic is `brainStoreOver` in `../brainStore.ts`.
import type { BrainSyncDb, DbConflict, DbMirror, DbTrashMark, DbUpload, DbUploadItem } from '../brainSyncDb.js';
import type { PgDb } from './conn.js';

const MIRROR = 'reporter_key, harness, folder_id, memory_id, base_version, synced_at';
const UPLOAD = 'id, person_id, reporter_key, harness, folder_id, kind, created_at';
const ITEM = 'upload_id, pos, name, memory_id, hash, scan, approved, content_json';
const CONFLICT = 'id, memory_id, reporter_key, harness, folder_id, base_version, side_version, server_version, created_at, resolved_at, resolution, resolved_version';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

type Arg = string | number | null;

export function pgBrainSyncDb(db: PgDb): BrainSyncDb {
  const run = (sql: string, params: Arg[]): Promise<number> => db.run(sql, params);
  return {
    latestChangeId: async () => (await db.get<{ id: string }>('SELECT id FROM brain_changes ORDER BY seq DESC LIMIT 1', []))?.id,
    upsertMirrorRow: async (m) =>
      void (await run(
        `INSERT INTO brain_mirrors (${MIRROR}) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (reporter_key, harness, folder_id, memory_id) DO UPDATE SET base_version = EXCLUDED.base_version, synced_at = EXCLUDED.synced_at`,
        [m.reporter_key, m.harness, m.folder_id, m.memory_id, m.base_version, m.synced_at],
      )),
    mirrorRow: (f, memoryId) => db.get<DbMirror>(`SELECT ${MIRROR} FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ?`, [f.reporter_key, f.harness, f.folder_id, memoryId]),
    mirrorRows: (f) => db.all<DbMirror>(`SELECT ${MIRROR} FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? ORDER BY memory_id`, [f.reporter_key, f.harness, f.folder_id]),
    deleteMirrorRows: (f, ids) => run(`DELETE FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id IN (${marks(ids.length)})`, [f.reporter_key, f.harness, f.folder_id, ...ids]),
    mirrorBaseIds: async (memoryId, notBefore) => (await db.all<{ base_version: string }>('SELECT DISTINCT base_version FROM brain_mirrors WHERE memory_id = ? AND synced_at >= ? ORDER BY base_version', [memoryId, notBefore])).map((r) => r.base_version),
    expiredMirrorRows: (before, limit) => db.all<DbMirror>(`SELECT ${MIRROR} FROM brain_mirrors WHERE synced_at < ? ORDER BY synced_at, reporter_key, harness, folder_id, memory_id LIMIT ?`, [before, limit]),
    deleteMirrors: async (list) => {
      for (const m of list) await run('DELETE FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ?', [m.reporter_key, m.harness, m.folder_id, m.memory_id]);
    },
    trashMarkRow: (reporterKey, memoryId) => db.get<DbTrashMark>('SELECT reporter_key, memory_id, t FROM brain_trash_marks WHERE reporter_key = ? AND memory_id = ?', [reporterKey, memoryId]),
    upsertTrashMark: async (m) => void (await run('INSERT INTO brain_trash_marks (reporter_key, memory_id, t) VALUES (?, ?, ?) ON CONFLICT (reporter_key, memory_id) DO UPDATE SET t = EXCLUDED.t', [m.reporter_key, m.memory_id, m.t])),
    countTrashMarks: async (reporterKey, after) => Number((await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM brain_trash_marks WHERE reporter_key = ? AND t > ?', [reporterKey, after]))?.n ?? 0),
    deleteTrashMarksBefore: (at) => run('DELETE FROM brain_trash_marks WHERE t <= ?', [at]),
    insertUploadRow: async (u) => void (await run(`INSERT INTO brain_sync_uploads (${UPLOAD}) VALUES (?, ?, ?, ?, ?, ?, ?)`, [u.id, u.person_id, u.reporter_key, u.harness, u.folder_id, u.kind, u.created_at])),
    insertUploadItemRow: async (i) => void (await run(`INSERT INTO brain_sync_upload_items (${ITEM}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [i.upload_id, i.pos, i.name, i.memory_id, i.hash, i.scan, i.approved, i.content_json])),
    uploadRow: (id) => db.get<DbUpload>(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE id = ?`, [id]),
    uploadRowsOfPerson: (personId) => db.all<DbUpload>(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE person_id = ? ORDER BY created_at, id`, [personId]),
    uploadItemRows: (uploadId) => db.all<DbUploadItem>(`SELECT ${ITEM} FROM brain_sync_upload_items WHERE upload_id = ? ORDER BY pos`, [uploadId]),
    approveUploadItems: (uploadId, positions) => run(`UPDATE brain_sync_upload_items SET approved = 1 WHERE upload_id = ? AND approved = 0 AND pos IN (${marks(positions.length)})`, [uploadId, ...positions]),
    deleteUploadRow: async (id) => (await run('DELETE FROM brain_sync_uploads WHERE id = ?', [id])) > 0,
    uploadIdsBefore: async (before, limit) => (await db.all<{ id: string }>('SELECT id FROM brain_sync_uploads WHERE created_at < ? ORDER BY created_at, id LIMIT ?', [before, limit])).map((r) => r.id),
    deleteUploadRows: async (ids) => void (await run(`DELETE FROM brain_sync_uploads WHERE id IN (${marks(ids.length)})`, ids)),
    deleteUploadItemsHolding: (memoryId, hashes) => run(`DELETE FROM brain_sync_upload_items WHERE memory_id = ?${hashes.length === 0 ? '' : ` OR hash IN (${marks(hashes.length)})`}`, [memoryId, ...hashes]),
    deleteEmptyUploads: () => run('DELETE FROM brain_sync_uploads WHERE NOT EXISTS (SELECT 1 FROM brain_sync_upload_items i WHERE i.upload_id = brain_sync_uploads.id)', []),
    versionHashes: async (memoryId) => (await db.all<{ hash: string }>('SELECT DISTINCT hash FROM brain_versions WHERE memory_id = ? ORDER BY hash', [memoryId])).map((r) => r.hash),
    versionHashesByIds: (ids) => db.all<{ id: string; hash: string }>(`SELECT id, hash FROM brain_versions WHERE id IN (${marks(ids.length)}) ORDER BY id`, ids),
    insertConflictRow: async (c) =>
      void (await run(`INSERT INTO brain_conflicts (${CONFLICT}) VALUES (${marks(12)})`, [c.id, c.memory_id, c.reporter_key, c.harness, c.folder_id, c.base_version, c.side_version, c.server_version, c.created_at, c.resolved_at, c.resolution, c.resolved_version])),
    updateConflictRow: async (c) =>
      void (await run(
        'UPDATE brain_conflicts SET memory_id = ?, reporter_key = ?, harness = ?, folder_id = ?, base_version = ?, side_version = ?, server_version = ?, created_at = ?, resolved_at = ?, resolution = ?, resolved_version = ? WHERE id = ?',
        [c.memory_id, c.reporter_key, c.harness, c.folder_id, c.base_version, c.side_version, c.server_version, c.created_at, c.resolved_at, c.resolution, c.resolved_version, c.id],
      )),
    conflictRow: (id) => db.get<DbConflict>(`SELECT ${CONFLICT} FROM brain_conflicts WHERE id = ?`, [id]),
    conflictRowsOf: (memoryId) => db.all<DbConflict>(`SELECT ${CONFLICT} FROM brain_conflicts WHERE memory_id = ? ORDER BY created_at, id`, [memoryId]),
    openConflictRow: (f, memoryId) => db.get<DbConflict>(`SELECT ${CONFLICT} FROM brain_conflicts WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ? AND resolved_at IS NULL`, [f.reporter_key, f.harness, f.folder_id, memoryId]),
    openConflictRowsOfFolder: (f) => db.all<DbConflict>(`SELECT ${CONFLICT} FROM brain_conflicts WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND resolved_at IS NULL ORDER BY memory_id`, [f.reporter_key, f.harness, f.folder_id]),
    openConflictRowsOfOwner: (ownerId) => db.all<DbConflict>(`SELECT ${CONFLICT} FROM brain_conflicts WHERE resolved_at IS NULL AND memory_id IN (SELECT id FROM brain_memories WHERE owner_id = ? AND state IN ('active', 'flagged')) ORDER BY created_at, id`, [ownerId]),
    resolvedConflictIdsBefore: async (before, limit) => (await db.all<{ id: string }>('SELECT id FROM brain_conflicts WHERE resolved_at < ? ORDER BY COALESCE(resolved_at, 0), id LIMIT ?', [before, limit])).map((r) => r.id),
    deleteConflictRows: async (ids) => void (await run(`DELETE FROM brain_conflicts WHERE id IN (${marks(ids.length)})`, ids)),
    deleteConflictsOf: (memoryId) => run('DELETE FROM brain_conflicts WHERE memory_id = ?', [memoryId]),
  };
}
