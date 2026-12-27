// Contract cases for what a person decides about the brain for their own reporters (#1395, SPEC 13.1 and 13.3): the mode of each reporter, off until set, and the permission for a reporter's
// agents to act as maintainer in one project, off until given. The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;

export function brainAccessCases(o: Openers): void {
  onEachAdapter(o, 'a reporter has the brain off until its person turns it on, and off resets the mode they chose (#1395, #1689)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    const none = { personId: null, mode: 'off', chosen: 'sync', on: false, access: 'read' };
    expect(await s.brainAccess.modeOf('laptop')).toEqual(none);
    expect(await s.brainAccess.modesOf(ed.id)).toEqual([]);
    await s.brainAccess.setMode(ed.id, 'laptop', 'sync', T0);
    await s.brainAccess.setMode(ed.id, 'desktop', 'memory', T0 + 1);
    await s.brainAccess.setMode(dana.id, 'dana-box', 'sync', T0 + 2);
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'sync', chosen: 'sync', on: true, access: 'read' });
    // By reporter key, and only the person's own.
    expect(await s.brainAccess.modesOf(ed.id)).toEqual([
      { reporterKey: 'desktop', mode: 'memory', chosen: 'memory', on: true, access: 'read', updatedAt: T0 + 1 },
      { reporterKey: 'laptop', mode: 'sync', chosen: 'sync', on: true, access: 'read', updatedAt: T0 },
    ]);
    // A second set changes the one row.
    await s.brainAccess.setMode(ed.id, 'laptop', 'memory', T0 + 3);
    expect((await s.brainAccess.modesOf(ed.id)).map((r) => [r.reporterKey, r.mode, r.updatedAt])).toEqual([['desktop', 'memory', T0 + 1], ['laptop', 'memory', T0 + 3]]);
    // Off turns the brain off and resets the chosen mode to sync (#1689), so turning it on again does not bring memory mode back.
    await s.brainAccess.setMode(ed.id, 'laptop', 'off', T0 + 4);
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'off', chosen: 'sync', on: false, access: 'read' });
    expect((await s.brainAccess.modesOf(ed.id)).map((r) => [r.reporterKey, r.mode, r.chosen, r.on])).toEqual([['desktop', 'memory', 'memory', true], ['laptop', 'off', 'sync', false]]);
    await s.brainAccess.setMode(ed.id, 'laptop', 'memory', T0 + 5);
    expect(await s.brainAccess.modeOf('laptop')).toMatchObject({ mode: 'memory', on: true });
    // Off for a reporter that never had a mode makes nothing, and a person never sees another's.
    await s.brainAccess.setMode(ed.id, 'never', 'off', T0 + 6);
    expect(await s.brainAccess.modeOf('never')).toEqual(none);
    expect((await s.brainAccess.modesOf(dana.id)).map((r) => r.reporterKey)).toEqual(['dana-box']);
    await expect(s.brainAccess.setMode(ed.id, 'laptop', 'everything' as never, T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.setMode(ed.id, '', 'sync', T0)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'what a reporter\'s agents may do is read until its person chooses, and the mode, whether it is on and the choice are each kept by the others (#1401)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    await s.brainAccess.setMode(ed.id, 'laptop', 'memory', T0);
    expect(await s.brainAccess.modeOf('laptop')).toMatchObject({ mode: 'memory', on: true, access: 'read' });
    await s.brainAccess.setAccess(ed.id, 'laptop', 'readwrite', T0 + 1);
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'memory', chosen: 'memory', on: true, access: 'readwrite' });
    // A new mode keeps the access, and turning the brain off and on again keeps it too.
    await s.brainAccess.setMode(ed.id, 'laptop', 'sync', T0 + 2);
    await s.brainAccess.setMode(ed.id, 'laptop', 'off', T0 + 3);
    expect(await s.brainAccess.modeOf('laptop')).toEqual({ personId: ed.id, mode: 'off', chosen: 'sync', on: false, access: 'readwrite' });
    await s.brainAccess.setMode(ed.id, 'laptop', 'sync', T0 + 4);
    expect(await s.brainAccess.modeOf('laptop')).toMatchObject({ mode: 'sync', on: true, access: 'readwrite' });
    // The access keeps the mode and the switch, and a reporter with no row gets one that is off.
    await s.brainAccess.setAccess(ed.id, 'laptop', 'read', T0 + 5);
    expect(await s.brainAccess.modeOf('laptop')).toMatchObject({ mode: 'sync', on: true, access: 'read' });
    await s.brainAccess.setAccess(dana.id, 'dana-box', 'readwrite', T0 + 6);
    expect(await s.brainAccess.modeOf('dana-box')).toEqual({ personId: dana.id, mode: 'off', chosen: 'sync', on: false, access: 'readwrite' });
    expect((await s.brainAccess.modesOf(ed.id)).map((r) => [r.reporterKey, r.access])).toEqual([['laptop', 'read']]);
    await expect(s.brainAccess.setAccess(ed.id, 'laptop', 'write' as never, T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.setAccess(ed.id, '', 'read', T0)).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'of two identical changes made at once, one reports a change (#1833)', async (s) => {
    const ed = await person(s, 'ed');
    const shop = await s.projects.create('shop', T0);
    const twice = async (call: () => Promise<boolean>) => (await Promise.all([call(), call()])).sort();
    expect(await twice(() => s.brainAccess.setAgentMayAct(ed.id, 'laptop', shop.id, true, T0))).toEqual([false, true]);
    expect(await twice(() => s.brainAccess.setAgentMayAct(ed.id, 'laptop', shop.id, false, T0))).toEqual([false, true]);
    expect(await twice(() => s.brainAccess.setStatus(ed.id, 'laptop', { line: 'brain live', copy: null, waiting: 1, outbox: [] }, T0))).toEqual([false, true]);
    expect(await twice(() => s.brainAccess.clearStatus('laptop'))).toEqual([false, true]);
  });

  onEachAdapter(o, 'a maintainer\'s permission for a reporter\'s agents is off until given, per reporter and project, and goes with the project (#1395)', async (s) => {
    const ed = await person(s, 'ed');
    const shop = await s.projects.create('shop', T0);
    const docs = await s.projects.create('docs', T0);
    expect(await s.brainAccess.agentMayAct('laptop', shop.id, ed.id)).toBe(false);
    expect(await s.brainAccess.setAgentMayAct(ed.id, 'laptop', shop.id, true, T0)).toBe(true);
    // Giving it again, or taking back what was never given, changes nothing but the time of the grant.
    expect(await s.brainAccess.setAgentMayAct(ed.id, 'laptop', shop.id, true, T0 + 1)).toBe(false);
    expect(await s.brainAccess.setAgentMayAct(ed.id, 'laptop', docs.id, false, T0 + 1)).toBe(false);
    await s.brainAccess.setAgentMayAct(ed.id, 'laptop', docs.id, true, T0 + 2);
    await s.brainAccess.setAgentMayAct(ed.id, 'desktop', shop.id, true, T0 + 3);
    // Per reporter and per project, and the person's who gave it.
    expect(await s.brainAccess.agentMayAct('laptop', shop.id, 999_999)).toBe(false);
    expect(await s.brainAccess.agentMayAct('laptop', shop.id, ed.id)).toBe(true);
    expect(await s.brainAccess.agentMayAct('desktop', docs.id, ed.id)).toBe(false);
    expect(await s.brainAccess.agentGrantsOf(ed.id)).toEqual([
      { reporterKey: 'desktop', projectId: shop.id, grantedAt: T0 + 3 },
      { reporterKey: 'laptop', projectId: shop.id, grantedAt: T0 + 1 },
      { reporterKey: 'laptop', projectId: docs.id, grantedAt: T0 + 2 },
    ]);
    expect(await s.brainAccess.setAgentMayAct(ed.id, 'laptop', shop.id, false, T0 + 4)).toBe(true);
    expect(await s.brainAccess.agentMayAct('laptop', shop.id, ed.id)).toBe(false);
    // A reporter that changed hands: the next owner's grant replaces the first owner's, on every adapter, and the first owner no longer has it.
    const dana = await person(s, 'dana');
    expect(await s.brainAccess.setAgentMayAct(dana.id, 'laptop', docs.id, true, T0 + 5)).toBe(true);
    expect(await s.brainAccess.agentMayAct('laptop', docs.id, ed.id)).toBe(false);
    expect(await s.brainAccess.agentMayAct('laptop', docs.id, dana.id)).toBe(true);
    expect(await s.brainAccess.agentGrantsOf(dana.id)).toEqual([{ reporterKey: 'laptop', projectId: docs.id, grantedAt: T0 + 5 }]);
    expect(await s.brainAccess.agentGrantsOf(ed.id)).toEqual([{ reporterKey: 'desktop', projectId: shop.id, grantedAt: T0 + 3 }]);
    // A project that is deleted takes the permission with it.
    await s.projects.delete(shop.id, T0 + 6);
    expect(await s.brainAccess.agentGrantsOf(ed.id)).toEqual([]);
  });

  onEachAdapter(o, 'what a reporter last said of its brain is kept for its person, written only when it differs (#1693)', async (s) => {
    const ed = await person(s, 'ed');
    const dana = await person(s, 'dana');
    expect(await s.brainAccess.statusesOf(ed.id)).toEqual([]);
    // A name as long as the parser lets through, in characters of more than one byte, and a full outbox: the text is kept whole.
    const long = 'é🙂'.repeat(100);
    const status = {
      line: 'brain live', copy: { at: T0, memories: 3 }, waiting: 101,
      outbox: Array.from({ length: 100 }, (_, i) => ({ name: `${long}${i}`, kind: (['create', 'save', 'request'] as const)[i % 3]!, at: T0 + i, ...(i % 3 === 2 ? { project: long } : {}) })),
    };
    expect(await s.brainAccess.setStatus(ed.id, 'laptop', status, T0)).toBe(true);
    // The same value again, its fields in another order, writes nothing and keeps the time.
    expect(await s.brainAccess.setStatus(ed.id, 'laptop', { outbox: status.outbox, waiting: 101, copy: { memories: 3, at: T0 }, line: 'brain live' }, T0 + 5)).toBe(false);
    expect(await s.brainAccess.statusesOf(ed.id)).toEqual([{ reporterKey: 'laptop', status, reportedAt: T0 }]);
    const none = { line: null, copy: null, waiting: 0, outbox: [] };
    expect(await s.brainAccess.setStatus(ed.id, 'laptop', none, T0 + 6)).toBe(true);
    expect(await s.brainAccess.setStatus(ed.id, 'desktop', none, T0 + 7)).toBe(true);
    // By reporter key, and only the person's own.
    expect(await s.brainAccess.statusesOf(ed.id)).toEqual([{ reporterKey: 'desktop', status: none, reportedAt: T0 + 7 }, { reporterKey: 'laptop', status: none, reportedAt: T0 + 6 }]);
    expect(await s.brainAccess.statusesOf(dana.id)).toEqual([]);
    // A reporter that changed hands is the new person's, even when it says the same thing.
    expect(await s.brainAccess.setStatus(dana.id, 'laptop', none, T0 + 8)).toBe(true);
    expect((await s.brainAccess.statusesOf(ed.id)).map((r) => r.reporterKey)).toEqual(['desktop']);
    expect((await s.brainAccess.statusesOf(dana.id)).map((r) => r.reporterKey)).toEqual(['laptop']);
    // A copy whose time alone moved is stored, and is nothing to tell a console about; anything else that moved is.
    const kept = { line: 'brain live', copy: { at: T0, memories: 2 }, waiting: 0, outbox: [] };
    expect(await s.brainAccess.setStatus(dana.id, 'desk', kept, T0)).toBe(true);
    const later = { ...kept, copy: { at: T0 + 60_000, memories: 2 } };
    expect(await s.brainAccess.setStatus(dana.id, 'desk', later, T0 + 9)).toBe(false);
    expect((await s.brainAccess.statusesOf(dana.id)).find((r) => r.reporterKey === 'desk')).toEqual({ reporterKey: 'desk', status: later, reportedAt: T0 + 9 });
    expect(await s.brainAccess.setStatus(dana.id, 'desk', { ...later, copy: { at: T0 + 60_000, memories: 3 } }, T0 + 9)).toBe(true);
    expect(await s.brainAccess.setStatus(dana.id, 'desk', { ...later, copy: null }, T0 + 9)).toBe(true);
    // A reporter whose brain is off keeps nothing: one row goes, and only that one.
    expect(await s.brainAccess.clearStatus('desk')).toBe(true);
    expect(await s.brainAccess.clearStatus('desk')).toBe(false);
    expect((await s.brainAccess.statusesOf(dana.id)).map((r) => r.reporterKey)).toEqual(['laptop']);
    // A person who is deleted takes what their reporters said with them.
    await s.people.deleteMany([ed.id], T0 + 9, { id: dana.id, name: 'dana' });
    expect(await s.brainAccess.statusesOf(ed.id)).toEqual([]);
    await expect(s.brainAccess.setStatus(dana.id, '', none, T0)).rejects.toBeInstanceOf(RangeError);
    await expect(s.brainAccess.setStatus(dana.id, 'laptop', none, 0.5)).rejects.toBeInstanceOf(RangeError);
  });
}
