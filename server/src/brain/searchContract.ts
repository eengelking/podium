// The differential case of the brain's search (#1399, SPEC 13.9): the same fixtures are loaded through every adapter, the index is built from each store, and the same searches must return the same memories in the same order, with the
// same pages and the same tags. No adapter is the reference for another (`sameOnAll`). The search is one engine over the store's own reads, so a difference is a store that answered differently: an order, a collation, a state, a rule of access.
// It runs from `storage/contract.ts`, over every registered adapter, beside the cases of the store's own methods.
import { expect, it } from 'vitest';
import { sameOnAll, type Openers, type Scenario } from '../storage/contractSame.js';
import type { BrainActor, BrainContentIn, BrainReader } from '../storage/brainRows.js';
import type { Storage } from '../storage/types.js';
import { BrainSearch, IndexingError } from './brainSearch.js';

const T0 = 1_800_000_000_000;
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };

const text = (name: string, over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'feedback', name, description: '', body: '', tags: [], resources: [], ...over });

/** The scenario: a few people and projects, memories of every kind of text, a search over each kind of reader, and the memories changed while the index is up. */
const scenario: Scenario = async (s: Storage, rec) => {
  const ed = (await s.people.createPerson('ed', [], T0)).person;
  const dana = (await s.people.createPerson('dana', [], T0)).person;
  const alpha = await s.projects.create('alpha', T0);
  const beta = await s.projects.create('beta', T0);
  const names = new Map<string, string>();
  let now = T0;
  const make = async (kind: 'personal' | 'project', owner: number | null, projectId: number | null, name: string, over: Partial<BrainContentIn> = {}): Promise<string> => {
    now += 1000;
    const input = kind === 'project' ? { kind, projectId, content: text(name, { type: 'project', ...over }), author: AGENT } : { kind, ownerId: owner!, projectId, content: text(name, over), author: AGENT };
    const m = await s.brain.createMemory(input as never, now);
    names.set(m.id, name);
    return m.id;
  };
  await make('project', null, alpha.id, 'deploy pipeline', { description: 'how a release is cut', body: 'tag the commit, then publish the package', tags: ['release', 'ci'] });
  await make('project', null, alpha.id, 'database migrations', { body: 'run the migration before the deploy', tags: ['db'] });
  await make('project', null, beta.id, 'beta deploy notes', { body: 'beta only' });
  await make('personal', ed.id, alpha.id, 'ed prefers tabs', { body: 'tabs over spaces in alpha', tags: ['style'] });
  await make('personal', ed.id, null, 'ed global habits', { type: 'user', body: 'tabs and short commits', tags: ['style', 'habit'] });
  await make('personal', dana.id, alpha.id, 'dana in alpha', { body: 'deploy on fridays is fine' });
  const store = await make('personal', ed.id, alpha.id, 'old deploy checklist', { body: 'the deploy checklist from last year', resources: [{ name: 'checklist', description: 'the steps', content: 'rollback plan lives only in this resource' }] });
  const fresh = await make('personal', ed.id, alpha.id, 'new deploy checklist', { body: 'the deploy checklist from this year' });
  await make('personal', ed.id, alpha.id, 'ünïcode Straße notes', { body: 'Ünïcode text with ß and İstanbul' });
  for (let i = 0; i < 12; i++) await make('personal', ed.id, alpha.id, `filler ${i}`, { body: `unrelated words number ${i}` });

  await make('project', null, alpha.id, 'quokka routing', { body: 'The router lives in ./server/src/quokka.ts, see #77 and https://example.com/quokka/.' });
  await make('personal', ed.id, alpha.id, 'quokka private note', { body: 'Also touches server/src/quokka.ts:40' });
  await make('personal', dana.id, alpha.id, 'quokka of dana', { body: 'Danas note on server/src/quokka.ts' });
  await make('project', null, beta.id, 'quokka in beta', { body: 'server/src/quokka.ts again' });

  const search = new BrainSearch(s.brain, undefined, () => now);
  await rec('a search before the index is built is told to wait', search.search({ personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] }, { query: 'deploy' }).then(() => 'answered', (e: unknown) => (e instanceof IndexingError ? 'indexing' : String(e))));
  await search.start();
  const member: BrainReader = { personId: ed.id, projectId: alpha.id, memberOf: [alpha.id] };
  const outsider: BrainReader = { personId: ed.id, projectId: alpha.id, memberOf: [] };
  const consoleReader: BrainReader = { personId: ed.id, projectId: null, memberOf: [alpha.id], console: true };
  const global: BrainReader = { personId: ed.id, projectId: null, memberOf: [] };
  const run = async (label: string, reader: BrainReader, query: string, extra: Partial<Parameters<BrainSearch['search']>[1]> = {}): Promise<string[]> => {
    const page = await search.search(reader, { query, ...extra });
    return rec(label, page.items.map((i) => `${names.get(i.id)}${i.supersededBy.length > 0 ? ' (superseded)' : ''}`));
  };
  await run('a member searches deploy', member, 'deploy');
  await run('a person who is not a member searches deploy', outsider, 'deploy');
  await run('no project searches deploy', global, 'deploy');
  await run('the console searches deploy', consoleReader, 'deploy');
  await run('a prefix', member, 'chec');
  await run('a fact only a resource holds', member, 'rollback');
  await run('folded letters', member, 'ÜNÏCODE STRAßE');
  await run('a tag with no words', member, '', { tags: ['style'] });
  await run('tags and a word', member, 'tabs', { tags: ['style'] });
  await run('a file path required', member, '', { reference: 'server/src/quokka.ts' });
  await run('a file path typed with ./ and words', member, 'routing', { reference: './server/src/quokka.ts' });
  await run('an issue required as #N and as N', member, '', { reference: '#77' });
  await run('an issue required as a bare number', member, '', { reference: '77' });
  await run('an address required', member, '', { reference: 'https://Example.com/quokka' });
  await run('a path, by a person who is not a member', outsider, '', { reference: 'server/src/quokka.ts' });
  await run('a path in another project', global, '', { reference: 'server/src/quokka.ts' });
  await run('a reference nothing holds', member, '', { reference: 'nowhere/none.ts' });
  await run('a type', member, '', { type: 'user' });
  await run('a kind', member, 'deploy', { kind: 'project' });
  await run('Global only', member, '', { globalOnly: true });
  await run('a long query of common words', member, 'the deploy checklist from last year is about a tag and a commit then publish the package before the migration');
  // Pages of two follow one cursor, and every result comes once.
  const pages: string[][] = [];
  let cursor: string | undefined;
  for (let n = 0; n < 20; n++) {
    const page = await search.search(member, { query: '', limit: 2, ...(cursor ? { cursor } : {}) });
    pages.push(page.items.map((i) => names.get(i.id)!));
    if (!page.cursor) break;
    cursor = page.cursor;
  }
  await rec('the pages of an empty query', pages);
  await rec('the tags a member sees', (await search.tags(member)).map((t) => [t.tag, t.count]));
  await rec('the tags the console sees', (await search.tags(consoleReader)).map((t) => [t.tag, t.count]));
  // A change is found as soon as the write that made it is done: no wait, no rebuild.
  const saved = await s.brain.saveMemory(fresh, { version: (await s.brain.memoryView(fresh))!.versionId!, content: text('new deploy checklist', { body: 'now with the zebra step' }), author: AGENT }, now + 1000);
  await rec('the saved version is found at once', saved.changed);
  await run('a saved change is found', member, 'zebra');
  await s.brain.trashMemory(fresh, { kind: 'person', id: String(ed.id), name: 'ed' }, now + 2000);
  await run('a trashed memory is not found', member, 'zebra');
  await s.brain.restoreMemory(fresh, now + 3000);
  await run('a restored memory is found again', member, 'zebra');
  await s.brain.addEdge({ kind: 'supersedes', fromId: fresh, toId: store, by: { kind: 'person', id: String(ed.id), name: 'ed' } }, now + 4000);
  await run('a superseded memory is marked and ranked lower', member, 'deploy checklist');
  await s.brain.moveMemory(fresh, null, now + 5000).catch((e: Error) => rec('a move of a memory of type feedback to Global', e.message));
  await rec('the index agrees with the store', await search.check());
  search.stop();
};

