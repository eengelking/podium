// What a request's text is warned about (#1404, SPEC 13.3 and the board of the project requests): a network address or a home folder path. The warning blocks nothing.
import { describe, expect, it } from 'vitest';
import { warningCounts, warningsOf, type TextFields } from './requestWarnings.js';

const text = (over: Partial<TextFields> = {}): TextFields => ({ name: 'seed', description: 'how to seed', body: '', tags: [], resources: [], ...over });

describe('the warnings of a request text', () => {
  it('finds a network address and a home folder path with the line each is on', () => {
    const w = warningsOf(text({ body: 'The seed lives at /home/sam/garden-api/seed.sql.\nLoad it against 192.0.2.17 port 5432.' }));
    expect(w).toEqual([
      { kind: 'path', value: '/home/sam/garden-api/seed.sql', line: 1, field: 'body' },
      { kind: 'address', value: '192.0.2.17', line: 2, field: 'body' },
    ]);
  });

  it('reads a macOS home, a Windows home and a private address, in a resource too', () => {
    const w = warningsOf(text({ body: 'See /Users/sample/dev/x and C:\\Users\\Sam\\x', resources: [{ name: 'r', description: '', content: 'host 10.0.0.5' }] }));
    expect(w.map((x) => `${x.kind}:${x.field}`)).toEqual(['path:body', 'path:body', 'address:resources']);
  });

  it('finds nothing in a plain text, a version number or an octet out of range, and holds a long match to a short excerpt', () => {
    expect(warningsOf(text({ body: 'version 1.2.3 and 999.1.1.1 and 1.2.3.4.5 and /usr/local/bin' }))).toEqual([]);
    const long = `/home/${'a'.repeat(300)}`;
    expect(warningsOf(text({ body: long }))[0]!.value.length).toBeLessThanOrEqual(80);
  });

  it('leaves the full stop, comma, semicolon or colon that ends a sentence out of the path, however many there are', () => {
    const w = warningsOf(text({ body: 'It is in /home/sam/seed.sql... and in /Users/sam/notes,; then C:\\Users\\Sam\\x.:' }));
    expect(w.map((x) => x.value)).toEqual(['/home/sam/seed.sql', '/Users/sam/notes', 'C:\\Users\\Sam\\x']);
  });

  it('counts the findings by kind for a list that shows no text', () => {
    expect(warningCounts(warningsOf(text({ body: '/home/a/b 10.1.1.1 /home/c/d' })))).toEqual({ address: 1, path: 2 });
    expect(warningCounts([])).toEqual({ address: 0, path: 0 });
  });
});
