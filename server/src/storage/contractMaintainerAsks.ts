// Contract cases for "Ask to maintain" (#1404, SPEC 13.3): a member of a project asks to be one of its maintainers, once at a time; the ask ends when the person is appointed, when someone else is appointed to a project
// that had no maintainer when it was made, when the person withdraws it, or when they leave the project. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const BY = { name: 'Root', id: 77 };

const person = async (s: Storage, name: string, groups: number[] = []) => (await s.people.createPerson(name, groups, T0)).person;
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function maintainerAskCases(o: Openers): void {
  onEachAdapter(o, 'only a member asks to maintain a project, once at a time, and the ask says whether the project had a maintainer then (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const admins = (await s.people.administratorsGroupId())!;
    const ann = await person(s, 'ann', [crew.id]);
    const bob = await person(s, 'bob', [crew.id]);
    const out = await person(s, 'out');
    const dee = await person(s, 'dee', [crew.id, admins]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    // An Admin who is a member is a maintainer already, so the project has one and dee has nothing to ask for.
    await refused(s.projects.askToMaintain(p.id, dee.id, T0 + 1), 'already-maintainer');
    const first = await s.projects.askToMaintain(p.id, ann.id, T0 + 2);
    expect(first).toMatchObject({ projectId: p.id, personId: ann.id, personName: 'ann', createdAt: T0 + 2, endedAt: null, howEnded: null, madeWhenNoMaintainer: false });
    expect(first.id).toMatch(UUID);
    // Not a member, not a person and not a project are all not found; a second open ask by the same person is refused with its own code, and another person's is not.
    await refused(s.projects.askToMaintain(p.id, out.id, T0 + 3), 'not-found');
    await refused(s.projects.askToMaintain(p.id, 9999, T0 + 3), 'not-found');
    await refused(s.projects.askToMaintain(9999, ann.id, T0 + 3), 'not-found');
    await refused(s.projects.askToMaintain(p.id, ann.id, T0 + 3), 'already-asked');
    expect((await s.projects.askToMaintain(p.id, bob.id, T0 + 4)).personName).toBe('bob');
    // Open asks list the people, oldest first, and no text.
    expect((await s.projects.openAsks(p.id)).map((a) => [a.personName, a.createdAt, a.madeWhenNoMaintainer])).toEqual([['ann', T0 + 2, false], ['bob', T0 + 4, false]]);
    expect(Object.keys((await s.projects.openAsks(p.id))[0]!).sort((a, b) => a.localeCompare(b))).toEqual(['createdAt', 'endedAt', 'howEnded', 'id', 'madeWhenNoMaintainer', 'personId', 'personName', 'projectId']);
    expect(await s.projects.openAsks(9999)).toEqual([]);
    expect(await s.projects.askOf(p.id, ann.id)).toEqual(first);
    expect(await s.projects.askOf(p.id, out.id)).toBeUndefined();
    // A project with no maintainer when the ask is made says so on the ask.
    const empty = await s.projects.create('empty', T0);
    const g2 = await s.people.createGroup('g2', T0);
    const cy = await person(s, 'cy', [g2.id]);
    await s.projects.assignGroup(empty.id, g2.id, T0, BY);
    expect(await s.projects.askToMaintain(empty.id, cy.id, T0 + 5)).toMatchObject({ madeWhenNoMaintainer: true });
    // An appointed maintainer has nothing to ask for either.
    await s.projects.appoint(p.id, ann.id, T0 + 6, BY);
    await refused(s.projects.askToMaintain(p.id, ann.id, T0 + 7), 'already-maintainer');
  });

  onEachAdapter(o, 'a person withdraws their own open ask, and may ask again after (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [crew.id]);
    const bob = await person(s, 'bob', [crew.id]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    const first = await s.projects.askToMaintain(p.id, ann.id, T0 + 1);
    await refused(s.projects.withdrawAsk(p.id, bob.id, T0 + 2), 'not-found');
    expect(await s.projects.withdrawAsk(p.id, ann.id, T0 + 3)).toMatchObject({ id: first.id, endedAt: T0 + 3, howEnded: 'withdrawn' });
    expect(await s.projects.openAsks(p.id)).toEqual([]);
    // The ask that ended is the person's latest until they ask again, and it cannot be withdrawn twice.
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ id: first.id, howEnded: 'withdrawn' });
    await refused(s.projects.withdrawAsk(p.id, ann.id, T0 + 4), 'not-found');
    const second = await s.projects.askToMaintain(p.id, ann.id, T0 + 5);
    expect(second.id).not.toBe(first.id);
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ id: second.id, endedAt: null });
    await refused(s.projects.withdrawAsk(9999, ann.id, T0 + 6), 'not-found');
  });

  onEachAdapter(o, 'appointing a person ends their own ask appointed, and ends the asks made while there was no maintainer other-appointed; the rest stay open (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [crew.id]);
    const bob = await person(s, 'bob', [crew.id]);
    const cy = await person(s, 'cy', [crew.id]);
    const dot = await person(s, 'dot', [crew.id]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    await s.projects.askToMaintain(p.id, ann.id, T0 + 1);
    await s.projects.askToMaintain(p.id, bob.id, T0 + 2);
    expect((await s.projects.openAsks(p.id)).map((a) => a.madeWhenNoMaintainer)).toEqual([true, true]);
    // The appointment answers the asks it ended, read inside its own transaction, so the caller never re-reads them.
    const appointed = await s.projects.appoint(p.id, ann.id, T0 + 3, BY);
    expect(appointed.endedAsks.map((a) => [a.personName, a.howEnded, a.endedAt])).toEqual([['ann', 'appointed', T0 + 3], ['bob', 'other-appointed', T0 + 3]]);
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ endedAt: T0 + 3, howEnded: 'appointed' });
    expect(await s.projects.askOf(p.id, bob.id)).toMatchObject({ endedAt: T0 + 3, howEnded: 'other-appointed' });
    // Asks made now, while ann maintains the project, stay open when another is appointed, and end only for their own person.
    await s.projects.askToMaintain(p.id, cy.id, T0 + 4);
    await s.projects.askToMaintain(p.id, dot.id, T0 + 4);
    expect((await s.projects.openAsks(p.id)).map((a) => [a.personName, a.madeWhenNoMaintainer])).toEqual([['cy', false], ['dot', false]]);
    await s.projects.appoint(p.id, dot.id, T0 + 5, BY);
    expect((await s.projects.openAsks(p.id)).map((a) => a.personName)).toEqual(['cy']);
    expect(await s.projects.askOf(p.id, dot.id)).toMatchObject({ howEnded: 'appointed' });
    // An appointment that changes nothing ends nothing, and the call the appointment makes can be made on its own: it answers the asks it ended, and none the second time.
    await s.projects.appoint(p.id, dot.id, T0 + 6, BY);
    expect((await s.projects.openAsks(p.id)).map((a) => a.personName)).toEqual(['cy']);
    expect((await s.projects.endAsksOnAppointment(p.id, cy.id, T0 + 7)).map((a) => [a.personName, a.howEnded, a.endedAt])).toEqual([['cy', 'appointed', T0 + 7]]);
    expect(await s.projects.endAsksOnAppointment(p.id, cy.id, T0 + 8)).toEqual([]);
    // A person who is appointed with no ask of their own ends none of theirs, and a project that has none changes no other project's.
    const q = await s.projects.create('other', T0);
    await s.projects.assignGroup(q.id, crew.id, T0, BY);
    await s.projects.askToMaintain(q.id, bob.id, T0 + 9);
    await s.projects.appoint(p.id, bob.id, T0 + 10, BY);
    expect((await s.projects.openAsks(q.id)).map((a) => a.personName)).toEqual(['bob']);
    await refused(s.projects.endAsksOnAppointment(9999, bob.id, T0 + 11), 'not-found');
  });

  onEachAdapter(o, 'an ask ends withdrawn at the moment its person leaves the project, by every way out, in the same step as the leave, and a person who comes back finds none open (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const other = await s.people.createGroup('other', T0);
    const third = await s.people.createGroup('third', T0);
    const ann = await person(s, 'ann', [crew.id]);
    const bob = await person(s, 'bob', [crew.id]);
    const cy = await person(s, 'cy', [other.id]);
    const dot = await person(s, 'dot', [third.id]);
    const eve = await person(s, 'eve', [crew.id]);
    const fay = await person(s, 'fay', [crew.id, third.id]);
    for (const g of [crew, other, third]) await s.projects.assignGroup(p.id, g.id, T0, BY);
    for (const who of [ann, bob, cy, dot, eve, fay]) await s.projects.askToMaintain(p.id, who.id, T0 + 1);
    const ended = async (who: { id: number }) => (await s.projects.askOf(p.id, who.id))!;
    // Out of the group: at once, with the time of the leave.
    await s.people.removeFromGroup(ann.id, crew.id, T0 + 2);
    expect(await ended(ann)).toMatchObject({ endedAt: T0 + 2, howEnded: 'withdrawn' });
    // A token that is revoked is no member.
    await s.people.revoke(bob.id, T0 + 3);
    expect(await ended(bob)).toMatchObject({ endedAt: T0 + 3, howEnded: 'withdrawn' });
    // A group that is deleted (archived) takes its members out of the project, and one who is in another group of it stays.
    await s.people.deleteGroup(third.id, T0 + 4);
    expect(await ended(dot)).toMatchObject({ endedAt: T0 + 4, howEnded: 'withdrawn' });
    expect(await ended(fay)).toMatchObject({ endedAt: null, howEnded: null });
    // The project taking a group away, and a group taken from every project.
    await s.projects.unassignGroup(p.id, other.id, T0 + 5, BY);
    expect(await ended(cy)).toMatchObject({ endedAt: T0 + 5, howEnded: 'withdrawn' });
    await s.projects.unassignGroupEverywhere(crew.id, T0 + 6, BY);
    expect(await ended(eve)).toMatchObject({ endedAt: T0 + 6, howEnded: 'withdrawn' });
    expect(await ended(fay)).toMatchObject({ endedAt: T0 + 6, howEnded: 'withdrawn' });
    expect(await s.projects.openAsks(p.id)).toEqual([]);
    // Back in, each finds nothing open and may ask again.
    await s.people.addToGroup(ann.id, crew.id, T0 + 7);
    await s.projects.assignGroup(p.id, crew.id, T0 + 7, BY);
    await s.people.unarchiveGroup(third.id, T0 + 7);
    await s.projects.assignGroup(p.id, other.id, T0 + 7, BY);
    for (const who of [ann, cy, eve, fay]) expect(await ended(who)).toMatchObject({ howEnded: 'withdrawn' });
    expect(await s.projects.openAsks(p.id)).toEqual([]);
    expect((await s.projects.askToMaintain(p.id, ann.id, T0 + 8)).endedAt).toBeNull();
    // A person who is in the project and not asked is unaffected, and a leave from a group the project does not use ends nothing.
    const solo = await s.people.createGroup('solo', T0);
    await s.people.addToGroup(eve.id, solo.id, T0 + 9);
    await s.projects.askToMaintain(p.id, eve.id, T0 + 9);
    await s.people.removeFromGroup(eve.id, solo.id, T0 + 10);
    expect((await ended(eve)).endedAt).toBeNull();
    // A project that is deleted takes its asks with it.
    const gone = await s.projects.create('gone', T0);
    await s.projects.assignGroup(gone.id, crew.id, T0, BY);
    await s.projects.askToMaintain(gone.id, ann.id, T0 + 11);
    await s.projects.delete(gone.id, T0 + 12, BY);
    expect(await s.projects.openAsks(gone.id)).toEqual([]);
    expect(await s.projects.askOf(gone.id, ann.id)).toBeUndefined();
  });

  onEachAdapter(o, 'a member who becomes an Admin is a maintainer without an appointment, and their open ask ends appointed (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const staff = await s.people.createGroup('staff', T0);
    const admins = (await s.people.administratorsGroupId())!;
    const ann = await person(s, 'ann', [crew.id]);
    const cy = await person(s, 'cy', [crew.id]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    await s.projects.askToMaintain(p.id, ann.id, T0 + 1);
    await s.projects.askToMaintain(p.id, cy.id, T0 + 1);
    // Ann joins the Administrators group: she is a maintainer, so her ask ends appointed, and cy's, made with no maintainer, is not ended by her (only an appointment does that).
    await s.people.addToGroup(ann.id, admins, T0 + 2);
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ endedAt: T0 + 2, howEnded: 'appointed' });
    expect(await s.projects.askOf(p.id, cy.id)).toMatchObject({ endedAt: null });
    // A member through one group who then joins Administrators, whatever other group they join first, does the same.
    const dee = await person(s, 'dee', [crew.id]);
    await s.projects.askToMaintain(p.id, dee.id, T0 + 3);
    await s.people.addToGroup(dee.id, staff.id, T0 + 3);
    await s.people.addToGroup(dee.id, admins, T0 + 4);
    expect(await s.projects.askOf(p.id, dee.id)).toMatchObject({ endedAt: T0 + 4, howEnded: 'appointed' });
    expect(await s.projects.openAsks(p.id)).toMatchObject([{ personName: 'cy' }]);
  });

  onEachAdapter(o, 'the history of a project\'s asks is every ask, open and ended, newest first and paged, with its people and no text; the latest ask of a person is the open one, then the one that ended last (#1404)', async (s) => {
    const p = await s.projects.create('shop', T0);
    const crew = await s.people.createGroup('crew', T0);
    const ann = await person(s, 'ann', [crew.id]);
    const bob = await person(s, 'bob', [crew.id]);
    const cy = await person(s, 'cy', [crew.id]);
    await s.projects.assignGroup(p.id, crew.id, T0, BY);
    const a1 = await s.projects.askToMaintain(p.id, ann.id, T0 + 1);
    await s.projects.withdrawAsk(p.id, ann.id, T0 + 2);
    // The same millisecond as the one it follows: the open ask is the latest, whatever the order they were made in.
    const a2 = await s.projects.askToMaintain(p.id, ann.id, T0 + 2);
    await s.projects.askToMaintain(p.id, bob.id, T0 + 3);
    await s.projects.askToMaintain(p.id, cy.id, T0 + 3);
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ id: a2.id, endedAt: null });
    // Bob is appointed to a project that had no maintainer when the others asked: his ask ends appointed, theirs other-appointed.
    await s.projects.appoint(p.id, bob.id, T0 + 4, BY);
    expect(await s.projects.askOf(p.id, ann.id)).toMatchObject({ id: a2.id, endedAt: T0 + 4, howEnded: 'other-appointed' });
    const history = await s.projects.askHistory(p.id);
    expect(history.total).toBe(4);
    expect(history.rows.map((a) => [a.personName, a.createdAt, a.endedAt, a.howEnded, a.madeWhenNoMaintainer])).toEqual([
      ['cy', T0 + 3, T0 + 4, 'other-appointed', true], ['bob', T0 + 3, T0 + 4, 'appointed', true], ['ann', T0 + 2, T0 + 4, 'other-appointed', true], ['ann', T0 + 1, T0 + 2, 'withdrawn', true],
    ]);
    expect(history.rows[3]!.id).toBe(a1.id);
    expect(Object.keys(history.rows[0]!).sort((x, y) => x.localeCompare(y))).toEqual(['createdAt', 'endedAt', 'howEnded', 'id', 'madeWhenNoMaintainer', 'personId', 'personName', 'projectId']);
    const second = await s.projects.askHistory(p.id, { page: 2, pageSize: 3 });
    expect([second.total, second.page, second.pageSize, second.rows.map((a) => a.id)]).toEqual([4, 2, 3, [a1.id]]);
    // A person who is deleted takes their asks with them, and a project that is not there is not found.
    await s.people.deleteMany([cy.id], T0 + 6);
    expect((await s.projects.askHistory(p.id)).rows.map((a) => a.personName)).toEqual(['bob', 'ann', 'ann']);
    expect((await s.projects.askHistory(p.id)).total).toBe(3);
    await refused(s.projects.askHistory(9999), 'not-found');
  });

}
