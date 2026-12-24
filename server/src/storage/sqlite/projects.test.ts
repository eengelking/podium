// The memory guard of the project store (#1396): a project that holds memories, Recently deleted included, cannot be deleted. The memory store is #1397's, so its count is injected here;
// the same store is built over the same queries the adapters use, and the contract cases cover everything else on every adapter.
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteStorage, type SqliteStorage } from './index.js';
import { sqliteProjectDb } from './projects.js';
import { projectStoreOver } from '../projectStore.js';
import { AsyncLock } from '../lock.js';

const open: SqliteStorage[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!.close();
});

describe('deleting a project that holds memories', () => {
  it('is refused with the count, leaves the project, its names and groups as they were, and works once the memories are gone', async () => {
    const storage = openSqliteStorage(':memory:', 0);
    open.push(storage);
    let memories = 3;
    const store = projectStoreOver(sqliteProjectDb(storage.sqliteHandle, new AsyncLock()), { memoryCount: async () => memories });
    const p = await store.create('shop', 1);
    const crew = await storage.people.createGroup('Crew');
    await store.assignGroup(p.id, crew.id, 2);
    await expect(store.delete(p.id, 3)).rejects.toMatchObject({ code: 'holds-memories', message: expect.stringContaining('3 memories, counting Recently deleted') });
    expect((await store.get(p.id))).toMatchObject({ names: ['shop'], groupCount: 1, memories: 3 });
    expect((await store.changes({})).rows.map((r) => r.kind)).toEqual(['group-assigned']);
    memories = 1;
    await expect(store.delete(p.id, 4)).rejects.toMatchObject({ message: expect.stringContaining('1 memory, counting') });
    memories = 0;
    expect((await store.delete(p.id, 5)).name).toBe('shop');
    expect(await store.get(p.id)).toBeUndefined();
  });
});
