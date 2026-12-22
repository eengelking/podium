// Contract cases for a project's memories, their requests and their flags (#1404, SPEC 13.2 and 13.3, DECISIONS 82): a request to add, update, remove or link is applied once, in the step that approves it, and a stale
// one never is; a copy of a personal memory leaves the personal memory and is purged with it; a purge leaves no request text of any kind; three different people flagging hide a project memory until a maintainer
// clears it, and hidden is worked out from the count; a maintainer acts directly and is logged. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { DAY_MS, FLAG_REASON_MAX, type BrainActor, type BrainContentIn, type BrainReader, type MemoryView, type NewMemory } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const WHY = 'it does not fit our rules';
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string, limit?: string) => expect(p).rejects.toMatchObject(limit ? { code, limit } : { code });
const text = (over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'project', name: 'Prefer tabs', description: 'When editing', body: 'Use tabs.', tags: [], resources: [], ...over });
const project = (s: Storage, projectId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'project', projectId, content: text(), author: AGENT, ...over }, now);
const personal = (s: Storage, ownerId: number, over: Partial<NewMemory> = {}, now = T0): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: text({ type: 'feedback', name: 'Mine', body: 'my own words' }), author: AGENT, ...over }, now);
/** A member who reads a project, and the same reader as its maintainer. */
const member = (personId: number, projectId: number): BrainReader => ({ personId, projectId: null, memberOf: [projectId], console: true });
const maintainer = (personId: number, projectId: number): BrainReader => ({ ...member(personId, projectId), maintainerOf: [projectId] });

