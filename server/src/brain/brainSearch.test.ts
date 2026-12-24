// The brain's search service (#1399, SPEC 13.4): built from the store with a wait while it builds, updated in the request that wrote, re-checked through `Storage` page by page, checked against the store, and clean of a purged memory
// (SPEC 13.9). The adapters are compared in `searchContract.ts`; this runs on the default one.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import type { BrainActor, BrainContentIn, BrainReader } from '../storage/brainRows.js';
import type { BrainStore, Storage } from '../storage/types.js';
import { BrainSearch, IndexingError, PAGE_MAX } from './brainSearch.js';
import { SearchableMapIndex } from './memoryIndex.js';
import type { Logger } from '../logging/logger.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };
const open: Storage[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});

const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: '', body: '', tags: [], resources: [], ...over });

async function setup() {
  const storage = openSqliteStorage(':memory:', T0);
  open.push(storage);
  const ed = (await storage.people.createPerson('ed', [], T0)).person;
  const alpha = await storage.projects.create('alpha', T0);
  const lines: { event: string; fields: unknown }[] = [];
  const logger = { debug: () => {}, info: (event: string, _m: string, fields?: unknown) => lines.push({ event, fields }), warn: (event: string, _m: string, fields?: unknown) => lines.push({ event, fields }), error: (event: string, _m: string, fields?: unknown) => lines.push({ event, fields }), log: () => {}, isEnabled: () => true } as unknown as Logger;
  let now = T0 + 1000;
  const search = new BrainSearch(storage.brain, logger, () => now);
  const member: BrainReader = { personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] };
  const personal = (name: string, over: Partial<BrainContentIn> = {}, projectId: number | null = alpha.id) =>
    storage.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId, content: text(name, projectId === null ? { type: 'user', ...over } : over), author: AGENT }, ++now);
  const project = (name: string, over: Partial<BrainContentIn> = {}) => storage.brain.createMemory({ kind: 'project', projectId: alpha.id, content: text(name, { type: 'project', ...over }), author: AGENT }, ++now);
  const names = async (reader: BrainReader, query: string, extra: Partial<Parameters<BrainSearch['search']>[1]> = {}) => (await search.search(reader, { query, ...extra })).items.map((i) => i.name);
  return { storage, ed, alpha, search, logger, member, personal, project, names, lines, tick: () => ++now };
}

describe('building', () => {
  it('says indexing until the first build is done, builds from the store in steps, and says what it holds', async () => {
    const t = await setup();
    for (let i = 0; i < 250; i++) await t.personal(`memory ${i}`, { body: `body ${i}` });
    await expect(t.search.search(t.member, { query: 'memory' })).rejects.toBeInstanceOf(IndexingError);
    expect(t.search.status().state).toBe('idle');
    const started = t.search.start();
    expect(t.search.status().state).toBe('building');
    // While it builds, a search is told to wait, and a write is not held up.
    await expect(t.search.search(t.member, { query: 'memory' })).rejects.toMatchObject({ retryAfter: 5 });
    await started;
    expect(t.search.status()).toMatchObject({ state: 'ready', memories: 250, capped: 0, trimmed: 0 });
    expect((await t.search.search(t.member, { query: 'memory', limit: 50 })).items).toHaveLength(50);
    expect(t.lines.find((l) => l.event === 'brain.index_built')?.fields).toMatchObject({ memories: 250 });
    t.search.stop();
  });

  it('reads again what was written while it built', async () => {
    const t = await setup();
    await t.personal('before the build');
    const started = t.search.start();
    const during = await t.personal('during the build');
    await started;
    expect(await t.names(t.member, 'during')).toEqual(['during the build']);
    expect(during.state).toBe('active');
    t.search.stop();
  });

  it('keeps saying indexing and tries again when the build fails', async () => {
    const t = await setup();
    const broken: BrainStore = { ...t.storage.brain, indexBatch: () => Promise.reject(new Error('the store went away')) };
    const search = new BrainSearch(broken, undefined);
    await expect(search.start()).rejects.toThrow('the store went away');
    await expect(search.search(t.member, { query: 'x' })).rejects.toBeInstanceOf(IndexingError);
    search.stop();
  });
});

