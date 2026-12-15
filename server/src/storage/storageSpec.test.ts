import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { openSqliteStorage } from './sqlite/index.js';
import { REPORTING_MS, reportingMsOf } from './rows.js';
import { DEFAULT_STORAGE_KIND, dataDir, defaultDbFile, openStorage, registerStorageKind, storageSpec } from './index.js';

describe('which storage PODIUM_DB names', () => {
  it('is a SQLite file at <repo>/data/podium.sqlite when unset or empty', () => {
    expect(storageSpec({})).toEqual({ kind: 'sqlite', target: defaultDbFile(), label: defaultDbFile() });
    expect(storageSpec({ PODIUM_DB: '' }).target).toBe(defaultDbFile());
    expect(defaultDbFile().endsWith(path.join('data', 'podium.sqlite'))).toBe(true);
  });

  it('declares the default kind and its default target in the registry, the same <repo>/data/podium.sqlite as before', () => {
    const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
    expect(DEFAULT_STORAGE_KIND).toBe('sqlite');
    expect(defaultDbFile()).toBe(path.join(repo, 'data', 'podium.sqlite'));
  });

  it('accepts a registered kind with no default target when PODIUM_DB names its target', () => {
    const off = registerStorageKind('nodefault', { fileBased: false, load: async () => () => { throw new Error('not opened'); } });
    try {
      expect(storageSpec({ PODIUM_DB: 'nodefault://x' })).toEqual({ kind: 'nodefault', target: 'x', label: 'x' });
    } finally { off(); }
  });

  it('keeps a plain path and :memory: exactly as given', () => {
    expect(storageSpec({ PODIUM_DB: '/data/podium.sqlite' })).toMatchObject({ kind: 'sqlite', target: '/data/podium.sqlite' });
    expect(storageSpec({ PODIUM_DB: 'rel/dir/x.db' }).target).toBe('rel/dir/x.db');
    expect(storageSpec({ PODIUM_DB: ':memory:' })).toMatchObject({ kind: 'sqlite', target: ':memory:' });
  });

  it('strips the scheme from sqlite://, so paths derived from it match the plain form', () => {
    expect(storageSpec({ PODIUM_DB: 'sqlite:///data/podium.sqlite' })).toMatchObject({ kind: 'sqlite', target: '/data/podium.sqlite' });
    expect(storageSpec({ PODIUM_DB: 'sqlite://:memory:' }).target).toBe(':memory:');
  });

  it('refuses a kind nobody registered, naming the ones that exist', () => {
    expect(() => storageSpec({ PODIUM_DB: 'bogus://x' })).toThrow('PODIUM_DB: unknown storage kind "bogus" (known: sqlite, postgres, mariadb)');
    expect(() => openStorage({ PODIUM_DB: 'mysql://h/db' })).toThrow(/unknown storage kind "mysql"/);
  });

  it('opens a SQLite storage for :memory: and for sqlite://:memory:', async () => {
    for (const v of [':memory:', 'sqlite://:memory:']) {
      const s = await openStorage({ PODIUM_DB: v });
      expect(await s.tx(async () => 1)).toBe(1);
      await s.close();
    }
  });
});

describe('the PostgreSQL kind', () => {
  it('is picked by postgres:// and by its alias postgresql://, with the rest as the target', () => {
    expect(storageSpec({ PODIUM_DB: 'postgres://u:pw@db.example:5433/podium' })).toEqual({ kind: 'postgres', target: 'u:pw@db.example:5433/podium', label: 'db.example:5433/podium' });
    expect(storageSpec({ PODIUM_DB: 'postgresql://u@h/d' }).kind).toBe('postgres');
  });

  it('labels a target with the host, port and database only, never the user or the password', () => {
    for (const v of ['postgres://admin:s3cret@h:5432/podium', 'postgres://admin:s3cret@h:5432/podium?sslmode=require', 'postgres://admin:s3cret@h/podium']) {
      const { label } = storageSpec({ PODIUM_DB: v });
      expect(label).not.toContain('s3cret');
      expect(label).not.toContain('admin');
    }
    expect(storageSpec({ PODIUM_DB: 'postgres://admin:s3cret@h:5432/podium' }).label).toBe('h:5432/podium');
    expect(storageSpec({ PODIUM_DB: 'postgres://admin:s3cret@h/podium' }).label).toBe('h/podium');
  });

  it('labels a target that does not parse without echoing it', () => {
    expect(storageSpec({ PODIUM_DB: 'postgres://u:s3cret@' }).label).toBe('postgres://<unparseable>');
    expect(storageSpec({ PODIUM_DB: 'postgres://u:s3cret@ho st/db' }).label).toBe('postgres://<unparseable>');
  });

  it('has no default target and needs a data directory', () => {
    expect(() => dataDir({ PODIUM_DB: 'postgres://h/db' })).toThrow('PODIUM_DATA_DIR is required when PODIUM_DB is postgres://...');
  });

});

