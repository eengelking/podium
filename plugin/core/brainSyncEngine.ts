// The shared sync engine of the brain with a harness's memory files (#1409, SPEC 13.5 "The steps of a sync", DECISIONS 80). `runSync` is one sync of one folder: scan the files with the harness's format, ask the server's
// plan, carry out each entry that is not held, list what waits for the person, confirm, and write the reporter's state file. It is safe to repeat, runs when a session starts or a tool asks (there is no file
// watcher), and does nothing quietly when the brain is off, the folder has no project or the server cannot be reached. A harness supplies `SyncIo` (its format, its file access, one call and its state store); the
// outcomes are `brainSyncEngineCarry.ts`, the local guards `brainSyncEngineLocal.ts`, the shapes `brainSyncEngineTypes.ts`. No Node module is imported.
import { SYNC_CALL_MAX, syncCleanRecord, syncSecretsIn, type SyncPlanAnswer, type SyncPlanEntry, type SyncPlanEntryIn, type SyncPlanFileIn, type SyncPlanRequest, type SyncUploadAnswer, type SyncConfirmAnswer } from './brainSync.ts';
import { carry } from './brainSyncEngineCarry.ts';
import { Fatal, Mismatch, newAcc, okLocal, outOfTime, Refused, send, skip, toIn, type Acc, type Ctx, type SyncIo } from './brainSyncEngineCall.ts';
import { joinPath, listManaged, putFile, readLocal } from './brainSyncEngineLocal.ts';
import { applySyncPatch, type SyncCount, type SyncFolderState, type SyncPending, type SyncSummary } from './brainSyncEngineTypes.ts';
import { UNANSWERED, UNREACHABLE } from './peerTools.ts';

export type { SyncIo } from './brainSyncEngineCall.ts';

/** How many times a sync plans again when a push finds the memory at another version. */
const ROUNDS = 3;

const COUNTS: SyncCount[] = ['written', 'pushed', 'merged', 'imported', 'converged', 'adopted', 'removed', 'trashed', 'dropped', 'conflicts', 'notUploaded', 'unreadable', 'left', 'held', 'refused'];

function emptySummary(): SyncSummary {
  return {
    ran: false, reason: null, direction: null, counts: Object.fromEntries(COUNTS.map((k) => [k, 0])) as Record<SyncCount, number>,
    conflicts: [], skipped: [], secrets: [], shrunk: [], awaiting: null, notices: [], links: [],
  };
}

/** One sync of one folder (SPEC 13.5). Takes the folder's lock, and another session that holds it is `locked`: nothing is done. Never throws for a call or a file that fails; the summary says what was done and why it stopped. */
export async function runSync(io: SyncIo): Promise<SyncSummary> {
  const sum = emptySummary();
  const release = await io.state.lock(io.folderId);
  if (!release) return { ...sum, reason: 'locked' };
  try {
    const rootReal = (await io.fs.stat(io.root)).realPath ?? io.root;
    const c: Ctx = {
      io, env: { root: io.root, rootReal, fs: io.fs, format: io.format }, sum, change: null, versions: new Map(), locals: new Map(), entryOf: new Map(), taken: new Set(), approvedShrunk: new Set(), plan: null,
    };
    let again = true;
    for (let round = 0; again && round < ROUNDS; round++) again = await oneRound(c);
    if (again) sum.reason = 'version-mismatch';
  } catch (err) {
    // A refusal of the plan itself ends the sync as a refusal of the brain does.
    if (err instanceof Fatal) sum.reason = err.reason;
    else if (err instanceof Refused) sum.reason = err.code;
    else throw err;
  } finally {
    await release();
  }
  return sum;
}

