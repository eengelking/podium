import { describe, expect, it } from 'vitest';
import { REFERENCES_MAX, normalReference, referencesOf, requiredReference } from './brainReferences.js';
import type { BrainContent } from './brainRows.js';

const content = (over: Partial<BrainContent> = {}): BrainContent => ({ type: 'feedback', name: '', description: '', body: '', tags: [], resources: [], ...over });
const of = (body: string, over: Partial<BrainContent> = {}) => referencesOf(content({ body, ...over })).map((r) => `${r.kind}:${r.value}`);

describe('referencesOf (#1429)', () => {
  const fixtures: [string, string, string[]][] = [
    ['a path with a directory', 'See server/src/x.ts for it.', ['path:server/src/x.ts']],
    ['a path with a leading ./', 'Edit ./server/src/x.ts now', ['path:server/src/x.ts']],
    ['a path with a line and a column', 'at server/src/x.ts:12:3 it fails', ['path:server/src/x.ts']],
    ['a path in backticks, brackets and bold', 'see `a/b.ts`, [c/d.md](e/f.json) and **g/h.py**', ['path:a/b.ts', 'path:c/d.md', 'path:e/f.json', 'path:g/h.py']],
    ['a bare file name with a known extension', 'Read README.md and package.json, not node.js or e.g. v1.8', ['path:README.md', 'path:package.json']],
    ['a doubled slash', 'in a//b.ts', ['path:a/b.ts']],
    ['no path in a sentence', 'and/or it works, 3/4 of the time, e.g. so', []],
    ['an issue or pull request number', 'Fixed in #12 and PR #345.', ['issue:12', 'issue:345']],
    ['a number with leading zeros', '#007', ['issue:7']],
    ['not an issue', 'item #1234567890 and #abc and C#', []],
    ['an address without its trailing punctuation and fragment', 'Open (https://Example.com/a/b/#top), or https://example.com/c?x=1.', ['url:https://example.com/a/b', 'url:https://example.com/c?x=1']],
    ['an address in a markdown link', '[docs](https://example.com/docs/)', ['url:https://example.com/docs']],
    ['the root of a site', 'https://example.com/', ['url:https://example.com']],
    ['a GitHub issue or pull request address gives its number too', 'https://github.com/o/r/issues/9 and https://github.com/o/r/pull/10 but not https://example.com/o/r/pull/11', ['url:https://github.com/o/r/issues/9', 'issue:9', 'url:https://github.com/o/r/pull/10', 'issue:10', 'url:https://example.com/o/r/pull/11']],
    ['a word that starts like an address but is not one', 'http:// and https://', []],
    ['each once, in the order first met', 'a/b.ts #1 a/b.ts #1 c/d.ts', ['path:a/b.ts', 'issue:1', 'path:c/d.ts']],
  ];
  it.each(fixtures)('%s', (_name, body, want) => {
    expect(of(body)).toEqual(want);
  });

  it('reads the name, the description, the body and the resources, and not the type or the tags', () => {
    const c = content({
      name: 'n/name.ts',
      description: 'd/desc.ts',
      body: 'b/body.ts',
      tags: ['t/tag.ts'],
      resources: [{ id: 'x', name: 'r/res.ts', description: 'r/rdesc.ts', content: 'r/rcontent.ts #5' }],
    });
    expect(referencesOf(c).map((r) => r.value)).toEqual(['n/name.ts', 'd/desc.ts', 'b/body.ts', 'r/res.ts', 'r/rdesc.ts', 'r/rcontent.ts', '5']);
  });

  it('keeps at most 50, and none longer than 500 characters', () => {
    const many = Array.from({ length: 80 }, (_, i) => `#${i + 1}`).join(' ');
    expect(of(many)).toHaveLength(REFERENCES_MAX);
    expect(of(`${'a/'.repeat(300)}b.ts https://example.com/${'x'.repeat(600)} ok/c.ts`)).toEqual(['path:ok/c.ts']);
    const items = Array.from({ length: 60 }, (_, i) => `https://github.com/o/r/pull/${i + 1}`).join(' ');
    expect(of(items)).toHaveLength(REFERENCES_MAX);
  });
});

describe('normalReference and requiredReference (#1429)', () => {
  it('give a stored form and the same form for what a search requires', () => {
    expect(normalReference('  ./a/b.ts. ')).toEqual({ kind: 'path', value: 'a/b.ts' });
    expect(normalReference('')).toBeNull();
    expect(normalReference('word')).toBeNull();
    expect(normalReference('https://')).toBeNull();
    expect(requiredReference('./a/b.ts')).toBe('a/b.ts');
    expect(requiredReference('#12')).toBe('12');
    expect(requiredReference('12')).toBe('12');
    expect(requiredReference(' https://Example.com/x/#y ')).toBe('https://example.com/x');
    expect(requiredReference(' none ')).toBe('none');
  });
});
