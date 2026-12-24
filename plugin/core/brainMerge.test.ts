// The three-way merge of a sync (#1408, SPEC 13.5 "The three-way merge"): every bullet of the rule as a table of cases, the merge's draft, and a seeded random check of the properties that make a merge safe.
import { describe, test, expect } from 'claude-code/testing';
import { conflictParts, mergeLines, mergeRecords, mergeSegments, mergeText, type MergeResult } from './brainMerge.ts';
import { syncNormalizeText, type SyncRecord, type SyncRecordIn } from './brainSync.ts';

const rec = (over: Partial<SyncRecord> = {}): SyncRecord => ({ type: 'feedback', name: 'Tabs', description: 'When editing', body: 'one\ntwo\nthree\nfour\nfive', tags: ['style'], resources: [], ...over });
const res = (id: string, over: Partial<{ name: string; description: string; content: string }> = {}) => ({ id, name: `file ${id}`, description: `about ${id}`, content: `content of ${id}`, ...over });
const merged = (r: MergeResult): SyncRecordIn => {
  if (!('merged' in r)) throw new Error(`expected a clean merge, got ${JSON.stringify(r.conflicts)}`);
  return r.merged;
};
const conflictsOf = (r: MergeResult) => {
  if (!('conflicts' in r)) throw new Error('expected conflicts');
  return r.conflicts;
};
const run = (base: SyncRecord, local: Partial<SyncRecordIn>, server: Partial<SyncRecord>): MergeResult => mergeRecords({ base, local: { ...base, ...local }, server: { ...base, ...server } });

describe('the fields of one line: name, description and type', () => {
  const base = rec();
  for (const f of ['name', 'description'] as const) {
    test(`${f}: a side that changed it takes it, whichever side`, () => {
      expect(merged(run(base, { [f]: 'mine' }, {}))[f]).toBe('mine');
      expect(merged(run(base, {}, { [f]: 'theirs' }))[f]).toBe('theirs');
    });
  }
  test('type: a side that changed it takes it', () => {
    expect(merged(run(base, { type: 'user' }, {})).type).toBe('user');
    expect(merged(run(base, {}, { type: 'project' })).type).toBe('project');
  });
  for (const f of ['name', 'description', 'type'] as const) {
    test(`${f}: both sides changed it to different values is a conflict, and the draft has the server's`, () => {
      const a = f === 'type' ? 'user' : 'mine';
      const b = f === 'type' ? 'project' : 'theirs';
      const r = run(base, { [f]: a }, { [f]: b });
      expect(conflictsOf(r)).toEqual([{ field: f }]);
      expect('draft' in r && r.draft[f]).toBe(b);
    });
  }
  test('both sides changed it to the same value: no conflict', () => {
    expect(merged(run(base, { name: 'same', description: 'same', type: 'user' }, { name: 'same', description: 'same', type: 'user' }))).toMatchObject({ name: 'same', description: 'same', type: 'user' });
  });
  test('fields merge independently: one side changes the name and the other the description', () => {
    expect(merged(run(base, { name: 'mine' }, { description: 'theirs' }))).toMatchObject({ name: 'mine', description: 'theirs' });
  });
});

describe('tags: the base with each side\'s additions and removals applied', () => {
  const base = rec({ tags: ['a', 'b', 'c'] });
  test('additions of both sides are in, and each side\'s removal is out', () => {
    expect(merged(run(base, { tags: ['a', 'b', 'c', 'mine'] }, { tags: ['a', 'b', 'c', 'theirs'] })).tags).toEqual(['a', 'b', 'c', 'mine', 'theirs']);
    expect(merged(run(base, { tags: ['a', 'c'] }, { tags: ['b', 'c'] })).tags).toEqual(['c']);
    expect(merged(run(base, { tags: ['a', 'b'] }, {})).tags).toEqual(['a', 'b']);
  });
  test('both sides adding or removing the same tag is no conflict', () => {
    expect(merged(run(base, { tags: ['a', 'b', 'c', 'x'] }, { tags: ['a', 'b', 'c', 'x'] })).tags).toEqual(['a', 'b', 'c', 'x']);
    expect(merged(run(base, { tags: ['a', 'b'] }, { tags: ['a', 'b'] })).tags).toEqual(['a', 'b']);
  });
  test('a tag that is added and one removed never conflict, because a tag the base lacks cannot be removed by the other side', () => {
    expect(merged(run(base, { tags: ['a', 'b', 'c', 'new'] }, { tags: ['a', 'b'] })).tags).toEqual(['a', 'b', 'new']);
  });
  test('the order a side holds its tags in does not matter, and the result is sorted by code unit', () => {
    expect(merged(run(base, { tags: ['c', 'b', 'a', 'Z'] }, {})).tags).toEqual(['Z', 'a', 'b', 'c']);
  });
});

