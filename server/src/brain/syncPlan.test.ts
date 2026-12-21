// The plan of a sync, row by row (#1408, SPEC 13.5). Each case names the row of "The rules for one memory" or the guard it covers. The plan is pure, so no case has a clock, a database or a file.
import { describe, expect, it } from 'vitest';
import { planSync, type SyncPlanInput } from './syncPlan.js';
import type { MirrorRow, SyncSetItem, SyncUpload } from '../storage/brainRows.js';

const folder = { reporterKey: 'laptop', harness: 'claude-code', folderId: 'f1' };
const ok = { exists: true, readable: true, managedFiles: 3 };

/** A memory in the set: hash `h-<id>-<n>`, version `v-<id>-<n>`. */
const item = (id: string, n = 1, name = `Memory ${id}`): SyncSetItem => ({ memoryId: id, versionId: `v-${id}-${n}`, hash: `h-${id}-${n}`, name, state: 'active', projectId: 1, pinned: false });
/** A mirror whose base is generation 1 and whose memory is at generation `now`. */
const mirror = (id: string, now = 1, over: Partial<MirrorRow> = {}): MirrorRow => ({
  ...folder, memoryId: id, baseVersion: `v-${id}-1`, syncedAt: 1, expired: false, state: 'active', currentVersion: `v-${id}-${now}`, currentHash: `h-${id}-${now}`, baseHash: `h-${id}-1`, conflictId: null, ...over,
});
const entry = (id: string, hash: string): { memoryId: string; baseVersion: string; hash: string } => ({ memoryId: id, baseVersion: `v-${id}-1`, hash });

const plan = (over: Partial<SyncPlanInput> = {}) =>
  planSync({ direction: 'both', folder: ok, changeKnown: true, entries: [], files: [], released: new Set(), mirrors: [], set: [], upload: null, trashesToday: 0, ...over });

/** What a folder keeps of its first sync, with nothing in it but what a case names. */
const kept = (over: Partial<NonNullable<SyncPlanInput['firstSync']>>) => ({ leftFiles: [], leftMemories: [], rewrite: [], asFile: [], applied: false, ...over });

/** One synced memory `a` with the local file's hash and the server's generation. */
const one = (local: string, now: number, over: Partial<SyncPlanInput> = {}, mirrorOver: Partial<MirrorRow> = {}) =>
  plan({ entries: [entry('a', local)], mirrors: [mirror('a', now, mirrorOver)], set: [item('a', now)], ...over }).answer.entries[0]!;

