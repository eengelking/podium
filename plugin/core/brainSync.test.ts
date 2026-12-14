// What a reporter does before it uploads a file (#1408, SPEC 13.5): the cleaning, the hash, the secret scan that never keeps text, and the shrink guard.
import { describe, test, expect } from 'claude-code/testing';
import { syncCleanLine, syncCleanRecord, syncCleanText, syncRecordHash, syncRecordText, syncSecretsIn, syncShrinks, type SyncRecordIn } from './brainSync.ts';
import { secretPatternNames } from './diffRedact.ts';

const rec = (over: Partial<SyncRecordIn> = {}): SyncRecordIn => ({ type: 'feedback', name: 'Tabs', description: 'When editing', body: 'Use tabs.', tags: ['a'], resources: [], ...over });

describe('cleaning, before anything is hashed', () => {
  test('controls are stripped and line ends are one, and a tab and a line feed stay in a body', () => {
    expect(syncCleanText('a\u0000b‮c\r\nd\re\tf\u0085')).toBe('abc\nd\ne\tf');
    expect(syncCleanLine(' a\u0007\n b\tc  ')).toBe('a  b c');
  });
  test('a record is cleaned as a whole: one-line fields, tags lowercased once, body and contents without a trailing line end, a new resource without an id', () => {
    const out = syncCleanRecord(rec({ name: ' Na\nme ', description: 'd\u0001', body: 'x\r\n\r\n', tags: ['A', 'a', 'B '], resources: [{ name: ' r ', description: 'q\n', content: 'c\u0000\n' }, { id: 'r1', name: 'n', description: '', content: '' }] }));
    expect(out).toEqual({ type: 'feedback', name: 'Na me', description: 'd', body: 'x', tags: ['a', 'b'], resources: [{ name: 'r', description: 'q', content: 'c' }, { id: 'r1', name: 'n', description: '', content: '' }] });
  });
});

describe('the hash', () => {
  test('is the SHA-256 of the record text, in lowercase hexadecimal, and does not depend on the order of the tags', async () => {
    const r = { ...rec({ tags: ['b', 'a'] }), resources: [{ id: 'r1', name: 'n', description: '', content: 'c' }] };
    // The text, and its SHA-256 worked out with another tool, so the hash is the one the server keeps.
    expect(syncRecordText(r)).toBe('["feedback","Tabs","When editing","Use tabs.",["a","b"],[["r1","n","","c"]]]');
    expect(await syncRecordHash(r)).toBe('afc4e84919db35715f7abce125661fa6081b92f05d97fdd779cac1770de9652d');
    expect(await syncRecordHash({ ...r, tags: ['a', 'b'] })).toBe(await syncRecordHash(r));
    expect(await syncRecordHash({ ...r, body: 'other' })).not.toBe(await syncRecordHash(r));
  });
});

describe('the secret scan', () => {
  const key = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
  test('names each pattern once over every text of the record, and never holds the text', () => {
    const found = syncSecretsIn(rec({ body: `key ${key}`, resources: [{ name: 'n', description: '', content: `again ${key}` }] }), secretPatternNames);
    expect(found.length).toBeGreaterThan(0);
    expect(JSON.stringify(found)).not.toContain(key);
    expect(new Set(found).size).toBe(found.length);
    expect(syncSecretsIn(rec(), secretPatternNames)).toEqual([]);
  });
  test('looks at the name, the description, the tags and the resource parts too', () => {
    const seen: string[] = [];
    syncSecretsIn(rec({ tags: ['t'], resources: [{ name: 'rn', description: 'rd', content: 'rc' }] }), (t) => (seen.push(t), []));
    expect(seen).toEqual(['Tabs', 'When editing', 'Use tabs.', 't', 'rn', 'rd', 'rc']);
  });
});

describe('the shrink guard', () => {
  test('a body of less than half of the base is held, half or more is not, and a base with no body cannot shrink', () => {
    expect(syncShrinks('a'.repeat(100), 'a'.repeat(49))).toBe(true);
    expect(syncShrinks('a'.repeat(100), 'a'.repeat(50))).toBe(false);
    expect(syncShrinks('a'.repeat(100), '')).toBe(true);
    expect(syncShrinks('', '')).toBe(false);
    expect(syncShrinks('a\r\n'.repeat(10), 'a\n'.repeat(10))).toBe(false);
  });
});
