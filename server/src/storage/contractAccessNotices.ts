// Contract cases for the notices of a change to who can read a project (#1433, SPEC 13.13, DECISIONS 83): who is told of a person put in or taken out of a group, a person created in one, a project assigned to or taken off a
// group and a maintainer appointed or removed. The person is told once, worded to them, and told when they keep access another way; the maintainers from before and after are told, a side with none counts the members and
// the Admins; the person who acted is not told. They are written by the stores in the transaction of the change. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { ACCESS_NOTICE_SHOWN_MS } from './accessNoticeRows.js';
import type { PersonRow } from './rows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;

const person = async (s: Storage, name: string, groups: number[] = []): Promise<PersonRow> => (await s.people.createPerson(name, groups, T0)).person;
/** What a person is owed from the time the cases start making changes (the set-up is before it): `<action>:<project>:<person or group>:<kind>:<severity>[:keeps <group>]`, oldest first. */
const owed = async (s: Storage, p: PersonRow, from = T0 + 10): Promise<string[]> =>
  (await s.accessNotices.owedTo(p.id, T0 + 1_000_000)).filter((n) => n.t >= from).reverse().map((n) => `${n.action}:${n.projectName}:${n.personName ?? n.groupName}:${n.kind}:${n.severity}${n.keepsName ? `:keeps ${n.keepsName}` : ''}`);

async function world(s: Storage) {
  const admins = (await s.people.administratorsGroupId())!;
  const dana = await person(s, 'dana', [admins]);
  const priya = await person(s, 'priya', [admins]);
  const BY = { id: dana.id, name: 'Dana' };
  const crew = await s.people.createGroup('crew', T0);
  const kitchen = await s.people.createGroup('kitchen', T0);
  const ed = await person(s, 'ed', [kitchen.id]);
  const shop = await s.projects.create('shop', T0);
  await s.projects.assignGroup(shop.id, kitchen.id, T0 + 1, BY);
  await s.projects.appoint(shop.id, ed.id, T0 + 2, BY);
  return { admins, dana, priya, BY, crew, kitchen, ed, shop };
}

