// Contract cases for a person in several groups (#1390): the one group that figures use, that no figure counts a person twice, the
// sorted, searched and paged lists, what may be changed, and the record of every change. The expected values are written out, so each
// runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { session } from './contract.js';
import { LAST_ADMINISTRATORS_DELETE_WORDS, REVOKED_GROUPS_WORDS, lastAdministratorWords, type CostOf, type MembershipChangeRow } from './rows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;
const priced: CostOf = (row) => row.cost_usd;
const BY = { name: 'Root', id: 77 };

/** Zed, Alpha and Mid, made in that order, so their ids rise in it and not in the order of their names. */
async function threeGroups(s: Storage) {
  const zed = await s.people.createGroup('zed', T0);
  const alpha = await s.people.createGroup('alpha', T0);
  const mid = await s.people.createGroup('mid', T0);
  return { zed, alpha, mid, admins: (await s.people.administratorsGroupId())! };
}

/**
 * ann is in Zed and then Alpha, Bob in Mid and Alpha at once, cy in Zed with a revoked token, dee in none. Each differs in what the
 * People list sorts by.
 */
async function world(s: Storage) {
  const g = await threeGroups(s);
  const person = async (name: string, groups: number[] = []) => (await s.people.createPerson(name, groups, T0)).person;
  const ann = await person('ann');
  await s.people.addToGroup(ann.id, g.zed.id, T0 + 10);
  await s.people.addToGroup(ann.id, g.alpha.id, T0 + 20);
  const bob = await person('Bob', [g.mid.id, g.alpha.id]);
  const cy = await person('cy', [g.zed.id]);
  const dee = await person('dee');
  await s.people.touch(ann.id, null, T0 + 50, { name: 'box-a', id: 'aaaa' });
  await s.people.touch(bob.id, null, T0 + 88, { name: 'Gamma', id: '0001' });
  await s.people.touch(bob.id, null, T0 + 89, { name: 'alpha', id: '0002' });
  await s.people.touch(bob.id, null, T0 + 90, { name: 'beta', id: '0003' });
  await s.people.touch(dee.id, null, T0 + 60, { name: 'box-d', id: 'dddd' });
  await s.people.touch(dee.id, null, T0 + 70, { name: 'box-e', id: 'eeee' });
  const cert = (n: string, until: number) => ({
    cert: `PEM${n}`, issuerFingerprint: 'ca',
    info: { fingerprintSha256: `fp${n}`, serial: `0${n}`, notBefore: new Date(T0).toISOString(), notAfter: new Date(until).toISOString() },
  }) as unknown as Parameters<Storage['personCerts']['add']>[1];
  await s.personCerts.add(ann.id, cert('ann', T0 + 200 * DAY), T0);
  // Bob's newest certificate is the one shown, so his earlier, longer one does not sort him.
  await s.personCerts.add(bob.id, cert('bob-old', T0 + 900 * DAY), T0);
  await s.personCerts.add(bob.id, cert('bob', T0 + 100 * DAY), T0 + 1);
  await s.personCerts.add(cy.id, cert('cy', T0 + 500 * DAY), T0);
  await s.personCerts.revokeFor(cy.id, 'revoked', T0 + 2);
  await s.people.revoke(cy.id, T0 + 2);
  return { ...g, ann, bob, cy, dee };
}

const names = (page: { rows: { name: string }[] }): string[] => page.rows.map((r) => r.name);

