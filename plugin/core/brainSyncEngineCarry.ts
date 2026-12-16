// What a sync does with each outcome of a plan (#1409, SPEC 13.5 "The rules for one memory"): `nothing`, `write`, `delete`, `push`, `merge`, `conflict`, `drop` and `import-needed`. Each function does one outcome for one
// memory or file, adds what the confirm must say to the `Acc`, and counts what it did or left. The server decides every outcome; the reporter does the local reads and writes and merges text with `mergeRecords`.
import {
  syncCleanRecord, syncSecretsIn, syncShrinks, type SyncConflictAnswer, type SyncPlanEntry, type SyncPushAnswer, type SyncRecord, type SyncRecordIn,
} from './brainSync.ts';
import { mergeRecords } from './brainMerge.ts';
import { hashOf, freeName, removeMemory, writeMemory, type LocalMemory } from './brainSyncEngineLocal.ts';
import { bump, okLocal, outOfTime, send, skip, toIn, versionOf, type Acc, type Ctx } from './brainSyncEngineCall.ts';
import type { SyncCount, SyncEntryState } from './brainSyncEngineTypes.ts';

/** The ids the server gave a record's resources, taken over by the files that are new: a file's resource is the version's by id, or, when it has none the version knows, by name. */
async function adoptIds(local: LocalMemory, rec: SyncRecord): Promise<{ resources: { id: string; file: string }[]; hash: string }> {
  const byId = new Map(local.resources.filter((r) => r.id !== '').map((r) => [r.id, r]));
  const used = new Set<string>();
  const out: { id: string; file: string; part: LocalMemory['resources'][number]['part'] }[] = [];
  for (const v of rec.resources) {
    const mine = byId.get(v.id) ?? local.resources.find((r) => !used.has(r.fileName) && !rec.resources.some((o) => o.id === r.id) && r.part.name === v.name);
    if (!mine) continue;
    used.add(mine.fileName);
    out.push({ id: v.id, file: mine.fileName, part: mine.part });
  }
  const hash = await hashOf({ ...local.record, resources: out.map((o) => ({ id: o.id, ...o.part })) });
  return { resources: out.map((o) => ({ id: o.id, file: o.file })), hash };
}

function noteLinks(c: Ctx, memoryId: string, body: string): void {
  const names = c.io.format.links.extract(body);
  if (names.length > 0) c.sum.links.push({ memoryId, names });
}

/** A mirror entry made: the confirm names the version both sides now hold, and the state file gets the entry. */
function made(c: Ctx, acc: Acc, memoryId: string, version: string, local: LocalMemory, resources: { id: string; file: string }[], hash: string): void {
  acc.entries.push({ memoryId, version });
  acc.upsert.push({ memoryId, baseVersion: version, fileName: local.fileName, hash, resources, syncedAt: c.io.now() });
  noteLinks(c, memoryId, local.main.body);
}

/** A file's record cleaned as the server cleans it and checked by the reporter's own guards: a secret is never uploaded, and a body that shrank under half waits for the person. Null when it is not to be uploaded. */
function vet(c: Ctx, acc: Acc, file: string, memoryId: string | null, local: LocalMemory, baseBody: string | null): SyncRecordIn | null {
  const clean = syncCleanRecord(local.record);
  const found = syncSecretsIn(clean, c.io.scan);
  if (found.length > 0) {
    c.sum.secrets.push({ file, patterns: found });
    acc.secret.push({ name: file, memoryId, patterns: found });
    return null;
  }
  const key = memoryId ?? file;
  if (baseBody !== null && syncShrinks(baseBody, clean.body) && !c.approvedShrunk.has(key)) {
    c.sum.shrunk.push(file);
    acc.shrunk.push({ key, name: file, memoryId, content: toIn(clean), hash: local.hash });
    return null;
  }
  return toIn(clean);
}

/** The memory written to its file (a new file for a memory with none), and the entry made. Returns whether it was written. */
async function writeRecord(c: Ctx, acc: Acc, memoryId: string, version: string, rec: SyncRecord, count: SyncCount): Promise<boolean> {
  if (outOfTime(c)) return false;
  const entry = c.entryOf.get(memoryId);
  const fileName = entry?.fileName ?? freeName(c.io.format.fileNameFor, rec.name, c.taken);
  const read = c.locals.get(fileName);
  const out = read?.state === 'unreadable' ? ({ ok: false, why: 'unreadable' } as const) : await writeMemory(c.env, fileName, rec, okLocal(read), entry?.resources ?? [], c.taken);
  if (!out.ok) {
    skip(c, fileName, out.why);
    return false;
  }
  made(c, acc, memoryId, version, out.local, out.resources, out.local.hash);
  acc.index.push({ kind: 'set', fileName, main: out.local.main });
  bump(c, count);
  return true;
}