describe('the rules for one memory, in both directions (13.5)', () => {
  it('row 1: the file and the server are as the base was, so nothing', () => {
    expect(one('h-a-1', 1)).toMatchObject({ outcome: 'nothing', reason: 'same', memoryId: 'a' });
  });
  it('row 2: the file is as the base and the server changed, so the file is written from the server version', () => {
    expect(one('h-a-1', 2)).toMatchObject({ outcome: 'write', reason: 'fast-forward', version: 'v-a-2', base: 'v-a-1' });
  });
  it('row 3: the file changed and the server did not, so it is pushed; in pull nothing is uploaded and it says so', () => {
    expect(one('local', 1)).toMatchObject({ outcome: 'push', reason: 'local-edit', version: 'v-a-1', base: 'v-a-1' });
    expect(plan({ direction: 'pull', entries: [entry('a', 'local')], mirrors: [mirror('a')], set: [item('a')] }).answer.entries[0]).toMatchObject({ outcome: 'nothing', reason: 'not-uploaded' });
  });
  it('row 4: both changed to the same content converges: the base moves and no version is made', () => {
    expect(one('h-a-2', 2)).toMatchObject({ outcome: 'nothing', reason: 'converged', rebase: true, version: 'v-a-2' });
  });
  it('row 5: both changed, differently, is a three-way merge; in pull it is a conflict, and an open conflict is never merged past', () => {
    expect(one('local', 2)).toMatchObject({ outcome: 'merge', reason: 'both-changed', version: 'v-a-2', base: 'v-a-1' });
    expect(plan({ direction: 'pull', entries: [entry('a', 'local')], mirrors: [mirror('a', 2)], set: [item('a', 2)] }).answer.entries[0]).toMatchObject({ outcome: 'conflict', reason: 'both-changed' });
    expect(one('local', 2, {}, { conflictId: 'c1' })).toMatchObject({ outcome: 'conflict', reason: 'both-changed' });
  });
  it('row 6: the file is missing and the server is as the base, so the memory is trashed on the server; in pull the entry is marked deleted here and nothing is sent', () => {
    expect(one('missing', 1)).toMatchObject({ outcome: 'delete', reason: 'local-delete', on: 'server' });
    expect(plan({ direction: 'pull', entries: [entry('a', 'missing')], mirrors: [mirror('a')], set: [item('a')] }).answer.entries[0]).toMatchObject({ outcome: 'nothing', reason: 'deleted-here' });
  });
  it('row 7: the file is missing and the server changed is a conflict of an edit against a delete', () => {
    expect(one('missing', 2)).toMatchObject({ outcome: 'conflict', reason: 'edit-against-delete', version: 'v-a-2' });
  });
  it('row 8: the file is as the base and the memory is in the trash or gone, so the file is deleted', () => {
    for (const state of ['trashed', 'deleted', 'missing'] as const) {
      const out = plan({ entries: [entry('a', 'h-a-1')], mirrors: [mirror('a', 1, { state })] }).answer.entries[0];
      expect(out).toMatchObject({ outcome: 'delete', reason: 'server-delete', on: 'file', version: null });
    }
  });
  it('row 9: the file changed and the memory is in the trash is a conflict of a delete against an edit, and the file is left', () => {
    expect(plan({ entries: [entry('a', 'local')], mirrors: [mirror('a', 1, { state: 'trashed' })] }).answer.entries[0]).toMatchObject({ outcome: 'conflict', reason: 'delete-against-edit' });
  });
  it('row 10: the file is missing and the memory is in the trash or gone, so the entry is dropped', () => {
    expect(plan({ entries: [entry('a', 'missing')], mirrors: [mirror('a', 1, { state: 'deleted' })] }).answer.entries[0]).toMatchObject({ outcome: 'drop', reason: 'gone' });
  });
  it('row 11: a file that cannot be read is skipped, never taken for missing or changed', () => {
    expect(one('unreadable', 2)).toMatchObject({ outcome: 'nothing', reason: 'unreadable' });
  });
  it('row 12: a memory that left the folder set (a project moved, Include Global off, an Admin deleted it) is dropped, and its file stays', () => {
    const out = plan({ entries: [entry('a', 'h-a-1')], mirrors: [mirror('a')], set: [] }).answer.entries[0];
    expect(out).toMatchObject({ outcome: 'drop', reason: 'left-the-set' });
  });
  it('row 13: a released file is never touched', () => {
    const r = plan({ entries: [entry('a', 'local')], mirrors: [mirror('a', 2)], set: [item('a', 2)], released: new Set(['a']) }).answer;
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ outcome: 'nothing', reason: 'released' });
    // A released memory is not written as a new file either.
    expect(plan({ set: [item('a')], released: new Set(['a']), mirrors: [mirror('z')], entries: [entry('z', 'h-z-1')] }).answer.entries.map((e) => e.memoryId)).toEqual(['z']);
  });
  it('lists an entry once however many times the reporter names it', () => {
    expect(plan({ entries: [entry('a', 'h-a-1'), entry('a', 'local')], mirrors: [mirror('a')], set: [item('a')] }).answer.entries).toHaveLength(1);
  });
});

