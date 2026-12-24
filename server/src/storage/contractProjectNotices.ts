// Contract cases for the notices of a project's requests, flags and asks to maintain that must outlast a restart (#1404, SPEC 13.13): many people are told in one call, a person is told of one thing once, a notice is owed for 30 days
// until its person acknowledges it, one thing's notices can be taken back, and a notice that names a memory goes when the memory is purged. A notice holds words and a memory's name, never its text. The expected values are written
// out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { PROJECT_NOTICE_SHOWN_MS, type BrainActor } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;
const refused = (p: Promise<unknown>, code: string) => expect(p).rejects.toMatchObject({ code });
const words = { kind: 'flag', severity: 'info' as const, head: 'Bo flagged a memory in alpha.', rest: 'Tabs rule. 1 of 3 flags. It is still visible.' };

export function projectNoticeCases(o: Openers): void {
  onEachAdapter(o, 'a notice is raised for each of its people in one call, once for a key and a person, and is owed to them alone, newest first, until acknowledged or 30 days old (#1404)', async (s) => {
    const alpha = await s.projects.create('alpha', T0);
    const [ann, bob, cy] = [await person(s, 'ann'), await person(s, 'bob'), await person(s, 'cy')] as [{ id: number }, { id: number }, { id: number }];
    const link = JSON.stringify({ label: 'Open the memory', page: 'memory', projectId: alpha.id });
    const made = await s.brain.raiseProjectNotice({ personIds: [bob.id, ann.id, ann.id], projectId: alpha.id, ...words, terminal: 'Bo flagged Tabs rule.', linkJson: link, key: 'flag:m1' }, T0 + 1);
    expect(made.map((m) => m.personId).sort((a, b) => a - b)).toEqual([ann.id, bob.id]);
    expect(made.every((m) => UUID.test(m.id))).toBe(true);
    // The same thing for the same person is not raised twice, and a new person is.
    const again = await s.brain.raiseProjectNotice({ personIds: [ann.id, cy.id], projectId: alpha.id, ...words, key: 'flag:m1' }, T0 + 2);
    expect(again.map((m) => m.personId)).toEqual([cy.id]);
    await s.brain.raiseProjectNotice({ personIds: [ann.id], projectId: alpha.id, kind: 'hidden', severity: 'warning', head: 'Tabs rule in alpha is hidden.', rest: '3 different people flagged it.' }, T0 + 3);
    await s.brain.raiseProjectNotice({ personIds: [ann.id], projectId: alpha.id, kind: 'hidden', severity: 'warning', head: 'Tabs rule in alpha is hidden.', rest: '3 different people flagged it.' }, T0 + 3);
    // With no key every call raises one. Owed: the person's own, newest first, with every field as given.
    const owed = await s.brain.projectNoticesOwed(ann.id, T0 + 4);
    expect(owed.map((n) => [n.kind, n.createdAt])).toEqual([['hidden', T0 + 3], ['hidden', T0 + 3], ['flag', T0 + 1]]);
    expect(owed[2]).toEqual({ id: made.find((m) => m.personId === ann.id)!.id, kind: 'flag', projectId: alpha.id, personId: ann.id, severity: 'info', head: words.head, rest: words.rest, terminal: 'Bo flagged Tabs rule.', linkJson: link, key: 'flag:m1', memoryId: null, createdAt: T0 + 1, acknowledgedAt: null });
    expect((await s.brain.projectNoticesOwed(cy.id, T0 + 4)).map((n) => n.createdAt)).toEqual([T0 + 2]);
    expect(await s.brain.projectNoticesOwed(9999, T0 + 4)).toEqual([]);
    // Thirty days after, it is no longer owed (the day before it still is); acknowledging closes it for its person only, once.
    expect((await s.brain.projectNoticesOwed(bob.id, T0 + 1 + PROJECT_NOTICE_SHOWN_MS - 1)).length).toBe(1);
    expect(await s.brain.projectNoticesOwed(bob.id, T0 + 1 + PROJECT_NOTICE_SHOWN_MS)).toEqual([]);
    const bobs = (await s.brain.projectNoticesOwed(bob.id, T0 + 4))[0]!;
    expect(await s.brain.acknowledgeProjectNotice(bobs.id, ann.id, T0 + 5)).toBe(false);
    expect(await s.brain.acknowledgeProjectNotice(bobs.id, bob.id, T0 + 5)).toBe(true);
    expect(await s.brain.acknowledgeProjectNotice(bobs.id, bob.id, T0 + 6)).toBe(false);
    expect(await s.brain.acknowledgeProjectNotice('nope', bob.id, T0 + 6)).toBe(false);
    expect(await s.brain.projectNoticesOwed(bob.id, T0 + 7)).toEqual([]);
    expect((await s.brain.projectNoticesOwed(ann.id, T0 + 7)).length).toBe(3);
    // An acknowledged notice still keeps its key from being raised again.
    expect(await s.brain.raiseProjectNotice({ personIds: [bob.id], projectId: alpha.id, ...words, key: 'flag:m1' }, T0 + 8)).toEqual([]);
  });

  onEachAdapter(o, 'the notices of one thing are taken back together while unacknowledged, and may then be raised again (#1404)', async (s) => {
    const alpha = await s.projects.create('alpha', T0);
    const [ann, bob] = [await person(s, 'ann'), await person(s, 'bob')] as [{ id: number }, { id: number }];
    const raise = (key: string | null, who: number[], now: number) => s.brain.raiseProjectNotice({ personIds: who, projectId: alpha.id, kind: 'ask-maintainer', severity: 'info', head: 'Cy asked to maintain alpha.', rest: 'An Admin appoints maintainers.', key }, now);
    await raise('ask:1', [ann.id, bob.id], T0 + 1);
    await raise('ask:2', [ann.id], T0 + 1);
    await raise(null, [ann.id], T0 + 1);
    const mine = (await s.brain.projectNoticesOwed(ann.id, T0 + 2)).find((n) => n.key === 'ask:1')!;
    await s.brain.acknowledgeProjectNotice(mine.id, ann.id, T0 + 2);
    // Ann read hers, so only the unacknowledged one (bob's) goes; the other key and the one with none are untouched.
    expect(await s.brain.takeBackProjectNotices('ask:1', T0 + 3)).toBe(1);
    expect(await s.brain.projectNoticesOwed(bob.id, T0 + 3)).toEqual([]);
    expect((await s.brain.projectNoticesOwed(ann.id, T0 + 3)).map((n) => n.key)).toEqual(expect.arrayContaining(['ask:2', null]));
    expect(await s.brain.takeBackProjectNotices('ask:1', T0 + 4)).toBe(0);
    expect(await s.brain.takeBackProjectNotices('nope', T0 + 4)).toBe(0);
    // Taken back, a thing's notice may be raised for the person again.
    expect((await raise('ask:1', [bob.id], T0 + 5)).length).toBe(1);
  });

  onEachAdapter(o, 'a notice more than 30 days old is swept, acknowledged or not, and a notice that names a memory goes when the memory is purged, by id and not by name (#1404)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const alpha = await s.projects.create('alpha', T0);
    const ann = await person(s, 'ann');
    const content = { type: 'project' as const, name: 'Tabs rule', description: 'd', body: 'secret body', tags: [], resources: [] };
    const pm = await s.brain.createMemory({ kind: 'project', projectId: alpha.id, content, author: ADMIN }, T0);
    const twin = await s.brain.createMemory({ kind: 'project', projectId: alpha.id, content, author: ADMIN }, T0);
    const raise = (memoryId: string | null, now: number, key: string | null = null) => s.brain.raiseProjectNotice({ personIds: [ann.id], projectId: alpha.id, ...words, memoryId, key }, now);
    const old = (await raise(null, T0 + 1))[0]!;
    await s.brain.acknowledgeProjectNotice(old.id, ann.id, T0 + 2);
    await raise(null, T0 + 3);
    await raise(pm.id, T0 + 4, 'flag:pm');
    await raise(twin.id, T0 + 4, 'flag:twin');
    expect(await s.brain.sweepProjectNotices(T0 + 1 + PROJECT_NOTICE_SHOWN_MS - 1)).toBe(0);
    expect(await s.brain.sweepProjectNotices(T0 + 3 + PROJECT_NOTICE_SHOWN_MS)).toBe(2);
    expect((await s.brain.projectNoticesOwed(ann.id, T0 + 5)).length).toBe(2);
    // A purge of the memory removes the notices that name it and no other; the notice holds the memory's name in its words, which is why.
    await s.brain.purgeExposedSecret(pm.id, ADMIN, T0 + 6);
    expect((await s.brain.projectNoticesOwed(ann.id, T0 + 7)).map((n) => n.key)).toEqual(['flag:twin']);
    expect(await adapter.countWhere(s, 'brain_project_notices', 'memory_id', pm.id)).toBe(0);
    // The sweep of the brain removes them too, and a purge by retention does the same as an Admin's.
    await raise(twin.id, T0 + 8, 'flag:twin2');
    await s.brain.trashMemory(twin.id, ADMIN, T0 + 9);
    await s.brain.sweepBrain(T0 + 9 + 31 * 86_400_000);
    expect(await adapter.countWhere(s, 'brain_project_notices', 'memory_id', twin.id)).toBe(0);
  });

  onEachAdapter(o, 'a notice is refused for a project or memory that is not there, with a kind, words and a key of bounded length, and goes with its project or person when they are deleted (#1404)', async (s) => {
    const alpha = await s.projects.create('alpha', T0);
    const beta = await s.projects.create('beta', T0);
    const ann = await person(s, 'ann');
    const gone = await person(s, 'gone');
    const ok = { personIds: [ann.id], projectId: alpha.id, ...words };
    await refused(s.brain.raiseProjectNotice({ ...ok, projectId: 9999 }, T0), 'not-found');
    await refused(s.brain.raiseProjectNotice({ ...ok, memoryId: 'nope' }, T0), 'not-found');
    for (const bad of [{ kind: '' }, { kind: 'k'.repeat(41) }, { severity: 'critical' as never }, { head: '' }, { head: 'h'.repeat(301) }, { rest: 'r'.repeat(1001) }, { terminal: 't'.repeat(1001) }, { key: 'k'.repeat(65) }, { key: '' }, { linkJson: 'l'.repeat(2001) }]) {
      await refused(s.brain.raiseProjectNotice({ ...ok, ...bad }, T0), 'invalid');
    }
    await refused(s.brain.raiseProjectNotice({ ...ok, personIds: [0] }, T0), 'invalid');
    expect(await s.brain.raiseProjectNotice({ ...ok, personIds: [] }, T0)).toEqual([]);
    // A person who is not there is told nothing, and the others are.
    expect((await s.brain.raiseProjectNotice({ ...ok, personIds: [ann.id, 424242] }, T0)).map((m) => m.personId)).toEqual([ann.id]);
    await s.brain.raiseProjectNotice({ ...ok, personIds: [gone.id] }, T0);
    await s.brain.raiseProjectNotice({ ...ok, projectId: beta.id }, T0 + 1);
    await s.people.deleteMany([gone.id], T0 + 2);
    expect(await s.brain.projectNoticesOwed(gone.id, T0 + 3)).toEqual([]);
    await s.projects.delete(beta.id, T0 + 3, { id: 1, name: 'Root' });
    expect((await s.brain.projectNoticesOwed(ann.id, T0 + 4)).map((n) => n.projectId)).toEqual([alpha.id]);
    // At most 100 are owed at once, the newest.
    for (let i = 0; i < 101; i++) await s.brain.raiseProjectNotice({ ...ok, head: `n${i}` }, T0 + 10 + i);
    const owed = await s.brain.projectNoticesOwed(ann.id, T0 + 200);
    expect([owed.length, owed[0]!.head, owed[99]!.head]).toEqual([100, 'n100', 'n1']);
  });
}
