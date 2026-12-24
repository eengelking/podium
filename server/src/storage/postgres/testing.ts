// Test support for the PostgreSQL adapter (#822): a throwaway database on the server `PODIUM_TEST_PG` names, made for one test file and
// dropped after it. Without that variable the PostgreSQL tests are skipped, so `npm test` needs no server; CI sets it from a
// container (scripts/ci-in-containers.sh), and locally it is a Podman container (see development-commands). Never point it at a database you care about.
import pg from 'pg';
import { randomBytes } from 'node:crypto';

/** The admin URL of the test server, or undefined when PostgreSQL tests are not wanted. */
// Destructured, not `process.env.X`: podiumctl's settings test lists the variables the server reads, and this one is for tests only.
export const { PODIUM_TEST_PG: TEST_PG } = process.env;

export interface TestDatabase { url: string; name: string; drop(): Promise<void> }

/**
 * Creates `podium_test_<random>` on the test server and returns its URL. With `template` (the name of another test database nobody is
 * connected to) the new database is a copy of it, as PostgreSQL's `CREATE DATABASE ... TEMPLATE` makes one (#1620); without, it is empty.
 */
export async function createTestDatabase(template?: string): Promise<TestDatabase> {
  if (!TEST_PG) throw new Error('PODIUM_TEST_PG is not set');
  const name = `podium_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: TEST_PG });
  await admin.connect();
  try {
    await admin.query(template ? `CREATE DATABASE ${name} TEMPLATE ${template}` : `CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  const url = new URL(TEST_PG);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    name,
    drop: async () => {
      const a = new pg.Client({ connectionString: TEST_PG });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}
