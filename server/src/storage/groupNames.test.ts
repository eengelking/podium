import { describe, expect, it } from 'vitest';
import { GROUP_NAME_FORMAT, checkGroupName, convertGroupName, groupIdForName, groupNameOf, isNewServer, planGroupRenames } from './groupNames.js';
import { PeopleError } from './rows.js';

describe('a group name (#1504)', () => {
  it('is folded to lowercase and checked as a public channel name is', () => {
    expect(checkGroupName('Front-End')).toEqual({ ok: true, name: 'front-end' });
    expect(checkGroupName('0')).toEqual({ ok: true, name: '0' });
    expect(checkGroupName('a'.repeat(40))).toEqual({ ok: true, name: 'a'.repeat(40) });
    for (const bad of ['', 'a'.repeat(41), '-a', 'a b', 'a_b', 'é', 'a\u202e', 42, null, undefined]) {
      expect(checkGroupName(bad), String(bad)).toEqual({ ok: false, code: 'invalid', message: GROUP_NAME_FORMAT });
    }
    expect(checkGroupName('General')).toEqual({ ok: false, code: 'invalid', message: `"general" is reserved. ${GROUP_NAME_FORMAT}` });
    expect(checkGroupName('GROUP')).toMatchObject({ ok: false, message: expect.stringContaining('"group" is reserved') });
  });

  it('throws a refusal whose message is the reason', () => {
    expect(groupNameOf('Ok')).toBe('ok');
    expect(() => groupNameOf('no way')).toThrow(PeopleError);
    expect(() => groupNameOf('no way')).toThrow(GROUP_NAME_FORMAT);
  });
});

describe('converting existing names (#1504)', () => {
  it('lowercases, turns spaces into hyphens, drops other characters, cuts to 40 and keeps no hyphen at either end', () => {
    expect(convertGroupName('Front End')).toBe('front-end');
    expect(convertGroupName('Q&A Team!')).toBe('qa-team');
    expect(convertGroupName('  Lead ')).toBe('lead');
    expect(convertGroupName('日本語')).toBe('');
    expect(convertGroupName('a'.repeat(60))).toBe('a'.repeat(40));
    // The cut falls on a hyphen, which then goes.
    expect(convertGroupName(`${'a'.repeat(39)} b`)).toBe('a'.repeat(39));
    expect(convertGroupName('-- x')).toBe('x');
  });

  it('names the built-in group first, keeps a name that already fits, and gives a clash a numeric suffix that stays within 40', () => {
    const g = (id: number, name: string, builtIn = false) => ({ id, name, builtIn });
    expect(planGroupRenames([g(1, 'Administrators', true), g(2, 'Red Team'), g(3, 'red-team'), g(4, 'Ops'), g(5, '日本'), g(6, 'general')], ['ops'])).toEqual([
      { id: 1, from: 'Administrators', to: 'administrators' },
      { id: 2, from: 'Red Team', to: 'red-team-2' },
      { id: 4, from: 'Ops', to: 'ops-2' },
      { id: 5, from: '日本', to: 'group-2' },
      { id: 6, from: 'general', to: 'general-2' },
    ]);
    const long = 'a'.repeat(40);
    const out = planGroupRenames([g(1, long), g(2, `${long}!`), g(3, `${long} x`)], []);
    expect(out).toEqual([{ id: 2, from: `${long}!`, to: `${'a'.repeat(38)}-2` }, { id: 3, from: `${long} x`, to: `${'a'.repeat(38)}-3` }]);
    expect(out.every((r) => r.to.length <= 40)).toBe(true);
    // The built-in group takes the next number when a public channel already has its name.
    expect(planGroupRenames([g(1, 'Administrators', true)], ['administrators'])).toEqual([{ id: 1, from: 'Administrators', to: 'administrators-2' }]);
    // A name that fits and is free is not renamed, and nothing is returned for it.
    expect(planGroupRenames([g(1, 'ok')], [])).toEqual([]);
  });

  it('knows a new server: no one and no group but the built-in one', () => {
    expect([isNewServer(1, 0), isNewServer(0, 0), isNewServer(2, 0), isNewServer(1, 1)]).toEqual([true, true, false, false]);
  });
});

describe('the group a daily row\'s kept name belongs to (#1505)', () => {
  const groups = [{ id: 1, nameLower: 'administrators' }, { id: 2, nameLower: 'front-end' }, { id: 3, nameLower: 'crew' }];
  const renames = [{ seq: 1, groupId: 2, oldName: 'Front End' }, { seq: 2, groupId: 9, oldName: 'Old Gone' }, { seq: 3, groupId: 3, oldName: 'Crew' }];

  it('is the group of that name without regard to case, else the group the channel format renamed from it, else 0', () => {
    expect(groupIdForName('Administrators', groups, renames)).toBe(1);
    expect(groupIdForName('  CREW ', groups, renames)).toBe(3);
    expect(groupIdForName('front  end', groups, renames)).toBe(2);
    // a rename of a group that is no longer there matches nothing, and neither does a name no group had
    expect(groupIdForName('Old Gone', groups, renames)).toBe(0);
    expect(groupIdForName('Nobody', groups, renames)).toBe(0);
    expect(groupIdForName('', groups, renames)).toBe(0);
    expect(groupIdForName('   ', groups, renames)).toBe(0);
  });

  it('takes the group that has the name now before the one that had it once, and the newest rename of a name', () => {
    expect(groupIdForName('crew', [{ id: 3, nameLower: 'crew' }, { id: 4, nameLower: 'x' }], [{ seq: 1, groupId: 4, oldName: 'crew' }])).toBe(3);
    expect(groupIdForName('Dev', [{ id: 4, nameLower: 'dev-1' }, { id: 5, nameLower: 'dev-2' }], [{ seq: 2, groupId: 5, oldName: 'dev' }, { seq: 1, groupId: 4, oldName: 'Dev' }])).toBe(5);
  });
});
