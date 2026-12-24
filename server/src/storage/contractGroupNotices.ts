// Contract cases for the notices of a group channel's membership lines (#1488, DECISIONS 88 rule 9): who is told of each change is stored with the change, in the same step, by person id, and a person's
// acknowledgement is stored too. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import type { PersonRow } from './rows.js';
import type { GroupChannelPage, Storage } from './types.js';

const T0 = 1_800_000_000_000;

const person = async (s: Storage, name: string, groups: number[] = [], at = T0): Promise<PersonRow> => (await s.people.createPerson(name, groups, at)).person;
/** What a person is owed, one string each in order (the Administrators group's own notices left out, which these cases do not test): `<action>:<person>:<by>:<kind>:<severity>` with `-` for no person. */
const owedOf = async (s: Storage, p: PersonRow): Promise<string[]> =>
  (await s.people.groupNoticesOwed(p.id)).filter((n) => n.groupName !== 'administrators').map((n) => `${n.action}:${n.personName ?? '-'}:${n.groupName}:${n.kind}:${n.severity}`);
/** The ids of the newest membership changes of the Admin's history, newest first. */
const lastChangeId = async (s: Storage): Promise<number> => (await s.people.membershipChanges({})).rows[0]!.id;
/** The lines a page holds, in order: `<action>:<person>:<by>`. */
const lines = (p: GroupChannelPage | null): string[] | null => (p === null ? null : p.items.flatMap((i) => (i.kind === 'line' ? [`${i.line.action}:${i.line.personName ?? '-'}:${i.line.byName}`] : [])));