export function groupCases(o: Openers): void {
  onEachAdapter(o, 'counts a person in several groups once, in the one they have been in longest, in every figure that needs one group (#1390)', async (s) => {
    const f = s.fleet;
    const g = await threeGroups(s);
    const { person: ann } = await s.people.createPerson('ann', null, T0);
    // Longest first: Zed before Alpha, though Alpha has the earlier name.
    await s.people.addToGroup(ann.id, g.zed.id, T0 + 10);
    await s.people.addToGroup(ann.id, g.alpha.id, T0 + 20);
    // Added at the same moment: the lower group id, whatever order they were named in.
    const { person: bob } = await s.people.createPerson('bob', [g.mid.id, g.alpha.id], T0);
    await f.upsertSession(session({ id: 'a1', owner: 'ann', owner_id: ann.id, cost_usd: 3 }));
    await f.upsertSession(session({ id: 'b1', owner: 'bob', owner_id: bob.id, cost_usd: 2 }));
    expect((await f.sessionSpendSince(0, priced)).map((r) => [r.id, r.grp, r.usd])).toEqual([['a1', 'zed', 3], ['b1', 'alpha', 2]]);
    expect(await f.costSince(0, priced)).toBe(5);
    const split = [{ owner: 'ann', group: 'zed', costUsd: 3 }, { owner: 'bob', group: 'alpha', costUsd: 2 }];
    expect(await f.costByOwnerSince(0, priced)).toEqual(split);
    expect(await f.spendTotals(0, priced)).toEqual({ total: 5, byOwner: split });
    expect((await f.sessionsSince(0)).map((r) => [r.id, r.grp])).toEqual([['a1', 'zed'], ['b1', 'alpha']]);
    expect(await f.ownerGroupNames()).toEqual([{ n: 'ann', g: 'zed' }, { n: 'bob', g: 'alpha' }]);
    expect((await f.knownPeople()).map((p) => [p.name, p.grp])).toEqual([['ann', 'zed'], ['bob', 'alpha']]);
    expect(await f.groupOfOwner(ann.id)).toBe('zed');
    expect(await f.groupOfOwner(bob.id)).toBe('alpha');
    expect([...(await f.groupsOfOwners([ann.id, bob.id, null]))]).toEqual([[ann.id, 'zed'], [bob.id, 'alpha'], [null, null]]);
    // Taken out of it, the next longest takes over; put back, it is now the newest.
    await s.people.removeFromGroup(ann.id, g.zed.id, T0 + 30);
    expect(await f.groupOfOwner(ann.id)).toBe('alpha');
    await s.people.addToGroup(ann.id, g.zed.id, T0 + 40);
    expect(await f.groupOfOwner(ann.id)).toBe('alpha');
    expect((await f.sessionSpendSince(0, priced)).length).toBe(2);
  });

  onEachAdapter(o, 'lists every group of a person that is not archived, by the order they were added, so the first is the one group of every figure (#1491)', async (s) => {
    const f = s.fleet;
    const g = await threeGroups(s);
    const { person: ann } = await s.people.createPerson('ann', null, T0);
    await s.people.addToGroup(ann.id, g.zed.id, T0 + 10);
    await s.people.addToGroup(ann.id, g.alpha.id, T0 + 20);
    const { person: bob } = await s.people.createPerson('bob', [g.mid.id, g.alpha.id], T0);
    const { person: dee } = await s.people.createPerson('dee', null, T0);
    // A second person in Zed, so it has a channel and an unarchive has something to bring back.
    await s.people.createPerson('cy', [g.zed.id], T0);
    const zed = { id: g.zed.id, name: 'zed' };
    const alpha = { id: g.alpha.id, name: 'alpha' };
    const mid = { id: g.mid.id, name: 'mid' };
    // Longest first, and added at one moment the lower group id first (Alpha, made before Mid); a person with none, an id nobody holds and no id have an empty list.
    expect([...(await f.allGroupsOfOwners([ann.id, bob.id, dee.id, ann.id, dee.id + 1000]))]).toEqual([[ann.id, [zed, alpha]], [bob.id, [alpha, mid]], [dee.id, []], [dee.id + 1000, []]]);
    expect([...(await f.allGroupsOfOwners([]))]).toEqual([]);
    // The first is the one group every figure uses.
    expect((await f.allGroupsOfOwners([ann.id, bob.id])).get(ann.id)![0]!.name).toBe(await f.groupOfOwner(ann.id));
    expect((await f.allGroupsOfOwners([ann.id, bob.id])).get(bob.id)![0]!.name).toBe(await f.groupOfOwner(bob.id));
    // A rename shows under the same id; an archive takes the group out of every list, and the person keeps the others.
    await s.people.renameGroup(g.zed.id, 'zulu', T0 + 30);
    expect((await f.allGroupsOfOwners([ann.id])).get(ann.id)).toEqual([{ id: g.zed.id, name: 'zulu' }, alpha]);
    await s.people.deleteGroup(g.zed.id, T0 + 40, BY);
    expect((await f.allGroupsOfOwners([ann.id])).get(ann.id)).toEqual([alpha]);
    expect(await f.groupOfOwner(ann.id)).toBe('alpha');
    await s.people.unarchiveGroup(g.zed.id, T0 + 50, BY);
    expect((await f.allGroupsOfOwners([ann.id])).get(ann.id)).toEqual([{ id: g.zed.id, name: 'zulu' }, alpha]);
  });

  onEachAdapter(o, 'sorts the whole People list by every column and searches it by name, group and machine, with each person once (#1390)', async (s) => {
    const w = await world(s);
    const sorted: [Parameters<Storage['people']['list']>[0]['sort'], string[], string[]][] = [
      ['name', ['ann', 'Bob', 'cy', 'dee'], ['dee', 'cy', 'Bob', 'ann']],
      ['groups', ['dee', 'cy', 'ann', 'Bob'], ['ann', 'Bob', 'cy', 'dee']],
      ['machines', ['cy', 'ann', 'dee', 'Bob'], ['Bob', 'dee', 'ann', 'cy']],
      ['cert', ['cy', 'dee', 'Bob', 'ann'], ['ann', 'Bob', 'cy', 'dee']],
      ['token', ['ann', 'Bob', 'dee', 'cy'], ['cy', 'ann', 'Bob', 'dee']],
      ['last', ['cy', 'ann', 'dee', 'Bob'], ['Bob', 'dee', 'ann', 'cy']],
    ];
    for (const [sort, asc, desc] of sorted) {
      expect(names(await s.people.list({ sort })), `${sort} ascending`).toEqual(asc);
      expect(names(await s.people.list({ sort, dir: 'desc' })), `${sort} descending`).toEqual(desc);
    }
    const second = await s.people.list({ sort: 'groups', dir: 'desc', page: 2, pageSize: 2 });
    expect([second.total, second.page, names(second)]).toEqual([4, 2, ['cy', 'dee']]);
    expect((await s.people.list({})).rows.map((r) => [r.name, r.groupCount, r.machineCount, r.inAdministrators, r.soleOtherGroup])).toEqual([
      ['ann', 2, 1, false, null], ['Bob', 2, 3, false, null], ['cy', 1, 0, false, 'zed'], ['dee', 0, 2, false, null],
    ]);
    const found = async (q: string) => {
      const page = await s.people.list({ q });
      expect(page.total, q).toBe(page.rows.length);
      return names(page);
    };
    expect(await found('ALPHA')).toEqual(['ann', 'Bob']);
    expect(await found('zed')).toEqual(['ann', 'cy']);
    expect(await found('box-')).toEqual(['ann', 'dee']);
    expect(await found('bo')).toEqual(['ann', 'Bob', 'dee']);
    expect(await found('%')).toEqual([]);
    expect(await s.people.membershipOf(w.cy.id)).toEqual({ id: w.cy.id, name: 'cy', revokedAt: T0 + 2, groupCount: 1, inAdministrators: false, soleOtherGroup: 'zed' });
    await s.people.addToGroup(w.ann.id, w.admins, T0 + 100);
    await s.people.addToGroup(w.dee.id, w.admins, T0 + 100);
    await s.people.addToGroup(w.dee.id, w.mid.id, T0 + 100);
    expect(await s.people.membershipOf(w.ann.id)).toMatchObject({ groupCount: 3, inAdministrators: true, soleOtherGroup: null });
    expect(await s.people.membershipOf(w.dee.id)).toMatchObject({ groupCount: 2, inAdministrators: true, soleOtherGroup: 'mid' });
  });

  onEachAdapter(o, 'sorts, searches and pages a person\'s groups and machines, the groups and a group\'s members (#1390)', async (s) => {
    const w = await world(s);
    const p = s.people;
    expect((await p.groupsOfPerson(w.bob.id, {})).rows).toEqual([
      { id: w.alpha.id, name: 'alpha', builtIn: false, memberCount: 2, addedAt: T0 },
      { id: w.mid.id, name: 'mid', builtIn: false, memberCount: 1, addedAt: T0 },
    ]);
    expect(names(await p.groupsOfPerson(w.bob.id, { sort: 'name', dir: 'desc' }))).toEqual(['mid', 'alpha']);
    expect(names(await p.groupsOfPerson(w.bob.id, { sort: 'count' }))).toEqual(['mid', 'alpha']);
    expect(names(await p.groupsOfPerson(w.bob.id, { sort: 'count', dir: 'desc' }))).toEqual(['alpha', 'mid']);
    expect(await p.groupsOfPerson(w.bob.id, { q: 'mI', pageSize: 1 })).toMatchObject({ total: 1, rows: [{ name: 'mid' }] });
    expect(await p.groupsOfPerson(w.bob.id, { page: 2, pageSize: 1 })).toMatchObject({ total: 2, rows: [{ name: 'mid' }] });

    expect(names(await p.machinesOfPerson(w.bob.id, {}))).toEqual(['alpha (0002)', 'beta (0003)', 'Gamma (0001)']);
    expect(names(await p.machinesOfPerson(w.bob.id, { sort: 'name', dir: 'desc' }))).toEqual(['Gamma (0001)', 'beta (0003)', 'alpha (0002)']);
    expect(names(await p.machinesOfPerson(w.bob.id, { sort: 'seen' }))).toEqual(['Gamma (0001)', 'alpha (0002)', 'beta (0003)']);
    expect((await p.machinesOfPerson(w.bob.id, { sort: 'seen', dir: 'desc' })).rows[0]).toEqual({ name: 'beta (0003)', lastSeenAt: T0 + 90 });
    expect(await p.machinesOfPerson(w.bob.id, { q: 'MM' })).toMatchObject({ total: 1, rows: [{ name: 'Gamma (0001)' }] });
    expect(await p.machinesOfPerson(w.bob.id, { q: '_' })).toMatchObject({ total: 0, rows: [] });

    const groups = await p.listGroups({});
    expect(groups.rows.map((g) => [g.name, g.memberCount, g.activeCount, g.builtIn])).toEqual([['administrators', 0, 0, true], ['alpha', 2, 2, false], ['mid', 1, 1, false], ['zed', 2, 1, false]]);
    expect(names(await p.listGroups({ sort: 'name', dir: 'desc' }))).toEqual(['zed', 'mid', 'alpha', 'administrators']);
    expect(names(await p.listGroups({ sort: 'count' }))).toEqual(['administrators', 'mid', 'alpha', 'zed']);
    expect(names(await p.listGroups({ sort: 'count', dir: 'desc' }))).toEqual(['alpha', 'zed', 'mid', 'administrators']);
    expect(await p.listGroups({ sort: 'count', page: 2, pageSize: 3 })).toMatchObject({ total: 4, rows: [{ name: 'zed' }] });
    expect(await p.groupSummary(w.zed.id)).toMatchObject({ name: 'zed', memberCount: 2, activeCount: 1, onlyGroupCount: 1 });
    expect(await p.groupSummary(w.alpha.id)).toMatchObject({ memberCount: 2, onlyGroupCount: 0 });
    expect(await p.groupSummary(99_999)).toBeUndefined();

    expect((await p.membersOfGroup(w.zed.id, {})).rows.map((m) => [m.name, m.groupCount, m.soleOtherGroup, m.revokedAt])).toEqual([['ann', 2, null, null], ['cy', 1, 'zed', T0 + 2]]);
    expect(names(await p.membersOfGroup(w.zed.id, { sort: 'name', dir: 'desc' }))).toEqual(['cy', 'ann']);
    expect(names(await p.membersOfGroup(w.zed.id, { sort: 'token' }))).toEqual(['ann', 'cy']);
    expect(names(await p.membersOfGroup(w.zed.id, { sort: 'token', dir: 'desc' }))).toEqual(['cy', 'ann']);
    expect(await p.membersOfGroup(w.zed.id, { q: 'C' })).toMatchObject({ total: 1, rows: [{ name: 'cy' }] });
  });

  onEachAdapter(o, 'offers groups and people to pick, those that can be picked first, then those the search begins (#1390)', async (s) => {
    const w = await world(s);
    const p = s.people;
    const picked = (r: { total: number; rows: { name: string; has: boolean }[] }) => [r.total, r.rows.map((x) => (x.has ? `${x.name}*` : x.name))];
    expect(picked(await p.pickGroups({ personId: w.ann.id }))).toEqual([4, ['administrators', 'mid', 'alpha*', 'zed*']]);
    expect(picked(await p.pickGroups({ q: 'M' }))).toEqual([2, ['mid', 'administrators']]);
    expect(picked(await p.pickGroups({ have: [w.zed.id, w.mid.id] }))).toEqual([4, ['administrators', 'alpha', 'mid*', 'zed*']]);
    expect(picked(await p.pickGroups({ limit: 1 }))).toEqual([4, ['administrators']]);
    expect(picked(await p.pickGroups({ q: '%' }))).toEqual([0, []]);
    expect((await p.pickGroups({ q: 'alpha' })).rows).toEqual([{ id: w.alpha.id, name: 'alpha', builtIn: false, memberCount: 2, has: false }]);
    expect((await p.pickGroups({ q: 'admin' })).rows[0]).toMatchObject({ builtIn: true });
    const people = await p.pickPeople({ groupId: w.zed.id });
    expect(picked(people)).toEqual([4, ['Bob', 'dee', 'ann*', 'cy*']]);
    expect(people.rows[3]).toEqual({ id: w.cy.id, name: 'cy', groupCount: 1, revoked: true, has: true });
    // A revoked person who is not in the group cannot be added to it, so they come after those who can.
    expect(picked(await p.pickPeople({ groupId: w.mid.id }))).toEqual([4, ['ann', 'dee', 'Bob*', 'cy']]);
    expect(picked(await p.pickPeople({ groupId: w.mid.id, q: 'd', limit: 5 }))).toEqual([1, ['dee']]);
  });

  onEachAdapter(o, 'adds and removes one membership at a time, makes a person all or nothing, and keeps the last active Administrator (#1390)', async (s) => {
    const p = s.people;
    const g = await threeGroups(s);
    await expect(p.createPerson('half', [g.zed.id, 99_999], T0)).rejects.toThrow('That group does not exist');
    expect(await p.findByName('half')).toBeUndefined();
    await expect(p.createPerson('half', Array.from({ length: 501 }, (_, i) => i + 1), T0)).rejects.toThrow('At most 500 groups at once');
    expect((await p.membershipChanges({})).total).toBe(0);
    const made = await p.createPerson('boss', [g.admins, g.zed.id, g.admins], T0);
    expect(made.groups).toEqual([{ id: g.admins, name: 'administrators' }, { id: g.zed.id, name: 'zed' }]);
    const boss = made.person;
    expect(await p.addToGroup(boss.id, g.zed.id, T0)).toEqual({ personName: 'boss', groupName: 'zed', changed: false });
    expect(await p.removeFromGroup(boss.id, g.mid.id, T0)).toEqual({ personName: 'boss', groupName: 'mid', changed: false });
    expect(await p.addToGroup(boss.id, 99_999, T0)).toBeNull();
    expect(await p.removeFromGroup(99_999, g.zed.id, T0)).toBeNull();
    expect((await p.membershipChanges({})).total).toBe(2);
    await expect(p.removeFromGroup(boss.id, g.admins, T0)).rejects.toThrow(lastAdministratorWords('boss'));
    await expect(p.assertNotLastAdministrator(boss.id)).rejects.toThrow(lastAdministratorWords('boss'));
    await expect(p.deleteMany([boss.id], T0)).rejects.toThrow(LAST_ADMINISTRATORS_DELETE_WORDS);
    // Leaving another group is no matter, and does not take their right to open Admin.
    expect(await p.removeFromGroup(boss.id, g.zed.id, T0)).toMatchObject({ changed: true });
    expect(await p.isAdministrator(boss.id)).toBe(true);
    // A revoked member does not count: they cannot sign in.
    const { person: gone } = await p.createPerson('gone', [g.admins], T0);
    await p.revoke(gone.id, T0);
    await expect(p.removeFromGroup(boss.id, g.admins, T0)).rejects.toThrow(lastAdministratorWords('boss'));
    await expect(p.addToGroup(gone.id, g.zed.id, T0)).rejects.toThrow(REVOKED_GROUPS_WORDS);
    await expect(p.removeFromGroup(gone.id, g.admins, T0)).rejects.toThrow(REVOKED_GROUPS_WORDS);
    const { person: next } = await p.createPerson('next', [g.zed.id, g.admins], T0);
    expect(await p.removeFromGroup(boss.id, g.admins, T0)).toMatchObject({ changed: true });
    expect(await p.isAdministrator(boss.id)).toBe(false);
    expect(await p.isAdministrator(next.id)).toBe(true);
    await expect(p.deleteGroup(g.admins, T0)).rejects.toThrow('built in');
  });

  onEachAdapter(o, 'folds a group\'s name and checks it as a public channel\'s is, with a reason a form can show, and shares its names with the public channels (#1504)', async (s) => {
    const p = s.people;
    const FORMAT = 'A group name is 1 to 40 lowercase letters, digits or hyphens, and starts with a letter or digit.';
    const outcome = (name: string) => p.createGroup(name, T0).then((g) => g.name, (e: Error & { code?: string }) => [e.code, e.message]);
    expect(await outcome('Front-End')).toBe('front-end');
    expect(await outcome('x'.repeat(40))).toBe('x'.repeat(40));
    expect(await outcome('9-lives')).toBe('9-lives');
    for (const bad of ['', ' ', 'front end', 'Front End', '-lead', '_a', 'a_b', 'é', 'ops\u202E', 'x'.repeat(41), 'a\nb']) expect(await outcome(bad), JSON.stringify(bad)).toEqual(['invalid', FORMAT]);
    expect(await outcome('General')).toEqual(['invalid', '"general" is reserved. ' + FORMAT]);
    expect(await outcome('GROUP')).toEqual(['invalid', '"group" is reserved. ' + FORMAT]);
    expect(await outcome(undefined as unknown as string)).toEqual(['invalid', FORMAT]);
    // Another group has the name, in any case; so does the built-in one.
    expect(await outcome('FRONT-end')).toEqual(['duplicate', 'That group already exists']);
    expect(await outcome('Administrators')).toEqual(['duplicate', 'That group already exists']);
    // A public channel has the name, and a group has the name of a public channel: one list.
    const chat = s.chat({ now: () => T0 });
    expect(await chat.channels.create({ name: 'ops', createdBy: 'Ed', createdById: null }, T0)).toMatchObject({ ok: true });
    expect(await outcome('OPS')).toEqual(['duplicate', 'There is already a channel named ops.']);
    expect(await chat.channels.create({ name: 'front-end', createdBy: 'Ed', createdById: null }, T0)).toEqual({ ok: false, error: 'name-taken', message: 'There is already a group named front-end.' });
    expect(await chat.channels.create({ name: 'Administrators', createdBy: 'Ed', createdById: null }, T0)).toEqual({ ok: false, error: 'name-taken', message: 'There is already a group named administrators.' });
    expect((await p.allGroups()).map((g) => g.name)).toEqual(['9-lives', 'administrators', 'front-end', 'x'.repeat(40)]);
    expect(await p.groupRenames()).toEqual([]);
  });

  onEachAdapter(o, 'finds the built-in group by its flag, and refuses to change its name or to give its name to another group (#1504)', async (s) => {
    const p = s.people;
    const admins = (await p.administratorsGroupId())!;
    expect((await p.allGroups()).filter((g) => g.builtIn)).toEqual([{ id: admins, name: 'administrators', builtIn: true }]);
    expect((await p.listGroups({})).rows.filter((g) => g.builtIn).map((g) => g.id)).toEqual([admins]);
    const crew = await p.createGroup('crew', T0);
    await expect(p.renameGroup(admins, 'bosses', T0)).rejects.toThrow('administrators is built in and cannot be renamed');
    await expect(p.renameGroup(admins, 'administrators', T0)).rejects.toThrow('administrators is built in and cannot be renamed');
    await expect(p.renameGroup(crew.id, 'Administrators', T0)).rejects.toThrow('That group already exists');
    expect((await p.getGroup(admins))!.name).toBe('administrators');
    // The name is checked as a new one is, a taken one is refused, and a group may be given its own name again, folded.
    await expect(p.renameGroup(crew.id, 'Crew Two', T0)).rejects.toThrow('A group name is 1 to 40 lowercase letters');
    await expect(p.renameGroup(crew.id, 'general', T0)).rejects.toThrow('is reserved');
    await expect(p.renameGroup(99_999, 'ghost', T0)).rejects.toThrow('That group does not exist');
    await p.createGroup('ops', T0);
    await expect(p.renameGroup(crew.id, 'OPS', T0)).rejects.toThrow('That group already exists');
    await s.chat({ now: () => T0 }).channels.create({ name: 'room', createdBy: 'Ed', createdById: null }, T0);
    await expect(p.renameGroup(crew.id, 'room', T0)).rejects.toThrow('There is already a channel named room.');
    expect(await p.renameGroup(crew.id, 'CREW', T0)).toEqual({ id: crew.id, name: 'crew' });
    expect(await p.renameGroup(crew.id, 'Crew-2', T0)).toEqual({ id: crew.id, name: 'crew-2' });
    expect((await p.allGroups()).map((g) => g.name)).toEqual(['administrators', 'crew-2', 'ops']);
    // The old name is free at once.
    expect(await p.createGroup('crew', T0)).toMatchObject({ name: 'crew' });
    // Its own flag, not its name, is what makes it the group that opens Admin.
    const boss = (await p.createPerson('boss', [admins], T0)).person;
    expect(await p.isAdministrator(boss.id)).toBe(true);
  });

  onEachAdapter(o, 'records every membership added and removed, by id with the group\'s name then, and keeps the record when the person or the group is deleted (#1390)', async (s) => {
    const p = s.people;
    const g = await threeGroups(s);
    const { person: ann } = await p.createPerson('ann', [g.zed.id], T0 + 1, BY);
    const { person: bob } = await p.createPerson('bob', [g.zed.id, g.alpha.id], T0 + 2);
    await p.addToGroup(ann.id, g.mid.id, T0 + 3, { name: 'Admin', id: null });
    await p.removeFromGroup(ann.id, g.mid.id, T0 + 4, BY);
    expect(await p.deleteGroup(g.zed.id, T0 + 5, BY)).toEqual([{ id: ann.id, name: 'ann' }, { id: bob.id, name: 'bob' }]);
    expect((await p.deleteMany([bob.id], T0 + 6, BY)).map((x) => x.name)).toEqual(['bob']);
    const line = (c: MembershipChangeRow) => [c.t - T0, c.personId, c.groupId, c.groupName, c.action, c.byName, c.byId];
    const all = await p.membershipChanges({});
    // Deleting a group archives it (#1486): its memberships stay, so it records none removed, and the person deleted after it leaves the archived group with no line.
    expect(all.total).toBe(6);
    expect(all.rows.map(line)).toEqual([
      [6, bob.id, g.alpha.id, 'alpha', 'removed', 'Root', 77],
      [4, ann.id, g.mid.id, 'mid', 'removed', 'Root', 77],
      [3, ann.id, g.mid.id, 'mid', 'added', 'Admin', null],
      [2, bob.id, g.alpha.id, 'alpha', 'added', 'Podium', null],
      [2, bob.id, g.zed.id, 'zed', 'added', 'Podium', null],
      [1, ann.id, g.zed.id, 'zed', 'added', 'Root', 77],
    ]);
    expect((await p.membershipChanges({ page: 2, pageSize: 3 })).rows.map(line)).toEqual(all.rows.slice(3, 6).map(line));
    expect((await p.membershipOf(ann.id))!.groupCount).toBe(0);
    expect((await p.groupSummary(g.alpha.id))!.memberCount).toBe(0);
  });
}