describe('the body: merged by lines against the base', () => {
  const body = (local: string, server: string, base = 'one\ntwo\nthree\nfour\nfive') => run(rec({ body: base }), { body: local }, { body: server });

  test('a change of one side only is applied', () => {
    expect(merged(body('one\nTWO\nthree\nfour\nfive', 'one\ntwo\nthree\nfour\nfive')).body).toBe('one\nTWO\nthree\nfour\nfive');
    expect(merged(body('one\ntwo\nthree\nfour\nfive', 'ONE\ntwo\nthree\nfour\nfive')).body).toBe('ONE\ntwo\nthree\nfour\nfive');
  });
  test('changes to lines that do not overlap are both applied', () => {
    expect(merged(body('ONE\ntwo\nthree\nfour\nfive', 'one\ntwo\nthree\nfour\nFIVE')).body).toBe('ONE\ntwo\nthree\nfour\nFIVE');
    expect(merged(body('ONE\ntwo\nthree\nfour\nfive', 'one\ntwo\nTHREE\nfour\nfive')).body).toBe('ONE\ntwo\nTHREE\nfour\nfive');
  });
  test('an insertion, a deletion and a replacement a line apart are all applied', () => {
    expect(merged(body('one\nx\ntwo\nthree\nfour\nfive', 'one\ntwo\nthree\nfour')).body).toBe('one\nx\ntwo\nthree\nfour');
    expect(merged(body('one\ntwo\nthree\nfour\nfive\nsix', 'one\ntwo\nthree\nFOUR\nfive')).body).toBe('one\ntwo\nthree\nFOUR\nfive\nsix');
  });
  test('the same line changed to different text is a conflict, and the draft holds both sides between markers', () => {
    const r = body('one\nMINE\nthree\nfour\nfive', 'one\nTHEIRS\nthree\nfour\nfive');
    expect(conflictsOf(r)).toEqual([{ field: 'body' }]);
    expect('draft' in r && r.draft.body).toBe('one\n<<<<<<< local\nMINE\n=======\nTHEIRS\n>>>>>>> server\nthree\nfour\nfive');
  });
  test('lines next to each other are a conflict, before and after, and an insertion next to a change is too', () => {
    expect(conflictsOf(body('one\nMINE\nthree\nfour\nfive', 'one\ntwo\nTHEIRS\nfour\nfive'))).toEqual([{ field: 'body' }]);
    expect(conflictsOf(body('one\ntwo\nMINE\nfour\nfive', 'one\nTHEIRS\nthree\nfour\nfive'))).toEqual([{ field: 'body' }]);
    expect(conflictsOf(body('one\ntwo\nnew\nthree\nfour\nfive', 'one\ntwo\nTHREE\nfour\nfive'))).toEqual([{ field: 'body' }]);
    expect(conflictsOf(body('one\ntwo\nthree\nfour\nfive\nmine', 'one\ntwo\nthree\nfour\nfive\ntheirs'))).toEqual([{ field: 'body' }]);
  });
  test('a deletion against an edit of the same line is a conflict', () => {
    expect(conflictsOf(body('one\nthree\nfour\nfive', 'one\nTWO\nthree\nfour\nfive'))).toEqual([{ field: 'body' }]);
  });
  test('both sides making the same change converge, and so do two changes that are the same and separate from a third', () => {
    expect(merged(body('one\nsame\nthree\nfour\nfive', 'one\nsame\nthree\nfour\nfive')).body).toBe('one\nsame\nthree\nfour\nfive');
    expect(merged(body('one\nsame\nthree\nfour\nFIVE', 'one\nsame\nthree\nfour\nfive')).body).toBe('one\nsame\nthree\nfour\nFIVE');
    // The same edit on both and another on one side, two lines away.
    expect(merged(body('ONE\ntwo\nthree\nFOUR\nfive', 'one\ntwo\nthree\nFOUR\nfive')).body).toBe('ONE\ntwo\nthree\nFOUR\nfive');
  });
  test('the same edit on both sides with one more on a side next to it is a conflict, since the lines touch', () => {
    expect(conflictsOf(body('ONE\nTWO\nthree\nfour\nfive', 'ONE\ntwo\nthree\nfour\nfive'))).toEqual([{ field: 'body' }]);
  });
  test('an empty base: both sides adding the same text converge, different text is a conflict, one side adding is applied', () => {
    expect(merged(body('hello', 'hello', '')).body).toBe('hello');
    expect(conflictsOf(body('mine', 'theirs', ''))).toEqual([{ field: 'body' }]);
    expect(merged(body('mine', '', '')).body).toBe('mine');
    expect(merged(body('', 'theirs', '')).body).toBe('theirs');
  });
  test('line ends and the trailing newline are normalized: CRLF and a final newline are no change, and the merge ends without one', () => {
    // The merge's own normalization is the one the reporter's records use: a body with CRLF and a final line end merges as the same body without.
    for (const text of ['a\r\nb\r\n\r\n', 'a\rb\n', 'a\n\n\n', '', 'a b']) expect(merged(run(rec({ body: syncNormalizeText(text) }), { body: text }, { body: syncNormalizeText(text) })).body).toBe(syncNormalizeText(text));
    expect(syncNormalizeText('a\r\nb\r\n\r\n')).toBe('a\nb');
    expect(syncNormalizeText('a\rb\n')).toBe('a\nb');
    // A table taken from the code before its regular expressions became loops, and a long run of line ends: the private copy and the reporter's agree on every one.
    for (const [from, to] of [['', ''], ['\n\n\n', ''], ['\n\na', '\n\na'], ['a\r', 'a'], ['\r\n\r\n', ''], ['a\n \n', 'a\n '], ['a b\t\n', 'a b\t'], ['\n\r\n\r', ''], [`a${'\n'.repeat(5000)}`, 'a'], [`${'\n'.repeat(5000)}a${'\r\n'.repeat(5000)}`, `${'\n'.repeat(5000)}a`]] as [string, string][]) {
      expect(syncNormalizeText(from)).toBe(to);
      expect(merged(run(rec({ body: to }), { body: from }, { body: to })).body).toBe(to);
    }
    expect(merged(body('one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n', 'one\ntwo\nthree\nFOUR\nfive\n')).body).toBe('one\ntwo\nthree\nFOUR\nfive');
    expect(merged(body('one\ntwo\nthree\nfour\nfive\n', 'one\ntwo\nthree\nfour\nfive')).body).toBe('one\ntwo\nthree\nfour\nfive');
  });
  test('a text too large to diff in full is one change, so two edits of it conflict and never merge wrongly', () => {
    // The edits are near the start and the end, so the common lines set aside leave about 2,000 lines of each side, which is too large for the table.
    const base = Array.from({ length: 2_200 }, (_, i) => `line ${i}`);
    const a = base.map((l, i) => (i === 100 || i === 2_100 ? `${l} mine` : l));
    const c = base.map((l, i) => (i === 1_000 ? `${l} theirs` : l));
    expect(mergeLines(base, a, c).conflict).toBe(true);
  });
});

