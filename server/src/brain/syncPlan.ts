// The plan of a sync (#1408, SPEC 13.5 "The rules for one memory", "Guards" and "The steps of a sync"): from what a reporter sees in a folder and what the server holds, one outcome for each memory and file.
// It is a pure function: it reads nothing and writes nothing, so every row of the rules and every guard has a case that names it (`syncPlan.test.ts`), and the model test of the sync can run it over random histories.
// The service (`brainSync.ts`) gathers the input from the store and carries the answer out.
import {
  SYNC_LOCAL_CHANGES_MAX, SYNC_TRASHES_DAY_MAX, SYNC_TRASHES_MAX, syncNormalizedName,
  type SyncHold, type SyncOutcome, type SyncPause, type SyncPlanAnswer, type SyncPlanEntry, type SyncPlanEntryIn, type SyncPlanFileIn, type SyncReason,
} from '../../../plugin/core/brainSync.js';
import type { MirrorRow, SyncFirst, SyncSetItem, SyncUpload } from '../storage/brainRows.js';

export interface SyncPlanInput {
  /** `both` only when the person set it and the reporter may write; otherwise `pull`. */
  direction: 'pull' | 'both';
  folder: { exists: boolean; readable: boolean; managedFiles: number };
  /** Whether the server knows the change id the reporter last saw; true when it saw none. */
  changeKnown: boolean;
  entries: SyncPlanEntryIn[];
  files: SyncPlanFileIn[];
  released: ReadonlySet<string>;
  /** The server's mirrors of this folder. */
  mirrors: MirrorRow[];
  /** The memories the folder mirrors: the owner's own, of its project and, when asked, Global. */
  set: SyncSetItem[];
  /** The upload the request named, when it is this folder's and this person's. */
  upload: SyncUpload | null;
  /** How many memories this reporter trashed in the last 24 hours, with the ones this plan would trash already counted (`noteSyncTrash`). */
  trashesToday: number;
  /** What the approval of the first sync left behind (#1678): left-out files and memories are never uploaded or written, and the write-backs of Review edits are not counted as a mass change. */
  firstSync?: SyncFirst;
}

export interface SyncPlanResult {
  answer: Omit<SyncPlanAnswer, 'ok' | 'change' | 'direction'>;
  /** The memories this plan would trash on the server, whatever the guards say, so the service can count them before it asks again. */
  wouldTrash: string[];
}

const CHANGING = new Set<SyncOutcome>(['write', 'delete', 'push', 'merge', 'conflict', 'import-needed']);

interface Draft extends SyncPlanEntry {
  /** The hash an approval of the entry must match: the local file's, or the memory's current one for a `write`. Null when only the memory counts. */
  check: string | null;
  /** The entry's own wait, which no approval of the folder lifts but an approval of it. */
  own?: SyncHold;
}

const noteOf = (m: SyncSetItem | undefined): string | null => m?.name ?? null;

