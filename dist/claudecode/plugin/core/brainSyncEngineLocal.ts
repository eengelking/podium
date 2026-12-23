// The local side of a sync (#1409, SPEC 13.5 "The format of a local file"): reading a memory's files into the record the brain hashes, and writing or removing them with the guards of the spec. A write refuses to go
// through a symbolic link or to a real path outside the memory folder, keeps the permission bits, leaves a file that changed since it was read for the next sync, and is read back and compared by hash. Nothing here
// talks to the brain, and every file access goes through the harness's `SyncFs`.
import { syncCleanRecord, syncNormalizedName, syncRecordHash, type SyncRecord } from './brainSync.ts';
import type { MemoryFormat, SyncFs, SyncMain, SyncResourcePart } from './brainSyncEngineTypes.ts';

/** Orders by UTF-16 code unit, so a list reads the same on every machine and locale. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What the local checks need: the memory folder, where it really is, and the harness's file access and format. */
export interface LocalEnv {
  root: string;
  rootReal: string;
  fs: SyncFs;
  format: MemoryFormat;
}

/** A resource file as it was read. `id` is the brain's id from the state file, and '' for a file that is new. */
interface LocalResource {
  id: string;
  fileName: string;
  text: string;
  part: SyncResourcePart;
}

/** A memory's files as they were read, with the text of each (to tell that one changed since) and the record they make. */
export interface LocalMemory {
  fileName: string;
  text: string;
  main: SyncMain;
  keep: unknown;
  resources: LocalResource[];
  record: SyncRecord;
  hash: string;
}

export type LocalRead = ({ state: 'ok' } & LocalMemory) | { state: 'unreadable' } | { state: 'missing' };

/** Why a file was not written or removed. */
export type LocalFail = 'link' | 'outside' | 'changed' | 'failed' | 'mismatch';

export const joinPath = (root: string, name: string): string => `${root.endsWith('/') ? root : `${root}/`}${name}`;

const dirOf = (name: string): string => name.slice(0, name.lastIndexOf('/') + 1);

const inside = (real: string, rootReal: string): boolean => real === rootReal || real.startsWith(rootReal.endsWith('/') ? rootReal : `${rootReal}/`);

/** The hash of a record as the server would store it (SPEC 13.5): cleaned first, then hashed. */
export const hashOf = (r: SyncRecord): Promise<string> => syncRecordHash(syncCleanRecord(r));

function recordOf(main: SyncMain, resources: LocalResource[]): SyncRecord {
  return { ...main, resources: resources.map((r) => ({ id: r.id, ...r.part })) };
}

/** The managed files of the folder, or null when it cannot be listed. */
export async function listManaged(env: LocalEnv): Promise<{ exists: boolean; readable: boolean; names: string[] }> {
  const exists = (await env.fs.stat(env.root)).kind === 'dir';
  const names = exists ? await env.fs.list(env.root) : null;
  return { exists, readable: names !== null, names: (names ?? []).filter((n) => env.format.isManaged(n)).sort(byCodeUnit) };
}

/** Reads a memory's main file and its resource files (the ones `known` maps to ids, in order, and then any new file in its resource folder). One file the format cannot read makes the whole memory unreadable. */
export async function readLocal(env: LocalEnv, fileName: string, known: { id: string; file: string }[]): Promise<LocalRead> {
  const text = await env.fs.read(joinPath(env.root, fileName));
  if (text === null) return (await env.fs.stat(joinPath(env.root, fileName))).kind === 'none' ? { state: 'missing' } : { state: 'unreadable' };
  const parsed = env.format.parse(fileName, text);
  if (!parsed.ok) return { state: 'unreadable' };
  const resources: LocalResource[] = [];
  const have = new Set<string>();
  for (const k of known) {
    const t = await env.fs.read(joinPath(env.root, k.file));
    if (t === null) continue;
    const part = env.format.resources.parse(k.file, t);
    if (!part) return { state: 'unreadable' };
    have.add(k.file);
    resources.push({ id: k.id, fileName: k.file, text: t, part });
  }
  const dir = env.format.resources.dir(fileName);
  // A hidden name is never a resource: a temporary file a write left behind (`.<name>.<id>.sync-tmp`) or the host's own (`.DS_Store`) would otherwise be uploaded as one, or make the whole memory unreadable.
  for (const n of ((await env.fs.list(joinPath(env.root, dir))) ?? []).filter((x) => !x.startsWith('.')).sort(byCodeUnit)) {
    const file = `${dir}/${n}`;
    if (have.has(file)) continue;
    const t = await env.fs.read(joinPath(env.root, file));
    const part = t === null ? null : env.format.resources.parse(file, t);
    if (t === null || !part) return { state: 'unreadable' };
    resources.push({ id: '', fileName: file, text: t, part });
  }
  const record = recordOf(parsed.main, resources);
  return { state: 'ok', fileName, text, main: parsed.main, keep: parsed.keep, resources, record, hash: await hashOf(record) };
}