describe('files and memories with no entry (13.5 rows for a new file)', () => {
  const base = { mirrors: [mirror('z')], entries: [entry('z', 'h-z-1')], set: [item('z')] };
  it('a file with the content of a memory is adopted: a mirror is made and nothing is written or uploaded', () => {
    const r = plan({ ...base, set: [...base.set, item('a')], files: [{ file: 'a.md', name: 'anything', hash: 'h-a-1' }] }).answer;
    expect(r.entries.find((e) => e.file === 'a.md')).toMatchObject({ outcome: 'nothing', reason: 'adopt', memoryId: 'a', rebase: true, version: 'v-a-1' });
    // The memory is not also written as a new file.
    expect(r.entries.filter((e) => e.memoryId === 'a')).toHaveLength(1);
  });
  it('a memory two files hold the content of is adopted by one only', () => {
    const r = plan({ ...base, set: [...base.set, item('a')], files: [{ file: '1.md', name: 'x', hash: 'h-a-1' }, { file: '2.md', name: 'y', hash: 'h-a-1' }] }).answer;
    expect(r.entries.filter((e) => e.reason === 'adopt')).toHaveLength(1);
    expect(r.entries.find((e) => e.file === '2.md')).toMatchObject({ outcome: 'import-needed', reason: 'new-file' });
  });
  it('a new file with no match is a new memory in both, and is not uploaded in pull', () => {
    const files = [{ file: 'n.md', name: 'Brand new', hash: 'hn' }];
    expect(plan({ ...base, files }).answer.entries.find((e) => e.file === 'n.md')).toMatchObject({ outcome: 'import-needed', reason: 'new-file', memoryId: null });
    expect(plan({ ...base, files, direction: 'pull' }).answer.entries.find((e) => e.file === 'n.md')).toMatchObject({ outcome: 'nothing', reason: 'not-uploaded' });
  });
  it('after a first sync a new file of the name of a memory is a new memory, and both are possible duplicates, never merged', () => {
    const r = plan({ ...base, set: [...base.set, item('a', 1, 'Prefer Tabs')], files: [{ file: 't.md', name: 'prefer-tabs', hash: 'other' }] }).answer;
    expect(r.entries.find((e) => e.file === 't.md')).toMatchObject({ outcome: 'import-needed', reason: 'same-name', duplicateOf: ['a'] });
    // The memory's own file is written as well (its name is not a conflict of names on disk: the reporter derives the file name), and the new memory's id, which makes it a possible duplicate of `a`, arrives with the push.
    expect(r.entries.find((e) => e.memoryId === 'a')).toMatchObject({ outcome: 'write', reason: 'new-on-server' });
  });
  it('on a first sync the same name with different content is a conflict', () => {
    const r = plan({ set: [item('a', 1, 'Prefer Tabs')], files: [{ file: 't.md', name: 'prefer tabs', hash: 'other' }] }).answer;
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ outcome: 'conflict', reason: 'same-name', memoryId: 'a', file: 't.md', held: 'first-sync' });
  });
  it('after a restore a memory that has an entry has one outcome: a second file of its name is not adopted into it', () => {
    const r = plan({ entries: [entry('a', 'h-a-1')], set: [item('a', 1, 'Prefer Tabs')], files: [{ file: 'b.md', name: 'prefer-tabs', hash: 'other' }] }).answer;
    expect(r.entries.filter((e) => e.memoryId === 'a')).toHaveLength(1);
    expect(r.entries.some((e) => e.file === 'b.md' && e.memoryId === 'a')).toBe(false);
  });
  it('a memory with no entry is written as a new file, with the memories that share its name marked', () => {
    const r = plan({ ...base, set: [...base.set, item('a', 1, 'Same Name'), item('b', 1, 'same-name')] }).answer;
    expect(r.entries.find((e) => e.memoryId === 'a')).toMatchObject({ outcome: 'write', reason: 'new-on-server', version: 'v-a-1', duplicateOf: ['b'] });
    expect(r.entries.find((e) => e.memoryId === 'b')).toMatchObject({ duplicateOf: ['a'] });
  });
  it('two memories of one name are marked on their own entries too', () => {
    const r = plan({ mirrors: [mirror('a'), mirror('b')], entries: [entry('a', 'h-a-1'), entry('b', 'h-b-1')], set: [item('a', 1, 'Twin'), item('b', 1, 'twin')] }).answer;
    expect(r.entries.map((e) => e.duplicateOf)).toEqual([['b'], ['a']]);
  });
});