describe('a write is found in the request that made it', () => {
  it('finds a saved memory a moment later, a new version, a moved one, and not a trashed one', async () => {
    const t = await setup();
    await t.search.start();
    const m = await t.personal('first name', { body: 'alpha text' });
    expect(await t.names(t.member, 'alpha')).toEqual(['first name']);
    const saved = await t.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('first name', { body: 'beta text' }), author: AGENT }, t.tick());
    expect(await t.names(t.member, 'alpha')).toEqual([]);
    expect(await t.names(t.member, 'beta')).toEqual(['first name']);
    await t.storage.brain.moveMemory(m.id, null, t.tick());
    expect(await t.names({ personId: t.ed.id, projectId: null, memberOf: [] }, 'beta')).toEqual(['first name']);
    await t.storage.brain.trashMemory(m.id, ADMIN, t.tick());
    expect(await t.names(t.member, 'beta')).toEqual([]);
    await t.storage.brain.restoreMemory(m.id, t.tick());
    expect(await t.names({ personId: t.ed.id, projectId: null, memberOf: [] }, 'beta')).toEqual(['first name']);
    expect(saved.changed).toBe(true);
    t.search.stop();
  });

  it('marks a memory another supersedes, and stops when the edge goes', async () => {
    const t = await setup();
    await t.search.start();
    const a = await t.personal('release steps', { body: 'tag it' });
    const b = await t.personal('release steps again', { body: 'tag it' });
    const edge = await t.storage.brain.addEdge({ kind: 'supersedes', fromId: b.id, toId: a.id, by: ADMIN }, t.tick());
    const marked = (await t.search.search(t.member, { query: 'release' })).items;
    expect(marked.map((i) => [i.name, i.supersededBy])).toEqual([['release steps again', []], ['release steps', [b.id]]]);
    await t.storage.brain.removeEdge(edge.id);
    expect((await t.search.search(t.member, { query: 'release' })).items.every((i) => i.supersededBy.length === 0)).toBe(true);
    t.search.stop();
  });

  it('keeps a person off a result the store would not show them, whatever the index holds', async () => {
    const t = await setup();
    await t.search.start();
    await t.project('shared fact', { body: 'visible to members' });
    const logged = t.lines.length;
    // The person leaves the project: the index still has its part, and the store refuses each candidate.
    const stale: BrainReader = { ...t.member, memberOf: [] };
    const reader = { ...stale, projectId: t.alpha.id };
    expect(await t.names(t.member, 'shared')).toEqual(['shared fact']);
    // A reader the index lets in (a member) whom the store does not (read through a changed rule) gets nothing.
    const refusing = new BrainSearch({ ...t.storage.brain, readableSummaries: () => Promise.resolve([]) }, undefined, undefined, t.search.index);
    // The index of `t.search` is shared, and the new service is ready by being given a built one.
    await refusing.start();
    expect(reader.memberOf).toEqual([]);
    expect(await t.names(reader, 'shared')).toEqual([]);
    expect(t.lines.length).toBeGreaterThanOrEqual(logged);
    refusing.stop();
    t.search.stop();
  });
});

