// What the logger refuses to carry (#140): tokens, the admin secret, prompt, answer and activity text.
import { describe, it, expect } from 'vitest';
import { createLogger } from './logger.js';
import { cleanFields, scrub, scrubStored } from './redact.js';
import { newPersonToken } from '../fleet/tokens.js';

const SECRET = 'the-admin-secret-0123456789';

describe('scrub', () => {
  it('replaces a person token anywhere in a string, and the admin secret', () => {
    const { token } = newPersonToken();
    const out = scrub(`header was ${token}; also ${SECRET}!`, [SECRET]);
    expect(out).not.toContain(token);
    expect(out).not.toContain(token.split('_')[2]);
    expect(out).not.toContain(SECRET);
    expect(out).toContain('[redacted]');
  });

  it('removes control characters, so one record stays one line, and clips long values', () => {
    expect(scrub('a\nb\r\tc', [])).toBe('a b  c');
    expect(scrub('x'.repeat(5000), []).length).toBeLessThanOrEqual(500);
  });

  it('ignores a secret too short to scrub safely (an empty token means auth is off)', () => {
    expect(scrub('abc', [''])).toBe('abc');
  });
});

describe('scrub of common secret shapes (#155)', () => {
  const goneCases: Array<[string, string, string]> = [
    ['a Bearer header', 'Authorization: Bearer abc123def456', 'abc123def456'],
    ['a Basic header', 'Authorization: Basic dXNlcjpodW50ZXIy', 'dXNlcjpodW50ZXIy'],
    ['password=', 'login failed password=hunter2 for user', 'hunter2'],
    ['passwd=', 'passwd=hunter2', 'hunter2'],
    ['secret= in a query string', 'GET /x?a=1&client_secret=s3cr3tvalue&b=2', 's3cr3tvalue'],
    ['token=', 'retry with token=zzTop99', 'zzTop99'],
    ['api_key=', 'api_key=KEY12345678', 'KEY12345678'],
    ['api-key=', 'x-api-key=KEY12345678', 'KEY12345678'],
    ['a camelCase key', 'clientSecret=s3cr3tvalue accessToken=abcd1234', 's3cr3tvalue'],
    ['a JSON fragment', 'body {"password": "hunter2", "ok": true}', 'hunter2'],
    ['a single-quoted JSON-ish fragment', "{'token': 'abcd1234'}", 'abcd1234'],
    ['URL userinfo', 'connect https://u:p4ss@db.example.com/x failed', 'p4ss'],
    ['an sk- key', 'key sk-ant-api03-AbCdEfGhIjKlMnOp1234', 'AbCdEfGhIjKlMnOp1234'],
    ['a ghp_ token', 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'],
    ['a github_pat_ token', 'github_pat_11ABCDEFG0abcdefghij_klmnopqrstuvwxyz', 'klmnopqrstuvwxyz'],
    ['an AWS access key id', 'AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
    ['a Slack token', 'xoxb-123456789012-abcdefghijkl', 'abcdefghijkl'],
    ['a JWT', 'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fw', 'SflKxwRJSMeKKF2QT4fw'],
  ];
  it.each(goneCases)('removes %s', (_name, input, secret) => {
    const out = scrub(input, []);
    expect(out).not.toContain(secret);
    expect(out).toContain('[redacted]');
  });

  it('keeps the rest of the message intact', () => {
    const out = scrub('upstream said Authorization: Bearer abc123def456 password=hunter2 https://u:p@host/ key sk-abcdefghijklmnop12345 end', []);
    for (const gone of ['abc123def456', 'hunter2', 'u:p@', 'sk-abcdefghijklmnop12345']) expect(out).not.toContain(gone);
    expect(out).toContain('upstream said Authorization: Bearer');
    expect(out).toContain('password=');
    expect(out).toContain('https://');
    expect(out).toContain('host/');
    expect(out.endsWith(' end')).toBe(true);
  });

  it.each([
    'session 3f2b8c1e-9d4a-4e7b-a1c2-0123456789ab ended after 42 s',
    'model claude-sonnet-5-5 at effort high',
    '/Users/dev/podium/server/src/logging/redact.ts',
    'tokens=1234 token_count=5 input_tokens: 99',
    'Basic information about the bearer of this token',
    'Bearer of bad news',
    'the password field is required',
    'password=true token=null secret=12345',
    'risk-assessment-framework-2026 and desk-lamp-assembly-instructions',
    'https://example.com/path?x=1&y=2 and http://host:8080/a',
    'user@example.com wrote at 10:30:15',
  ])('leaves ordinary text alone: %s', (s) => {
    expect(scrub(s, [])).toBe(s);
  });

  it('stays fast on a very long message, and still redacts a secret inside the kept part', () => {
    const started = performance.now();
    const out = scrub(`password=hunter2 ${'a-'.repeat(50000)}`, []);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(out).not.toContain('hunter2');
    expect(out.length).toBeLessThanOrEqual(500);
  });

  it('reads text stored whole in linear time: 60,000 characters of dotted words, and a secret in a long text (#1051)', () => {
    // The old unbounded pattern took about 3.5 s here on a fast machine and several times that on a CI runner; the linear scan takes about 0.15 s on a fast
    // machine and about 0.5 s on a CI runner. 2 s of CPU time tells the two apart without failing on a slow or busy machine. The routes also refuse such a text by its
    // length before they scan it.
    const LIMIT_MS = 2000;
    // CPU time, not wall time: a busy machine slows the wall clock (2.1 s was seen with 30 other processes running, #1098) and barely moves the CPU's.
    const cpuMs = (): number => {
      const u = process.cpuUsage();
      return (u.user + u.system) / 1000;
    };
    const started = cpuMs();
    const out = scrubStored('a.'.repeat(30_000), [], true);
    expect(cpuMs() - started).toBeLessThan(LIMIT_MS);
    expect(out).toHaveLength(60_000);
    const dashed = cpuMs();
    scrubStored('a-'.repeat(30_000), [], true);
    expect(cpuMs() - dashed).toBeLessThan(LIMIT_MS);
    // Past the window the patterns read, a secret is still found in every window, and a word is not cut.
    const long = `${'word '.repeat(5000)}password=hunter2 ${'word '.repeat(5000)}token: "tail-secret-value-123"`;
    const scrubbed = scrubStored(long, [], true);
    expect(scrubbed).not.toContain('hunter2');
    expect(scrubbed).toContain('password=[redacted]');
    expect(scrubbed.split(' word').length).toBe(long.split(' word').length);
  });

  it('replaces only the secret value and keeps the character that closes it (#1271)', () => {
    const cases: [string, string][] = [
      ['`password=abc123`', '`password=[redacted]`'],
      ['"password=abc123"', '"password=[redacted]"'],
      ["'password=abc123'", "'password=[redacted]'"],
      ['(password=abc123)', '(password=[redacted])'],
      ['[password=abc123]', '[password=[redacted]]'],
      ['password=abc123, next', 'password=[redacted], next'],
      ['it is password=abc123.', 'it is password=[redacted].'],
      ['`"token": "abc123"`.', '`"token": [redacted]`.'],
    ];
    for (const [input, want] of cases) {
      expect(scrub(input, []), input).toBe(want);
      expect(scrubStored(input, [], true), `${input} stored`).toBe(want);
    }
  });

  it('reads a long run of closing marks in linear time (#1271)', () => {
    const start = process.cpuUsage();
    const out = scrubStored(`password=${'.'.repeat(3000)}x ${'`'.repeat(3000)}`, [], true);
    const ms = (process.cpuUsage(start).user + process.cpuUsage(start).system) / 1000;
    expect(out).toBe(`password=[redacted] ${'`'.repeat(3000)}`);
    expect(ms).toBeLessThan(2000);
  });

  it('still redacts a numeric value that ends in a full stop (#1271)', () => {
    expect(scrub('my password=12345678.', [])).toBe('my password=[redacted].');
    expect(scrub('password=12345678', [])).toBe('password=12345678');
  });

  it('leaves an already-redacted value unchanged across label-and-value patterns (#1455)', () => {
    const cases = [
      'DB_PASSWORD=[redacted]',
      'password=[redacted]',
      'passwd=[redacted]',
      'pwd=[redacted]',
      'client_secret=[redacted]',
      'token=[redacted]',
      'api_key=[redacted]',
      'x-api-key=[redacted]',
      'access_key=[redacted]',
      'GET /x?a=1&client_secret=[redacted]&b=2',
      '`DB_PASSWORD=[redacted]`',
      '(DB_PASSWORD=[redacted])',
      '[DB_PASSWORD=[redacted]]',
      'it is DB_PASSWORD=[redacted].',
      '{"password": [redacted], "ok": true}',
      '{"password": "[redacted]", "ok": true}',
      "{'token': [redacted]}",
      "{'token': '[redacted]'}",
      'Authorization: Bearer [redacted]',
      'Authorization: Basic [redacted]',
      'connect https://[redacted]@db.example.com/x failed',
    ];
    for (const input of cases) {
      expect(scrubStored(input, [], true), `${input} stored`).toBe(input);
      expect(scrub(input, []), input).toBe(input);
    }
    const once = scrubStored('DB_PASSWORD=hunter22', [], true);
    expect(once).toBe('DB_PASSWORD=[redacted]');
    expect(scrubStored(once, [], true)).toBe('DB_PASSWORD=[redacted]');
  });

  it('redacts the whole value when [redacted] is followed by more value text (#1532)', () => {
    const cases: [string, string][] = [
      ['password=[redacted]hunter2', 'password=[redacted]'],
      ['token=[redacted]abc', 'token=[redacted]'],
      ['DB_PASSWORD=[redacted]hunter2 next', 'DB_PASSWORD=[redacted] next'],
      ['password=[redacted][redacted]hunter2', 'password=[redacted]'],
      ['password=prefix[redacted]hunter2', 'password=[redacted]'],
      ['it is password=[redacted]hunter2.', 'it is password=[redacted].'],
    ];
    for (const [input, want] of cases) {
      expect(scrubStored(input, [], true), `${input} stored`).toBe(want);
      expect(scrub(input, []), input).toBe(want);
    }
  });

  it('finds a secret assignment that straddles a window cut, at every offset (#1051)', () => {
    const cases = ['password= hunter2', 'password=hunter2', 'password = hunter2', '"token": "hunter2 and more"', 'api_key=hunter2hunter2'];
    for (const secret of cases) {
      for (let d = -30; d <= 30; d++) {
        // A space near the cut (the old cut point), then the secret across the 8000th character.
        const spaced = `${'x'.repeat(7960 + d)} ${secret} ${'y'.repeat(3000)}`;
        expect(scrubStored(spaced, [], true), `${secret} at ${d}`).not.toContain('hunter2');
        // No whitespace in the last 500 characters of the window: the old cut fell inside a token.
        const bare = `${'w '.repeat(50)}${','.repeat(7800 + d)}${secret} ${','.repeat(2000)}`;
        expect(scrubStored(bare, [], true), `${secret} bare at ${d}`).not.toContain('hunter2');
      }
    }
  });

  it('finds a long secret value that runs past any lookahead, and leaves text around it whole (#1051)', () => {
    const value = 'v'.repeat(30_000);
    const text = `${'word '.repeat(1500)}secret=${value} end ${'word '.repeat(2000)}`;
    const out = scrubStored(text, [], true);
    expect(out).not.toContain('vvvv');
    expect(out).toContain('secret=[redacted] end ');
    expect(out.split(' word').length).toBe(text.split(' word').length);
  });

  it('redacts a long quoted value whose closing quote is past the lookahead, at every offset around a window cut (#1064)', () => {
    const value = 'h'.repeat(2000);
    for (const quote of ['"', "'"]) {
      for (let d = -40; d <= 40; d++) {
        const text = `${'x'.repeat(7980 + d)} password=${quote}${value}${quote} ${'y'.repeat(3000)}`;
        const wide = `${'x'.repeat(7980 + d)} "password": ${quote}${value}${quote} ${'y'.repeat(3000)}`;
        for (const t of [text, wide]) {
          const out = scrubStored(t, [], true);
          expect(out.includes('hhhh'), `${quote} at ${d}`).toBe(false);
          expect(out.includes('[redacted] yyy'), `${quote} at ${d}`).toBe(true);
        }
      }
    }
  });

  it('leaves a quote that never closes as one pass would, and stays fast (#1064)', () => {
    const text = `${'x'.repeat(7990)} password="${'h'.repeat(60000)}`;
    const t0 = Date.now();
    expect(scrubStored(text, [], true)).toBe(text);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it('is applied to the logger message and event, not only to fields', () => {
    const local: string[] = [];
    const logger = createLogger({ format: 'json', secrets: [], write: (l) => local.push(l), ship: () => {} });
    logger.warn('auth.failed', 'refused: password=hunter2', { note: 'Bearer abc123def456' });
    const all = local.join('\n');
    expect(all).not.toContain('hunter2');
    expect(all).not.toContain('abc123def456');
  });
});

describe('cleanFields', () => {
  it('drops fields whose names say they hold a credential or text a person typed', () => {
    const out = cleanFields(
      {
        token: 'a',
        x_podium_token: 'b',
        admin_secret: 'c',
        authorization: 'd',
        cookie: 'e',
        prompt_text: 'f',
        answer: 'g',
        activity: 'h',
        body: 'i',
        session_id: 'keep',
        status: 200,
      },
      [],
    );
    expect(out).toEqual({ session_id: 'keep', status: 200 });
  });
});

describe('a logger given the secret', () => {
  it('never writes or ships the token or the secret, whatever a caller passes', () => {
    const { token } = newPersonToken();
    const local: string[] = [];
    const shipped: string[] = [];
    const logger = createLogger({ format: 'json', secrets: [SECRET], write: (l) => local.push(l), ship: (j) => shipped.push(j) });
    logger.warn('auth.failed', `podium: refused ${token} and ${SECRET}`, { token, secret: SECRET, reason: `wrong ${SECRET}`, note: token });
    const all = local.join('\n') + shipped.join('\n');
    expect(all).not.toContain(token);
    expect(all).not.toContain(SECRET);
    expect(JSON.parse(local[0]!).event).toBe('auth.failed');
  });
});
