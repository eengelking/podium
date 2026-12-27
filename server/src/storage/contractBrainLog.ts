// Contract cases for the memory log (#1427, SPEC 13.13, DECISIONS 82): one entry for each touch of a memory with who, when, which memory and what act and never any text, written in one step,
// read newest first for a project, a person and a memory, removed by nothing but the sweep that removes a memory's tombstone (and a session's load once it is as old as a tombstone is kept).
// The expected values are written out, so each runs on every adapter on its own (`onEachAdapter`).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from './contractSame.js';
import { DAY_MS, LOG_LOADED_MAX, LOG_QUERY_MAX, MEMORY_ACTS, type BrainActor, type LogRequest, type MemoryView, type NewLogEntry, type NewShown } from './brainRows.js';
import type { Storage } from './types.js';

const T0 = 1_800_000_000_000;
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };

const entry = (over: Partial<NewLogEntry> = {}): NewLogEntry => ({
  t: T0, act: 'open', memoryId: 'm1', ownerId: null, projectId: null, personId: 1, agentId: null, agentName: null, sessionId: null, loaded: null, ...over,
});
const memory = (s: Storage, ownerId: number): Promise<MemoryView> =>
  s.brain.createMemory({ kind: 'personal', ownerId, projectId: null, content: { type: 'feedback', name: 'n', description: 'd', body: 'b', tags: [], resources: [] }, author: AGENT }, T0);