/** What the folder holds, read for the plan: each entry's file and each managed file that has no entry and was not released. */
async function scanFolder(c: Ctx, cur: SyncFolderState | null): Promise<{ request: SyncPlanRequest; tooMany: boolean }> {
  const entries = cur?.entries ?? [];
  const released = cur?.released ?? [];
  const listing = await listManaged(c.env);
  c.locals = new Map();
  c.entryOf = new Map(entries.map((e) => [e.memoryId, e]));
  c.taken = new Set([...listing.names, ...entries.map((e) => e.fileName)]);
  const planEntries: SyncPlanEntryIn[] = [];
  for (const e of entries) {
    const read = await readLocal(c.env, e.fileName, e.resources);
    c.locals.set(e.fileName, read);
    planEntries.push({ memoryId: e.memoryId, baseVersion: e.baseVersion, hash: read.state === 'ok' ? read.hash : read.state === 'missing' ? 'missing' : 'unreadable' });
  }
  const known = new Set([...entries, ...released].map((e) => e.fileName));
  const files: SyncPlanFileIn[] = [];
  for (const name of listing.names.filter((n) => !known.has(n))) {
    const read = await readLocal(c.env, name, []);
    c.locals.set(name, read);
    if (read.state !== 'ok') skip(c, name, 'unreadable');
    else {
      // The plan carries a file's name and its memory's name, which are text of the file: one that holds a secret is kept out of the plan altogether, so it leaves the machine in no request (SPEC 13.5).
      const found = [...new Set([...c.io.scan(name), ...c.io.scan(read.record.name)])];
      if (found.length === 0) files.push({ file: name, name: read.record.name, hash: read.hash });
      else c.sum.secrets.push({ file: name, patterns: found });
    }
  }
  const request: SyncPlanRequest = {
    harness: c.io.harness, folderId: c.io.folderId, lastChange: c.change ?? cur?.lastChange ?? null, includeGlobal: c.io.includeGlobal,
    folder: {
      exists: listing.exists, readable: listing.readable, managedFiles: listing.names.length,
      ...(c.io.label === undefined ? {} : { label: c.io.label }), ...(c.io.missing && c.io.missing.length > 0 ? { missing: c.io.missing } : {}),
    },
    entries: planEntries, files, released: released.map((r) => r.memoryId), ...(c.adopted === undefined ? {} : { adopted: c.adopted }),
  };
  return { request, tooMany: [planEntries, files, released].some((l) => l.length > SYNC_CALL_MAX) };
}

const fresh = (c: Ctx): Pick<SyncFolderState, 'folderId' | 'path' | 'includeGlobal'> => ({ folderId: c.io.folderId, path: c.io.root, includeGlobal: c.io.includeGlobal });

/** The plan. An approved list the server no longer has (purged after 7 days) is forgotten and the plan is asked again without it. */
async function askPlan(c: Ctx, request: SyncPlanRequest, upload: string | undefined): Promise<SyncPlanAnswer> {
  try {
    return await send<SyncPlanAnswer>(c, 'POST', '/plan', upload ? { ...request, upload } : request);
  } catch (err) {
    if (!(err instanceof Refused) || err.code !== 'not-found' || !upload) throw err;
    await c.io.state.update(c.io.folderId, (cur) => applySyncPatch(cur, { upsert: [], remove: [], release: [], lastChange: null, pending: null }, fresh(c)));
    return send<SyncPlanAnswer>(c, 'POST', '/plan', request);
  }
}

/** One round: plan, carry out, ask, confirm, remember. Returns whether a version moved meanwhile and the sync should plan again. */
async function oneRound(c: Ctx): Promise<boolean> {
  const cur = await c.io.state.read(c.io.folderId);
  const { request, tooMany } = await scanFolder(c, cur);
  if (tooMany) {
    c.sum.reason = 'too-many';
    return false;
  }
  const pending = cur?.pending ?? null;
  const plan = await askPlan(c, request, pending?.id);
  // What the person chose for the folder in the console is the folder's setting now, and is kept in the state file with it (#1411).
  if (plan.settings) c.io.includeGlobal = plan.settings.includeGlobal;
  // The person re-linked a moved folder to this one: its state is taken over first, and the sync plans again with nothing done.
  if (plan.adopt !== undefined) {
    // A server that asks for the same folder twice does not take the answer, and the sync stops. A folder with no state on this machine (the old one never synced here) has nothing to take over: it is still named, so that the server ends the re-link and the folder goes on as a first sync.
    if (c.adopted === plan.adopt) throw new Fatal('adopt');
    await c.io.state.adopt(c.io.folderId, plan.adopt);
    c.adopted = plan.adopt;
    return true;
  }
  const sentUpload = plan.upload === null || !pending ? undefined : pending.id;
  c.plan = plan;
  Object.assign(c.sum, { ran: true, direction: plan.direction, notices: plan.notices });
  if (plan.notices.includes('folder')) c.sum.reason = 'folder';
  c.approvedShrunk = pending && plan.upload && plan.upload.total > 0 && plan.upload.approved === plan.upload.total ? new Set(pending.shrunk) : new Set();
  const acc = newAcc();
  let stop: Fatal | null = null;
  try {
    for (const e of plan.entries) {
      if (outOfTime(c)) break;
      await carryOne(c, acc, e);
    }
    // Out of time: nothing more is started, not the index, the list for the person, the confirm or the state file. What was written and not confirmed is found again by the next sync, as after a call that fails.
    if (outOfTime(c)) return false;
    await finish(c, acc, cur, pending, sentUpload);
  } catch (err) {
    if (!(err instanceof Fatal)) throw err;
    stop = err;
  }
  if (stop) throw stop;
  return acc.again;
}

