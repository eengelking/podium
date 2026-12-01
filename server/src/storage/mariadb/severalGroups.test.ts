// Several groups per person on MariaDB (#1390): step 38 moves `people.group_id` into `person_groups`. MariaDB's statements are not one
// transaction, so the step is stopped before each of them and run again. A person in two groups keeps both after a restart.
import { afterAll, describe, expect, it } from 'vitest';
import { MariaDbConn, parseTarget } from './conn.js';
import { openMariaDbStorage } from './index.js';
import { MAIN_MIGRATIONS, MAIN_STEPS, migrate } from './schema.js';
import { TEST_MARIADB, createTestDatabase, type TestDatabase } from './testing.js';

const target = (td: TestDatabase): string => td.url.replace(/^mariadb:\/\//, '');

describe.skipIf(!TEST_MARIADB)('mariadb: several groups per person', () => {
  const dbs: TestDatabase[] = [];
  afterAll(async () => {
    for (const td of dbs.splice(0)) await td.drop();
  });
  const fresh = async (): Promise<TestDatabase> => {
    const td = await createTestDatabase();
    dbs.push(td);
    return td;
  };
  const step = MAIN_STEPS.find((s) => s.version === 38)!;

  it.each(step.statements.map((_, i) => i))('finishes step 38 after it stopped before statement %i, with every membership kept once', async (index) => {
    const td = await fresh();
    const db = new MariaDbConn({ target: parseTarget(td.url), max: 2 });
    try {
      await migrate(db, MAIN_MIGRATIONS, MAIN_STEPS.filter((s) => s.version <= 37));
      await db.run('INSERT INTO "groups" (name, name_lower, created_at) VALUES (?, ?, 1)', ['Crew', 'crew']);
      const crew = (await db.get<{ id: number }>('SELECT id FROM "groups" WHERE name_lower = ?', ['crew']))!.id;
      for (const [name, group] of [['Ann', crew], ['Cy', null]] as const) {
        await db.run('INSERT INTO people (name, name_lower, key_id, token_hash, group_id, created_at) VALUES (?, ?, ?, ?, ?, 5)', [name, name.toLowerCase(), `key${name}`, '0'.repeat(64), group]);
      }
      await expect(migrate(db, MAIN_MIGRATIONS, MAIN_STEPS, (v, i) => {
        if (v === 38 && i === index) throw new Error('stopped');
      })).rejects.toThrow('stopped');
      await migrate(db, MAIN_MIGRATIONS, MAIN_STEPS);
      expect(await db.all('SELECT p.name AS name, pg.group_id AS g, pg.added_at AS t FROM person_groups pg JOIN people p ON p.id = pg.person_id ORDER BY p.id')).toEqual([{ name: 'Ann', g: crew, t: 5 }]);
      expect(await db.all("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'people' AND column_name = 'group_id'")).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('keeps a person in two groups after a restart', async () => {
    const td = await fresh();
    const first = await openMariaDbStorage(target(td), 0);
    const admins = (await first.people.administratorsGroupId())!;
    const crew = await first.people.createGroup('Crew', 3);
    const { person } = await first.people.createPerson('Ann', [admins, crew.id], 4);
    await first.close();
    const again = await openMariaDbStorage(target(td), 0);
    try {
      expect((await again.people.groupsOfPerson(person.id, {})).rows.map((g) => g.name)).toEqual(['Administrators', 'Crew']);
      expect(await again.people.isAdministrator(person.id)).toBe(true);
    } finally {
      await again.close();
    }
  });
});
