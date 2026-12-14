// Chat's search index over MiniSearch's `SearchableMap` (#1036): the contract every Chat index passes, and what only this implementation promises: its cost bounds (64 longer words per query word, the cap on one
// message's text, the server-wide budget), and how the issues and milestones a message names are read from it (Q7).
import { describe, expect, it } from 'vitest';
import { chatIndexContract } from './chatIndexContract.js';
import { CHAT_MAX_EXPANSIONS, chatReferences, normalIssue, normalMilestone, type IndexedChatMessage } from './chatIndexTypes.js';
import { DEFAULT_CHAT_LIMITS, SearchableMapChatIndex } from './chatIndex.js';

chatIndexContract('SearchableMap', () => new SearchableMapChatIndex());

const T = 1_800_000_000_000;
const msg = (id: string, text: string, f: Partial<IndexedChatMessage> = {}): IndexedChatMessage => ({ id, part: 'public', rev: 1, at: T, author: null, text, issues: [], milestones: [], ...f });
const find = (index: SearchableMapChatIndex, query: string, parts = ['public']): string[] => index.search({ parts, query }).map((h) => h.id);

describe('the Chat index cost bounds (#1036)', () => {
  it('lets a query word stand for itself and at most 64 longer words, the ones the most messages of the searched parts hold', () => {
    const index = new SearchableMapChatIndex();
    // 100 longer words begin with `wor`. 64 of them are held by two messages, 36 by one: only the 64 commonest count.
    for (let i = 0; i < 100; i++) {
      const word = `wor${String(i).padStart(3, '0')}`;
      index.put(msg(`a-${i}`, word));
      if (i < CHAT_MAX_EXPANSIONS) index.put(msg(`b-${i}`, word));
    }
    index.put(msg('plain', 'wor'));
    const found = find(index, 'wor');
    expect(found).toContain('plain');
    expect(found.filter((id) => id.startsWith('a-'))).toHaveLength(CHAT_MAX_EXPANSIONS);
    expect(found.filter((id) => id.startsWith('b-'))).toHaveLength(CHAT_MAX_EXPANSIONS);
    // The word itself is never dropped by the cap.
    expect(find(index, 'wor099')).toEqual(['a-99']);
    // Another part's words do not change which longer words this part's search uses.
    for (let i = 0; i < 100; i++) for (let j = 0; j < 3; j++) index.put(msg(`x-${i}-${j}`, `wor${String(99 - i).padStart(3, '0')}`, { part: 'gch:1' }));
    expect(find(index, 'wor')).toEqual(found);
  });

  it('cuts the indexed text of one message at its cap', () => {
    const index = new SearchableMapChatIndex({ textChars: 20, postings: 1000 });
    index.put(msg('m', 'early words here, and beyondthecap'));
    expect(index.stats()).toMatchObject({ messages: 1, capped: 1, trimmed: 0 });
    expect(find(index, 'early')).toEqual(['m']);
    expect(find(index, 'beyondthecap')).toEqual([]);
    index.remove('m');
    expect(index.stats().capped).toBe(0);
    expect(DEFAULT_CHAT_LIMITS.textChars).toBeGreaterThanOrEqual(4_000);
  });

  it('holds a message with no words once the server-wide budget is reached, finds it by its filters still, and counts it', () => {
    const index = new SearchableMapChatIndex({ textChars: 10_000, postings: 5 });
    index.put(msg('first', 'one two three'));
    index.put(msg('second', 'four five six seven', { author: 'person:1' }));
    expect(index.stats()).toEqual({ messages: 2, postings: 3, capped: 0, trimmed: 1 });
    expect(find(index, 'four')).toEqual([]);
    expect(index.search({ parts: ['public'], query: '', author: 'person:1' }).map((h) => h.id)).toEqual(['second']);
    index.remove('second');
    expect(index.stats()).toEqual({ messages: 1, postings: 3, capped: 0, trimmed: 0 });
  });
});

describe('the issues and milestones a message names (Q7)', () => {
  it('reads #N and an issue link, vX.Y and vX.Y.Z (which names its minor too), and the fields a channel message carries', () => {
    expect(chatReferences('see #1521 and #77, not a#5 or &#39; or ##8')).toEqual({ issues: ['1521', '77'], milestones: [] });
    expect(chatReferences('fixed in https://github.com/o/r/issues/1606 and /pull/12')).toEqual({ issues: ['1606', '12'], milestones: [] });
    expect(chatReferences('ships in v1.8, then V1.9.2; not v1.8.2.3, xv1.7 or v2')).toEqual({ issues: [], milestones: ['1.8', '1.9.2', '1.9'] });
    expect(chatReferences('nothing', { issue: '#40', milestone: 'v1.10' })).toEqual({ issues: ['40'], milestones: ['1.10'] });
    expect(chatReferences('#40 again', { issue: '40', milestone: 'not a version' })).toEqual({ issues: ['40'], milestones: [] });
  });

  it('reads an issue or a milestone as a filter gives it', () => {
    expect([normalIssue('#1521'), normalIssue('1521'), normalIssue(' 0012 '), normalIssue('#x'), normalIssue('')]).toEqual(['1521', '1521', '12', null, null]);
    expect([normalMilestone('v1.8'), normalMilestone('V1.08'), normalMilestone('1.8.2'), normalMilestone('v1'), normalMilestone('latest')]).toEqual(['1.8', '1.8', '1.8.2', null, null]);
  });
});
