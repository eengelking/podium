// The notices of a group channel's membership lines (#1488, DECISIONS 88 rule 9): what a person is owed, the callouts of their reporter sessions (to the person only, never the model), and the
// acknowledgement, which is logged without any text. The store decides who is told; this holds the words and the callouts.
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { GroupNotices } from './groupNotices.js';

const NOW = 1_800_000_000_000;
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup() {
  const storage = openSqliteStorage(':memory:', NOW);
  closers.push(() => storage.close());
  let t = NOW;
  let changes = 0;
  const gn = new GroupNotices(storage, () => t, () => void changes++);
  const crew = await storage.people.createGroup('crew');
  const dana = (await storage.people.createPerson('Dana', [], NOW)).person;
  const ann = (await storage.people.createPerson('Ann', [crew.id], NOW)).person;
  const bob = (await storage.people.createPerson('Bob', [], NOW)).person;
  const cy = (await storage.people.createPerson('Cy', [], NOW)).person;
  const ADMIN = { name: 'Dana', id: dana.id };
  await storage.people.addToGroup(bob.id, crew.id, NOW + 1, ADMIN);
  await storage.people.addToGroup(cy.id, crew.id, NOW + 2, ADMIN);
  return { storage, gn, crew, dana, ann, bob, cy, ADMIN, advance: (ms: number) => void (t += ms), changes: () => changes };
}

describe('what a person is owed', () => {
  it('lists the notices with the group, who and when, by id, with the kind and severity the store gave, and the removed person as close-only', async () => {
    const w = await setup();
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 3, w.ADMIN);
    const ann = await w.gn.owedTo(w.ann.id);
    expect(ann.map((n) => [n.action, n.personName, n.kind, n.severity, n.byAdmin, n.closeOnly])).toEqual([
      ['added', 'Bob', 'member', 'info', true, false],
      ['added', 'Cy', 'member', 'info', true, false],
      ['removed', 'Cy', 'member', 'warning', true, false],
    ]);
    const cy = await w.gn.owedTo(w.cy.id);
    const gone = cy[cy.length - 1]!;
    expect([gone.kind, gone.severity, gone.closeOnly, gone.groupName, gone.byName]).toEqual(['removed', 'critical', true, 'crew', 'Dana']);
  });

  it('knows an Admin from a change the server made: the secret and a named Admin are one, "Podium" is not', async () => {
    const w = await setup();
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 3, { name: 'Admin', id: null });
    await w.storage.people.addToGroup(w.cy.id, w.crew.id, NOW + 4);
    const last = (await w.gn.owedTo(w.ann.id)).slice(-2);
    expect(last.map((n) => [n.action, n.byName, n.byAdmin])).toEqual([['removed', 'Admin', true], ['added', 'Podium', false]]);
  });
});

