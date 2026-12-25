// A mistyped PODIUM_DB must not print the password (#1450): three slashes, or an unencoded `/`, `?` or `#` in the password, move it out of
// the URL's user part and into the host, the database name or the query. Nothing here connects to a database.
import { describe, expect, it } from 'vitest';
import { databaseAtStart } from '../dbStart.js';
import { createLogger } from '../logging/logger.js';
import { storageSpec, storageTarget } from './index.js';
import { mariaLabel, parseTarget } from './mariadb/conn.js';

const SCHEMES = ['postgres', 'postgresql', 'mariadb'];
const kindOf = (scheme: string): string => (scheme === 'mariadb' ? 'mariadb' : 'postgres');

/** The rest of a URL whose database name holds an `@`: the password is in the name. */
const IN_NAME = [
  '/user:FAKEPW@host/db',
  'user:12/FAKEPW@host/db',
  'user:ab/FAKEPW@host/db',
  '//FAKEPW@host/db',
  '/user:FAKEPW%40host/db',
  'u@/user:FAKEPW@host/db',
];
/** The rest of a URL whose password was cut short by a `?` or a `#`: it is in no database name, and no label can be trusted. */
const CUT_SHORT = ['user:12?FAKEPW@host/db', 'user:12#FAKEPW@host/db'];

const failure = (run: () => unknown): string => {
  try {
    run();
  } catch (err) {
    return (err as Error).message;
  }
  return '';
};

describe.each(SCHEMES)('a mistyped %s URL', (scheme) => {
  const unreadable = `${kindOf(scheme)}://<unparseable>`;

  it.each([...IN_NAME, ...CUT_SHORT])('labels %s without any part of the password', (rest) => {
    expect(storageSpec({ PODIUM_DB: `${scheme}://${rest}` }).label).toBe(unreadable);
  });

  it.each(IN_NAME)('is refused for %s with a message that does not repeat it', (rest) => {
    const message = failure(() => storageTarget({ PODIUM_DB: `${scheme}://${rest}` }));
    expect(message).toMatch(new RegExp(`^PODIUM_DB: the ${kindOf(scheme)} URL has an @ in its database name`));
    for (const part of ['FAKEPW', 'user:12', 'user:ab', rest]) expect(message).not.toContain(part);
  });

  it.each(IN_NAME)('stops the start for %s and logs no password', async (rest) => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', format: 'json', write: (line) => lines.push(line) });
    const err = await databaseAtStart({ PODIUM_DB: `${scheme}://${rest}` }, logger, { limitMs: 0, tryMs: 200 }).then(() => null, (e: Error) => e);
    expect(err?.message).toContain('has an @ in its database name');
    expect(`${err?.message}${err?.stack}${lines.join('')}`).not.toContain('FAKEPW');
  });
});

describe('a URL that is still accepted', () => {
  it.each(['postgres', 'mariadb'])('keeps a %s password with an @ in it, and labels the host and database', (scheme) => {
    const t = storageTarget({ PODIUM_DB: `${scheme}://u:p@ss@h:1/d` });
    expect(t.label).toBe('h:1/d');
    expect(t.secrets).toEqual(['p@ss']);
  });

  it('keeps a query that holds an @, and shows no label for it since a cut password looks the same', () => {
    const t = storageTarget({ PODIUM_DB: 'postgres://h/d?user=u&password=p@ss' });
    expect(t.target).toBe('h/d?user=u&password=p@ss');
    expect(t.label).toBe('postgres://<unparseable>');
    expect(storageSpec({ PODIUM_DB: 'postgres://h/d?application_name=a%40b' }).label).toBe('h/d');
  });
});

describe("the MariaDB adapter's own words", () => {
  it.each(['mariadb:///user:FAKEPW@host/db', 'mariadb://user:12/FAKEPW@host/db'])('labels %s without the password', (url) => {
    expect(mariaLabel(url)).toBe('mariadb://<unparseable>');
  });

  it.each(['mariadb://user:12?FAKEPW@host/db', 'mariadb://user:12#FAKEPW@host/db', 'mariadb://user:12/ab?FAKEPW@host/db', 'mariadb://user:12/ab?FAKEPW&x=1@host/db'])(
    'refuses %s without repeating any of it',
    (url) => {
      const message = failure(() => parseTarget(url));
      expect(message).toMatch(/^PODIUM_DB: /);
      expect(message).not.toContain('FAKEPW');
      expect(message).not.toContain('user:12');
    },
  );

  it('still names a parameter it does not support', () => {
    expect(failure(() => parseTarget('mariadb://h/d?compress=1'))).toContain('parameter "compress"');
  });
});

// A database URL whose scheme is mistyped or left out is not a `kind://` URL, so it would be opened as a SQLite file named after it.
const NOT_A_URL = [
  'postgres:/user:FAKEPW@host/db',
  'postgresql:user:FAKEPW@host/db',
  'mariadb:/user:FAKEPW@host/db',
  'Postgres://user:FAKEPW@host/db',
  'MARIADB://user:FAKEPW@host/db',
  'Postgres://host/db?password=FAKEPW',
  'mysql:/user:FAKEPW@host/db',
  'user:FAKEPW@host/db',
  'user:FAKE/PW@host/db',
];

describe('a database URL with its scheme mistyped or left out', () => {
  it.each(NOT_A_URL)('labels %s without the password', (value) => {
    expect(storageSpec({ PODIUM_DB: value }).label).toBe('sqlite://<unparseable>');
  });

  it.each(NOT_A_URL)('stops the start for %s and logs no password', async (value) => {
    const lines: string[] = [];
    const logger = createLogger({ level: 'debug', format: 'json', write: (line) => lines.push(line) });
    const err = await databaseAtStart({ PODIUM_DB: value }, logger).then(() => null, (e: Error) => e);
    expect(err?.message).toMatch(/^PODIUM_DB: this looks like a database URL/);
    expect(`${err?.message}${err?.stack}${lines.join('')}`).not.toContain('FAKE');
  });

  it.each(['/srv/user@host:1/x.db', './x:y@z.db', 'data/a:b@c.db', 'me@home.db', 'a:b.db', ':memory:', './postgres:x.db', '/srv/postgres:x.db', 'sqlite://postgres:x.db'])(
    'still opens the SQLite file %s and labels it by its path',
    (value) => {
      const t = storageTarget({ PODIUM_DB: value });
      expect(t.kind).toBe('sqlite');
      expect(t.label).toBe(value.replace('sqlite://', ''));
    },
  );
});