/** One entry of the plan. An entry the server holds waits for the person and is none of the sync's to do. A file the server refuses is skipped alone, and a push that finds another version plans the whole sync again. */
async function carryOne(c: Ctx, acc: Acc, e: SyncPlanEntry): Promise<void> {
  if (e.held) {
    const name = e.file ?? c.entryOf.get(e.memoryId ?? '')?.fileName;
    acc.held.push({ entry: e, local: name ? c.locals.get(name) : undefined });
    return;
  }
  try {
    await carry(c, acc, e);
  } catch (err) {
    if (err instanceof Mismatch) acc.again = true;
    else if (err instanceof Refused) skip(c, c.entryOf.get(e.memoryId ?? '')?.fileName ?? e.file ?? e.memoryId ?? '?', `refused:${err.code}`);
    else throw err;
  }
}

/** What the person sees of the files that wait: the held entries, the files the reporter's own guards kept back, and the files that match a secret pattern, with each file's scan result and never its text. */
function listOf(c: Ctx, acc: Acc): { lines: string[]; files: { name: string; memoryId: string | null; scan?: string; content?: unknown }[] } {
  const files: { name: string; memoryId: string | null; scan?: string; content?: unknown; line: string }[] = [];
  for (const { entry: e, local: read } of acc.held) {
    const local = okLocal(read);
    const name = local?.fileName ?? e.file ?? e.name ?? e.memoryId ?? 'file';
    const sends = local !== null && (e.outcome === 'push' || e.outcome === 'merge' || e.outcome === 'conflict' || e.outcome === 'import-needed');
    const clean = sends ? syncCleanRecord(local.record) : null;
    const found = clean ? syncSecretsIn(clean, c.io.scan) : [];
    if (found.length > 0) c.sum.secrets.push({ file: name, patterns: found });
    const item = found.length > 0 ? { scan: found.join(', ') } : clean ? { content: toIn(clean) } : {};
    files.push({ name, memoryId: e.memoryId, ...item, line: `${e.memoryId ?? '-'}|${name}|${local?.hash ?? e.version ?? e.base ?? ''}` });
  }
  for (const s of acc.shrunk) files.push({ name: s.name, memoryId: s.memoryId, content: s.content, line: `${s.memoryId ?? '-'}|${s.name}|${s.hash}` });
  for (const s of acc.secret) files.push({ name: s.name, memoryId: s.memoryId, scan: s.patterns.join(', '), line: `${s.memoryId ?? '-'}|${s.name}|secret` });
  return { lines: files.map((f) => f.line), files: files.map(({ line: _line, ...f }) => f) };
}

/** The list that waits for the person: made once for what waits, and kept while what waits is some of it (an approval of part of it leaves the rest on the same list). Returns the pending list to keep, or undefined to leave it. */
async function askPerson(c: Ctx, acc: Acc, pending: SyncPending | null): Promise<SyncPending | null | undefined> {
  const { lines, files } = listOf(c, acc);
  c.sum.counts.held = acc.held.length;
  if (acc.held.length === 0 && acc.shrunk.length === 0) return pending && c.plan!.upload === null ? null : undefined;
  if (files.length > SYNC_CALL_MAX) {
    c.sum.reason = 'too-many';
    return undefined;
  }
  const kept = new Set(pending?.key.split('\n'));
  if (pending && c.plan!.upload !== null && lines.every((l) => kept.has(l))) {
    c.sum.awaiting = { uploadId: pending.id, files: files.length };
    return undefined;
  }
  const kind = c.plan!.pause?.reasons.includes('first-sync') ? 'import' : 'pause';
  const ans = await send<SyncUploadAnswer>(c, 'POST', '/uploads', { harness: c.io.harness, folderId: c.io.folderId, kind, files });
  c.sum.awaiting = { uploadId: ans.id, files: ans.files };
  return { id: ans.id, key: lines.join('\n'), shrunk: acc.shrunk.map((s) => s.key) };
}

