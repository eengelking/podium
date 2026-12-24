// The contract every `ChatIndex` passes (#1036, board D13 and P1). It asserts behavior and not scores: which messages a search finds, in which order, in which parts, and what the index counts. Replacing the library
// means writing one implementation that passes this.
import { describe, expect, it } from 'vitest';
import type { ChatIndex, ChatIndexQuery, IndexedChatMessage } from './chatIndexTypes.js';

const T = 1_800_000_000_000;
const A = 'public';
const B = 'gch:7';
const C = 'convo:cnv_x';

const msg = (id: string, text: string, f: Partial<IndexedChatMessage> = {}): IndexedChatMessage => ({ id, part: A, rev: 1, at: T, author: null, text, issues: [], milestones: [], ...f });
const find = (index: ChatIndex, query: string, f: Partial<ChatIndexQuery> = {}): string[] => index.search({ parts: [A], query, ...f }).map((h) => h.id);
const fill = (index: ChatIndex, ...messages: IndexedChatMessage[]): ChatIndex => {
  for (const m of messages) index.put(m);
  return index;
};

export function chatIndexContract(name: string, make: () => ChatIndex): void {
  describe(`the Chat index contract: ${name}`, () => {
    it('finds a message that holds every query word, a word from three characters by its beginning, and folds case and width', () => {
      const index = fill(make(), msg('a', 'The deploy failed at 03:00'), msg('b', 'deployment notes'), msg('c', 'dependency update'), msg('d', 'ＦＵＬＬ width text'));
      expect(find(index, 'deploy').sort((x, y) => x.localeCompare(y))).toEqual(['a', 'b']);
      expect(find(index, 'dep').sort((x, y) => x.localeCompare(y))).toEqual(['a', 'b', 'c']);
      // Two characters match that word only.
      expect(find(index, 'de')).toEqual([]);
      // Every word must be held.
      expect(find(index, 'deploy failed')).toEqual(['a']);
      expect(find(index, 'deploy nothing')).toEqual([]);
      expect(find(index, 'DEPLOY!')).toEqual(expect.arrayContaining(['a', 'b']));
      expect(find(index, 'full')).toEqual(['d']);
    });

    it('answers newest first, then by id, so the order is total, and every message of the parts for an empty query', () => {
      const index = fill(make(), msg('m2', 'same words', { at: T + 2 }), msg('m1b', 'same words', { at: T + 1 }), msg('m1a', 'same words', { at: T + 1 }), msg('m0', 'other', { at: T }));
      expect(find(index, 'same')).toEqual(['m2', 'm1a', 'm1b']);
      expect(find(index, '')).toEqual(['m2', 'm1a', 'm1b', 'm0']);
      expect(index.search({ parts: [A], query: 'same' })[0]).toEqual({ id: 'm2', part: A, at: T + 2 });
    });

    it('searches only the parts it is given, and a message of another part is never found', () => {
      const index = fill(make(), msg('pub', 'incident report'), msg('gch', 'incident in the crew', { part: B }), msg('cnv', 'incident between us', { part: C }));
      expect(find(index, 'incident')).toEqual(['pub']);
      expect(index.search({ parts: [A, B], query: 'incident' }).map((h) => h.id).sort((x, y) => x.localeCompare(y))).toEqual(['gch', 'pub']);
      expect(index.search({ parts: [], query: 'incident' })).toEqual([]);
      expect(index.search({ parts: ['public:none'], query: '' })).toEqual([]);
      // A part named twice is searched once.
      expect(index.search({ parts: [B, B], query: 'incident' }).map((h) => h.id)).toEqual(['gch']);
    });

    it('counts only the parts asked for, and a part the reader cannot read changes nothing they are told (P1)', () => {
      const index = fill(make(), msg('a1', 'alpha beta'), msg('a2', 'alpha gamma'));
      const before = index.stats([A]);
      const hitsBefore = index.search({ parts: [A], query: 'alp' });
      expect(before).toMatchObject({ messages: 2 });
      // Another conversation fills up with words that begin the same way: the reader's figures and hits do not move.
      for (let i = 0; i < 200; i++) index.put(msg(`b${i}`, `alpha${i} alphabet${i} beta`, { part: B }));
      expect(index.stats([A])).toEqual(before);
      expect(index.search({ parts: [A], query: 'alp' })).toEqual(hitsBefore);
      expect(index.stats([A, B]).messages).toBe(202);
      expect(index.stats().messages).toBe(202);
    });

    it('replaces a message with a later version, ignores an earlier one unless forced, and moves it to its new part', () => {
      const index = make();
      expect(index.put(msg('m', 'first text', { rev: 2 }))).toBe(true);
      expect(index.put(msg('m', 'older text', { rev: 1 }))).toBe(false);
      expect(index.put(msg('m', 'same rev', { rev: 2 }))).toBe(false);
      expect(find(index, 'first')).toEqual(['m']);
      expect(index.put(msg('m', 'second text', { rev: 3 }))).toBe(true);
      expect(find(index, 'first')).toEqual([]);
      expect(find(index, 'second')).toEqual(['m']);
      expect(index.revOf('m')).toBe(3);
      expect(index.put(msg('m', 'forced text', { rev: 1 }), { force: true })).toBe(true);
      expect(find(index, 'forced')).toEqual(['m']);
      expect(index.revOf('m')).toBe(1);
      index.put(msg('m', 'moved text', { rev: 5, part: B }));
      expect(find(index, 'moved')).toEqual([]);
      expect(index.search({ parts: [B], query: 'moved' }).map((h) => h.id)).toEqual(['m']);
      expect(index.stats()).toMatchObject({ messages: 1 });
    });

    it('takes a removed message out (a tombstone is removed, never held), and a whole part with its count', () => {
      const index = fill(make(), msg('a', 'keep this'), msg('b', 'delete this'), msg('c', 'in crew', { part: B }), msg('d', 'also crew', { part: B }));
      index.remove('b');
      index.remove('none');
      expect(find(index, 'this')).toEqual(['a']);
      expect(index.revOf('b')).toBeUndefined();
      expect([...index.revs(B).keys()].sort((x, y) => x.localeCompare(y))).toEqual(['c', 'd']);
      expect(index.removePart(B)).toBe(2);
      expect(index.removePart(B)).toBe(0);
      expect(index.revs(B).size).toBe(0);
      expect(index.search({ parts: [B], query: '' })).toEqual([]);
      expect(index.stats()).toMatchObject({ messages: 1 });
      index.clear();
      expect(index.stats()).toEqual({ messages: 0, postings: 0, capped: 0, trimmed: 0 });
      expect(find(index, '')).toEqual([]);
    });

    it('filters by author, by date From and To (both inclusive), by issue and by milestone, with or without words', () => {
      const index = fill(
        make(),
        msg('ed1', 'the incident', { author: 'person:1', at: T, issues: ['1521'] }),
        msg('ed2', 'the incident again', { author: 'person:1', at: T + 10, milestones: ['1.8'] }),
        msg('bot', 'the incident by the agent', { author: 'agent:s-1', at: T + 20, issues: ['1521'], milestones: ['1.8'] }),
      );
      expect(find(index, 'incident', { author: 'person:1' })).toEqual(['ed2', 'ed1']);
      expect(find(index, '', { author: 'agent:s-1' })).toEqual(['bot']);
      expect(find(index, '', { author: 'person:2' })).toEqual([]);
      expect(find(index, '', { from: T + 10 })).toEqual(['bot', 'ed2']);
      expect(find(index, '', { to: T + 10 })).toEqual(['ed2', 'ed1']);
      expect(find(index, '', { from: T + 10, to: T + 10 })).toEqual(['ed2']);
      expect(find(index, 'incident', { issue: '1521' })).toEqual(['bot', 'ed1']);
      expect(find(index, '', { milestone: '1.8' })).toEqual(['bot', 'ed2']);
      expect(find(index, '', { issue: '1521', milestone: '1.8' })).toEqual(['bot']);
      expect(find(index, 'again', { issue: '1521' })).toEqual([]);
    });

    it('counts the messages and the (word, message) pairs it holds, and a repeated word once', () => {
      const index = fill(make(), msg('a', 'one two two two'), msg('b', 'three', { part: B }));
      expect(index.stats()).toEqual({ messages: 2, postings: 3, capped: 0, trimmed: 0 });
      expect(index.stats([B])).toEqual({ messages: 1, postings: 1, capped: 0, trimmed: 0 });
      index.remove('a');
      expect(index.stats()).toEqual({ messages: 1, postings: 1, capped: 0, trimmed: 0 });
    });
  });
}
