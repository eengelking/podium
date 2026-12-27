// Contract cases for the memory of the brain (#1397, SPEC 13.2 and 13.9, DECISIONS 82): a memory is a person's or the project's, its text is in versions with their tags, resources and references,
// a change writes its random id and the change counter, the states move between active, flagged, trashed and a tombstone, retention is applied by a sweep in bounded batches, a person's delete
// takes their personal memories and their stored queries and leaves the project's alone, and an exposed secret is purged at once. The expected values are written out, so each runs on every
// adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { GAPS, interleaved } from './contractTx.js';
import { DAY_MS, type BrainActor, type BrainContentIn, type MemoryView, type NewMemory } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const WHY = 'it does not fit our rules';
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string, limit?: string) => expect(p).rejects.toMatchObject(limit ? { code, limit } : { code });
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [], ...over });
const personal = (s: Storage, ownerId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: text(), author: AGENT, ...over }, now);
const project = (s: Storage, projectId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'project', projectId, content: text({ type: 'project' }), author: AGENT, ...over }, now);
/** The version a memory is at, which a save names. */
const at = (m: MemoryView): string => m.versionId!;
/** A save with a new body, which makes a new version. */
const edit = (s: Storage, m: MemoryView, body: string, now: number, limits?: { versionsPerMemory: number }) =>
  s.brain.saveMemory(m.id, { version: at(m), content: text({ body }), author: AGENT }, now, limits);

