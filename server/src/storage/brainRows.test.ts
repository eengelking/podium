// The checks on what a memory may hold, apart from any database (#1397): the same resource id named twice in one save is refused as invalid, never left to a database's primary key.
import { describe, expect, it } from 'vitest';
import { byCodeUnit, checkedContent, limitsOf, type BrainContent } from './brainRows.js';

const current: BrainContent = {
  type: 'feedback', name: 'n', description: '', body: 'b', tags: [],
  resources: [{ id: 'r-1', name: 'one', description: '', content: 'c' }, { id: 'r-2', name: 'two', description: '', content: 'c' }],
};

describe('byCodeUnit', () => {
  it('orders text by code unit, whatever the locale (#1397)', () => {
    expect(['b', 'B', 'a', 'a-1', 'a'].sort(byCodeUnit)).toEqual(['B', 'a', 'a', 'a-1', 'b']);
    expect([byCodeUnit('a', 'b'), byCodeUnit('b', 'a'), byCodeUnit('a', 'a')]).toEqual([-1, 1, 0]);
  });
});

describe('checkedContent', () => {
  it('refuses one resource id named twice in a save, whatever the names (#1397)', () => {
    const twice = { ...current, resources: [{ id: 'r-1', name: 'a', description: '', content: 'c' }, { id: 'r-1', name: 'b', description: '', content: 'c' }] };
    expect(() => checkedContent(twice, limitsOf(), current)).toThrowError(expect.objectContaining({ code: 'invalid' }));
  });

  it('keeps each known resource named once, and gives a new one an id', () => {
    const out = checkedContent({ ...current, resources: [{ id: 'r-2', name: 'two', description: '', content: 'c' }, { name: 'three', description: '', content: 'c' }] }, limitsOf(), current);
    expect(out.resources.map((r) => r.name)).toEqual(['two', 'three']);
    expect(out.resources[0]!.id).toBe('r-2');
    expect(out.resources[1]!.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