export function groupNoticeCases(o: Openers): void {
  onEachAdapter(o, 'stores who is told of an add and a remove with the change, tells the removed person, and keeps each one\'s acknowledgement by id (#1488)', async (s) => {
    const root = await person(s, 'root', [(await s.people.administratorsGroupId())!]);
    const BY = { name: 'Root', id: root.id };
    const g = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [g.id], T0 + 1);
    // One member is no channel: nobody is told.
    expect(await owedOf(s, ann)).toEqual([]);
    const bob = await person(s, 'bob', [], T0 + 2);
    await s.people.addToGroup(bob.id, g.id, T0 + 3, BY);
    // The second member makes the channel, and both are told; the Admin who acted is not.
    expect(await owedOf(s, ann)).toEqual(['added:bob:crew:member:info']);
    expect(await owedOf(s, bob)).toEqual(['added:bob:crew:member:info']);
    expect(await owedOf(s, root)).toEqual([]);
    const bobAdded = await lastChangeId(s);
    expect(await s.people.groupNoticesOwed(ann.id)).toEqual([
      { changeId: bobAdded, groupId: g.id, groupName: 'crew', action: 'added', personId: bob.id, personName: 'bob', byId: root.id, byName: 'Root', t: T0 + 3, kind: 'member', severity: 'info', hasChannel: true },
    ]);
    // Acknowledging is by the change and the person: once, never for someone who was not told, never for a change that is not there.
    expect(await s.people.acknowledgeGroupNotice(bobAdded, ann.id, T0 + 4)).toBe(true);
    expect(await s.people.acknowledgeGroupNotice(bobAdded, ann.id, T0 + 5)).toBe(false);
    expect(await s.people.acknowledgeGroupNotice(bobAdded, root.id, T0 + 5)).toBe(false);
    expect(await s.people.acknowledgeGroupNotice(999_999, ann.id, T0 + 5)).toBe(false);
    expect(await owedOf(s, ann)).toEqual([]);
    expect(await owedOf(s, bob)).toEqual(['added:bob:crew:member:info']);
    // A third member, then removed by the Admin: the others get a warning and the removed person a critical notice of their own.
    const cy = await person(s, 'cy', [], T0 + 6);
    await s.people.addToGroup(cy.id, g.id, T0 + 7, BY);
    await s.people.removeFromGroup(cy.id, g.id, T0 + 8, BY);
    expect(await owedOf(s, ann)).toEqual(['added:cy:crew:member:info', 'removed:cy:crew:member:warning']);
    expect(await owedOf(s, bob)).toEqual(['added:bob:crew:member:info', 'added:cy:crew:member:info', 'removed:cy:crew:member:warning']);
    expect(await owedOf(s, cy)).toEqual(['added:cy:crew:member:info', 'removed:cy:crew:removed:critical']);
    const gone = (await s.people.groupNoticesOwed(cy.id))[1]!;
    expect(gone).toMatchObject({ kind: 'removed', severity: 'critical', personId: cy.id, byId: root.id, byName: 'Root', t: T0 + 8 });
    // The person who made the change is never told of it, even as a member, and a removal of oneself tells only the others.
    const dee = await person(s, 'dee', [], T0 + 9);
    await s.people.addToGroup(dee.id, g.id, T0 + 10, { name: 'ann', id: ann.id });
    expect((await owedOf(s, ann)).length).toBe(2);
    expect(await owedOf(s, dee)).toEqual(['added:dee:crew:member:info']);
    await s.people.removeFromGroup(dee.id, g.id, T0 + 11, { name: 'dee', id: dee.id });
    expect(await owedOf(s, dee)).toEqual(['added:dee:crew:member:info']);
    expect((await owedOf(s, ann)).slice(2)).toEqual(['removed:dee:crew:member:warning']);
    // A change with no one acting (the server's own) tells every current member.
    await s.people.addToGroup(dee.id, g.id, T0 + 12);
    expect(await owedOf(s, dee)).toEqual(['added:dee:crew:member:info', 'added:dee:crew:member:info']);
    // The removed person's notice is closed like any other, and a notice is kept by the group's id: a rename moves nothing.
    expect(await s.people.acknowledgeGroupNotice(gone.changeId, cy.id, T0 + 13)).toBe(true);
    expect(await owedOf(s, cy)).toEqual(['added:cy:crew:member:info']);
    await s.people.renameGroup(g.id, 'squad', T0 + 14, BY);
    expect((await s.people.groupNoticesOwed(ann.id))[0]).toMatchObject({ groupId: g.id, groupName: 'crew' });
  });

  onEachAdapter(o, 'writes a line and a notice for a revoke, a restore and a rotate of a person in every live group, and never tells a revoked person (#1488)', async (s) => {
    const root = await person(s, 'root', [(await s.people.administratorsGroupId())!]);
    const BY = { name: 'Root', id: root.id };
    const crew = await s.people.createGroup('crew', T0);
    const pack = await s.people.createGroup('pack', T0);
    const solo = await s.people.createGroup('solo', T0);
    const ann = await person(s, 'ann', [crew.id, pack.id], T0 + 1);
    const bob = await person(s, 'bob', [crew.id, pack.id, solo.id], T0 + 2);
    const cy = await person(s, 'cy', [crew.id], T0 + 3);
    const chat = s.chat({ now: () => T0 + 1000 }).groupChannels;
    expect(await owedOf(s, bob)).toEqual(['added:bob:crew:member:info', 'added:bob:pack:member:info', 'added:cy:crew:member:info']);
    // Revoked: a line in every live group of theirs, even the one with fewer than two members (the channel it makes later shows it), a warning to the others and a critical notice to the person.
    expect(await s.people.revoke(bob.id, T0 + 10, BY)).toBe(true);
    expect(await s.people.revoke(bob.id, T0 + 11, BY)).toBe(false);
    expect(await owedOf(s, ann)).toEqual(['added:bob:crew:member:info', 'added:bob:pack:member:info', 'added:cy:crew:member:info', 'revoked:bob:crew:member:warning', 'revoked:bob:pack:member:warning']);
    // The group of one has no channel, and the person revoked is told of it all the same (#1433).
    expect((await owedOf(s, bob)).slice(3)).toEqual(['revoked:bob:crew:removed:critical', 'revoked:bob:pack:removed:critical', 'revoked:bob:solo:removed:critical']);
    expect((await owedOf(s, cy)).slice(1)).toEqual(['revoked:bob:crew:member:warning']);
    expect(await owedOf(s, root)).toEqual([]);
    // The Admin's history is the memberships added and removed, and no more.
    expect([...new Set((await s.people.membershipChanges({ pageSize: 100 })).rows.map((c) => c.action))].sort((a, b) => a.localeCompare(b))).toEqual(['added']);
    // A revoked person is not a member: not told of what others do, and not counted.
    const dee = await person(s, 'dee', [], T0 + 12);
    await s.people.addToGroup(dee.id, crew.id, T0 + 13, { name: 'ann', id: ann.id });
    expect((await owedOf(s, bob)).length).toBe(6);
    expect(await owedOf(s, dee)).toEqual(['added:dee:crew:member:info']);
    // Restored (a certificate reissued): a line in every live group, told as an add is, the person included.
    expect(await s.people.restore(bob.id, T0 + 20, BY)).toBe(true);
    expect(await s.people.restore(bob.id, T0 + 21, BY)).toBe(false);
    expect((await owedOf(s, bob)).slice(6)).toEqual(['restored:bob:crew:member:info', 'restored:bob:pack:member:info']);
    expect((await owedOf(s, dee)).slice(1)).toEqual(['restored:bob:crew:member:info']);
    // A new token restores too, and writes the same; a rotate of a person who was not revoked writes nothing.
    await s.people.revoke(bob.id, T0 + 30, BY);
    expect((await s.people.rotate(bob.id, T0 + 31, BY))!.person.revokedAt).toBeNull();
    const before = (await s.people.groupNoticesOwed(ann.id)).length;
    await s.people.rotate(ann.id, T0 + 32, BY);
    expect((await s.people.groupNoticesOwed(ann.id)).length).toBe(before);
    expect(await s.people.rotate(999_999, T0 + 33, BY)).toBeNull();
    expect(await owedOf(s, cy)).toEqual(expect.arrayContaining(['revoked:bob:crew:member:warning', 'restored:bob:crew:member:info']));
    const times = (await s.people.groupNoticesOwed(cy.id)).map((n) => n.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    // The group of one has no channel and so no notice; the lines wait in it, and show once it has a channel.
    expect(await chat.page(solo.id, 'admin', { limit: 50 })).toBeNull();
    await s.people.addToGroup(cy.id, solo.id, T0 + 40, BY);
    expect(lines(await chat.page(solo.id, 'admin', { limit: 50 }))).toEqual(['added:bob:Podium', 'revoked:bob:Root', 'restored:bob:Root', 'revoked:bob:Root', 'restored:bob:Root', 'added:cy:Root']);
    expect(lines(await chat.page(crew.id, 'admin', { limit: 50 }))).toEqual([
      'added:ann:Podium', 'added:bob:Podium', 'added:cy:Podium', 'revoked:bob:Root', 'added:dee:ann', 'restored:bob:Root', 'revoked:bob:Root', 'restored:bob:Root',
    ]);
  });

  onEachAdapter(o, 'tells every Admin and every member of an archive and an unarchive, writes nothing while the group is archived, and forgets a deleted person\'s notices (#1488)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const root = await person(s, 'root', [admins]);
    const adm2 = await person(s, 'adm2', [admins]);
    const BY = { name: 'Root', id: root.id };
    const crew = await s.people.createGroup('crew', T0);
    const solo = await s.people.createGroup('solo', T0);
    const ann = await person(s, 'ann', [crew.id, solo.id], T0 + 1);
    const bob = await person(s, 'bob', [crew.id], T0 + 2);
    const cy = await person(s, 'cy', [crew.id], T0 + 3);
    // The group of one has no channel, so no channel sentence, but its archive takes the project from its member and tells them and every Admin all the same (#1433).
    await s.people.deleteGroup(solo.id, T0 + 5, BY);
    expect(await owedOf(s, adm2)).toEqual(['archived:-:solo:admin:warning']);
    expect(await owedOf(s, ann)).toEqual(['added:bob:crew:member:info', 'added:cy:crew:member:info', 'archived:-:solo:member:warning']);
    // The archive: every member (one notice each) and every Admin who is not a member, but not the Admin who archived it.
    await s.people.deleteGroup(crew.id, T0 + 10, BY);
    expect(await owedOf(s, adm2)).toEqual(['archived:-:solo:admin:warning', 'archived:-:crew:admin:warning']);
    expect(await owedOf(s, root)).toEqual([]);
    expect((await owedOf(s, ann)).slice(3)).toEqual(['archived:-:crew:member:warning']);
    expect((await s.people.groupNoticesOwed(adm2.id)).find((n) => n.action === 'archived' && n.groupName === 'crew')).toMatchObject({ personId: null, personName: null, byId: root.id, byName: 'Root', t: T0 + 10 });
    // While it is archived a change of any kind writes no line, no notice and no acknowledgement.
    expect(await s.people.removeFromGroup(ann.id, crew.id, T0 + 11, BY)).toBeNull();
    await s.people.revoke(cy.id, T0 + 12, BY);
    const archivedAnn = (await owedOf(s, ann)).length;
    expect(archivedAnn).toBe(4);
    expect(await owedOf(s, cy)).toEqual(['added:cy:crew:member:info', 'archived:-:crew:member:warning']);
    // Unarchived: worked out from the memberships at that moment, so the person revoked meanwhile is not told.
    await s.people.unarchiveGroup(crew.id, T0 + 20, BY);
    expect((await owedOf(s, ann)).slice(4)).toEqual(['unarchived:-:crew:member:warning']);
    expect((await owedOf(s, bob)).slice(-1)).toEqual(['unarchived:-:crew:member:warning']);
    expect(await owedOf(s, adm2)).toEqual(['archived:-:solo:admin:warning', 'archived:-:crew:admin:warning', 'unarchived:-:crew:admin:warning']);
    expect(await owedOf(s, cy)).toEqual(['added:cy:crew:member:info', 'archived:-:crew:member:warning']);
    // An Admin who is also a member is told once, as a member.
    await s.people.addToGroup(adm2.id, crew.id, T0 + 21, BY);
    await s.people.deleteGroup(crew.id, T0 + 22, BY);
    expect((await owedOf(s, adm2)).slice(3)).toEqual(['added:adm2:crew:member:info', 'archived:-:crew:member:warning']);
    await s.people.unarchiveGroup(crew.id, T0 + 23, BY);
    // A deleted person keeps no notice, none can be acknowledged for them, and the others keep theirs, with the line.
    const bobNotice = (await s.people.groupNoticesOwed(bob.id))[0]!;
    expect((await s.people.deleteMany([bob.id], T0 + 30, BY)).map((p) => p.name)).toEqual(['bob']);
    expect(await s.people.groupNoticesOwed(bob.id)).toEqual([]);
    expect(await s.people.acknowledgeGroupNotice(bobNotice.changeId, bob.id, T0 + 31)).toBe(false);
    expect((await owedOf(s, ann)).slice(-1)).toEqual(['removed:-:crew:member:warning']);
    expect(lines(await s.chat({ now: () => T0 + 1000 }).groupChannels.page(crew.id, 'admin', { limit: 50 }))?.slice(-1)).toEqual(['removed:-:Root']);
  });
  onEachAdapter(o, 'tells the maintainers of the projects a group is assigned to of its archive and unarchive, once each and after the members, and never a revoked one or the Admin who acted (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const root = await person(s, 'root', [admins]);
    const adm2 = await person(s, 'adm2', [admins]);
    const BY = { name: 'Root', id: root.id };
    const crew = await s.people.createGroup('crew', T0);
    const kitchen = await s.people.createGroup('kitchen', T0);
    const ann = await person(s, 'ann', [crew.id], T0 + 1);
    const bob = await person(s, 'bob', [crew.id], T0 + 2);
    const mia = await person(s, 'mia', [kitchen.id], T0 + 3);
    const lee = await person(s, 'lee', [kitchen.id], T0 + 4);
    const shop = await s.projects.create('shop', T0 + 5);
    await s.projects.assignGroup(shop.id, crew.id, T0 + 6, BY);
    await s.projects.assignGroup(shop.id, kitchen.id, T0 + 7, BY);
    // ann is a member of crew and a maintainer; mia and lee are maintainers through another group, and lee is then revoked.
    await s.projects.appoint(shop.id, ann.id, T0 + 8, BY);
    await s.projects.appoint(shop.id, mia.id, T0 + 9, BY);
    await s.projects.appoint(shop.id, lee.id, T0 + 10, BY);
    await s.people.revoke(lee.id, T0 + 11, BY);
    const own = async (p: PersonRow): Promise<string[]> => (await owedOf(s, p)).filter((n) => n.startsWith('archived') || n.startsWith('unarchived'));
    await s.people.deleteGroup(crew.id, T0 + 20, BY);
    // A member who is also a maintainer is told once, as a member; the maintainer of another group is told as a maintainer, and an Admin as an Admin.
    expect(await own(ann)).toEqual(['archived:-:crew:member:warning']);
    expect(await own(bob)).toEqual(['archived:-:crew:member:warning']);
    expect(await own(mia)).toEqual(['archived:-:crew:maintainer:warning']);
    expect(await own(adm2)).toEqual(['archived:-:crew:admin:warning']);
    // The Admin who acted and a revoked maintainer are not told.
    expect(await own(root)).toEqual([]);
    expect(await own(lee)).toEqual([]);
    await s.people.unarchiveGroup(crew.id, T0 + 30, BY);
    expect(await own(mia)).toEqual(['archived:-:crew:maintainer:warning', 'unarchived:-:crew:maintainer:warning']);
    expect(await own(ann)).toEqual(['archived:-:crew:member:warning', 'unarchived:-:crew:member:warning']);
    expect(await own(adm2)).toEqual(['archived:-:crew:admin:warning', 'unarchived:-:crew:admin:warning']);
    // A group that gives no project tells no maintainer.
    const lone = await s.people.createGroup('lone', T0 + 40);
    await person(s, 'cy', [lone.id], T0 + 41);
    await person(s, 'dee', [lone.id], T0 + 42);
    await s.people.deleteGroup(lone.id, T0 + 43, BY);
    expect(await own(mia)).toHaveLength(2);
    expect((await s.people.groupNoticesOwed(mia.id)).find((n) => n.action === 'archived')).toMatchObject({ kind: 'maintainer', severity: 'warning', personId: null, byId: root.id });
  });
  onEachAdapter(o, 'a group with no channel tells the person taken out of it, and tells its members, its maintainers and the Admins of an archive and an unarchive, once each (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const root = await person(s, 'root', [admins]);
    const adm2 = await person(s, 'adm2', [admins]);
    const BY = { name: 'Root', id: root.id };
    const solo = await s.people.createGroup('solo', T0);
    const ann = await person(s, 'ann', [solo.id], T0 + 1);
    const mia = await person(s, 'mia', [], T0 + 2);
    const other = await s.people.createGroup('other', T0);
    await person(s, 'lee', [other.id], T0 + 3);
    await s.people.addToGroup(mia.id, other.id, T0 + 3);
    const shop = await s.projects.create('shop', T0 + 4);
    await s.projects.assignGroup(shop.id, solo.id, T0 + 5, BY);
    await s.projects.assignGroup(shop.id, other.id, T0 + 5, BY);
    await s.projects.appoint(shop.id, mia.id, T0 + 6, BY);
    const own = async (p: PersonRow): Promise<string[]> => (await owedOf(s, p)).filter((n) => n.includes(':solo:'));
    // No channel, so no channel line, but the archive and unarchive tell the one member, the maintainer and the other Admin, once each.
    await s.people.deleteGroup(solo.id, T0 + 10, BY);
    await s.people.unarchiveGroup(solo.id, T0 + 11, BY);
    expect(await own(mia)).toEqual(['archived:-:solo:maintainer:warning', 'unarchived:-:solo:maintainer:warning']);
    expect(await own(adm2)).toEqual(['archived:-:solo:admin:warning', 'unarchived:-:solo:admin:warning']);
    expect(await own(ann)).toEqual(['archived:-:solo:member:warning', 'unarchived:-:solo:member:warning']);
    expect(await own(root)).toEqual([]);
    // The person taken out of a group with no channel is told, with who did it, and nobody else is.
    await s.people.removeFromGroup(ann.id, solo.id, T0 + 20, BY);
    expect((await own(ann)).slice(2)).toEqual(['removed:ann:solo:removed:critical']);
    expect(await own(adm2)).toHaveLength(2);
    expect((await s.people.groupNoticesOwed(ann.id)).at(-1)).toMatchObject({ byId: root.id, byName: 'Root', kind: 'removed' });
    // The notice says the group has no channel, so its words do not speak of one.
    expect((await s.people.groupNoticesOwed(ann.id)).map((n) => n.hasChannel)).toEqual([false, false, false]);
  });
}