/** Whether a file may be written or removed: not through a link, and not to a real path outside the memory folder. A name that climbs out of the folder is outside. */
async function guard(env: LocalEnv, name: string): Promise<'link' | 'outside' | null> {
  if (name.startsWith('/') || name.split('/').includes('..')) return 'outside';
  const st = await env.fs.stat(joinPath(env.root, name));
  if (st.kind === 'none') {
    const parent = dirOf(name);
    const p = parent === '' ? await env.fs.stat(env.root) : await env.fs.stat(joinPath(env.root, parent.slice(0, -1)));
    if (p.kind === 'none') return null;
    if (p.isLink) return 'link';
    return p.realPath !== null && !inside(p.realPath, env.rootReal) ? 'outside' : null;
  }
  if (st.isLink) return 'link';
  return st.realPath !== null && !inside(st.realPath, env.rootReal) ? 'outside' : null;
}

/** Whether a file may be written: the guard, and the text it has now is the one read earlier (`before`, null for a file that was not there). A file that is another text now changed since it was read. */
async function precheck(env: LocalEnv, name: string, before: string | null): Promise<LocalFail | null> {
  return (await guard(env, name)) ?? ((await env.fs.read(joinPath(env.root, name))) === before ? null : 'changed');
}

/** Writes one file whole, keeping its permission bits. */
export async function putFile(env: LocalEnv, name: string, text: string, before: string | null): Promise<LocalFail | null> {
  const bad = await precheck(env, name, before);
  if (bad) return bad;
  const path = joinPath(env.root, name);
  try {
    await env.fs.writeReplace(path, text, (await env.fs.stat(path)).mode);
    return null;
  } catch {
    return 'failed';
  }
}

/** Removes one file that is as it was read. A file that is not there is already gone. */
async function dropFile(env: LocalEnv, name: string, before: string): Promise<LocalFail | null> {
  const bad = await guard(env, name);
  if (bad) return bad;
  const path = joinPath(env.root, name);
  const now = await env.fs.read(path);
  if (now === null) return null;
  if (now !== before) return 'changed';
  try {
    await env.fs.remove(path);
    return null;
  } catch {
    return 'failed';
  }
}

/** A name for a new file that no file and no entry has (`taken` holds whole names, `prefix` is the folder the new name is in): the format's name for the normalized name, then with `-2`, `-3`... It is added to `taken`. */
export function freeName(make: (normalized: string) => string, name: string, taken: Set<string>, prefix = ''): string {
  const base = syncNormalizedName(name) || 'memory';
  let out = make(base);
  for (let i = 2; taken.has(prefix + out); i++) out = make(`${base}-${i}`);
  taken.add(prefix + out);
  return out;
}

/**
 * Writes a record as files: the resources, then the main file, then removes the resource files the record no longer has. `prev` is the memory as it was read (null for a new one), and every file that exists is
 * checked against it. Reads the files back and compares the hash with the record's. `taken` is every file name in use, which grows with each name given here.
 */
export async function writeMemory(env: LocalEnv, fileName: string, record: SyncRecord, prev: LocalMemory | null, known: { id: string; file: string }[], taken: Set<string>): Promise<{ ok: true; local: LocalMemory; resources: { id: string; file: string }[] } | { ok: false; why: LocalFail }> {
  const dir = env.format.resources.dir(fileName);
  const was = new Map((prev?.resources ?? []).map((r) => [r.fileName, r.text]));
  const plan: { id: string; file: string; text: string }[] = [];
  for (const r of record.resources) {
    const file = known.find((k) => k.id === r.id)?.file ?? `${dir}/${freeName(env.format.resources.fileNameFor, r.name, taken, `${dir}/`)}`;
    plan.push({ id: r.id, file, text: env.format.resources.render({ name: r.name, description: r.description, content: r.content }) });
  }
  const main = env.format.render({ type: record.type, name: record.name, description: record.description, body: record.body, tags: record.tags }, prev?.keep ?? null);
  const keepFiles = new Set(plan.map((p) => p.file));
  const removals = [...was].filter(([file]) => !keepFiles.has(file));
  // Every file is checked before the first is written, so a file that changed leaves the memory as it was.
  const checks: [string, string | null][] = [...plan.map((p): [string, string | null] => [p.file, was.get(p.file) ?? null]), [fileName, prev?.text ?? null], ...removals];
  for (const [name, before] of checks) {
    const bad = await precheck(env, name, before);
    if (bad) return { ok: false, why: bad };
  }
  for (const p of plan) {
    const why = await putFile(env, p.file, p.text, was.get(p.file) ?? null);
    if (why) return { ok: false, why };
  }
  const why = await putFile(env, fileName, main, prev?.text ?? null);
  if (why) return { ok: false, why };
  for (const [file, text] of removals) {
    const gone = await dropFile(env, file, text);
    if (gone) return { ok: false, why: gone };
  }
  const resources = plan.map((p) => ({ id: p.id, file: p.file }));
  const back = await readLocal(env, fileName, resources);
  if (back.state !== 'ok' || back.hash !== (await hashOf(record))) return { ok: false, why: 'mismatch' };
  return { ok: true, local: back, resources };
}

/** Removes a memory's files, the resources first, each only when it is as it was read. */
export async function removeMemory(env: LocalEnv, prev: LocalMemory): Promise<LocalFail | null> {
  for (const r of prev.resources) {
    const why = await dropFile(env, r.fileName, r.text);
    if (why) return why;
  }
  return dropFile(env, prev.fileName, prev.text);
}