export function planSync(i: SyncPlanInput): SyncPlanResult {
  const notices: SyncPlanAnswer['notices'] = [];
  const mirrorOf = new Map(i.mirrors.map((m) => [m.memoryId, m]));
  const setOf = new Map(i.set.map((m) => [m.memoryId, m]));
  const pull = i.direction === 'pull';
  // A folder whose approved first sync mirrored nothing has no mirror and no entry, and is still past its first sync (#1678).
  const first = i.mirrors.length === 0 && i.entries.length === 0 && i.firstSync?.applied !== true;
  const restored = !i.changeKnown || (i.entries.length > 0 && i.mirrors.length === 0);
  if (!i.changeKnown) notices.push('restore');

  const draft = (d: Partial<Draft> & Pick<Draft, 'outcome' | 'reason'>): Draft => ({ memoryId: null, file: null, name: null, version: null, base: null, check: null, ...d });

  // A folder that is missing, cannot be read or holds no file the reporter manages is never taken for a deleted one: nothing is done and the reporter says why. A first sync of a folder that is there has none yet.
  const unusable = !i.folder.exists || !i.folder.readable || (!first && i.folder.managedFiles < 1);
  if (unusable) {
    notices.push('folder');
    const seen = new Set<string>();
    const entries = i.entries.filter((e) => !seen.has(e.memoryId) && seen.add(e.memoryId)).map((e) => draft({ outcome: 'nothing', reason: 'folder', memoryId: e.memoryId, base: mirrorOf.get(e.memoryId)?.baseVersion ?? null }));
    return { answer: { status: 'ok', pause: null, notices, entries: entries.map(strip), upload: summary(i.upload) }, wouldTrash: [] };
  }

  const out: Draft[] = [];
  const done = new Set<string>();

  const asFile = new Map(i.firstSync?.asFile.map((a) => [a.version, a.hash]));
  for (const e of i.entries) {
    if (done.has(e.memoryId)) continue;
    done.add(e.memoryId);
    out.push(entryOutcome(e, mirrorOf.get(e.memoryId), setOf.get(e.memoryId), { pull, released: i.released.has(e.memoryId), asFile, draft }));
  }

  // Files with no entry, then the memories with no entry: a file is matched to a memory by content, then by normalized name, and a memory no file matched is written as a new file.
  const leftMemories = new Set(i.firstSync?.leftMemories);
  const leftFiles = new Set(i.firstSync?.leftFiles);
  const rewrite = new Set(i.firstSync?.rewrite);
  const free = i.set.filter((m) => !done.has(m.memoryId) && !i.released.has(m.memoryId) && !leftMemories.has(m.memoryId));
  const adopted = new Set<string>();
  const onlyFirst = first || restored;
  const allNames = new Map<string, string[]>();
  for (const m of i.set) allNames.set(syncNormalizedName(m.name), [...(allNames.get(syncNormalizedName(m.name)) ?? []), m.memoryId]);
  for (const f of i.files) {
    const same = free.find((m) => !adopted.has(m.memoryId) && m.hash === f.hash);
    if (same) {
      adopted.add(same.memoryId);
      out.push(draft({ outcome: 'nothing', reason: 'adopt', memoryId: same.memoryId, file: f.file, name: same.name, version: same.versionId, rebase: true }));
      continue;
    }
    // A file the person left out of the first sync stays where it is, whatever it holds now.
    if (leftFiles.has(f.file)) continue;
    const named = syncNormalizedName(f.name);
    const sameName = (allNames.get(named) ?? []).filter((id) => !adopted.has(id));
    // A memory that already has an entry (a sync after a restore has entries and no mirrors) has its outcome; a second one for it would be two answers for one memory.
    const unclaimed = sameName.filter((id) => !done.has(id));
    if (unclaimed.length > 0 && onlyFirst) {
      // The same name with different content on a first sync is a conflict: nothing is merged unasked.
      const m = setOf.get(unclaimed[0]!)!;
      adopted.add(m.memoryId);
      out.push(draft({ outcome: 'conflict', reason: 'same-name', memoryId: m.memoryId, file: f.file, name: m.name, version: m.versionId, check: f.hash }));
    } else if (pull) {
      out.push(draft({ outcome: 'nothing', reason: 'not-uploaded', file: f.file, ...(sameName.length > 0 ? { duplicateOf: sameName } : {}) }));
    } else {
      out.push(draft({ outcome: 'import-needed', reason: sameName.length > 0 ? 'same-name' : 'new-file', file: f.file, check: f.hash, ...(sameName.length > 0 ? { duplicateOf: sameName } : {}) }));
    }
  }
  for (const m of free) {
    if (adopted.has(m.memoryId)) continue;
    const others = (allNames.get(syncNormalizedName(m.name)) ?? []).filter((id) => id !== m.memoryId);
    out.push(draft({ outcome: 'write', reason: 'new-on-server', memoryId: m.memoryId, name: m.name, version: m.versionId, check: m.hash, ...(others.length > 0 ? { duplicateOf: others } : {}) }));
  }
  // Two memories of one name are possible duplicates of each other, for every entry that is one of them.
  for (const d of out) {
    if (d.memoryId === null || d.duplicateOf !== undefined) continue;
    const s = setOf.get(d.memoryId);
    const others = s ? (allNames.get(syncNormalizedName(s.name)) ?? []).filter((id) => id !== d.memoryId) : [];
    if (others.length > 0) d.duplicateOf = others;
  }

  // The guards. A sync that would write or delete more than 20 local files or trash more than 3 memories waits, and so does a reporter that trashed more than 10 in a day; a first sync, a sync after a restore
  // and an entry of a mirror that expired wait too. Each stops before any of it is done.
  // A write that puts a Review edit back into its file was asked for by the approval, so it is not a mass change.
  const localChanges = out.filter((d) => (d.outcome === 'write' && !rewrite.has(d.version ?? '')) || d.outcome === 'merge' || (d.outcome === 'delete' && d.on === 'file')).length;
  const trashing = out.filter((d) => d.outcome === 'delete' && d.on === 'server');
  const reasons: SyncHold[] = [];
  if (first) reasons.push('first-sync');
  if (restored && !first) reasons.push('after-restore');
  for (const own of ['after-restore', 'expired'] as const) if (out.some((d) => d.own === own && CHANGING.has(d.outcome)) && !reasons.includes(own)) reasons.push(own);
  if (localChanges > SYNC_LOCAL_CHANGES_MAX || trashing.length > SYNC_TRASHES_MAX || (trashing.length > 0 && i.trashesToday > SYNC_TRASHES_DAY_MAX)) reasons.push('mass-change');

  const approved = new Map<string, { hash: string }>();
  // An upload item's name is the display name, so a file with no memory is matched by its content hash: the approval is of that content, whatever the item is called.
  for (const it of i.upload?.items ?? []) if (it.approved) approved.set(it.memoryId ?? `hash:${it.hash}`, { hash: it.hash });
  for (const d of out) {
    if (!CHANGING.has(d.outcome) || (d.outcome === 'conflict' && d.reason === 'edit-against-delete')) continue;
    const whole = reasons.find((r) => r === 'first-sync' || r === 'mass-change' || (r === 'after-restore' && restored));
    const held = d.own ?? whole;
    if (held === undefined) continue;
    const ok = approved.get(d.memoryId ?? `hash:${d.check}`);
    if (ok && (d.check === null || ok.hash === d.check)) continue;
    d.held = held;
  }

  const pause: SyncPause | null = reasons.length === 0 ? null : { reasons, localChanges, trashes: trashing.length, trashesToday: i.trashesToday };
  return {
    answer: { status: out.some((d) => d.held !== undefined) ? 'paused' : 'ok', pause, notices, entries: out.map(strip), upload: summary(i.upload) },
    wouldTrash: trashing.flatMap((d) => (d.memoryId === null ? [] : [d.memoryId])),
  };
}

