// Contract cases for sync of the brain on the server (#1408, SPEC 13.5 and 13.9, DECISIONS 80): the sync direction of a reporter, mirrors with the version both sides agreed on, the rolling 24 hours of trashes,
// the uploads of a first or a paused sync, conflicts kept on a side branch and settled with a version of two parents, and the retention that keeps a mirror's base. The expected values are written out, so each
// runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { GAPS, interleaved } from './contractTx.js';
import { DAY_MS, SYNC_ENTRIES_MAX, contentHash, type BrainActor, type BrainContentIn, type MemoryView, type MirrorFolder, type SyncFolderNote } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ED: BrainActor = { kind: 'person', id: '1', name: 'ed' };
const GONE = '00000000-0000-4000-8000-000000000000';
const FOLDER: MirrorFolder = { reporterKey: 'laptop', harness: 'claude-code', folderId: 'folder-1' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [], ...over });
const personal = (s: Storage, ownerId: number, over: Partial<BrainContentIn> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: text(over), author: AGENT }, now);
/** Saves a new body over the version the memory is at. */
const edit = async (s: Storage, m: MemoryView, body: string, now: number, limits?: { versionsPerMemory: number }): Promise<MemoryView> =>
  (await s.brain.saveMemory(m.id, { version: m.versionId!, content: text({ body }), author: AGENT }, now, limits)).memory;
const versionIds = async (s: Storage, id: string): Promise<string[]> => (await s.brain.memoryVersions(id)).map((v) => v.id);