/** A push or an import that went through: the entry is made from the version the server holds now, which gave its new resources their ids. */
async function pushed(c: Ctx, acc: Acc, memoryId: string, version: string, local: LocalMemory): Promise<void> {
  let resources = local.resources.map((r) => ({ id: r.id, file: r.fileName }));
  let hash = local.hash;
  if (local.resources.length > 0) ({ resources, hash } = await adoptIds(local, (await versionOf(c, version)).record));
  made(c, acc, memoryId, version, local, resources, hash);
}

async function doPush(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState, local: LocalMemory): Promise<void> {
  const base = (await versionOf(c, entry.baseVersion)).record;
  const rec = vet(c, acc, local.fileName, entry.memoryId, local, base.body);
  if (!rec) return;
  // A resource the server's version does not have is new to it, whatever id the file's copy was given from an older base.
  const have = new Set((await versionOf(c, e.version!)).record.resources.map((r) => r.id));
  const record: SyncRecordIn = { ...rec, resources: rec.resources.map(({ id, ...r }) => (id !== undefined && have.has(id) ? { id, ...r } : r)) };
  const ans = await send<SyncPushAnswer>(c, 'POST', '/push', { memoryId: entry.memoryId, version: e.version, record });
  await pushed(c, acc, entry.memoryId, ans.version, local);
  bump(c, 'pushed');
}

/** The local side of a file that changed on both sides, stored by the server as a side branch; the file is not touched. With nothing to store (no entry, no base, or a pull) the conflict is only kept and shown. */
async function conflictOf(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState | undefined, rec: SyncRecordIn | null): Promise<void> {
  const base = e.base ?? entry?.baseVersion ?? null;
  const row = { memoryId: e.memoryId, file: entry?.fileName ?? e.file, name: e.name, conflictId: null as string | null, made: false };
  bump(c, 'conflicts');
  if (!rec || !entry || base === null || c.plan!.direction !== 'both') return void c.sum.conflicts.push(row);
  const ans = await send<SyncConflictAnswer>(c, 'POST', '/conflicts', { harness: c.io.harness, folderId: c.io.folderId, memoryId: entry.memoryId, base, record: rec });
  Object.assign(row, { conflictId: ans.conflictId, made: ans.made });
  c.sum.conflicts.push(row);
  // The file's new resources are known by the ids the side gave them from now on, or its hash would never be the side's. The base stays.
  const local = okLocal(c.locals.get(entry.fileName));
  if (!local) return;
  const mapped = await adoptIds(local, (await versionOf(c, ans.sideVersion)).record);
  acc.upsert.push({ ...entry, resources: mapped.resources, hash: mapped.hash, syncedAt: c.io.now() });
}

async function doMerge(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState, local: LocalMemory): Promise<void> {
  const baseId = e.base ?? entry.baseVersion;
  const base = (await versionOf(c, baseId)).record;
  const rec = vet(c, acc, local.fileName, entry.memoryId, local, base.body);
  if (!rec) return;
  const server = (await versionOf(c, e.version!)).record;
  const out = mergeRecords({ base, local: rec, server });
  if ('conflicts' in out) return conflictOf(c, acc, e, entry, rec);
  const found = syncSecretsIn(out.merged, c.io.scan);
  if (found.length > 0) {
    // The merged text holds what the server's side had: it is listed for the person as a file with a secret does, with the pattern names and never the text.
    c.sum.secrets.push({ file: local.fileName, patterns: found });
    acc.secret.push({ name: local.fileName, memoryId: entry.memoryId, patterns: found });
    return;
  }
  const ans = await send<SyncPushAnswer>(c, 'POST', '/push', { memoryId: entry.memoryId, version: e.version, mergedFrom: baseId, record: out.merged });
  // The file is written from what the server holds now. A file that cannot be written is left for the next sync, which converges on this version.
  await writeRecord(c, acc, entry.memoryId, ans.version, (await versionOf(c, ans.version)).record, 'merged');
}

