// The queries of sync of the brain (#1408) on PostgreSQL: the same statements as SQLite's `brainSync.ts`, over `PgDb`. The logic is `brainStoreOver` in `../brainStore.ts`.
import type { BrainSyncDb, DbConflict, DbImportAsk, DbMergeNotice, DbMirror, DbSyncFolder, DbTrashMark, DbUpload, DbUploadItem } from '../brainSyncDb.js';
import type { PgDb } from './conn.js';

const MIRROR = 'reporter_key, harness, folder_id, memory_id, base_version, synced_at';
const UPLOAD = 'id, person_id, reporter_key, harness, folder_id, kind, created_at';
const ITEM = 'upload_id, pos, name, memory_id, hash, scan, approved, content_json, origin_json';
const CONFLICT = 'id, memory_id, reporter_key, harness, folder_id, base_version, side_version, server_version, created_at, resolved_at, resolution, resolved_version';
const SYNCFOLDER = 'reporter_key, harness, folder_id, person_id, label, files, present, seen_project_id, project_id, include_global, pinned_only, settings_at, adopt_from, seen_at, first_sync_json';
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
    insertUploadItemRow: async (i) => void (await run(`INSERT INTO brain_sync_upload_items (${ITEM}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [i.upload_id, i.pos, i.name, i.memory_id, i.hash, i.scan, i.approved, i.content_json, i.origin_json])),
    uploadRow: (id) => db.get<DbUpload>(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE id = ?`, [id]),
    uploadRowsOfPerson: (personId) => db.all<DbUpload>(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE person_id = ? ORDER BY created_at, id`, [personId]),
    uploadItemRows: (uploadId) => db.all<DbUploadItem>(`SELECT ${ITEM} FROM brain_sync_upload_items WHERE upload_id = ? ORDER BY pos`, [uploadId]),
    uploadItemRowsOfHash: (uploadId, hash) => db.all<DbUploadItem>(`SELECT ${ITEM} FROM brain_sync_upload_items WHERE upload_id = ? AND hash = ? ORDER BY pos`, [uploadId, hash]),
    approveUploadItems: (uploadId, positions) =>run(`UPDATE brain_sync_upload_items SET approved = 1 WHERE upload_id = ? AND approved = 0 AND pos IN (${marks(positions.length)})`, [uploadId, ...positions]),
    deleteUploadItemRow: async (uploadId, pos) => void (await run('DELETE FROM brain_sync_upload_items WHERE upload_id = ? AND pos = ?', [uploadId, pos])),
    updateUploadItemContent: async(uploadId, pos, contentJson, originJson) => void (await run('UPDATE brain_sync_upload_items SET content_json = ?, origin_json = ? WHERE upload_id = ? AND pos = ?', [contentJson, originJson, uploadId, pos])),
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
    syncFolderRow: (f) => db.get<DbSyncFolder>(`SELECT ${SYNCFOLDER} FROM brain_sync_folders WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [f.reporter_key, f.harness, f.folder_id]),
    insertSyncFolderRow: async (r) => void (await run(`INSERT INTO brain_sync_folders (${SYNCFOLDER}) VALUES (${marks(15)})`, [r.reporter_key, r.harness, r.folder_id, r.person_id, r.label, r.files, r.present, r.seen_project_id, r.project_id, r.include_global, r.pinned_only, r.settings_at, r.adopt_from, r.seen_at, r.first_sync_json])),
    updateSyncFolderRow: async (r) => void (await run(`UPDATE brain_sync_folders SET person_id = ?, label = ?, files = ?, present = ?, seen_project_id = ?, project_id = ?, include_global = ?, pinned_only = ?, settings_at = ?, adopt_from = ?, seen_at = ?, first_sync_json = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [r.person_id, r.label, r.files, r.present, r.seen_project_id, r.project_id, r.include_global, r.pinned_only, r.settings_at, r.adopt_from, r.seen_at, r.first_sync_json, r.reporter_key, r.harness, r.folder_id])),
    syncFolderRowsOfPerson: (personId) => db.all<DbSyncFolder>(`SELECT ${SYNCFOLDER} FROM brain_sync_folders WHERE person_id = ? ORDER BY label, reporter_key, harness, folder_id`, [personId]),
    deleteSyncFolderRow: async (f) => void (await run(`DELETE FROM brain_sync_folders WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [f.reporter_key, f.harness, f.folder_id])),
    moveFolderRows: async (f, toFolderId) => {
      await run(`UPDATE brain_mirrors SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [toFolderId, f.reporter_key, f.harness, f.folder_id]);
      await run(`UPDATE brain_conflicts SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [toFolderId, f.reporter_key, f.harness, f.folder_id]);
      await run(`UPDATE brain_sync_uploads SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, [toFolderId, f.reporter_key, f.harness, f.folder_id]);
    },
    mergeNoticeRow: (memoryId) => db.get<DbMergeNotice>(`SELECT memory_id, version_id, created_at FROM brain_merge_notices WHERE memory_id = ?`, [memoryId]),
    insertMergeNoticeRow: async (r) => void (await run(`INSERT INTO brain_merge_notices (memory_id, version_id, created_at) VALUES (?, ?, ?)`, [r.memory_id, r.version_id, r.created_at])),
    updateMergeNoticeRow: async (r) => void (await run(`UPDATE brain_merge_notices SET version_id = ?, created_at = ? WHERE memory_id = ?`, [r.version_id, r.created_at, r.memory_id])),
    deleteMergeNoticeRow: async (memoryId) => (await run(`DELETE FROM brain_merge_notices WHERE memory_id = ?`, [memoryId])) > 0,
    mergeNoticeRowsOfOwner: (ownerId) => db.all<DbMergeNotice>(`SELECT memory_id, version_id, created_at FROM brain_merge_notices WHERE memory_id IN (SELECT id FROM brain_memories WHERE owner_id = ? AND state IN ('active', 'flagged')) ORDER BY created_at, memory_id`, [ownerId]),
    importAskRow: (reporterKey) => db.get<DbImportAsk>(`SELECT reporter_key, person_id, asked_at FROM brain_import_asks WHERE reporter_key = ?`, [reporterKey]),
    insertImportAskRow: async (r) => void (await run(`INSERT INTO brain_import_asks (reporter_key, person_id, asked_at) VALUES (?, ?, ?)`, [r.reporter_key, r.person_id, r.asked_at])),
    updateImportAskRow: async (r) => void (await run(`UPDATE brain_import_asks SET person_id = ?, asked_at = ? WHERE reporter_key = ?`, [r.person_id, r.asked_at, r.reporter_key])),
    deleteImportAskRow: async (reporterKey) => (await run(`DELETE FROM brain_import_asks WHERE reporter_key = ?`, [reporterKey])) > 0,
    importAskRowsOfPerson: (personId) => db.all<DbImportAsk>(`SELECT reporter_key, person_id, asked_at FROM brain_import_asks WHERE person_id = ? ORDER BY reporter_key`, [personId]),
  };
}
