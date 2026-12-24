// The contract every `MemoryIndex` passes (#1399, SPEC 13.4, DECISIONS 81). It asserts behavior and not scores: another library may score differently, so a case compares one result with another in the same index, never a number with a number
// written here. Each property of SPEC 13.4 is a case with the fixture it holds on. Replacing the library means writing one implementation that passes this.
import { describe, expect, it } from 'vitest';
import type { BrainReader, IndexedMemory } from '../storage/brainRows.js';
import { MAX_QUERY_WORDS, type IndexQuery, type MemoryIndex } from './indexTypes.js';

const P = 7;
const Q = 8;
/** A person, in the project they work in, who is a member of it. */
const ME: BrainReader = { personId: 1, projectId: P, memberOf: [P] };
const T = 1_800_000_000_000;
const DAY = 86_400_000;

/** A project memory by default; `mine` and `global` give the person's own. Every field the index reads is present. */
const mem = (id: string, f: Partial<IndexedMemory> = {}): IndexedMemory => ({
  id, kind: 'project', ownerId: null, projectId: P, type: 'project', state: 'active', rev: 1, updatedAt: T, name: 'filler', description: '', body: '', tags: [], references: [], resources: [], ...f,
});
const mine = (id: string, f: Partial<IndexedMemory> = {}): IndexedMemory => mem(id, { kind: 'personal', ownerId: 1, type: 'feedback', ...f });
const global = (id: string, f: Partial<IndexedMemory> = {}): IndexedMemory => mine(id, { projectId: null, ...f });
/** `n` memories with text that matches nothing a case asks for, so the words of a case have a rarity worth comparing. */
const fillers = (n: number, f: Partial<IndexedMemory> = {}): IndexedMemory[] => Array.from({ length: n }, (_, i) => mem(`filler-${String(i).padStart(3, '0')}`, { name: `filler ${i}`, body: `plain text ${i}`, ...f }));

const query = (query: string, f: Partial<IndexQuery> = {}): IndexQuery => ({ reader: ME, query, at: T, limit: 1000, ...f });
const ids = (index: MemoryIndex, q: string, f: Partial<IndexQuery> = {}): string[] => index.search(query(q, f)).candidates.map((c) => c.id);
const scores = (index: MemoryIndex, q: string, f: Partial<IndexQuery> = {}): Map<string, number> => new Map(index.search(query(q, f)).candidates.map((c) => [c.id, c.score]));
const fill = (index: MemoryIndex, ...lists: IndexedMemory[][]): MemoryIndex => {
  for (const m of lists.flat()) index.put(m);
  return index;
};
const before = (list: string[], a: string, b: string): boolean => list.includes(a) && list.indexOf(a) < (list.includes(b) ? list.indexOf(b) : Infinity);

/** The ids in these cases are plain ASCII words, so a locale compare orders them the way a byte compare would. */
const byId = (x: string, y: string): number => x.localeCompare(y);