describe('the MariaDB kind (#823)', () => {
  it('is picked by mariadb://, with the rest as the target', () => {
    expect(storageSpec({ PODIUM_DB: 'mariadb://u:pw@db.example:3307/podium' })).toEqual({ kind: 'mariadb', target: 'u:pw@db.example:3307/podium', label: 'db.example:3307/podium' });
    expect(storageSpec({ PODIUM_DB: 'mariadb://root@h/d' })).toEqual({ kind: 'mariadb', target: 'root@h/d', label: 'h/d' });
  });

  it('labels a target with the host, port and database only, never the user or the password', () => {
    for (const v of ['mariadb://admin:s3cret@h:3306/podium', 'mariadb://admin:s3cret@h:3306/podium?ssl=true', 'mariadb://admin:s3cret@h/podium']) {
      const { label } = storageSpec({ PODIUM_DB: v });
      expect(label).not.toContain('s3cret');
      expect(label).not.toContain('admin');
    }
    expect(storageSpec({ PODIUM_DB: 'mariadb://admin:s3cret@h:3306/podium' }).label).toBe('h:3306/podium');
  });

  it('labels a target that does not parse without echoing it', () => {
    expect(storageSpec({ PODIUM_DB: 'mariadb://u:s3cret@ho st/db' }).label).toBe('mariadb://<unparseable>');
  });

  it('has no default target and needs a data directory', () => {
    expect(() => dataDir({ PODIUM_DB: 'mariadb://h/db' })).toThrow('PODIUM_DATA_DIR is required when PODIUM_DB is mariadb://...');
  });
});

describe('labels', () => {
  it('labels a SQLite target as it was given', () => {
    expect(storageSpec({ PODIUM_DB: '/data/podium.sqlite' }).label).toBe('/data/podium.sqlite');
    expect(storageSpec({ PODIUM_DB: ':memory:' }).label).toBe(':memory:');
  });
});

describe('the data directory', () => {
  it('is the folder of the SQLite file when PODIUM_DATA_DIR is not set, as before', () => {
    expect(dataDir({ PODIUM_DB: '/data/podium.sqlite' })).toBe('/data');
    expect(dataDir({ PODIUM_DB: 'sqlite:///repo/data/podium.sqlite' })).toBe('/repo/data');
    expect(dataDir({ PODIUM_DB: 'rel/dir/x.db' })).toBe('rel/dir');
    expect(dataDir({ PODIUM_DB: ':memory:' })).toBe('.');
    expect(dataDir({ PODIUM_DB: '', PODIUM_DATA_DIR: '' })).toBe(path.dirname(defaultDbFile()));
  });

  it('is PODIUM_DATA_DIR when set, whatever the database target is', () => {
    expect(dataDir({ PODIUM_DB: '/data/podium.sqlite', PODIUM_DATA_DIR: '/srv/podium' })).toBe('/srv/podium');
    expect(dataDir({ PODIUM_DATA_DIR: '/srv/podium' })).toBe('/srv/podium');
  });

  it('is required for a kind whose target is not a file', () => {
    const off = registerStorageKind('fakedb', { fileBased: false, load: async () => () => { throw new Error('not opened'); } });
    try {
      expect(() => dataDir({ PODIUM_DB: 'fakedb://h/db' })).toThrow('PODIUM_DATA_DIR is required when PODIUM_DB is fakedb://...');
      expect(dataDir({ PODIUM_DB: 'fakedb://h/db', PODIUM_DATA_DIR: '/srv/podium' })).toBe('/srv/podium');
    } finally { off(); }
  });
});

describe('loading an adapter only when its kind is chosen', () => {
  it('does not call a registered kind\'s loader for a database that names another kind', async () => {
    let loaded = 0;
    const off = registerStorageKind('lazydb', { fileBased: false, load: async () => { loaded++; return () => openSqliteStorage(':memory:'); } });
    try {
      expect(storageSpec({ PODIUM_DB: 'lazydb://h/db' }).kind).toBe('lazydb');
      await (await openStorage({ PODIUM_DB: ':memory:' })).close();
      expect(loaded).toBe(0);
      await (await openStorage({ PODIUM_DB: 'lazydb://h/db' })).close();
      expect(loaded).toBe(1);
    } finally { off(); }
  });

  it('hands the opener the store options it is given, and none when it is given none (#1623)', async () => {
    const got: unknown[] = [];
    const off = registerStorageKind('optsdb', { fileBased: false, load: async () => (target, options) => { got.push([target, options]); return openSqliteStorage(':memory:'); } });
    try {
      await (await openStorage({ PODIUM_DB: 'optsdb://h/db' }, { reportingMs: 20_000 })).close();
      await (await openStorage({ PODIUM_DB: 'optsdb://h/db' })).close();
      expect(got).toEqual([['h/db', { reportingMs: 20_000 }], ['h/db', {}]]);
    } finally { off(); }
  });

  it('keeps the 2-minute reporting threshold when none is given, and refuses one that is not a whole number of milliseconds of at least 1 (#1623)', () => {
    expect(reportingMsOf(undefined)).toBe(REPORTING_MS);
    expect(reportingMsOf(15_000)).toBe(15_000);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => reportingMsOf(bad), String(bad)).toThrow(/reporting threshold/);
      expect(() => openSqliteStorage(':memory:', 0, { reportingMs: bad }), String(bad)).toThrow(/reporting threshold/);
    }
  });

  it('fails an unknown kind before any loader runs, with the same message', () => {
    let loaded = 0;
    const off = registerStorageKind('lazydb', { fileBased: false, load: async () => { loaded++; return () => openSqliteStorage(':memory:'); } });
    try {
      expect(() => openStorage({ PODIUM_DB: 'bogus://x' })).toThrow('PODIUM_DB: unknown storage kind "bogus" (known: sqlite, postgres, mariadb, lazydb)');
      expect(loaded).toBe(0);
    } finally { off(); }
  });
});
