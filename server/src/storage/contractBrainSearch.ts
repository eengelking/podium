// Contract cases for what the brain's search index reads from the store (#1399, SPEC 13.4, DECISIONS 81): the memories the index holds and no others, in the order they were made and in bounded pages; the change counters and the
// `supersedes` edges the check compares; the notice of every write that changes what is matched, filtered or ranked; and the re-check of a page through the access rules of SPEC 13.3, with the tags a reader can see. The expected values
// are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { type BrainActor, type BrainContentIn, type BrainReader, type MemoryView, type NewMemory } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [], ...over });
const personal = (s: Storage, ownerId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: text(), author: AGENT, ...over }, now);
const project = (s: Storage, projectId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'project', projectId, content: text({ type: 'project' }), author: AGENT, ...over }, now);
const named = (name: string, tags: string[] = [], over: Partial<BrainContentIn> = {}): BrainContentIn => text({ name, tags, ...over });

export function brainSearchStoreCases(o: Openers): void {
  onEachAdapter(o, 'the index reads the active and flagged memories with the text of their current versions, in the order they were made and in pages, and a memory that is not to be searched as none (#1399)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const a = await personal(s, ed.id, {
      projectId: alpha.id,
      content: text({ name: 'First', description: 'd1', body: 'b1 see server/src/x.ts', tags: ['t2', 't1'], resources: [{ name: 'r1', description: 'rd', content: 'rc' }] }),
    }, T0 + 1);
    const b = await project(s, alpha.id, { content: text({ type: 'project', name: 'Second' }) }, T0 + 2);
    const c = await personal(s, ed.id, { content: text({ type: 'user', name: 'Third' }) }, T0 + 3);
    const d = await personal(s, ed.id, { content: text({ name: 'Fourth' }) }, T0 + 4);
    await s.brain.flagMemory(c.id, true, T0 + 5);
    await s.brain.trashMemory(d.id, ADMIN, T0 + 6);
    // A page of two, then the rest; the trashed one is not there.
    const first = await s.brain.indexBatch(0, 2);
    expect(first.items.map((m) => m.name)).toEqual(['First', 'Second']);
    expect(first.next).not.toBeNull();
    const second = await s.brain.indexBatch(first.next!, 2);
    expect(second.items.map((m) => [m.name, m.state])).toEqual([['Third', 'flagged']]);
    expect(second.next).toBeNull();
    expect(first.items[0]).toEqual({
      id: a.id, kind: 'personal', ownerId: ed.id, projectId: alpha.id, type: 'feedback', state: 'active', rev: 1, updatedAt: T0 + 1, name: 'First', description: 'd1', body: 'b1 see server/src/x.ts', tags: ['t1', 't2'],
      references: [{ kind: 'path', value: 'server/src/x.ts' }], resources: [{ name: 'r1', description: 'rd', content: 'rc' }],
      // A memory nobody has used or voted on has no weight, and the index reads it from here (#1400).
      weight: { use: 0, vote: 0, at: 0 },
    });
    expect(first.items[1]).toMatchObject({ id: b.id, kind: 'project', ownerId: null, projectId: alpha.id, type: 'project', tags: [], references: [], resources: [] });
    const all = await s.brain.indexBatch(0, 100);
    expect(all.items.map((m) => m.name)).toEqual(['First', 'Second', 'Third']);
    expect(all.next).toBeNull();
    // A batch is a whole number of at least 1 and is bounded.
    await expect(s.brain.indexBatch(0, 0)).rejects.toMatchObject({ code: 'invalid' });
    expect((await s.brain.indexBatch(0, 1_000_000)).items).toHaveLength(3);
    // One memory by id, as the index holds it: a trashed memory, a tombstone and an id that is none give null.
    expect(await s.brain.indexedMemory(a.id)).toEqual(first.items[0]);
    expect(await s.brain.indexedMemory(d.id)).toBeNull();
    expect(await s.brain.indexedMemory('nope')).toBeNull();
    await s.brain.purgeExposedSecret(b.id, ADMIN, T0 + 7);
    expect(await s.brain.indexedMemory(b.id)).toBeNull();
    // The check's counters: the same memories, each with its change counter, in the same order.
    const revs = await s.brain.indexRevs(0, 2);
    expect(revs.items).toEqual([{ id: a.id, rev: 1 }, { id: c.id, rev: 2 }]);
    expect(revs.next).not.toBeNull();
    expect((await s.brain.indexRevs(revs.next!, 2)).items).toEqual([]);
    await expect(s.brain.indexRevs(0, -1)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'the index reads the supersedes edges whose two ends are active or flagged, and a write at either end of an edge is noticed (#1399)', async (s) => {
    const ed = await person(s, 'ed');
    const a = await personal(s, ed.id, { content: named('a') }, T0 + 1);
    const b = await personal(s, ed.id, { content: named('b') }, T0 + 2);
    const c = await personal(s, ed.id, { content: named('c') }, T0 + 3);
    const seen: string[][] = [];
    const stop = s.brain.onChange((ids) => void seen.push(ids));
    const e1 = await s.brain.addEdge({ kind: 'supersedes', fromId: a.id, toId: b.id, by: ADMIN }, T0 + 4);
    await s.brain.addEdge({ kind: 'related', fromId: b.id, toId: c.id, by: ADMIN }, T0 + 5);
    await s.brain.addEdge({ kind: 'supersedes', fromId: c.id, toId: b.id, by: ADMIN }, T0 + 6);
    // The same edge again is the one that exists, and says nothing.
    await s.brain.addEdge({ kind: 'supersedes', fromId: a.id, toId: b.id, by: ADMIN }, T0 + 7);
    expect(seen).toEqual([[a.id, b.id], [b.id, c.id], [c.id, b.id]]);
    const edges = await s.brain.supersedesEdges(0, 10);
    expect(edges.items).toEqual([{ fromId: a.id, toId: b.id }, { fromId: c.id, toId: b.id }]);
    expect(edges.next).toBeNull();
    const one = await s.brain.supersedesEdges(0, 1);
    expect(one.items).toEqual([{ fromId: a.id, toId: b.id }]);
    expect((await s.brain.supersedesEdges(one.next!, 5)).items).toEqual([{ fromId: c.id, toId: b.id }]);
    // An edge to a memory in the trash is not read.
    await s.brain.trashMemory(c.id, ADMIN, T0 + 8);
    expect((await s.brain.supersedesEdges(0, 10)).items).toEqual([{ fromId: a.id, toId: b.id }]);
    // Removing an edge that is there tells both ends; one that is not there tells no one.
    seen.length = 0;
    expect(await s.brain.removeEdge(e1.id)).toBe(true);
    expect(await s.brain.removeEdge(e1.id)).toBe(false);
    expect(seen).toEqual([[a.id, b.id]]);
    stop();
  });

  onEachAdapter(o, 'every write that changes what is matched, filtered or ranked tells the listeners after it committed, and a listener that fails does not fail the write (#1399)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const seen: { ids: string[]; at: string[] }[] = [];
    let id = '';
    const stop = s.brain.onChange(async (ids) => {
      // By the time the listener runs the write is committed, so a read finds it.
      seen.push({ ids, at: [(await s.brain.memoryView(ids[0]!))?.state ?? 'gone'] });
    });
    const m = await personal(s, ed.id, { projectId: alpha.id }, T0 + 1);
    id = m.id;
    expect(seen).toEqual([{ ids: [id], at: ['active'] }]);
    // A save with new text is noticed; the same content is not a change and is not noticed.
    const saved = await s.brain.saveMemory(id, { version: m.versionId!, content: text({ body: 'new' }), author: AGENT }, T0 + 2);
    expect(saved.changed).toBe(true);
    await s.brain.saveMemory(id, { version: saved.memory.versionId!, content: text({ body: 'new' }), author: AGENT }, T0 + 3);
    await s.brain.markUsed(id, T0 + 4);
    expect(seen).toHaveLength(2);
    await s.brain.flagMemory(id, true, T0 + 5);
    await s.brain.flagMemory(id, false, T0 + 6);
    await s.brain.moveMemory(id, null, T0 + 7);
    await s.brain.trashMemory(id, ADMIN, T0 + 8);
    expect(seen.at(-1)).toEqual({ ids: [id], at: ['trashed'] });
    await s.brain.restoreMemory(id, T0 + 9);
    expect(seen.map((x) => x.at[0])).toEqual(['active', 'active', 'flagged', 'active', 'active', 'trashed', 'active']);
    await s.brain.purgeExposedSecret(id, ADMIN, T0 + 10);
    expect(seen.at(-1)).toEqual({ ids: [id], at: ['deleted'] });
    // A person's purge and a sweep that made tombstones tell the ids they changed.
    const x = await personal(s, ed.id, {}, T0 + 11);
    const y = await personal(s, ed.id, {}, T0 + 12);
    seen.length = 0;
    expect(await s.brain.purgePerson(ed.id, T0 + 13)).toBe(2);
    expect(seen.flatMap((n) => n.ids).sort((p, q) => p.localeCompare(q))).toEqual([x.id, y.id].sort((p, q) => p.localeCompare(q)));
    const z = await personal(s, ed.id, {}, T0 + 14);
    await s.brain.trashMemory(z.id, ADMIN, T0 + 15);
    seen.length = 0;
    await s.brain.sweepBrain(T0 + 15 + 31 * 86_400_000);
    expect(seen.flatMap((n) => n.ids)).toEqual([z.id]);
    // A listener that throws or rejects is ignored, a later listener is still told, and a listener that was removed is not.
    stop();
    const later: string[][] = [];
    const stopThrowing = s.brain.onChange(() => {
      throw new Error('a failing listener');
    });
    const stopRejecting = s.brain.onChange(() => Promise.reject(new Error('another')));
    const stopLater = s.brain.onChange((ids) => void later.push(ids));
    const w = await personal(s, ed.id, {}, T0 + 20);
    expect(w.state).toBe('active');
    expect(later).toEqual([[w.id]]);
    stopThrowing();
    stopRejecting();
    stopLater();
    await personal(s, ed.id, {}, T0 + 21);
    expect(later).toHaveLength(1);
    expect(seen).toHaveLength(1);
  });

  onEachAdapter(o, 'a page of candidates is re-checked under the access rules of SPEC 13.3, in the order asked, and what the reader may not read is left out and cannot be told from an id that is none (#1399)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const pa = await project(s, alpha.id, { content: text({ type: 'project', name: 'alpha project', description: 'about alpha', tags: ['x'] }) }, T0 + 1);
    const pb = await project(s, beta.id, { content: text({ type: 'project', name: 'beta project' }) }, T0 + 2);
    const mineA = await personal(s, ed.id, { projectId: alpha.id, content: text({ name: 'mine in alpha', tags: ['x', 'y'], resources: [{ name: 'res', description: 'one line', content: 'SECRET CONTENT' }], body: 'SECRET BODY' }) }, T0 + 3);
    const mineB = await personal(s, ed.id, { projectId: beta.id, content: text({ name: 'mine in beta' }) }, T0 + 4);
    const global = await personal(s, ed.id, { content: text({ type: 'user', name: 'mine global' }) }, T0 + 5);
    const danas = await personal(s, dana.id, { projectId: alpha.id, content: text({ name: 'danas in alpha' }) }, T0 + 6);
    const danaGlobal = await personal(s, dana.id, { content: text({ type: 'user', name: 'danas global' }) }, T0 + 7);
    const trashed = await personal(s, ed.id, { projectId: alpha.id, content: text({ name: 'trashed' }) }, T0 + 8);
    await s.brain.trashMemory(trashed.id, ADMIN, T0 + 9);
    const everything = [pa, pb, mineA, mineB, global, danas, danaGlobal, trashed].map((m) => m.id);
    const names = async (reader: BrainReader, ids = everything): Promise<string[]> => (await s.brain.readableSummaries(reader, ids)).map((x) => x.name);
    // An agent of a member: the project's, the person's own of that project, their Global.
    expect(await names({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] })).toEqual(['alpha project', 'mine in alpha', 'mine global']);
    // Not a member: the person's own of that project and their Global.
    expect(await names({ personId: ed.id, projectId: alpha.id, memberOf: [] })).toEqual(['mine in alpha', 'mine global']);
    // No project: their Global. Another project: its own. A member of another project's session cannot read this one's.
    expect(await names({ personId: ed.id, projectId: null, memberOf: [] })).toEqual(['mine global']);
    expect(await names({ personId: ed.id, projectId: beta.id, memberOf: [beta.id] })).toEqual(['beta project', 'mine in beta', 'mine global']);
    // The console: their own of every project, their Global, and every project they are a member of.
    expect(await names({ personId: ed.id, projectId: null, memberOf: [alpha.id], console: true })).toEqual(['alpha project', 'mine in alpha', 'mine in beta', 'mine global']);
    expect(await names({ personId: dana.id, projectId: null, memberOf: [], console: true })).toEqual(['danas in alpha', 'danas global']);
    // The order is the order asked, an id twice is once, and an id that is none, a trashed memory and another person's look alike.
    expect(await names({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] }, [global.id, 'nope', trashed.id, pa.id, global.id, danas.id])).toEqual(['mine global', 'alpha project']);
    expect(await s.brain.readableSummaries({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] }, [])).toEqual([]);
    // A summary carries no body and no resource content: only the names and one-line descriptions of the resources.
    const [summary] = await s.brain.readableSummaries({ personId: ed.id, projectId: alpha.id, memberOf: [] }, [mineA.id]);
    expect(summary).toEqual({
      id: mineA.id, kind: 'personal', projectId: alpha.id, type: 'feedback', state: 'active', name: 'mine in alpha', description: 'When editing', tags: ['x', 'y'], resources: [{ name: 'res', description: 'one line' }], updatedAt: T0 + 3, checkedAt: null, writtenBy: { kind: 'agent', name: 'worker' },
    });
    expect(JSON.stringify(summary)).not.toContain('SECRET');
    // At most 200 at once.
    await expect(s.brain.readableSummaries({ personId: ed.id, projectId: null, memberOf: [] }, Array.from({ length: 201 }, (_, i) => `id-${i}`))).rejects.toMatchObject({ code: 'invalid' });
    expect(await s.brain.readableSummaries({ personId: ed.id, projectId: null, memberOf: [] }, Array.from({ length: 200 }, (_, i) => `id-${i}`))).toEqual([]);
    // The state is the one the reader reads: flagged is returned, and a memory that was trashed and restored is back.
    await s.brain.flagMemory(mineA.id, true, T0 + 10);
    expect((await s.brain.readableSummaries({ personId: ed.id, projectId: alpha.id, memberOf: [] }, [mineA.id]))[0]!.state).toBe('flagged');
    await s.brain.restoreMemory(trashed.id, T0 + 11);
    expect(await names({ personId: ed.id, projectId: alpha.id, memberOf: [] }, [trashed.id])).toEqual(['trashed']);
  });

  onEachAdapter(o, 'the tags a reader can see are counted over the memories they may read, most first and then by tag, whichever database counts them (#1399)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    await project(s, alpha.id, { content: text({ type: 'project', name: 'p1', tags: ['shared', 'alpha-only', 'zeta'] }) }, T0 + 1);
    await project(s, alpha.id, { content: text({ type: 'project', name: 'p2', tags: ['shared'] }) }, T0 + 2);
    await project(s, beta.id, { content: text({ type: 'project', name: 'p3', tags: ['beta-only', 'shared'] }) }, T0 + 3);
    await personal(s, ed.id, { projectId: alpha.id, content: text({ name: 'm1', tags: ['shared', 'mine'] }) }, T0 + 4);
    await personal(s, ed.id, { projectId: beta.id, content: text({ name: 'm2', tags: ['mine', 'beta-mine'] }) }, T0 + 5);
    await personal(s, ed.id, { content: text({ type: 'user', name: 'm3', tags: ['mine', 'global-tag'] }) }, T0 + 6);
    await personal(s, dana.id, { projectId: alpha.id, content: text({ name: 'd1', tags: ['danas', 'shared'] }) }, T0 + 7);
    const trashed = await personal(s, ed.id, { projectId: alpha.id, content: text({ name: 'm4', tags: ['trashed-tag'] }) }, T0 + 8);
    await s.brain.trashMemory(trashed.id, ADMIN, T0 + 9);
    const pair = (t: { tag: string; count: number }): [string, number] => [t.tag, t.count];
    // A member's agent in alpha: the project's two, their own of alpha and Global.
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] })).map(pair)).toEqual([['shared', 3], ['mine', 2], ['alpha-only', 1], ['global-tag', 1], ['zeta', 1]]);
    // Not a member: not the project's.
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [] })).map(pair)).toEqual([['mine', 2], ['global-tag', 1], ['shared', 1]]);
    // A member of both projects, reading for a session in alpha: the reader lists alpha alone, and nothing of beta is counted.
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] })).map((t) => t.tag)).not.toContain('beta-only');
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] })).map((t) => t.tag)).not.toContain('beta-mine');
    // No project: their Global only, and a limit cuts the list after the order.
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: null, memberOf: [] })).map(pair)).toEqual([['global-tag', 1], ['mine', 1]]);
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] }, 2)).map(pair)).toEqual([['shared', 3], ['mine', 2]]);
    expect(await s.brain.tagCounts({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] }, 0)).toEqual([]);
    // The console: their own of every project, their Global, and every project they are a member of.
    expect((await s.brain.tagCounts({ personId: ed.id, projectId: null, memberOf: [alpha.id, beta.id], console: true })).map(pair)).toEqual([
      ['shared', 4], ['mine', 3], ['alpha-only', 1], ['beta-mine', 1], ['beta-only', 1], ['global-tag', 1], ['zeta', 1],
    ]);
    expect(await s.brain.tagCounts({ personId: 999, projectId: null, memberOf: [], console: true })).toEqual([]);
    // The same tag counts as the memories the same reader can read: the two answers agree.
    const reader: BrainReader = { personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] };
    const page = await s.brain.indexBatch(0, 100);
    const readable = await s.brain.readableSummaries(reader, page.items.map((m) => m.id));
    const counted = new Map<string, number>();
    for (const m of readable) for (const t of m.tags) counted.set(t, (counted.get(t) ?? 0) + 1);
    expect(new Map((await s.brain.tagCounts(reader)).map((t) => [t.tag, t.count]))).toEqual(counted);
  });

  onEachAdapter(o, 'a project memory made from a person\'s request is still theirs to retag after its first version and the request are swept away (#1738)', async (s) => {
    const DAY = 86_400_000;
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const byDana: BrainActor = { kind: 'person', id: String(dana.id), name: 'dana' };
    const request = await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: ed.id, requesterName: 'ed', content: named('asked', ['lint'], { type: 'project' }) }, T0 + 1);
    const made = (await s.brain.decideRequest(request.id, 'approved', ADMIN, T0 + 2)).applied!;
    let version = made.versionId!;
    for (let i = 1; i <= 21; i++) {
      const content = named('asked', ['lint'], { type: 'project', body: `Use tabs, take ${i}.` });
      version = (await s.brain.saveMemory(made.id, { version, content, author: byDana }, T0 + 31 * DAY + i)).memory.versionId!;
    }
    await s.brain.sweepBrain(T0 + 120 * DAY);
    // Neither the request's version nor the request is left to say who asked.
    expect((await s.brain.memoryVersions(made.id)).some((v) => v.authorKind === 'request')).toBe(false);
    expect(await s.brain.getRequest(request.id)).toBeUndefined();
    const reader: BrainReader = { personId: ed.id, projectId: null, memberOf: [alpha.id], maintainerOf: [alpha.id], console: true };
    expect((await s.brain.ownTagged(reader, 'lint')).map((m) => m.id)).toEqual([made.id]);
    expect((await s.brain.tagTable(reader))[0]).toMatchObject({ tag: 'lint', yours: 1, others: 0 });
    // A maintainer who did not ask does not get it, though they wrote its later versions.
    expect(await s.brain.ownTagged({ ...reader, personId: dana.id }, 'lint')).toEqual([]);
  });

  onEachAdapter(o, 'the tags of Settings > Tags count what a reader may change apart from what they only read, with the projects of each (#1689)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const byEd: BrainActor = { kind: 'person', id: String(ed.id), name: 'ed' };
    const mine = await personal(s, ed.id, { projectId: alpha.id, content: named('mine', ['both', 'lint']) }, T0 + 1);
    const global = await personal(s, ed.id, { content: text({ type: 'user', name: 'global', tags: ['lint'] }) }, T0 + 2);
    const wrote = await project(s, alpha.id, { content: named('wrote', ['lint'], { type: 'project' }), author: byEd }, T0 + 3);
    // Sent by ed and approved: written by the request, and theirs.
    const request = await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: ed.id, requesterName: 'ed', content: named('asked', ['lint'], { type: 'project' }) }, T0 + 4);
    const asked = (await s.brain.decideRequest(request.id, 'approved', ADMIN, T0 + 5)).applied!.id;
    // Not theirs to change: a project memory another wrote, one an agent wrote, one they wrote where they do not maintain, and one another person's request made.
    await project(s, alpha.id, { content: named('danas', ['lint', 'theirs'], { type: 'project' }), author: { kind: 'person', id: String(dana.id), name: 'dana' } }, T0 + 6);
    await project(s, alpha.id, { content: named('agents', ['lint'], { type: 'project' }) }, T0 + 7);
    const unkept = await project(s, beta.id, { content: named('unkept', ['lint'], { type: 'project' }), author: byEd }, T0 + 8);
    const other = await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: dana.id, requesterName: 'dana', content: named('hers', ['lint'], { type: 'project' }) }, T0 + 9);
    await s.brain.decideRequest(other.id, 'approved', ADMIN, T0 + 10);
    // Not read at all: another person's, one in the trash, and a project the reader is not in.
    await personal(s, dana.id, { content: text({ type: 'user', name: 'private', tags: ['private'] }) }, T0 + 11);
    const trashed = await personal(s, ed.id, { content: text({ type: 'user', name: 'gone', tags: ['gone'] }) }, T0 + 12);
    await s.brain.trashMemory(trashed.id, ADMIN, T0 + 13);
    const reader: BrainReader = { personId: ed.id, projectId: null, memberOf: [alpha.id, beta.id], maintainerOf: [alpha.id], console: true };
    expect(await s.brain.tagTable(reader)).toEqual([
      { tag: 'lint', yours: 4, others: 4, projects: [alpha.id, beta.id, null], projectMemories: [alpha.id, beta.id] },
      { tag: 'both', yours: 1, others: 0, projects: [alpha.id], projectMemories: [] },
      { tag: 'theirs', yours: 0, others: 1, projects: [alpha.id], projectMemories: [alpha.id] },
    ]);
    const owned = await s.brain.ownTagged(reader, 'lint');
    // The store orders by id in binary order, which a locale's order would not be.
    const byId = (a: string, b: string): number => (a < b ? -1 : Number(a > b));
    expect(owned.map((m) => m.id)).toEqual([mine.id, global.id, wrote.id, asked].sort(byId));
    expect(owned.find((m) => m.id === mine.id)).toEqual({ id: mine.id, kind: 'personal', projectId: alpha.id, versionId: mine.versionId, tags: ['both', 'lint'] });
    expect(owned.find((m) => m.id === global.id)!.projectId).toBeNull();
    // A project memory is theirs only where they maintain: with none, their personal ones are all they change.
    const member: BrainReader = { ...reader, maintainerOf: [] };
    expect((await s.brain.ownTagged(member, 'lint')).map((m) => m.id)).toEqual([mine.id, global.id].sort(byId));
    expect((await s.brain.tagTable(member))[0]).toMatchObject({ tag: 'lint', yours: 2, others: 6 });
    expect((await s.brain.ownTagged({ ...reader, maintainerOf: [beta.id] }, 'lint')).map((m) => m.id)).toContain(unkept.id);
    expect(await s.brain.ownTagged(reader, 'theirs')).toEqual([]);
    expect(await s.brain.tagTable({ personId: 999, projectId: null, memberOf: [], console: true })).toEqual([]);
  });
}
