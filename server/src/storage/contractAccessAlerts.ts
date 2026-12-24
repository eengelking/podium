// Contract cases for the join, read and leave alert (#1433, SPEC 13.13, DECISIONS 83): a window opens when an Admin's act gives access, closes when it is given up, and closing it inside 24 hours with a read of the
// project's memories between raises an alert for the maintainers and the Admins, shown for 30 days with its record line kept for good. Every time is an argument, so the clock here is a number. The expected values are
// written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { ACCESS_ALERT_SHOWN_MS, ACCESS_ALERT_WITHIN_MS, type AccessGain, type AccessVia } from './accessAlertRows.js';
import type { NewLogEntry } from './brainRows.js';
import type { PersonRow } from './rows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const MIN = 60_000;

const person = async (s: Storage, name: string, groups: number[] = []): Promise<PersonRow> => (await s.people.createPerson(name, groups, T0)).person;
const read = (personId: number, projectId: number, t: number, over: Partial<NewLogEntry> = {}): NewLogEntry => ({
  t, act: 'open', memoryId: `m${t}`, ownerId: null, projectId, personId, agentId: null, agentName: null, sessionId: null, loaded: null, ...over,
});
const gain = (personId: number, projectId: number, by: { id: number; name: string }, over: Partial<AccessGain> = {}): AccessGain => ({ personId, projectId, via: 'self', groupId: null, groupName: null, by, ...over });

