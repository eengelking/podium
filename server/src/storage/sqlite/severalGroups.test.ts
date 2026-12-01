// Several groups per person on SQLite (#1390): a person in two groups keeps both after a restart. The upgrade from
// `people.group_id` is a case in `../contractUpgrade.ts`.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openSqliteStorage } from './index.js';

describe('sqlite: several groups per person', () => {
  it('keeps a person in two groups after a restart', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'podium-groups-'));
    const file = path.join(dir, 'podium.sqlite');
    try {
      const first = openSqliteStorage(file, 0);
      const admins = (await first.people.administratorsGroupId())!;
      const crew = await first.people.createGroup('Crew', 3);
      const { person } = await first.people.createPerson('Ann', [admins, crew.id], 4);
      await first.close();
      const again = openSqliteStorage(file, 0);
      expect((await again.people.groupsOfPerson(person.id, {})).rows.map((g) => g.name)).toEqual(['Administrators', 'Crew']);
      expect(await again.people.isAdministrator(person.id)).toBe(true);
      await again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
