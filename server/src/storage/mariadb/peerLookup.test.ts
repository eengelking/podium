import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MariaDbConn, parseTarget } from './conn.js';
import { MAIN_MIGRATIONS, MAIN_STEPS, migrate } from './schema.js';
import { mariaPeerLookup } from './peerLookup.js';
import { TEST_MARIADB, createTestDatabase, type TestDatabase } from './testing.js';
import { ADMIN_SECRET } from '../rows.js';

const MIN = 60_000;
const START = 1_000_000_000_000;

/** The `people.id` of the two owners these rows belong to (#1284): a person's reporters are found by it, never by the name. */
const DANA = 7;
const ALEX = 8;

describe.skipIf(!TEST_MARIADB)('mariadb peer lookup', () => {
  let td: TestDatabase;
  let db: MariaDbConn;
  beforeAll(async () => {
    td = await createTestDatabase();
    db = new MariaDbConn({ target: parseTarget(td.url), max: 4 });
    await migrate(db, MAIN_MIGRATIONS, MAIN_STEPS);
    const put = (key: string, over: { kind?: string; name?: string | null; owner?: string; credential?: string; at?: number; os?: string | null; peers?: number | null } = {}) =>
      db.run(
        `INSERT INTO reporters (key, kind, machine_id, machine_name, owner, owner_id, credential, reporter_version, first_seen_at, last_seen_at, os, peers)
         VALUES (?, ?, ?, ?, ?, ?, ?, '0.13.0', ?, ?, ?, ?)`,
        [key, over.kind ?? 'mod', key, over.name === undefined ? key : over.name, over.owner ?? 'Dana', (over.owner ?? 'Dana').toLowerCase() === 'alex' ? ALEX : DANA, over.credential ?? 'pdm_x', over.at ?? START, over.at ?? START, over.os ?? null, over.peers ?? null],
      );
    await put('studio', { name: 'studio-m2', at: START + MIN, os: 'macOS 27.0.1', peers: 1 });
    await put('bare', { name: null, credential: ADMIN_SECRET, owner: 'dana', at: START + MIN });
    await put('ci', { name: 'ci', at: START + 90 * MIN });
    await put('old', { name: 'old', at: START - MIN });
    await put('hooks', { kind: 'hooks', at: START + 90 * MIN });
    await put('other', { owner: 'Alex' });
  });
  afterAll(async () => {
    await db.close();
    await td.drop();
  });

  it('looks reporters up by key and by owner whatever the case, mod reporters only', async () => {
    const look = mariaPeerLookup(db, START);
    expect(look.startedAt).toBe(START);
    expect(await look.get('studio')).toEqual({ key: 'studio', machine: 'studio-m2', owner: 'Dana', ownerId: DANA, adminSecret: false, credentialKind: null, os: 'macOS 27.0.1', peers: true, version: '0.13.0', build: null, nightly: null, reporterName: 'podium-reporter-claudecode' });
    expect(await look.get('bare')).toMatchObject({ machine: 'bare', adminSecret: true, peers: null });
    expect(await look.get('nope')).toBeNull();
    expect(await look.get('hooks')).toBeNull();
    expect((await look.ofOwner(DANA)).map((r) => r.key)).toEqual(['bare', 'ci', 'old', 'studio']);
  });

  it('gives one owner its reporters with the state and last report', async () => {
    const look = mariaPeerLookup(db, START);
    const mine = await look.ofOwnerSeen(DANA, START + 91 * MIN);
    expect(mine.map((r) => [r.machine, r.state, r.lastSeenAt])).toEqual([
      ['bare', 'silent', START + MIN],
      ['ci', 'reporting', START + 90 * MIN],
      ['old', 'restart', START - MIN],
      ['studio-m2', 'silent', START + MIN],
    ]);
    expect(mine[3]).toEqual({ ...(await look.get('studio')), state: 'silent', lastSeenAt: START + MIN, compat: 'ok' });
    expect(await look.ofOwnerSeen(null, START)).toEqual([]);
  });

  it('defaults the start time to now', () => {
    const before = Date.now();
    expect(mariaPeerLookup(db).startedAt).toBeGreaterThanOrEqual(before);
  });
});