/** The confirm in calls of at most `SYNC_CALL_MAX` of each list, the list of an approved upload with the last. A confirm the server holds for the person (`paused`: it would trash more than a sync may) is sent again without the trashes, which wait. */
async function confirmAll(c: Ctx, acc: Acc, upload: string | undefined): Promise<{ trashed: string[]; waiting: Acc['trashed'] }> {
  const lists = { entries: acc.entries, dropped: acc.dropped, trashed: acc.trashed };
  const calls = Math.max(1, ...Object.values(lists).map((l) => Math.ceil(l.length / SYNC_CALL_MAX)));
  const out = { trashed: [] as string[], waiting: [] as Acc['trashed'] };
  for (let i = 0; i < calls; i++) {
    const slice = (l: unknown[]): unknown[] => l.slice(i * SYNC_CALL_MAX, (i + 1) * SYNC_CALL_MAX);
    const body = { harness: c.io.harness, folderId: c.io.folderId, entries: slice(acc.entries), dropped: slice(acc.dropped), trashed: slice(acc.trashed), ...(upload && i === calls - 1 ? { upload } : {}) };
    try {
      out.trashed.push(...(await send<SyncConfirmAnswer>(c, 'POST', '/confirm', body)).trashed);
    } catch (err) {
      if (!(err instanceof Fatal) || err.reason !== 'paused') throw err;
      out.waiting.push(...(body.trashed as Acc['trashed']));
      await send<SyncConfirmAnswer>(c, 'POST', '/confirm', { ...body, trashed: [] });
    }
  }
  return out;
}

/** The harness's index file, edited only where a file the reporter manages was written or removed. */
async function editIndex(c: Ctx, acc: Acc): Promise<void> {
  const index = c.io.format.index;
  if (!index || acc.index.length === 0) return;
  const path = joinPath(c.env.root, index.fileName);
  const text = await c.io.fs.read(path);
  const next = index.apply(text, acc.index);
  if (next === null || next === text) return;
  const why = await putFile(c.env, index.fileName, next, text);
  if (why) skip(c, index.fileName, why);
}

/** After the entries are carried out: the index, the list for the person, the confirm, and the state file. */
async function finish(c: Ctx, acc: Acc, cur: SyncFolderState | null, pending: SyncPending | null, sentUpload: string | undefined): Promise<void> {
  await editIndex(c, acc);
  let next = await askPerson(c, acc, pending);
  const ends = sentUpload !== undefined && acc.held.length === 0 && acc.shrunk.length === 0;
  const wanted = acc.entries.length + acc.dropped.length + acc.trashed.length > 0 || ends;
  const done = wanted ? await confirmAll(c, acc, ends ? sentUpload : undefined) : { trashed: [], waiting: [] };
  if (ends) next = null;
  if (done.waiting.length > 0 && c.sum.awaiting === null) {
    const files = done.waiting.map((t) => ({ name: t.memoryId, memoryId: t.memoryId }));
    const ans = await send<SyncUploadAnswer>(c, 'POST', '/uploads', { harness: c.io.harness, folderId: c.io.folderId, kind: 'pause', files });
    c.sum.awaiting = { uploadId: ans.id, files: ans.files };
    next = { id: ans.id, key: files.map((f) => `${f.memoryId}|${f.name}|`).join('\n'), shrunk: [] };
  }
  c.sum.counts.trashed += done.trashed.length;
  c.sum.counts.left += acc.trashed.length - done.trashed.length - done.waiting.length;
  const patch = { upsert: acc.upsert, remove: [...acc.remove, ...done.trashed], release: acc.release, lastChange: c.change, ...(next === undefined ? {} : { pending: next }) };
  await c.io.state.update(c.io.folderId, (now) => applySyncPatch(now ?? cur, patch, fresh(c)));
}

