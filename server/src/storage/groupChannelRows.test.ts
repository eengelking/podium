// The candidate filter of `findCopy` (#1525): the `LIKE` pattern for a copy id, which every adapter runs with a backslash as the escape character.
import { describe, expect, it } from 'vitest';
import { copyLike, noticeSeverity, toGroupNotice, toldFor } from './groupChannelRows.js';

describe('copyLike', () => {
  it('escapes the `_` of an id, so it matches only itself and not any one character', () => {
    expect(copyLike('pm_1a2b')).toBe('%"copyId":"pm\\_1a2b"%');
    expect(copyLike('a_b_c')).toBe('%"copyId":"a\\_b\\_c"%');
  });

  it('puts an id of letters, digits, dots, colons, at signs and hyphens in the pattern as it is', () => {
    expect(copyLike('dlv.1:a@b-c')).toBe('%"copyId":"dlv.1:a@b-c"%');
  });

  it.each(['pm%1', 'pm\\1', 'a"b', 'é', ''])('leaves an id with any other character (%j) out of the pattern, so it widens to every row with a copy', (id) => {
    expect(copyLike(id)).toBe('%"copyId":"%');
  });
});

describe('noticeSeverity (#1488)', () => {
  it('is info for a person added or restored, warning for anyone else removed or revoked and for an archive and an unarchive, and critical for the person removed', () => {
    expect(noticeSeverity('added', 'member')).toBe('info');
    expect(noticeSeverity('restored', 'member')).toBe('info');
    expect(noticeSeverity('removed', 'member')).toBe('warning');
    expect(noticeSeverity('revoked', 'member')).toBe('warning');
    expect(noticeSeverity('archived', 'admin')).toBe('warning');
    expect(noticeSeverity('unarchived', 'member')).toBe('warning');
    expect(noticeSeverity('removed', 'removed')).toBe('critical');
    expect(noticeSeverity('revoked', 'removed')).toBe('critical');
  });
});

describe('toldFor (#1488)', () => {
  const base = { subject: 3, by: 9, gone: false, members: [1, 2, 3, 9], admins: [9, 2, 7] };
  it('tells every current member but the one who acted, in person id order', () => {
    expect(toldFor({ ...base, action: 'added' })).toEqual([{ personId: 1, kind: 'member' }, { personId: 2, kind: 'member' }, { personId: 3, kind: 'member' }]);
  });
  it('tells the person removed or revoked as removed, even when they are no longer a member, and never the one who acted on themselves', () => {
    expect(toldFor({ ...base, action: 'removed', members: [1, 2, 9] })).toEqual([{ personId: 1, kind: 'member' }, { personId: 2, kind: 'member' }, { personId: 3, kind: 'removed' }]);
    expect(toldFor({ ...base, action: 'revoked', members: [1], by: 3 })).toEqual([{ personId: 1, kind: 'member' }]);
    expect(toldFor({ ...base, action: 'revoked', members: [1], by: null })).toEqual([{ personId: 1, kind: 'member' }, { personId: 3, kind: 'removed' }]);
  });
  it('tells a deleted person nothing and does not count them', () => {
    expect(toldFor({ ...base, action: 'removed', gone: true })).toEqual([{ personId: 1, kind: 'member' }, { personId: 2, kind: 'member' }]);
  });
  it('tells every member and, as admin, every Admin who is not a member of an archive and an unarchive, but not the one who acted', () => {
    const x = { subject: null, by: 9, gone: false, members: [1, 2], admins: [9, 2, 7] };
    expect(toldFor({ ...x, action: 'archived' })).toEqual([{ personId: 1, kind: 'member' }, { personId: 2, kind: 'member' }, { personId: 7, kind: 'admin' }]);
    expect(toldFor({ ...x, action: 'unarchived', by: null })).toEqual([{ personId: 1, kind: 'member' }, { personId: 2, kind: 'member' }, { personId: 7, kind: 'admin' }, { personId: 9, kind: 'admin' }]);
  });
});

describe('toGroupNotice (#1488)', () => {
  it('reads a row as numbers, with no person for 0 and the severity worked out from the action and the kind', () => {
    const row = { change_id: '5', group_id: '2', group_name: 'crew', action: 'archived', person_id: '0', person_name: null, by_id: null, by_name: 'Podium', t: '10', kind: 'admin' } as never;
    expect(toGroupNotice(row)).toEqual({ changeId: 5, groupId: 2, groupName: 'crew', action: 'archived', personId: null, personName: null, byId: null, byName: 'Podium', t: 10, kind: 'admin', severity: 'warning', hasChannel: false });
    const person = { change_id: 6, group_id: 2, group_name: 'crew', action: 'removed', person_id: 4, person_name: 'cy', by_id: 1, by_name: 'Root', t: 11, kind: 'removed' } as never;
    expect(toGroupNotice(person)).toMatchObject({ personId: 4, personName: 'cy', byId: 1, severity: 'critical' });
  });
});