async function doImport(c: Ctx, acc: Acc, local: LocalMemory): Promise<void> {
  const rec = vet(c, acc, local.fileName, null, local, null);
  if (!rec) return;
  const ans = await send<SyncPushAnswer>(c, 'POST', '/push', {
    memoryId: null,
    // A folder the person gave no project, which synced because Include Global is on, makes Global memories (of type user or feedback, which the server holds it to); a folder with a project says which folder, so that the server uses the project chosen for it (#1411).
    ...(c.io.importsAreGlobal || c.plan?.settings?.projectId === null ? { global: true } : {}),
    harness: c.io.harness,
    folderId: c.io.folderId,
    record: rec,
  });
  await pushed(c, acc, ans.memoryId, ans.version, local);
  bump(c, 'imported');
}

async function doDelete(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState | undefined): Promise<void> {
  if (!e.memoryId) return;
  if (e.on === 'server') return void acc.trashed.push({ memoryId: e.memoryId, version: entry?.baseVersion ?? e.base! });
  const fileName = entry?.fileName;
  const read = fileName === undefined ? undefined : c.locals.get(fileName);
  if (read?.state === 'unreadable') return skip(c, fileName!, 'unreadable');
  const local = okLocal(read);
  if (local) {
    if (outOfTime(c)) return;
    const why = await removeMemory(c.env, local);
    if (why) return skip(c, local.fileName, why);
    acc.index.push({ kind: 'remove', fileName: local.fileName });
  }
  acc.dropped.push(e.memoryId);
  acc.remove.add(e.memoryId);
  bump(c, 'removed');
}

/** A file or a memory the server says needs nothing but its mirror (`rebase`: the file already is the memory), or one that is only counted. */
function doNothing(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState | undefined): void {
  const fileName = entry?.fileName ?? e.file;
  const local = fileName ? okLocal(c.locals.get(fileName)) : null;
  if (e.rebase && e.memoryId && e.version && local) {
    made(c, acc, e.memoryId, e.version, local, local.resources.filter((r) => r.id !== '').map((r) => ({ id: r.id, file: r.fileName })), local.hash);
    bump(c, e.reason === 'adopt' ? 'adopted' : 'converged');
  } else if (e.reason === 'unreadable') {
    skip(c, fileName ?? e.memoryId ?? '?', 'unreadable');
  } else if (e.reason === 'not-uploaded') bump(c, 'notUploaded');
}

function doDrop(c: Ctx, acc: Acc, e: SyncPlanEntry, entry: SyncEntryState | undefined): void {
  if (!e.memoryId) return;
  acc.dropped.push(e.memoryId);
  acc.remove.add(e.memoryId);
  // A memory that left the folder's set keeps its file, which is never uploaded again unless the person imports it.
  if (e.reason === 'left-the-set' && entry) acc.release.push({ memoryId: e.memoryId, fileName: entry.fileName });
  bump(c, 'dropped');
}

/** Does what the plan says of one entry that is not held. A call the server refuses for this file alone is the caller's to skip; a version that moved plans again. */
export async function carry(c: Ctx, acc: Acc, e: SyncPlanEntry): Promise<void> {
  const entry = e.memoryId === null ? undefined : c.entryOf.get(e.memoryId);
  const fileName = entry?.fileName ?? e.file;
  const read = fileName ? c.locals.get(fileName) : undefined;
  const local = okLocal(read);
  const both = c.plan!.direction === 'both';
  // A mirror the server forgot cannot say which side changed, but the reporter knows its own base: when that is the server's version, only the file changed, which is a push.
  const outcome = e.outcome === 'conflict' && e.reason === 'unknown-mirror' && local && entry?.baseVersion === e.version ? 'push' : e.outcome;
  switch (outcome) {
    case 'nothing': return doNothing(c, acc, e, entry);
    case 'drop': return doDrop(c, acc, e, entry);
    case 'delete': return doDelete(c, acc, e, entry);
    case 'write': return void (await writeRecord(c, acc, e.memoryId!, e.version!, (await versionOf(c, e.version!)).record, 'written'));
    case 'push': return both && entry && local ? doPush(c, acc, e, entry, local) : undefined;
    case 'merge': return both && entry && local ? doMerge(c, acc, e, entry, local) : undefined;
    case 'import-needed': return both && local ? doImport(c, acc, local) : undefined;
    case 'conflict': {
      // An edit against a delete keeps both as they are and asks (no side is stored for the first).
      const keep = e.reason === 'edit-against-delete' || e.reason === 'delete-against-edit' || !local || !entry;
      return conflictOf(c, acc, e, entry, keep ? null : vet(c, acc, local.fileName, entry.memoryId, local, null));
    }
  }
}