describe('a search page', () => {
  it('pins the query time in its cursor, returns every result once, caps a page, and refuses a cursor it did not give', async () => {
    const t = await setup();
    for (let i = 0; i < 23; i++) await t.personal(`topic ${i}`, { body: 'topic' });
    await t.search.start();
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < 10; n++) {
      const page = await t.search.search(t.member, { query: 'topic', limit: 10, ...(cursor ? { cursor } : {}) });
      seen.push(...page.items.map((i) => i.name));
      if (!page.more) {
        expect(page.cursor).toBeNull();
        break;
      }
      cursor = page.cursor!;
    }
    expect(seen).toHaveLength(23);
    expect(new Set(seen).size).toBe(23);
    expect((await t.search.search(t.member, { query: 'topic', limit: 1000 })).items).toHaveLength(PAGE_MAX < 23 ? PAGE_MAX : 23);
    expect((await t.search.search(t.member, { query: 'topic', limit: 0 })).items).toHaveLength(1);
    for (const bad of ['not a cursor', 'e30', Buffer.from('{"t":1,"s":"x"}').toString('base64url'), 'x'.repeat(400)]) await expect(t.search.search(t.member, { query: 'topic', cursor: bad })).rejects.toMatchObject({ code: 'invalid' });
    t.search.stop();
  });

  it('carries the summary and no body or resource content, with the weight and the filters', async () => {
    const t = await setup();
    await t.personal('with parts', { description: 'the summary', body: 'SECRET BODY words', tags: ['a', 'b'], resources: [{ name: 'res', description: 'one line', content: 'SECRET CONTENT' }] });
    await t.search.start();
    t.search.index.setWeight((await t.search.search(t.member, { query: 'summary' })).items[0]!.id, { use: 0, vote: 3, at: T0 });
    const page = await t.search.search(t.member, { query: 'summary', tags: ['a'], type: 'feedback', kind: 'personal', reference: 'none' });
    expect(page.items).toEqual([]);
    const items = (await t.search.search(t.member, { query: 'summary words secret', tags: ['a', 'b'], kind: 'personal', exclude: new Set() })).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ name: 'with parts', description: 'the summary', tags: ['a', 'b'], resources: [{ name: 'res', description: 'one line' }], supersededBy: [] });
    expect(items[0]!.weight).toBeGreaterThan(0);
    expect(JSON.stringify(items)).not.toContain('SECRET');
    expect(await t.names(t.member, 'summary', { exclude: new Set([items[0]!.id]) })).toEqual([]);
    expect(await t.names(t.member, 'summary', { globalOnly: true })).toEqual([]);
    t.search.stop();
  });

  it('logs counts only, never a query or a memory', async () => {
    const t = await setup();
    await t.personal('findable thing', { body: 'private words' });
    await t.search.start();
    await t.names(t.member, 'distinctivequerytext');
    expect(JSON.stringify(t.lines)).not.toMatch(/distinctivequerytext|private words|findable/);
    t.search.stop();
  });
});

