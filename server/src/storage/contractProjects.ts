// Contract cases for the projects of the brain (#1396): a project found by repository name ignoring case, a name that belongs to one project, a person a member of every
// project assigned to any of their groups, maintainers, the project a session keeps, a person's directory rules and the record of every change of access. The expected
// values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { session } from './contract.js';
import { DIRECTORY_MAX } from './projectRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const BY = { name: 'Root', id: 77 };

const person = async (s: Storage, name: string, groups: number[] = []) => (await s.people.createPerson(name, groups, T0)).person;
const start = (s: Storage, id: string, origin: string | null, over: { owner?: number | null; machine?: string; root?: string; now?: number } = {}) =>
  s.projects.startSession({ sessionId: id, ownerId: over.owner ?? null, machineId: over.machine ?? 'm1', root: over.root ?? '/w', origin, now: over.now ?? T0 });
/** A session row exists before its project is decided, as in a report's first ingest. */
const sess = async (s: Storage, id: string, owner: number | null = null) => s.fleet.upsertSession(session({ id, owner: owner === null ? null : 'x', owner_id: owner }));
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });

export function projectCases(o: Openers): void {
  onEachAdapter(o, 'finds a project by repository name ignoring case, makes it when first needed and keeps one project for a name (#1396)', async (s) => {
    const a = await s.projects.resolveName('Podium', T0);
    expect(a).toMatchObject({ created: true, project: { name: 'Podium', createdAt: T0 } });
    const b = await s.projects.resolveName('PODIUM', T0 + 1);
    expect(b).toEqual({ project: a.project, created: false });
    expect((await s.projects.resolveName('podium.web_2-x', T0)).created).toBe(true);
    for (const bad of ['', '..', 'a b', 'café', 'x'.repeat(101), 'a/b']) await refused(s.projects.resolveName(bad, T0), 'invalid');
    expect((await s.projects.list({})).rows.map((p) => [p.name, p.names])).toEqual([['Podium', ['Podium']], ['podium.web_2-x', ['podium.web_2-x']]]);
  });

  onEachAdapter(o, 'gives a session the project of its repository, never one for a folder that only has that name, and keeps it for the session\'s life (#1396)', async (s) => {
    const ed = await person(s, 'ed');
    await sess(s, 'a', ed.id);
    await sess(s, 'b', ed.id);
    await sess(s, 'c', ed.id);
    await sess(s, 'd', ed.id);
    const id = await start(s, 'a', 'podium', { owner: ed.id, root: '/one/podium' });
    expect(id).not.toBeNull();
    // A fork has the same name, in any case, and is the same project.
    expect(await start(s, 'b', 'PODIUM', { owner: ed.id, root: '/two/podium-fork' })).toBe(id);
    // A folder called podium with no remote has no project and so no membership.
    expect(await start(s, 'c', null, { owner: ed.id, root: '/three/podium' })).toBeNull();
    expect(await s.projects.projectOfSession('c')).toEqual({ projectId: null, name: null });
    // The first report decides: a later one from another place changes nothing.
    expect(await start(s, 'a', 'other', { owner: ed.id, root: '/elsewhere' })).toBe(id);
    expect(await s.projects.projectOfSession('a')).toEqual({ projectId: id, name: 'podium' });
    expect(await s.projects.projectOfSession('zzz')).toBeUndefined();
    // Not a repository name: the session simply has none.
    expect(await start(s, 'd', 'café', { owner: ed.id })).toBeNull();
    expect((await s.projects.list({})).total).toBe(1);
  });

  onEachAdapter(o, 'names, renames, moves and removes repository names, a name belonging to one project (#1396)', async (s) => {
    const a = await s.projects.create('shop', T0);
    const b = await s.projects.create('docs', T0 + 1);
    await refused(s.projects.create('SHOP', T0), 'name-taken');
    await refused(s.projects.create('bad name', T0), 'invalid');
    await expect(s.projects.create('Shop', T0)).rejects.toMatchObject({ owner: { id: a.id, name: 'shop' } });
    expect(await s.projects.addName(a.id, 'shop-web', T0 + 2)).toBe(true);
    expect(await s.projects.addName(a.id, 'SHOP-WEB', T0 + 3)).toBe(false);
    await refused(s.projects.addName(b.id, 'shop-web', T0 + 4), 'name-taken');
    await refused(s.projects.addName(b.id, 'café', T0 + 4), 'invalid');
    expect((await s.projects.get(a.id))?.repoNames).toEqual([{ name: 'shop', addedAt: T0 }, { name: 'shop-web', addedAt: T0 + 2 }]);
    // Two names, one project: both find it.
    await sess(s, 'x');
    await sess(s, 'y');
    expect(await start(s, 'x', 'Shop-Web')).toBe(a.id);
    expect(await start(s, 'y', 'shop')).toBe(a.id);
    expect(await s.projects.moveName('shop-web', b.id)).toMatchObject({ moved: true, from: { id: a.id }, to: { id: b.id } });
    expect((await s.projects.get(b.id))?.names).toEqual(['docs', 'shop-web']);
    expect(await s.projects.moveName('shop-web', b.id)).toMatchObject({ moved: false });
    await refused(s.projects.moveName('shop', b.id), 'last-name');
    await refused(s.projects.moveName('nope', b.id), 'not-found');
    await refused(s.projects.removeName(a.id, 'shop'), 'last-name');
    expect(await s.projects.removeName(b.id, 'SHOP-WEB')).toBe(true);
    expect(await s.projects.removeName(b.id, 'shop-web')).toBe(false);
    // A rename changes the shown name only: the repository names still find it.
    expect(await s.projects.rename(a.id, 'Shop-Front')).toEqual({ id: a.id, name: 'Shop-Front', createdAt: T0 });
    await refused(s.projects.rename(a.id, 'two words'), 'invalid');
    await refused(s.projects.rename(9999, 'ok'), 'not-found');
  });

  onEachAdapter(o, 'lists projects searched by name or repository name, sorted and paged, and picks them (#1396)', async (s) => {
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const gamma = await s.projects.create('gamma', T0);
    await s.projects.addName(gamma.id, 'alpha-extras', T0);
    const g1 = await s.people.createGroup('G1', T0);
    const g2 = await s.people.createGroup('G2', T0);
    const ann = await person(s, 'ann', [g1.id, g2.id]);
    await person(s, 'bob', [g1.id]);
    await s.projects.assignGroup(beta.id, g1.id, T0, BY);
    await s.projects.assignGroup(beta.id, g2.id, T0, BY);
    await s.projects.assignGroup(gamma.id, g1.id, T0, BY);
    await s.projects.appoint(beta.id, ann.id, T0, BY);
    const names = (p: { rows: { name: string }[] }) => p.rows.map((r) => r.name);
    expect(names(await s.projects.list({}))).toEqual(['alpha', 'beta', 'gamma']);
    expect(names(await s.projects.list({ dir: 'desc' }))).toEqual(['gamma', 'beta', 'alpha']);
    // Members count a person once, however many assigned groups they are in.
    expect((await s.projects.list({ sort: 'members', dir: 'desc' })).rows.map((r) => [r.name, r.groupCount, r.memberCount, r.maintainerCount, r.memories])).toEqual([
      ['beta', 2, 2, 1, 0], ['gamma', 1, 2, 0, 0], ['alpha', 0, 0, 0, 0],
    ]);
    // The names behind the counts, by name, on the list and on the one project.
    for (const r of (await s.projects.list({})).rows) {
      expect(r.groupNames).toHaveLength(r.groupCount);
      expect(r.maintainerNames).toHaveLength(r.maintainerCount);
      expect(r.groupNames).toEqual([...r.groupNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
      expect(await s.projects.get(r.id)).toMatchObject({ groupNames: r.groupNames, maintainerNames: r.maintainerNames });
    }
    expect(names(await s.projects.list({ sort: 'groups', dir: 'desc' }))).toEqual(['beta', 'gamma', 'alpha']);
    // No project holds a memory yet, so the order by memories falls back to the names.
    expect(names(await s.projects.list({ sort: 'memories', dir: 'desc' }))).toEqual(['alpha', 'beta', 'gamma']);
    expect(names(await s.projects.list({ q: 'ALPHA' }))).toEqual(['alpha', 'gamma']);
    expect(await s.projects.list({ pageSize: 2, page: 2 })).toMatchObject({ total: 3, page: 2, pageSize: 2, rows: [{ name: 'gamma' }] });
    expect(await s.projects.list({ pageSize: 2, page: 9 })).toMatchObject({ page: 2 });
    expect(await s.projects.pick({ q: 'a', limit: 2 })).toEqual({ total: 3, rows: [{ id: alpha.id, name: 'alpha' }, { id: beta.id, name: 'beta' }] });
    expect(await s.projects.pick({ q: 'alpha', exclude: alpha.id })).toEqual({ total: 1, rows: [{ id: gamma.id, name: 'gamma' }] });
    expect(await s.projects.get(9999)).toBeUndefined();
    expect(await s.projects.memoryCount(alpha.id)).toBe(0);
  });

  onEachAdapter(o, 'sorts the list by the open requests of a project, and by the memories it keeps, not counting those in Recently deleted (#1681)', async (s) => {
    const sam = await person(s, 'sam');
    const by = { kind: 'person', id: String(sam.id), name: 'sam' } as const;
    const body = (name: string) => ({ type: 'project' as const, name, description: 'd', body: 'b', tags: [], resources: [] });
    const [a, b, c, d] = [await s.projects.create('alpha', T0), await s.projects.create('beta', T0), await s.projects.create('gamma', T0), await s.projects.create('delta', T0)];
    const names = async (q: Parameters<Storage['projects']['list']>[0]) => (await s.projects.list(q)).rows.map((r) => r.name);
    let t = T0 + 1;
    const add = async (projectId: number, name: string) => (await s.brain.actProject({ action: 'add', projectId, content: body(name) }, by, t++)).memory!;
    // Alpha has two open requests, gamma two, delta one and beta none: a tie keeps the name order whichever way the list is sorted.
    for (const [p, n] of [[a, 2], [c, 2], [d, 1]] as const) {
      for (let i = 0; i < n; i++) await s.brain.openRequest({ action: 'add', memoryId: null, projectId: p.id, requesterId: sam.id, requesterName: 'sam', content: body(`ask${i}`) }, t++);
    }
    expect(await names({ sort: 'requests', dir: 'desc' })).toEqual(['alpha', 'gamma', 'delta', 'beta']);
    expect(await names({ sort: 'requests', dir: 'asc' })).toEqual(['beta', 'delta', 'alpha', 'gamma']);
    expect((await s.projects.list({ sort: 'requests', dir: 'desc' })).rows.map((r) => r.requests)).toEqual([2, 2, 1, 0]);
    // Alpha keeps one memory and has three in Recently deleted (four held); beta keeps two. By what a project keeps, beta is first, though alpha holds more.
    await add(a.id, 'kept');
    for (const n of ['x', 'y', 'z']) await s.brain.actProject({ action: 'remove', memoryId: (await add(a.id, n)).id }, by, t++);
    await add(b.id, 'one');
    await add(b.id, 'two');
    expect((await s.projects.list({ sort: 'memories', dir: 'desc', q: '' })).rows.map((r) => [r.name, r.memories, r.kept, r.trashed])).toEqual([
      ['beta', 2, 2, 0], ['alpha', 4, 1, 3], ['delta', 0, 0, 0], ['gamma', 0, 0, 0],
    ]);
    expect(await names({ sort: 'memories', dir: 'asc' })).toEqual(['delta', 'gamma', 'alpha', 'beta']);
  });

  onEachAdapter(o, 'makes a person a member of every project assigned to any of their groups, and a person added to an assigned group a member (#1396)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const q = await s.projects.create('docs', T0);
    const crew = await s.people.createGroup('crew', T0);
    const ops = await s.people.createGroup('ops', T0);
    const ann = await person(s, 'ann', [crew.id, ops.id]);
    const bob = await person(s, 'bob');
    expect(await s.projects.assignGroup(p.id, crew.id, T0 + 1, BY)).toEqual({ projectName: 'shop', groupName: 'crew', changed: true });
    expect(await s.projects.assignGroup(p.id, crew.id, T0 + 2, BY)).toMatchObject({ changed: false });
    await s.projects.assignGroup(q.id, crew.id, T0 + 3, BY);
    await s.projects.assignGroup(q.id, ops.id, T0 + 4, BY);
    expect((await s.projects.projectsOf(ann.id)).map((m) => [m.name, m.names, m.maintainer])).toEqual([['docs', ['docs'], false], ['shop', ['shop'], false]]);
    expect(await s.projects.projectsOf(bob.id)).toEqual([]);
    expect(await s.projects.memberOf(p.id, bob.id)).toBe(false);
    await s.people.addToGroup(bob.id, crew.id, T0 + 5);
    expect(await s.projects.memberOf(p.id, bob.id)).toBe(true);
    expect((await s.projects.projectsOf(bob.id)).map((m) => m.name)).toEqual(['docs', 'shop']);
    expect((await s.projects.groupsOf(p.id, {})).rows).toEqual([{ id: crew.id, name: 'crew', people: 2, assignedAt: T0 + 1 }]);
    expect((await s.projects.groupsOf(q.id, { sort: 'people', dir: 'desc' })).rows.map((g) => [g.name, g.people])).toEqual([['crew', 2], ['ops', 1]]);
    expect((await s.projects.groupsOf(q.id, { q: 'op' })).rows.map((g) => g.name)).toEqual(['ops']);
    await refused(s.projects.groupsOf(9999, {}), 'not-found');
    // Out of every group that is assigned, a person is no longer a member.
    await s.people.removeFromGroup(bob.id, crew.id, T0 + 6);
    expect(await s.projects.projectsOf(bob.id)).toEqual([]);
    expect(await s.projects.unassignGroup(q.id, ops.id, T0 + 7, BY)).toEqual({ projectName: 'docs', groupName: 'ops', changed: true });
    expect(await s.projects.unassignGroup(q.id, ops.id, T0 + 8, BY)).toMatchObject({ changed: false });
    // Every group a project has, whatever page of the list is shown, by id.
    expect(await s.projects.assignedGroupIds(p.id)).toEqual([crew.id]);
    expect(await s.projects.assignedGroupIds(q.id)).toEqual([crew.id]);
    await refused(s.projects.assignedGroupIds(9999), 'not-found');
    await refused(s.projects.assignGroup(p.id, 9999, T0, BY), 'not-found');
    await refused(s.projects.assignGroup(9999, crew.id, T0, BY), 'not-found');
    // A group that is deleted leaves every project, and each is recorded.
    expect(await s.projects.unassignGroupEverywhere(crew.id, T0 + 9, BY)).toBe(2);
    expect(await s.projects.unassignGroupEverywhere(crew.id, T0 + 10, BY)).toBe(0);
    expect(await s.projects.unassignGroupEverywhere(9999, T0 + 10, BY)).toBe(0);
    expect(await s.projects.projectsOf(ann.id)).toEqual([]);
  });

  onEachAdapter(o, 'appoints maintainers among the members, and an Admin who is a member is one (#1396)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const admins = (await s.people.administratorsGroupId())!;
    const ann = await person(s, 'ann', [crew.id]);
    const dee = await person(s, 'dee', [crew.id, admins]);
    const out = await person(s, 'out');
    const gone = await person(s, 'gone', [crew.id]);
    const root = await person(s, 'root', [admins]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    expect((await s.projects.maintainersOf(p.id, {})).rows).toEqual([{ id: dee.id, name: 'dee', appointed: false, admin: true, appointedAt: null, appointedBy: null }]);
    await refused(s.projects.appoint(p.id, out.id, T0 + 1, BY), 'not-a-member');
    await refused(s.projects.appoint(p.id, 9999, T0 + 1, BY), 'not-found');
    // An Admin who is not a member is not one.
    await refused(s.projects.appoint(p.id, root.id, T0 + 1, BY), 'not-a-member');
    expect(await s.projects.appoint(p.id, ann.id, T0 + 2, BY)).toEqual({ projectName: 'shop', personName: 'ann', changed: true, endedAsks: [] });
    expect(await s.projects.appoint(p.id, ann.id, T0 + 3, BY)).toMatchObject({ changed: false, endedAsks: [] });
    expect(await s.projects.appoint(p.id, dee.id, T0 + 4, BY)).toMatchObject({ changed: false });
    expect((await s.projects.maintainersOf(p.id, {})).rows.map((m) => [m.name, m.appointed, m.admin, m.appointedAt, m.appointedBy])).toEqual([['ann', true, false, T0 + 2, 'Root'], ['dee', false, true, null, null]]);
    expect((await s.projects.maintainersOf(p.id, { sort: 'since', dir: 'desc' })).rows.map((m) => m.name)).toEqual(['dee', 'ann']);
    expect((await s.projects.maintainersOf(p.id, { q: 'AN' })).rows.map((m) => m.name)).toEqual(['ann']);
    expect(await s.projects.maintainerOf(p.id, ann.id)).toBe(true);
    expect(await s.projects.maintainerOf(p.id, gone.id)).toBe(false);
    expect((await s.projects.projectsOf(ann.id)).map((m) => m.maintainer)).toEqual([true]);
    expect(await s.projects.pickMaintainers(p.id, {})).toEqual({ total: 1, rows: [{ id: gone.id, name: 'gone' }] });
    expect(await s.projects.pickMaintainers(p.id, { q: 'zz' })).toEqual({ total: 0, rows: [] });
    await refused(s.projects.pickMaintainers(9999, {}), 'not-found');
    await refused(s.projects.unappoint(p.id, dee.id, T0 + 5, BY), 'admin-maintainer');
    // A person who leaves the project is no longer its maintainer, and one whose token is revoked acts for nobody.
    await s.people.removeFromGroup(ann.id, crew.id, T0 + 6);
    expect(await s.projects.maintainerOf(p.id, ann.id)).toBe(false);
    await s.people.addToGroup(ann.id, crew.id, T0 + 7);
    expect(await s.projects.maintainerOf(p.id, ann.id)).toBe(true);
    await s.people.revoke(ann.id, T0 + 8);
    expect((await s.projects.maintainersOf(p.id, {})).rows.map((m) => m.name)).toEqual(['dee']);
    expect(await s.projects.unappoint(p.id, ann.id, T0 + 9, BY)).toEqual({ projectName: 'shop', personName: 'ann', changed: true });
    expect(await s.projects.unappoint(p.id, ann.id, T0 + 10, BY)).toMatchObject({ changed: false });
    await refused(s.projects.unappoint(p.id, 9999, T0, BY), 'not-found');
  });

  onEachAdapter(o, 'records every group assigned or removed and every maintainer appointed or removed, with the names then, for the notices of #1433 (#1396)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [crew.id]);
    await s.projects.assignGroup(p.id, crew.id, T0 + 1, BY);
    await s.projects.assignGroup(p.id, crew.id, T0 + 2, BY);
    await s.projects.appoint(p.id, ann.id, T0 + 3, BY);
    await s.projects.unappoint(p.id, ann.id, T0 + 4, { name: 'Podium', id: null });
    await s.projects.appoint(p.id, ann.id, T0 + 5);
    await s.projects.unassignGroup(p.id, crew.id, T0 + 6, BY);
    const rows = (await s.projects.changes({})).rows;
    expect(rows.map((r) => [r.t, r.kind, r.projectName, r.groupName, r.personName, r.byName, r.byId])).toEqual([
      [T0 + 6, 'group-removed', 'shop', 'crew', null, 'Root', 77],
      [T0 + 5, 'maintainer-appointed', 'shop', null, 'ann', 'Podium', null],
      [T0 + 4, 'maintainer-removed', 'shop', null, 'ann', 'Podium', null],
      [T0 + 3, 'maintainer-appointed', 'shop', null, 'ann', 'Root', 77],
      [T0 + 1, 'group-assigned', 'shop', 'crew', null, 'Root', 77],
    ]);
    expect(rows[0]).toMatchObject({ projectId: p.id, groupId: crew.id, personId: null });
    expect(await s.projects.changes({ pageSize: 2, page: 3 })).toMatchObject({ total: 5, page: 3, pageSize: 2, rows: [{ t: T0 + 1 }] });
    // The record outlives the project and the names in it.
    await s.projects.assignGroup(p.id, crew.id, T0 + 20, BY);
    await s.projects.appoint(p.id, ann.id, T0 + 21, BY);
    await s.projects.delete(p.id, T0 + 22, BY);
    expect((await s.projects.changes({ pageSize: 3 })).rows.map((r) => [r.kind, r.groupName, r.personName])).toEqual([['maintainer-removed', null, 'ann'], ['group-removed', 'crew', null], ['group-assigned', 'crew', null]]);
    expect(await s.projects.get(p.id)).toBeUndefined();
    await refused(s.projects.delete(p.id, T0 + 23, BY), 'not-found');
  });

  onEachAdapter(o, 'deletes a project, its names, groups and maintainers with it, and a session that held it keeps none (#1396)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    await sess(s, 'a');
    expect(await start(s, 'a', 'shop')).toBe(p.id);
    expect(await s.projects.delete(p.id, T0 + 1, BY)).toEqual({ id: p.id, name: 'shop', createdAt: T0 });
    expect(await s.projects.projectOfSession('a')).toEqual({ projectId: null, name: null });
    // Its name is free again: a session in that repository makes the project anew, with no members.
    await sess(s, 'b');
    const again = await start(s, 'b', 'shop');
    expect(again).not.toBe(p.id);
    expect((await s.projects.get(again!))).toMatchObject({ names: ['shop'], groupCount: 0, memberCount: 0 });
    expect((await s.projects.groupsOf(again!, {})).total).toBe(0);
  });

  onEachAdapter(o, 'keeps a person\'s directory rules for a machine, picked from the directories seen with no remote, and applies one to a session that starts after it (#1396)', async (s) => {
    const ed = await person(s, 'ed');
    const al = await person(s, 'al');
    for (const id of ['a', 'b', 'c', 'd']) await sess(s, id, ed.id);
    await start(s, 'a', null, { owner: ed.id, root: '/notes/b' });
    await start(s, 'b', null, { owner: ed.id, root: '/notes/a' });
    await start(s, 'c', null, { owner: ed.id, root: '/notes/b' });
    await start(s, 'd', 'repo', { owner: ed.id, root: '/repo' });
    expect(await s.projects.unruledDirectories(ed.id, 'm1')).toEqual({ total: 2, rows: ['/notes/a', '/notes/b'] });
    expect(await s.projects.unruledDirectories(ed.id, 'other')).toEqual({ total: 0, rows: [] });
    expect(await s.projects.unruledDirectories(al.id, 'm1')).toEqual({ total: 0, rows: [] });
    await refused(s.projects.setDirectoryRule(ed.id, 'm1', '/never', 'notes', T0), 'invalid');
    await refused(s.projects.setDirectoryRule(ed.id, 'm1', '/notes/a', 'two words', T0), 'invalid');
    await refused(s.projects.setDirectoryRule(ed.id, 'm1', '/notes/a', 'x'.repeat(61), T0), 'invalid');
    expect(await s.projects.setDirectoryRule(ed.id, 'm1', '/notes/b', 'Notes', T0 + 1)).toEqual({ directory: '/notes/b', project: 'Notes', createdAt: T0 + 1 });
    expect(await s.projects.setDirectoryRule(ed.id, 'm1', '/notes/a', 'zeta', T0 + 2)).toMatchObject({ project: 'zeta' });
    // A second answer for a directory replaces the first and keeps when it was made.
    expect(await s.projects.setDirectoryRule(ed.id, 'm1', '/notes/b', 'notes-2', T0 + 3)).toEqual({ directory: '/notes/b', project: 'notes-2', createdAt: T0 + 1 });
    expect((await s.projects.directoryRules(ed.id, 'm1', {})).rows.map((r) => [r.directory, r.project])).toEqual([['/notes/a', 'zeta'], ['/notes/b', 'notes-2']]);
    expect((await s.projects.directoryRules(ed.id, 'm1', { sort: 'project', dir: 'desc' })).rows.map((r) => r.project)).toEqual(['zeta', 'notes-2']);
    expect((await s.projects.directoryRules(ed.id, 'm1', { pageSize: 1, page: 2 }))).toMatchObject({ total: 2, page: 2, rows: [{ directory: '/notes/b' }] });
    expect((await s.projects.directoryRules(al.id, 'm1', {})).total).toBe(0);
    expect(await s.projects.unruledDirectories(ed.id, 'm1')).toEqual({ total: 0, rows: [] });
    // A session already running keeps the project it started in; one that starts after the rule has the project the person named.
    expect((await s.projects.projectOfSession('a'))?.projectId).toBeNull();
    await sess(s, 'e', ed.id);
    const id = await start(s, 'e', null, { owner: ed.id, root: '/notes/b' });
    expect(await s.projects.projectOfSession('e')).toEqual({ projectId: id, name: 'notes-2' });
    // The same folder on another machine, or of another person, has no rule.
    await sess(s, 'f', ed.id);
    expect(await start(s, 'f', null, { owner: ed.id, root: '/notes/b', machine: 'm2' })).toBeNull();
    // A repository name beats a rule.
    await sess(s, 'g', ed.id);
    await sess(s, 'z', ed.id);
    const zeta = await start(s, 'z', null, { owner: ed.id, root: '/notes/a' });
    expect(await start(s, 'g', 'repo', { owner: ed.id, root: '/notes/a' })).not.toBe(zeta);
    expect(await s.projects.removeDirectoryRule(ed.id, 'm1', '/notes/b')).toBe(true);
    expect(await s.projects.removeDirectoryRule(ed.id, 'm1', '/notes/b')).toBe(false);
    expect((await s.projects.unruledDirectories(ed.id, 'm1')).rows).toEqual(['/notes/b']);
    // A rule can be changed or removed after its folder is no longer offered, and a folder too long for a key is not offered.
    await sess(s, 'h', ed.id);
    await start(s, 'h', null, { owner: ed.id, root: `/${'d'.repeat(DIRECTORY_MAX)}` });
    expect((await s.projects.unruledDirectories(ed.id, 'm1')).rows).toEqual(['/notes/b']);
    // A rule for a folder that long is refused the same way on every database, never left to the database's own limit.
    await refused(s.projects.setDirectoryRule(ed.id, 'm1', `/${'d'.repeat(DIRECTORY_MAX)}`, 'notes', T0), 'invalid');
  });

  onEachAdapter(o, 'does not offer a folder for a name when a session that started there already has a project from its repository, only when none has (#1396)', async (s) => {
    const ed = await person(s, 'ed');
    for (const id of ['launch-x', 'real', 'bare-1', 'bare-2']) await sess(s, id, ed.id);
    // A placeholder written at launch, before the remote was added, has no project; the session that follows in the same folder has one.
    await start(s, 'launch-x', null, { owner: ed.id, root: '/work/app' });
    await start(s, 'real', 'app', { owner: ed.id, root: '/work/app' });
    // A folder with only sessions that have no project is offered.
    await start(s, 'bare-1', null, { owner: ed.id, root: '/work/notes' });
    await start(s, 'bare-2', null, { owner: ed.id, root: '/work/notes' });
    expect(await s.projects.unruledDirectories(ed.id, 'm1')).toEqual({ total: 1, rows: ['/work/notes'] });
    await expect(s.projects.setDirectoryRule(ed.id, 'm1', '/work/app', 'app', T0)).rejects.toMatchObject({ code: 'invalid' });
  });
}
