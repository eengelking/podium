// The two pure helpers a reporter and the server must agree on (#1408, SPEC 13.5): the text a record is hashed as, and a name as sync compares it. The server's own test (`fleet/brainSyncRoutes.test.ts`) shows that
// the SHA-256 of `syncRecordText` is the hash the store keeps for a version.
import { describe, expect, it } from 'vitest';
import { syncCleanRecord, syncNormalizedName, syncRecordText } from '../../../plugin/core/brainSync.js';
import { checkedContent, limitsOf } from '../storage/brainRows.js';

describe('syncRecordText', () => {
  const base = { type: 'feedback' as const, name: 'n', description: 'd', body: 'b', tags: ['b', 'a'], resources: [{ id: 'r1', name: 'x', description: '', content: 'c' }] };
  it('is the fields in one fixed order with the tags sorted, so the order a reporter holds tags in does not change a hash', () => {
    expect(syncRecordText(base)).toBe('["feedback","n","d","b",["a","b"],[["r1","x","","c"]]]');
    expect(syncRecordText({ ...base, tags: ['a', 'b'] })).toBe(syncRecordText(base));
    expect(base.tags).toEqual(['b', 'a']);
  });
  it('changes with every field', () => {
    for (const over of [{ type: 'user' as const }, { name: 'm' }, { description: 'e' }, { body: 'c' }, { tags: [] }, { resources: [] }]) expect(syncRecordText({ ...base, ...over })).not.toBe(syncRecordText(base));
  });
});

describe('syncNormalizedName', () => {
  it('makes a name of lowercase letters and digits with single hyphens and none at the ends', () => {
    expect(syncNormalizedName('  Prefer TABS, not spaces!  ')).toBe('prefer-tabs-not-spaces');
    expect(syncNormalizedName('prefer-tabs--not_spaces')).toBe('prefer-tabs-not-spaces');
    expect(syncNormalizedName('!!!')).toBe('');
    expect(syncNormalizedName('Über 9')).toBe('ber-9');
  });
});

// The reporter cleans a record before it hashes it, with code that is shared (`brainSyncGuards.ts`), and the server cleans a save with its own: the two must give one text, or no file would ever match its version.
describe('the reporter\'s cleaning of a record is the server\'s', () => {
  it('agrees with `checkedContent` on controls, line ends, one-line fields and tags, over every code unit of the controls and some text that is not', () => {
    const limits = limitsOf({ name: 100_000, description: 100_000, body: 1_000_000, resource: 1_000_000 });
    const every = Array.from({ length: 0x2100 }, (_, i) => String.fromCodePoint(i)).join('');
    const record = { type: 'feedback' as const, name: ` N${every.slice(0, 300)}\u0001 `, description: `d${every.slice(0x2000)}\n`, body: `${every}\r\nmore\r\n`, tags: ['Tag', 'tag', 'b'], resources: [{ name: ' r\t1 ', description: 'x\u0085', content: `c\u0000\r${every.slice(0x2000)}` }] };
    const server = checkedContent(record, limits);
    const mine = syncCleanRecord(record);
    expect(mine.name).toBe(server.name);
    expect(mine.description).toBe(server.description);
    expect(mine.tags).toEqual(server.tags);
    // The server keeps a trailing line end, the reporter's own format does not: that is the one difference, and the merge's normalization removes it.
    expect(mine.body).toBe(server.body.replace(/\n+$/, ''));
    expect(mine.resources[0]!.name).toBe(server.resources[0]!.name);
    expect(mine.resources[0]!.description).toBe(server.resources[0]!.description);
    expect(mine.resources[0]!.content).toBe(server.resources[0]!.content.replace(/\n+$/, ''));
  });
});