export function brainLogCases(o: Openers): void {
  onEachAdapter(o, 'an entry is who, when, the memory and the act and no text, read newest first for a project, a person and a memory, and in pages (#1427)', async (s) => {
    expect(await s.brain.appendLog([])).toBe(0);
    const written = await s.brain.appendLog([
      entry({ t: T0, act: 'create', memoryId: 'a', ownerId: 5, projectId: 9, personId: 5, agentId: '7', agentName: 'worker', sessionId: 'sess-1' }),
      entry({ t: T0 + 10, act: 'change', memoryId: 'a', ownerId: 5, projectId: 9, personId: 5 }),
      entry({ t: T0 + 10, act: 'open', memoryId: 'b', ownerId: null, projectId: 9, personId: 6 }),
      entry({ t: T0 + 20, act: 'flag', memoryId: 'c', ownerId: 6, projectId: null, personId: 6 }),
      entry({ t: T0 + 30, act: 'session-load', memoryId: null, ownerId: 5, projectId: 9, personId: 5, sessionId: 'sess-2', loaded: ['a', 'b'] }),
    ]);
    expect(written).toBe(5);
    const project = await s.brain.projectLog(9);
    expect(project).toMatchObject({ total: 4, page: 1 });
    // Newest first, and the later insertion first when the times are equal.
    expect(project.rows.map((r) => [r.act, r.memoryId, r.t])).toEqual([['session-load', null, T0 + 30], ['open', 'b', T0 + 10], ['change', 'a', T0 + 10], ['create', 'a', T0]]);
    const ids = project.rows.map((r) => r.id);
    expect(ids.every((id) => Number.isSafeInteger(id))).toBe(true);
    expect([...ids].sort((a, b) => b - a)).toEqual([ids[0], ids[1], ids[2], ids[3]]);
    expect(new Set(ids).size).toBe(4);
    expect(project.rows[3]).toEqual({ id: project.rows[3]!.id, t: T0, act: 'create', memoryId: 'a', ownerId: 5, projectId: 9, personId: 5, agentId: '7', agentName: 'worker', sessionId: 'sess-1', loaded: null });
    expect(project.rows[0]!.loaded).toEqual(['a', 'b']);
    // A person's log is what touched their own memories and the loads of their own sessions: not a project memory read by someone else.
    expect((await s.brain.personLog(5)).rows.map((r) => [r.act, r.memoryId])).toEqual([['session-load', null], ['change', 'a'], ['create', 'a']]);
    expect((await s.brain.personLog(6)).rows.map((r) => [r.act, r.memoryId])).toEqual([['flag', 'c']]);
    expect((await s.brain.personLog(99)).total).toBe(0);
    expect((await s.brain.memoryLog('a')).rows.map((r) => r.act)).toEqual(['change', 'create']);
    expect((await s.brain.memoryLog('nope')).total).toBe(0);
    // Pages.
    const page2 = await s.brain.projectLog(9, { page: 2, pageSize: 3 });
    expect(page2).toMatchObject({ total: 4, page: 2, pageSize: 3 });
    expect(page2.rows.map((r) => r.act)).toEqual(['create']);
    // An entry holds no text: these are all its fields.
    expect(Object.keys(project.rows[0]!).sort((a, b) => a.localeCompare(b))).toEqual(['act', 'agentId', 'agentName', 'id', 'loaded', 'memoryId', 'ownerId', 'personId', 'projectId', 'sessionId', 't']);
    await expect(s.brain.projectLog(0)).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.personLog(-1)).rejects.toMatchObject({ code: 'invalid' });
  });

  onEachAdapter(o, 'an Admin\u2019s search of a project keeps the words searched for on its one search entry, cut at 200 characters, and no other entry has any (#1587)', async (s) => {
    expect(LOG_QUERY_MAX).toBe(200);
    expect(await s.brain.appendLog([
      entry({ t: T0, act: 'search', memoryId: null, ownerId: null, projectId: 9, personId: 5, loaded: ['a', 'b'], query: 'deploy keys' }),
      entry({ t: T0 + 1, act: 'search', memoryId: null, ownerId: null, projectId: 9, personId: 5, loaded: [], query: 'x'.repeat(LOG_QUERY_MAX + 50) }),
      entry({ t: T0 + 2, act: 'search', memoryId: null, ownerId: 5, projectId: 9, personId: 5, loaded: ['a'] }),
      entry({ t: T0 + 3, act: 'open', memoryId: 'a', ownerId: null, projectId: 9, personId: 5 }),
    ])).toBe(4);
    const rows = (await s.brain.projectLog(9)).rows;
    expect(rows.map((r) => [r.act, r.query])).toEqual([['open', undefined], ['search', undefined], ['search', 'x'.repeat(LOG_QUERY_MAX)], ['search', 'deploy keys']]);
    // An entry with no words has no `query` field at all, so the shape of every other entry is as it was.
    expect(Object.keys(rows[0]!)).not.toContain('query');
    expect(Object.keys(rows[1]!)).not.toContain('query');
    // A person's own log never holds it, and nothing else may carry words: a search a person owns, or any other act.
    expect((await s.brain.personLog(5)).rows.map((r) => r.query)).toEqual([undefined]);
    await expect(s.brain.appendLog([entry({ act: 'search', memoryId: null, ownerId: 5, projectId: 9, loaded: [], query: 'mine' })])).rejects.toMatchObject({ code: 'invalid' });
    await expect(s.brain.appendLog([entry({ act: 'open', memoryId: 'a', query: 'words' })])).rejects.toMatchObject({ code: 'invalid' });
    expect((await s.brain.projectLog(9)).total).toBe(4);
  });

  onEachAdapter(o, 'what a session was shown is a record of its own: counted once for each memory under the project it belonged to then, from no scan of the log, and a session with more than 5,000 log rows is read as well (#1406)', async (s) => {
    expect(await s.brain.projectsShown('sess-none')).toEqual([]);
    expect(await s.brain.recordShown([])).toBe(0);
    expect(await s.brain.recordShown([
      { sessionId: 'sess-1', t: T0, items: [{ id: 'a', projectId: 9 }, { id: 'b', projectId: 9 }, { id: 'c', projectId: 4 }] },
      { sessionId: 'sess-2', t: T0, items: [{ id: 'a', projectId: 9 }] },
      { sessionId: 'sess-3', t: T0, items: [] },
    ])).toBe(4);
    // Shown again, by an open after a search, is the same row; a memory moved to another project and shown there is a second one, and the first stays as it was.
    expect(await s.brain.recordShown([{ sessionId: 'sess-1', t: T0 + 5, items: [{ id: 'a', projectId: 9 }, { id: 'a', projectId: 4 }] }])).toBe(2);
    expect(await s.brain.projectsShown('sess-1')).toEqual([{ projectId: 4, memories: 2 }, { projectId: 9, memories: 2 }]);
    expect(await s.brain.projectsShown('sess-2')).toEqual([{ projectId: 9, memories: 1 }]);
    expect(await s.brain.projectsShown('sess-3')).toEqual([]);
    // The memory log does not decide it: more than 5,000 rows of the session, and none of its own, leave the record as it is.
    const rows = Array.from({ length: 5_100 }, (_, i) => entry({ t: T0 + i, act: 'open', memoryId: `m${i}`, projectId: 9, sessionId: 'sess-big' }));
    for (let i = 0; i < rows.length; i += 500) await s.brain.appendLog(rows.slice(i, i + 500));
    expect(await s.brain.projectsShown('sess-big')).toEqual([]);
    await s.brain.recordShown([{ sessionId: 'sess-big', t: T0, items: [{ id: 'old', projectId: 7 }] }]);
    expect(await s.brain.projectsShown('sess-big')).toEqual([{ projectId: 7, memories: 1 }]);
  });

  onEachAdapter(o, 'a refused record writes none of it, and names no more than a load does (#1406)', async (s) => {
    const refused = async (bad: NewShown): Promise<void> => {
      await expect(s.brain.recordShown([{ sessionId: 'ok', t: T0, items: [{ id: 'm', projectId: 1 }] }, bad])).rejects.toBeDefined();
      expect(await s.brain.projectsShown('ok')).toEqual([]);
    };
    await refused({ sessionId: 'ok', t: 1.5, items: [] });
    await refused({ sessionId: '', t: T0, items: [] });
    await refused({ sessionId: 'ok', t: T0, items: [{ id: '', projectId: 1 }] });
    await refused({ sessionId: 'ok', t: T0, items: [{ id: 'm', projectId: 0 }] });
    await refused({ sessionId: 'ok', t: T0, items: Array.from({ length: LOG_LOADED_MAX + 1 }, (_, i) => ({ id: `m${i}`, projectId: 1 })) });
  });

  onEachAdapter(o, 'a session that is shown a memory while it is being dropped keeps the record (#1833)', async (s) => {
    await s.brain.recordShown([{ sessionId: 'sess-back', t: T0, items: [{ id: 'old', projectId: 4 }] }]);
    let asked!: () => void;
    let go!: () => void;
    const isAsked = new Promise<void>((r) => (asked = r));
    const mayAnswer = new Promise<void>((r) => (go = r));
    // The first answer is "gone", and the session is back before the rows go.
    const dropping = s.brain.dropMissingShown(async () => {
      asked();
      await mayAnswer;
      return false;
    }, T0 + 2 * DAY_MS);
    await isAsked;
    const back = s.brain.recordShown([{ sessionId: 'sess-back', t: T0 + 2 * DAY_MS, items: [{ id: 'new', projectId: 5 }] }]);
    go();
    await Promise.all([dropping, back]);
    expect((await s.brain.projectsShown('sess-back')).map((p) => p.projectId)).toContain(5);
  });

  onEachAdapter(o, 'the record of what a session was shown outlives the memory log and its sweep, and goes when its session is gone and a day has passed (#1406)', async (s) => {
    const ed = await s.people.createPerson('ed', [], T0);
    const m = await memory(s, ed.person.id);
    await s.brain.appendLog([entry({ t: T0, act: 'create', memoryId: m.id, ownerId: ed.person.id }), entry({ t: T0 + 1, act: 'session-load', memoryId: null, ownerId: ed.person.id, projectId: 4, sessionId: 'sess-a', loaded: [m.id] })]);
    await s.brain.recordShown([
      { sessionId: 'sess-a', t: T0, items: [{ id: m.id, projectId: 4 }] },
      { sessionId: 'sess-b', t: T0, items: [{ id: 'x', projectId: 4 }] },
      { sessionId: 'sess-c', t: T0 + 2 * DAY_MS, items: [{ id: 'y', projectId: 4 }] },
    ]);
    // The sweep that removes the log's old rows, a memory's tombstone and what loaded it, leaves the record.
    await s.brain.sweepBrain(T0 + 400 * DAY_MS);
    expect(await s.brain.projectsShown('sess-a')).toEqual([{ projectId: 4, memories: 1 }]);
    // A session the main database still holds keeps it; one it does not hold loses it; one shown something in the last day is not gone yet, and nothing is removed twice.
    const asked: string[] = [];
    const exists = async (id: string): Promise<boolean> => (asked.push(id), id === 'sess-a');
    expect(await s.brain.dropMissingShown(exists, T0 + 2 * DAY_MS + 1)).toBe(1);
    expect(asked).toEqual(['sess-a', 'sess-b']);
    expect(await s.brain.projectsShown('sess-a')).toEqual([{ projectId: 4, memories: 1 }]);
    expect(await s.brain.projectsShown('sess-b')).toEqual([]);
    expect(await s.brain.projectsShown('sess-c')).toEqual([{ projectId: 4, memories: 1 }]);
    expect(await s.brain.dropMissingShown(async () => false, T0 + 2 * DAY_MS + 1)).toBe(1);
    expect(await s.brain.dropMissingShown(async () => false, T0 + 4 * DAY_MS)).toBe(1);
    expect(await s.brain.projectsShown('sess-c')).toEqual([]);
    await expect(s.brain.dropMissingShown(async () => false, 1.5)).rejects.toBeDefined();
  });


  onEachAdapter(o, 'a batch of entries is written in one step or not at all, every act is known, and a name is cut (#1427)', async (s) => {
    const refusedBatch = async (bad: NewLogEntry): Promise<void> => {
      await expect(s.brain.appendLog([entry({ memoryId: 'ok' }), bad])).rejects.toMatchObject({ code: 'invalid' });
      expect((await s.brain.memoryLog('ok')).total).toBe(0);
    };
    await refusedBatch(entry({ act: 'peek' as never }));
    await refusedBatch(entry({ t: 1.5 }));
    await refusedBatch(entry({ act: 'session-load', memoryId: null }));
    await refusedBatch(entry({ act: 'search', memoryId: null }));
    await refusedBatch(entry({ act: 'open', loaded: ['a'] }));
    await refusedBatch(entry({ act: 'session-load', memoryId: null, loaded: Array.from({ length: LOG_LOADED_MAX + 1 }, (_, i) => `m${i}`) }));
    await refusedBatch(entry({ act: 'session-load', memoryId: null, loaded: [''] }));
    // Every act is accepted, and a session that loaded nothing is still one entry.
    const all = MEMORY_ACTS.map((act, i) => (act === 'session-load' || act === 'search' ? entry({ t: T0 + i, act, memoryId: null, projectId: 3, loaded: [] }) : entry({ t: T0 + i, act, memoryId: 'x', projectId: 3 })));
    expect(await s.brain.appendLog(all)).toBe(MEMORY_ACTS.length);
    expect((await s.brain.projectLog(3)).rows.map((r) => r.act).reverse()).toEqual([...MEMORY_ACTS]);
    // The agent's name is for display and is cut, so it is no place to store text.
    await s.brain.appendLog([entry({ memoryId: 'long', agentName: 'x'.repeat(500) })]);
    expect((await s.brain.memoryLog('long')).rows[0]!.agentName).toBe('x'.repeat(120));
  });

  onEachAdapter(o, 'the log of a memory lasts through its trash and its tombstone and goes with the tombstone, and a session load goes when it is as old as a tombstone is kept (#1427)', async (s, name) => {
    const adapter = o.adapters.find((a) => a.name === name)!;
    const ed = await s.people.createPerson('ed', [], T0);
    const m = await memory(s, ed.person.id);
    const other = await memory(s, ed.person.id);
    await s.brain.appendLog([
      entry({ t: T0, act: 'create', memoryId: m.id, ownerId: ed.person.id }),
      entry({ t: T0 + 1, act: 'delete', memoryId: m.id, ownerId: ed.person.id }),
      entry({ t: T0 + 2, act: 'create', memoryId: other.id, ownerId: ed.person.id }),
      entry({ t: T0 + 3, act: 'session-load', memoryId: null, ownerId: ed.person.id, projectId: 4, loaded: [m.id] }),
      entry({ t: T0 + 2, act: 'search', memoryId: null, ownerId: ed.person.id, projectId: 4, loaded: [m.id, other.id] }),
      entry({ t: T0 + 4 * DAY_MS, act: 'session-load', memoryId: null, ownerId: ed.person.id, projectId: 4, loaded: [] }),
    ]);
    await s.brain.trashMemory(m.id, ADMIN, T0);
    const none = { trashed: 0, ownerless: 0, tombstones: 0, versions: 0, requests: 0, notices: 0, queries: 0, changes: 0, log: 0, marks: 0, faded: 0, mirrors: 0, conflicts: 0, uploads: 0, trashMarks: 0, more: false };
    const swept = T0 + 30 * DAY_MS + 1;
    expect(await s.brain.sweepBrain(swept)).toEqual({ ...none, trashed: 1 });
    // The memory is a tombstone, and its log is still there.
    expect((await s.brain.memoryLog(m.id)).total).toBe(2);
    expect(await adapter.countWhere(s, 'brain_log', 'memory_id', m.id)).toBe(2);
    // The first load and the search are as old as a tombstone is kept, the second load is not yet, and the tombstone's retention has not ended.
    expect(await s.brain.sweepBrain(T0 + 180 * DAY_MS + 4)).toMatchObject({ log: 2, tombstones: 0 });
    expect((await s.brain.projectLog(4)).rows.map((r) => r.loaded)).toEqual([[]]);
    // The tombstone is removed after its retention, and its log with it; another memory's stays.
    expect(await s.brain.sweepBrain(swept + 180 * DAY_MS + 1)).toMatchObject({ tombstones: 1, log: 3 });
    expect((await s.brain.memoryLog(m.id)).total).toBe(0);
    expect((await s.brain.memoryLog(other.id)).total).toBe(1);
    expect((await s.brain.personLog(ed.person.id)).rows.map((r) => r.act)).toEqual(['create']);
    // A run of bounded batches finishes what the first leaves.
    await s.brain.appendLog([entry({ t: T0, act: 'session-load', memoryId: null, projectId: 4, loaded: [] }), entry({ t: T0, act: 'session-load', memoryId: null, projectId: 4, loaded: [] })]);
    expect(await s.brain.sweepBrain(T0 + 181 * DAY_MS, { batch: 1, maxBatches: 1 })).toMatchObject({ log: 1, more: true });
    expect(await s.brain.sweepBrain(T0 + 181 * DAY_MS, { batch: 1, maxBatches: 5 })).toMatchObject({ log: 1, more: false });
  });

  onEachAdapter(o, 'a memory is read without its text by its header, and an edge by its id (#1427)', async (s) => {
    const ed = await s.people.createPerson('ed', [], T0);
    const a = await memory(s, ed.person.id);
    const b = await memory(s, ed.person.id);
    expect(await s.brain.memoryHeader(a.id)).toMatchObject({ id: a.id, ownerId: ed.person.id, projectId: null, state: 'active' });
    expect(await s.brain.memoryHeader(a.id)).not.toHaveProperty('current');
    expect(await s.brain.memoryHeader('nope')).toBeUndefined();
    const edge = await s.brain.addEdge({ kind: 'related', fromId: a.id, toId: b.id, by: ADMIN }, T0);
    expect(await s.brain.edge(edge.id)).toEqual(edge);
    expect(await s.brain.edge('nope')).toBeUndefined();
    await s.brain.purgeExposedSecret(a.id, ADMIN, T0 + 1);
    // A tombstone still has a header, and no text.
    expect(await s.brain.memoryHeader(a.id)).toMatchObject({ state: 'deleted', ownerId: ed.person.id });
  });
  onEachAdapter(o, "an entry keeps the memory's name and a request's words as they were written, and a purge for an exposed secret takes them from every entry of the memory, those written after it too (#1680)", async (s) => {
    const m = await memory(s, 5);
    const request: LogRequest = { action: 'add', outcome: 'rejected', sender: 'sam', fromVersion: null, toVersion: null, reason: 'Keep it out, please.' };
    await s.brain.appendLog([
      entry({ t: T0, act: 'change', memoryId: m.id, ownerId: 5, projectId: 9, memoryName: 'x'.repeat(130), version: 2 }),
      entry({ t: T0 + 1, act: 'request', memoryId: null, projectId: 9, memoryName: 'proposed', requestId: 'r-1', request: { ...request, outcome: 'sent' } }),
      entry({ t: T0 + 2, act: 'approval', memoryId: m.id, projectId: 9, memoryName: 'proposed', requestId: 'r-1', request: { ...request, outcome: 'approved', toVersion: 1, reason: null } }),
      entry({ t: T0 + 3, act: 'open', memoryId: 'other', projectId: 9, memoryName: 'stays' }),
    ]);
    const before = (await s.brain.projectLog(9)).rows;
    expect(before.map((r) => [r.memoryName, r.requestId, r.version])).toEqual([['stays', undefined, undefined], ['proposed', 'r-1', undefined], ['proposed', 'r-1', undefined], ['x'.repeat(120), undefined, 2]]);
    expect(before[1]!.request).toEqual({ ...request, outcome: 'approved', toVersion: 1, reason: null });
    expect((await s.brain.requestLog('r-1')).map((r) => r.request!.outcome)).toEqual(['sent', 'approved']);
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 4);
    await s.brain.appendLog([entry({ t: T0 + 5, act: 'purge', memoryId: m.id, ownerId: 5, projectId: 9, memoryName: 'late' })]);
    expect((await s.brain.projectLog(9)).rows.map((r) => [r.act, r.memoryName, r.request])).toEqual([['purge', undefined, undefined], ['open', 'stays', undefined], ['approval', undefined, undefined], ['request', undefined, undefined], ['change', undefined, undefined]]);
  });

  onEachAdapter(o, "a memory removed when its trash window ends keeps its name in the log, one removed with its person does not, and an entry that names no memory loses its name once it is as old as a tombstone is kept (#1680)", async (s) => {
    const expired = await memory(s, 5);
    const theirs = await memory(s, 6);
    await s.brain.appendLog([
      entry({ t: T0, act: 'delete', memoryId: expired.id, ownerId: 5, memoryName: 'expired' }),
      entry({ t: T0 + 1, act: 'open', memoryId: theirs.id, ownerId: 6, memoryName: 'theirs' }),
      entry({ t: T0 + 2, act: 'request', memoryId: null, projectId: 9, memoryName: 'proposed', requestId: 'r-2', request: { action: 'add', outcome: 'sent', sender: 'sam', fromVersion: null, toVersion: null, reason: null } }),
    ]);
    await s.brain.trashMemory(expired.id, ADMIN, T0 + 3);
    await s.brain.purgePerson(6, T0 + 4);
    await s.brain.sweepBrain(T0 + 31 * DAY_MS);
    expect((await s.brain.personLog(5)).rows.map((r) => r.memoryName)).toEqual(['expired']);
    expect((await s.brain.personLog(6)).rows.map((r) => r.memoryName)).toEqual([undefined]);
    expect((await s.brain.projectLog(9)).rows[0]).toMatchObject({ memoryName: 'proposed' });
    // A purge for an exposed secret of a memory already removed takes the name it had kept.
    await s.brain.purgeExposedSecret(expired.id, ADMIN, T0 + 31 * DAY_MS + 1);
    expect((await s.brain.personLog(5)).rows.map((r) => r.memoryName)).toEqual([undefined]);
    await s.brain.sweepBrain(T0 + 2 + 180 * DAY_MS + 1);
    const left = (await s.brain.projectLog(9)).rows[0]!;
    expect([left.memoryName, left.request, left.requestId]).toEqual([undefined, undefined, 'r-2']);
  });

  onEachAdapter(o, "an entry of a request is written once for an act when it is asked to be, and only for an entry that names a request (#1680)", async (s) => {
    const noticed = entry({ t: T0, act: 'out-of-date', memoryId: 'm1', projectId: 9, requestId: 'r-3' });
    expect(await s.brain.appendLogOnce(noticed)).toBe(true);
    expect(await s.brain.appendLogOnce({ ...noticed, t: T0 + 1 })).toBe(false);
    expect(await s.brain.appendLogOnce({ ...noticed, requestId: 'r-4' })).toBe(true);
    expect((await s.brain.requestLog('r-3')).map((r) => r.t)).toEqual([T0]);
    await expect(s.brain.appendLogOnce(entry())).rejects.toThrow('Only an entry of a request');
    expect(await s.brain.requestLog('none')).toEqual([]);
  });

  onEachAdapter(o, "the clearing of a flag keeps the reason given, cut by whole characters, on no other act, and a purge for an exposed secret takes it (DECISIONS 95)", async (s) => {
    const m = await memory(s, 5);
    const long = '\u{1F600}'.repeat(501);
    await s.brain.appendLog([
      entry({ t: T0, act: 'unflag', memoryId: m.id, ownerId: 5, clearReason: 'The build was fixed.' }),
      entry({ t: T0 + 1, act: 'unflag', memoryId: m.id, ownerId: 5, clearReason: long }),
    ]);
    expect((await s.brain.personLog(5)).rows.map((r) => r.clearReason)).toEqual(['\u{1F600}'.repeat(500), 'The build was fixed.']);
    await expect(s.brain.appendLog([entry({ clearReason: 'no act of clearing' })])).rejects.toThrow('Only the clearing of a flag');
    await s.brain.purgeExposedSecret(m.id, ADMIN, T0 + 2);
    await s.brain.appendLog([entry({ t: T0 + 3, act: 'unflag', memoryId: m.id, ownerId: 5, clearReason: 'written late' })]);
    expect((await s.brain.personLog(5)).rows.map((r) => r.clearReason)).toEqual([undefined, undefined, undefined]);
  });

  onEachAdapter(o, "a version's number is counted from the oldest, and without one the versions of the memory are counted, with no text read (#1680)", async (s) => {
    const m = await memory(s, 5);
    const saved = await s.brain.saveMemory(m.id, { version: m.versionId!, content: { type: 'feedback', name: 'n2', description: 'd', body: 'b2', tags: [], resources: [] }, author: AGENT }, T0 + 1);
    expect(await s.brain.versionNumber(m.id)).toBe(2);
    expect(await s.brain.versionNumber(m.id, m.versionId!)).toBe(1);
    expect(await s.brain.versionNumber(m.id, saved.memory.versionId!)).toBe(2);
    expect(await s.brain.versionNumber(m.id, 'no-such-version')).toBeUndefined();
    expect(await s.brain.versionNumber('no-such-memory')).toBeUndefined();
  });

}