const files = (n: number): string => `${n} file${n === 1 ? '' : 's'}`;
/** Each count in plain words for the person: never the count's key. */
const WORDS: Record<SyncCount, (n: number) => string> = {
  written: (n) => `${n} written`,
  pushed: (n) => `${n} uploaded`,
  merged: (n) => `${n} merged`,
  imported: (n) => `${n} imported`,
  converged: (n) => `${n} already the same on both sides`,
  adopted: (n) => `${n} matched with a memory the brain already had`,
  removed: (n) => `${n} removed here`,
  trashed: (n) => `${n} removed in the brain`,
  dropped: (n) => `${n} no longer mirrored`,
  conflicts: (n) => `${n} in conflict`,
  notUploaded: (n) => `${n} edit${n === 1 ? '' : 's'} not uploaded (this reporter only reads)`,
  unreadable: (n) => `${files(n)} could not be read`,
  left: (n) => `${files(n)} left alone`,
  held: (n) => `${n} waiting for you in Podium`,
  refused: (n) => `${n} refused by Podium`,
};

/** What a sync that planned and then stopped says of why. */
const STOPPED: Record<string, string> = {
  unreachable: 'It stopped part way because Podium could not be reached; the next sync carries on.',
  unanswered: 'It stopped part way because Podium did not answer in time; the next sync carries on.',
  'too-many': `Part of it waits: this folder holds more than ${SYNC_CALL_MAX} files, which is more than one sync can name.`,
  'read-only': 'It stopped because this reporter is set to Read, so it cannot change the brain.',
  'version-mismatch': 'The brain changed under the sync again and again. Try again in a minute.',
  'out-of-time': 'It ran out of time and stopped; the next sync carries on.',
};

/** The words for a person or a tool answer: why nothing ran, or what the sync did and what waits for them. A caller may use its own words; the counts and reasons are in the summary. */
export function syncReport(s: SyncSummary): string {
  const why: Record<string, string> = {
    unreachable: UNREACHABLE,
    unanswered: UNANSWERED,
    locked: 'Another session on this machine is syncing this folder right now. Nothing was done.',
    'too-many': `This folder holds more than ${SYNC_CALL_MAX} files, which is more than one sync can name. Nothing was done.`,
    'brain-off': 'The brain is not syncing for this session (it is off, or set to memory mode, or sync is off for this reporter). Nothing was done.',
    'no-project': 'This folder has no project, and Include Global memories is off. Nothing was done.',
    'read-only': 'This reporter is set to Read, so it cannot change the brain. Nothing was done.',
    'version-mismatch': 'The brain changed under the sync again and again. Try again in a minute.',
    'out-of-time': 'The sync ran out of time before it began its work. Nothing was done.',
  };
  if (!s.ran || s.reason === 'folder') return why[s.reason ?? ''] ?? (s.reason === 'folder' ? 'The memory folder is missing, cannot be read or holds no memory file, so nothing was changed.' : `Podium refused the sync (${s.reason}). Nothing was done.`);
  const done = COUNTS.filter((k) => s.counts[k] > 0 && !(k === 'conflicts' || (k === 'held' && s.awaiting))).map((k) => WORDS[k](s.counts[k]));
  const lines = [done.length > 0 ? `Synced: ${done.join(', ')}.` : 'Synced: nothing to change.'];
  // A sync that planned and then stopped says why, after what it did. `folder` is a word about the folder, said above.
  if (s.reason !== null) lines.push(STOPPED[s.reason] ?? `Podium stopped the sync (${s.reason}); the next sync carries on.`);
  if (s.conflicts.length > 0) lines.push(`${s.conflicts.length} conflict${s.conflicts.length === 1 ? '' : 's'} kept for you to settle in Podium (the files are untouched).`);
  if (s.secrets.length > 0) lines.push(`Held back here and not uploaded, because it looks like a secret (the check ran on this machine, and no text of it is sent): ${s.secrets.map((x) => `${x.file} (${x.patterns.join(', ')})`).join('; ')}.`);
  if (s.shrunk.length > 0) lines.push(`Not uploaded until you confirm it in Podium, because the text shrank to under half: ${s.shrunk.join(', ')}.`);
  if (s.awaiting) lines.push(`${s.awaiting.files} file${s.awaiting.files === 1 ? ' waits' : 's wait'} for your approval in Podium; the next sync carries it out.`);
  return lines.join(' ');
}
