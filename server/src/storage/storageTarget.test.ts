// The database password from a file (#1624, SPEC 7.2): PODIUM_DB_PASSWORD_FILE names a file, its content with one trailing newline dropped is
// the password, and PODIUM_DB then holds none. Nothing here connects to a database: the target is only built and read back.
import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readPasswordFile, storageTarget } from './index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-pwfile-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fileWith = (content: string): string => {
  const file = path.join(dir, `pw-${n++}`);
  fs.writeFileSync(file, content, { mode: 0o600 });
  return file;
};
const env = (vars: Record<string, string | undefined>) => vars as NodeJS.ProcessEnv;
/** The password a postgres or mariadb target holds, as the drivers decode it. */
const passwordIn = (scheme: string, target: string): string => decodeURIComponent(new URL(`${scheme}://${target}`).password);

describe('reading the password file', () => {
  it('drops one trailing newline and trims nothing else', () => {
    expect(readPasswordFile(fileWith('s3cret\n'))).toBe('s3cret');
    expect(readPasswordFile(fileWith('s3cret'))).toBe('s3cret');
    expect(readPasswordFile(fileWith('s3cret\n\n'))).toBe('s3cret\n');
    expect(readPasswordFile(fileWith(' s3cret \t\n'))).toBe(' s3cret \t');
    expect(readPasswordFile(fileWith('s3cret\r\n'))).toBe('s3cret\r');
  });

  it('refuses an empty file, or one that holds only the newline, naming the file', () => {
    for (const content of ['', '\n']) {
      const file = fileWith(content);
      expect(() => readPasswordFile(file)).toThrow(`PODIUM_DB_PASSWORD_FILE: the file ${file} is empty; it must hold the database password`);
    }
  });

  it('refuses a file that is missing or cannot be read, naming the file and the reason', () => {
    const missing = path.join(dir, 'missing');
    expect(() => readPasswordFile(missing)).toThrow(`PODIUM_DB_PASSWORD_FILE: the file ${missing} cannot be read (ENOENT)`);
    expect(() => readPasswordFile(dir)).toThrow(`PODIUM_DB_PASSWORD_FILE: the file ${dir} cannot be read (EISDIR)`);
  });
});

describe('the target the server opens', () => {
  it('is PODIUM_DB as before when the file setting is not set, or is empty', () => {
    for (const file of [undefined, '']) {
      expect(storageTarget(env({ PODIUM_DB: 'postgres://u:pw@db:5432/podium', PODIUM_DB_PASSWORD_FILE: file }))).toEqual({ kind: 'postgres', target: 'u:pw@db:5432/podium', label: 'db:5432/podium', secrets: ['pw'] });
      expect(storageTarget(env({ PODIUM_DB: 'mariadb://u@db/podium', PODIUM_DB_PASSWORD_FILE: file }))).toEqual({ kind: 'mariadb', target: 'u@db/podium', label: 'db/podium', secrets: [] });
      expect(storageTarget(env({ PODIUM_DB: '/data/podium.sqlite', PODIUM_DB_PASSWORD_FILE: file }))).toEqual({ kind: 'sqlite', target: '/data/podium.sqlite', label: '/data/podium.sqlite', secrets: [] });
    }
  });

  it.each(['postgres', 'postgresql', 'mariadb'])('puts the password from the file into a %s URL that holds none, and keeps it out of the label', (scheme) => {
    const t = storageTarget(env({ PODIUM_DB: `${scheme}://podium@db:5432/podium`, PODIUM_DB_PASSWORD_FILE: fileWith('s3cret\n') }));
    expect(t.label).toBe('db:5432/podium');
    expect(passwordIn(scheme, t.target)).toBe('s3cret');
    expect(t.secrets).toEqual(['s3cret']);
  });

  it('keeps every character of the password, those a URL gives a meaning included', () => {
    const odd = 'p@ss:w/rd?#%41 é+&=';
    for (const scheme of ['postgres', 'mariadb']) {
      const t = storageTarget(env({ PODIUM_DB: `${scheme}://podium@db:5432/podium?ssl=true`, PODIUM_DB_PASSWORD_FILE: fileWith(`${odd}\n`) }));
      expect(passwordIn(scheme, t.target)).toBe(odd);
      expect(new URL(`${scheme}://${t.target}`).username).toBe('podium');
      expect(new URL(`${scheme}://${t.target}`).search).toBe('?ssl=true');
      expect(t.label).not.toContain(odd);
    }
  });

  it('stops when the URL holds a password and the file setting is set too, and the message holds neither password', () => {
    const file = fileWith('from-the-file\n');
    let message = '';
    try {
      storageTarget(env({ PODIUM_DB: 'postgres://u:in-the-url@db/podium', PODIUM_DB_PASSWORD_FILE: file }));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toBe('PODIUM_DB holds a password and PODIUM_DB_PASSWORD_FILE is set too. Give the password one way: take it out of the PODIUM_DB URL, or unset PODIUM_DB_PASSWORD_FILE.');
    expect(() => storageTarget(env({ PODIUM_DB: 'mariadb://u:in-the-url@db/podium', PODIUM_DB_PASSWORD_FILE: file }))).toThrow(/holds a password and PODIUM_DB_PASSWORD_FILE is set too/);
  });

  it('stops on a URL password with a stray %, naming PODIUM_DB and never the password', () => {
    for (const scheme of ['postgres', 'mariadb']) {
      let message = '';
      try {
        storageTarget(env({ PODIUM_DB: `${scheme}://u:se%zzcret@db/podium` }));
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toBe(`PODIUM_DB: the password in the ${scheme} URL is not valid percent-encoding: a % must be followed by two hex digits, so write a % in the password as %25`);
      expect(message).not.toContain('se%zzcret');
      expect(message).not.toContain('zzcret');
    }
  });

  it('stops when the file setting is set and PODIUM_DB is a SQLite file, which takes no password', () => {
    const file = fileWith('s3cret\n');
    for (const db of ['/data/podium.sqlite', 'sqlite:///data/podium.sqlite', undefined]) {
      expect(() => storageTarget(env({ PODIUM_DB: db, PODIUM_DB_PASSWORD_FILE: file }))).toThrow(/^PODIUM_DB_PASSWORD_FILE is set, and PODIUM_DB names a SQLite file \(.*\), which takes no password\. Unset PODIUM_DB_PASSWORD_FILE\.$/);
    }
  });

  it('checks the URL before it reads the file, and stops on an unreadable or empty file with no password in the message', () => {
    const read = (file: string): string => {
      throw new Error(`should not read ${file}`);
    };
    expect(() => storageTarget(env({ PODIUM_DB: 'postgres://u:pw@db/podium', PODIUM_DB_PASSWORD_FILE: '/x' }), read)).toThrow(/holds a password/);
    expect(() => storageTarget(env({ PODIUM_DB: '/d/p.sqlite', PODIUM_DB_PASSWORD_FILE: '/x' }), read)).toThrow(/takes no password/);
    expect(() => storageTarget(env({ PODIUM_DB: 'postgres://u@db/podium', PODIUM_DB_PASSWORD_FILE: path.join(dir, 'nope') }))).toThrow(/cannot be read \(ENOENT\)/);
    expect(() => storageTarget(env({ PODIUM_DB: 'postgres://u@db/podium', PODIUM_DB_PASSWORD_FILE: fileWith('\n') }))).toThrow(/is empty/);
  });
});