export function accessAlertCases(o: Openers): void {
  onEachAdapter(o, 'closing a window within 24 hours with a read between raises one alert, told to the maintainers, the Admins and nobody it is about, and its record line stays after the 30 days (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    const priya = await person(s, 'priya', [admins]);
    const ed = await person(s, 'ed');
    const sam = await person(s, 'sam');
    const crew = await s.people.createGroup('crew', T0);
    const shop = await s.projects.create('shop', T0);
    await s.projects.assignGroup(shop.id, crew.id, T0);
    await s.people.addToGroup(sam.id, crew.id, T0);
    await s.projects.appoint(shop.id, sam.id, T0);
    const BY = { id: dana.id, name: 'Dana' };
    const at = T0 + 1000;
    expect(await s.accessAlerts.gained([gain(dana.id, shop.id, BY, { via: 'group', groupId: crew.id, groupName: 'crew' })], at)).toBe(1);
    // A second gain while the window is open keeps the first time.
    expect(await s.accessAlerts.gained([gain(dana.id, shop.id, BY)], at + 5 * MIN)).toBe(0);
    await s.brain.appendLog([read(dana.id, shop.id, at + 2 * MIN), read(dana.id, shop.id, at + 3 * MIN, { memoryId: 'm-b' }), read(dana.id, shop.id, at + 4 * MIN, { act: 'search', memoryId: null, loaded: ['x', 'y'] }),
      // Not reads, not hers and not in this project.
      read(dana.id, shop.id, at + 4 * MIN, { act: 'flag' }), read(ed.id, shop.id, at + 4 * MIN), read(dana.id, shop.id + 1, at + 4 * MIN), read(dana.id, shop.id, at - 1)]);
    const left = at + 11 * MIN;
    const raised = await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], left);
    expect(raised).toHaveLength(1);
    expect(raised[0]).toEqual({
      id: raised[0]!.id, t: left, personId: dana.id, personName: 'dana', projectId: shop.id, projectName: 'shop', via: 'group', groupId: crew.id, groupName: 'crew', byId: dana.id, byName: 'Dana',
      gainedAt: at, reads: 3, memories: 2,
    });
    // The window is closed: nothing to close again.
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], left + 1)).toEqual([]);
    // Told: the appointed maintainer (as one) and the other Admin, and not the Admin it is about or the person who did it (the same here). Nobody else, because the project has a maintainer.
    expect((await s.accessAlerts.owedTo(sam.id, left)).map((a) => [a.id, a.kind])).toEqual([[raised[0]!.id, 'maintainer']]);
    expect((await s.accessAlerts.owedTo(priya.id, left)).map((a) => a.kind)).toEqual(['admin']);
    expect(await s.accessAlerts.owedTo(dana.id, left)).toEqual([]);
    expect(await s.accessAlerts.owedTo(ed.id, left)).toEqual([]);
    // It is shown for 30 days after it was raised, and then it has left; the record line stays.
    expect(await s.accessAlerts.owedTo(sam.id, left + ACCESS_ALERT_SHOWN_MS - 1)).toHaveLength(1);
    expect(await s.accessAlerts.owedTo(sam.id, left + ACCESS_ALERT_SHOWN_MS)).toEqual([]);
    expect(await s.accessAlerts.sweep(left + ACCESS_ALERT_SHOWN_MS + 1)).toEqual({ windows: 0, told: 2 });
    expect(await s.accessAlerts.owedTo(priya.id, left)).toEqual([]);
    expect(await s.accessAlerts.list(shop.id)).toEqual({ total: 1, page: 1, pageSize: expect.any(Number), rows: raised });
    expect(await s.accessAlerts.list(shop.id + 1)).toMatchObject({ total: 0, rows: [] });
    expect((await s.accessAlerts.list(null)).rows).toEqual(raised);
  });

  onEachAdapter(o, 'an appointed person who has lost every group of the project is not a maintainer, so is not told, and the members are told in their place (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    const crew = await s.people.createGroup('crew', T0);
    const jo = await person(s, 'jo', [crew.id]);
    const sam = await person(s, 'sam', [crew.id]);
    const ann = await person(s, 'ann', [crew.id]);
    const shop = await s.projects.create('shop', T0);
    await s.projects.assignGroup(shop.id, crew.id, T0);
    await s.projects.appoint(shop.id, sam.id, T0);
    // Sam is appointed and then leaves every group of the project: the appointment stays, the membership does not, and a maintainer is a member.
    await s.people.removeFromGroup(sam.id, crew.id, T0 + 1);
    await s.accessAlerts.gained([gain(jo.id, shop.id, { id: dana.id, name: 'Dana' })], T0 + 10);
    await s.brain.appendLog([read(jo.id, shop.id, T0 + 11)]);
    expect(await s.accessAlerts.lost([{ personId: jo.id, projectId: shop.id }], T0 + 20)).toHaveLength(1);
    expect(await s.accessAlerts.owedTo(sam.id, T0 + 20)).toEqual([]);
    expect((await s.accessAlerts.owedTo(ann.id, T0 + 20)).map((x) => x.kind)).toEqual(['member']);
  });

  onEachAdapter(o, 'a project with no maintainer tells its members and the other Admins, and the record is the same whoever it names (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    const priya = await person(s, 'priya', [admins]);
    const crew = await s.people.createGroup('crew', T0);
    const jo = await person(s, 'jo', [crew.id]);
    const lee = await person(s, 'lee', [crew.id]);
    await s.people.revoke(lee.id, T0 + 1);
    const shop = await s.projects.create('shop', T0);
    await s.projects.assignGroup(shop.id, crew.id, T0);
    // The person who read is a created person (jo, a member), put there by Dana.
    await s.accessAlerts.gained([gain(jo.id, shop.id, { id: dana.id, name: 'Dana' }, { via: 'create', groupId: crew.id, groupName: 'crew' })], T0 + 10);
    await s.brain.appendLog([read(jo.id, shop.id, T0 + 11)]);
    const [alert] = await s.accessAlerts.lost([{ personId: jo.id, projectId: shop.id }], T0 + 20);
    expect(alert).toMatchObject({ personId: jo.id, personName: 'jo', via: 'create', byId: dana.id, reads: 1, memories: 1 });
    // Nobody is a maintainer, so the members are told too, but not the person it is about, the Admin who did it, or a revoked person.
    expect((await s.accessAlerts.owedTo(priya.id, T0 + 20)).map((a) => a.kind)).toEqual(['admin']);
    expect(await s.accessAlerts.owedTo(jo.id, T0 + 20)).toEqual([]);
    expect(await s.accessAlerts.owedTo(lee.id, T0 + 20)).toEqual([]);
    expect(await s.accessAlerts.owedTo(dana.id, T0 + 20)).toEqual([]);
    // A member who is not an Admin is told when nobody is.
    const ann = await person(s, 'ann', [crew.id]);
    await s.accessAlerts.gained([gain(jo.id, shop.id, { id: dana.id, name: 'Dana' })], T0 + 30);
    await s.brain.appendLog([read(jo.id, shop.id, T0 + 31)]);
    await s.accessAlerts.lost([{ personId: jo.id, projectId: shop.id }], T0 + 40);
    expect((await s.accessAlerts.owedTo(ann.id, T0 + 40)).map((a) => a.kind)).toEqual(['member']);
    // An Admin who is a member of the project is a maintainer of it, so its other members are not told.
    await s.people.addToGroup(priya.id, crew.id, T0 + 41);
    await s.accessAlerts.gained([gain(jo.id, shop.id, { id: dana.id, name: 'Dana' })], T0 + 50);
    await s.brain.appendLog([read(jo.id, shop.id, T0 + 51)]);
    await s.accessAlerts.lost([{ personId: jo.id, projectId: shop.id }], T0 + 60);
    expect(await s.accessAlerts.owedTo(ann.id, T0 + 60)).toHaveLength(1);
    // Told as a maintainer of the project once she is a member of it, and as an Admin before (newest first).
    expect((await s.accessAlerts.owedTo(priya.id, T0 + 60)).map((a) => a.kind)).toEqual(['maintainer', 'admin', 'admin']);
  });

  onEachAdapter(o, 'no alert is raised after more than 24 hours, with no read between, or for a window nobody opened, and a closed window is gone (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    await person(s, 'priya', [admins]);
    const shop = await s.projects.create('shop', T0);
    const docs = await s.projects.create('docs', T0);
    const BY = { id: dana.id, name: 'Dana' };
    // No window: nothing to close.
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0)).toEqual([]);
    // Exactly 24 hours is inside; one millisecond more is not.
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY), gain(dana.id, docs.id, BY)], T0);
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 1), read(dana.id, docs.id, T0 + 1)]);
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + ACCESS_ALERT_WITHIN_MS)).toHaveLength(1);
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: docs.id }], T0 + ACCESS_ALERT_WITHIN_MS + 1)).toEqual([]);
    // Closed windows are gone, so a later close raises nothing and the reads do not count twice.
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: docs.id }], T0 + 5)).toEqual([]);
    // No read between: only reads inside the window count, and the window's own moments are inside.
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY)], T0 + 100);
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 99), read(dana.id, shop.id, T0 + 201)]);
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + 200)).toEqual([]);
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY)], T0 + 300);
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 300), read(dana.id, shop.id, T0 + 400, { act: 'session-load', memoryId: null, loaded: [] })]);
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + 400)).toMatchObject([{ reads: 2, memories: 1, gainedAt: T0 + 300, t: T0 + 400 }]);
    expect((await s.accessAlerts.list(null)).total).toBe(2);
    // A window older than 24 hours is swept, and one that is not is kept.
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY)], T0 + 1000);
    await s.accessAlerts.gained([gain(dana.id, docs.id, BY)], T0 + 1000 + 2 * MIN);
    expect(await s.accessAlerts.sweep(T0 + 1000 + ACCESS_ALERT_WITHIN_MS + MIN)).toEqual({ windows: 1, told: 0 });
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 1001), read(dana.id, docs.id, T0 + 1000 + 3 * MIN)]);
    expect((await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }, { personId: dana.id, projectId: docs.id }], T0 + 1000 + ACCESS_ALERT_WITHIN_MS + MIN)).map((a) => a.projectName)).toEqual(['docs']);
  });

  onEachAdapter(o, 'a window and who is told go with the person and the project, the alert and its record line stay, and bad input is refused (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    const priya = await person(s, 'priya', [admins]);
    const zed = await person(s, 'zed', [admins]);
    const shop = await s.projects.create('shop', T0);
    const BY = { id: dana.id, name: 'Dana' };
    const ZED = { id: zed.id, name: 'Zed' };
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY, { via: 'unarchive', groupName: 'g'.repeat(200) })], T0);
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 1)]);
    const [alert] = await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + 2);
    // A name is cut to what a notice can hold.
    expect(alert!.groupName).toBe('g'.repeat(80));
    expect(await s.accessAlerts.owedTo(priya.id, T0 + 2)).toHaveLength(1);
    // A deleted person is told nothing and has none owed; the alert about a deleted person stays as the record.
    await s.people.deleteMany([priya.id], T0 + 3, ZED);
    expect(await s.accessAlerts.owedTo(priya.id, T0 + 3)).toEqual([]);
    await s.accessAlerts.gained([gain(dana.id, shop.id, BY)], T0 + 10);
    await s.people.deleteMany([dana.id], T0 + 11, ZED);
    expect(await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + 12)).toEqual([]);
    expect((await s.accessAlerts.list(shop.id)).rows.map((r) => r.personName)).toEqual(['dana']);
    // The input is checked.
    const bad = (via: string): AccessGain => gain(1, 1, BY, { via: via as AccessVia });
    await expect(s.accessAlerts.gained([bad('teleport')], T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.gained([gain(0, 1, BY)], T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.gained([gain(1, 1.5, BY)], T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.gained([gain(1, 1, BY)], 1.5)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.lost([{ personId: 1, projectId: -1 }], T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.owedTo(1, Number.NaN)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.list(0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.accessAlerts.sweep(Number.NaN)).rejects.toBeInstanceOf(RangeError);
    // Deleting a project takes its open windows and who was told of its alerts with it, and keeps the alert.
    const docs = await s.projects.create('docs', T0);
    const ed = await person(s, 'ed', [admins]);
    await s.accessAlerts.gained([gain(ed.id, docs.id, { id: ed.id, name: 'Ed' })], T0 + 20);
    await s.projects.delete(docs.id, T0 + 21);
    expect(await s.accessAlerts.lost([{ personId: ed.id, projectId: docs.id }], T0 + 22)).toEqual([]);
  });
  onEachAdapter(o, 'a project\'s record for its maintainers is its access changes, its membership changes, the touches of its project memories and its alerts, newest first in pages, with no memory text, no personal memory and no search (#1433)', async (s) => {
    const admins = (await s.people.administratorsGroupId())!;
    const dana = await person(s, 'dana', [admins]);
    const ed = await person(s, 'ed');
    const crew = await s.people.createGroup('crew', T0);
    const shop = await s.projects.create('shop', T0);
    const docs = await s.projects.create('docs', T0);
    await s.projects.assignGroup(shop.id, crew.id, T0 + 1, { id: dana.id, name: 'Dana' });
    await s.projects.assignGroup(docs.id, crew.id, T0 + 1, { id: dana.id, name: 'Dana' });
    await s.people.addToGroup(ed.id, crew.id, T0 + 1);
    await s.projects.appoint(shop.id, ed.id, T0 + 2, { id: dana.id, name: 'Dana' });
    await s.brain.appendLog([
      read(ed.id, shop.id, T0 + 3, { memoryId: 'proj-a' }),
      read(ed.id, shop.id, T0 + 3, { act: 'change', memoryId: 'proj-a', agentId: '7', agentName: 'worker' }),
      // A personal memory kept in the project, a memory search, and a touch in another project are not in this record.
      read(ed.id, shop.id, T0 + 4, { memoryId: 'mine', ownerId: ed.id }),
      read(ed.id, shop.id, T0 + 5, { act: 'search', memoryId: null, loaded: ['proj-a'] }),
      read(ed.id, docs.id, T0 + 5, { memoryId: 'proj-b' }),
      read(ed.id, shop.id, T0 + 6, { act: 'session-load', memoryId: null, ownerId: ed.id, loaded: ['mine', 'proj-a'] }),
    ]);
    await s.accessAlerts.gained([gain(dana.id, shop.id, { id: dana.id, name: 'Dana' }, { via: 'group', groupId: crew.id, groupName: 'crew' })], T0 + 10);
    await s.brain.appendLog([read(dana.id, shop.id, T0 + 11, { memoryId: 'proj-a' })]);
    const [alert] = await s.accessAlerts.lost([{ personId: dana.id, projectId: shop.id }], T0 + 12);
    const lines = (await s.projects.record(shop.id, { pageSize: 100 })).rows.map((r) => (r.source === 'access' ? `access:${r.kind}:${r.personName ?? '-'}:${r.groupName ?? '-'}` : r.source === 'membership' ? `membership:${r.action}:${r.personName}:${r.groupName}` : r.source === 'memory' ? `memory:${r.act}:${r.memoryId ?? '-'}:${r.personName}:${r.agentName ?? '-'}` : `alert:${r.via}:${r.personName}:${r.reads}`));
    // Newest first; at one moment an access change, then a memory touch, then an alert, and the later insertion first.
    expect(lines).toEqual([
      'alert:group:dana:1', 'memory:open:proj-a:dana:-', 'memory:session-load:-:ed:-', 'memory:change:proj-a:ed:worker', 'memory:open:proj-a:ed:-', 'access:maintainer-appointed:ed:-', 'access:group-assigned:-:crew', 'membership:person-added:ed:crew',
    ]);
    const first = (await s.projects.record(shop.id, { pageSize: 100 })).rows;
    expect(first[0]).toEqual({ source: 'alert', seq: alert!.id, t: T0 + 12, via: 'group', groupId: crew.id, groupName: 'crew', personId: dana.id, personName: 'dana', byId: dana.id, byName: 'Dana', gainedAt: T0 + 10, reads: 1, memories: 1 });
    // Pages: the same lines in the same order, a page past the end is empty, and the total is every line.
    const page = async (n: number) => (await s.projects.record(shop.id, { page: n, pageSize: 3 })).rows.map((r) => `${r.source}:${r.seq}`);
    expect((await s.projects.record(shop.id, { page: 2, pageSize: 3 }))).toMatchObject({ total: 8, page: 2, pageSize: 3 });
    expect([...(await page(1)), ...(await page(2)), ...(await page(3))]).toEqual(first.map((r) => `${r.source}:${r.seq}`));
    expect(await page(4)).toEqual([]);
    // The other project has its own, and a project that is not there is refused.
    expect((await s.projects.record(docs.id)).rows.map((r) => r.source)).toEqual(['memory', 'access', 'membership']);
    await expect(s.projects.record(999_999)).rejects.toMatchObject({ code: 'not-found' });
  });
}
