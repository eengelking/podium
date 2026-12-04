// Contract cases for the record of replaced credentials (#1434, SPEC 13.13, DECISIONS 82): Rotate token, Issue new token and Reissue config each leave a row the person keeps in
// their history, the people told of it, and the first sign-in and the first reporter connection that used the new credential. The expected values are written out, so each runs on
// every adapter on its own (`onEachAdapter`). Nothing here removes a row: the store has no such method, and a person's history only ends with the person.
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const DAY = 86_400_000;

const person = async (s: Storage, name: string) => (await s.people.createPerson(name, [], T0)).person;

export function credentialHistoryCases(o: Openers): void {
  onEachAdapter(o, 'a replaced credential is recorded for its person with who did it, newest first, paged, and the old certificate is found by its fingerprint (#1434)', async (s) => {
    const sam = await person(s, 'sam');
    const dana = await person(s, 'dana');
    expect(await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).toEqual({ total: 0, page: 1, pageSize: 25, rows: [] });
    const a = await s.credentialHistory.record({ personId: sam.id, kind: 'token_issued', at: T0 + 1, byName: 'Dana', byId: dana.id, toldIds: [sam.id] });
    const b = await s.credentialHistory.record({ personId: sam.id, kind: 'token_rotated', at: T0 + 2, byName: 'Dana', byId: dana.id, toldIds: [sam.id] });
    const c = await s.credentialHistory.record({ personId: sam.id, kind: 'config_reissued', at: T0 + 2, byName: 'admin', byId: null, fingerprintReplaced: 'ab12', toldIds: [] });
    await s.credentialHistory.record({ personId: dana.id, kind: 'token_rotated', at: T0 + 3, byName: 'admin', byId: null, toldIds: [] });
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
    expect(c).toEqual({ id: c.id, personId: sam.id, kind: 'config_reissued', at: T0 + 2, byName: 'admin', byId: null, fingerprintReplaced: 'ab12', firstUsedAt: null, firstUsedDetail: null });
    const all = await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 });
    // Newest first; two at the same time come back the later insertion first, the database's own order, so it is the same on every database and every run.
    expect(all.rows.map((r) => r.id)).toEqual([c.id, b.id, a.id]);
    expect(all.total).toBe(3);
    // Only the person's own, a page at a time.
    const two = await s.credentialHistory.listFor(sam.id, { page: 2, pageSize: 2 });
    expect(two).toMatchObject({ total: 3, page: 2, pageSize: 2 });
    expect(two.rows.map((r) => r.id)).toEqual([a.id]);
    expect((await s.credentialHistory.listFor(dana.id, { page: 1, pageSize: 25 })).rows.map((r) => r.kind)).toEqual(['token_rotated']);
    expect(await s.credentialHistory.replacedCert('ab12')).toEqual(c);
    expect(await s.credentialHistory.replacedCert('nope')).toBeUndefined();
    await expect(s.credentialHistory.record({ personId: sam.id, kind: 'other' as never, at: T0, byName: 'x', byId: null, toldIds: [] })).rejects.toBeInstanceOf(RangeError);
  });

  onEachAdapter(o, 'the first console sign-in and the first reporter connection with the new credential are marked once, and a mark is never overwritten (#1434)', async (s) => {
    const sam = await person(s, 'sam');
    const ed = await person(s, 'ed');
    expect(await s.credentialHistory.pending(sam.id)).toEqual({ console: false, reporter: false });
    const token = await s.credentialHistory.record({ personId: sam.id, kind: 'token_rotated', at: T0 + 10, byName: 'Dana', byId: null, toldIds: [] });
    const config = await s.credentialHistory.record({ personId: sam.id, kind: 'config_reissued', at: T0 + 20, byName: 'Dana', byId: null, fingerprintReplaced: 'ab12', toldIds: [] });
    expect(await s.credentialHistory.pending(sam.id)).toEqual({ console: true, reporter: true });
    expect(await s.credentialHistory.pending(ed.id)).toEqual({ console: false, reporter: false });
    // A sign-in marks the token row and not the config row; another person's sign-in marks nothing of Sam's.
    expect(await s.credentialHistory.markFirstUse(ed.id, 'console', T0 + 30, null)).toBe(false);
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 30, null)).toBe(true);
    expect(await s.credentialHistory.pending(sam.id)).toEqual({ console: false, reporter: true });
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 40, null)).toBe(false);
    expect(await s.credentialHistory.markFirstUse(sam.id, 'reporter', T0 + 50, 'build-box')).toBe(true);
    expect(await s.credentialHistory.pending(sam.id)).toEqual({ console: false, reporter: false });
    const rows = (await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows;
    expect(rows.find((r) => r.id === token.id)).toMatchObject({ firstUsedAt: T0 + 30, firstUsedDetail: null });
    expect(rows.find((r) => r.id === config.id)).toMatchObject({ firstUsedAt: T0 + 50, firstUsedDetail: 'build-box' });
    // A newer replacement is marked on its own: the older one keeps its first use.
    await s.credentialHistory.record({ personId: sam.id, kind: 'token_issued', at: T0 + 60, byName: 'Dana', byId: null, toldIds: [] });
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 70, null)).toBe(true);
    expect((await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows.find((r) => r.id === token.id)?.firstUsedAt).toBe(T0 + 30);
  });

  onEachAdapter(o, 'a later sign-in does not mark a token that a newer replacement has already ended, which can never have been used (#1434)', async (s) => {
    const sam = await person(s, 'sam');
    const first = await s.credentialHistory.record({ personId: sam.id, kind: 'token_rotated', at: T0 + 1, byName: 'Dana', byId: null, toldIds: [] });
    const second = await s.credentialHistory.record({ personId: sam.id, kind: 'token_rotated', at: T0 + 2, byName: 'Dana', byId: null, toldIds: [] });
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 3, null)).toBe(true);
    // The next sign-in finds the newest already marked and marks nothing, so the earlier one stays unused.
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 4, null)).toBe(false);
    expect(await s.credentialHistory.pending(sam.id)).toEqual({ console: false, reporter: false });
    const rows = (await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows;
    expect(rows.find((r) => r.id === second.id)?.firstUsedAt).toBe(T0 + 3);
    expect(rows.find((r) => r.id === first.id)?.firstUsedAt).toBeNull();
  });

  onEachAdapter(o, 'two replacements at the same time come back the later insertion first, whatever order their ids are in (#1434)', async (s) => {
    const sam = await person(s, 'sam');
    const ed = await person(s, 'ed');
    // The ids are given, so the id order is the opposite of the insertion order: a tie that ended on the id would put the earlier insertion first.
    const first = await s.credentialHistory.record({ id: 'zzzz-first', personId: sam.id, kind: 'token_rotated', at: T0 + 5, byName: 'Dana', byId: null, toldIds: [ed.id] });
    const second = await s.credentialHistory.record({ id: 'aaaa-second', personId: sam.id, kind: 'token_issued', at: T0 + 5, byName: 'Dana', byId: null, toldIds: [ed.id] });
    expect((await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows.map((r) => r.id)).toEqual([second.id, first.id]);
    expect((await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 1 })).rows.map((r) => r.id)).toEqual([second.id]);
    expect((await s.credentialHistory.listFor(sam.id, { page: 2, pageSize: 1 })).rows.map((r) => r.id)).toEqual([first.id]);
    expect((await s.credentialHistory.toldTo(ed.id, T0, 10)).map((r) => r.id)).toEqual([second.id, first.id]);
    // The newest one is the one a first use is marked on.
    expect(await s.credentialHistory.markFirstUse(sam.id, 'console', T0 + 6, null)).toBe(true);
    const rows = (await s.credentialHistory.listFor(sam.id, { page: 1, pageSize: 25 })).rows;
    expect(rows.map((r) => [r.id, r.firstUsedAt])).toEqual([[second.id, T0 + 6], [first.id, null]]);
    // Two with one fingerprint: the later insertion is the one found.
    await s.credentialHistory.record({ id: 'zzzz-fp-first', personId: sam.id, kind: 'config_reissued', at: T0 + 9, byName: 'Dana', byId: null, fingerprintReplaced: 'dup', toldIds: [] });
    const later = await s.credentialHistory.record({ id: 'aaaa-fp-second', personId: sam.id, kind: 'config_reissued', at: T0 + 9, byName: 'Dana', byId: null, fingerprintReplaced: 'dup', toldIds: [] });
    expect((await s.credentialHistory.replacedCert('dup'))?.id).toBe(later.id);
  });

  onEachAdapter(o, 'the people told are the ones named, newest first and only within the window, with the name of the person it was done to (#1434)', async (s) => {
    const sam = await person(s, 'sam');
    const priya = await person(s, 'priya');
    const ed = await person(s, 'ed');
    const old = await s.credentialHistory.record({ personId: sam.id, kind: 'token_rotated', at: T0, byName: 'Dana', byId: null, toldIds: [sam.id, ed.id] });
    const one = await s.credentialHistory.record({ personId: sam.id, kind: 'config_reissued', at: T0 + 20 * DAY, byName: 'Dana', byId: null, toldIds: [sam.id, ed.id] });
    const two = await s.credentialHistory.record({ personId: priya.id, kind: 'token_issued', at: T0 + 21 * DAY, byName: 'Dana', byId: null, toldIds: [ed.id] });
    const since = T0 + 1;
    const edSees = await s.credentialHistory.toldTo(ed.id, since, 10);
    expect(edSees.map((r) => [r.id, r.personName])).toEqual([[two.id, 'priya'], [one.id, 'sam']]);
    expect((await s.credentialHistory.toldTo(sam.id, T0, 10)).map((r) => r.id)).toEqual([one.id, old.id]);
    expect((await s.credentialHistory.toldTo(sam.id, since, 10)).map((r) => r.id)).toEqual([one.id]);
    expect((await s.credentialHistory.toldTo(priya.id, T0, 10)).map((r) => r.id)).toEqual([]);
    expect(await s.credentialHistory.toldTo(ed.id, since, 1)).toHaveLength(1);
  });
}