export function brainSearchCases(o: Openers): void {
  it('searches the same memories, in the same order, over the same pages and tags, on every adapter (#1399)', async () => {
    const trace = await sameOnAll(o, scenario);
    // What a search must give, in itself: the access rules, the order of relevance, the folding of letters, and what the store reports at once.
    expect(trace.get('a search before the index is built is told to wait')).toBe('indexing');
    expect(trace.get('a member searches deploy')).toEqual(['new deploy checklist', 'old deploy checklist', 'deploy pipeline', 'database migrations']);
    expect(trace.get('a person who is not a member searches deploy')).toEqual(['new deploy checklist', 'old deploy checklist']);
    expect(trace.get('no project searches deploy')).toEqual([]);
    expect(trace.get('the console searches deploy')).toEqual(['new deploy checklist', 'old deploy checklist', 'deploy pipeline', 'database migrations']);
    expect(trace.get('a fact only a resource holds')).toEqual(['old deploy checklist']);
    expect(trace.get('folded letters')).toEqual(['ünïcode Straße notes']);
    expect(trace.get('a tag with no words')).toEqual(['ed global habits', 'ed prefers tabs']);
    const sorted = (label: string): unknown => [...(trace.get(label) as string[])].sort((a, b) => a.localeCompare(b));
    expect(sorted('a file path required')).toEqual(['quokka private note', 'quokka routing']);
    expect(sorted('a file path typed with ./ and words')).toEqual(['quokka routing']);
    expect(sorted('an issue required as #N and as N')).toEqual(['quokka routing']);
    expect(sorted('an issue required as a bare number')).toEqual(['quokka routing']);
    expect(sorted('an address required')).toEqual(['quokka routing']);
    expect(trace.get('a path, by a person who is not a member')).toEqual(['quokka private note']);
    expect(trace.get('a path in another project')).toEqual([]);
    expect(trace.get('a reference nothing holds')).toEqual([]);
    expect(trace.get('a type')).toEqual(['ed global habits']);
    expect(trace.get('a kind')).toEqual(['deploy pipeline', 'database migrations']);
    expect(trace.get('Global only')).toEqual(['ed global habits']);
    expect((trace.get('the pages of an empty query') as string[][]).flat()).toHaveLength(21);
    expect(new Set((trace.get('the pages of an empty query') as string[][]).flat()).size).toBe(21);
    expect(trace.get('a saved change is found')).toEqual(['new deploy checklist']);
    expect(trace.get('a trashed memory is not found')).toEqual([]);
    expect(trace.get('a restored memory is found again')).toEqual(['new deploy checklist']);
    expect(trace.get('a superseded memory is marked and ranked lower')).toEqual(['new deploy checklist', 'old deploy checklist (superseded)', 'deploy pipeline', 'database migrations']);
    expect(trace.get('the index agrees with the store')).toEqual({ mismatched: 0, extra: 0, edges: 0, rebuilt: false });
  });
}