export function brainCases(o: Openers): void {
  onEachAdapter(o, 'a memory is made with its first version, tags, resources and the references of its text, a random change id and the change counter (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const body = 'See server/src/x.ts and #12, also https://example.com/a.';
    const m = await personal(s, ed.id, { content: text({ body, tags: ['B-tag', 'a-tag', 'b-tag'], resources: [{ name: 'r1', description: 'd', content: 'c' }] }) });
    expect(m).toMatchObject({ kind: 'personal', ownerId: ed.id, projectId: null, type: 'feedback', state: 'active', writtenBy: 'agent:7', writtenByName: 'worker', rev: 1, createdAt: T0, updatedAt: T0, lastUsed: null, deletedAt: null, sourceMemory: null });
    expect(m.current).toMatchObject({ parentId: null, parent2Id: null, authorKind: 'agent', authorId: '7', authorName: 'worker', t: T0, id: m.versionId });
    expect(m.current!.content).toMatchObject({ type: 'feedback', name: 'Prefer tabs', description: 'When editing', body, tags: ['a-tag', 'b-tag'] });
    expect(m.current!.content.resources).toEqual([{ id: expect.stringMatching(UUID), name: 'r1', description: 'd', content: 'c' }]);
    expect(m.current!.references).toEqual([{ kind: 'path', value: 'server/src/x.ts' }, { kind: 'issue', value: '12' }, { kind: 'url', value: 'https://example.com/a' }]);
    expect([m.id, m.versionId, m.lastChange].every((id) => UUID.test(id!))).toBe(true);
    expect(new Set([m.id, m.versionId, m.lastChange]).size).toBe(3);
    expect(await s.brain.changeKnown(m.lastChange)).toBe(true);
    expect(await s.brain.changeKnown('not-a-change')).toBe(false);
    expect(await s.brain.memoryView(m.id)).toEqual(m);
    expect(await s.brain.memoryView('nope')).toBeUndefined();
    // Another memory has a change of its own.
    const other = await personal(s, ed.id);
    expect(other.lastChange).not.toBe(m.lastChange);
  });

  onEachAdapter(o, 'the references of a version are derived from its name, description, body and resources, stored in a normal form, and each version has its own (#1429)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id, {
      content: text({ name: 'Notes on ./a/name.ts', description: 'See PR #7', body: 'Open https://GitHub.com/o/r/pull/9/ and b/body.ts:12.', resources: [{ name: 'r1', description: 'd', content: 'c/res.md' }] }),
    });
    const refs = (v: { references: { kind: string; value: string }[] }) => v.references.map((r) => `${r.kind}:${r.value}`);
    expect(refs(m.current!)).toEqual(['path:a/name.ts', 'issue:7', 'url:https://github.com/o/r/pull/9', 'issue:9', 'path:b/body.ts', 'path:c/res.md']);
    const next = (await edit(s, m, 'Now only z/new.ts.', T0 + 1)).memory;
    expect(refs(next.current!)).toEqual(['path:z/new.ts']);
    expect(refs((await s.brain.memoryView(m.id))!.current!)).toEqual(refs(next.current!));
    // A tag and the type are not text.
    const tagged = await personal(s, ed.id, { content: text({ name: 'plain', description: '', body: 'plain', tags: ['x'] }) });
    expect(tagged.current!.references).toEqual([]);
  });

  onEachAdapter(o, 'a save makes a version over the one the writer saw, keeps a resource by its id, makes none for the same content and refuses a stale one (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id, { content: text({ resources: [{ name: 'r1', description: 'd', content: 'c' }] }) });
    const r1 = m.current!.content.resources[0]!;
    const next = text({ name: 'Prefer tabs 2', resources: [{ id: r1.id, name: 'r1 renamed', description: 'd', content: 'c' }, { name: 'r2', description: '', content: 'two' }] });
    const saved = await s.brain.saveMemory(m.id, { version: at(m), content: next, author: ADMIN, approvedBy: ADMIN }, T0 + 10);
    expect(saved.changed).toBe(true);
    expect(saved.memory).toMatchObject({ rev: 2, updatedAt: T0 + 10, approvedBy: 'person:1', approvedAt: T0 + 10 });
    expect(saved.memory.lastChange).not.toBe(m.lastChange);
    expect(saved.memory.versionId).not.toBe(m.versionId);
    expect(saved.memory.current).toMatchObject({ parentId: m.versionId, authorKind: 'person', authorId: '1', approvedBy: 'person:1', t: T0 + 10 });
    // The resource keeps its id through a rename, and a new one is given its own.
    expect(saved.memory.current!.content.resources.map((r) => [r.id === r1.id, r.name])).toEqual([[true, 'r1 renamed'], [false, 'r2']]);
    // The same content is not a new version, and a change counter does not move.
    const again = await s.brain.saveMemory(m.id, { version: saved.memory.versionId!, content: { ...next, resources: saved.memory.current!.content.resources }, author: AGENT }, T0 + 20);
    expect(again.changed).toBe(false);
    expect(again.memory).toEqual(saved.memory);
    // A writer who saw the first version is refused, and so is a resource id that is not the memory's.
    await refused(s.brain.saveMemory(m.id, { version: at(m), content: next, author: AGENT }, T0 + 30), 'version-mismatch');
    await refused(s.brain.saveMemory(m.id, { version: saved.memory.versionId!, content: text({ resources: [{ id: 'nope', name: 'x', description: '', content: '' }] }), author: AGENT }, T0 + 30), 'invalid');
    // The same resource id twice in one save is refused the same way on every adapter, not left to the primary key.
    const [dupA, dupB] = saved.memory.current!.content.resources;
    await refused(s.brain.saveMemory(m.id, { version: saved.memory.versionId!, content: text({ resources: [{ ...dupA!, name: 'x1' }, { ...dupA!, name: 'x2' }, dupB!] }), author: AGENT }, T0 + 30), 'invalid');
    await refused(s.brain.saveMemory('nope', { version: 'x', content: next, author: AGENT }, T0 + 30), 'not-found');
    // A merge names a version of the same memory as its second parent.
    const other = await personal(s, ed.id);
    await refused(s.brain.saveMemory(m.id, { version: saved.memory.versionId!, content: text({ body: 'merged' }), author: AGENT, mergedFrom: other.versionId! }, T0 + 40), 'invalid');
    const merged = await s.brain.saveMemory(m.id, { version: saved.memory.versionId!, content: text({ body: 'merged' }), author: AGENT, mergedFrom: m.versionId! }, T0 + 50);
    expect(merged.memory.current).toMatchObject({ parentId: saved.memory.versionId, parent2Id: m.versionId });
    // History, newest first, and one version by its id.
    expect((await s.brain.memoryVersions(m.id)).map((v) => v.id)).toEqual([merged.memory.versionId, saved.memory.versionId, m.versionId]);
    expect((await s.brain.memoryVersion(m.versionId!))?.content.name).toBe('Prefer tabs');
    expect(await s.brain.memoryVersion('nope')).toBeUndefined();
  });

  onEachAdapter(o, 'a personal memory has an owner and a project memory has none, and a Global memory is of type user or feedback only (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    expect(pm).toMatchObject({ kind: 'project', ownerId: null, projectId: alpha.id });
    await refused(project(s, alpha.id, { ownerId: ed.id }), 'invalid');
    await refused(s.brain.createMemory({ kind: 'project', content: text(), author: AGENT }, T0), 'invalid');
    await refused(s.brain.createMemory({ kind: 'personal', projectId: null, content: text(), author: AGENT }, T0), 'invalid');
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: 0, content: text(), author: AGENT }, T0), 'invalid');
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: 0, content: text(), author: AGENT }, T0), 'invalid');
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content: text({ type: 'user', name: '' }), author: AGENT }, T0), 'invalid');
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content: text({ type: 'bogus' as never }), author: AGENT }, T0), 'invalid');
    await expect(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content: text(), author: AGENT }, 1.5)).rejects.toBeInstanceOf(RangeError);
    // Global: personal, no project, user or feedback.
    await refused(personal(s, ed.id, { content: text({ type: 'project' }) }), 'invalid');
    await refused(personal(s, ed.id, { content: text({ type: 'reference' }) }), 'invalid');
    const global = await personal(s, ed.id, { content: text({ type: 'user' }) });
    expect(global).toMatchObject({ kind: 'personal', projectId: null, type: 'user' });
    // A personal memory of a project may be of any type, and a Global one cannot be saved as one that is not user or feedback.
    const inProject = await personal(s, ed.id, { projectId: alpha.id, content: text({ type: 'reference' }) });
    expect(inProject.projectId).toBe(alpha.id);
    await refused(s.brain.saveMemory(global.id, { version: at(global), content: text({ type: 'project' }), author: AGENT }, T0 + 1), 'invalid');
    // Moving: a memory of a project can become Global only when it is user or feedback; a project memory never moves.
    await refused(s.brain.moveMemory(inProject.id, null, T0 + 2), 'invalid');
    expect(await s.brain.moveMemory(global.id, alpha.id, T0 + 3)).toMatchObject({ projectId: alpha.id, rev: 2 });
    expect(await s.brain.moveMemory(global.id, alpha.id, T0 + 4)).toMatchObject({ projectId: alpha.id, rev: 2 });
    expect(await s.brain.moveMemory(global.id, null, T0 + 5)).toMatchObject({ projectId: null, rev: 3 });
    await refused(s.brain.moveMemory(pm.id, null, T0 + 6), 'invalid');
    await refused(s.brain.moveMemory(global.id, 0, T0 + 6), 'invalid');
    await refused(s.brain.moveMemory('nope', null, T0 + 6), 'not-found');
  });

  onEachAdapter(o, 'control characters are stripped from every text field before it is hashed or stored (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const dirty = await personal(s, ed.id, {
      content: text({ name: 'Na\u0000me\u202e x\n', description: 'de\tsc\r\nmore', body: 'a\u0007b\r\nc\u0085d e\tf', tags: ['t\u0000g'], resources: [{ name: 'r\u0001', description: 'x\u0000', content: 'x\u001by' }] }),
    });
    expect(dirty.current!.content).toMatchObject({ name: 'Name x', description: 'de sc  more', body: 'ab\ncde\tf', tags: ['tg'] });
    expect(dirty.current!.content.resources).toMatchObject([{ name: 'r', description: 'x', content: 'xy' }]);
    // The hash is of what is stored: dirty text and its clean twin have one hash.
    const a = await personal(s, ed.id, { content: text({ name: 'Na\u0000me', body: 'a\u0007b' }) });
    const b = await personal(s, ed.id, { content: text({ name: 'Name', body: 'ab' }) });
    expect(a.current!.hash).toBe(b.current!.hash);
    expect(a.current!.hash).toMatch(/^[0-9a-f]{64}$/);
    // And a save of the dirty text over the clean one is the same content.
    expect((await s.brain.saveMemory(b.id, { version: at(b), content: text({ name: 'Na\u0000me', body: 'a\u0007b' }), author: AGENT }, T0 + 1)).changed).toBe(false);
    // A stored query is cleaned too.
    expect(await s.brain.recordQuery({ ownerId: ed.id, t: T0, sessionId: 's1', projectId: null, text: 'find\u0000 it', resultIds: [], ms: 3 })).toMatch(UUID);
  });

  onEachAdapter(o, 'a memory moves between active, flagged and the trash, keeps its text there for the trash window and is restored to the state it had (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    const trashed = await s.brain.trashMemory(m.id, ADMIN, T0 + 5);
    expect(trashed).toMatchObject({ state: 'trashed', trashedAt: T0 + 5, trashedBy: 'person:1', trashedByName: 'Root', rev: 2, versionId: m.versionId });
    // Trashing it again changes nothing, the text is still there, and a trashed memory is not saved over.
    expect(await s.brain.trashMemory(m.id, ADMIN, T0 + 6)).toEqual(trashed);
    expect((await s.brain.memoryView(m.id))!.current!.content.body).toBe('Use tabs.');
    await refused(edit(s, m, 'x', T0 + 7), 'invalid');
    await refused(s.brain.flagMemory(m.id, true, T0 + 7), 'not-found');
    // It is listed with the trash and not among the active.
    expect((await s.brain.listMemories({ ownerId: ed.id })).rows.map((r) => r.state)).toEqual(['trashed']);
    expect((await s.brain.listMemories({ ownerId: ed.id, states: ['active'] })).total).toBe(0);
    // Restored within 30 days, to active.
    const back = await s.brain.restoreMemory(m.id, T0 + 5 + 29 * DAY_MS);
    expect(back).toMatchObject({ state: 'active', trashedAt: null, trashedBy: null, trashedByName: null, rev: 3 });
    // Flagged, trashed and restored is flagged again; clearing a flag that is not set changes nothing.
    expect(await s.brain.flagMemory(m.id, true, T0 + 10)).toMatchObject({ state: 'flagged', rev: 4 });
    expect(await s.brain.flagMemory(m.id, true, T0 + 11)).toMatchObject({ state: 'flagged', rev: 4 });
    await s.brain.trashMemory(m.id, ADMIN, T0 + 12);
    expect(await s.brain.restoreMemory(m.id, T0 + 13)).toMatchObject({ state: 'flagged', rev: 6 });
    expect(await s.brain.flagMemory(m.id, false, T0 + 14)).toMatchObject({ state: 'active', rev: 7 });
    expect(await s.brain.flagMemory(m.id, false, T0 + 15)).toMatchObject({ state: 'active', rev: 7 });
    // Not restorable once the window has ended, and not at all when it is not in the trash.
    await refused(s.brain.restoreMemory(m.id, T0 + 16), 'not-found');
    await s.brain.trashMemory(m.id, ADMIN, T0 + 20);
    await refused(s.brain.restoreMemory(m.id, T0 + 20 + 30 * DAY_MS), 'not-found');
    expect(await s.brain.restoreMemory(m.id, T0 + 20 + 30 * DAY_MS - 1, { trashDays: 30 })).toMatchObject({ state: 'active' });
    // A shorter window is an Admin's setting.
    await s.brain.trashMemory(m.id, ADMIN, T0 + 30);
    await refused(s.brain.restoreMemory(m.id, T0 + 30 + 2 * DAY_MS, { trashDays: 1 }), 'not-found');
    await refused(s.brain.trashMemory('nope', ADMIN, T0), 'not-found');
  });

  onEachAdapter(o, 'a restore made just before the trash expired is not undone by a sweep that had already listed the memory (#1833)', async (s) => {
    const ed = await person(s, 'ed');
    for (let gap = 0; gap < GAPS; gap++) {
      const t = T0 + gap * 1000;
      const m = await personal(s, ed.id);
      await s.brain.trashMemory(m.id, ADMIN, t);
      const [, restored] = await interleaved(s, gap, () => s.brain.sweepBrain(t + 30 * DAY_MS + 1), () => s.brain.restoreMemory(m.id, t + 30 * DAY_MS - 1));
      const state = (await s.brain.memoryView(m.id))!.state;
      expect(state, `gap ${gap}`).toBe(restored.status === 'fulfilled' ? 'active' : 'deleted');
    }
  });

  onEachAdapter(o, 'the trash is purged after its window to a tombstone with no text, the tombstone is removed after its retention, and a sweep works in bounded batches (#1397)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id, { content: text({ tags: ['t'], resources: [{ name: 'r', description: '', content: 'c' }] }) });
    const version = m.versionId!;
    await s.brain.trashMemory(m.id, ADMIN, T0);
    const none = { trashed: 0, ownerless: 0, tombstones: 0, versions: 0, requests: 0, notices: 0, queries: 0, changes: 0, log: 0, marks: 0, faded: 0, mirrors: 0, conflicts: 0, uploads: 0, trashMarks: 0, more: false };
    expect(await s.brain.sweepBrain(T0 + 30 * DAY_MS)).toEqual(none);
    const swept = T0 + 30 * DAY_MS + 1;
    expect(await s.brain.sweepBrain(swept)).toEqual({ ...none, trashed: 1 });
    const tomb = (await s.brain.memoryView(m.id))!;
    expect(tomb).toMatchObject({ state: 'deleted', versionId: null, current: null, deleteReason: 'expired', deletedAt: swept, deletedBy: null, kind: 'personal', ownerId: ed.id, rev: 3 });
    expect(await s.brain.memoryVersions(m.id)).toEqual([]);
    expect(await s.brain.memoryVersion(version)).toBeUndefined();
    expect([await adapter.countWhere(s, 'brain_versions', 'memory_id', m.id), await adapter.countWhere(s, 'brain_version_tags', 'version_id', version), await adapter.countWhere(s, 'brain_resources', 'version_id', version), await adapter.countWhere(s, 'brain_version_refs', 'version_id', version)]).toEqual([0, 0, 0, 0]);
    // A tombstone cannot be restored, saved over or flagged, and is not listed.
    await refused(s.brain.restoreMemory(m.id, swept + 1), 'not-found');
    await refused(edit(s, m, 'x', swept + 1), 'not-found');
    expect((await s.brain.listMemories({ ownerId: ed.id })).total).toBe(0);
    expect((await s.brain.listMemories({ ownerId: ed.id, states: ['deleted'] })).rows.map((r) => r.id)).toEqual([m.id]);
    // The tombstone and the change ids go after the tombstone retention.
    expect(await s.brain.sweepBrain(swept + 180 * DAY_MS)).toEqual({ ...none, changes: 2 });
    expect(await s.brain.sweepBrain(swept + 180 * DAY_MS + 1)).toEqual({ ...none, tombstones: 1, changes: 1 });
    expect(await s.brain.memoryView(m.id)).toBeUndefined();
    expect(await s.brain.changeKnown(m.lastChange)).toBe(false);
    // Bounded: two batches of one leave the third for the next run, which says so.
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const x = await personal(s, ed.id, {}, T0 + 1000 + i);
      await s.brain.trashMemory(x.id, ADMIN, T0 + 1000 + i);
      ids.push(x.id);
    }
    const late = T0 + 1000 + 31 * DAY_MS;
    expect(await s.brain.sweepBrain(late, { batch: 1, maxBatches: 2 })).toEqual({ ...none, trashed: 2, more: true });
    expect(await s.brain.sweepBrain(late, { batch: 1, maxBatches: 2 })).toEqual({ ...none, trashed: 1 });
    expect((await s.brain.listMemories({ ownerId: ed.id, states: ['deleted'] })).total).toBe(3);
  });

  onEachAdapter(o, 'an old version is kept while it is one of the newest 20 or under 30 days old, up to a cap, and the rest are purged with their text (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    // 25 saves 40 days apart: each save trims, so 20 versions are left.
    let m = await personal(s, ed.id);
    for (let k = 1; k <= 24; k++) m = (await edit(s, m, `v${k}`, T0 + k * 40 * DAY_MS)).memory;
    const spaced = await s.brain.memoryVersions(m.id);
    expect(spaced).toHaveLength(20);
    expect(spaced[0]!.id).toBe(m.versionId);
    expect(spaced[19]!.t).toBe(T0 + 5 * 40 * DAY_MS);
    // 25 saves a minute apart are all under 30 days old and all kept, until a sweep a month later keeps the newest 20.
    let q = await personal(s, ed.id);
    for (let k = 1; k <= 24; k++) q = (await edit(s, q, `v${k}`, T0 + k * 60_000)).memory;
    expect(await s.brain.memoryVersions(q.id)).toHaveLength(25);
    // A memory with one version is not examined.
    await personal(s, ed.id);
    const sweep = T0 + 24 * 40 * DAY_MS + 60 * DAY_MS;
    expect(await s.brain.sweepBrain(sweep - 1000)).toMatchObject({ versions: 5, more: false });
    expect(await s.brain.memoryVersions(q.id)).toHaveLength(20);
    expect((await s.brain.memoryView(q.id))!.current!.content.body).toBe('v24');
    // It was looked at, so it is not looked at again within the day.
    expect(await s.brain.sweepBrain(sweep)).toMatchObject({ versions: 0 });
    // A cap is the Admin's: the current version and the newest, however recent they are.
    let c = await personal(s, ed.id);
    for (let k = 1; k <= 5; k++) c = (await edit(s, c, `c${k}`, T0 + k, { versionsPerMemory: 3 })).memory;
    expect((await s.brain.memoryVersions(c.id)).map((v) => v.content.body)).toEqual(['c5', 'c4', 'c3']);
  });

  onEachAdapter(o, 'a write over a limit is refused with the limit named and never truncated, and what is over a lowered limit is kept (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content: text({ body: 'x'.repeat(6) }), author: AGENT }, T0, { body: 5 }), 'over-limit', 'body');
    await expect(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content: text({ body: 'x'.repeat(6) }), author: AGENT }, T0, { body: 5 })).rejects.toThrow('The body is longer than the limit of 5 characters');
    // The Admin lowers the body limit below a memory that is there: it is kept, a change that leaves the body alone is saved, and a change to the body is refused.
    const long = await personal(s, ed.id, { content: text({ body: 'x'.repeat(50) }) });
    const lowered = { body: 10 };
    const tagged = await s.brain.saveMemory(long.id, { version: at(long), content: text({ body: 'x'.repeat(50), tags: ['one'] }), author: AGENT }, T0 + 1, lowered);
    expect(tagged.changed).toBe(true);
    await refused(s.brain.saveMemory(long.id, { version: tagged.memory.versionId!, content: text({ body: 'y'.repeat(50) }), author: AGENT }, T0 + 2, lowered), 'over-limit', 'body');
    expect((await s.brain.memoryView(long.id))!.current!.content.body).toBe('x'.repeat(50));
    // The other limits.
    const over = (content: BrainContentIn, limit: string, limits?: object) => refused(s.brain.createMemory({ kind: 'personal', ownerId: ed.id, content, author: AGENT }, T0, limits), 'over-limit', limit);
    await over(text({ name: 'n'.repeat(121) }), 'name');
    await over(text({ description: 'd'.repeat(301) }), 'description');
    await over(text({ tags: Array.from({ length: 11 }, (_, i) => `t${i}`) }), 'tags');
    await over(text({ resources: Array.from({ length: 11 }, (_, i) => ({ name: `r${i}`, description: '', content: '' })) }), 'resources');
    await over(text({ resources: [{ name: 'r', description: '', content: 'c'.repeat(8001) }] }), 'resource');
    await over(text({ resources: [{ name: 'r'.repeat(121), description: '', content: '' }] }), 'name');
    await over(text({ resources: [{ name: 'r', description: 'd'.repeat(301), content: '' }] }), 'description');
    await refused(personal(s, ed.id, { content: text({ tags: ['Bad Tag'] }) }), 'invalid');
    await refused(personal(s, ed.id, { content: text({ tags: ['x'.repeat(41)] }) }), 'invalid');
    await refused(personal(s, ed.id, { content: text({ resources: [{ name: 'a', description: '', content: '' }, { name: 'a', description: '', content: '' }] }) }), 'invalid');
    await refused(personal(s, ed.id, { content: text({ resources: [{ name: ' ', description: '', content: '' }] }) }), 'invalid');
    // A memory with more tags than a lowered limit keeps them.
    const tagged3 = await personal(s, ed.id, { content: text({ tags: ['a', 'b', 'c'] }) });
    expect((await s.brain.saveMemory(tagged3.id, { version: at(tagged3), content: text({ tags: ['a', 'b', 'c'], body: 'new' }), author: AGENT }, T0 + 3, { tags: 2 })).changed).toBe(true);
    // A person and a project hold so many memories, the trash included and a tombstone not.
    const one = { perPerson: 2 };
    const made = await personal(s, sam.id, {}, T0);
    const second = await personal(s, sam.id, {}, T0);
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: sam.id, content: text(), author: AGENT }, T0, one), 'over-limit', 'perPerson');
    await s.brain.trashMemory(made.id, ADMIN, T0 + 1);
    await refused(s.brain.createMemory({ kind: 'personal', ownerId: sam.id, content: text(), author: AGENT }, T0, one), 'over-limit', 'perPerson');
    await s.brain.purgeExposedSecret(made.id, ADMIN, T0 + 2);
    await s.brain.purgeExposedSecret(second.id, ADMIN, T0 + 2);
    expect((await s.brain.createMemory({ kind: 'personal', ownerId: sam.id, content: text(), author: AGENT }, T0, one)).ownerId).toBe(sam.id);
    await project(s, alpha.id);
    await refused(s.brain.createMemory({ kind: 'project', projectId: alpha.id, content: text({ type: 'project' }), author: AGENT }, T0, { perProject: 1 }), 'over-limit', 'perProject');
  });

  onEachAdapter(o, 'lists a person\'s or a project\'s memories newest change first, paged, by state and by kind (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const a = await personal(s, ed.id, {}, T0);
    const b = await personal(s, ed.id, {}, T0 + 1);
    const c = await personal(s, ed.id, {}, T0 + 1);
    const pm = await project(s, alpha.id, {}, T0 + 2);
    // The same time is the later insertion first.
    expect((await s.brain.listMemories({ kind: 'personal', ownerId: ed.id })).rows.map((r) => r.id)).toEqual([c.id, b.id, a.id]);
    expect(await s.brain.listMemories({ kind: 'personal', ownerId: ed.id }, { page: 2, pageSize: 2 })).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect((await s.brain.listMemories({ ownerId: ed.id }, { page: 2, pageSize: 2 })).rows.map((r) => r.id)).toEqual([a.id]);
    expect((await s.brain.listMemories({ projectId: alpha.id })).rows.map((r) => r.id)).toEqual([pm.id]);
    expect((await s.brain.listMemories({ kind: 'project' })).total).toBe(1);
    // A change moves a memory to the front.
    await edit(s, a, 'later', T0 + 9);
    expect((await s.brain.listMemories({ ownerId: ed.id })).rows.map((r) => r.id)).toEqual([a.id, c.id, b.id]);
  });

  onEachAdapter(o, 'a deleted person\'s personal memories are purged to tombstones and their stored queries go, and a project memory is not touched (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const mine = await personal(s, ed.id);
    const global = await personal(s, ed.id, { content: text({ type: 'user' }) });
    const inProject = await personal(s, ed.id, { projectId: alpha.id });
    const trashed = await personal(s, ed.id);
    await s.brain.trashMemory(trashed.id, ADMIN, T0 + 1);
    const pm = await project(s, alpha.id, { author: { kind: 'person', id: String(ed.id), name: 'ed' } });
    const theirs = await personal(s, sam.id);
    await s.brain.recordQuery({ ownerId: ed.id, t: T0, sessionId: 's1', projectId: alpha.id, text: 'a', resultIds: [mine.id], ms: 1 });
    await s.brain.recordQuery({ ownerId: ed.id, t: T0 + 1, sessionId: 's1', projectId: null, text: 'b', resultIds: [], ms: 2 });
    await s.brain.recordQuery({ ownerId: sam.id, t: T0, sessionId: 's2', projectId: null, text: 'c', resultIds: [], ms: 3 });
    expect([await s.brain.queryCount(ed.id), await s.brain.queryCount(sam.id)]).toEqual([2, 1]);
    await s.people.deleteMany([ed.id], T0 + 5);
    // The queries went with the person; the memories wait for the purge, which does them a batch at a time.
    expect([await s.brain.queryCount(ed.id), await s.brain.queryCount(sam.id)]).toEqual([0, 1]);
    expect(await s.brain.purgePerson(ed.id, T0 + 6, { batch: 1 })).toBe(4);
    for (const m of [mine, global, inProject, trashed]) expect(await s.brain.memoryView(m.id)).toMatchObject({ state: 'deleted', deleteReason: 'person', deletedAt: T0 + 6, current: null, kind: 'personal', ownerId: ed.id });
    expect(await s.brain.memoryView(pm.id)).toMatchObject({ state: 'active', current: { content: { body: 'Use tabs.' } } });
    expect(await s.brain.memoryView(theirs.id)).toMatchObject({ state: 'active' });
    expect(await s.brain.purgePerson(ed.id, T0 + 7)).toBe(0);
    await refused(s.brain.purgePerson(0, T0), 'invalid');
  });

  onEachAdapter(o, 'a sweep purges the personal memories of a person who no longer exists, and leaves a project\'s alone (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const a = await personal(s, ed.id);
    const b = await personal(s, ed.id);
    const pm = await project(s, alpha.id);
    expect(await s.brain.sweepBrain(T0 + 1)).toMatchObject({ ownerless: 0 });
    await s.people.deleteMany([ed.id], T0 + 2);
    expect(await s.brain.sweepBrain(T0 + 3)).toMatchObject({ ownerless: 2, more: false });
    expect(await s.brain.memoryView(a.id)).toMatchObject({ state: 'deleted', deleteReason: 'person' });
    expect(await s.brain.memoryView(b.id)).toMatchObject({ state: 'deleted', deleteReason: 'person' });
    expect(await s.brain.memoryView(pm.id)).toMatchObject({ state: 'active' });
    expect(await s.brain.sweepBrain(T0 + 4)).toMatchObject({ ownerless: 0 });
  });

  onEachAdapter(o, 'an exposed secret is purged at once from every version, request and edge, whatever the retention, and leaves a tombstone (#1397)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    let pm = await project(s, alpha.id, { content: text({ type: 'project', tags: ['k'], resources: [{ name: 'r', description: '', content: 'secret-ish' }] }) });
    const other = await project(s, alpha.id);
    const firstVersion = pm.versionId!;
    pm = (await edit(s, pm, 'v2', T0 + 1)).memory;
    pm = (await edit(s, pm, 'v3', T0 + 2)).memory;
    await s.brain.addEdge({ kind: 'related', fromId: pm.id, toId: other.id, by: ADMIN }, T0 + 3);
    const request = await s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ type: 'project', body: 'proposed' }) }, T0 + 4);
    const done = await s.brain.openRequest({ action: 'remove', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam' }, T0 + 4);
    expect(done.content).toBeNull();
    // It is in the trash, so retention would keep its text: the purge outranks that.
    await s.brain.trashMemory(pm.id, ADMIN, T0 + 5);
    expect(await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 6)).toEqual({ versions: 3, requests: 1 });
    expect(await s.brain.memoryView(pm.id)).toMatchObject({ state: 'deleted', deleteReason: 'secret', deletedBy: 'person:1', deletedByName: 'Root', deletedAt: T0 + 6, current: null, kind: 'project', ownerId: null, projectId: alpha.id });
    expect(await s.brain.memoryVersions(pm.id)).toEqual([]);
    expect((await s.brain.requestsFor(pm.id)).map((r) => [r.id, r.content])).toEqual([[request.id, null], [done.id, null]]);
    expect(await s.brain.edgesOf(other.id)).toEqual([]);
    expect([await adapter.countWhere(s, 'brain_versions', 'memory_id', pm.id), await adapter.countWhere(s, 'brain_version_tags', 'version_id', firstVersion), await adapter.countWhere(s, 'brain_resources', 'version_id', firstVersion), await adapter.countWhere(s, 'brain_edges', 'from_id', pm.id)]).toEqual([0, 0, 0, 0]);
    // The same again finds nothing to remove, and a memory that is not there is not found. The other memory is untouched.
    expect(await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 7)).toEqual({ versions: 0, requests: 0 });
    await refused(s.brain.purgeExposedSecret('nope', ADMIN, T0 + 7), 'not-found');
    expect(await s.brain.memoryView(other.id)).toMatchObject({ state: 'active', current: { content: { body: 'Use tabs.' } } });
  });

  onEachAdapter(o, 'a request is bound to the version it was made from, is stale when that is no longer current, keeps its text only while open and is removed after 90 days (#1397)', async (s) => {
    const sam = await person(s, 'sam');
    const kay = await person(s, 'kay');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const pm = await project(s, alpha.id);
    const proposal = text({ type: 'project', body: 'proposed' });
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]> = {}, now = T0 + 1) =>
      s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: proposal, ...over }, now);
    const first = await ask();
    expect(first).toMatchObject({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', baseVersion: pm.versionId, state: 'open', createdAt: T0 + 1, decidedAt: null, decidedBy: null });
    expect(first.content).toMatchObject({ body: 'proposed', type: 'project' });
    expect(await s.brain.requestsFor(pm.id)).toEqual([first]);
    // A maintainer saves a new version: an approval of the request made from the old one ends it stale, and its text is gone.
    await edit(s, pm, 'newer', T0 + 2);
    const stale = await s.brain.decideRequest(first.id, 'approved', ADMIN, T0 + 3);
    expect(stale).toMatchObject({ state: 'stale', decidedAt: T0 + 3, decidedBy: 'person:1', content: null, baseVersion: pm.versionId });
    await refused(s.brain.decideRequest(first.id, 'rejected', ADMIN, T0 + 4, { reason: WHY }), 'invalid');
    await refused(s.brain.decideRequest('nope', 'rejected', ADMIN, T0 + 4, { reason: WHY }), 'not-found');
    // Made from the current version it is approved, and the others end as they are decided.
    const current = (await s.brain.memoryView(pm.id))!;
    const second = await ask({}, T0 + 5);
    expect(second.baseVersion).toBe(current.versionId);
    expect(await s.brain.decideRequest(second.id, 'approved', ADMIN, T0 + 6)).toMatchObject({ state: 'approved', content: null });
    const third = await ask({ action: 'remove', content: undefined }, T0 + 7);
    expect(third.content).toBeNull();
    expect(await s.brain.decideRequest(third.id, 'rejected', ADMIN, T0 + 8, { reason: WHY })).toMatchObject({ state: 'rejected' });
    const fourth = await ask({ action: 'link', targetMemory: (await project(s, alpha.id)).id, linkKind: 'related', content: undefined }, T0 + 9);
    // A link names the memory at its other end and the kind, and no other action does.
    await refused(ask({ action: 'link', content: undefined }), 'invalid');
    await refused(ask({ action: 'link', targetMemory: pm.id, linkKind: 'related', content: undefined }), 'invalid');
    await refused(ask({ action: 'link', targetMemory: 'nope', linkKind: 'related', content: undefined }), 'not-found');
    await refused(ask({ action: 'link', targetMemory: fourth.targetMemory!, linkKind: 'bogus' as never, content: undefined }), 'invalid');
    await refused(ask({ targetMemory: fourth.targetMemory! }), 'invalid');
    expect(await s.brain.decideRequest(fourth.id, 'withdrawn', { kind: 'person', id: String(sam.id), name: 'sam' }, T0 + 10)).toMatchObject({ state: 'withdrawn' });
    // A request to add names no memory and holds the base of none.
    const added = await ask({ action: 'add', memoryId: null }, T0 + 11);
    expect(added).toMatchObject({ action: 'add', memoryId: null, baseVersion: null, state: 'open' });
    await refused(ask({ action: 'add' }), 'invalid');
    await refused(ask({ memoryId: null }), 'invalid');
    await refused(ask({ content: undefined }), 'invalid');
    await refused(ask({ action: 'bogus' as never }), 'invalid');
    await refused(ask({ requesterId: 0 }), 'invalid');
    await refused(ask({ projectId: beta.id }), 'not-found');
    await refused(ask({ memoryId: 'nope' }), 'not-found');
    await refused(ask({ memoryId: (await personal(s, sam.id)).id }), 'not-found');
    // Open requests are counted for each person.
    const one = { openRequestsPerPerson: 1 };
    const add = (who: { id: number }, name: string) => s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: who.id, requesterName: name, content: proposal }, T0 + 12, one);
    await refused(add(sam, 'sam'), 'over-limit', 'openRequestsPerPerson');
    expect((await add(kay, 'kay')).requesterId).toBe(kay.id);
    // Decided requests are removed 90 days after they were decided, with a sweep; an open one stays and is still counted.
    expect(await s.brain.sweepBrain(T0 + 10 + 90 * DAY_MS)).toMatchObject({ requests: 3 });
    expect(await s.brain.sweepBrain(T0 + 10 + 90 * DAY_MS + 1)).toMatchObject({ requests: 1 });
    expect(await s.brain.requestsFor(pm.id)).toEqual([]);
    await refused(add(sam, 'sam'), 'over-limit', 'openRequestsPerPerson');
  });

  onEachAdapter(o, 'an edge links two memories that are not tombstones, once, and is read while the other end is active or flagged (#1397)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await person(s, 'ed');
    const a = await personal(s, ed.id);
    const b = await personal(s, ed.id);
    const c = await personal(s, ed.id);
    const ab = await s.brain.addEdge({ kind: 'related', fromId: a.id, toId: b.id, by: AGENT }, T0);
    expect(ab).toMatchObject({ kind: 'related', fromId: a.id, toId: b.id, createdAt: T0, createdBy: 'agent:7' });
    expect(await s.brain.addEdge({ kind: 'related', fromId: a.id, toId: b.id, by: ADMIN }, T0 + 5)).toEqual(ab);
    const ac = await s.brain.addEdge({ kind: 'supersedes', fromId: a.id, toId: c.id, by: AGENT }, T0 + 1);
    expect((await s.brain.edgesOf(a.id)).map((e) => e.id)).toEqual([ab.id, ac.id]);
    expect((await s.brain.edgesOf(b.id)).map((e) => e.id)).toEqual([ab.id]);
    await refused(s.brain.addEdge({ kind: 'related', fromId: a.id, toId: a.id, by: AGENT }, T0), 'invalid');
    await refused(s.brain.addEdge({ kind: 'blocks' as never, fromId: a.id, toId: b.id, by: AGENT }, T0), 'invalid');
    await refused(s.brain.addEdge({ kind: 'related', fromId: a.id, toId: 'nope', by: AGENT }, T0), 'not-found');
    // A trashed memory is not linked from the other end, and is again when it is restored.
    await s.brain.trashMemory(b.id, ADMIN, T0 + 2);
    expect((await s.brain.edgesOf(a.id)).map((e) => e.id)).toEqual([ac.id]);
    await s.brain.restoreMemory(b.id, T0 + 3);
    expect((await s.brain.edgesOf(a.id)).map((e) => e.id)).toEqual([ab.id, ac.id]);
    // A tombstone has none.
    await s.brain.purgeExposedSecret(c.id, ADMIN, T0 + 4);
    expect(await adapter.countWhere(s, 'brain_edges', 'to_id', c.id)).toBe(0);
    await refused(s.brain.addEdge({ kind: 'related', fromId: a.id, toId: c.id, by: AGENT }, T0 + 5), 'not-found');
    expect(await s.brain.removeEdge(ab.id)).toBe(true);
    expect(await s.brain.removeEdge(ab.id)).toBe(false);
    expect(await s.brain.edgesOf(a.id)).toEqual([]);
  });

  onEachAdapter(o, 'stored queries are counted for their person, and removed 30 days after they were made (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const sam = await person(s, 'sam');
    await s.brain.recordQuery({ ownerId: ed.id, t: T0, sessionId: 's1', projectId: null, text: 'x'.repeat(5000), resultIds: Array.from({ length: 60 }, (_, i) => `m${i}`), ms: -4 });
    await s.brain.recordQuery({ ownerId: ed.id, t: T0 + DAY_MS, sessionId: 's1', projectId: null, text: 'two', resultIds: [], ms: 5 });
    await s.brain.recordQuery({ ownerId: sam.id, t: T0 + 20 * DAY_MS, sessionId: 's2', projectId: null, text: 'three', resultIds: [], ms: 6 });
    await refused(s.brain.recordQuery({ ownerId: 0, t: T0, sessionId: 's', projectId: null, text: 'x', resultIds: [], ms: 1 }), 'invalid');
    expect([await s.brain.queryCount(ed.id), await s.brain.queryCount(sam.id)]).toEqual([2, 1]);
    expect(await s.brain.sweepBrain(T0 + 30 * DAY_MS)).toMatchObject({ queries: 0 });
    expect(await s.brain.sweepBrain(T0 + 30 * DAY_MS + 1)).toMatchObject({ queries: 1 });
    expect(await s.brain.sweepBrain(T0 + 31 * DAY_MS + 1)).toMatchObject({ queries: 1 });
    expect([await s.brain.queryCount(ed.id), await s.brain.queryCount(sam.id)]).toEqual([0, 1]);
  });

  onEachAdapter(o, 'lists a person\'s stored queries, newest first and paged, by session or all, and never another person\'s (#1428)', async (s) => {
    const ed = await person(s, 'ed');
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    expect(await s.brain.listQueries(ed.id, null)).toEqual({ total: 0, page: 1, pageSize: 50, rows: [] });
    const a = await s.brain.recordQuery({ ownerId: ed.id, t: T0, sessionId: 's1', projectId: alpha.id, text: 'first', resultIds: ['m1', 'm2'], ms: 7 });
    await s.brain.recordQuery({ ownerId: ed.id, t: T0 + 1, sessionId: 's2', projectId: null, text: 'second', resultIds: [], ms: 8 });
    await s.brain.recordQuery({ ownerId: ed.id, t: T0 + 2, sessionId: 's1', projectId: null, text: 'third', resultIds: ['m3'], ms: 9 });
    await s.brain.recordQuery({ ownerId: sam.id, t: T0 + 3, sessionId: 's1', projectId: null, text: 'sam only', resultIds: [], ms: 1 });
    const all = await s.brain.listQueries(ed.id, null);
    expect(all).toMatchObject({ total: 3, page: 1, pageSize: 50 });
    expect(all.rows.map((r) => r.text)).toEqual(['third', 'second', 'first']);
    expect(all.rows.find((r) => r.id === a)).toEqual({ id: a, t: T0, sessionId: 's1', projectId: alpha.id, text: 'first', resultIds: ['m1', 'm2'], ms: 7 });
    const mine = await s.brain.listQueries(ed.id, 's1');
    expect(mine).toMatchObject({ total: 2 });
    expect(mine.rows.map((r) => r.text)).toEqual(['third', 'first']);
    const paged = await s.brain.listQueries(ed.id, null, { page: 2, pageSize: 2 });
    expect(paged).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(paged.rows.map((r) => r.text)).toEqual(['first']);
    expect((await s.brain.listQueries(sam.id, 's1')).rows.map((r) => r.text)).toEqual(['sam only']);
    expect((await s.brain.listQueries(sam.id, 's2')).total).toBe(0);
    await refused(s.brain.listQueries(0, null), 'invalid');
    // They go with the person, like the count does.
    await s.people.deleteMany([ed.id], T0 + 5);
    expect((await s.brain.listQueries(ed.id, null)).total).toBe(0);
  });

  onEachAdapter(o, 'records when an agent last opened a memory without making a change, and holds nothing for a tombstone (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    await s.brain.markUsed(m.id, T0 + 9);
    expect(await s.brain.memoryView(m.id)).toMatchObject({ lastUsed: T0 + 9, rev: 1, updatedAt: T0, lastChange: m.lastChange });
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 10);
    await s.brain.markUsed(m.id, T0 + 11);
    await s.brain.markUsed('nope', T0 + 11);
    expect((await s.brain.memoryView(m.id))!.lastUsed).toBe(T0 + 9);
  });

  onEachAdapter(o, 'a project holds its memories, the trash included, and is deleted once they are purged (#1397)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const mine = await personal(s, ed.id, { projectId: alpha.id });
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(2);
    expect((await s.projects.get(alpha.id))?.memories).toBe(2);
    await s.brain.trashMemory(pm.id, ADMIN, T0 + 1);
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(2);
    await expect(s.projects.delete(alpha.id, T0 + 2)).rejects.toMatchObject({ code: 'holds-memories' });
    await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 3);
    await s.brain.purgeExposedSecret(mine.id, ADMIN, T0 + 3);
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(0);
    expect(await s.projects.delete(alpha.id, T0 + 4)).toMatchObject({ id: alpha.id });
    // The tombstones stay with the project's id, and nothing held them back.
    expect(await s.brain.memoryView(pm.id)).toMatchObject({ state: 'deleted', projectId: alpha.id });
  });

  onEachAdapter(o, 'a resource read follows the current version: a change shows through the same id, a removed one is gone, and an older version keeps its own (#1398)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id, { content: text({ resources: [{ name: 'kept', description: 'k', content: 'one' }, { name: 'dropped', description: 'd', content: 'gone soon' }] }) });
    const [kept] = m.current!.content.resources;
    const read = async () => (await s.brain.memoryView(m.id))!.current!.content.resources;
    const saved = await s.brain.saveMemory(m.id, { version: at(m), content: text({ resources: [{ id: kept!.id, name: 'renamed', description: 'k2', content: 'two' }] }), author: AGENT }, T0 + 1);
    expect(await read()).toEqual([{ id: kept!.id, name: 'renamed', description: 'k2', content: 'two' }]);
    expect((await s.brain.memoryVersion(at(m)))!.content.resources.map((r) => r.content)).toEqual(['one', 'gone soon']);
    // A save from the version that is no longer current changes nothing the read shows.
    await refused(s.brain.saveMemory(m.id, { version: at(m), content: text({ resources: [] }), author: AGENT }, T0 + 2), 'version-mismatch');
    expect(await read()).toEqual(saved.memory.current!.content.resources);
  });

  onEachAdapter(o, 'a repeated delete changes nothing: the first delete is the one on record, and a tombstone is not found (#1398)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    const first = await s.brain.trashMemory(m.id, AGENT, T0 + 1);
    expect(await s.brain.trashMemory(m.id, ADMIN, T0 + 2)).toEqual(first);
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'trashed', trashedAt: T0 + 1, trashedBy: 'agent:7', trashedByName: 'worker', rev: first.rev, lastChange: first.lastChange });
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 3);
    await refused(s.brain.trashMemory(m.id, ADMIN, T0 + 4), 'not-found');
  });

  onEachAdapter(o, 'a delete that names the version it was made from is refused when that is not the current one, and trashes from the current one (#1398)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    const next = (await edit(s, m, 'newer', T0 + 1)).memory;
    await refused(s.brain.trashMemory(m.id, AGENT, T0 + 2, at(m)), 'version-mismatch');
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'active', trashedAt: null, rev: next.rev });
    const gone = await s.brain.trashMemory(m.id, AGENT, T0 + 3, at(next));
    expect(gone).toMatchObject({ state: 'trashed', trashedAt: T0 + 3, versionId: at(next) });
    // Again from the same version changes nothing; from another it is refused still.
    expect(await s.brain.trashMemory(m.id, ADMIN, T0 + 4, at(next))).toEqual(gone);
    await refused(s.brain.trashMemory(m.id, ADMIN, T0 + 5, at(m)), 'version-mismatch');
  });

  onEachAdapter(o, 'a checked mark says when and who without changing the memory, a new body does not set or clear it, and a tombstone holds none (#1398)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    expect(m).toMatchObject({ checkedAt: null, checkedBy: null, checkedByName: null });
    const checked = await s.brain.markChecked(m.id, AGENT, T0 + 5);
    expect(checked).toMatchObject({ checkedAt: T0 + 5, checkedBy: 'agent:7', checkedByName: 'worker', rev: m.rev, lastChange: m.lastChange, updatedAt: m.updatedAt, versionId: m.versionId });
    expect(await s.brain.memoryHeader(m.id)).toEqual(checked);
    const reader = { personId: ed.id, projectId: null, memberOf: [] };
    expect((await s.brain.readableSummaries(reader, [m.id]))[0]).toMatchObject({ checkedAt: T0 + 5 });
    // A change of the body is not a check, and a later check replaces who and when.
    const next = (await edit(s, m, 'newer', T0 + 6)).memory;
    expect(next).toMatchObject({ checkedAt: T0 + 5, checkedBy: 'agent:7' });
    expect(await s.brain.markChecked(m.id, ADMIN, T0 + 7)).toMatchObject({ checkedAt: T0 + 7, checkedBy: 'person:1', checkedByName: 'Root' });
    // A flagged memory is still read and checked; one in the trash, a tombstone and an id that is no memory are not.
    await s.brain.flagMemory(m.id, true, T0 + 8);
    expect(await s.brain.markChecked(m.id, AGENT, T0 + 9)).toMatchObject({ state: 'flagged', checkedAt: T0 + 9 });
    await s.brain.trashMemory(m.id, ADMIN, T0 + 10);
    await refused(s.brain.markChecked(m.id, AGENT, T0 + 11), 'not-found');
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ checkedAt: T0 + 9 });
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 12);
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'deleted', checkedAt: null, checkedBy: null, checkedByName: null });
    await refused(s.brain.markChecked(m.id, AGENT, T0 + 13), 'not-found');
    await refused(s.brain.markChecked('nope', AGENT, T0 + 13), 'not-found');
  });

  onEachAdapter(o, 'a pin leads a person\'s lists without changing the memory, is cleared by an unpin, a trash is not read and a tombstone holds none (#1402)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const m = await personal(s, ed.id, { projectId: alpha.id });
    expect(m.pinnedAt).toBeNull();
    const pinned = await s.brain.pinMemory(m.id, true, T0 + 5);
    expect(pinned).toMatchObject({ pinnedAt: T0 + 5, rev: m.rev, lastChange: m.lastChange, updatedAt: m.updatedAt, versionId: m.versionId });
    // Pinning again keeps the first time, and an unpin of a memory that is not pinned changes nothing.
    expect((await s.brain.pinMemory(m.id, true, T0 + 6)).pinnedAt).toBe(T0 + 5);
    expect(await s.brain.memoryHeader(m.id)).toEqual(pinned);
    expect((await s.brain.pinMemory(m.id, false, T0 + 7)).pinnedAt).toBeNull();
    expect((await s.brain.pinMemory(m.id, false, T0 + 8)).pinnedAt).toBeNull();
    await s.brain.pinMemory(m.id, true, T0 + 9);
    await s.brain.trashMemory(m.id, ADMIN, T0 + 10);
    await refused(s.brain.pinMemory(m.id, true, T0 + 11), 'not-found');
    await s.brain.restoreMemory(m.id, T0 + 12);
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ pinnedAt: T0 + 9 });
    // Only a person's own memory is pinned here.
    const shared = await project(s, alpha.id);
    await refused(s.brain.pinMemory(shared.id, true, T0 + 13), 'invalid');
    await refused(s.brain.pinMemory('nope', true, T0 + 13), 'not-found');
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 14);
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'deleted', pinnedAt: null });
  });

  onEachAdapter(o, 'the Admin\'s limits are read and saved over the settings, each checked, and the next write and the trash window use them (#1584)', async (s) => {
    const ed = await person(s, 'ed');
    const defaults = await s.brain.brainLimits();
    expect(defaults).toMatchObject({ body: 10_000, resources: 10, resource: 8_000, name: 120, description: 300, tags: 10, perPerson: 5_000, perProject: 20_000, openRequestsPerPerson: 100, versionsPerMemory: 100, trashDays: 30, tombstoneDays: 180 });
    const first = await s.brain.setBrainLimits({ body: 20, perPerson: 2 }, T0 + 1);
    expect(first).toEqual({ ok: true, before: defaults, limits: { ...defaults, body: 20, perPerson: 2 } });
    expect(await s.brain.brainLimits()).toEqual({ ...defaults, body: 20, perPerson: 2 });
    // The next write is checked against what was saved: a body over it and a person at the count are refused, and the one at the limit is kept.
    await refused(personal(s, ed.id, { content: text({ body: 'x'.repeat(21) }) }), 'over-limit', 'body');
    const kept = await personal(s, ed.id, { content: text({ body: 'x'.repeat(20) }) });
    await personal(s, ed.id);
    await refused(personal(s, ed.id), 'over-limit', 'perPerson');
    // A limit the caller passes still wins over the saved one, and a second change keeps the first.
    expect((await s.brain.saveMemory(kept.id, { version: at(kept), content: text({ body: 'y'.repeat(25) }), author: AGENT }, T0 + 2, { body: 30 })).changed).toBe(true);
    const second = await s.brain.setBrainLimits({ trashDays: 1 }, T0 + 3);
    expect(second).toEqual({ ok: true, before: first.ok ? first.limits : null, limits: { ...defaults, body: 20, perPerson: 2, trashDays: 1 } });
    // The window is the saved one: a memory trashed now cannot be restored a day on, and one inside the day can.
    await s.brain.trashMemory(kept.id, ADMIN, T0 + 4);
    await refused(s.brain.restoreMemory(kept.id, T0 + 4 + DAY_MS), 'not-found');
    expect(await s.brain.restoreMemory(kept.id, T0 + 5)).toMatchObject({ state: 'active' });
    // A refusal saves nothing, whatever else was in the change.
    const bad: Record<string, unknown>[] = [{}, { nope: 1 }, { body: 0 }, { body: 1.5 }, { body: '5' }, { body: 100_001 }, { trashDays: 301 }, { perProject: 200_001 }, { tombstoneDays: 1_801 }, { description: 3_001 }, { body: 30, trashDays: 0 }];
    for (const patch of bad) expect(await s.brain.setBrainLimits(patch, T0 + 6)).toMatchObject({ ok: false });
    expect(await s.brain.setBrainLimits({}, T0 + 6)).toEqual({ ok: false, error: 'nothing to change' });
    expect(await s.brain.setBrainLimits({ nope: 1 }, T0 + 6)).toEqual({ ok: false, error: 'unknown limit: nope' });
    expect(await s.brain.setBrainLimits({ body: 0 }, T0 + 6)).toEqual({ ok: false, error: 'body is a whole number from 1 to 100000' });
    expect(await s.brain.brainLimits()).toEqual({ ...defaults, body: 20, perPerson: 2, trashDays: 1 });
  });

  onEachAdapter(o, 'an Admin\'s typed reason is kept on the trashed memory beside the store\'s code, cleared by a restore and kept by a purge and by an expiry (#1584)', async (s) => {
    const ed = await person(s, 'ed');
    const m = await personal(s, ed.id);
    expect(m.trashReason).toBeNull();
    // A reason is 1 to 300 characters, and a refused call changes nothing.
    await refused(s.brain.trashMemory(m.id, ADMIN, T0 + 1, undefined, ''), 'invalid');
    await refused(s.brain.trashMemory(m.id, ADMIN, T0 + 1, undefined, 'r'.repeat(301)), 'invalid');
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ state: 'active', trashReason: null });
    const trashed = await s.brain.trashMemory(m.id, ADMIN, T0 + 2, undefined, 'Duplicate of the team note');
    expect(trashed).toMatchObject({ state: 'trashed', trashReason: 'Duplicate of the team note', trashedByName: 'Root' });
    expect(await s.brain.memoryHeader(m.id)).toMatchObject({ trashReason: 'Duplicate of the team note' });
    expect((await s.brain.listMemories({ kind: 'personal', ownerId: ed.id, states: ['trashed'] })).rows[0]).toMatchObject({ trashReason: 'Duplicate of the team note' });
    // Trashing what is in the trash changes nothing, so the first reason stays.
    expect(await s.brain.trashMemory(m.id, ADMIN, T0 + 3, undefined, 'Another')).toMatchObject({ trashReason: 'Duplicate of the team note', trashedAt: T0 + 2 });
    expect(await s.brain.restoreMemory(m.id, T0 + 4)).toMatchObject({ state: 'active', trashReason: null });
    // A person's own trash has none.
    expect(await s.brain.trashMemory(m.id, { kind: 'person', id: String(ed.id), name: 'ed' }, T0 + 5)).toMatchObject({ trashReason: null });
    // A purge from the trash keeps the reason the trash had when it is given none, and the store's code is its own.
    await s.brain.trashMemory((await personal(s, ed.id)).id, ADMIN, T0 + 6, undefined, 'kept through expiry');
    const gone = await personal(s, ed.id);
    await s.brain.trashMemory(gone.id, ADMIN, T0 + 6, undefined, 'first');
    await s.brain.purgeExposedSecret(gone.id, ADMIN, T0 + 7);
    expect(await s.brain.memoryView(gone.id)).toMatchObject({ state: 'deleted', deleteReason: 'secret', trashReason: 'first' });
    // A purge with a reason keeps it, from an active memory too, and the code stays `secret`.
    const live = await personal(s, ed.id);
    await refused(s.brain.purgeExposedSecret(live.id, ADMIN, T0 + 8, ''), 'invalid');
    await s.brain.purgeExposedSecret(live.id, ADMIN, T0 + 8, 'A key was pasted');
    expect(await s.brain.memoryView(live.id)).toMatchObject({ state: 'deleted', deleteReason: 'secret', trashReason: 'A key was pasted', current: null });
    // A purge of a tombstone changes nothing, the typed reason included.
    await s.brain.purgeExposedSecret(live.id, ADMIN, T0 + 9, 'Another');
    expect(await s.brain.memoryHeader(live.id)).toMatchObject({ deleteReason: 'secret', trashReason: 'A key was pasted', deletedAt: T0 + 8 });
    // A trash that runs out is a tombstone with the code `expired` and the Admin's reason still on it.
    await s.brain.sweepBrain(T0 + 40 * DAY_MS);
    const rows = (await s.brain.listMemories({ kind: 'personal', ownerId: ed.id, states: ['deleted'] })).rows;
    expect(rows.map((r) => `${r.deleteReason}:${r.trashReason}`).sort((a, b) => a.localeCompare(b))).toEqual(['expired:kept through expiry', 'expired:null', 'secret:A key was pasted', 'secret:first']);
  });

  onEachAdapter(o, 'an agent\'s reason is kept on the trashed memory, cleared by a restore, and goes with the text at a purge or an expiry: a tombstone holds no words an agent wrote (#1697)', async (s) => {
    const ed = await person(s, 'ed');
    const trashedByAgent = async (): Promise<string> => {
      const m = await personal(s, ed.id);
      expect(await s.brain.trashMemory(m.id, AGENT,T0 + 1, undefined, 'The team moved to tabs')).toMatchObject({ state: 'trashed', trashReason: 'The team moved to tabs' });
      return m.id;
    };
    const restored = await trashedByAgent();
    expect((await s.brain.listMemories({ kind: 'personal', ownerId: ed.id, states: ['trashed'] })).rows[0]).toMatchObject({ trashReason: 'The team moved to tabs' });
    expect(await s.brain.restoreMemory(restored, T0 + 2)).toMatchObject({ state: 'active', trashReason: null });
    const purged = await trashedByAgent();
    await s.brain.purgeExposedSecret(purged, ADMIN, T0 + 3);
    expect(await s.brain.memoryHeader(purged)).toMatchObject({ state: 'deleted', deleteReason: 'secret', trashReason: null });
    // An Admin's own words for the purge are the Admin's, and stay (#1584).
    const typed = await trashedByAgent();
    await s.brain.purgeExposedSecret(typed, ADMIN, T0 + 3, 'A key was pasted');
    expect(await s.brain.memoryHeader(typed)).toMatchObject({ trashReason: 'A key was pasted' });
    const expired = await trashedByAgent();
    await s.brain.sweepBrain(T0 + 40 * DAY_MS);
    expect(await s.brain.memoryHeader(expired)).toMatchObject({ state: 'deleted', deleteReason: 'expired', trashReason: null });
  });

  onEachAdapter(o, 'the counts of the personal memories of a list of people come from one call: live, in the trash, none for a tombstone or a project memory, a zero row for nobody (#1584)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const nobody = await person(s, 'nobody');
    const alpha = await s.projects.create('alpha', T0);
    await personal(s, ed.id);
    const flagged = await personal(s, ed.id);
    await s.brain.flagMemory(flagged.id, true, T0 + 1);
    await s.brain.trashMemory((await personal(s, ed.id)).id, ADMIN, T0 + 2);
    await s.brain.purgeExposedSecret((await personal(s, ed.id)).id, ADMIN, T0 + 3);
    await personal(s, dana.id);
    await project(s, alpha.id);
    // One row for each person asked about, once, in person-id order, whatever the order or repeats asked.
    const asked = [dana.id, nobody.id, ed.id, ed.id];
    expect(await s.brain.personMemoryCounts(asked)).toEqual([
      { personId: ed.id, memories: 2, trashed: 1 },
      { personId: dana.id, memories: 1, trashed: 0 },
      { personId: nobody.id, memories: 0, trashed: 0 },
    ]);
    expect(await s.brain.personMemoryCounts([])).toEqual([]);
    expect(await s.brain.personMemoryCounts([999_999])).toEqual([{ personId: 999_999, memories: 0, trashed: 0 }]);
    await refused(s.brain.personMemoryCounts(Array.from({ length: 1001 }, (_, i) => i + 1)), 'invalid');
    expect(await s.brain.personMemoryCounts(Array.from({ length: 1000 }, (_, i) => i + 1))).toHaveLength(1000);
  });

  onEachAdapter(o, 'a console list is the readable memories, filtered and ordered by the database with pinned ones first and a null last, paged, with a weight order from the caller (#1402)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const make = (name: string, now: number, over: Partial<NewMemory> = {}, tags: string[] = [], type: 'feedback' | 'user' | 'reference' = 'feedback') =>
      personal(s, ed.id, { projectId: alpha.id, content: text({ name, tags, type }), ...over }, now);
    const a = await make('a', T0 + 1, {}, ['x', 'y']);
    const b = await make('b', T0 + 2, {}, ['y'], 'reference');
    const c = await make('c', T0 + 3, { projectId: beta.id });
    const g = await make('g', T0 + 4, { projectId: null }, [], 'user');
    await personal(s, dana.id, { projectId: alpha.id, content: text({ name: 'dana' }) }, T0 + 5);
    const shared = await project(s, alpha.id, { content: text({ type: 'project', name: 'shared' }) }, T0 + 6);
    await project(s, beta.id, { content: text({ type: 'project', name: 'not a member' }) }, T0 + 7);
    const reader = { personId: ed.id, projectId: null, memberOf: [alpha.id], console: true };
    const names = async (q: Parameters<typeof s.brain.listReadable>[1], page?: { page: number; pageSize: number }, w?: (id: string) => number) => (await s.brain.listReadable(reader, q, page, w)).rows.map((r) => r.name);
    // Every memory of the person and of the projects they are a member of, newest change first.
    expect(await names({ sort: 'changed' })).toEqual(['shared', 'g', 'c', 'b', 'a']);
    expect(await names({ sort: 'created' })).toEqual(['shared', 'g', 'c', 'b', 'a']);
    expect(await names({ sort: 'changed', kind: 'personal' })).toEqual(['g', 'c', 'b', 'a']);
    expect(await names({ sort: 'changed', kind: 'project' })).toEqual(['shared']);
    expect(await names({ sort: 'changed', project: alpha.id })).toEqual(['shared', 'b', 'a']);
    expect(await names({ sort: 'changed', project: null })).toEqual(['g']);
    expect(await names({ sort: 'changed', type: 'reference' })).toEqual(['b']);
    expect(await names({ sort: 'changed', tag: 'y' })).toEqual(['b', 'a']);
    expect(await names({ sort: 'changed', tag: 'nothing' })).toEqual([]);
    // Opening is the use: a memory never used comes last, and the more recent use first. A pin leads whatever the sort.
    await s.brain.markUsed(a.id, T0 + 30);
    await s.brain.markUsed(c.id, T0 + 20);
    expect(await names({ sort: 'used' })).toEqual(['a', 'c', 'shared', 'g', 'b']);
    await s.brain.pinMemory(b.id, true, T0 + 40);
    await s.brain.pinMemory(g.id, true, T0 + 41);
    expect(await names({ sort: 'used' })).toEqual(['g', 'b', 'a', 'c', 'shared']);
    expect(await names({ sort: 'changed' })).toEqual(['g', 'b', 'shared', 'c', 'a']);
    // The weight is the caller's, never the database's, and a pin still leads.
    const weight = (id: string): number => ({ [a.id]: 3, [c.id]: 9, [shared.id]: 1 })[id] ?? 0;
    expect(await names({ sort: 'weight' }, undefined, weight)).toEqual(['g', 'b', 'c', 'a', 'shared']);
    // A page is the database's: the total is of the whole list.
    const second = await s.brain.listReadable(reader, { sort: 'changed' }, { page: 2, pageSize: 2 });
    expect([second.total, second.page, second.pageSize, second.rows.map((r) => r.name)]).toEqual([5, 2, 2, ['shared', 'c']]);
    expect(second.rows[0]).toMatchObject({ kind: 'project', state: 'active', description: 'When editing', tags: [] });
    // The trash is its own list, newest trashed first, of what the person may read but for its state; a trashed memory is in no other list.
    await s.brain.trashMemory(a.id, ADMIN, T0 + 50);
    await s.brain.trashMemory(c.id, ADMIN, T0 + 51);
    expect(await names({ sort: 'trashed', states: ['trashed'], kind: 'personal' })).toEqual(['c', 'a']);
    expect(await names({ sort: 'changed' })).toEqual(['g', 'b', 'shared']);
    // A project memory in the trash is listed to the maintainers of its project and to no other member (#1672), with the person's own, newest trashed first; the trash is not mixed with a live state.
    await s.brain.trashMemory(shared.id, ADMIN, T0 + 52);
    expect(await names({ sort: 'trashed', states: ['trashed'] })).toEqual(['c', 'a']);
    const maintainer = { ...reader, maintainerOf: [alpha.id] };
    expect((await s.brain.listReadable(maintainer, { sort: 'trashed', states: ['trashed'] })).rows.map((r) => r.name)).toEqual(['shared', 'c', 'a']);
    expect((await s.brain.listReadable(maintainer, { sort: 'trashed', states: ['trashed'], kind: 'project' })).rows.map((r) => r.name)).toEqual(['shared']);
    expect((await s.brain.listReadable({ personId: dana.id, projectId: null, memberOf: [alpha.id], console: true }, { sort: 'trashed', states: ['trashed'] })).total).toBe(0);
    await refused(s.brain.listReadable(maintainer, { sort: 'trashed', states: ['active', 'trashed'] }), 'invalid');
    await refused(s.brain.listReadable(maintainer, { sort: 'trashed', states: ['active', 'trashed'], kind: 'project' }), 'invalid');
    expect(await names({ sort: 'changed', kind: 'personal', states: ['active', 'trashed'] })).toEqual(['g', 'b', 'c', 'a']);
    await s.brain.restoreMemory(shared.id, T0 + 53);
    await refused(s.brain.listReadable(reader, { sort: 'changed', project: -1 }), 'invalid');
    // A person who is not a member reads none of a project's memories, and another person's are never listed.
    const outsider = { personId: dana.id, projectId: null, memberOf: [], console: true };
    expect((await s.brain.listReadable(outsider, { sort: 'changed' })).rows.map((r) => r.name)).toEqual(['dana']);
  });
}