export function indexContract(name: string, make: () => MemoryIndex): void {
  describe(`the memory index contract: ${name}`, () => {
    it('matches a word, and a longer word it begins from three characters, and nothing shorter', () => {
      const index = fill(make(), fillers(10), [mem('a', { name: 'deploy' }), mem('b', { body: 'the deployment is slow' }), mem('c', { name: 'dependency' })]);
      expect(ids(index, 'deploy').sort(byId)).toEqual(['a', 'b']);
      expect(ids(index, 'deployment')).toEqual(['b']);
      expect(ids(index, 'dep').sort(byId)).toEqual(['a', 'b', 'c']);
      // Two characters match that word only: no word of the memories is exactly `de`.
      expect(ids(index, 'de')).toEqual([]);
      expect(ids(index, 'DEPLOY!').sort(byId)).toEqual(['a', 'b']);
      expect(ids(index, 'nothing here')).toEqual([]);
    });

    it('splits words the way SPEC 13.4 says and keeps a combining mark inside its word', () => {
      const index = fill(make(), fillers(5), [mem('a', { name: 'école-normale' }), mem('b', { body: 'ＦＵＬＬ width' })]);
      expect(ids(index, 'école')).toEqual(['a']);
      expect(ids(index, 'normale')).toEqual(['a']);
      // NFKC makes a full-width letter the ordinary one.
      expect(ids(index, 'full')).toEqual(['b']);
    });

    it('returns every readable memory for an empty query, and only those with every required tag when it has none but tags', () => {
      const index = fill(make(), [mem('a', { tags: ['x', 'y'] }), mem('b', { tags: ['x'] }), mine('c', { tags: ['x', 'y', 'z'] }), global('d')]);
      expect(ids(index, '').sort(byId)).toEqual(['a', 'b', 'c', 'd']);
      expect(ids(index, '   ').sort(byId)).toEqual(['a', 'b', 'c', 'd']);
      expect(ids(index, '', { tags: ['x', 'y'] }).sort(byId)).toEqual(['a', 'c']);
      expect(ids(index, '', { tags: ['q'] })).toEqual([]);
    });

    it('filters by type, kind, Global only, a reference and the session\'s rejections, and a filter changes no score', () => {
      const index = fill(make(), fillers(8), [
        mem('p', { name: 'topic', type: 'reference', references: [{ kind: 'path', value: 'a/b.ts' }] }),
        mine('m', { name: 'topic', type: 'feedback', projectId: P }),
        global('g', { name: 'topic', type: 'user' }),
      ]);
      const all = scores(index, 'topic');
      expect([...all.keys()].sort(byId)).toEqual(['g', 'm', 'p']);
      expect(ids(index, 'topic', { type: 'user' })).toEqual(['g']);
      expect(ids(index, 'topic', { kind: 'project' })).toEqual(['p']);
      expect(ids(index, 'topic', { kind: 'personal' }).sort(byId)).toEqual(['g', 'm']);
      expect(ids(index, 'topic', { globalOnly: true })).toEqual(['g']);
      expect(ids(index, 'topic', { reference: 'a/b.ts' })).toEqual(['p']);
      expect(ids(index, 'topic', { exclude: new Set(['m']) }).sort(byId)).toEqual(['g', 'p']);
      // What a filter leaves keeps the score it had without it.
      const only = scores(index, 'topic', { exclude: new Set(['m', 'g']) });
      expect(only.get('p')).toBe(all.get('p'));
    });

    it('ranks a name or tag match above a body match of the same word, also when the word is common in names and rare in bodies and the body repeats it', () => {
      const names = Array.from({ length: 20 }, (_, i) => mem(`n-${String(i).padStart(2, '0')}`, { name: `caching layer ${i}`, body: 'nothing else' }));
      const index = fill(make(), fillers(10), names, [
        mem('tagged', { name: 'other', tags: ['caching'] }),
        mem('stuffed', { name: 'other', body: Array.from({ length: 60 }, () => 'caching').join(' ') }),
        mem('resource', { name: 'other', resources: [{ name: 'r', description: '', content: Array.from({ length: 60 }, () => 'caching').join(' ') }] }),
      ]);
      const list = ids(index, 'caching');
      for (const above of [...names.map((n) => n.id), 'tagged']) {
        expect(before(list, above, 'stuffed'), `${above} above the body that repeats the word`).toBe(true);
        expect(before(list, above, 'resource'), `${above} above the resource that repeats it`).toBe(true);
      }
    });

    it('counts many words that begin with a query word as one, so stuffed words do not beat a name match', () => {
      const stuffed = Array.from({ length: 12 }, (_, i) => `stat${'abcdefghijkl'[i]}`).join(' ');
      const index = fill(make(), fillers(10), [mem('named', { name: 'state' }), mem('stuffed', { name: 'other', body: stuffed })]);
      expect(before(ids(index, 'stat'), 'named', 'stuffed')).toBe(true);
    });

    it('ranks an exact word above a longer word it begins in the same field', () => {
      const index = fill(make(), fillers(10), [mem('exact', { name: 'stat' }), mem('longer', { name: 'state' })]);
      expect(before(ids(index, 'stat'), 'exact', 'longer')).toBe(true);
      expect(ids(index, 'stat').sort(byId)).toEqual(['exact', 'longer']);
    });

    it('scores the same memory the same in two parts, and a memory the search may not return changes no score', () => {
      const text = { name: 'migration plan', body: 'move the tables before friday' };
      const alone = fill(make(), fillers(6), [mem('a', text), mem('b', { name: 'plan' })]);
      const before1 = scores(alone, 'migration plan');
      // The same text in the person's own part of the project scores as it does in the project's.
      const twice = fill(make(), fillers(6), [mem('a', text), mem('b', { name: 'plan' })]);
      twice.put(mine('a-own', text));
      const after = scores(twice, 'migration plan');
      expect(after.get('a-own')).toBe(after.get('a'));
      // Another person's memories, and another project's, are in parts this search does not read: they change no score.
      const noisy = fill(make(), fillers(6), [mem('a', text), mem('b', { name: 'plan' })]);
      for (let i = 0; i < 30; i++) {
        noisy.put(mem(`other-project-${i}`, { projectId: Q, name: 'migration plan migration plan', body: 'migration '.repeat(20) }));
        noisy.put(mem(`other-person-${i}`, { kind: 'personal', ownerId: 2, projectId: P, name: 'plan', body: 'plan plan' }));
      }
      expect(scores(noisy, 'migration plan')).toEqual(before1);
    });

    it('uses every word of a query of 12 or fewer, however common, and chooses among more by rarity', () => {
      const common = Array.from({ length: 30 }, (_, i) => mem(`c-${String(i).padStart(2, '0')}`, { name: `c${i}`, body: 'ubiquitous' }));
      const rare = Array.from({ length: 13 }, (_, i) => mem(`r-${String(i + 1).padStart(2, '0')}`, { name: `r${i}`, body: `rareword${String(i + 1).padStart(2, '0')}` }));
      const index = fill(make(), common, rare);
      // Two words, one of them held by more than half of the memories: both are used.
      expect(ids(index, 'ubiquitous rareword01')).toContain('c-00');
      expect(ids(index, 'ubiquitous rareword01')).toContain('r-01');
      // 14 distinct words that all match: the common one is passed over and the 12 rarest, the earlier first among equals, are used.
      const words = ['ubiquitous', ...rare.map((_, i) => `rareword${String(i + 1).padStart(2, '0')}`)];
      expect(words.length).toBeGreaterThan(MAX_QUERY_WORDS + 1);
      const found = new Set(ids(index, words.join(' ')));
      expect(found.has('r-12')).toBe(true);
      expect(found.has('r-13')).toBe(false);
      expect(found.has('c-00')).toBe(false);
      // Repeats count once and words that match nothing are dropped before there is anything to choose.
      expect(ids(index, `${words.slice(0, 10).join(' ')} ${words.slice(0, 10).join(' ')} nosuchwordanywhere1 nosuchwordanywhere2 nosuchwordanywhere3`)).toContain('r-09');
    });

    it('does not count a word that is only the beginning of longer words as the rarest when it matches many memories', () => {
      const many = Array.from({ length: 30 }, (_, i) => mem(`m-${String(i).padStart(2, '0')}`, { name: `m${i}`, body: 'concurrent' }));
      const rare = Array.from({ length: 12 }, (_, i) => mem(`r-${String(i + 1).padStart(2, '0')}`, { name: `r${i}`, body: `rareword${String(i + 1).padStart(2, '0')}` }));
      const index = fill(make(), many, rare);
      // `conc` is held by no memory as a whole word, but it begins `concurrent`, which more than half of the memories hold: it is common, and the 12 rare words are the ones used.
      const words = ['conc', ...rare.map((_, i) => `rareword${String(i + 1).padStart(2, '0')}`)];
      const found = new Set(ids(index, words.join(' ')));
      expect(found.has('r-12')).toBe(true);
      expect(found.has('m-00')).toBe(false);
    });

    it('lowers a memory that another memory of the same part supersedes, and not one that the edge comes from', () => {
      const text = { name: 'release process', body: 'tag then publish' };
      const index = fill(make(), fillers(6), [mem('old', text), mem('new', text), mem('other', { name: 'release process', body: 'tag then publish', projectId: Q })]);
      const equal = scores(index, 'release process');
      expect(equal.get('old')).toBe(equal.get('new'));
      index.link('new', 'old');
      const list = index.search(query('release process')).candidates;
      expect(before(list.map((c) => c.id), 'new', 'old')).toBe(true);
      expect(index.supersededBy('old')).toEqual(['new']);
      expect(index.supersededBy('new')).toEqual([]);
      // An edge from a memory the index does not hold, or one of another part, does not count.
      index.link('ghost', 'new');
      index.link('other', 'new');
      expect(index.supersededBy('new')).toEqual([]);
      expect(scores(index, 'release process').get('new')).toBe(equal.get('new'));
      index.unlink('new');
      expect(index.supersededBy('old')).toEqual([]);
      expect(scores(index, 'release process').get('old')).toBe(equal.get('old'));
    });

    it('moves a score by weight only within bounds, never hides a result, and fades with time', () => {
      const text = { name: 'tabs', body: 'use tabs' };
      const index = fill(make(), fillers(5), [mem('plain', text), mem('up', text), mem('down', text)]);
      const base = scores(index, 'tabs').get('plain')!;
      index.setWeight('up', { use: 0, vote: 10_000, at: T });
      index.setWeight('down', { use: 0, vote: -10_000, at: T });
      const moved = scores(index, 'tabs');
      expect(moved.get('up')! / base).toBeGreaterThan(1);
      expect(moved.get('up')! / base).toBeLessThanOrEqual(1.5 + 1e-9);
      expect(moved.get('down')! / base).toBeLessThan(1);
      expect(moved.get('down')! / base).toBeGreaterThanOrEqual(0.5 - 1e-9);
      expect(ids(index, 'tabs')).toContain('down');
      expect(ids(index, 'tabs')[0]).toBe('up');
      // A year later, with a half-life of 90 days, a weight that is not extreme is nearly gone.
      index.setWeight('up', { use: 0, vote: 10, at: T });
      const moved10 = scores(index, 'tabs');
      const later = scores(index, 'tabs', { at: T + 365 * DAY });
      expect(moved10.get('up')! / moved10.get('plain')!).toBeGreaterThan(1.2);
      expect(Math.abs(later.get('up')! / later.get('plain')! - 1)).toBeLessThan(0.1);
      expect(index.weightAt('up', T)).toBeGreaterThan(index.weightAt('up', T + 90 * DAY));
      // What uses alone can add is capped, and a use does not index the text again.
      index.setWeight('plain', { use: 1000, vote: 0, at: T });
      expect(index.weightAt('plain', T)).toBeLessThanOrEqual(10);
      const postings = index.stats().postings;
      index.setWeight('plain', { use: 5, vote: 3, at: T + 1 });
      expect(index.stats().postings).toBe(postings);
      index.forgetWeight('plain');
      expect(index.weightAt('plain', T)).toBe(0);
    });

    it('removes a memory and every word only it held, and keeps its weight until it is forgotten', () => {
      const index = fill(make(), fillers(5), [mem('a', { name: 'unique-aardvark' }), mem('b', { name: 'plain' })]);
      index.setWeight('a', { use: 0, vote: 4, at: T });
      expect(ids(index, 'aardvark')).toEqual(['a']);
      const postings = index.stats().postings;
      index.remove('a');
      expect(ids(index, 'aardvark')).toEqual([]);
      expect(index.revOf('a')).toBeUndefined();
      expect(index.stats().postings).toBeLessThan(postings);
      expect(index.stats().memories).toBe(6);
      expect(index.weightAt('a', T)).toBeGreaterThan(0);
      // Removing what is not there is nothing.
      index.remove('a');
      expect(index.stats().memories).toBe(6);
    });

    it('replaces a memory by a higher change counter, ignores an older one, and moves it between parts', () => {
      const index = make();
      expect(index.put(mem('a', { name: 'first', rev: 2 }))).toBe(true);
      expect(index.put(mem('a', { name: 'older', rev: 1 }))).toBe(false);
      expect(index.put(mem('a', { name: 'same', rev: 2 }))).toBe(false);
      expect(ids(index, 'first')).toEqual(['a']);
      expect(ids(index, 'older')).toEqual([]);
      expect(index.put(mem('a', { name: 'second', rev: 3 }))).toBe(true);
      expect(ids(index, 'first')).toEqual([]);
      expect(ids(index, 'second')).toEqual(['a']);
      expect(index.revOf('a')).toBe(3);
      // The check against the store may put a lower counter back by force.
      expect(index.put(mem('a', { name: 'forced', rev: 1 }), { force: true })).toBe(true);
      expect(ids(index, 'forced')).toEqual(['a']);
      // A move from the person's Global memories to a project leaves the part it was in.
      index.put(global('g', { name: 'travelling', rev: 1 }));
      expect(ids(index, 'travelling', { reader: { personId: 1, projectId: null, memberOf: [] } })).toEqual(['g']);
      index.put(mine('g', { name: 'travelling', rev: 2, projectId: Q }));
      expect(ids(index, 'travelling', { reader: { personId: 1, projectId: null, memberOf: [] } })).toEqual([]);
      expect(ids(index, 'travelling', { reader: { personId: 1, projectId: Q, memberOf: [] } })).toEqual(['g']);
      expect(index.revs().get('g')).toBe(2);
    });

    it('puts equal scores in one order: the most recently changed first, then the id', () => {
      const index = fill(make(), fillers(5), [mem('b', { name: 'same', updatedAt: T }), mem('a', { name: 'same', updatedAt: T }), mem('c', { name: 'same', updatedAt: T + 1 }), mem('d', { name: 'same', updatedAt: T - 1 })]);
      expect(ids(index, 'same')).toEqual(['c', 'a', 'b', 'd']);
      // With no query word every memory scores alike, and the order is the same one.
      const everyone = index.search(query('')).candidates;
      expect(everyone.map((c) => c.id)).toEqual([...everyone].sort((x, y) => y.changed - x.changed || (x.id < y.id ? -1 : 1)).map((c) => c.id));
    });

    it('returns every result once, in order, over pages of any size, on an unchanged index', () => {
      const index = fill(make(), Array.from({ length: 23 }, (_, i) => mem(`p-${String(i).padStart(2, '0')}`, { name: i % 2 ? 'page topic' : 'topic', updatedAt: T + (i % 5) })), fillers(4));
      const whole = index.search(query('topic')).candidates;
      expect(whole).toHaveLength(23);
      for (const size of [1, 2, 7, 10, 50]) {
        const seen: string[] = [];
        let after: IndexQuery['after'];
        for (;;) {
          const page = index.search(query('topic', { limit: size, ...(after ? { after } : {}) }));
          seen.push(...page.candidates.map((c) => c.id));
          if (!page.more) break;
          const last = page.candidates[page.candidates.length - 1]!;
          after = { score: last.score, changed: last.changed, id: last.id };
        }
        expect(seen, `pages of ${size}`).toEqual(whole.map((c) => c.id));
      }
      // A page that ends the list says so, and one past the end is empty.
      const end = whole[whole.length - 1]!;
      expect(index.search(query('topic', { after: { score: end.score, changed: end.changed, id: end.id } }))).toEqual({ candidates: [], more: false });
    });

    it('reads whole parts along the access rules and no others', () => {
      const index = fill(make(), [
        mem('project', { name: 'shared' }),
        mem('other-project', { name: 'shared', projectId: Q }),
        mine('mine-here', { name: 'shared' }),
        mine('mine-there', { name: 'shared', projectId: Q }),
        global('mine-global', { name: 'shared' }),
        mem('theirs-here', { name: 'shared', kind: 'personal', ownerId: 2, projectId: P }),
        mem('theirs-global', { name: 'shared', kind: 'personal', ownerId: 2, projectId: null }),
      ]);
      const read = (reader: BrainReader): string[] => ids(index, 'shared', { reader }).sort(byId);
      // A member's agent: the project's, the person's own of that project, their Global.
      expect(read({ personId: 1, projectId: P, memberOf: [P] })).toEqual(['mine-global', 'mine-here', 'project']);
      // Not a member, or no longer one: the person's own of that project, their Global.
      expect(read({ personId: 1, projectId: P, memberOf: [] })).toEqual(['mine-global', 'mine-here']);
      // A session of another project, whatever the person is a member of, reads that project only.
      expect(read({ personId: 1, projectId: Q, memberOf: [Q] })).toEqual(['mine-global', 'mine-there', 'other-project']);
      // A session with no project: their Global.
      expect(read({ personId: 1, projectId: null, memberOf: [] })).toEqual(['mine-global']);
      // The person in the console: their own of every project, their Global, and every project they are a member of.
      expect(read({ personId: 1, projectId: null, memberOf: [P, Q], console: true })).toEqual(['mine-global', 'mine-here', 'mine-there', 'other-project', 'project']);
      expect(read({ personId: 1, projectId: null, memberOf: [P], console: true })).toEqual(['mine-global', 'mine-here', 'mine-there', 'project']);
      expect(read({ personId: 2, projectId: P, memberOf: [P] })).toEqual(['project', 'theirs-global', 'theirs-here']);
      expect(read({ personId: 3, projectId: P, memberOf: [] })).toEqual([]);
    });

    it('holds an edge only between the memories it names, and says what it holds', () => {
      const index = fill(make(), [mem('a', { name: 'x' }), mem('b', { name: 'x' })]);
      index.link('a', 'b');
      index.link('a', 'b');
      expect(index.links()).toEqual([{ fromId: 'a', toId: 'b' }]);
      index.remove('a');
      expect(index.links()).toEqual([]);
      expect(index.supersededBy('b')).toEqual([]);
    });

    it('is empty after a clear, with no memory, word, edge or weight left', () => {
      const index = fill(make(), fillers(3), [mem('a', { name: 'word' })]);
      index.link('a', 'filler-000');
      index.setWeight('a', { use: 1, vote: 1, at: T });
      index.clear();
      expect(index.stats()).toEqual({ memories: 0, postings: 0, capped: 0, trimmed: 0 });
      expect(index.links()).toEqual([]);
      expect(index.weightAt('a', T)).toBe(0);
      expect(ids(index, '')).toEqual([]);
    });
  });
}
