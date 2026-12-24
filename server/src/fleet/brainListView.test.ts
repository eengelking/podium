// What a project's list needs beyond a stored row (#1674): the down-vote rule and the line of text a search shows.
import { describe, expect, it } from 'vitest';
import { hasDownVote, snippetOf } from './brainListView.js';

describe('hasDownVote', () => {
  it('is true for a wrong, outdated or unsafe vote that is not withdrawn, and false for up votes, a withdrawn vote and none', () => {
    expect(hasDownVote([])).toBe(false);
    expect(hasDownVote([{ voteId: 'v', event: 'cast', reason: 'up' }])).toBe(false);
    expect(hasDownVote([{ voteId: 'v', event: 'cast', reason: 'wrong' }])).toBe(true);
    expect(hasDownVote([{ voteId: 'v', event: 'cast', reason: 'outdated' }, { voteId: 'w', event: 'cast', reason: 'up' }])).toBe(true);
    expect(hasDownVote([{ voteId: 'v', event: 'cast', reason: 'wrong' }, { voteId: 'v', event: 'withdrawn', reason: 'wrong' }])).toBe(false);
    expect(hasDownVote([{ voteId: 'v', event: 'cast', reason: 'wrong' }, { voteId: 'v', event: 'changed', reason: 'up' }])).toBe(false);
  });
});

describe('snippetOf', () => {
  const row = { name: 'Idempotency keys', description: 'Retries', tags: ['api'], type: 'feedback' };
  it('is empty when the name, description, tags or type hold every word, or the text does not hold the word', () => {
    expect(snippetOf(row, 'anything', ['idempotency'])).toBe('');
    expect(snippetOf(row, 'anything', ['API'])).toBe('');
    expect(snippetOf(row, 'nothing here', ['zebra'])).toBe('');
    expect(snippetOf(row, 'text', [])).toBe('');
  });
  it('cuts a line around the first word only the text holds, with dots where it was cut, and none at the ends', () => {
    expect(snippetOf(row, 'a short text with zebra inside', ['zebra'])).toBe('a short text with zebra inside');
    const long = `${'a '.repeat(80)}zebra${' b'.repeat(80)}`;
    const line = snippetOf(row, long, ['ZEBRA']);
    expect(line.startsWith('…')).toBe(true);
    expect(line.endsWith('…')).toBe(true);
    expect(line).toContain('zebra');
  });
});
