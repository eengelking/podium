// A MariaDB contract database brought back for the next case (#1620): closing a storage the contract adapter opened empties what the case
// wrote and restores what the migration wrote, so the next open starts from the same state a new database would, ids included.
import { afterAll, describe, expect, it } from 'vitest';
import type { Storage } from '../types.js';
import { mariadbContractAdapter } from './contractAdapter.js';
import { openMariaDbStorage } from './index.js';
import { ACTIVITY_MIGRATIONS, MAIN_MIGRATIONS } from './schema.js';
import { TEST_MARIADB, createTestDatabase, readPristine, resetTo } from './testing.js';

const urlOf = (s: Storage): string => (s as unknown as { testDatabaseUrl: string }).testDatabaseUrl;

/** What a case could see of the state it starts from. */
async function state(s: Storage) {
  return {
    groups: (await s.people.listGroups({})).rows.map((g) => [g.id, g.name]),
    people: (await s.people.list({})).total,
    log: (await s.people.listLog({})).rows.length,
  };
}

describe.skipIf(!TEST_MARIADB)('a MariaDB contract database brought back for the next case (#1620)', () => {
  const adapter = mariadbContractAdapter();
  afterAll(() => adapter.dispose());

  it('hands the next open the same database, holding what a new one holds, with the ids starting where they did', async () => {
    const first = await adapter.open();
    const url = urlOf(first);
    const fresh = await state(first);
    const alpha = await first.people.createGroup('alpha', 1);
    const gone = await first.people.createGroup('gone', 2);
    await first.people.deleteGroup(gone.id, 3);
    await first.people.createPerson('ed', alpha.id, 4);
    await first.people.log('k', 'd', 's', 5);
    expect(await state(first)).not.toEqual(fresh);
    await first.close();

    const second = await adapter.open();
    try {
      expect(urlOf(second), 'the database is reused, not made again').toBe(url);
      expect(await state(second)).toEqual(fresh);
      // The AUTO_INCREMENT starts again too: the first group made gets the id it got in the new database.
      expect((await second.people.createGroup('alpha', 1)).id).toBe(alpha.id);
    } finally {
      await second.close();
    }
  });

  it('refuses to hand on a database that does not come back to the migrated state', async () => {
    const td = await createTestDatabase();
    try {
      await (await openMariaDbStorage(td.url.replace(/^mariadb:\/\//, ''), 0)).close();
      const pristine = await readPristine(td, [MAIN_MIGRATIONS, ACTIVITY_MIGRATIONS]);
      expect(pristine.print.filled.length, 'the migration writes some rows').toBeGreaterThan(0);
      await expect(resetTo(td, { ...pristine, print: { filled: [], next: [] } })).rejects.toThrow(/did not come back to its migrated state/);
    } finally {
      await td.drop();
    }
  });
});
