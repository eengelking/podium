// The queries of sync of the brain (#1408) on SQLite. The logic is `brainStoreOver` in `../brainStore.ts`; this is one statement for each query of `BrainSyncDb`, each run under the connection's lock.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { AsyncLock } from '../lock.js';
import type { BrainSyncDb, DbConflict, DbImportAsk, DbMergeNotice, DbMirror, DbSyncFolder, DbTrashMark, DbUpload, DbUploadItem } from '../brainSyncDb.js';

const MIRROR = 'reporter_key, harness, folder_id, memory_id, base_version, synced_at';
const UPLOAD = 'id, person_id, reporter_key, harness, folder_id, kind, created_at';
const ITEM = 'upload_id, pos, name, memory_id, hash, scan, approved, content_json, origin_json';
const CONFLICT = 'id, memory_id, reporter_key, harness, folder_id, base_version, side_version, server_version, created_at, resolved_at, resolution, resolved_version';
const SYNCFOLDER = 'reporter_key, harness, folder_id, person_id, label, files, present, seen_project_id, project_id, include_global, pinned_only, settings_at, adopt_from, seen_at, first_sync_json';
const marks = (n: number): string => Array.from({ length: n }, () => '?').join(', ');

export function sqliteBrainSyncDb(db: DatabaseSync, lock: AsyncLock): BrainSyncDb {
  const run = (sql: string, ...args: SQLInputValue[]): Promise<number> => lock.run(() => Number(db.prepare(sql).run(...args).changes));
  return {
    latestChangeId: async () => (await lock.run(() => db.prepare('SELECT id FROM brain_changes ORDER BY seq DESC LIMIT 1').get() as unknown as { id: string } | undefined))?.id,
    upsertMirrorRow: async (m) =>
      void (await run(
        `INSERT INTO brain_mirrors (${MIRROR}) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (reporter_key, harness, folder_id, memory_id) DO UPDATE SET base_version = excluded.base_version, synced_at = excluded.synced_at`,
        m.reporter_key, m.harness, m.folder_id, m.memory_id, m.base_version, m.synced_at,
      )),
    mirrorRow: (f, memoryId) => lock.run(() => db.prepare(`SELECT ${MIRROR} FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ?`).get(f.reporter_key, f.harness, f.folder_id, memoryId) as unknown as DbMirror | undefined),
    mirrorRows: (f) => lock.run(() => db.prepare(`SELECT ${MIRROR} FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? ORDER BY memory_id`).all(f.reporter_key, f.harness, f.folder_id) as unknown as DbMirror[]),
    deleteMirrorRows: (f, ids) => run(`DELETE FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id IN (${marks(ids.length)})`, f.reporter_key, f.harness, f.folder_id, ...ids),
    mirrorBaseIds: async (memoryId, notBefore) => (await lock.run(() => db.prepare('SELECT DISTINCT base_version FROM brain_mirrors WHERE memory_id = ? AND synced_at >= ? ORDER BY base_version').all(memoryId, notBefore) as unknown as { base_version: string }[])).map((r) => r.base_version),
    expiredMirrorRows: (before, limit) => lock.run(() => db.prepare(`SELECT ${MIRROR} FROM brain_mirrors WHERE synced_at < ? ORDER BY synced_at, reporter_key, harness, folder_id, memory_id LIMIT ?`).all(before, limit) as unknown as DbMirror[]),
    deleteMirrors: async (list) => {
      for (const m of list) await run('DELETE FROM brain_mirrors WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ?', m.reporter_key, m.harness, m.folder_id, m.memory_id);
    },
    trashMarkRow: (reporterKey, memoryId) => lock.run(() => db.prepare('SELECT reporter_key, memory_id, t FROM brain_trash_marks WHERE reporter_key = ? AND memory_id = ?').get(reporterKey, memoryId) as unknown as DbTrashMark | undefined),
    upsertTrashMark: async (m) => void (await run('INSERT INTO brain_trash_marks (reporter_key, memory_id, t) VALUES (?, ?, ?) ON CONFLICT (reporter_key, memory_id) DO UPDATE SET t = excluded.t', m.reporter_key, m.memory_id, m.t)),
    countTrashMarks: async (reporterKey, after) => Number((await lock.run(() => db.prepare('SELECT COUNT(*) AS n FROM brain_trash_marks WHERE reporter_key = ? AND t > ?').get(reporterKey, after) as unknown as { n: number } | undefined))?.n ?? 0),
    deleteTrashMarksBefore: (at) => run('DELETE FROM brain_trash_marks WHERE t <= ?', at),
    insertUploadRow: async (u) => void (await run(`INSERT INTO brain_sync_uploads (${UPLOAD}) VALUES (?, ?, ?, ?, ?, ?, ?)`, u.id, u.person_id, u.reporter_key, u.harness, u.folder_id, u.kind, u.created_at)),
    insertUploadItemRow: async (i) => void (await run(`INSERT INTO brain_sync_upload_items (${ITEM}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, i.upload_id, i.pos, i.name, i.memory_id, i.hash, i.scan, i.approved, i.content_json, i.origin_json)),
    uploadRow: (id) => lock.run(() => db.prepare(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE id = ?`).get(id) as unknown as DbUpload | undefined),
    uploadRowsOfPerson: (personId) => lock.run(() => db.prepare(`SELECT ${UPLOAD} FROM brain_sync_uploads WHERE person_id = ? ORDER BY created_at, id`).all(personId) as unknown as DbUpload[]),
    uploadItemRows: (uploadId) => lock.run(() => db.prepare(`SELECT ${ITEM} FROM brain_sync_upload_items WHERE upload_id = ? ORDER BY pos`).all(uploadId) as unknown as DbUploadItem[]),
    uploadItemRowsOfHash: (uploadId, hash) => lock.run(() => db.prepare(`SELECT ${ITEM} FROM brain_sync_upload_items WHERE upload_id = ? AND hash = ? ORDER BY pos`).all(uploadId, hash) as unknown as DbUploadItem[]),
    approveUploadItems: (uploadId, positions) =>run(`UPDATE brain_sync_upload_items SET approved = 1 WHERE upload_id = ? AND approved = 0 AND pos IN (${marks(positions.length)})`, uploadId, ...positions),
    deleteUploadItemRow: async (uploadId, pos) => void (await run('DELETE FROM brain_sync_upload_items WHERE upload_id = ? AND pos = ?', uploadId, pos)),
    updateUploadItemContent: async (uploadId, pos, contentJson, originJson) => void (await run(`UPDATE brain_sync_upload_items SET content_json = ?, origin_json = ? WHERE upload_id = ? AND pos = ?`, contentJson, originJson, uploadId, pos)),
    deleteUploadRow: async (id) => (await run('DELETE FROM brain_sync_uploads WHERE id = ?', id)) > 0,
    uploadIdsBefore: async (before, limit) => (await lock.run(() => db.prepare('SELECT id FROM brain_sync_uploads WHERE created_at < ? ORDER BY created_at, id LIMIT ?').all(before, limit) as unknown as { id: string }[])).map((r) => r.id),
    deleteUploadRows: async (ids) => void (await run(`DELETE FROM brain_sync_uploads WHERE id IN (${marks(ids.length)})`, ...ids)),
    deleteUploadItemsHolding: (memoryId, hashes) => run(`DELETE FROM brain_sync_upload_items WHERE memory_id = ?${hashes.length === 0 ? '' : ` OR hash IN (${marks(hashes.length)})`}`, memoryId, ...hashes),
    deleteEmptyUploads: () => run('DELETE FROM brain_sync_uploads WHERE NOT EXISTS (SELECT 1 FROM brain_sync_upload_items i WHERE i.upload_id = brain_sync_uploads.id)'),
    versionHashes: async (memoryId) => (await lock.run(() => db.prepare('SELECT DISTINCT hash FROM brain_versions WHERE memory_id = ? ORDER BY hash').all(memoryId) as unknown as { hash: string }[])).map((r) => r.hash),
    versionHashesByIds: (ids) => lock.run(() => db.prepare(`SELECT id, hash FROM brain_versions WHERE id IN (${marks(ids.length)}) ORDER BY id`).all(...ids) as unknown as { id: string; hash: string }[]),
    insertConflictRow: async (c) =>
      void (await run(`INSERT INTO brain_conflicts (${CONFLICT}) VALUES (${marks(12)})`, c.id, c.memory_id, c.reporter_key, c.harness, c.folder_id, c.base_version, c.side_version, c.server_version, c.created_at, c.resolved_at, c.resolution, c.resolved_version)),
    updateConflictRow: async (c) =>
      void (await run(
        'UPDATE brain_conflicts SET memory_id = ?, reporter_key = ?, harness = ?, folder_id = ?, base_version = ?, side_version = ?, server_version = ?, created_at = ?, resolved_at = ?, resolution = ?, resolved_version = ? WHERE id = ?',
        c.memory_id, c.reporter_key, c.harness, c.folder_id, c.base_version, c.side_version, c.server_version, c.created_at, c.resolved_at, c.resolution, c.resolved_version, c.id,
      )),
    conflictRow: (id) => lock.run(() => db.prepare(`SELECT ${CONFLICT} FROM brain_conflicts WHERE id = ?`).get(id) as unknown as DbConflict | undefined),
    conflictRowsOf: (memoryId) => lock.run(() => db.prepare(`SELECT ${CONFLICT} FROM brain_conflicts WHERE memory_id = ? ORDER BY created_at, id`).all(memoryId) as unknown as DbConflict[]),
    openConflictRow: (f, memoryId) => lock.run(() => db.prepare(`SELECT ${CONFLICT} FROM brain_conflicts WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND memory_id = ? AND resolved_at IS NULL`).get(f.reporter_key, f.harness, f.folder_id, memoryId) as unknown as DbConflict | undefined),
    openConflictRowsOfFolder: (f) => lock.run(() => db.prepare(`SELECT ${CONFLICT} FROM brain_conflicts WHERE reporter_key = ? AND harness = ? AND folder_id = ? AND resolved_at IS NULL ORDER BY memory_id`).all(f.reporter_key, f.harness, f.folder_id) as unknown as DbConflict[]),
    openConflictRowsOfOwner: (ownerId) => lock.run(() => db.prepare(`SELECT ${CONFLICT} FROM brain_conflicts WHERE resolved_at IS NULL AND memory_id IN (SELECT id FROM brain_memories WHERE owner_id = ? AND state IN ('active', 'flagged')) ORDER BY created_at, id`).all(ownerId) as unknown as DbConflict[]),
    resolvedConflictIdsBefore: async (before, limit) => (await lock.run(() => db.prepare('SELECT id FROM brain_conflicts WHERE resolved_at < ? ORDER BY COALESCE(resolved_at, 0), id LIMIT ?').all(before, limit) as unknown as { id: string }[])).map((r) => r.id),
    deleteConflictRows: async (ids) => void (await run(`DELETE FROM brain_conflicts WHERE id IN (${marks(ids.length)})`, ...ids)),
    deleteConflictsOf: (memoryId) => run('DELETE FROM brain_conflicts WHERE memory_id = ?', memoryId),
    syncFolderRow: (f) => lock.run(() => db.prepare(`SELECT ${SYNCFOLDER} FROM brain_sync_folders WHERE reporter_key = ? AND harness = ? AND folder_id = ?`).get(f.reporter_key, f.harness, f.folder_id) as unknown as DbSyncFolder | undefined),
    insertSyncFolderRow: async (r) => void (await run(`INSERT INTO brain_sync_folders (${SYNCFOLDER}) VALUES (${marks(15)})`, r.reporter_key, r.harness, r.folder_id, r.person_id, r.label, r.files, r.present, r.seen_project_id, r.project_id, r.include_global, r.pinned_only, r.settings_at, r.adopt_from, r.seen_at, r.first_sync_json)),
    updateSyncFolderRow: async (r) => void (await run(`UPDATE brain_sync_folders SET person_id = ?, label = ?, files = ?, present = ?, seen_project_id = ?, project_id = ?, include_global = ?, pinned_only = ?, settings_at = ?, adopt_from = ?, seen_at = ?, first_sync_json = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, r.person_id, r.label, r.files, r.present, r.seen_project_id, r.project_id, r.include_global, r.pinned_only, r.settings_at, r.adopt_from, r.seen_at, r.first_sync_json, r.reporter_key, r.harness, r.folder_id)),
    syncFolderRowsOfPerson: (personId) => lock.run(() => db.prepare(`SELECT ${SYNCFOLDER} FROM brain_sync_folders WHERE person_id = ? ORDER BY label, reporter_key, harness, folder_id`).all(personId) as unknown as DbSyncFolder[]),
    deleteSyncFolderRow: async (f) => void (await run(`DELETE FROM brain_sync_folders WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, f.reporter_key, f.harness, f.folder_id)),
    moveFolderRows: async (f, toFolderId) => {
      await run(`UPDATE brain_mirrors SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, toFolderId, f.reporter_key, f.harness, f.folder_id);
      await run(`UPDATE brain_conflicts SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, toFolderId, f.reporter_key, f.harness, f.folder_id);
      await run(`UPDATE brain_sync_uploads SET folder_id = ? WHERE reporter_key = ? AND harness = ? AND folder_id = ?`, toFolderId, f.reporter_key, f.harness, f.folder_id);
    },
    mergeNoticeRow: (memoryId) => lock.run(() => db.prepare(`SELECT memory_id, version_id, created_at FROM brain_merge_notices WHERE memory_id = ?`).get(memoryId) as unknown as DbMergeNotice | undefined),
    insertMergeNoticeRow: async (r) => void (await run(`INSERT INTO brain_merge_notices (memory_id, version_id, created_at) VALUES (?, ?, ?)`, r.memory_id, r.version_id, r.created_at)),
    updateMergeNoticeRow: async (r) => void (await run(`UPDATE brain_merge_notices SET version_id = ?, created_at = ? WHERE memory_id = ?`, r.version_id, r.created_at, r.memory_id)),
    deleteMergeNoticeRow: async (memoryId) => (await run(`DELETE FROM brain_merge_notices WHERE memory_id = ?`, memoryId)) > 0,
    mergeNoticeRowsOfOwner: (ownerId) => lock.run(() => db.prepare(`SELECT memory_id, version_id, created_at FROM brain_merge_notices WHERE memory_id IN (SELECT id FROM brain_memories WHERE owner_id = ? AND state IN ('active', 'flagged')) ORDER BY created_at, memory_id`).all(ownerId) as unknown as DbMergeNotice[]),
    importAskRow: (reporterKey) => lock.run(() => db.prepare(`SELECT reporter_key, person_id, asked_at FROM brain_import_asks WHERE reporter_key = ?`).get(reporterKey) as unknown as DbImportAsk | undefined),
    insertImportAskRow: async (r) => void (await run(`INSERT INTO brain_import_asks (reporter_key, person_id, asked_at) VALUES (?, ?, ?)`, r.reporter_key, r.person_id, r.asked_at)),
    updateImportAskRow: async (r) => void (await run(`UPDATE brain_import_asks SET person_id = ?, asked_at = ? WHERE reporter_key = ?`, r.person_id, r.asked_at, r.reporter_key)),
    deleteImportAskRow: async (reporterKey) => (await run(`DELETE FROM brain_import_asks WHERE reporter_key = ?`, reporterKey)) > 0,
    importAskRowsOfPerson: (personId) => lock.run(() => db.prepare(`SELECT reporter_key, person_id, asked_at FROM brain_import_asks WHERE person_id = ? ORDER BY reporter_key`).all(personId) as unknown as DbImportAsk[]),
  };
}
