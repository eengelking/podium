// Several groups per person on PostgreSQL (#1390): a person in two groups keeps both after a restart. The upgrade from
// `people.group_id` is a case in `../contractUpgrade.ts`.
import { describe, expect, it } from 'vitest';
import { openPostgresStorage } from './index.js';
import { TEST_PG, createTestDatabase } from './testing.js';

describe.skipIf(!TEST_PG)('postgres: several groups per person', () => {
  it('keeps a person in two groups after a restart', async () => {
    const td = await createTestDatabase();
    const target = td.url.replace(/^postgres:\/\//, '');
    try {
      const first = await openPostgresStorage(target, 0);
      const admins = (await first.people.administratorsGroupId())!;
      const crew = await first.people.createGroup('Crew', 3);
      const { person } = await first.people.createPerson('Ann', [admins, crew.id], 4);
      await first.close();
      const again = await openPostgresStorage(target, 0);
      try {
        expect((await again.people.groupsOfPerson(person.id, {})).rows.map((g) => g.name)).toEqual(['administrators', 'crew']);
        expect(await again.people.isAdministrator(person.id)).toBe(true);
      } finally {
        await again.close();
      }
    } finally {
      await td.drop();
    }
  });
});