describe('resources: matched by id', () => {
  const r1 = res('r1');
  const r2 = res('r2');
  const base = rec({ resources: [r1, r2] });

  test('a name and a description merge as fields, and a content as a body', () => {
    const local = { resources: [{ ...r1, name: 'renamed', content: 'ONE\ntwo\nthree' }, r2] };
    const server = { resources: [{ ...r1, description: 'new words', content: 'one\ntwo\nthree' }, r2] };
    const out = merged(run(rec({ resources: [{ ...r1, content: 'one\ntwo\nthree' }, r2] }), local, server));
    expect(out.resources).toEqual([{ id: 'r1', name: 'renamed', description: 'new words', content: 'ONE\ntwo\nthree' }, r2]);
  });
  test('each part conflicts on its own, with the resource named', () => {
    const r = run(base, { resources: [{ ...r1, name: 'a', description: 'a', content: 'a' }, r2] }, { resources: [{ ...r1, name: 'b', description: 'b', content: 'b' }, r2] });
    expect(conflictsOf(r)).toEqual([{ field: 'resource', id: 'r1', part: 'name' }, { field: 'resource', id: 'r1', part: 'description' }, { field: 'resource', id: 'r1', part: 'content' }]);
  });
  test('a resource one side removed is removed when the other left it as it was, whichever side', () => {
    expect(merged(run(base, { resources: [r2] }, {})).resources).toEqual([r2]);
    expect(merged(run(base, {}, { resources: [r2] })).resources).toEqual([r2]);
    expect(merged(run(base, { resources: [r2] }, { resources: [r2] })).resources).toEqual([r2]);
  });
  test('a resource one side removed and the other changed is a conflict, and the draft keeps the changed one', () => {
    const changed = { ...r1, content: 'edited' };
    const a = run(base, { resources: [r2] }, { resources: [changed, r2] });
    expect(conflictsOf(a)).toEqual([{ field: 'resource', id: 'r1', part: 'removed' }]);
    expect('draft' in a && a.draft.resources).toEqual([changed, r2]);
    const b = run(base, { resources: [changed, r2] }, { resources: [r2] });
    expect(conflictsOf(b)).toEqual([{ field: 'resource', id: 'r1', part: 'removed' }]);
    expect('draft' in b && b.draft.resources).toEqual([r2, changed]);
  });
  test('a resource each side added is in, the server\'s with its id and the local one without', () => {
    const out = merged(run(base, { resources: [r1, r2, { name: 'mine', description: '', content: 'm' }] }, { resources: [r1, r2, res('r3')] }));
    expect(out.resources).toEqual([r1, r2, res('r3'), { name: 'mine', description: '', content: 'm' }]);
  });
  test('the same resource added on both sides in the same words is one, and in other words under one id is a conflict', () => {
    const same = { name: 'same', description: 'd', content: 'c' };
    expect(merged(run(base, { resources: [r1, r2, same] }, { resources: [r1, r2, { id: 'r3', ...same }] })).resources).toEqual([r1, r2, { id: 'r3', ...same }]);
    expect(merged(run(base, { resources: [r1, r2, { id: 'r3', ...same }] }, { resources: [r1, r2, { id: 'r3', ...same }] })).resources).toHaveLength(3);
    expect(conflictsOf(run(base, { resources: [r1, r2, { id: 'r3', ...same, content: 'other' }] }, { resources: [r1, r2, { id: 'r3', ...same }] }))).toEqual([{ field: 'resource', id: 'r3', part: 'added' }]);
    // A local resource whose id the base and the server do not have is one the server will not know: it is new.
    expect(merged(run(base, { resources: [r1, r2, { id: 'stray', name: 'stray', description: '', content: '' }] }, {})).resources).toEqual([r1, r2, { name: 'stray', description: '', content: '' }]);
  });
  test('two resources that would end with one name are a conflict: two new ones, a rename onto another, a rename onto an added one', () => {
    expect(conflictsOf(run(base, { resources: [r1, r2, { name: 'dup', description: '', content: 'x' }] }, { resources: [r1, r2, { ...res('r3'), name: 'dup' }] }))).toEqual([{ field: 'resource-name', name: 'dup', ids: ['r3', 'new'] }]);
    expect(conflictsOf(run(base, { resources: [{ ...r1, name: r2.name }, r2] }, {}))).toEqual([{ field: 'resource-name', name: r2.name, ids: ['r1', 'r2'] }]);
    expect(conflictsOf(run(base, { resources: [{ ...r1, name: 'x' }, r2] }, { resources: [r1, { ...r2, name: 'x' }] }))).toEqual([{ field: 'resource-name', name: 'x', ids: ['r1', 'r2'] }]);
  });
  test('a rename that frees a name another resource takes is not a clash', () => {
    const out = merged(run(base, { resources: [{ ...r1, name: 'moved' }, r2] }, { resources: [r1, { ...r2, name: 'file r1' }] }));
    expect(out.resources.map((r) => r.name)).toEqual(['moved', 'file r1']);
  });
});