function summary(u: SyncUpload | null): SyncPlanAnswer['upload'] {
  return u === null ? null : { approved: u.items.filter((x) => x.approved).length, total: u.items.length };
}

/** The entry as the answer gives it: without the bookkeeping the guards use. */
function strip(d: Draft): SyncPlanEntry {
  const { check: _check, own: _own, ...entry } = d;
  return entry;
}

interface Context {
  pull: boolean;
  released: boolean;
  /** The file's hash behind a version the file does not read as, by version id. */
  asFile: ReadonlyMap<string, string>;
  draft: (d: Partial<Draft> & Pick<Draft, 'outcome' | 'reason'>) => Draft;
}

/** The row of the rules for a file that has an entry. `m` is the server's mirror of it and `s` the memory as the folder's set has it (none when it is trashed, gone, or left the set). */
function entryOutcome(e: SyncPlanEntryIn, m: MirrorRow | undefined, s: SyncSetItem | undefined, c: Context): Draft {
  const base = m?.baseVersion ?? null;
  const at = (reason: SyncReason, outcome: SyncOutcome, more: Partial<Draft> = {}): Draft =>
    c.draft({ outcome, reason, memoryId: e.memoryId, name: noteOf(s), version: s?.versionId ?? null, base, ...more });
  if (c.released) return at('released', 'nothing');
  if (e.hash === 'unreadable') return at('unreadable', 'nothing');
  const missing = e.hash === 'missing';
  // The server has no mirror for it, or has forgotten the text of its base (a purge): there is nothing to tell which side changed, so nothing is applied unasked.
  const baseKnown = m !== undefined && m.baseHash !== null;
  if (m === undefined || (m.state !== 'trashed' && m.state !== 'deleted' && m.state !== 'missing' && !baseKnown)) {
    const own: SyncHold = m === undefined ? 'after-restore' : 'expired';
    if (s === undefined) return at('left-the-set', 'drop');
    // A missing file is a difference like any other, so it is listed for the person and written once they approve; left as `nothing` the mirror would never be made again.
    if (missing) return at('unknown-mirror', 'write', { own, check: s.hash });
    if (e.hash === s.hash) return at('converged', 'nothing', { rebase: true });
    return at('unknown-mirror', 'conflict', { own, check: e.hash });
  }
  const own: { own?: SyncHold } = m.expired ? { own: 'expired' } : {};
  const same = !missing && e.hash === m.baseHash;
  if (m.state === 'trashed' || m.state === 'deleted' || m.state === 'missing') {
    if (missing) return at('gone', 'drop');
    if (same) return at('server-delete', 'delete', { on: 'file', version: null, ...own });
    return at('delete-against-edit', 'conflict', { version: null, check: e.hash, ...own });
  }
  // The memory is live: if the folder's set does not have it, it left (its project moved, a rule changed, Include Global was turned off, an Admin deleted it): the file stays and is never uploaded again.
  if (s === undefined) return at('left-the-set', 'drop');
  // The file is what it was when its base was made from it with a Review change it cannot show (#1678): it has not changed, and the memory is written over it.
  if (!missing && c.asFile.get(m.baseVersion) === e.hash) return at('fast-forward', 'write', { check: s.hash, ...own });
  const server = m.currentHash === m.baseHash ? 'same' : 'changed';
  const open = m.conflictId !== null;
  if (missing) {
    if (server === 'changed') return at('edit-against-delete', 'conflict', own);
    if (c.pull) return at('deleted-here', 'nothing', own);
    return at('local-delete', 'delete', { on: 'server', ...own });
  }
  if (same) return server === 'same' ? at('same', 'nothing') : at('fast-forward', 'write', { check: s.hash, ...own });
  if (server === 'same') return c.pull ? at('not-uploaded', 'nothing') : at('local-edit', 'push', { check: e.hash, ...own });
  if (e.hash === s.hash) return at('converged', 'nothing', { rebase: true });
  // Both changed, to different content: a three-way merge, or in pull a conflict because nothing may be uploaded. A conflict that is open is not merged past.
  return at('both-changed', c.pull || open ? 'conflict' : 'merge', { check: e.hash, ...own });
}
