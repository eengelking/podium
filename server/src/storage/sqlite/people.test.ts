import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from './db.js';
import { PeopleStore } from './people.js';
import { tokenMatches } from '../../fleet/tokens.js';
import { PeopleError } from '../rows.js';

let store: PeopleStore;
beforeEach(() => {
  store = new PeopleStore(openDb(':memory:'));
});

const machinesOf = (id: number): string[] => store.machinesOfPerson(id, {}).rows.map((m) => m.name);

function code(fn: () => unknown): string | null {
  try {
    fn();
    return null;
  } catch (e) {
    return e instanceof PeopleError ? e.code : 'other';
  }
}

describe('people', () => {
  it('creates a person, returns the token once and keeps only its hash', () => {
    const { person, token } = store.createPerson('Dana');
    expect(person.name).toBe('Dana');
    expect(token).toMatch(/^pdm_/);
    const raw = JSON.stringify(store.db.prepare('SELECT * FROM people').all());
    expect(raw).not.toContain(token);
    // Not even its tail: only the hash is stored (#277).
    expect(raw).not.toContain(token.slice(-8));
    expect(Object.keys(store.db.prepare('SELECT * FROM people').get() as object)).not.toContain('token_last4');
    const found = store.findByKeyId(person.keyId)!;
    expect(tokenMatches(token, found.tokenHash)).toBe(true);
  });

  it('keeps names unique ignoring case, and rejects empty, long or control-character names', () => {
    store.createPerson('Dana');
    expect(code(() => store.createPerson('dana'))).toBe('duplicate');
    expect(code(() => store.createPerson('  '))).toBe('invalid');
    expect(code(() => store.createPerson('x'.repeat(49)))).toBe('invalid');
    expect(code(() => store.createPerson('bad\nname'))).toBe('invalid');
  });

  it('reserves the name Admin, which is the owner of reports made with the admin secret', () => {
    expect(code(() => store.createPerson('Admin'))).toBe('invalid');
    expect(code(() => store.createPerson(' aDMIN '))).toBe('invalid');
  });

  it('rotating replaces the token and the old one stops matching', () => {
    const a = store.createPerson('Dana');
    const r = store.rotate(a.person.id)!;
    expect(r.token).not.toBe(a.token);
    const found = store.findByKeyId(r.person.keyId)!;
    expect(tokenMatches(r.token, found.tokenHash)).toBe(true);
    expect(tokenMatches(a.token, found.tokenHash)).toBe(false);
    expect(store.findByKeyId(a.person.keyId)).toBeUndefined();
  });

  it('revoking marks the person revoked and a rotation brings them back', () => {
    const a = store.createPerson('Dana');
    store.revoke(a.person.id);
    expect(store.findByKeyId(a.person.keyId)!.revokedAt).not.toBeNull();
    const r = store.rotate(a.person.id)!;
    expect(store.findByKeyId(r.person.keyId)!.revokedAt).toBeNull();
  });

  it('pages on the server, searches by name, group and machine, and reports the total', () => {
    const g = store.createGroup('Backend');
    for (let i = 0; i < 125; i++) store.createPerson(`person-${String(i).padStart(3, '0')}`);
    const p = store.findByName('person-007')!;
    store.addToGroup(p.id, g.id);
    store.touch(store.findByName('person-042')!.id, 'laptop-x', 1000);
    const first = store.list({ page: 1, pageSize: 50, q: '' });
    expect(first.total).toBe(125);
    expect(first.rows).toHaveLength(50);
    expect(store.list({ page: 3, pageSize: 50, q: '' }).rows).toHaveLength(25);
    expect(store.list({ page: 1, pageSize: 500, q: '' }).rows).toHaveLength(100);
    expect(store.list({ page: 1, pageSize: 50, q: 'person-042' }).total).toBe(1);
    expect(store.list({ page: 1, pageSize: 50, q: 'backend' }).rows.map((r) => r.name)).toEqual(['person-007']);
    expect(store.list({ page: 1, pageSize: 50, q: 'laptop-x' }).rows.map((r) => r.name)).toEqual(['person-042']);
    expect(store.list({ page: 1, pageSize: 50, q: '%' }).total).toBe(0);
  });

  it('records the last report and the machines it came from', () => {
    const a = store.createPerson('Dana');
    store.touch(a.person.id, 'm1', 100);
    store.touch(a.person.id, 'm2', 200);
    store.touch(a.person.id, 'm1', 300);
    const row = store.list({ page: 1, pageSize: 50, q: '' }).rows[0]!;
    expect(row.lastReportAt).toBe(300);
    expect(row.machineCount).toBe(2);
    expect(machinesOf(a.person.id)).toEqual(['m1', 'm2']);
  });

  it('lists a machine that sends an id once, however many addresses it reports from (#379)', () => {
    const a = store.createPerson('Dana');
    for (let i = 0; i < 50; i++) store.touch(a.person.id, `10.88.0.${i}`, 1000 + i, { name: 'laptop', id: 'a1b2c3d4e5' });
    expect(machinesOf(a.person.id)).toEqual(['laptop (a1b2)']);
    expect(store.list({ page: 1, pageSize: 50, q: 'laptop' }).total).toBe(1);
  });

  it('keeps only the most recent addresses when a report has no machine id (#379)', () => {
    const a = store.createPerson('Dana');
    for (let i = 0; i < 50; i++) store.touch(a.person.id, `10.88.0.${i}`, 1000 + i);
    const machines = machinesOf(a.person.id);
    expect(machines).toHaveLength(10);
    expect(machines).toContain('10.88.0.49');
    expect(machines).not.toContain('10.88.0.0');
  });

  it('drops machines that have not reported for 30 days (#379)', () => {
    const a = store.createPerson('Dana');
    const day = 86_400_000;
    store.touch(a.person.id, 'old-box', 1000);
    store.touch(a.person.id, 'new-box', 1000 + 31 * day);
    expect(machinesOf(a.person.id)).toEqual(['new-box']);
  });
});