describe('the whole record', () => {
  test('a clean merge carries every field, normalized, and the conflicts of more than one field are all listed', () => {
    const base = rec();
    const r = run(base, { name: 'mine', description: 'mine', body: 'ONE\ntwo\nthree\nfour\nfive\n' }, { name: 'theirs', description: 'theirs', body: 'one\ntwo\nthree\nfour\nFIVE\n' });
    expect(conflictsOf(r)).toEqual([{ field: 'name' }, { field: 'description' }]);
    expect('draft' in r && r.draft.body).toBe('ONE\ntwo\nthree\nfour\nFIVE');
    expect(merged(run(base, { body: 'ONE\ntwo\nthree\nfour\nfive' }, { tags: ['style', 'more'] }))).toEqual({ type: 'feedback', name: 'Tabs', description: 'When editing', body: 'ONE\ntwo\nthree\nfour\nfive', tags: ['more', 'style'], resources: [] });
  });
  test('a merge of an unchanged record is the record', () => {
    const base = rec({ resources: [res('r1')] });
    expect(merged(mergeRecords({ base, local: base, server: base }))).toEqual({ ...base, tags: ['style'] });
  });
});

/** A seeded generator (mulberry32): the same sequence on every machine and every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('properties, over seeded random texts', () => {
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`);

  test('a merge with one side unchanged is the other side, and the sides swapped give the same text', () => {
    const rnd = prng(1408);
    for (let n = 0; n < 200; n++) {
      const base = lines(1 + Math.floor(rnd() * 8));
      const edit = (): string[] => base.flatMap((l) => (rnd() < 0.2 ? [] : rnd() < 0.3 ? [l, `${l} added`] : rnd() < 0.3 ? [`${l} changed`] : [l]));
      const a = edit();
      const c = edit();
      expect(mergeLines(base, a, base)).toEqual({ lines: a, conflict: false });
      expect(mergeLines(base, base, c)).toEqual({ lines: c, conflict: false });
      expect(mergeLines(base, a, a)).toEqual({ lines: a, conflict: false });
      const ac = mergeLines(base, a, c);
      const ca = mergeLines(base, c, a);
      expect(ca.conflict).toBe(ac.conflict);
      if (!ac.conflict) expect(ca.lines).toEqual(ac.lines);
    }
  });

  test('edits of different lines with an unchanged line between merge into both, and edits of neighbouring lines conflict', () => {
    const rnd = prng(80);
    for (let n = 0; n < 300; n++) {
      const size = 3 + Math.floor(rnd() * 10);
      const base = lines(size);
      const mine = new Set<number>();
      const theirs = new Set<number>();
      for (let i = 0; i < size; i++) if (rnd() < 0.4) (rnd() < 0.5 ? mine : theirs).add(i);
      const a = base.map((l, i) => (mine.has(i) ? `${l} mine` : l));
      const c = base.map((l, i) => (theirs.has(i) ? `${l} theirs` : l));
      const touching = [...mine].some((i) => theirs.has(i - 1) || theirs.has(i + 1));
      const r = mergeLines(base, a, c);
      expect(r.conflict).toBe(touching);
      if (!touching) expect(r.lines).toEqual(base.map((l, i) => (mine.has(i) ? `${l} mine` : theirs.has(i) ? `${l} theirs` : l)));
      else expect(r.lines.some((l) => l.startsWith('<<<<<<<'))).toBe(true);
    }
  });

  test('mergeText of a clean merge keeps every line only one side changed, never loses a line either side kept', () => {
    const rnd = prng(2026);
    for (let n = 0; n < 200; n++) {
      const base = lines(2 + Math.floor(rnd() * 6)).join('\n');
      const keep = base.split('\n').filter(() => rnd() < 0.7);
      const a = keep.join('\n');
      const out = mergeText(base, a, `${base}\ntail`);
      // The server only appended, and the local side only removed lines: both apply unless the last line touches the append.
      if (!out.conflict) {
        for (const l of keep) expect(out.text.split('\n')).toContain(l);
        expect(out.text.endsWith('tail')).toBe(true);
      }
    }
  });
});

describe('the parts of a conflict, for the console (#1677)', () => {
  const base = rec({ body: 'one\ntwo\nthree\nfour\nfive\nsix' });
  test('stretches: what is unchanged, what the merge settled by itself, and what both sides changed differently', () => {
    // Line 2 is changed on both sides, line 6 only by the server.
    const local = base.body.replace('two', 'TWO file');
    const server = base.body.replace('two', 'TWO server').replace('six', 'SIX');
    expect(mergeSegments(base.body.split('\n'), local.split('\n'), server.split('\n'))).toEqual([
      { kind: 'same', lines: ['one'] },
      { kind: 'conflict', line: 1, base: ['two'], local: ['TWO file'], server: ['TWO server'] },
      { kind: 'same', lines: ['three', 'four', 'five'] },
      { kind: 'auto', line: 5, side: 'server', lines: ['SIX'] },
    ]);
  });
  test('the stretches are the very ones the merge writes between markers, whatever the texts', () => {
    const local = 'one\nA\nthree\nfour\nfive\nsix'.split('\n');
    const server = 'one\nB\nthree\nfour\nFIVE\nsix'.split('\n');
    const marked = mergeLines(base.body.split('\n'), local, server);
    const segs = mergeSegments(base.body.split('\n'), local, server);
    expect(segs.filter((s) => s.kind === 'conflict')).toHaveLength(1);
    expect(marked.lines.join('\n')).toBe('one\n<<<<<<< local\nA\n=======\nB\n>>>>>>> server\nthree\nfour\nFIVE\nsix');
  });
  test('a change both sides made the same way, or one side made alone, is merged by itself', () => {
    const a = mergeSegments(['x', 'y', 'z'], ['x', 'Y', 'z'], ['x', 'Y', 'z']);
    expect(a).toEqual([{ kind: 'same', lines: ['x'] }, { kind: 'auto', line: 1, side: 'both', lines: ['Y'] }, { kind: 'same', lines: ['z'] }]);
    expect(mergeSegments(['x', 'y', 'z'], ['x', 'Y', 'z'], ['x', 'y', 'z'])[1]).toEqual({ kind: 'auto', line: 1, side: 'local', lines: ['Y'] });
  });
  test('with a base: only the fields both sides changed differently are changes, and tags are never one', () => {
    const local = { ...base, name: 'file title', description: 'file says', type: 'user' as const, tags: ['a'], body: base.body.replace('two', 'file two') };
    const server = { ...base, name: 'server title', description: 'file says', tags: ['b'], body: base.body.replace('two', 'server two') };
    const parts = conflictParts(base, local, server);
    expect(parts.fields).toEqual([{ field: 'name', base: 'Tabs', local: 'file title', server: 'server title' }]);
    expect(parts.tags).toBeNull();
    expect(parts.body.filter((s) => s.kind === 'conflict')).toHaveLength(1);
  });
  test('without a base: every field that differs is a change, the tags too, and the body is one change', () => {
    const local = rec({ name: 'A', type: 'user', tags: ['a', 'b'], body: 'file\ntext' });
    const server = rec({ name: 'B', tags: ['b', 'c'], body: 'server text' });
    const parts = conflictParts(null, local, server);
    expect(parts.fields.map((f) => [f.field, f.base])).toEqual([['name', null], ['type', null]]);
    expect(parts.tags).toEqual({ local: ['a', 'b'], server: ['b', 'c'] });
    expect(parts.body).toEqual([{ kind: 'conflict', line: 0, base: [], local: ['file', 'text'], server: ['server text'] }]);
  });
  test('without a base, sides that agree have nothing to choose', () => {
    const parts = conflictParts(null, rec({ tags: ['b', 'a'] }), rec({ tags: ['a', 'b'] }));
    expect(parts).toEqual({ fields: [], tags: null, body: [{ kind: 'same', lines: rec().body.split('\n') }] });
  });
});
