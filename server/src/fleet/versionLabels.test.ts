// The words of a version in History (#1675): from the version and its parent, with the first, a merge and a restore as their own.
import { describe, expect, it } from 'vitest';
import { versionLabels } from './versionLabels.js';
import type { VersionRow } from '../storage/brainRows.js';

const v = (id: string, parentId: string | null, t: number, over: Partial<VersionRow['content']> = {}, extra: Partial<VersionRow> = {}): VersionRow => ({
  id, memoryId: 'm', parentId, parent2Id: null, authorKind: 'agent', authorId: '1', authorName: 'a', askedBy: null, approvedBy: null, t, hash: `${id}:${JSON.stringify(over)}`, references: [],
  content: { type: 'feedback', name: 'n', description: 'd', body: 'b', tags: [], resources: [], ...over }, ...extra,
});

describe('versionLabels', () => {
  it('names the first version, a merge, a change of title and type, a changed resource, and a text-only edit by who wrote it', () => {
    const labels = versionLabels([
      v('1', null, 1),
      v('2', '1', 2, { name: 'm', type: 'user' }),
      v('3', '2', 3, { name: 'm', type: 'user', resources: [{ id: 'r', name: 'x', description: 'd', content: 'c' }] }),
      v('4', '3', 4, { name: 'm', type: 'user', resources: [{ id: 'r', name: 'x', description: 'd', content: 'new' }] }),
      v('5', '4', 5, { name: 'm', type: 'user', resources: [{ id: 'r', name: 'x', description: 'd', content: 'new' }], body: 'edited' }, { authorKind: 'person' }),
      v('6', '5', 6, { body: 'x' }, { parent2Id: '2' }),
    ]);
    expect([...labels.values()]).toEqual(['First version', 'Title changed, type changed', 'Resource x added', 'Resource x changed', 'Edited in the console', 'Merged automatically']);
  });
});