export function brainProjectCases(o: Openers): void {
  onEachAdapter(o, 'approving a request to add, update, remove or link applies it once, in the step that approves it, and tells the index; a refusal inside it applies nothing (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]> = {}, now = T0 + 1) =>
      s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ name: 'New one', body: 'proposed text' }), ...over }, now);
    // An add makes a project memory with no owner, by the request, asked by the requester and approved by the maintainer.
    const add = await ask();
    // The Admin's project list counts it while it is open, and not once it is decided (#1681).
    expect(await s.brain.projectRequestCount(alpha.id)).toBe(1);
    expect((await s.projects.get(alpha.id))?.requests).toBe(1);
    const added =await s.brain.decideRequest(add.id, 'approved', ADMIN, T0 + 2);
    expect(added).toMatchObject({ state: 'approved', content: null, decidedBy: 'person:1', decidedAt: T0 + 2 });
    const made = added.applied!;
    expect(made).toMatchObject({ kind: 'project', ownerId: null, projectId: alpha.id, state: 'active', writtenBy: `request:${add.id}`, writtenByName: 'sam', approvedBy: 'person:1', approvedAt: T0 + 2, sourceMemory: null });
    expect(made.current).toMatchObject({ authorKind: 'request', askedBy: `person:${sam.id}`, approvedBy: 'person:1', content: { name: 'New one', body: 'proposed text' } });
    expect(seen).toEqual([[made.id]]);
    expect(await s.brain.projectRequestCount(alpha.id)).toBe(0);
    await refused(s.brain.decideRequest(add.id, 'approved', ADMIN, T0 + 3), 'invalid');
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(1);
    // An update makes a new version over the one the request was made from.
    const update = await ask({ action: 'update', memoryId: made.id, content: text({ name: 'New one', body: 'second text' }) }, T0 + 4);
    const updated = await s.brain.decideRequest(update.id, 'approved', ADMIN, T0 + 5);
    expect(updated.applied).toMatchObject({ id: made.id, rev: 2, current: { parentId: made.versionId, authorKind: 'request', content: { body: 'second text' } } });
    // A link makes the edge, once, and a remove moves the memory to the trash.
    const other = await project(s, alpha.id, { content: text({ name: 'Other' }) });
    const link = await ask({ action: 'link', memoryId: made.id, targetMemory: other.id, linkKind: 'related', content: undefined }, T0 + 6);
    expect(link).toMatchObject({ targetMemory: other.id, linkKind: 'related', content: null, baseVersion: updated.applied!.versionId });
    const linked = await s.brain.decideRequest(link.id, 'approved', ADMIN, T0 + 7);
    expect(linked).toMatchObject({ state: 'approved', applied: null, edge: { kind: 'related', fromId: made.id, toId: other.id, createdBy: 'person:1' } });
    expect((await s.brain.edgesOf(made.id)).map((e) => [e.kind, e.fromId, e.toId])).toEqual([['related', made.id, other.id]]);
    const remove = await ask({ action: 'remove', memoryId: other.id, content: undefined }, T0 + 8);
    const removed = await s.brain.decideRequest(remove.id, 'approved', ADMIN, T0 + 9);
    expect(removed.applied).toMatchObject({ id: other.id, state: 'trashed', trashedBy: 'person:1' });
    // The project's page counts what it keeps apart from Recently deleted, and the flagged among them (#1681).
    expect(await s.brain.projectMemoryStates(alpha.id)).toEqual({ kept: 1, flagged: 0, trashed: 1 });
    await s.brain.flagMemory(made.id, true, T0 + 9);
    expect(await s.brain.projectMemoryStates(alpha.id)).toEqual({ kept: 1, flagged: 1, trashed: 1 });
    expect(await s.projects.get(alpha.id)).toMatchObject({ memories: 2, kept: 1, flagged: 1, trashed: 1 });
    await s.brain.flagMemory(made.id, false, T0 + 9);
    // A rejection and a withdrawal apply nothing.
    const keep = await ask({ action: 'remove', memoryId: made.id, content: undefined }, T0 + 10);
    expect((await s.brain.decideRequest(keep.id, 'rejected', ADMIN, T0 + 11, { reason: WHY })).applied).toBeNull();
    expect(await s.brain.memoryHeader(made.id)).toMatchObject({ state: 'active' });
    // A refusal while applying (the project is at its limit) rolls the whole approval back: the request is open and nothing was made.
    const over = await ask({ content: text({ name: 'One too many' }) }, T0 + 12);
    await refused(s.brain.decideRequest(over.id, 'approved', ADMIN, T0 + 13, { limits: { perProject: 1 } }), 'over-limit', 'perProject');
    expect(await s.brain.getRequest(over.id)).toMatchObject({ state: 'open', decidedAt: null, decidedBy: null });
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(2);
  });

  onEachAdapter(o, 'a stale request is never approved and applies nothing: its memory changed, was trashed or purged, or the other end of its link is gone (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const other = await project(s, alpha.id, { content: text({ name: 'Other' }) });
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]>, now: number) =>
      s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ body: 'proposed' }), ...over }, now);
    const stale = await ask({}, T0 + 1);
    // A maintainer changed the memory, and the other end of a link made from its new version was trashed.
    const saved = await s.brain.saveMemory(pm.id, { version: pm.versionId!, content: text({ body: 'maintainer wrote this' }), author: ADMIN }, T0 + 2);
    const link = await ask({ action: 'link', targetMemory: other.id, linkKind: 'supersedes', content: undefined }, T0 + 2);
    expect(link.baseVersion).toBe(saved.memory.versionId);
    await s.brain.trashMemory(other.id, ADMIN, T0 + 3);
    const first = await s.brain.decideRequest(stale.id, 'approved', ADMIN, T0 + 4);
    expect(first).toMatchObject({ state: 'stale', content: null, applied: null, edge: null, decidedBy: 'person:1' });
    expect(await s.brain.decideRequest(link.id, 'approved', ADMIN, T0 + 4)).toMatchObject({ state: 'stale', applied: null, edge: null });
    expect(await s.brain.memoryView(pm.id)).toMatchObject({ rev: saved.memory.rev, versionId: saved.memory.versionId, current: { content: { body: 'maintainer wrote this' } } });
    expect(await s.brain.edgesOf(pm.id)).toEqual([]);
    await refused(s.brain.decideRequest(stale.id, 'approved', ADMIN, T0 + 5), 'invalid');
    // A memory in the trash cannot be changed by a request, and one that was purged leaves a request with no text that cannot be approved.
    const current = (await s.brain.memoryView(pm.id))!;
    const inTrash = await ask({ memoryId: pm.id, content: text({ body: 'later' }) }, T0 + 6);
    expect(inTrash.baseVersion).toBe(current.versionId);
    await s.brain.trashMemory(pm.id, ADMIN, T0 + 7);
    expect(await s.brain.decideRequest(inTrash.id, 'approved', ADMIN, T0 + 8)).toMatchObject({ state: 'stale', applied: null });
    const purged = await project(s, alpha.id, { content: text({ name: 'Doomed' }) });
    const doomed = await ask({ memoryId: purged.id }, T0 + 9);
    await s.brain.purgeExposedSecret(purged.id, ADMIN, T0 + 10);
    expect(await s.brain.decideRequest(doomed.id, 'approved', ADMIN, T0 + 11)).toMatchObject({ state: 'stale', content: null, applied: null });
    expect(await s.brain.memoryView(purged.id)).toMatchObject({ state: 'deleted', current: null });
  });

  onEachAdapter(o, 'submitting a personal memory sends a copy: the personal memory stays, only its owner may send it, and approving makes a project memory that names its source (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const kay = await person(s, 'kay');
    const alpha = await s.projects.create('alpha', T0);
    const mine = await personal(s, sam.id, { projectId: alpha.id });
    const copy = await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: mine.id }, T0 + 1);
    expect(copy).toMatchObject({ action: 'add', memoryId: null, sourceMemory: mine.id, baseVersion: mine.versionId, state: 'open', content: { name: 'Mine', body: 'my own words', type: 'feedback' } });
    expect(await s.brain.memoryView(mine.id)).toMatchObject({ state: 'active', ownerId: sam.id, current: { content: { body: 'my own words' } } });
    // Another person's memory, a project memory, a memory that is not there and a copy that brings its own text are all refused.
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: kay.id, requesterName: 'kay', sourceMemory: mine.id }, T0 + 1), 'not-found');
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: (await project(s, alpha.id)).id }, T0 + 1), 'not-found');
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: 'nope' }, T0 + 1), 'not-found');
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: mine.id, content: text() }, T0 + 1), 'invalid');
    await refused(s.brain.openRequest({ action: 'update', memoryId: (await project(s, alpha.id)).id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: mine.id }, T0 + 1), 'invalid');
    const decided = await s.brain.decideRequest(copy.id, 'approved', ADMIN, T0 + 2);
    expect(decided.applied).toMatchObject({ kind: 'project', ownerId: null, sourceMemory: mine.id, sourceVersion: mine.versionId, current: { content: { body: 'my own words' } } });
    // The personal memory is the person's still, and the project's is its own, with no owner.
    expect(await s.brain.memoryHeader(mine.id)).toMatchObject({ state: 'active', kind: 'personal', ownerId: sam.id });
  });

  onEachAdapter(o, 'a purge leaves no request text of any kind: a request about the memory, a copy made from it, and the copies of a person who is deleted; none can then be approved (#1404)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const sam = await person(s, 'sam');
    const kay = await person(s, 'kay');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const other = await project(s, alpha.id, { content: text({ name: 'Other' }) });
    const mine = await personal(s, sam.id, { projectId: alpha.id });
    const hers = await personal(s, kay.id, { projectId: alpha.id });
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]>, who = sam, now = T0 + 1) =>
      s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: who.id, requesterName: who.name, content: text({ name: 'Another' }), ...over }, now);
    const update = await ask({ action: 'update', memoryId: pm.id });
    const copy = await ask({ content: undefined, sourceMemory: mine.id });
    const herCopy = await ask({ content: undefined, sourceMemory: hers.id }, kay);
    const unrelated = await ask({});
    const link = await ask({ action: 'link', memoryId: pm.id, targetMemory: other.id, linkKind: 'related', content: undefined });
    const texts = async () => Object.fromEntries((await s.brain.listRequests({ projectId: alpha.id }, { pageSize: 50 }, { withContent: true })).rows.map((r) => [r.id, r.content]));
    expect((await texts())[copy.id]).toMatchObject({ body: 'my own words' });
    // The copy's source goes to the trash and is purged: the copy loses its text, the others keep theirs.
    await s.brain.trashMemory(mine.id, ADMIN, T0 + 2);
    expect((await texts())[copy.id]).toMatchObject({ body: 'my own words' });
    await s.brain.purgeExposedSecret(mine.id, ADMIN, T0 + 3);
    expect(await texts()).toMatchObject({ [copy.id]: null, [update.id]: { name: 'Another' }, [herCopy.id]: { body: 'my own words' }, [unrelated.id]: { name: 'Another' }, [link.id]: null });
    // A request about the memory loses its text the same way, and a request to add that is no copy holds nothing of it.
    expect(await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 4)).toMatchObject({ requests: 1 });
    expect(await texts()).toMatchObject({ [update.id]: null, [unrelated.id]: { name: 'Another' }, [herCopy.id]: { body: 'my own words' } });
    // A person who is deleted: every copy from their memories loses its text.
    expect(await s.brain.purgePerson(kay.id, T0 + 5)).toBe(1);
    expect(await texts()).toMatchObject({ [copy.id]: null, [update.id]: null, [herCopy.id]: null, [unrelated.id]: { name: 'Another' }, [link.id]: null });
    // None of them can be approved, and approving applies nothing: only the unrelated one makes a memory.
    for (const r of [copy, update, herCopy, link]) expect(await s.brain.decideRequest(r.id, 'approved', ADMIN, T0 + 6)).toMatchObject({ state: 'stale', content: null, applied: null, edge: null });
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(1);
    expect(await s.brain.decideRequest(unrelated.id, 'approved', ADMIN, T0 + 7)).toMatchObject({ state: 'approved', applied: { current: { content: { name: 'Another' } } } });
    // Nothing of the purged text is in the database: no version, and no request row that still holds content.
    expect([await adapter.countWhere(s, 'brain_versions', 'memory_id', mine.id), await adapter.countWhere(s, 'brain_requests', 'source_memory', mine.id)]).toEqual([0, 1]);
  });

  onEachAdapter(o, 'requests are listed for a project or a person, by state, newest first and paged, with no text unless it is asked for, and each is read by its id (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const kay = await person(s, 'kay');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const ask = (who: { id: number; name: string }, projectId: number, name: string, now: number) =>
      s.brain.openRequest({ action: 'add', memoryId: null, projectId, requesterId: who.id, requesterName: who.name, content: text({ name }) }, now);
    const a = await ask(sam, alpha.id, 'a', T0 + 1);
    const b = await ask(kay, alpha.id, 'b', T0 + 2);
    const c = await ask(sam, beta.id, 'c', T0 + 3);
    const d = await ask(sam, alpha.id, 'd', T0 + 3);
    await s.brain.decideRequest(b.id, 'rejected', ADMIN, T0 + 4, { reason: WHY });
    const ids = async (q: Parameters<Storage['brain']['listRequests']>[0], page?: { page: number; pageSize: number }) => (await s.brain.listRequests(q, page)).rows.map((r) => r.id);
    expect(await ids({ projectId: alpha.id })).toEqual([d.id, b.id, a.id]);
    expect(await ids({ requesterId: sam.id })).toEqual([d.id, c.id, a.id]);
    expect(await ids({ projectId: alpha.id, requesterId: sam.id })).toEqual([d.id, a.id]);
    expect(await ids({ projectId: alpha.id, states: ['open'] })).toEqual([d.id, a.id]);
    expect(await ids({ projectId: alpha.id, states: ['rejected', 'approved'] })).toEqual([b.id]);
    expect(await ids({ projectId: beta.id, states: ['stale'] })).toEqual([]);
    const second = await s.brain.listRequests({ projectId: alpha.id }, { page: 2, pageSize: 2 });
    expect([second.total, second.page, second.pageSize, second.rows.map((r) => r.id)]).toEqual([3, 2, 2, [a.id]]);
    // A list holds no text unless it is asked for; one request is read by its id, the same way.
    expect((await s.brain.listRequests({ projectId: alpha.id })).rows.map((r) => r.content)).toEqual([null, null, null]);
    expect((await s.brain.listRequests({ projectId: alpha.id, states: ['open'] }, undefined, { withContent: true })).rows.map((r) => r.content?.name)).toEqual(['d', 'a']);
    expect(await s.brain.getRequest(a.id)).toMatchObject({ id: a.id, requesterName: 'sam', content: null, state: 'open' });
    expect(await s.brain.getRequest(a.id, { withContent: true })).toMatchObject({ content: { name: 'a' } });
    expect(await s.brain.getRequest('nope')).toBeUndefined();
    await refused(s.brain.listRequests({}), 'invalid');
  });

  onEachAdapter(o, 'a request names only what its reader may read: not a project they are not in, and not a memory hidden by flags unless they maintain it (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const pm = await project(s, alpha.id);
    const flaggers = [await person(s, 'f1'), await person(s, 'f2'), await person(s, 'f3')];
    const ask = (reader: BrainReader, projectId = alpha.id) =>
      s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId, requesterId: sam.id, requesterName: 'sam', content: text({ body: 'x' }), reader }, T0 + 5);
    expect((await ask(member(sam.id, alpha.id))).state).toBe('open');
    await refused(ask(member(sam.id, beta.id)), 'not-found');
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text(), reader: member(sam.id, beta.id) }, T0 + 5), 'not-found');
    for (const f of flaggers) await s.brain.flag(pm.id, f.id, T0 + 2);
    await refused(ask(member(sam.id, alpha.id)), 'not-found');
    expect((await ask(maintainer(sam.id, alpha.id))).state).toBe('open');
  });

  onEachAdapter(o, 'three different people flagging hide a project memory until a maintainer clears the flags; the same person twice, or a flag and an unsafe vote, count once (#1404)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const [a, b, c] = [await person(s, 'a'), await person(s, 'b'), await person(s, 'c')] as [{ id: number }, { id: number }, { id: number }];
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const mine = await personal(s, a.id);
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    expect(await s.brain.flaggerCount(pm.id)).toBe(0);
    expect(await s.brain.flag(pm.id, a.id, T0 + 1)).toMatchObject({ added: true, flaggers: 1, hidden: false, becameHidden: false, memory: { state: 'flagged' } });
    expect(await s.brain.flag(pm.id, a.id, T0 + 2)).toMatchObject({ added: false, flaggers: 1, hidden: false });
    // An unsafe vote is its person's flag too: by the person who flagged it already it adds none, by another it adds one, and the index is told either way.
    seen.length = 0;
    await s.brain.castVote({ memoryId: pm.id, personId: a.id, agent: { id: '9' }, reason: 'unsafe' }, T0 + 3);
    expect(await s.brain.flaggerCount(pm.id)).toBe(1);
    await s.brain.castVote({ memoryId: pm.id, personId: b.id, agent: { id: '9' }, reason: 'unsafe' }, T0 + 4);
    expect(await s.brain.flaggerCount(pm.id)).toBe(2);
    expect(seen).toContainEqual([pm.id]);
    expect(await s.brain.flag(pm.id, b.id, T0 + 5)).toMatchObject({ added: false, flaggers: 2, hidden: false });
    expect(await s.brain.isHidden(pm.id)).toBe(false);
    // The third person hides it, once.
    expect(await s.brain.flag(pm.id, c.id, T0 + 6)).toMatchObject({ added: true, flaggers: 3, hidden: true, becameHidden: true });
    expect(await s.brain.flag(pm.id, c.id, T0 + 7)).toMatchObject({ added: false, flaggers: 3, hidden: true, becameHidden: false });
    expect(await s.brain.isHidden(pm.id)).toBe(true);
    // A member and their agent no longer read it, in a list, a search summary, the tags or the index; its maintainer does, flagged, with the count.
    const reader = member(a.id, alpha.id);
    const boss = maintainer(a.id, alpha.id);
    const listed = async (r: BrainReader) => (await s.brain.listReadable(r, { sort: 'changed', kind: 'project' })).rows;
    expect(await listed(reader)).toEqual([]);
    expect(await listed(boss)).toMatchObject([{ id: pm.id, state: 'flagged', flaggers: 3, hidden: true }]);
    expect(await s.brain.readableSummaries(reader, [pm.id])).toEqual([]);
    expect((await s.brain.readableSummaries(boss, [pm.id])).map((x) => [x.id, x.state])).toEqual([[pm.id, 'flagged']]);
    expect(await s.brain.tagCounts(reader)).toEqual([]);
    const withTag = await project(s, alpha.id, { content: text({ name: 'tagged', tags: ['t'] }) });
    for (const f of [a, b, c]) await s.brain.flag(withTag.id, f.id, T0 + 8);
    expect(await s.brain.tagCounts(reader)).toEqual([]);
    expect(await s.brain.tagCounts(boss)).toEqual([{ tag: 't', count: 1 }]);
    expect((await s.brain.indexBatch(0, 100)).items.map((i) => i.id)).toEqual([mine.id]);
    expect((await s.brain.indexRevs(0, 100)).items.map((i) => i.id)).toEqual([mine.id]);
    expect(await s.brain.indexedMemory(pm.id)).toBeNull();
    // A personal memory is never hidden, whoever flags it.
    for (const f of [a, b, c]) await s.brain.flag(mine.id, f.id, T0 + 9);
    expect(await s.brain.isHidden(mine.id)).toBe(false);
    expect((await s.brain.indexBatch(0, 100)).items.map((i) => i.id)).toEqual([mine.id]);
    // Clearing empties the flaggers: it is active and read again, and the index is told.
    seen.length = 0;
    expect(await s.brain.clearFlags(pm.id, T0 + 10)).toMatchObject({ state: 'active' });
    expect(seen).toContainEqual([pm.id]);
    expect([await s.brain.flaggerCount(pm.id), await s.brain.isHidden(pm.id)]).toEqual([0, false]);
    expect((await listed(reader)).map((r) => [r.id, r.flaggers, r.hidden])).toEqual([[pm.id, 0, false]]);
    expect((await s.brain.indexBatch(0, 100)).items.map((i) => i.id)).toEqual([pm.id, mine.id]);
    expect((await s.brain.indexedMemory(pm.id))!.state).toBe('active');
    // The same people may flag it again, and a memory that is not read cannot be flagged or cleared.
    expect(await s.brain.flag(pm.id, a.id, T0 + 11)).toMatchObject({ added: true, flaggers: 1 });
    await refused(s.brain.flag('nope', a.id, T0 + 11), 'not-found');
    await refused(s.brain.flag(pm.id, 0, T0 + 11), 'invalid');
    await refused(s.brain.clearFlags('nope', T0 + 11), 'not-found');
    // A purge removes who flagged it with the rest of what is kept about the memory.
    await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 12);
    expect([await s.brain.flaggerCount(pm.id), await adapter.countWhere(s, 'brain_flags', 'memory_id', pm.id)]).toEqual([0, 0]);
  });

  onEachAdapter(o, 'two flags by the same person made at once add one flag: exactly one call reports added, and one row is kept (#1404)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const a = await person(s, 'a');
    const alpha = await s.projects.create('alpha', T0);
    for (let round = 0; round < 5; round++) {
      const pm = await project(s, alpha.id);
      const out = await Promise.all([s.brain.flag(pm.id, a.id, T0 + 1), s.brain.flag(pm.id, a.id, T0 + 1), s.brain.flag(pm.id, a.id, T0 + 1)]);
      expect(out.filter((r) => r.added), `round ${round}`).toHaveLength(1);
      expect(out.map((r) => r.flaggers)).toEqual([1, 1, 1]);
      expect([await s.brain.flaggerCount(pm.id), await adapter.countWhere(s, 'brain_flags', 'memory_id', pm.id)]).toEqual([1, 1]);
    }
  });

  onEachAdapter(o, 'the number of flaggers that hides a memory is the Admin\'s limit, and a change of it hides and shows memories and tells the index (#1404)', async (s) => {
    const [a, b, c] = [await person(s, 'a'), await person(s, 'b'), await person(s, 'c')] as [{ id: number }, { id: number }, { id: number }];
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    expect((await s.brain.brainLimits()).flagsToHide).toBe(3);
    for (const bad of [0, 21, 1.5, '3']) expect(await s.brain.setBrainLimits({ flagsToHide: bad }, T0 + 1)).toMatchObject({ ok: false });
    expect(await s.brain.setBrainLimits({ flagsToHide: 2 }, T0 + 1)).toMatchObject({ ok: true, limits: { flagsToHide: 2 } });
    await s.brain.flag(pm.id, a.id, T0 + 2);
    expect(await s.brain.isHidden(pm.id)).toBe(false);
    expect(await s.brain.flag(pm.id, b.id, T0 + 3)).toMatchObject({ flaggers: 2, hidden: true, becameHidden: true });
    expect(await s.brain.listReadable(member(c.id, alpha.id), { sort: 'changed' })).toMatchObject({ total: 0 });
    // A higher limit shows it again, and the index is told in the same call that changed the limit.
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    expect(await s.brain.setBrainLimits({ flagsToHide: 3 }, T0 + 4)).toMatchObject({ ok: true });
    expect(seen).toEqual([[pm.id]]);
    expect(await s.brain.isHidden(pm.id)).toBe(false);
    expect((await s.brain.indexedMemory(pm.id))!.id).toBe(pm.id);
    expect(await s.brain.listReadable(member(c.id, alpha.id), { sort: 'changed' })).toMatchObject({ total: 1 });
    // A lower one hides it, and a limit given by the caller wins over the saved one.
    seen.length = 0;
    await s.brain.setBrainLimits({ flagsToHide: 1 }, T0 + 5);
    expect(seen).toEqual([[pm.id]]);
    expect(await s.brain.indexedMemory(pm.id)).toBeNull();
    expect(await s.brain.flag(pm.id, c.id, T0 + 6, { flagsToHide: 4 })).toMatchObject({ flaggers: 3, hidden: false });
  });

  onEachAdapter(o, 'a maintainer adds, updates, removes and links a project\'s memories directly, each once and in one step, and only a project memory (#1404)', async (s) => {
    const ed = await person(s, 'ed');
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const by: BrainActor = { kind: 'person', id: String(ed.id), name: 'ed' };
    const seen: string[][] = [];
    s.brain.onChange((ids) => void seen.push(ids));
    const added = await s.brain.actProject({ action: 'add', projectId: alpha.id, content: text({ name: 'Rule' }) }, by, T0 + 1);
    expect(added).toMatchObject({ changed: true, edge: null, memory: { kind: 'project', ownerId: null, projectId: alpha.id, writtenBy: `person:${ed.id}`, state: 'active' } });
    const rule = added.memory!;
    expect(seen).toEqual([[rule.id]]);
    const updated = await s.brain.actProject({ action: 'update', memoryId: rule.id, version: rule.versionId!, content: text({ name: 'Rule', body: 'new body' }) }, by, T0 + 2);
    expect(updated).toMatchObject({ changed: true, memory: { rev: 2, current: { content: { body: 'new body' } } } });
    // The same text again changes nothing, and a version that is no longer current is refused.
    expect(await s.brain.actProject({ action: 'update', memoryId: rule.id, version: updated.memory!.versionId!, content: text({ name: 'Rule', body: 'new body' }) }, by, T0 + 3)).toMatchObject({ changed: false });
    await refused(s.brain.actProject({ action: 'update', memoryId: rule.id, version: rule.versionId!, content: text({ body: 'late' }) }, by, T0 + 3), 'version-mismatch');
    const other = (await s.brain.actProject({ action: 'add', projectId: alpha.id, content: text({ name: 'Other' }) }, by, T0 + 4)).memory!;
    const linked = await s.brain.actProject({ action: 'link', memoryId: rule.id, targetMemory: other.id, linkKind: 'supersedes' }, by, T0 + 5);
    expect(linked).toMatchObject({ memory: null, changed: true, edge: { kind: 'supersedes', fromId: rule.id, toId: other.id, createdBy: `person:${ed.id}` } });
    expect(await s.brain.actProject({ action: 'link', memoryId: rule.id, targetMemory: other.id, linkKind: 'supersedes' }, by, T0 + 5)).toMatchObject({ changed: false });
    const removed = await s.brain.actProject({ action: 'remove', memoryId: other.id }, by, T0 + 6);
    expect(removed).toMatchObject({ changed: true, memory: { state: 'trashed', trashedBy: `person:${ed.id}`, trashReason: null } });
    // A remove that names why keeps it, checked as any trash reason is (#1697).
    const doomed = (await s.brain.actProject({ action: 'add', projectId: beta.id, content: text({ name: 'Doomed' }) }, by, T0 + 6)).memory!;
    await refused(s.brain.actProject({ action: 'remove', memoryId: doomed.id, reason: 'r'.repeat(301) }, by, T0 + 6), 'invalid');
    expect(await s.brain.actProject({ action: 'remove', memoryId: doomed.id, reason: 'Replaced by the new rule' }, by, T0 + 6)).toMatchObject({ memory: { state: 'trashed', trashReason: 'Replaced by the new rule' } });
    // A personal memory is not a project's, the other end of a link is in the same project, and a link is between two memories.
    const mine = await personal(s, ed.id);
    const elsewhere = await project(s, beta.id);
    await refused(s.brain.actProject({ action: 'update', memoryId: mine.id, version: mine.versionId!, content: text() }, by, T0 + 7), 'not-found');
    await refused(s.brain.actProject({ action: 'remove', memoryId: mine.id }, by, T0 + 7), 'not-found');
    await refused(s.brain.actProject({ action: 'link', memoryId: rule.id, targetMemory: mine.id, linkKind: 'related' }, by, T0 + 7), 'not-found');
    await refused(s.brain.actProject({ action: 'link', memoryId: rule.id, targetMemory: elsewhere.id, linkKind: 'related' }, by, T0 + 7), 'not-found');
    await refused(s.brain.actProject({ action: 'link', memoryId: rule.id, targetMemory: rule.id, linkKind: 'related' }, by, T0 + 7), 'invalid');
    await refused(s.brain.actProject({ action: 'add', projectId: 0, content: text() }, by, T0 + 7), 'invalid');
    expect(await s.brain.projectMemoryCount(alpha.id)).toBe(2);
  });

  onEachAdapter(o, "an approved removal keeps the requester's reason on the trashed memory and drops it at a purge or an expiry: a tombstone keeps only the words an Admin typed for their own delete (#1697)", async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const removedByRequest = async (name: string, requestReason?: string): Promise<string> => {
      const m = await project(s, alpha.id, { content: text({ name }) });
      const sent = await s.brain.openRequest({ action: 'remove', memoryId: m.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', ...(requestReason === undefined ? {} : { requestReason }) }, T0 + 1);
      // The one who decides is a person, an Admin who maintains the project included: the words are still the requester's.
      const done = await s.brain.decideRequest(sent.id, 'approved', ADMIN, T0 + 2);
      expect(done.applied).toMatchObject({ state: 'trashed', trashedByName: 'Root', trashReason: requestReason ?? null });
      return m.id;
    };
    const purged = await removedByRequest('Purged', 'sam says it is wrong');
    await s.brain.purgeExposedSecret(purged, ADMIN, T0 + 3);
    expect(await s.brain.memoryHeader(purged)).toMatchObject({ state: 'deleted', trashReason: null });
    const typed = await removedByRequest('Typed', 'sam says it is wrong');
    await s.brain.purgeExposedSecret(typed, ADMIN, T0 + 3, 'A key was pasted');
    expect(await s.brain.memoryHeader(typed)).toMatchObject({ trashReason: 'A key was pasted' });
    await removedByRequest('Bare');
    // A review's words, approved by a person, are the reviewing model's.
    const reviewed = await project(s, alpha.id, { content: text({ name: 'Reviewed' }) });
    await s.brain.trashMemory(reviewed.id, { kind: 'review', id: 'run-1', name: 'a review' }, T0 + 2, undefined, 'the model says it is stale');
    // An Admin's own delete keeps their reason through the window.
    const admins = await project(s, alpha.id, { content: text({ name: 'Admins' }) });
    await s.brain.trashMemory(admins.id, ADMIN, T0 + 2, undefined, 'Against policy');
    const expired = await removedByRequest('Expired', 'sam says it is old');
    await s.brain.sweepBrain(T0 + 40 * DAY_MS);
    for (const id of [expired, reviewed.id]) expect(await s.brain.memoryHeader(id)).toMatchObject({ state: 'deleted', deleteReason: 'expired', trashReason: null });
    expect(await s.brain.memoryHeader(admins.id)).toMatchObject({ state: 'deleted', deleteReason: 'expired', trashReason: 'Against policy' });
  });

  onEachAdapter(o, 'a requester sees how a request ended once: the unseen outcomes are theirs alone, newest decided first, and marking one seen removes it from them (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const kay = await person(s, 'kay');
    const alpha = await s.projects.create('alpha', T0);
    const ask = (who: { id: number; name: string }, name: string, now: number) =>
      s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: who.id, requesterName: who.name, content: text({ name }) }, now);
    const a = await ask(sam, 'a', T0 + 1);
    const b = await ask(sam, 'b', T0 + 2);
    const c = await ask(sam, 'c', T0 + 3);
    const hers = await ask(kay, 'hers', T0 + 3);
    expect((await s.brain.unseenOutcomes(sam.id)).total).toBe(0);
    await s.brain.decideRequest(a.id, 'approved', ADMIN, T0 + 4);
    await s.brain.decideRequest(b.id, 'rejected', ADMIN, T0 + 5, { reason: WHY });
    await s.brain.decideRequest(hers.id, 'rejected', ADMIN, T0 + 5, { reason: WHY });
    // An open request has no outcome yet.
    expect((await s.brain.unseenOutcomes(sam.id)).rows.map((r) => [r.id, r.state, r.outcomeSeenAt])).toEqual([[b.id, 'rejected', null], [a.id, 'approved', null]]);
    expect(await s.brain.markOutcomeSeen(b.id, sam.id, T0 + 6)).toMatchObject({ id: b.id, outcomeSeenAt: T0 + 6 });
    // Seen again keeps the first time. Someone else's request, a request that is open and one that is not there are not found.
    expect(await s.brain.markOutcomeSeen(b.id, sam.id, T0 + 7)).toMatchObject({ outcomeSeenAt: T0 + 6 });
    await refused(s.brain.markOutcomeSeen(hers.id, sam.id, T0 + 7), 'not-found');
    await refused(s.brain.markOutcomeSeen(c.id, sam.id, T0 + 7), 'not-found');
    await refused(s.brain.markOutcomeSeen('nope', sam.id, T0 + 7), 'not-found');
    expect((await s.brain.unseenOutcomes(sam.id)).rows.map((r) => r.id)).toEqual([a.id]);
    expect((await s.brain.unseenOutcomes(kay.id)).rows.map((r) => r.id)).toEqual([hers.id]);
    expect((await s.brain.unseenOutcomes(sam.id)).rows[0]!.content).toBeNull();
  });

  onEachAdapter(o, 'a person who leaves a project no longer reads its memories, and what they contributed stays (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const request = await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ name: 'Mine to give' }) }, T0 + 1);
    const approved = (await s.brain.decideRequest(request.id, 'approved', ADMIN, T0 + 2)).applied!;
    const members = member(sam.id, alpha.id);
    const left = { personId: sam.id, projectId: null, memberOf: [], console: true };
    expect((await s.brain.readableSummaries(members, [approved.id])).map((x) => x.id)).toEqual([approved.id]);
    expect(await s.brain.readableSummaries(left, [approved.id])).toEqual([]);
    expect(await s.brain.listReadable(left, { sort: 'changed' })).toMatchObject({ total: 0 });
    expect(await s.brain.tagCounts(left)).toEqual([]);
    // The memory they contributed, its version and who it was asked by, and their request, are all there.
    expect(await s.brain.memoryView(approved.id)).toMatchObject({ state: 'active', current: { askedBy: `person:${sam.id}`, authorName: 'sam' } });
    expect((await s.brain.listRequests({ requesterId: sam.id })).rows.map((r) => [r.id, r.state])).toEqual([[request.id, 'approved']]);
  });
  onEachAdapter(o, 'a rejection needs a reason of 10 to 200 characters after trimming, an approval or a withdrawal takes none, and the reason stays on the decided request and is read with it (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const ask = (name: string, now: number) => s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ name }) }, now);
    const r = await ask('a', T0 + 1);
    // A missing, short or long reason refuses the rejection and leaves the request open, as does a reason on an approval or a withdrawal; the length is of the trimmed text.
    for (const reason of [undefined, '', '   ', 'N/A', '123456789', '  123456789  ', 'x'.repeat(201), `  ${'y'.repeat(201)}  `]) {
      await refused(s.brain.decideRequest(r.id, 'rejected', ADMIN, T0 + 2, reason === undefined ? undefined : { reason }), 'invalid');
    }
    await refused(s.brain.decideRequest(r.id, 'approved', ADMIN, T0 + 2, { reason: WHY }), 'invalid');
    await refused(s.brain.decideRequest(r.id, 'withdrawn', ADMIN, T0 + 2, { reason: WHY }), 'invalid');
    expect(await s.brain.getRequest(r.id)).toMatchObject({ state: 'open', decisionReason: null });
    // Ten and 200 characters are accepted, and the reason is kept trimmed.
    const edge = await ask('b', T0 + 3);
    expect(await s.brain.decideRequest(edge.id, 'rejected', ADMIN, T0 + 4, { reason: '  1234567890  ' })).toMatchObject({ state: 'rejected', decisionReason: '1234567890' });
    const long = await ask('c', T0 + 3);
    expect((await s.brain.decideRequest(long.id, 'rejected', ADMIN, T0 + 4, { reason: 'z'.repeat(200) })).decisionReason).toBe('z'.repeat(200));
    // It is read with the request, in a list and by id, and a request decided another way has none.
    const approved = await s.brain.decideRequest(r.id, 'approved', ADMIN, T0 + 5);
    expect(approved.decisionReason).toBeNull();
    expect(await s.brain.getRequest(edge.id)).toMatchObject({ decisionReason: '1234567890', content: null });
    expect((await s.brain.listRequests({ requesterId: sam.id, states: ['rejected'] })).rows.map((x) => [x.id, x.decisionReason?.length])).toEqual([[long.id, 200], [edge.id, 10]]);
    // The reason is not memory text: a purge blanks the proposed text and leaves what a maintainer typed, and it lasts as long as the decided row (90 days).
    const doomed = await project(s, alpha.id);
    const about = await s.brain.openRequest({ action: 'update', memoryId: doomed.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ body: 'x' }) }, T0 + 6);
    await s.brain.decideRequest(about.id, 'rejected', ADMIN, T0 + 7, { reason: WHY });
    await s.brain.purgeExposedSecret(doomed.id, ADMIN, T0 + 8);
    expect(await s.brain.getRequest(about.id, { withContent: true })).toMatchObject({ content: null, decisionReason: WHY });
    expect(await s.brain.sweepBrain(T0 + 7 + 90 * DAY_MS + 1)).toMatchObject({ requests: 4 });
    expect(await s.brain.getRequest(about.id)).toBeUndefined();
    expect(await s.brain.getRequest(long.id)).toBeUndefined();
  });

  onEachAdapter(o, 'a request may carry the requester\'s reason of up to 300 characters, trimmed, on every action; it is read with the request without its text and a purge blanks it with the text (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const other = await project(s, alpha.id, { content: text({ name: 'Other' }) });
    const mine = await personal(s, sam.id, { projectId: alpha.id });
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]>, now = T0 + 1) =>
      s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ name: 'New' }), ...over }, now);
    // Trimmed, and empty is none; 300 characters after trimming are fine and 301 are refused, whatever the action.
    expect((await ask({ requestReason: '  because it is true  ' })).requestReason).toBe('because it is true');
    for (const none of [undefined, '', '   \n ']) expect((await ask({ requestReason: none })).requestReason).toBeNull();
    expect((await ask({ requestReason: ` ${'r'.repeat(300)} ` })).requestReason).toBe('r'.repeat(300));
    await refused(ask({ requestReason: 'r'.repeat(301) }), 'invalid');
    await refused(ask({ requestReason: `  ${'r'.repeat(301)}  ` }), 'invalid');
    const update = await ask({ action: 'update', memoryId: pm.id, requestReason: 'fix the typo' });
    const remove = await ask({ action: 'remove', memoryId: other.id, content: undefined, requestReason: 'it is wrong, see x' });
    const link = await ask({ action: 'link', memoryId: pm.id, targetMemory: other.id, linkKind: 'related', content: undefined, requestReason: 'they go together' });
    const copy = await ask({ content: undefined, sourceMemory: mine.id, requestReason: 'worth sharing: my own words' });
    const reasons = async () => Object.fromEntries((await s.brain.listRequests({ requesterId: sam.id, states: ['open'] }, { pageSize: 50 })).rows.map((r) => [r.id, r.requestReason]));
    // It is read in a list and by id without the text, and it stays when the request is decided.
    expect(await reasons()).toMatchObject({ [update.id]: 'fix the typo', [remove.id]: 'it is wrong, see x', [link.id]: 'they go together', [copy.id]: 'worth sharing: my own words' });
    expect(await s.brain.getRequest(update.id)).toMatchObject({ requestReason: 'fix the typo', content: null });
    expect(await s.brain.decideRequest(update.id, 'rejected', ADMIN, T0 + 2, { reason: WHY })).toMatchObject({ requestReason: 'fix the typo' });
    expect((await s.brain.unseenOutcomes(sam.id)).rows[0]).toMatchObject({ id: update.id, requestReason: 'fix the typo' });
    // A purge of the memory a request is about, or of the one a copy was made from, blanks the reason beside the text, even where there is no text; another request's stays.
    expect(await s.brain.purgeExposedSecret(other.id, ADMIN, T0 + 3)).toMatchObject({ requests: 1 });
    expect(await s.brain.getRequest(remove.id)).toMatchObject({ requestReason: null });
    expect(await s.brain.getRequest(update.id)).toMatchObject({ requestReason: 'fix the typo' });
    await s.brain.purgeExposedSecret(mine.id, ADMIN, T0 + 4);
    expect(await s.brain.getRequest(copy.id)).toMatchObject({ requestReason: null });
    expect(await s.brain.getRequest(link.id)).toMatchObject({ requestReason: 'they go together' });
  });

  onEachAdapter(o, 'the people who flag a memory are listed by when they flagged and by person, with names only, and an unsafe vote is one of them (#1404)', async (s) => {
    const [a, b, c] = [await person(s, 'a'), await person(s, 'b'), await person(s, 'c')] as [{ id: number }, { id: number }, { id: number }];
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    expect(await s.brain.flaggers(pm.id)).toEqual([]);
    await s.brain.flag(pm.id, c.id, T0 + 1);
    await s.brain.flag(pm.id, a.id, T0 + 2);
    await s.brain.flag(pm.id, a.id, T0 + 9);
    await s.brain.castVote({ memoryId: pm.id, personId: b.id, agent: { id: '9' }, reason: 'unsafe' }, T0 + 2);
    // By when each flagged, then by person id (a and b made theirs in the same millisecond), and a second flag by the same person keeps the first.
    // `reason` is null for a flag made with no words, and an unsafe vote's flag carries the vote's one word (#1586).
    expect(await s.brain.flaggers(pm.id)).toEqual([{ personId: c.id, personName: 'c', t: T0 + 1, reason: null }, { personId: a.id, personName: 'a', t: T0 + 2, reason: null }, { personId: b.id, personName: 'b', t: T0 + 2, reason: 'unsafe' }]);
    expect(Object.keys((await s.brain.flaggers(pm.id))[0]!).sort((x, y) => x.localeCompare(y))).toEqual(['personId', 'personName', 'reason', 't']);
    await s.brain.clearFlags(pm.id, T0 + 10);
    expect(await s.brain.flaggers(pm.id)).toEqual([]);
    expect(await s.brain.flaggers('nope')).toEqual([]);
  });

  onEachAdapter(o, 'a flag keeps the reason its person gave, the first one stands, and it goes with the flag when the flags are cleared (#1586)', async (s) => {
    expect(FLAG_REASON_MAX).toBe(500);
    const [a, b, c] = [await person(s, 'a'), await person(s, 'b'), await person(s, 'c')] as [{ id: number }, { id: number }, { id: number }];
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const long = 'é'.repeat(FLAG_REASON_MAX);
    expect(await s.brain.flag(pm.id, a.id, T0 + 1, undefined, '  The numbers are out of date.  ')).toMatchObject({ added: true, flaggers: 1 });
    // The same person again changes nothing, and the first reason stands.
    expect(await s.brain.flag(pm.id, a.id, T0 + 2, undefined, 'a different reason')).toMatchObject({ added: false, flaggers: 1 });
    // Words that are only spaces are no reason, and a reason at the limit is kept whole.
    expect(await s.brain.flag(pm.id, b.id, T0 + 3, undefined, '   ')).toMatchObject({ added: true, flaggers: 2 });
    expect(await s.brain.flag(pm.id, c.id, T0 + 4, undefined, long)).toMatchObject({ added: true, flaggers: 3 });
    expect(await s.brain.flaggers(pm.id)).toEqual([
      { personId: a.id, personName: 'a', t: T0 + 1, reason: 'The numbers are out of date.' }, { personId: b.id, personName: 'b', t: T0 + 3, reason: null }, { personId: c.id, personName: 'c', t: T0 + 4, reason: long },
    ]);
    // More than the limit is refused and flags nothing.
    const mine = await personal(s, a.id);
    await refused(s.brain.flag(mine.id, a.id, T0 + 5, undefined, 'x'.repeat(FLAG_REASON_MAX + 1)), 'invalid');
    expect(await s.brain.flaggerCount(mine.id)).toBe(0);
    // A personal memory keeps its owner's flag with its reason too, and clearing the flags takes the reasons with them.
    await s.brain.flag(mine.id, a.id, T0 + 6, undefined, 'my agent was unsure');
    expect(await s.brain.flaggers(mine.id)).toEqual([{ personId: a.id, personName: 'a', t: T0 + 6, reason: 'my agent was unsure' }]);
    await s.brain.clearFlags(pm.id, T0 + 7);
    expect(await s.brain.flaggers(pm.id)).toEqual([]);
    await s.brain.flag(pm.id, a.id, T0 + 8);
    expect(await s.brain.flaggers(pm.id)).toEqual([{ personId: a.id, personName: 'a', t: T0 + 8, reason: null }]);
  });

  onEachAdapter(o, "a later reason from the same person replaces one that is none or only an unsafe vote's word, and a real earlier reason stands (#1586)", async (s) => {
    const [a, b, c] = [await person(s, 'a'), await person(s, 'b'), await person(s, 'c')] as [{ id: number }, { id: number }, { id: number }];
    const pm = await project(s, (await s.projects.create('alpha', T0)).id);
    // An unsafe vote flags with its word; a flag the same person makes later, with an explanation, replaces it and is not a second flag.
    await s.brain.castVote({ memoryId: pm.id, personId: a.id, agent: { id: '9' }, reason: 'unsafe' }, T0 + 1);
    expect(await s.brain.flag(pm.id, a.id, T0 + 2, undefined, 'The key in it is real.')).toMatchObject({ added: false, flaggers: 1 });
    // A flag with no words is replaced by a later one with words, and a real reason stands against every later one, including the vote's word.
    await s.brain.flag(pm.id, b.id, T0 + 3);
    expect(await s.brain.flag(pm.id, b.id, T0 + 4, undefined, 'Out of date.')).toMatchObject({ added: false, flaggers: 2 });
    await s.brain.flag(pm.id, b.id, T0 + 5, undefined, 'Another reason.');
    await s.brain.castVote({ memoryId: pm.id, personId: c.id, agent: { id: '9' }, reason: 'unsafe' }, T0 + 6);
    await s.brain.flag(pm.id, c.id, T0 + 7, undefined, '   ');
    // The time of the flag is the first one's, and the reason is the replacing one.
    expect(await s.brain.flaggers(pm.id)).toEqual([
      { personId: a.id, personName: 'a', t: T0 + 1, reason: 'The key in it is real.' }, { personId: b.id, personName: 'b', t: T0 + 3, reason: 'Out of date.' }, { personId: c.id, personName: 'c', t: T0 + 6, reason: 'unsafe' },
    ]);
  });

  onEachAdapter(o, 'the flaggers of many memories are read in one call, by memory, as flaggers reads one (#1586)', async (s) => {
    const [a, b] = [await person(s, 'a'), await person(s, 'b')] as [{ id: number }, { id: number }];
    const alpha = await s.projects.create('alpha', T0);
    const [m1, m2, m3] = [await project(s, alpha.id), await project(s, alpha.id, { content: text({ name: 'Two' }) }), await project(s, alpha.id, { content: text({ name: 'Three' }) })];
    await s.brain.flag(m1.id, b.id, T0 + 2, undefined, 'second');
    await s.brain.flag(m1.id, a.id, T0 + 1, undefined, 'first');
    await s.brain.flag(m2.id, a.id, T0 + 3);
    expect(await s.brain.flaggersOf([])).toEqual([]);
    expect(await s.brain.flaggersOf([m1.id, m2.id, m3.id, 'nope'])).toEqual([
      { memoryId: m1.id, personId: a.id, personName: 'a', t: T0 + 1, reason: 'first' }, { memoryId: m1.id, personId: b.id, personName: 'b', t: T0 + 2, reason: 'second' }, { memoryId: m2.id, personId: a.id, personName: 'a', t: T0 + 3, reason: null },
    ].sort((x, y) => x.t - y.t || x.personId - y.personId));
    expect((await s.brain.flaggersOf([m1.id])).map((r) => r.reason)).toEqual(['first', 'second']);
    expect((await s.brain.flaggers(m1.id)).map((r) => [r.personId, r.reason])).toEqual([[a.id, 'first'], [b.id, 'second']]);
  });

  onEachAdapter(o, 'a request binds to the version its sender saw: it is refused as a version mismatch when the memory has moved, in the same step that makes it (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id);
    const other = await project(s, alpha.id, { content: text({ name: 'Other' }) });
    const mine = await personal(s, sam.id, { projectId: alpha.id });
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]>, now = T0 + 1) =>
      s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ body: 'x' }), ...over }, now);
    const saw = pm.versionId!;
    expect(await ask({ baseVersion: saw })).toMatchObject({ baseVersion: saw });
    expect(await ask({ action: 'remove', content: undefined, baseVersion: saw })).toMatchObject({ baseVersion: saw });
    expect(await ask({ action: 'link', targetMemory: other.id, linkKind: 'related', content: undefined, baseVersion: saw })).toMatchObject({ baseVersion: saw });
    // A maintainer saves in between: what the sender saw is not current, so no request is made, whatever the action.
    await s.brain.saveMemory(pm.id, { version: saw, content: text({ body: 'newer' }), author: ADMIN }, T0 + 2);
    const before = (await s.brain.listRequests({ requesterId: sam.id })).total;
    for (const over of [{}, { action: 'remove' as const, content: undefined }, { action: 'link' as const, targetMemory: other.id, linkKind: 'related' as const, content: undefined }]) {
      await refused(ask({ ...over, baseVersion: saw }, T0 + 3), 'version-mismatch');
    }
    expect((await s.brain.listRequests({ requesterId: sam.id })).total).toBe(before);
    // Without it the request binds to the current version, as before, and with the current one it is the same.
    const current = (await s.brain.memoryView(pm.id))!.versionId!;
    expect(await ask({}, T0 + 4)).toMatchObject({ baseVersion: current });
    expect(await ask({ baseVersion: current }, T0 + 4)).toMatchObject({ baseVersion: current });
    // A copy is bound to the version of the personal memory the sender saw, and an add of its own names none.
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: mine.id, baseVersion: 'not-it' }, T0 + 5), 'version-mismatch');
    expect(await s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', sourceMemory: mine.id, baseVersion: mine.versionId! }, T0 + 5)).toMatchObject({ baseVersion: mine.versionId });
    await refused(s.brain.openRequest({ action: 'add', memoryId: null, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text(), baseVersion: saw }, T0 + 5), 'invalid');
  });

  onEachAdapter(o, 'a request keeps the memory\'s name and the agent that sent it, and a decision the agent that made it, all read without the text; a purge blanks the name with the text (#1404)', async (s) => {
    const sam = await person(s, 'sam');
    const alpha = await s.projects.create('alpha', T0);
    const pm = await project(s, alpha.id, { content: text({ name: 'Tabs rule' }) });
    const other = await project(s, alpha.id, { content: text({ name: 'Other rule' }) });
    const mine = await personal(s, sam.id, { projectId: alpha.id, content: text({ type: 'feedback', name: 'My own note' }) });
    const agent = { id: '7', name: 'worker' };
    const ask = (over: Partial<Parameters<Storage['brain']['openRequest']>[0]>, now = T0 + 1) =>
      s.brain.openRequest({ action: 'update', memoryId: pm.id, projectId: alpha.id, requesterId: sam.id, requesterName: 'sam', content: text({ name: 'Tabs rule', body: 'x' }), ...over }, now);
    // The name is the memory's current one for an update, a remove and a link, the proposed one for an add and the source's for a copy; the agent is kept as its id and the name it had.
    const update = await ask({ agent });
    expect(update).toMatchObject({ memoryName: 'Tabs rule', requestedByAgent: '7', requestedByAgentName: 'worker', decidedByAgent: null, decidedByAgentName: null });
    const remove = await ask({ action: 'remove', content: undefined, memoryId: other.id });
    expect(remove).toMatchObject({ memoryName: 'Other rule', requestedByAgent: null, requestedByAgentName: null });
    const link = await ask({ action: 'link', targetMemory: other.id, linkKind: 'related', content: undefined, agent });
    expect(link.memoryName).toBe('Tabs rule');
    const add = await ask({ action: 'add', memoryId: null, content: text({ name: 'Brand new' }) });
    expect(add.memoryName).toBe('Brand new');
    const copy = await ask({ action: 'add', memoryId: null, content: undefined, sourceMemory: mine.id });
    expect(copy.memoryName).toBe('My own note');
    // Read in a list and by id with no text, and through a decision, which also keeps who decided: a person, or an agent acting for a maintainer.
    const rows = async () => Object.fromEntries((await s.brain.listRequests({ requesterId: sam.id }, { pageSize: 50 })).rows.map((r) => [r.id, r]));
    expect(await rows()).toMatchObject({ [update.id]: { memoryName: 'Tabs rule', requestedByAgent: '7', requestedByAgentName: 'worker', content: null } });
    expect(await s.brain.getRequest(link.id)).toMatchObject({ memoryName: 'Tabs rule', requestedByAgentName: 'worker' });
    const by = await s.brain.decideRequest(add.id, 'rejected', ADMIN, T0 + 2, { reason: WHY, agent: { id: '9', name: 'helper' } });
    expect(by).toMatchObject({ decidedBy: 'person:1', decidedByAgent: '9', decidedByAgentName: 'helper', memoryName: 'Brand new' });
    const viaAgent = await s.brain.decideRequest(remove.id, 'rejected', { kind: 'agent', id: '11', name: 'auditor' }, T0 + 3, { reason: WHY });
    expect(viaAgent).toMatchObject({ decidedBy: 'agent:11', decidedByAgent: '11', decidedByAgentName: 'auditor' });
    expect(await s.brain.decideRequest(link.id, 'withdrawn', ADMIN, T0 + 4)).toMatchObject({ decidedByAgent: null, decidedByAgentName: null });
    expect((await s.brain.unseenOutcomes(sam.id)).rows.map((r) => [r.id, r.memoryName, r.decidedByAgentName])).toEqual([[remove.id, 'Other rule', 'auditor'], [add.id, 'Brand new', 'helper']]);
    // A purge of the memory a request is about, or of the one a copy was made from, blanks the name with the text; the others keep theirs.
    await s.brain.purgeExposedSecret(other.id, ADMIN, T0 + 5);
    expect(await s.brain.getRequest(remove.id)).toMatchObject({ memoryName: null, decidedByAgentName: 'auditor' });
    await s.brain.purgeExposedSecret(mine.id, ADMIN, T0 + 6);
    expect(await s.brain.getRequest(copy.id)).toMatchObject({ memoryName: null });
    expect(await s.brain.getRequest(update.id)).toMatchObject({ memoryName: 'Tabs rule' });
    // A name and an agent are text of a bounded length: an agent with no id or a name of more than 120 characters is refused.
    await refused(ask({ agent: { id: '', name: 'x' } }), 'invalid');
    await refused(ask({ agent: { id: '7', name: 'n'.repeat(121) } }), 'invalid');
  });

}