describe('the check against the store', () => {
  it('finds nothing wrong in a correct index, and puts right a memory the index missed, held wrongly or held and gone', async () => {
    const t = await setup();
    const a = await t.personal('kept', { body: 'alpha' });
    const b = await t.personal('trashed behind its back', { body: 'beta' });
    await t.search.start();
    expect(await t.search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    // A write that did not reach the index: made with the listener off.
    t.search.stop();
    await t.storage.brain.trashMemory(b.id, ADMIN, t.tick());
    const c = await t.personal('missed', { body: 'gamma' });
    await t.storage.brain.saveMemory(a.id, { version: a.versionId!, content: text('kept', { body: 'delta' }), author: AGENT }, t.tick());
    await t.storage.brain.addEdge({ kind: 'supersedes', fromId: c.id, toId: a.id, by: ADMIN }, t.tick());
    // The index still holds it, and the re-check through the store refuses it, so it is not shown.
    expect(await t.names(t.member, 'beta')).toEqual([]);
    expect(t.search.index.revOf(b.id)).toBeDefined();
    expect(await t.search.check()).toEqual({ mismatched: 2, extra: 1, edges: 2, rebuilt: false });
    expect(await t.names(t.member, 'beta')).toEqual([]);
    expect(await t.names(t.member, 'gamma')).toEqual(['missed']);
    expect(await t.names(t.member, 'delta')).toEqual(['kept']);
    expect((await t.search.search(t.member, { query: 'delta' })).items[0]!.supersededBy).toEqual([c.id]);
    expect(await t.search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    expect(t.lines.some((l) => l.event === 'brain.index_drift')).toBe(true);
  });

  it('does nothing while the index builds, and starts a check when an update fails', async () => {
    const t = await setup();
    expect(await t.search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    await t.search.start();
    const m = await t.personal('one');
    // The next re-read fails; the write still succeeds, the failure is logged, and the check puts it right.
    const real = t.storage.brain.indexedMemory;
    let fail = true;
    t.storage.brain.indexedMemory = (id: string) => (fail ? Promise.reject(new Error('read failed')) : real(id));
    await t.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('one', { body: 'later words' }), author: AGENT }, t.tick());
    fail = false;
    expect(t.lines.some((l) => l.event === 'brain.index_update_failed')).toBe(true);
    await t.search.check();
    expect(await t.names(t.member, 'later')).toEqual(['one']);
    t.search.stop();
  });

  it('rebuilds with the banner when very many memories differ', async () => {
    const t = await setup();
    // A store that tells no one of a write, so the index misses all of them.
    const deaf: BrainStore = { ...t.storage.brain, onChange: () => () => undefined };
    const search = new BrainSearch(deaf, undefined, () => T0 + 5000);
    await search.start();
    for (let i = 0; i < 520; i++) await t.personal(`missed ${i}`);
    const out = await search.check();
    expect(out).toMatchObject({ mismatched: 520, rebuilt: true });
    await search.rebuild();
    expect(search.status().memories).toBe(520);
    search.stop();
  });
});

describe('a purge for an exposed secret (SPEC 13.9, #1399)', () => {
  it('leaves no search result, no tag, no count and no index part holding anything of the purged memory, in the same request', async () => {
    const t = await setup();
    const index = new SearchableMapIndex();
    const search = new BrainSearch(t.storage.brain, undefined, () => T0 + 5000, index);
    const keep = await t.personal('keeper', { body: 'ordinary words', tags: ['common'] });
    const secretOwn = await t.personal('leak own', { body: 'hunter2zeta password', tags: ['common', 'leaky-tag'], resources: [{ name: 'leaky', description: 'leaky desc', content: 'hunter2zeta in a resource' }] });
    const secretGlobal = await t.personal('leak global', { body: 'hunter2zeta again', tags: ['leaky-tag'] }, null);
    const secretProject = await t.project('leak project', { body: 'hunter2zeta once more', tags: ['leaky-tag', 'common'] });
    await search.start();
    const consoleReader: BrainReader = { personId: t.ed.id, projectId: null, memberOf: [t.alpha.id], console: true };
    const global: BrainReader = { personId: t.ed.id, projectId: null, memberOf: [] };
    const readers = [t.member, global, consoleReader, { ...t.member, memberOf: [] }];
    const found = async () => (await Promise.all(readers.map((r) => search.search(r, { query: 'hunter2zeta leaky password' })))).flatMap((p) => p.items.map((i) => i.id));
    expect(new Set(await found())).toEqual(new Set([secretOwn.id, secretGlobal.id, secretProject.id]));
    expect((await search.tags(consoleReader)).find((c) => c.tag === 'leaky-tag')?.count).toBe(3);
    const before = index.stats();
    expect(before.memories).toBe(4);
    for (const secret of [secretOwn, secretGlobal, secretProject]) await t.storage.brain.purgeExposedSecret(secret.id, ADMIN, T0 + 6000);
    // The index no longer holds them, nor a word only they held, and every part the readers read is empty of them.
    expect(await found()).toEqual([]);
    expect(index.stats().memories).toBe(1);
    expect(index.revOf(secretOwn.id)).toBeUndefined();
    expect(index.revOf(keep.id)).toBeDefined();
    expect(index.stats().postings).toBeLessThan(before.postings);
    for (const word of ['hunter2zeta', 'password', 'leaky', 'leaky-tag', 'resource']) {
      for (const r of readers) expect((await search.search(r, { query: word })).items, `${word}`).toEqual([]);
    }
    // Nothing of them is listed in the tags or counted.
    for (const r of readers) expect((await search.tags(r)).map((c) => c.tag)).not.toContain('leaky-tag');
    expect((await search.tags(consoleReader)).find((c) => c.tag === 'common')?.count).toBe(1);
    // An empty query lists every memory of every part a reader reads: only the keeper is left, and the check agrees with the store.
    expect((await search.search(consoleReader, { query: '' })).items.map((i) => i.id)).toEqual([keep.id]);
    expect(await search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    // The same holds when the index is built again from the store.
    await search.rebuild();
    expect(index.stats().memories).toBe(1);
    search.stop();
  });
});

describe('a build that fails, and a page the store keeps refusing (#1399)', () => {
  it('says indexing after a failed build, tries again after 30 seconds on its own and is ready when the store answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = await setup();
      await t.personal('survives', { body: 'rebuilt later' });
      let down = true;
      const flaky: BrainStore = { ...t.storage.brain, indexBatch: (after, limit) => (down ? Promise.reject(new Error('the store went away')) : t.storage.brain.indexBatch(after, limit)) };
      const search = new BrainSearch(flaky, undefined, () => T0 + 5000);
      await expect(search.start()).rejects.toThrow('the store went away');
      expect(search.status().state).toBe('building');
      await expect(search.search(t.member, { query: 'rebuilt' })).rejects.toBeInstanceOf(IndexingError);
      // Before 30 seconds nothing is tried again; the store is back, and at 30 seconds the build runs and finishes.
      await vi.advanceTimersByTimeAsync(29_000);
      expect(search.status().state).toBe('building');
      down = false;
      await vi.advanceTimersByTimeAsync(1_000);
      await vi.waitFor(() => expect(search.status().state).toBe('ready'));
      expect((await search.search(t.member, { query: 'rebuilt' })).items.map((i) => i.name)).toEqual(['survives']);
      search.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads at most three pages to fill one, counts what the store refused, and says there may be more', async () => {
    const t = await setup();
    for (let i = 0; i < 40; i++) await t.personal(`topic ${i}`, { body: 'topic' });
    let calls = 0;
    const refusing: BrainStore = { ...t.storage.brain, readableSummaries: () => (calls++, Promise.resolve([])) };
    const search = new BrainSearch(refusing, t.logger, () => T0 + 5000);
    await search.start();
    calls = 0;
    const page = await search.search(t.member, { query: 'topic', limit: 5 });
    expect(page.items).toEqual([]);
    expect(calls).toBe(3);
    expect(page.more).toBe(true);
    expect(page.cursor).not.toBeNull();
    expect(t.lines.find((l) => l.event === 'brain.search_refused')?.fields).toEqual({ refused: 18 });
    search.stop();
  });

  it('names the memory that supersedes another, checked through the store', async () => {
    const t = await setup();
    const a = await t.personal('old way', { body: 'process' });
    const b = await t.personal('new way', { body: 'process' });
    await t.search.start();
    await t.storage.brain.addEdge({ kind: 'supersedes', fromId: b.id, toId: a.id, by: ADMIN }, t.tick());
    expect((await t.search.search(t.member, { query: 'process' })).items.find((i) => i.id === a.id)!.supersededBy).toEqual([b.id]);
    t.search.stop();
  });
});

describe('the build and the check work through a store that answers in small pages (#1399)', () => {
  it('reads every page of edges and counters, and gives the event loop a turn when a slice runs long', async () => {
    const t = await setup();
    const a = await t.personal('first', { body: 'pages' });
    const b = await t.personal('second', { body: 'pages' });
    const c = await t.personal('third', { body: 'pages' });
    await t.storage.brain.addEdge({ kind: 'supersedes', fromId: b.id, toId: a.id, by: ADMIN }, t.tick());
    await t.storage.brain.addEdge({ kind: 'supersedes', fromId: c.id, toId: b.id, by: ADMIN }, t.tick());
    const everything = async <T,>(read: (after: number, limit: number) => Promise<{ items: T[]; next: number | null }>): Promise<T[]> => {
      const all: T[] = [];
      for (let after = 0, done = false; !done; ) {
        const page = await read(after, 200);
        all.push(...page.items);
        if (page.next === null) done = true;
        else after = page.next;
      }
      return all;
    };
    const edges = await everything((x, y) => t.storage.brain.supersedesEdges(x, y));
    const revs = await everything((x, y) => t.storage.brain.indexRevs(x, y));
    const small: BrainStore = {
      ...t.storage.brain,
      supersedesEdges: (after) => Promise.resolve({ items: edges.slice(after, after + 1), next: after + 1 < edges.length ? after + 1 : null }),
      indexRevs: (after) => Promise.resolve({ items: revs.slice(after, after + 1), next: after + 1 < revs.length ? after + 1 : null }),
    };
    // A clock that moves 30 ms on every read makes every slice long, so the build yields after each memory.
    let clock = 0;
    const now = vi.spyOn(Date, 'now').mockImplementation(() => (clock += 30));
    const search = new BrainSearch(small, undefined, () => T0 + 5000);
    await search.start();
    now.mockRestore();
    expect(search.status().memories).toBe(3);
    expect(search.index.links()).toHaveLength(2);
    expect(await search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    search.stop();
  });
});

describe('review fixes (#1399)', () => {
  it('reports no drift after an edit to a memory that supersedes one now in the trash, even from a store that still lists the edge', async () => {
    const t = await setup();
    const a = await t.personal('newer way', { body: 'steps' });
    const b = await t.personal('older way', { body: 'steps' });
    await t.storage.brain.addEdge({ kind: 'supersedes', fromId: a.id, toId: b.id, by: ADMIN }, t.tick());
    // The store's own list leaves out an edge to a memory in the trash; this one lists it, as a store that has not applied the rule would.
    const listing: BrainStore = { ...t.storage.brain, edgesOf: async (id) => (id === a.id ? ([{ id: 'e1', kind: 'supersedes', fromId: a.id, toId: b.id }] as never) : t.storage.brain.edgesOf(id)) };
    const search = new BrainSearch(listing, undefined, () => T0 + 5000);
    await search.start();
    await t.storage.brain.trashMemory(b.id, ADMIN, t.tick());
    await t.storage.brain.saveMemory(a.id, { version: a.versionId!, content: text('newer way', { body: 'steps and more' }), author: AGENT }, t.tick());
    expect(search.index.links()).toEqual([]);
    expect(await search.check()).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
    search.stop();
  });

  it('runs one check and one retry when one memory cannot be read again, and not a check after a check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const t = await setup();
      const m = await t.personal('unreadable', { body: 'words' });
      const real = t.storage.brain.indexedMemory.bind(t.storage.brain);
      const calls: string[] = [];
      const broken: BrainStore = { ...t.storage.brain, indexedMemory: (id: string) => (calls.push(id), id === m.id ? Promise.reject(new Error('cannot read')) : real(id)), onChange: (l) => t.storage.brain.onChange(l) };
      const search = new BrainSearch(broken, t.logger, () => T0 + 5000);
      await search.start();
      calls.length = 0;
      await t.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('unreadable', { body: 'more words' }), author: AGENT }, t.tick());
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
      // The write's own re-read, and the one check it started: two reads, then quiet.
      expect(calls).toEqual([m.id, m.id]);
      expect(t.lines.filter((l) => l.event === 'brain.index_update_failed')).toHaveLength(2);
      // The timer's next check tries again, once.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
      expect(calls).toEqual([m.id, m.id, m.id]);
      search.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers with the first 200 of the memories that supersede a result, when more than 200 do', async () => {
    const t = await setup();
    const old = await t.personal('old rule', { body: 'zyxquux' });
    for (let i = 0; i < 205; i++) {
      const n = await t.personal(`new rule ${i}`, { body: 'other' });
      await t.storage.brain.addEdge({ kind: 'supersedes', fromId: n.id, toId: old.id, by: ADMIN }, t.tick());
    }
    await t.search.start();
    const page = await t.search.search(t.member, { query: 'zyxquux' });
    expect(page.items.map((i) => i.name)).toEqual(['old rule']);
    expect(page.items[0]!.supersededBy).toHaveLength(200);
    t.search.stop();
  });

  it('puts the writes that arrive while the build re-reads what changed behind that re-read', async () => {
    const t = await setup();
    const a = await t.personal('first', { body: 'one' });
    const b = await t.personal('second', { body: 'two' });
    const real = t.storage.brain.indexedMemory.bind(t.storage.brain);
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow: BrainStore = {
      ...t.storage.brain,
      indexedMemory: async (id: string) => {
        calls.push(id);
        if (id === a.id && calls.filter((c) => c === a.id).length === 1) await gate;
        return real(id);
      },
    };
    const search = new BrainSearch(slow, undefined, () => T0 + 5000);
    const started = search.start();
    // A write during the build is held for the re-read after it.
    await t.storage.brain.saveMemory(a.id, { version: a.versionId!, content: text('first', { body: 'one again' }), author: AGENT }, t.tick());
    await vi.waitFor(() => expect(calls).toEqual([a.id]));
    // The build is done and is re-reading `a`; a write to `b` now waits for it.
    expect(search.status().state).toBe('ready');
    const writing = t.storage.brain.saveMemory(b.id, { version: b.versionId!, content: text('second', { body: 'two again' }), author: AGENT }, t.tick());
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
    expect(calls).toEqual([a.id]);
    release();
    await started;
    await writing;
    expect(calls).toEqual([a.id, b.id]);
    search.stop();
  });

  it('is final when it is stopped: a build ends at its next step and a failed one arms no retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const t = await setup();
      for (let i = 0; i < 150; i++) await t.personal(`m ${i}`);
      let search!: BrainSearch;
      let batches = 0;
      const stopping: BrainStore = { ...t.storage.brain, indexBatch: (after, limit) => (batches++, search.stop(), t.storage.brain.indexBatch(after, limit)) };
      search = new BrainSearch(stopping, undefined, () => T0 + 5000);
      await search.start();
      expect(batches).toBe(1);
      expect(search.status().state).toBe('building');
      expect(search.status().memories).toBe(0);
      // A build that fails after the stop is not tried again.
      let tries = 0;
      const failing: BrainStore = { ...t.storage.brain, indexBatch: () => (tries++, search2.stop(), Promise.reject(new Error('gone'))) };
      const search2 = new BrainSearch(failing, undefined, () => T0 + 5000);
      await expect(search2.start()).rejects.toThrow('gone');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(tries).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('weights (#1400)', () => {
  it('ranks a memory that was voted up first without reading its text again, and by the amounts the Admin set, and a vote made while it builds counts when it is done', async () => {
    const t = await setup();
    const a = await t.personal('tabs alpha', { body: 'tabs' });
    const b = await t.personal('tabs beta', { body: 'tabs' });
    const during = t.personal('tabs gamma', { body: 'tabs' });
    await t.search.start();
    await during;
    expect((await t.names(t.member, 'tabs'))[0]).toBe('tabs gamma');
    const reads = vi.spyOn(t.storage.brain, 'indexedMemory');
    await t.storage.brain.castVote({ memoryId: b.id, personId: t.ed.id, agent: null, reason: 'up' }, t.tick());
    expect((await t.names(t.member, 'tabs'))[0]).toBe('tabs beta');
    expect(reads).not.toHaveBeenCalled();
    // A bigger downvote, set by the Admin, sinks it below the others.
    await t.storage.brain.castVote({ memoryId: b.id, personId: t.ed.id, agent: null, reason: 'wrong' }, t.tick());
    expect((await t.names(t.member, 'tabs')).at(-1)).toBe('tabs beta');
    expect((await t.storage.brain.setWeightSettings({ up: 10 }, t.tick())).ok).toBe(true);
    await t.storage.brain.castVote({ memoryId: a.id, personId: t.ed.id, agent: null, reason: 'up' }, t.tick());
    expect((await t.names(t.member, 'tabs'))[0]).toBe('tabs alpha');
    t.search.stop();
  });

  it('notes a vote that comes while the index builds, and reads it again when the build is done', async () => {
    const t = await setup();
    const a = await t.personal('tabs alpha', { body: 'tabs' });
    await t.personal('tabs beta', { body: 'tabs' });
    const started = t.search.start();
    await t.storage.brain.castVote({ memoryId: a.id, personId: t.ed.id, agent: null, reason: 'up' }, t.tick());
    await started;
    expect((await t.names(t.member, 'tabs'))[0]).toBe('tabs alpha');
    t.search.stop();
  });
});