describe('the callouts of a person\'s reporter sessions', () => {
  it('say who did what, to every member when an Admin made the change, and not when the server did', async () => {
    const w = await setup();
    const texts = async (id: number) => (await w.gn.noticesFor(id)).map((n) => n.text);
    expect(await texts(w.ann.id)).toEqual(['Dana (an Admin) added Bob to the group crew.', 'Dana (an Admin) added Cy to the group crew.']);
    expect(await texts(w.dana.id)).toEqual([]);
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 3, { name: 'Admin', id: null });
    w.gn.changed();
    expect((await texts(w.ann.id)).pop()).toBe('Admin removed Cy from the group crew.');
    expect(await texts(w.cy.id)).toEqual(['Dana (an Admin) added Cy to the group crew.', 'Admin removed you from the group crew.']);
    // A change the server made is not an Admin's: the member is told in the console only, the removed person is told in both.
    await w.storage.people.addToGroup(w.cy.id, w.crew.id, NOW + 4);
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 5);
    w.gn.changed();
    expect((await texts(w.ann.id)).some((t) => t.includes('Podium'))).toBe(false);
    expect((await texts(w.cy.id)).pop()).toBe('Podium removed you from the group crew.');
  });

  it('word a revoke, a restore, an archive and an unarchive, and hold nothing but names', async () => {
    const w = await setup();
    await w.storage.people.revoke(w.cy.id, NOW + 3, w.ADMIN);
    await w.storage.people.restore(w.cy.id, NOW + 4, w.ADMIN);
    await w.storage.people.deleteGroup(w.crew.id, NOW + 5, w.ADMIN);
    await w.storage.people.unarchiveGroup(w.crew.id, NOW + 6, w.ADMIN);
    w.gn.changed();
    const ann = (await w.gn.noticesFor(w.ann.id)).map((n) => n.text);
    // Past three lines only the information lines fold (#1686): the revoke, the archive and the unarchive are warnings and all stay, and the last line counts the rest.
    expect(ann).toEqual([
      expect.stringContaining('revoked Cy’s access'),
      'Dana (an Admin) archived the group crew.',
      'Dana (an Admin) unarchived the group crew.',
      '3 more group notices are in the console.',
    ]);
    const cy = (await w.gn.owedTo(w.cy.id)).flatMap((n) => GroupNotices.callout(n)?.text ?? []);
    expect(cy.join('\n')).toContain('Dana (an Admin) revoked your Podium access, which removed you from the group crew.');
  });

  it('word the rest of the actions, and a person who is gone as someone', async () => {
    const w = await setup();
    const n = (action: string, personName: string | null, extra: Record<string, unknown> = {}) => ({ changeId: 1, groupId: 1, groupName: 'crew', action, personId: 2, personName, byId: 1, byName: 'Dana', t: NOW, kind: 'member', severity: 'info', ...extra });
    const line = (x: ReturnType<typeof n>) => GroupNotices.callout(x as never)!.text;
    expect(line(n('revoked', 'Bob'))).toBe('Dana (an Admin) revoked Bob’s access, which removed them from the group crew.');
    expect(line(n('restored', 'Bob'))).toBe('Dana (an Admin) restored Bob’s access, which put them back in the group crew.');
    expect(line(n('archived', null))).toBe('Dana (an Admin) archived the group crew.');
    expect(line(n('added', null))).toBe('Dana (an Admin) added someone to the group crew.');
    expect(line(n('removed', 'Bob', { kind: 'removed' }))).toBe('Dana (an Admin) removed you from the group crew.');
    expect(w.gn).toBeDefined();
  });

  it('keep a long name short', async () => {
    const w = await setup();
    const long = 'x'.repeat(100);
    const c = GroupNotices.callout({ changeId: 1, groupId: 1, groupName: long, action: 'archived', personId: null, personName: null, byId: 1, byName: long, t: NOW, kind: 'admin', severity: 'warning', hasChannel: true })!;
    expect(c.text.length).toBeLessThan(300);
    expect(c.text).toContain('…');
    expect(w.gn).toBeDefined();
  });

  it('reuse one look at the store for a few seconds, and read again after a change or when the time is over', async () => {
    const w = await setup();
    await w.gn.noticesFor(w.ann.id);
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 3, w.ADMIN);
    expect(await w.gn.noticesFor(w.ann.id)).toHaveLength(2);
    w.advance(20_000);
    expect(await w.gn.noticesFor(w.ann.id)).toHaveLength(3);
    w.gn.changed();
    expect(await w.gn.noticesFor(w.ann.id)).toHaveLength(3);
  });

  it('drop the oldest person from the cache when it is full', async () => {
    const w = await setup();
    const small = new GroupNotices(w.storage, () => NOW, () => {}, 1);
    await small.noticesFor(w.ann.id);
    await small.noticesFor(w.bob.id);
    await small.noticesFor(w.bob.id);
    expect(await small.noticesFor(w.ann.id)).toHaveLength(2);
  });
});

describe('acknowledging', () => {
  it('clears the notice, tells the consoles, logs one row with no text, and does it once', async () => {
    const w = await setup();
    const before = w.changes();
    const first = (await w.gn.owedTo(w.ann.id))[0]!;
    expect(await w.gn.acknowledge(first.changeId, { id: w.ann.id, name: 'Ann' }, 'a.b.c.d')).toBe(true);
    expect(w.changes()).toBe(before + 1);
    expect((await w.gn.owedTo(w.ann.id)).map((n) => n.changeId)).not.toContain(first.changeId);
    const log = (await w.storage.people.listLog({ pageSize: 20 })).rows.filter((r) => r.kind === 'group_notice_acknowledged');
    expect(log.map((r) => [r.detail, r.actor, r.source])).toEqual([['Ann acknowledged a group notice', 'Ann', 'a.b.c.d']]);
    expect(await w.gn.acknowledge(first.changeId, { id: w.ann.id, name: 'Ann' }, 'a.b.c.d')).toBe(false);
    expect(await w.gn.acknowledge(first.changeId, { id: w.dana.id, name: 'Dana' }, 'a.b.c.d')).toBe(false);
    expect(w.changes()).toBe(before + 1);
  });

  it('words the log row for the removed person as closing it', async () => {
    const w = await setup();
    await w.storage.people.removeFromGroup(w.cy.id, w.crew.id, NOW + 3, w.ADMIN);
    const gone = (await w.gn.owedTo(w.cy.id)).find((n) => n.closeOnly)!;
    expect(await w.gn.acknowledge(gone.changeId, { id: w.cy.id, name: 'Cy' }, 's')).toBe(true);
    const log = (await w.storage.people.listLog({ pageSize: 20 })).rows.filter((r) => r.kind === 'group_notice_acknowledged');
    expect(log.map((r) => r.detail)).toEqual(['Cy closed a group notice']);
  });
});