describe('guards (13.5)', () => {
  it('a first sync is a dry run: every entry that would change anything is held, and the status is paused', () => {
    const r = plan({ set: [item('a'), item('b')], files: [{ file: 'n.md', name: 'new', hash: 'hn' }] }).answer;
    expect(r.status).toBe('paused');
    expect(r.pause).toMatchObject({ reasons: ['first-sync'] });
    expect(r.entries.map((e) => [e.outcome, e.held])).toEqual([['import-needed', 'first-sync'], ['write', 'first-sync'], ['write', 'first-sync']]);
  });
  it('a first sync with nothing to do is not paused', () => {
    expect(plan().answer).toMatchObject({ status: 'ok', entries: [] });
  });
  it('the approval of an upload lifts the hold of the files it names, and only those, and only while their content is what was approved', () => {
    const upload = (approved: boolean[], hashes: string[]): SyncUpload => ({
      ...folder, id: 'u', personId: 1, kind: 'import', createdAt: 1,
      items: [
        { pos: 0, name: 'n.md', memoryId: null, hash: hashes[0]!, scan: null, approved: approved[0]!, content: {} as never, origin: null },
        { pos: 1, name: 'a.md', memoryId: 'a', hash: hashes[1]!, scan: null, approved: approved[1]!, content: {} as never, origin: null },
        { pos: 2, name: 'b.md', memoryId: 'b', hash: hashes[2]!, scan: null, approved: approved[2]!, content: {} as never, origin: null },
      ],
    });
    const input = { set: [item('a'), item('b')], files: [{ file: 'n.md', name: 'new', hash: 'hn' }] };
    const r = plan({ ...input, upload: upload([true, true, false], ['hn', 'h-a-1', 'h-b-1']) }).answer;
    expect(r.entries.map((e) => [e.file ?? e.memoryId, e.held ?? null])).toEqual([['n.md', null], ['a', null], ['b', 'first-sync']]);
    expect(r.status).toBe('paused');
    expect(r.upload).toEqual({ approved: 2, total: 3 });
    // An approved file whose text is not what was approved is held again.
    const stale = plan({ ...input, upload: upload([true, true, true], ['changed', 'h-a-1', 'h-b-1']) }).answer;
    expect(stale.entries.find((e) => e.file === 'n.md')!.held).toBe('first-sync');
    // All approved: nothing waits.
    const all = plan({ ...input, upload: upload([true, true, true], ['hn', 'h-a-1', 'h-b-1']) }).answer;
    expect(all.status).toBe('ok');
    expect(all.pause).toMatchObject({ reasons: ['first-sync'] });
  });
  it('an approved import file whose upload item carries a display name (not the file key) lifts its hold, by its content hash', () => {
    const upload: SyncUpload = {
      ...folder, id: 'u', personId: 1, kind: 'import', createdAt: 1,
      items: [{ pos: 0, name: 'A new thing I wrote', memoryId: null, hash: 'hn', scan: null, approved: true, content: {} as never, origin: null }],
    };
    const files = [{ file: 'n.md', name: 'new', hash: 'hn' }];
    expect(plan({ files, upload }).answer.entries.find((e) => e.file === 'n.md')!.held).toBeUndefined();
    // The approval is of that content only: a changed file is held again.
    expect(plan({ files: [{ file: 'n.md', name: 'new', hash: 'other' }], upload }).answer.entries.find((e) => e.file === 'n.md')!.held).toBe('first-sync');
  });
  it('leaves out for good what the approval of a first sync left out: a file is not uploaded and a memory is not written (#1678)', () => {
    const input = { mirrors: [mirror('a')], entries: [entry('a', 'h-a-1')], set: [item('a'), item('b'), item('c')], files: [{ file: 'kept-out.md', name: 'left', hash: 'hl' }, { file: 'n.md', name: 'new', hash: 'hn' }] };
    const r = plan({ ...input, firstSync: kept({ leftFiles: ['kept-out.md'], leftMemories: ['b'] }) }).answer;
    expect(r.entries.map((e) => [e.file ?? e.memoryId, e.outcome])).toEqual([['a', 'nothing'], ['n.md', 'import-needed'], ['c', 'write']]);
  });
  it('does not count a write that puts a Review edit back into its file as a mass change (#1678)', () => {
    const ids = Array.from({ length: 25 }, (_, n) => `m${n}`);
    const input = { mirrors: ids.map((i) => mirror(i, 2)), entries: ids.map((i) => entry(i, `h-${i}-1`)), set: ids.map((i) => item(i, 2)) };
    expect(plan(input).answer.pause).toMatchObject({ reasons: ['mass-change'] });
    const back = plan({ ...input, firstSync: kept({ rewrite: ids.map((i) => `v-${i}-2`) }) }).answer;
    expect(back.pause).toBeNull();
    expect(back.entries.every((e) => e.outcome === 'write' && e.held === undefined)).toBe(true);
  });
  it('writes a version over a file that still reads otherwise, and only while the file is as it was (#1678)', () => {
    const input = { mirrors: [mirror('a')], entries: [entry('a', 'h-file')], set: [item('a')] };
    const firstSync = kept({ asFile: [{ version: 'v-a-1', hash: 'h-file' }] });
    expect(plan({ ...input, firstSync }).answer.entries).toMatchObject([{ outcome: 'write', version: 'v-a-1' }]);
    expect(plan({ ...input, entries: [entry('a', 'h-other')], firstSync }).answer.entries).toMatchObject([{ outcome: 'push' }]);
  });
  it('is no first sync once one was applied, though nothing was mirrored (#1678)', () => {
    const input = { files: [{ file: 'n.md', name: 'new', hash: 'hn' }] };
    expect(plan(input).answer.entries).toMatchObject([{ outcome: 'import-needed', held: 'first-sync' }]);
    const after = plan({ ...input, firstSync: kept({ applied: true }) }).answer;
    expect([after.status, after.entries[0]!.held]).toEqual(['ok', undefined]);
  });
  it('a missing, unreadable or empty folder trashes nothing: it does nothing and says why', () => {
    for (const f of [{ exists: false, readable: false, managedFiles: 0 }, { exists: true, readable: false, managedFiles: 5 }, { exists: true, readable: true, managedFiles: 0 }]) {
      const r = plan({ folder: f, entries: [entry('a', 'missing')], mirrors: [mirror('a')], set: [item('a'), item('new')] }).answer;
      expect(r).toMatchObject({ status: 'ok', pause: null, notices: ['folder'] });
      expect(r.entries).toEqual([expect.objectContaining({ outcome: 'nothing', reason: 'folder', memoryId: 'a' })]);
    }
    // A first sync of a folder that is there but has no managed file yet is the dry run, not "nothing".
    expect(plan({ folder: { exists: true, readable: true, managedFiles: 0 }, set: [item('a')] }).answer.status).toBe('paused');
    // Even a first sync does nothing when the folder is not there.
    expect(plan({ folder: { exists: false, readable: false, managedFiles: 0 }, set: [item('a')] }).answer).toMatchObject({ status: 'ok', entries: [] });
  });
  it('more than 20 local writes pause the whole sync; 20 do not', () => {
    const many = (n: number) => {
      const ids = Array.from({ length: n }, (_, k) => `m${k}`);
      return plan({ mirrors: ids.map((id) => mirror(id, 2)), entries: ids.map((id) => entry(id, `h-${id}-1`)), set: ids.map((id) => item(id, 2)) }).answer;
    };
    expect(many(20)).toMatchObject({ status: 'ok', pause: null });
    const over = many(21);
    expect(over.status).toBe('paused');
    expect(over.pause).toMatchObject({ reasons: ['mass-change'], localChanges: 21 });
    expect(over.entries.every((e) => e.held === 'mass-change')).toBe(true);
  });
  it('more than 3 trashes pause the sync, and the rolling day of more than 10 pauses a smaller one', () => {
    const trashing = (n: number, today = 0) => {
      const ids = Array.from({ length: n }, (_, k) => `m${k}`);
      return planSync({ direction: 'both', folder: ok, changeKnown: true, entries: ids.map((id) => entry(id, 'missing')), files: [], released: new Set(), mirrors: ids.map((id) => mirror(id)), set: ids.map((id) => item(id)), upload: null, trashesToday: today });
    };
    expect(trashing(3).answer.status).toBe('ok');
    expect(trashing(3).wouldTrash).toEqual(['m0', 'm1', 'm2']);
    expect(trashing(4).answer).toMatchObject({ status: 'paused', pause: { reasons: ['mass-change'], trashes: 4 } });
    expect(trashing(1, 10).answer.status).toBe('ok');
    expect(trashing(1, 11).answer).toMatchObject({ status: 'paused', pause: { trashesToday: 11 } });
    // A day's count with no trash in this sync pauses nothing.
    expect(plan({ trashesToday: 50, entries: [entry('a', 'h-a-1')], mirrors: [mirror('a')], set: [item('a')] }).answer.status).toBe('ok');
  });
  it('after a restore (a change id the server does not know) nothing is applied unasked, and the reporter is told', () => {
    const r = plan({ changeKnown: false, entries: [entry('a', 'h-a-1')], mirrors: [mirror('a', 2)], set: [item('a', 2)] }).answer;
    expect(r.notices).toEqual(['restore']);
    expect(r.pause).toMatchObject({ reasons: ['after-restore'] });
    expect(r.entries[0]).toMatchObject({ outcome: 'write', held: 'after-restore' });
  });
  it('an entry the server has no mirror for is treated as expired: the same content is adopted, a missing file is held to be written, a different one is a held conflict', () => {
    const none = { entries: [entry('a', 'h-a-1'), entry('b', 'missing'), entry('c', 'edited')], set: [item('a'), item('b'), item('c')], mirrors: [mirror('z')] };
    const r = plan(none).answer;
    expect(r.entries.map((e) => [e.memoryId, e.outcome, e.reason, e.held ?? null])).toEqual([
      ['a', 'nothing', 'converged', null], ['b', 'write', 'unknown-mirror', 'after-restore'], ['c', 'conflict', 'unknown-mirror', 'after-restore'],
    ]);
    expect(r.pause?.reasons).toContain('after-restore');
    // A memory that is not in the set is dropped.
    expect(plan({ entries: [entry('a', 'h-a-1')], mirrors: [mirror('z')], set: [] }).answer.entries[0]).toMatchObject({ outcome: 'drop', reason: 'left-the-set' });
  });
  it('a mirror that expired holds its own changes and no one elses', () => {
    const r = plan({
      entries: [entry('a', 'h-a-1'), entry('b', 'h-b-1')], mirrors: [mirror('a', 2, { expired: true }), mirror('b', 2)], set: [item('a', 2), item('b', 2)],
    }).answer;
    expect(r.entries.map((e) => [e.memoryId, e.held ?? null])).toEqual([['a', 'expired'], ['b', null]]);
    expect(r.pause?.reasons).toEqual(['expired']);
    expect(r.status).toBe('paused');
  });
  it('a base the server no longer has the text of cannot tell which side changed: the same content converges, any other is held', () => {
    const lost = { baseHash: null };
    expect(one('h-a-2', 2, {}, lost)).toMatchObject({ outcome: 'nothing', reason: 'converged' });
    expect(one('local', 2, {}, lost)).toMatchObject({ outcome: 'conflict', reason: 'unknown-mirror', held: 'expired' });
    // A file that is missing is listed for the person like any other difference, and is written when they approve it: a mirror the server does not know must not stay as it is for ever (#1408, found by the model test).
    expect(one('missing', 2, {}, lost)).toMatchObject({ outcome: 'write', reason: 'unknown-mirror', held: 'expired' });
  });
  it('an edit against a delete has nothing to store, so it is never held', () => {
    const r = plan({ entries: [entry('a', 'missing')], mirrors: [mirror('a', 2)], set: [item('a', 2)], upload: null, changeKnown: false }).answer;
    expect(r.entries[0]).toMatchObject({ outcome: 'conflict', reason: 'edit-against-delete' });
    expect(r.entries[0]!.held).toBeUndefined();
  });
});