export function accessNoticeCases(o: Openers): void {
  onEachAdapter(o, 'a person put in a group that gives a project is told once, the maintainers are told, the Admin who acted is not, and one who already had access makes no notice (#1433)', async (s) => {
    const w = await world(s);
    await s.projects.assignGroup(w.shop.id, w.crew.id, T0 + 3, w.BY);
    const sam = await person(s, 'sam');
    await s.people.addToGroup(sam.id, w.crew.id, T0 + 10, w.BY);
    expect(await owed(s, sam)).toEqual(['person-added:shop:sam:person:info']);
    // The project has a maintainer (ed), so the other Admin is not told, and the Admin who acted never is.
    expect(await owed(s, w.ed)).toEqual(['person-added:shop:sam:maintainer:info']);
    expect(await owed(s, w.priya)).toEqual([]);
    expect(await owed(s, w.dana)).toEqual([]);
    const row = (await s.accessNotices.owedTo(sam.id, T0 + 1000))[0]!;
    expect(row).toMatchObject({ t: T0 + 10, projectId: w.shop.id, groupId: w.crew.id, groupName: 'crew', personId: sam.id, byId: w.dana.id, byName: 'Dana', affected: 1, kept: 0, keepsName: null });
    expect(row.changeId).toEqual(expect.any(Number));
    // A second way into the same project gives nothing new: no notice.
    await s.people.addToGroup(sam.id, w.kitchen.id, T0 + 11, w.BY);
    expect(await owed(s, sam)).toEqual(['person-added:shop:sam:person:info']);
    // Taken out of one way and kept through the other: told that they left and still have access, and the maintainer is told the same.
    await s.people.removeFromGroup(sam.id, w.crew.id, T0 + 12, w.BY);
    expect(await owed(s, sam)).toEqual(['person-added:shop:sam:person:info', 'person-removed:shop:sam:person:info:keeps kitchen']);
    expect((await owed(s, w.ed)).slice(1)).toEqual(['person-removed:shop:sam:maintainer:info:keeps kitchen']);
    // Taken out of the last way: the person's own loss is Critical, the maintainer's Warning.
    await s.people.removeFromGroup(sam.id, w.kitchen.id, T0 + 13, w.BY);
    expect((await owed(s, sam)).slice(2)).toEqual(['person-removed:shop:sam:person:critical']);
    expect((await owed(s, w.ed)).slice(2)).toEqual(['person-removed:shop:sam:maintainer:warning']);
    // An Admin who put themselves in is not told it as the person, and the maintainer is.
    await s.people.addToGroup(w.dana.id, w.crew.id, T0 + 14, w.BY);
    expect(await owed(s, w.dana)).toEqual([]);
    expect((await owed(s, w.ed)).slice(3)).toEqual(['person-added:shop:dana:maintainer:info']);
  });

  onEachAdapter(o, 'a project with no maintainer tells its members and the other Admins in their place, and a maintainer who is the person is told once as the person (#1433)', async (s) => {
    const w = await world(s);
    const docs = await s.projects.create('docs', T0 + 3);
    await s.projects.assignGroup(docs.id, w.crew.id, T0 + 4, w.BY);
    const ann = await person(s, 'ann', [w.crew.id]);
    const jo = await person(s, 'jo');
    await s.people.addToGroup(jo.id, w.crew.id, T0 + 10, w.BY);
    expect(await owed(s, jo)).toEqual(['person-added:docs:jo:person:info']);
    expect(await owed(s, ann)).toEqual(['person-added:docs:jo:member:info']);
    expect(await owed(s, w.priya)).toEqual(['person-added:docs:jo:admin:info']);
    expect(await owed(s, w.dana)).toEqual([]);
    // The first maintainer: the side that had none (the members and the other Admins) and the side that has one are both told, and the person once as the person.
    await s.projects.appoint(docs.id, ann.id, T0 + 20, w.BY);
    expect((await owed(s, ann)).slice(1)).toEqual(['maintainer-appointed:docs:ann:person:info']);
    expect((await owed(s, jo)).slice(1)).toEqual(['maintainer-appointed:docs:ann:member:info']);
    expect((await owed(s, w.priya)).slice(1)).toEqual(['maintainer-appointed:docs:ann:admin:info']);
    // The last one removed: the same, the other way round, with a Warning for the others and the person's own role loss only a Warning.
    await s.projects.unappoint(docs.id, ann.id, T0 + 30, w.BY);
    expect((await owed(s, ann)).slice(2)).toEqual(['maintainer-removed:docs:ann:person:warning']);
    expect((await owed(s, jo)).slice(2)).toEqual(['maintainer-removed:docs:ann:member:warning']);
    // A maintainer taken out of the group that gave the project is told once, as the person, and not also as a maintainer.
    await s.projects.appoint(docs.id, ann.id, T0 + 40, w.BY);
    await s.people.removeFromGroup(ann.id, w.crew.id, T0 + 50, w.BY);
    expect((await owed(s, ann)).slice(3)).toEqual(['maintainer-appointed:docs:ann:person:info', 'person-removed:docs:ann:person:critical']);
    // A change that appoints nobody new changes nothing and writes nothing.
    await s.projects.appoint(docs.id, jo.id, T0 + 60, w.BY);
    const told = (await owed(s, w.priya)).length;
    await s.projects.appoint(docs.id, jo.id, T0 + 61, w.BY);
    expect((await owed(s, w.priya)).length).toBe(told);
  });

  onEachAdapter(o, 'a project assigned to or taken off a group tells the group\'s people, those who keep it another way too, and the maintainers; a person created in a group is told as made there (#1433)', async (s) => {
    const w = await world(s);
    const pack = await s.people.createGroup('pack', T0);
    const ann = await person(s, 'ann', [pack.id]);
    const bob = await person(s, 'bob', [pack.id, w.kitchen.id]);
    // Assigned: ann gains it, bob already had it through kitchen and is told nothing; the maintainer is told how many.
    await s.projects.assignGroup(w.shop.id, pack.id, T0 + 10, w.BY);
    expect(await owed(s, ann)).toEqual(['group-assigned:shop:ann:person:info']);
    expect(await owed(s, bob)).toEqual([]);
    const assigned = (await s.accessNotices.owedTo(w.ed.id, T0 + 1000))[0]!;
    expect(assigned).toMatchObject({ action: 'group-assigned', groupName: 'pack', personId: ann.id, affected: 1, kept: 0, kind: 'maintainer', severity: 'info' });
    // A group with nobody in it gives nobody access, so assigning it tells nobody and writes nothing.
    const empty = await s.people.createGroup('empty', T0);
    await s.projects.assignGroup(w.shop.id, empty.id, T0 + 11, w.BY);
    expect(await owed(s, w.ed)).toEqual(['group-assigned:shop:ann:maintainer:info']);
    // Taken off: ann loses it (Critical), bob keeps it through kitchen and is told so, and the maintainer is told how many of each.
    await s.projects.unassignGroup(w.shop.id, pack.id, T0 + 20, w.BY);
    expect(await owed(s, ann)).toEqual(['group-assigned:shop:ann:person:info', 'group-removed:shop:pack:person:critical']);
    expect(await owed(s, bob)).toEqual(['group-removed:shop:pack:person:info:keeps kitchen']);
    const removed = (await s.accessNotices.owedTo(w.ed.id, T0 + 1000))[0]!;
    expect(removed).toMatchObject({ action: 'group-removed', personId: null, groupName: 'pack', affected: 1, kept: 1, kind: 'maintainer', severity: 'warning' });
    expect(await owed(s, w.dana)).toEqual([]);
    // A person created in a group that gives a project is told as made there, and the maintainer is told.
    await s.projects.assignGroup(w.shop.id, w.crew.id, T0 + 30, w.BY);
    const jo = (await s.people.createPerson('jo', [w.crew.id, w.kitchen.id], T0 + 31, w.BY)).person;
    expect(await owed(s, jo)).toEqual(['person-created:shop:jo:person:info']);
    expect((await owed(s, w.ed)).slice(-1)).toEqual(['person-created:shop:jo:maintainer:info']);
    // Every notice is the record of one change to one project.
    expect((await s.accessNotices.owedTo(jo.id, T0 + 1000))[0]).toMatchObject({ projectId: w.shop.id, groupName: 'crew', byName: 'Dana' });
  });

  onEachAdapter(o, 'a notice is owed for 30 days, the sweep removes who was told and keeps the record, and a person who is deleted is owed none (#1433)', async (s) => {
    const w = await world(s);
    await s.projects.assignGroup(w.shop.id, w.crew.id, T0 + 3, w.BY);
    const sam = await person(s, 'sam');
    await s.people.addToGroup(sam.id, w.crew.id, T0 + 10, w.BY);
    expect(await s.accessNotices.owedTo(sam.id, T0 + 10 + ACCESS_NOTICE_SHOWN_MS - 1)).toHaveLength(1);
    expect(await s.accessNotices.owedTo(sam.id, T0 + 10 + ACCESS_NOTICE_SHOWN_MS)).toEqual([]);
    expect((await s.projects.record(w.shop.id, { pageSize: 100 })).rows.filter((r) => r.source === 'membership')).toHaveLength(1);
    // The sweep removes who was told of the notices older than 30 days (the appointment and the assignment are older than the add).
    const swept = await s.accessNotices.sweep(T0 + 10 + ACCESS_NOTICE_SHOWN_MS);
    expect(swept).toBeGreaterThan(0);
    expect((await s.accessNotices.owedTo(w.ed.id, T0 + 11)).filter((n) => n.t < T0 + 10)).toEqual([]);
    expect((await s.accessNotices.owedTo(sam.id, T0 + 11)).length).toBe(1);
    // The record of the change stays.
    expect((await s.projects.record(w.shop.id, { pageSize: 100 })).rows.filter((r) => r.source === 'membership')).toHaveLength(1);
    await s.people.deleteMany([sam.id], T0 + 20, w.BY);
    expect(await s.accessNotices.owedTo(sam.id, T0 + 21)).toEqual([]);
    await expect(s.accessNotices.owedTo(1, Number.NaN)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessNotices.sweep(Number.NaN)).rejects.toBeInstanceOf(RangeError);
  });
}