export function brainSyncCases(o: Openers): void {
  onEachAdapter(o, 'a reporter syncs nothing until its person sets a direction, and the direction, the mode, whether the brain is on and the access each keep the others (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brainAccess.syncDirectionOf('laptop')).toEqual({ personId: null, direction: 'off' });
    expect(await s.brainAccess.syncDirectionsOf(ed.id)).toEqual([]);
    // A reporter with no row gets one that is off, in mode sync.
    await s.brainAccess.setSyncDirection(ed.id, 'laptop', 'pull', T0);
    expect(await s.brainAccess.syncDirectionOf('laptop')).toEqual({ personId: ed.id, direction: 'pull' });
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'off', chosen: 'sync', on: false, access: 'read' });
    // The mode and the access keep the direction, and the direction keeps them.
    await s.brainAccess.setMode(ed.id, 'laptop', 'memory', T0 + 1);
    await s.brainAccess.setAccess(ed.id, 'laptop', 'readwrite', T0 + 2);
    expect(await s.brainAccess.syncDirectionOf('laptop')).toEqual({ personId: ed.id, direction: 'pull' });
    await s.brainAccess.setSyncDirection(ed.id, 'laptop', 'both', T0 + 3);
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'memory', chosen: 'memory', on: true, access: 'readwrite' });
    // Off puts the direction back to off (#1689), so turning the brain on again syncs nothing.
    await s.brainAccess.setMode(ed.id, 'laptop', 'off', T0 + 4);
    expect(await s.brainAccess.syncDirectionOf('laptop')).toEqual({ personId: ed.id, direction: 'off' });
    await s.brainAccess.setMode(ed.id, 'laptop', 'sync', T0 + 4);
    expect(await s.brainAccess.syncDirectionOf('laptop')).toEqual({ personId: ed.id, direction: 'off' });
    await s.brainAccess.setSyncDirection(ed.id, 'laptop', 'off', T0 + 5);
    await s.brainAccess.setSyncDirection(dana.id, 'dana-box', 'pull', T0 + 6);
    // By reporter key, and only the person's own.
    expect(await s.brainAccess.syncDirectionsOf(ed.id)).toEqual([{ reporterKey: 'laptop', direction: 'off', updatedAt: T0 + 5 }]);
    expect(await s.brainAccess.syncDirectionsOf(dana.id)).toEqual([{ reporterKey: 'dana-box', direction: 'pull', updatedAt: T0 + 6 }]);
    await expect(s.brainAccess.setSyncDirection(ed.id, 'laptop', 'push' as never, T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.setSyncDirection(ed.id, '', 'pull', T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.setSyncDirection(ed.id, 'laptop', 'pull', 1.5)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.syncDirectionOf('')).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'every change has a random id, the newest is the one a reply carries, and the server tells a change id it knows from one it does not (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    expect(await s.brain.latestChange()).toBeNull();
    const m = await personal(s, ed.id);
    expect(await s.brain.latestChange()).toBe(m.lastChange);
    const saved = await edit(s, m, 'Use spaces.', T0 + 1);
    expect(await s.brain.latestChange()).toBe(saved.lastChange);
    expect(saved.lastChange).not.toBe(m.lastChange);
    // The earlier one is still known, so a mirror that saw it is not taken for one of a restored server.
    expect(await s.brain.changeKnown(m.lastChange)).toBe(true);
    expect(await s.brain.changeKnown(saved.lastChange)).toBe(true);
    expect(await s.brain.changeKnown('00000000-0000-4000-8000-000000000000')).toBe(false);
  });

  onEachAdapter(o, 'a mirror is a memory in a folder of a reporter with the version both sides agreed on, set by a confirm, read with the state the plan needs and dropped by a sync (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const shop = await s.projects.create('shop', T0);
    const a = await personal(s, ed.id);
    const b = await personal(s, ed.id, { name: 'Second' });
    expect(await s.brain.mirrorsOf(FOLDER, T0)).toEqual([]);
    expect(await s.brain.setMirrors(FOLDER, [{ memoryId: a.id, baseVersion: a.versionId! }, { memoryId: b.id, baseVersion: b.versionId! }], ed.id, T0)).toBe(2);
    const first = await s.brain.mirrorsOf(FOLDER, T0 + 1);
    expect(first.map((r) => r.memoryId)).toEqual([a.id, b.id].sort((x, y) => x.localeCompare(y)));
    const mirrorA = first.find((r) => r.memoryId === a.id)!;
    const hashA = (await s.brain.memoryVersion(a.versionId!))!.hash;
    expect(mirrorA).toEqual({ ...FOLDER, memoryId: a.id, baseVersion: a.versionId, syncedAt: T0, expired: false, state: 'active', currentVersion: a.versionId, currentHash: hashA, baseHash: hashA, conflictId: null });
    // The server moves on and the mirror shows both hashes, so the plan can tell which side changed. A confirm moves the base and the time.
    const a2 = await edit(s, a, 'Use spaces.', T0 + 5);
    const moved = (await s.brain.mirrorsOf(FOLDER, T0 + 6)).find((r) => r.memoryId === a.id)!;
    expect(moved).toMatchObject({ baseVersion: a.versionId, currentVersion: a2.versionId, baseHash: hashA, syncedAt: T0 });
    expect(moved.currentHash).toBe((await s.brain.memoryVersion(a2.versionId!))!.hash);
    expect(moved.currentHash).not.toBe(moved.baseHash);
    expect(await s.brain.setMirrors(FOLDER, [{ memoryId: a.id, baseVersion: a2.versionId! }], ed.id, T0 + 7)).toBe(1);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 8)).find((r) => r.memoryId === a.id)).toMatchObject({ baseVersion: a2.versionId, syncedAt: T0 + 7, baseHash: moved.currentHash });
    // A mirror is keyed by the reporter, the harness and the folder, so each of these is a mirror of its own.
    for (const other of [{ ...FOLDER, reporterKey: 'desktop' }, { ...FOLDER, harness: 'opencode' }, { ...FOLDER, folderId: 'folder-2' }]) expect(await s.brain.mirrorsOf(other, T0)).toEqual([]);
    // It expires when it has not synced for the tombstone retention, 180 days, and is still listed until the sweep removes it.
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 7 + 180 * DAY_MS)).find((r) => r.memoryId === a.id)!.expired).toBe(false);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 7 + 180 * DAY_MS + 1)).find((r) => r.memoryId === a.id)!.expired).toBe(true);
    // A mirror of a trashed memory says so, and one of a tombstone has no hash for its base: the plan answers a delete of the file.
    await s.brain.trashMemory(b.id, ED, T0 + 9);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 10)).find((r) => r.memoryId === b.id)).toMatchObject({ state: 'trashed', currentVersion: b.versionId });
    await s.brain.purgeExposedSecret(b.id, ED, T0 + 11);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 12)).find((r) => r.memoryId === b.id)).toMatchObject({ state: 'deleted', currentVersion: null, currentHash: null, baseHash: null });
    // Dropping a mirror is the sync's, for a memory that is gone.
    expect(await s.brain.removeMirrors(FOLDER, [b.id, 'nope'])).toBe(1);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 13)).map((r) => r.memoryId)).toEqual([a.id]);
    expect(await s.brain.removeMirrors(FOLDER, [])).toBe(0);
    // Only the owner's own personal memories are mirrored: a project memory never is, another person's is not found, and neither is a memory in the trash or a tombstone. A version is the memory's own.
    const project = await s.brain.createMemory({ kind: 'project', projectId: shop.id, content: text({ type: 'project' }), author: AGENT }, T0);
    const theirs = await personal(s, dana.id);
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: project.id, baseVersion: project.versionId! }], ed.id, T0), 'invalid');
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: theirs.id, baseVersion: theirs.versionId! }], ed.id, T0), 'invalid');
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: b.id, baseVersion: b.versionId! }], ed.id, T0), 'not-found');
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: 'nope', baseVersion: 'x' }], ed.id, T0), 'not-found');
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: a.id, baseVersion: theirs.versionId! }], ed.id, T0), 'invalid');
    await refused(s.brain.setMirrors(FOLDER, [{ memoryId: a.id, baseVersion: 'nope' }], ed.id, T0), 'invalid');
    // A refused call changes no mirror: the valid entry before the bad one was not kept.
    await refused(s.brain.setMirrors({ ...FOLDER, folderId: 'folder-3' }, [{ memoryId: a.id, baseVersion: a2.versionId! }, { memoryId: theirs.id, baseVersion: theirs.versionId! }], ed.id, T0), 'invalid');
    expect(await s.brain.mirrorsOf({ ...FOLDER, folderId: 'folder-3' }, T0)).toEqual([]);
    // The folder is checked: a reporter key, a harness and a folder id are 1 to 383, 32 and 64 characters, and a call names at most 1000 mirrors.
    await refused(s.brain.mirrorsOf({ ...FOLDER, reporterKey: '' }, T0), 'invalid');
    await refused(s.brain.mirrorsOf({ ...FOLDER, harness: 'h'.repeat(33) }, T0), 'invalid');
    await refused(s.brain.removeMirrors({ ...FOLDER, folderId: 'f'.repeat(65) }, []), 'invalid');
    await refused(s.brain.setMirrors(FOLDER, new Array(SYNC_ENTRIES_MAX + 1).fill({ memoryId: a.id, baseVersion: a.versionId! }), ed.id, T0), 'invalid');
    await refused(s.brain.setMirrors(FOLDER, [], 0, T0), 'invalid');
    await expect(s.brain.mirrorsOf(FOLDER, 1.5)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'a version a live mirror names as its base is kept past the sweep and the version cap until the mirror expires, and the sweep removes the mirror (#1408, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const cap = { versionsPerMemory: 1 };
    const m1 = await personal(s, ed.id);
    const v1 = m1.versionId!;
    await s.brain.setMirrors(FOLDER, [{ memoryId: m1.id, baseVersion: v1 }], ed.id, T0);
    const m2 = await edit(s, m1, 'two', T0 + 1, cap);
    const m3 = await edit(s, m2, 'three', T0 + 2, cap);
    // The cap is one version, so only the current one and the mirror's base are left: the one between went.
    expect(await versionIds(s, m1.id)).toEqual([m3.versionId, v1]);
    // The sweep, 100 days on, with the same cap, keeps it too: it is older than 30 days and past the cap, and the mirror still names it.
    expect(await s.brain.sweepBrain(T0 + 100 * DAY_MS, { limits: cap })).toMatchObject({ versions: 0, mirrors: 0 });
    expect((await versionIds(s, m1.id)).includes(v1)).toBe(true);
    // A mirror that has not synced for 180 days no longer holds it, before the sweep removes the mirror: a save trims it.
    const m4 = await edit(s, m3, 'four', T0 + 181 * DAY_MS, cap);
    expect(await versionIds(s, m1.id)).toEqual([m4.versionId]);
    // The sweep removes the expired mirror, and a mirror that synced since is kept with its base.
    const kept: MirrorFolder = { ...FOLDER, folderId: 'folder-2' };
    await s.brain.setMirrors(kept, [{ memoryId: m1.id, baseVersion: m4.versionId! }], ed.id, T0 + 181 * DAY_MS);
    expect(await s.brain.sweepBrain(T0 + 181 * DAY_MS + 1, { limits: cap })).toMatchObject({ mirrors: 1 });
    expect(await s.brain.mirrorsOf(FOLDER, T0 + 181 * DAY_MS + 2)).toEqual([]);
    expect((await s.brain.mirrorsOf(kept, T0 + 181 * DAY_MS + 2)).map((r) => r.memoryId)).toEqual([m1.id]);
    // The sweep itself trims a base that nothing names any more (here, after the mirror moves on and the memory is checked a day later).
    const m5 = await edit(s, m4, 'five', T0 + 181 * DAY_MS + 3, { versionsPerMemory: 5 });
    await s.brain.setMirrors(kept, [{ memoryId: m1.id, baseVersion: m5.versionId! }], ed.id, T0 + 181 * DAY_MS + 4);
    expect(await versionIds(s, m1.id)).toEqual([m5.versionId, m4.versionId]);
    expect(await s.brain.sweepBrain(T0 + 183 * DAY_MS, { limits: cap })).toMatchObject({ versions: 1 });
    expect(await versionIds(s, m1.id)).toEqual([m5.versionId]);
  });

  onEachAdapter(o, 'a repeated or waiting delete counts once against the 24 hours, and a count older than 24 hours is left out and swept (#1408)', async (s) => {
    expect(await s.brain.syncTrashes('laptop', T0)).toBe(0);
    expect(await s.brain.noteSyncTrash('laptop', 'a', T0)).toBe(1);
    // The same memory again, however often, is the one trash, and it keeps the time of the first.
    expect(await s.brain.noteSyncTrash('laptop', 'a', T0 + 1000)).toBe(1);
    expect(await s.brain.noteSyncTrash('laptop', 'a', T0 + 2000)).toBe(1);
    expect(await s.brain.noteSyncTrash('laptop', 'b', T0 + 3000)).toBe(2);
    // Another reporter has its own count.
    expect(await s.brain.noteSyncTrash('desktop', 'a', T0 + 3000)).toBe(1);
    expect(await s.brain.syncTrashes('laptop', T0 + 4000)).toBe(2);
    // The first left the window 24 hours after its own time, and the second is still in it.
    expect(await s.brain.syncTrashes('laptop', T0 + DAY_MS)).toBe(1);
    expect(await s.brain.syncTrashes('laptop', T0 + DAY_MS + 3000)).toBe(0);
    // A delete noted again after its window is a new trash, counted from then.
    expect(await s.brain.noteSyncTrash('laptop', 'a', T0 + DAY_MS + 5000)).toBe(1);
    expect(await s.brain.sweepBrain(T0 + DAY_MS + 5000)).toMatchObject({ trashMarks: 2 });
    expect(await s.brain.syncTrashes('laptop', T0 + DAY_MS + 5000)).toBe(1);
    await refused(s.brain.noteSyncTrash('', 'a', T0), 'invalid');
    await refused(s.brain.noteSyncTrash('laptop', '', T0), 'invalid');
    await expect(s.brain.noteSyncTrash('laptop', 'a', 1.5)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brain.syncTrashes('laptop', 1.5)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'an upload of a first or a paused sync holds each file cleaned of controls and hashed as the memory is, is approved by position and goes after 7 days (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    // A NUL is stripped before the hash is taken, so the text and its hash are the same on every database (a database may not store a NUL).
    const made = await personal(s, ed.id, { body: 'a\u0000b\r\nc' });
    expect(made.current!.content.body).toBe('ab\nc');
    const saved = await s.brain.saveSyncUpload(
      { ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'tabs.md', memoryId: null, scan: null, content: text({ body: 'a\u0000b\r\nc' }) }, { name: 'other.md', scan: 'aws-key', content: text({ name: 'Other', body: 'x' }) }, { name: 'matched.md', memoryId: made.id, content: text({ name: 'M', body: 'y' }) }] },
      T0,
    );
    expect(saved).toEqual({ id: expect.stringMatching(/^[0-9a-f-]{36}$/), items: 3 });
    const up = (await s.brain.syncUpload(saved.id))!;
    expect(up).toMatchObject({ id: saved.id, ...FOLDER, personId: ed.id, kind: 'import', createdAt: T0 });
    expect(up.items.map((i) => [i.pos, i.name, i.memoryId, i.scan, i.approved])).toEqual([[0, 'tabs.md', null, null, false], [1, 'other.md', null, 'aws-key', false], [2, 'matched.md', made.id, null, false]]);
    expect(up.items[0]).toMatchObject({ hash: made.current!.hash, content: { body: 'ab\nc', name: 'Prefer tabs' } });
    // Approving is by position, one by one or all, and counts only what changed.
    expect(await s.brain.approveSyncUpload(saved.id, [1, 7])).toBe(1);
    expect(await s.brain.approveSyncUpload(saved.id, [1])).toBe(0);
    expect((await s.brain.syncUpload(saved.id))!.items.map((i) => i.approved)).toEqual([false, true, false]);
    expect(await s.brain.approveSyncUpload(saved.id, [])).toBe(0);
    expect(await s.brain.approveSyncUpload(saved.id, 'all')).toBe(2);
    await refused(s.brain.approveSyncUpload('nope', 'all'), 'not-found');
    expect(await s.brain.syncUpload('nope')).toBeUndefined();
    // A sync that carried it out removes it. An upload that nobody took is purged 7 days after it was made, with its files.
    const second = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'pause', items: [{ name: 'a.md', content: text() }] }, T0 + 1);
    expect(await s.brain.deleteSyncUpload(saved.id)).toBe(true);
    expect(await s.brain.deleteSyncUpload(saved.id)).toBe(false);
    expect(await s.brain.syncUpload(saved.id)).toBeUndefined();
    expect(await s.brain.sweepBrain(T0 + 7 * DAY_MS)).toMatchObject({ uploads: 0 });
    expect(await s.brain.sweepBrain(T0 + 7 * DAY_MS + 2)).toMatchObject({ uploads: 1 });
    expect(await s.brain.syncUpload(second.id)).toBeUndefined();
    // Refused: a kind that is none, a text over the limit, a name that is empty, too many files.
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'later' as never, items: [] }, T0), 'invalid');
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text({ body: 'too long' }) }] }, T0, { body: 3 }), 'over-limit');
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: '', content: text() }] }, T0), 'invalid');
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: new Array(SYNC_ENTRIES_MAX + 1).fill({ name: 'a.md', content: text() }) }, T0), 'invalid');
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: 0, kind: 'import', items: [] }, T0), 'invalid');
    // An upload is its person's own and goes with them.
    const kept = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text() }] }, T0 + 10);
    await s.people.deleteMany([ed.id], T0 + 11);
    expect(await s.brain.syncUpload(kept.id)).toBeUndefined();
  });

  onEachAdapter(o, "an upload item keeps where its text comes from, a Review change replaces its text and tags and keeps the file's hash, name and resources, and a folder keeps what its first sync left out (#1678)", async (s) => {
    const ed = await person(s, 'ed');
    const origin = { by: 'agent' as const, name: 'main', at: T0 - 5 };
    const file = text({ name: 'Tabs', body: 'old', resources: [{ name: 'note', description: 'd', content: 'c' }] });
    const saved = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'tabs.md', content: file }, { name: 'Written', memoryId: 'm-1', content: text({ name: 'Written' }), origin }, { name: 'key.md', scan: 'aws-key', content: text({ name: 'Key' }) }] }, T0);
    const before = (await s.brain.syncUpload(saved.id))!.items;
    expect(before.map((i) => i.origin)).toEqual([null, origin, null]);
    await s.brain.editSyncUploadItem(saved.id, 0, text({ name: 'Ignored', type: 'user', description: 'new d', body: 'new\u0000 body', tags: ['Web'] }), 'Ed', T0 + 1);
    const after = (await s.brain.syncUpload(saved.id))!.items;
    expect(after[0]).toMatchObject({ hash: before[0]!.hash, origin: { by: 'edit', name: 'Ed', at: T0 + 1 }, content: { name: 'Tabs', type: 'user', description: 'new d', body: 'new body', tags: ['web'] } });
    expect(after[0]!.content.resources).toEqual(before[0]!.content.resources);
    expect((await s.brain.syncUploadsOf(ed.id))[0]!.items).toEqual(after);
    // A second change is of the same file; a memory the sync writes, a file with a secret and a place with no file are refused.
    await s.brain.editSyncUploadItem(saved.id, 0, text({ body: 'again', tags: ['web'] }), 'Ed', T0 + 2);
    await refused(s.brain.editSyncUploadItem(saved.id, 1, text(), 'Ed', T0 + 2), 'invalid');
    await refused(s.brain.editSyncUploadItem(saved.id, 2, text(), 'Ed', T0 + 2), 'invalid');
    await refused(s.brain.editSyncUploadItem(saved.id, 9, text(), 'Ed', T0 + 2), 'not-found');
    await refused(s.brain.editSyncUploadItem(saved.id, 0, text({ tags: ['not a tag'] }), 'Ed', T0 + 2), 'invalid');

    // What a first sync left out is kept with the folder, added to and never twice, and moves with a re-linked folder.
    await refused(s.brain.noteFirstSync(FOLDER, { leftFiles: ['a.md'] }), 'not-found');
    const note = { label: 'The folder', files: 1, present: true, projectId: null, missing: [] };
    expect((await s.brain.noteSyncFolder(FOLDER, ed.id, note, T0)).first).toEqual({ leftFiles: [], leftMemories: [], rewrite: [], asFile: [], applied: false });
    await s.brain.noteFirstSync(FOLDER, { leftFiles: ['a.md'], leftMemories: ['m-1'], asFile: [{ version: 'v-1', hash: 'old' }], applied: true });
    await s.brain.noteFirstSync(FOLDER, { asFile: [{ version: 'v-1', hash: 'h-1' }] });
    expect((await s.brain.syncFolder(FOLDER))!.first).toMatchObject({ asFile: [{ version: 'v-1', hash: 'h-1' }], applied: true });
    await s.brain.noteFirstSync(FOLDER, { applied: false });
    await s.brain.noteFirstSync(FOLDER, { applied: true });
    await s.brain.noteFirstSync(FOLDER, { leftFiles: ['a.md', 'b.md'], rewrite: ['v-1'] });
    const kept = { leftFiles: ['a.md', 'b.md'], leftMemories: ['m-1'], rewrite: ['v-1'], asFile: [{ version: 'v-1', hash: 'h-1' }], applied: true };
    expect((await s.brain.syncFolder(FOLDER))!.first).toEqual(kept);
    expect((await s.brain.noteSyncFolder(FOLDER, ed.id, note, T0 + 1)).first).toEqual(kept);
    const moved = { ...FOLDER, folderId: 'moved' };
    await s.brain.noteSyncFolder(moved, ed.id, note, T0 + 2);
    expect((await s.brain.relinkSyncFolder(ed.id, FOLDER.reporterKey, FOLDER.harness, FOLDER.folderId, 'moved', T0 + 3)).first).toEqual(kept);
  });

  onEachAdapter(o, "settling a carried-out list keeps only the approved changes not uploaded yet, and each goes once its file is sent (#1678)", async (s) => {
    const ed = await person(s, 'ed');
    const names = ['sent.md', 'late.md', 'later.md', 'unchanged.md', 'left.md'];
    const saved = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: names.map((name) => ({ name, content: text({ name, body: name }) })) }, T0);
    for (const pos of [0, 1, 2, 4]) await s.brain.editSyncUploadItem(saved.id, pos, text({ tags: ['web'] }), 'Ed', T0);
    await s.brain.approveSyncUpload(saved.id, [0, 1, 2, 3]);
    await s.brain.noteSyncUploadSent(saved.id, 0);
    await s.brain.noteSyncUploadSent(saved.id, 3);
    await s.brain.noteSyncUploadSent(saved.id, 9);
    expect((await s.brain.syncUpload(saved.id))!.items.map((i) => i.origin?.sent ?? null)).toEqual([true, null, null, null, null]);
    expect(await s.brain.settleSyncUpload(saved.id)).toBe(2);
    expect((await s.brain.syncUpload(saved.id))!.items.map((i) => [i.name, i.origin?.kept, i.content.tags])).toEqual([['late.md', true, ['web']], ['later.md', true, ['web']]]);
    await s.brain.noteSyncUploadSent(saved.id, 1);
    expect((await s.brain.syncUpload(saved.id))!.items.map((i) => i.name)).toEqual(['later.md']);
    await s.brain.noteSyncUploadSent(saved.id, 2);
    expect(await s.brain.syncUpload(saved.id)).toBeUndefined();
    // With nothing waiting, the whole list goes.
    const plain = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text() }] }, T0);
    expect(await s.brain.settleSyncUpload(plain.id)).toBe(0);
    expect(await s.brain.syncUpload(plain.id)).toBeUndefined();
  });

  onEachAdapter(o, 'a Review change and the settling of its list run one after the other, so a change that is accepted is still held (#1833)', async (s) => {
    const ed = await person(s, 'ed');
    for (let gap = 0; gap < GAPS; gap++) {
      const saved = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text() }] }, T0);
      await s.brain.approveSyncUpload(saved.id, 'all');
      const [edited] = await interleaved(s, gap, () => s.brain.editSyncUploadItem(saved.id, 0, text({ tags: ['web'] }), 'Ed', T0), () => s.brain.settleSyncUpload(saved.id));
      const left = (await s.brain.syncUpload(saved.id))?.items.map((i) => [i.origin?.by, i.origin?.kept]) ?? [];
      // The change first: the settling holds it. The settling first: there is no list left to change.
      if (edited.status === 'fulfilled') expect(left, `gap ${gap}`).toEqual([['edit', true]]);
      else expect([(edited.reason as { code?: string }).code, left], `gap ${gap}`).toEqual(['not-found', []]);
    }
  });

  onEachAdapter(o, "a new file's approved Review change is found by its hash in the person's own list of that folder, the newest list first (#1678)", async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const list = async (folder: MirrorFolder, now: number) => {
      const saved = await s.brain.saveSyncUpload({ ...folder, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text() }, { name: 'b.md', content: text({ body: 'other' }) }] }, now);
      await s.brain.editSyncUploadItem(saved.id, 0, text({ tags: ['web'] }), 'Ed', now);
      return saved.id;
    };
    const old = await list(FOLDER, T0);
    const items = (await s.brain.syncUpload(old))!.items;
    const [{ hash }, other] = [items[0]!, items[1]!];
    // Not approved, and then approved with no change: neither is one.
    expect(await s.brain.syncUploadEdit(ed.id, FOLDER, hash)).toBeUndefined();
    await s.brain.approveSyncUpload(old, 'all');
    expect(await s.brain.syncUploadEdit(ed.id, FOLDER, other.hash)).toBeUndefined();
    expect(await s.brain.syncUploadEdit(ed.id, FOLDER, hash)).toMatchObject({ uploadId: old, item: { pos: 0, content: { tags: ['web'] } } });
    const newer = await list(FOLDER, T0 + 1);
    await s.brain.approveSyncUpload(newer, 'all');
    expect((await s.brain.syncUploadEdit(ed.id, FOLDER, hash))!.uploadId).toBe(newer);
    expect(await s.brain.syncUploadEdit(dana.id, FOLDER, hash)).toBeUndefined();
    expect(await s.brain.syncUploadEdit(ed.id, { ...FOLDER, folderId: 'folder-2' }, hash)).toBeUndefined();
  });

  onEachAdapter(o, "storing a long upload does not hold the one-at-a-time gate: another reporter's small writes are answered all along, and the whole upload is there after (#1412)", async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const m = await personal(s, dana.id);
    const items = Array.from({ length: 300 }, (_, i) => ({ name: `memory-${i}.md`, content: text({ name: `File ${i}`, body: `body ${i} ${'x'.repeat(5000)}` }) }));
    // Another reporter sends a small write, over and over, from before the upload starts until it ends. Every adapter runs a transaction at a time, so one transaction that holds the whole upload lets
    // at most the write already waiting through; the upload stored in batches lets one through between each.
    let storing = true;
    let answeredWhileStoring = 0;
    const other = (async () => {
      while (storing) {
        await s.brain.setMirrors({ reporterKey: 'other', harness: 'claude-code', folderId: 'f' }, [{ memoryId: m.id, baseVersion: m.versionId! }], dana.id, T0 + 2);
        if (storing) answeredWhileStoring++;
        // A write on a database that answers from memory is promises only, which would never let the upload's own turn of the event loop come.
        await new Promise((resolve) => setImmediate(resolve));
      }
    })();
    const saved = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items }, T0 + 1);
    storing = false;
    await other;
    expect(answeredWhileStoring).toBeGreaterThanOrEqual(4);
    expect(saved.items).toBe(300);
    const up = (await s.brain.syncUpload(saved.id))!;
    expect(up.items.map((i) => i.pos)).toEqual(Array.from({ length: 300 }, (_, i) => i));
    expect(up.items[299]).toMatchObject({ name: 'memory-299.md', content: { name: 'File 299' } });
  });

  onEachAdapter(o, 'a purge for an exposed secret removes every version a mirror names, a conflict and any upload that names the memory or holds its text, and leaves the rest (#1408, SPEC 13.9)', async (s) => {
    const ed = await person(s, 'ed');
    const secret = text({ body: 'the key is sk-1234' });
    const m1 = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: null, content: secret, author: AGENT }, T0);
    const other = await personal(s, ed.id, { name: 'Unrelated', body: 'nothing secret' });
    const m2 = await edit(s, m1, 'newer', T0 + 1);
    await s.brain.setMirrors(FOLDER, [{ memoryId: m1.id, baseVersion: m1.versionId! }, { memoryId: other.id, baseVersion: other.versionId! }], ed.id, T0 + 2);
    const side = await s.brain.openConflict({ ...FOLDER, memoryId: m1.id, ownerId: ed.id, baseVersion: m1.versionId!, content: text({ body: 'the key is sk-1234, local' }), author: AGENT }, T0 + 3);
    expect(side.made).toBe(true);
    // One upload holds the memory's text with no memory named (a file that was not matched), one names it, and one is unrelated.
    const holds = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'copy.md', content: secret }, { name: 'fine.md', content: text({ name: 'Fine', body: 'fine' }) }] }, T0 + 4);
    const names = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'pause', items: [{ name: 'm.md', memoryId: m1.id, content: text({ name: 'Edited', body: 'edited' }) }] }, T0 + 4);
    const unrelated = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'u.md', content: text({ name: 'Unrelated too', body: 'u' }) }] }, T0 + 4);
    expect(await versionIds(s, m1.id)).toHaveLength(3);
    await s.brain.purgeExposedSecret(m1.id, ED, T0 + 5);
    // No version is left, the mirror base included, and nothing holds the text.
    expect(await versionIds(s, m1.id)).toEqual([]);
    expect(await s.brain.memoryVersion(m1.versionId!)).toBeUndefined();
    expect(await s.brain.memoryVersion(m2.versionId!)).toBeUndefined();
    expect(await s.brain.memoryVersion(side.conflict.sideVersion)).toBeUndefined();
    expect(await s.brain.conflictsOf(m1.id)).toEqual([]);
    expect((await s.brain.syncUpload(holds.id))!.items.map((i) => i.name)).toEqual(['fine.md']);
    expect(await s.brain.syncUpload(names.id)).toBeUndefined();
    expect((await s.brain.syncUpload(unrelated.id))!.items.map((i) => i.name)).toEqual(['u.md']);
    // The other memory keeps its version and its mirror, and this memory's mirror keeps no text, only the id its sync deletes the file by.
    expect(await versionIds(s, other.id)).toEqual([other.versionId]);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 6)).map((r) => [r.memoryId === m1.id, r.state, r.baseHash === null])).toEqual(
      [m1.id, other.id].sort((x, y) => x.localeCompare(y)).map((id) => (id === m1.id ? [true, 'deleted', true] : [false, 'active', false])),
    );
    // The two uploads that are left go with their week.
    expect(await s.brain.sweepBrain(T0 + 5 + 7 * DAY_MS + 5)).toMatchObject({ uploads: 2 });
  });

  onEachAdapter(o, 'an upload keeps the ids of the resources of a file, so the hash of the file is the hash of the version it was made from (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id, { resources: [{ name: 'notes', description: 'about it', content: 'one\ntwo' }] });
    const saved = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'pause', items: [{ name: 'a.md', memoryId: m.id, content: m.current!.content }] }, T0 + 1);
    const item = (await s.brain.syncUpload(saved.id))!.items[0]!;
    expect(item.content.resources).toEqual(m.current!.content.resources);
    expect(item.hash).toBe(m.current!.hash);
    // A resource the file has no id for yet is hashed with an empty id, as a reporter hashes it, so the person's approval of the file matches the file's hash and not the ids the server makes for the stored copy.
    const unnamed = { ...text(), resources: [{ name: 'notes', description: '', content: 'one' }] };
    const listed = (await s.brain.syncUpload((await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'd.md', content: unnamed }] }, T0 + 1)).id))!.items[0]!;
    expect(listed.hash).toBe(contentHash({ ...unnamed, tags: [], resources: [{ id: '', name: 'notes', description: '', content: 'one' }] }));
    expect(listed.content.resources[0]!.id).not.toBe('');
    // A resource the memory never had is no reason to refuse a list for a person to read: it is kept as the file has it, and a text over a limit still is refused.
    const stale = { ...m.current!.content, resources: [{ id: 'gone-resource', name: 'old', description: '', content: 'x' }] };
    expect((await s.brain.syncUpload((await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'pause', items: [{ name: 'b.md', memoryId: m.id, content: stale }] }, T0 + 2)).id))!.items[0]!.content.resources).toEqual(stale.resources);
    await refused(s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'pause', items: [{ name: 'c.md', content: { ...stale, resources: [{ ...stale.resources[0]!, content: 'x'.repeat(8_001) }] } }] }, T0 + 3), 'over-limit');
  });

  onEachAdapter(o, 'the local side of a conflict may hold the resources of its base, even one the server removed since, and no other id (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const base = await personal(s, ed.id, { resources: [{ name: 'notes', description: '', content: 'one' }] });
    const res = base.current!.content.resources[0]!;
    // The server saved a version with no resources, and the file was made from the base, which had one.
    await edit(s, base, 'Use spaces.', T0 + 1);
    const local = { ...text({ body: 'Use tabs, and more.' }), resources: [{ ...res, content: 'one\ntwo' }] };
    const opened = await s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: local, author: AGENT }, T0 + 2);
    expect((await s.brain.memoryVersion(opened.conflict.sideVersion))!.content.resources).toEqual(local.resources);
    await refused(s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: { ...local, resources: [{ ...res, id: 'nope' }] }, author: AGENT }, T0 + 3), 'invalid');
    // A file with a resource that has no id yet is the same text each time it is sent, though the server makes an id for each copy: the same conflict again, not a new side every sync.
    const fresh = { ...local, resources: [...local.resources, { name: 'more', description: '', content: 'new' }] };
    const first = await s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: fresh, author: AGENT }, T0 + 4);
    expect(first.made).toBe(true);
    const again = await s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: fresh, author: AGENT }, T0 + 5);
    expect(again).toEqual({ made: false, conflict: first.conflict });
    // The reporter reads the side and calls its new resource by the id the side gave it, and a file that changes again is sent with that id: it is the side's own, so it is known.
    const sideRes = (await s.brain.memoryVersion(first.conflict.sideVersion))!.content.resources;
    const learned = { ...fresh, resources: [...local.resources, { ...sideRes[1]!, content: 'new, and edited' }] };
    const next = await s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: learned, author: AGENT }, T0 + 6);
    expect(next.made).toBe(true);
    expect((await s.brain.memoryVersion(next.conflict.sideVersion))!.content.resources.map((r) => [r.id, r.content])).toEqual([[res.id, 'one\ntwo'], [sideRes[1]!.id, 'new, and edited']]);
  });

  onEachAdapter(o, 'a conflict settled after the server lost the folder\'s mirrors (a restored database) makes the mirror at the stored side, so the same file does not open another conflict (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const base = await personal(s, ed.id);
    await edit(s, base, 'Use spaces.', T0 + 1);
    const opened = await s.brain.openConflict({ ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: text({ body: 'Use tabs, and more.' }), author: AGENT }, T0 + 2);
    expect(await s.brain.mirrorsOf(FOLDER, T0 + 3)).toEqual([]);
    const resolved = await s.brain.resolveConflict(opened.conflict.id, 'server', ED, T0 + 4);
    // The mirror is there, at the stored side, as if it had been all along: the file is the same as its base and the server changed.
    expect(await s.brain.mirrorsOf(FOLDER, T0 + 5)).toEqual([
      expect.objectContaining({ ...FOLDER, memoryId: base.id, baseVersion: opened.conflict.sideVersion, conflictId: null, syncedAt: T0 + 4, state: 'active', currentVersion: resolved.memory.versionId }),
    ]);
  });

  onEachAdapter(o, 'a conflict keeps the local side on a side branch and leaves the memory as it is, and a person settles it with a version of two parents that moves the mirror\'s base to that side (#1408, SPEC 13.5)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const shop = await s.projects.create('shop', T0);
    const base = await personal(s, ed.id);
    await s.brain.setMirrors(FOLDER, [{ memoryId: base.id, baseVersion: base.versionId! }], ed.id, T0);
    const server = await edit(s, base, 'Use spaces.', T0 + 1);
    const input = { ...FOLDER, memoryId: base.id, ownerId: ed.id, baseVersion: base.versionId!, content: text({ body: 'Use tabs, and more.' }), author: AGENT };
    const opened = await s.brain.openConflict(input, T0 + 2);
    expect(opened).toEqual({ made: true, conflict: { ...FOLDER, id: expect.stringMatching(/^[0-9a-f-]{36}$/), memoryId: base.id, baseVersion: base.versionId, sideVersion: expect.any(String), serverVersion: server.versionId, createdAt: T0 + 2, resolvedAt: null, resolution: null, resolvedVersion: null } });
    const side = (await s.brain.memoryVersion(opened.conflict.sideVersion))!;
    // The side's parent is the base, it is a version of the memory and is not the memory's current one, which is as it was.
    expect(side).toMatchObject({ memoryId: base.id, parentId: base.versionId, parent2Id: null, authorKind: 'agent', content: { body: 'Use tabs, and more.' } });
    const unchanged = (await s.brain.memoryView(base.id))!;
    expect(unchanged).toMatchObject({ versionId: server.versionId, rev: server.rev, lastChange: server.lastChange, updatedAt: T0 + 1 });
    expect(unchanged.current!.content.body).toBe('Use spaces.');
    expect(await s.brain.conflictsOf(base.id)).toEqual([opened.conflict]);
    expect((await s.brain.mirrorsOf(FOLDER, T0 + 3))[0]).toMatchObject({ conflictId: opened.conflict.id, baseVersion: base.versionId });
    // The same file again adds nothing. A file that changed again replaces the side, in the same conflict, and the old side goes.
    expect(await s.brain.openConflict(input, T0 + 4)).toEqual({ made: false, conflict: opened.conflict });
    const again = await s.brain.openConflict({ ...input, content: text({ body: 'Use tabs, and even more.' }) }, T0 + 5);
    expect(again).toMatchObject({ made: true, conflict: { id: opened.conflict.id, createdAt: T0 + 5 } });
    expect(again.conflict.sideVersion).not.toBe(opened.conflict.sideVersion);
    expect(await s.brain.memoryVersion(opened.conflict.sideVersion)).toBeUndefined();
    // While it is open, the version cap and the sweep do not remove the side, though it is old and the cap is one.
    await s.brain.sweepBrain(T0 + 60 * DAY_MS, { limits: { versionsPerMemory: 1 } });
    expect(await s.brain.memoryVersion(again.conflict.sideVersion)).toBeDefined();
    // Refused: no conflict when the base is the current version, or the text is the server's, or the memory is a project's or another person's.
    await refused(s.brain.openConflict({ ...input, baseVersion: server.versionId! }, T0 + 6), 'invalid');
    await refused(s.brain.openConflict({ ...input, content: text({ body: 'Use spaces.' }) }, T0 + 6), 'invalid');
    const project = await s.brain.createMemory({ kind: 'project', projectId: shop.id, content: text({ type: 'project' }), author: AGENT }, T0);
    await refused(s.brain.openConflict({ ...input, memoryId: project.id, baseVersion: project.versionId! }, T0 + 6), 'invalid');
    await refused(s.brain.openConflict({ ...input, ownerId: dana.id }, T0 + 6), 'invalid');
    await refused(s.brain.openConflict({ ...input, baseVersion: 'nope' }, T0 + 6), 'invalid');
    // The person chooses the local side. The new version's parents are the server's current version and the stored side, its text is the side's, and the memory is at it.
    const againSide = (await s.brain.memoryVersion(again.conflict.sideVersion))!;
    const resolved = await s.brain.resolveConflict(again.conflict.id, 'local', ED, T0 + 10);
    expect(resolved.conflict).toMatchObject({ id: again.conflict.id, resolvedAt: T0 + 10, resolution: 'local', resolvedVersion: resolved.memory.versionId });
    expect(resolved.memory).toMatchObject({ rev: server.rev + 1, updatedAt: T0 + 10, current: { parentId: server.versionId, parent2Id: again.conflict.sideVersion, authorKind: 'person', content: { body: 'Use tabs, and even more.' } } });
    // The conflicted mirror's base is now the stored side, so its next sync finds the file the same as its base and the server changed: a fast-forward. The conflict is closed.
    const mirror = (await s.brain.mirrorsOf(FOLDER, T0 + 11))[0]!;
    expect(mirror).toMatchObject({ baseVersion: again.conflict.sideVersion, conflictId: null, syncedAt: T0, currentVersion: resolved.memory.versionId });
    expect(mirror.baseHash).toBe(againSide.hash);
    expect(mirror.currentHash).toBe((await s.brain.memoryVersion(resolved.memory.versionId!))!.hash);
    await refused(s.brain.resolveConflict(again.conflict.id, 'server', ED, T0 + 12), 'invalid');
    await refused(s.brain.resolveConflict('nope', 'server', ED, T0 + 12), 'not-found');
    // Choosing the server's text still makes the version with two parents, with the server's text, and a text of the person's own is checked and kept as written.
    const m2 = await edit(s, resolved.memory, 'third', T0 + 13);
    const c2 = await s.brain.openConflict({ ...input, baseVersion: resolved.memory.versionId!, content: text({ body: 'local third' }) }, T0 + 14);
    const kept = await s.brain.resolveConflict(c2.conflict.id, 'server', ED, T0 + 15);
    expect(kept.conflict.resolution).toBe('server');
    expect(kept.memory.current).toMatchObject({ parentId: m2.versionId, parent2Id: c2.conflict.sideVersion, content: { body: 'third' } });
    const m3 = await s.brain.openConflict({ ...input, baseVersion: resolved.memory.versionId!, content: text({ body: 'local fourth' }) }, T0 + 16);
    const merged = await s.brain.resolveConflict(m3.conflict.id, { content: text({ body: 'merged\u0000 text' }) }, ED, T0 + 17);
    expect(merged.conflict.resolution).toBe('merged');
    expect(merged.memory.current).toMatchObject({ parentId: kept.memory.versionId, parent2Id: m3.conflict.sideVersion, content: { body: 'merged text' } });
    expect((await s.brain.conflictsOf(base.id)).map((c) => c.resolution)).toEqual(['local', 'server', 'merged']);
    // A merged text is held to the rules of a memory: a Global one is of type user or feedback.
    const glob = await personal(s, ed.id, { type: 'user' });
    const globServer = await edit(s, glob, 'g2', T0 + 20);
    const gc = await s.brain.openConflict({ ...input, memoryId: glob.id, baseVersion: glob.versionId!, content: text({ type: 'user', body: 'g3' }) }, T0 + 21);
    await refused(s.brain.resolveConflict(gc.conflict.id, { content: text({ type: 'project', body: 'g4' }) }, ED, T0 + 22), 'invalid');
    expect((await s.brain.memoryView(glob.id))!.versionId).toBe(globServer.versionId);
    // A memory in the trash is restored before its conflict is settled.
    await s.brain.trashMemory(glob.id, ED, T0 + 23);
    await refused(s.brain.resolveConflict(gc.conflict.id, 'server', ED, T0 + 24), 'not-found');
    // A resolved conflict is kept 30 days and then swept.
    expect(await s.brain.sweepBrain(T0 + 10 + 30 * DAY_MS)).toMatchObject({ conflicts: 0 });
    expect(await s.brain.sweepBrain(T0 + 18 + 30 * DAY_MS)).toMatchObject({ conflicts: 3 });
    expect(await s.brain.conflictsOf(base.id)).toEqual([]);
  });

  onEachAdapter(o, 'the set a folder mirrors is the owner\'s own personal memories of its project and, only when asked, their Global ones, never a project memory, a trashed one or another person\'s, and a version names its memory (#1408)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const shop = await s.projects.create('shop', T0);
    const blog = await s.projects.create('blog', T0);
    const inShop = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: shop.id, content: text({ name: 'In shop' }), author: AGENT }, T0);
    await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: blog.id, content: text({ name: 'In blog' }), author: AGENT }, T0);
    const global = await personal(s, ed.id, { type: 'user', name: 'Global one' });
    const trashed = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: shop.id, content: text({ name: 'Gone' }), author: AGENT }, T0);
    await s.brain.trashMemory(trashed.id, ED, T0 + 1);
    await s.brain.createMemory({ kind: 'project', projectId: shop.id, content: text({ name: 'Project one', type: 'project' }), author: AGENT }, T0);
    await s.brain.createMemory({ kind: 'personal', ownerId: dana.id, projectId: shop.id, content: text({ name: 'Danas' }), author: AGENT }, T0);
    const hashOf = async (m: MemoryView): Promise<string> => (await s.brain.memoryVersion(m.versionId!))!.hash;
    expect(await s.brain.syncSet(ed.id, shop.id, false)).toEqual([{ memoryId: inShop.id, versionId: inShop.versionId, hash: await hashOf(inShop), name: 'In shop', state: 'active', projectId: shop.id, pinned: false }]);
    const withGlobal = await s.brain.syncSet(ed.id, shop.id, true);
    expect(withGlobal.map((i) => i.name).sort((x, y) => x.localeCompare(y))).toEqual(['Global one', 'In shop']);
    expect(withGlobal.find((i) => i.memoryId === global.id)).toMatchObject({ projectId: null, versionId: global.versionId });
    // A folder with no project mirrors the Global memories when asked, and nothing otherwise.
    expect((await s.brain.syncSet(ed.id, null, true)).map((i) => i.name)).toEqual(['Global one']);
    expect(await s.brain.syncSet(ed.id, null, false)).toEqual([]);
    // A flagged memory is in the set, with its state.
    await s.brain.flagMemory(inShop.id, true, T0 + 2);
    expect((await s.brain.syncSet(ed.id, shop.id, false))[0]).toMatchObject({ state: 'flagged' });
    // The current version moves with a save.
    const saved = await edit(s, inShop, 'newer', T0 + 3);
    expect((await s.brain.syncSet(ed.id, shop.id, false))[0]).toMatchObject({ versionId: saved.versionId, hash: await hashOf(saved) });
    await expect(s.brain.syncSet(0, null, false)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.syncSet(ed.id, 0, false)).rejects.toMatchObject({ code: 'invalid' });
    expect(await s.brain.memoryOfVersion(inShop.versionId!)).toBe(inShop.id);
    expect(await s.brain.memoryOfVersion('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  onEachAdapter(o, 'a person lists their own waiting uploads, oldest first with their files, and no one else\'s (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brain.syncUploadsOf(ed.id)).toEqual([]);
    const first = await s.brain.saveSyncUpload({ ...FOLDER, personId: ed.id, kind: 'import', items: [{ name: 'a.md', scan: 'aws-key', content: text() }, { name: 'b.md', content: text({ name: 'Second' }) }] }, T0);
    const second = await s.brain.saveSyncUpload({ ...FOLDER, folderId: 'folder-2', personId: ed.id, kind: 'pause', items: [{ name: 'c.md', content: text({ name: 'Third' }) }] }, T0 + 1);
    await s.brain.saveSyncUpload({ ...FOLDER, personId: dana.id, kind: 'import', items: [{ name: 'd.md', content: text({ name: 'Fourth' }) }] }, T0 + 2);
    await s.brain.approveSyncUpload(first.id, [1]);
    const mine = await s.brain.syncUploadsOf(ed.id);
    expect(mine.map((u) => [u.id, u.kind, u.folderId, u.createdAt, u.personId])).toEqual([[first.id, 'import', 'folder-1', T0, ed.id], [second.id, 'pause', 'folder-2', T0 + 1, ed.id]]);
    expect(mine[0]!.items.map((i) => [i.pos, i.name, i.scan, i.approved])).toEqual([[0, 'a.md', 'aws-key', false], [1, 'b.md', null, true]]);
    expect(mine[0]!.items[1]!.content).toMatchObject({ name: 'Second', body: 'Use tabs.' });
    expect((await s.brain.syncUploadsOf(dana.id)).map((u) => u.items[0]!.name)).toEqual(['d.md']);
    await s.brain.deleteSyncUpload(first.id);
    expect((await s.brain.syncUploadsOf(ed.id)).map((u) => u.id)).toEqual([second.id]);
    await expect(s.brain.syncUploadsOf(0)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'a folder a reporter planned a sync for is kept with its label and the person\'s choices, which a later plan leaves alone, and a folder the reporter says is gone is marked so (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const shop = await s.projects.create('shop', T0);
    const note = (over: Partial<SyncFolderNote> = {}): SyncFolderNote => ({ label: 'The shop memory folder', files: 4, present: true, projectId: null, missing: [], ...over });
    expect(await s.brain.syncFoldersOf(ed.id)).toEqual([]);
    expect(await s.brain.syncFolder(FOLDER)).toBeUndefined();
    const first = await s.brain.noteSyncFolder(FOLDER, ed.id, note({ projectId: shop.id }), T0);
    expect(first).toEqual({ ...FOLDER, personId: ed.id, label: 'The shop memory folder', files: 4, present: true, seenProjectId: shop.id, projectId: null, includeGlobal: false, pinnedOnly: false, settingsAt: null, adoptFrom: null, first: { leftFiles: [], leftMemories: [], rewrite: [], asFile: [], applied: false }, seenAt: T0 });
    // The person's choices are theirs: a plan again changes only what the reporter saw.
    const set = await s.brain.setSyncFolder(ed.id, FOLDER, { projectId: shop.id, includeGlobal: true, pinnedOnly: true }, T0 + 1);
    expect(set).toMatchObject({ projectId: shop.id, includeGlobal: true, pinnedOnly: true, settingsAt: T0 + 1 });
    const again = await s.brain.noteSyncFolder(FOLDER, ed.id, note({ label: 'Renamed', files: 5 }), T0 + 2);
    expect(again).toMatchObject({ label: 'Renamed', files: 5, seenProjectId: null, projectId: shop.id, includeGlobal: true, pinnedOnly: true, settingsAt: T0 + 1, seenAt: T0 + 2 });
    expect(await s.brain.setSyncFolder(ed.id, FOLDER, { pinnedOnly: false }, T0 + 3)).toMatchObject({ projectId: shop.id, includeGlobal: true, pinnedOnly: false });
    expect(await s.brain.setSyncFolder(ed.id, FOLDER, { projectId: null }, T0 + 4)).toMatchObject({ projectId: null });
    // A folder that is another person's, or not there, is not found; the project is a whole id.
    await refused(s.brain.setSyncFolder(dana.id, FOLDER, { includeGlobal: true }, T0), 'not-found');
    await refused(s.brain.setSyncFolder(ed.id, { ...FOLDER, folderId: 'nope' }, { includeGlobal: true }, T0), 'not-found');
    await refused(s.brain.setSyncFolder(ed.id, FOLDER, { projectId: 0 }, T0), 'invalid');
    // The other folders of the harness the reporter says are gone are marked, only the person's own and only once.
    const other: MirrorFolder = { ...FOLDER, folderId: 'folder-2' };
    await s.brain.noteSyncFolder(other, ed.id, note({ label: 'Another' }), T0 + 5);
    await s.brain.noteSyncFolder(FOLDER, ed.id, note({ missing: ['folder-2', 'folder-1', 'unknown'] }), T0 + 6);
    expect((await s.brain.syncFolder(other))!.present).toBe(false);
    expect((await s.brain.syncFolder(FOLDER))!.present).toBe(true);
    expect((await s.brain.syncFoldersOf(ed.id)).map((f) => [f.folderId, f.label])).toEqual([['folder-2', 'Another'], ['folder-1', 'The shop memory folder']]);
    expect(await s.brain.syncFoldersOf(dana.id)).toEqual([]);
    // A folder row that another person's reporter key had is not theirs once the reporter belongs to someone else.
    const taken = await s.brain.noteSyncFolder(FOLDER, dana.id, note({ label: 'Danas' }), T0 + 7);
    expect(taken).toMatchObject({ personId: dana.id, label: 'Danas', includeGlobal: false, settingsAt: null });
    expect(await s.brain.syncFoldersOf(ed.id)).toHaveLength(1);
    await refused(s.brain.noteSyncFolder(FOLDER, ed.id, note({ files: -1 }), T0), 'invalid');
    await refused(s.brain.noteSyncFolder(FOLDER, ed.id, note({ projectId: 0 }), T0), 'invalid');
    expect((await s.brain.noteSyncFolder(FOLDER, ed.id, note({ label: '   ' }), T0 + 8)).label).toBe('A memory folder');
  });

  onEachAdapter(o, 'a folder that moved is re-linked: its mirrors, conflicts, uploads and choices go to the new folder, which is told to take over the old one\'s state until it says it did (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const note: SyncFolderNote = { label: 'The shop memory folder', files: 2, present: true, projectId: null, missing: [] };
    const old = FOLDER;
    const fresh: MirrorFolder = { ...FOLDER, folderId: 'folder-2' };
    await s.brain.noteSyncFolder(old, ed.id, note, T0);
    await s.brain.noteSyncFolder(fresh, ed.id, { ...note, label: 'The shop-new memory folder' }, T0);
    await s.brain.setSyncFolder(ed.id, old, { includeGlobal: true, pinnedOnly: true }, T0 + 1);
    const m = await personal(s, ed.id);
    await s.brain.setMirrors(old, [{ memoryId: m.id, baseVersion: m.versionId! }], ed.id, T0);
    const up = await s.brain.saveSyncUpload({ ...old, personId: ed.id, kind: 'import', items: [{ name: 'a.md', content: text() }] }, T0);
    await refused(s.brain.relinkSyncFolder(ed.id, old.reporterKey, old.harness, 'folder-1', 'folder-1', T0), 'invalid');
    await refused(s.brain.relinkSyncFolder(dana.id, old.reporterKey, old.harness, 'folder-1', 'folder-2', T0), 'not-found');
    await refused(s.brain.relinkSyncFolder(ed.id, old.reporterKey, old.harness, 'folder-1', 'nope', T0), 'not-found');
    const moved = await s.brain.relinkSyncFolder(ed.id, old.reporterKey, old.harness, 'folder-1', 'folder-2', T0 + 2);
    expect(moved).toMatchObject({ folderId: 'folder-2', includeGlobal: true, pinnedOnly: true, settingsAt: T0 + 1, adoptFrom: 'folder-1', label: 'The shop-new memory folder' });
    expect(await s.brain.syncFolder(old)).toBeUndefined();
    expect((await s.brain.mirrorsOf(fresh, T0 + 3)).map((r) => r.memoryId)).toEqual([m.id]);
    expect(await s.brain.mirrorsOf(old, T0 + 3)).toEqual([]);
    expect(await s.brain.syncUpload(up.id)).toMatchObject({ folderId: 'folder-2' });
    // The reporter taking the state over ends it, and only for the folder it names.
    expect((await s.brain.noteSyncFolder(fresh, ed.id, { ...note, adopted: 'other' }, T0 + 4)).adoptFrom).toBe('folder-1');
    expect((await s.brain.noteSyncFolder(fresh, ed.id, { ...note, adopted: 'folder-1' }, T0 + 5)).adoptFrom).toBeNull();
    // A folder that syncs already cannot take another's place.
    await s.brain.noteSyncFolder(old, ed.id, note, T0 + 6);
    await refused(s.brain.relinkSyncFolder(ed.id, old.reporterKey, old.harness, 'folder-1', 'folder-2', T0 + 7), 'invalid');
  });

  onEachAdapter(o, 'a folder set to Pinned only mirrors the memories its owner pinned, and the size of its index is counted for every memory and for the pinned ones (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const shop = await s.projects.create('shop', T0);
    const make = (name: string, projectId: number | null) => s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId, content: text({ name, description: 'About it' }), author: AGENT }, T0);
    const a = await make('First', shop.id);
    const b = await make('Second', shop.id);
    const g = await make('Global one', null);
    await s.brain.pinMemory(b.id, true, T0 + 1);
    await s.brain.pinMemory(g.id, true, T0 + 1);
    const byId = (x: [string, boolean], y: [string, boolean]): number => x[0].localeCompare(y[0]);
    expect((await s.brain.syncSet(ed.id, shop.id, false)).map((i): [string, boolean] => [i.memoryId, i.pinned]).sort(byId)).toEqual(([[a.id, false], [b.id, true]] as [string, boolean][]).sort(byId));
    expect((await s.brain.syncSet(ed.id, shop.id, false, true)).map((i) => i.memoryId)).toEqual([b.id]);
    expect((await s.brain.syncSet(ed.id, shop.id, true, true)).map((i) => i.memoryId).sort((x, y) => x.localeCompare(y))).toEqual([b.id, g.id].sort((x, y) => x.localeCompare(y)));
    expect(await s.brain.syncSet(ed.id, shop.id, false, false)).toHaveLength(2);
    // `- [First](First.md) - About it` and a newline is 31 bytes, `Second` 33 and `Global one` 41.
    expect(await s.brain.syncIndexSize(ed.id, shop.id, false)).toEqual({ all: { files: 2, bytes: 31 + 33 }, pinned: { files: 1, bytes: 33 } });
    expect(await s.brain.syncIndexSize(ed.id, shop.id, true)).toEqual({ all: { files: 3, bytes: 31 + 33 + 41 }, pinned: { files: 2, bytes: 33 + 41 } });
    expect(await s.brain.syncIndexSize(ed.id, null, false)).toEqual({ all: { files: 0, bytes: 0 }, pinned: { files: 0, bytes: 0 } });
    await expect(s.brain.syncIndexSize(0, null, false)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'a merge a sync made by itself leaves a notice until its person looks at it or the memory moves on, and only its owner clears it (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const m = await personal(s, ed.id);
    const saved = await edit(s, m, 'Merged body.', T0 + 1);
    expect(await s.brain.mergeNoticesOf(ed.id)).toEqual([]);
    await s.brain.noteMergeNotice(m.id, saved.versionId!, T0 + 2);
    await s.brain.noteMergeNotice(m.id, saved.versionId!, T0 + 3);
    expect(await s.brain.mergeNoticesOf(ed.id)).toEqual([{ memoryId: m.id, versionId: saved.versionId, createdAt: T0 + 3 }]);
    expect(await s.brain.mergeNoticesOf(dana.id)).toEqual([]);
    // A newer version carries no notice about the older, and a memory in the trash has none.
    const next = await edit(s, saved, 'Another body.', T0 + 4);
    expect(await s.brain.mergeNoticesOf(ed.id)).toEqual([]);
    await s.brain.noteMergeNotice(m.id, next.versionId!, T0 + 5);
    expect(await s.brain.mergeNoticesOf(ed.id)).toHaveLength(1);
    await refused(s.brain.clearMergeNotice(dana.id, m.id), 'not-found');
    await refused(s.brain.clearMergeNotice(ed.id, GONE), 'not-found');
    expect(await s.brain.clearMergeNotice(ed.id, m.id)).toBe(true);
    expect(await s.brain.clearMergeNotice(ed.id, m.id)).toBe(false);
    await s.brain.noteMergeNotice(m.id, next.versionId!, T0 + 6);
    await s.brain.trashMemory(m.id, ED, T0 + 7);
    expect(await s.brain.mergeNoticesOf(ed.id)).toEqual([]);
  });

  onEachAdapter(o, 'a person asks a reporter to list its memory files once, asking again renews the ask, and it ends when the reporter did or the person took it back (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brain.importAskOf('laptop')).toBeUndefined();
    expect(await s.brain.askImport(ed.id, 'laptop', T0)).toEqual({ reporterKey: 'laptop', personId: ed.id, askedAt: T0 });
    expect(await s.brain.askImport(ed.id, 'laptop', T0 + 1)).toEqual({ reporterKey: 'laptop', personId: ed.id, askedAt: T0 + 1 });
    await s.brain.askImport(ed.id, 'desk', T0 + 2);
    await s.brain.askImport(dana.id, 'danas', T0 + 3);
    expect(await s.brain.importAskOf('laptop')).toEqual({ reporterKey: 'laptop', personId: ed.id, askedAt: T0 + 1 });
    expect((await s.brain.importAsksOf(ed.id)).map((a) => a.reporterKey)).toEqual(['desk', 'laptop']);
    expect(await s.brain.clearImportAsk('laptop')).toBe(true);
    expect(await s.brain.clearImportAsk('laptop')).toBe(false);
    expect(await s.brain.importAskOf('laptop')).toBeUndefined();
    expect((await s.brain.importAsksOf(dana.id)).map((a) => a.reporterKey)).toEqual(['danas']);
    await expect(s.brain.askImport(0, 'laptop', T0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.askImport(ed.id, '', T0)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'a person lists the open conflicts of their own active memories, oldest first, and a settled one, a trashed memory and another person\'s are left out (#1411)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brain.openConflictsOf(ed.id)).toEqual([]);
    const a = await personal(s, ed.id);
    const b = await personal(s, ed.id, { name: 'Second' });
    const c = await personal(s, ed.id, { name: 'Third' });
    const d = await personal(s, dana.id, { name: 'Danas' });
    const open = async (m: MemoryView, owner: number, at: number) => {
      await s.brain.setMirrors(FOLDER, [{ memoryId: m.id, baseVersion: m.versionId! }], owner, at);
      await edit(s, m, 'Server side.', at + 1);
      return (await s.brain.openConflict({ ...FOLDER, memoryId: m.id, ownerId: owner, baseVersion: m.versionId!, content: text({ name: m.current!.content.name, body: 'Local side.' }), author: AGENT }, at + 2)).conflict;
    };
    const ca = await open(a, ed.id, T0);
    const cb = await open(b, ed.id, T0 + 10);
    const cc2 = await open(c, ed.id, T0 + 20);
    await open(d, dana.id, T0 + 30);
    expect((await s.brain.openConflictsOf(ed.id)).map((x) => [x.id, x.name])).toEqual([[ca.id, 'Prefer tabs'], [cb.id, 'Prefer tabs'], [cc2.id, 'Prefer tabs']]);
    await s.brain.resolveConflict(ca.id, 'server', ED, T0 + 40);
    await s.brain.trashMemory(c.id, ED, T0 + 41);
    expect((await s.brain.openConflictsOf(ed.id)).map((x) => x.id)).toEqual([cb.id]);
    expect((await s.brain.openConflictsOf(dana.id)).length).toBe(1);
    await expect(s.brain.openConflictsOf(0)).rejects.toMatchObject({ code: 'invalid' });
  });
}