describe('groups', () => {
  it('creates unique groups of 1 to 24 characters and puts a person in several', () => {
    const g = store.createGroup('Frontend');
    expect(code(() => store.createGroup('frontend'))).toBe('duplicate');
    expect(code(() => store.createGroup(''))).toBe('invalid');
    expect(code(() => store.createGroup('x'.repeat(25)))).toBe('invalid');
    const a = store.createPerson('Dana');
    const other = store.createGroup('Backend');
    expect(store.addToGroup(a.person.id, g.id)).toMatchObject({ changed: true });
    expect(store.addToGroup(a.person.id, other.id)).toMatchObject({ changed: true });
    expect(store.addToGroup(a.person.id, g.id)).toMatchObject({ changed: false });
    expect(store.addToGroup(a.person.id, 999)).toBeNull();
    expect(store.membershipOf(a.person.id)).toMatchObject({ groupCount: 2, inAdministrators: false });
    expect(store.listGroups({ page: 1, pageSize: 50 }).rows.find((r) => r.name === 'Frontend')).toMatchObject({ memberCount: 1, builtIn: false });
  });

  it('deleting a group takes its people out of it and keeps them in their others', () => {
    const g = store.createGroup('Ops');
    const kept = store.createGroup('Web');
    const a = store.createPerson('Dana', [g.id, kept.id]);
    expect(store.deleteGroup(g.id)).toEqual([{ id: a.person.id, name: 'Dana' }]);
    expect(store.deleteGroup(g.id)).toBeNull();
    expect(store.membershipOf(a.person.id)).toMatchObject({ name: 'Dana', groupCount: 1, soleOtherGroup: 'Web' });
  });

  it('records a change of a group a nested transaction rolls back as not made', () => {
    const g = store.createGroup('Ops');
    store.db.exec('BEGIN');
    store.createPerson('Dana', g.id);
    store.db.exec('ROLLBACK');
    expect(store.membershipChanges({}).total).toBe(0);
  });
});

describe('settings and the admin log', () => {
  it('defaults admin-secret reporting to on and remembers the switch', () => {
    expect(store.adminReportingAllowed()).toBe(true);
    store.setAdminReporting(false);
    expect(store.adminReportingAllowed()).toBe(false);
  });

  it('logs entries newest first, paged, and keeps the source address', () => {
    for (let i = 0; i < 60; i++) store.log('unlock', `n${i}`, '10.0.0.1', i);
    const p1 = store.listLog({ page: 1, pageSize: 50 });
    expect(p1.total).toBe(60);
    expect(p1.rows).toHaveLength(50);
    expect(p1.rows[0]).toMatchObject({ detail: 'n59', source: '10.0.0.1' });
  });
});
