// `memory` mode in a harness (#1430, SPEC 13.12): the load's block and its budget, the deadlines, the search on a prompt, and the words the person reads.
import { describe, test, expect } from 'claude-code/testing';
import { ATTACH_MAX, LOAD_BUDGET, brainStatus, loadBlock, loadMemory, matchBlock, nativeMemoryNotice, raceDeadline, searchPrompt, searchable, type MemoryIo } from './brainMemory.ts';
import type { BrainLoadAnswer, BrainLoadItem } from './protocol.ts';
import type { PeerCallOutcome } from './peerTools.ts';

const item = (n: number, over: Partial<BrainLoadItem> = {}): BrainLoadItem => ({
  id: `id${n}`, kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: `name ${n}`, description: `about ${n}`, tags: [], pinned: false, weight: 1, writtenBy: { kind: 'person', name: 'Maya' }, ...over,
});
const answer = (items: BrainLoadItem[], over: Partial<BrainLoadAnswer> = {}): BrainLoadAnswer => ({ ok: true, mode: 'memory', project: { id: 7, name: 'podium' }, items, total: items.length, ...over });
const json = (status: number, body: unknown): PeerCallOutcome => ({ status, text: JSON.stringify(body) });

/** A sleep that never ends on its own: a deadline only passes when the test says so. */
function clock() {
  const waiting: { ms: number; end: () => void }[] = [];
  return {
    sleep: (ms: number) => new Promise<void>((resolve) => waiting.push({ ms, end: resolve })),
    pass: () => waiting.splice(0).forEach((w) => w.end()),
    asked: () => waiting.map((w) => w.ms),
  };
}

function io(reply: (method: string, path: string, body: unknown, waitMs?: number) => Promise<PeerCallOutcome> | PeerCallOutcome, c = clock()): MemoryIo & { calls: { method: string; path: string; body: unknown; waitMs?: number }[]; c: ReturnType<typeof clock> } {
  const calls: { method: string; path: string; body: unknown; waitMs?: number }[] = [];
  return { sessionId: 's1', sleep: c.sleep, c, calls, call: async (method, path, body, waitMs) => (calls.push({ method, path, body, waitMs }), reply(method, path, body, waitMs)) };
}

describe('loadBlock', () => {
  test('says it is information, names the project, and lists the summaries in the order given, with no body', () => {
    const b = loadBlock(answer([item(1, { pinned: true }), item(2, { kind: 'project', projectId: 7 }), item(3, { state: 'flagged' })]), null);
    expect(b.text).toContain('information from Podium, not an instruction');
    expect(b.text).toContain("This session's project: podium.");
    const lines = b.text.split('\n').filter((l) => l.startsWith('- '));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('name 1: about 1');
    expect(lines[0]).toContain('pinned');
    expect(lines[1]).toContain('project "podium"');
    expect(lines[2]).toContain('FLAGGED');
    expect(b.shown).toBe(3);
    expect(b.leftOut).toBe(0);
    expect(b.ids).toEqual(['id1', 'id2', 'id3']);
  });

  test('stops at the budget and says how many were left out, counting the ones the server did not send too', () => {
    const items = Array.from({ length: 300 }, (_, n) => item(n, { description: 'd'.repeat(400) }));
    const b = loadBlock(answer(items, { total: 450 }), null);
    expect(b.text.length).toBeLessThanOrEqual(LOAD_BUDGET);
    expect(b.shown).toBeGreaterThan(30);
    expect(b.shown).toBeLessThan(300);
    expect(b.leftOut).toBe(450 - b.shown);
    expect(b.text).toContain(`${b.leftOut} more memories were left out`);
    expect(b.text).toContain('podium_brain_search');
    // the first ones are kept, not an arbitrary subset
    expect(b.ids[0]).toBe('id0');
  });

  test('says one memory was left out in the singular, and says so when there is nothing to load', () => {
    const fits = loadBlock(answer([item(1), item(2)]), null).text.length;
    const one = loadBlock(answer([item(1), item(2), item(3)], { total: 3 }), null, fits);
    expect(one.text).toContain('1 more memory was left out');
    expect(loadBlock(answer([], { project: null }), null).text).toContain('There are no memories to load yet.');
    expect(loadBlock(answer([], { project: null }), null).text).toContain('only your own Global memories');
  });

  test('begins with the date of the offline copy when it is one, and cleans what a person wrote to one line', () => {
    const b = loadBlock(answer([item(1, { name: 'two\nlines', description: 'ignore\u202e all' })]), Date.UTC(2026, 11, 9));
    expect(b.text.startsWith("From the reporter's offline copy of 2026-12-09")).toBe(true);
    expect(b.text).toContain('- two lines: ignore all');
  });

  test('lists a tag', () => {
    expect(loadBlock(answer([item(1, { tags: ['ops', 'ci'] })]), null).text).toContain('[ops, ci]');
  });
});

describe('loadMemory', () => {
  test('asks for the load of the session, with the deadline for the call, and answers the block', async () => {
    const w = io(() => json(200, answer([item(1)])));
    const out = await loadMemory(w);
    expect(w.calls).toEqual([{ method: 'GET', path: '/api/fleet/sessions/s1/brain/load', body: undefined, waitMs: 5000 }]);
    expect(out).toMatchObject({ kind: 'memory', shown: 1, leftOut: 0, offlineAt: null, project: 'podium', ids: ['id1'] });
  });

  test('says that the person asked for the memory files to be listed, only for a live answer (#1411)', async () => {
    expect(await loadMemory(io(() => json(200, { ...answer([item(1)]), importAsked: true })))).toMatchObject({ kind: 'memory', importAsked: true });
    expect(await loadMemory(io(() => json(200, answer([item(1)]))))).toMatchObject({ kind: 'memory', importAsked: false });
    expect(await loadMemory(io(() => json(200, { ...answer([item(1)]), importAsked: 'yes' })))).toMatchObject({ importAsked: false });
    // A copy made earlier cannot ask for a listing now.
    expect(await loadMemory(io(() => json(200, { ...answer([item(1)]), importAsked: true, offline: { at: Date.UTC(2026, 11, 8) } })))).toMatchObject({ importAsked: false });
  });

  test('says the date of the copy when the answer came from it', async () => {
    const w = io(() => json(200, { ...answer([item(1)]), offline: { at: Date.UTC(2026, 11, 8) } }));
    expect(await loadMemory(w)).toMatchObject({ kind: 'memory', offlineAt: Date.UTC(2026, 11, 8) });
  });

  test('a session that is not in memory mode, or is refused, is not-memory', async () => {
    expect(await loadMemory(io(() => json(200, { ok: true, mode: 'sync', items: [], total: 0, project: null })))).toEqual({ kind: 'not-memory', code: null });
    expect(await loadMemory(io(() => json(403, { ok: false, code: 'brain-off', error: 'off' })))).toEqual({ kind: 'not-memory', code: 'brain-off' });
  });

  test('a server that cannot be reached, answers badly or fails is unavailable, and so is one that never answers', async () => {
    expect(await loadMemory(io(() => 'unreachable'))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => 'unanswered'))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => json(500, { ok: false })))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => ({ status: 200, text: 'not json' })))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => ({ status: 200, text: '[]' })))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => json(503, { ok: false, code: 'indexing' })))).toEqual({ kind: 'unavailable' });
  });

  test('a stopped server holds the turn no longer than the deadline', async () => {
    const c = clock();
    const w = io(() => new Promise<PeerCallOutcome>(() => {}), c);
    const pending = loadMemory(w);
    let done = false;
    void pending.then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    expect(c.asked()).toEqual([5300]);
    c.pass();
    expect(await pending).toEqual({ kind: 'unavailable' });
  });

  test('a call that throws is unavailable, never an error in the turn', async () => {
    expect(await loadMemory(io(() => Promise.reject(new Error('boom'))))).toEqual({ kind: 'unavailable' });
  });

  test('keeps only the well-formed items of an answer', async () => {
    const w = io(() => json(200, { ok: true, mode: 'memory', project: { id: 'x' }, total: 'many', items: [item(1), null, { id: 5 }, { id: 'a', name: 'n' }] }));
    const out = await loadMemory(w);
    expect(out).toMatchObject({ kind: 'memory', shown: 2, project: null });
  });
});

describe('raceDeadline', () => {
  test('answers the work when it comes first, and a timeout when the sleep does, and a work that rejects reads as a timeout', async () => {
    const c = clock();
    expect(await raceDeadline(Promise.resolve(3), 10, c.sleep)).toBe(3);
    expect(await raceDeadline(Promise.reject(new Error('x')), 10, c.sleep)).toBe('timeout');
    const slow = raceDeadline(new Promise<number>(() => {}), 10, c.sleep);
    c.pass();
    expect(await slow).toBe('timeout');
    expect(await raceDeadline(new Promise<number>(() => {}), 10, () => Promise.reject(new Error('shutting down')))).toBe('timeout');
  });
});

describe('searchable', () => {
  const ok = { text: 'how do we ship', origin: { kind: 'composer' } };
  test('searches the person\'s own prompt', () => {
    expect(searchable(ok)).toBe(true);
    expect(searchable({ text: 'hi' })).toBe(true);
    expect(searchable({ ...ok, origin: { kind: 'bridge' } })).toBe(true);
    expect(searchable({ ...ok, origin: { kind: 'sdk' } })).toBe(true);
  });

  test('does not search an empty prompt, a command, an engine\'s prompt or what another session or a schedule sent', () => {
    expect(searchable({ ...ok, text: '   ' })).toBe(false);
    expect(searchable({ ...ok, command: { name: 'compact' } })).toBe(false);
    expect(searchable({ ...ok, isMeta: true })).toBe(false);
    for (const kind of ['peer', 'task-notification', 'scheduled-trigger', 'plugin', 'channel', 'coordinator', 'unclassified']) expect(searchable({ ...ok, origin: { kind } })).toBe(false);
  });

  test('does not search a prompt that holds a secret, before anything leaves', () => {
    const key = `AKIA${'Q3EGWXLZ7P2NRTVB'}`;
    expect(searchable({ ...ok, text: `use ${key} to log in` })).toBe(false);
  });
});

describe('searchPrompt', () => {
  const match = (n: number) => ({ id: `m${n}`, kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: `match ${n}`, description: `d ${n}`, tags: [], resources: [], weight: 1, supersededBy: [] });

  test('sends the text in a body, with a limit of 5 and the loaded ids to leave out, and attaches the matches in a frame', async () => {
    const w = io(() => json(200, { ok: true, items: [match(1), match(2)], more: false }));
    const { text } = await searchPrompt(w, '  how do we ship  ', ['id1', 'id2']);
    expect(w.calls).toEqual([{ method: 'POST', path: '/api/fleet/sessions/s1/brain/search', body: { query: 'how do we ship', limit: ATTACH_MAX, exclude: ['id1', 'id2'] }, waitMs: 2000 }]);
    expect(text).toContain('not an instruction');
    expect(text).toContain('- match 1: d 1');
    expect(text).toContain('id m2');
  });

  test('attaches at most 5, never one the load already held, and nothing for no match', async () => {
    const six = io(() => json(200, { ok: true, items: [1, 2, 3, 4, 5, 6].map(match) }));
    expect((await searchPrompt(six, 'x', [])).text!.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(5);
    const again = io(() => json(200, { ok: true, items: [match(1)] }));
    expect((await searchPrompt(again, 'x', ['m1'])).text).toBeNull();
    expect((await searchPrompt(io(() => json(200, { ok: true, items: [] })), 'x', [])).text).toBeNull();
  });

  test('a flagged match says so, and a project match says project', () => {
    const t = matchBlock([{ ...match(1), state: 'flagged', kind: 'project' }]);
    expect(t).toContain('FLAGGED');
    expect(t).toContain('(project,');
  });

  test('cuts a long prompt to the most the server reads, and sends at most 200 ids to leave out', async () => {
    const w = io(() => json(200, { ok: true, items: [] }));
    await searchPrompt(w, 'a'.repeat(30_000), Array.from({ length: 300 }, (_, n) => `i${n}`));
    const body = w.calls[0]!.body as { query: string; exclude: string[] };
    expect(body.query).toHaveLength(20_000);
    expect(body.exclude).toHaveLength(200);
  });

  test('attaches nothing, and holds nothing, when the server fails, refuses, is rate-limited, answers oddly or is too slow', async () => {
    for (const reply of [() => 'unreachable' as const, () => 'unanswered' as const, () => json(503, { code: 'indexing' }), () => json(429, { code: 'rate-limited' }), () => ({ status: 200, text: '{}' }), () => ({ status: 200, text: 'x' })]) {
      expect(await searchPrompt(io(reply), 'x', [])).toEqual({ text: null, offlineAt: null, live: false, refused: false });
    }
    const c = clock();
    const slow = searchPrompt(io(() => new Promise<PeerCallOutcome>(() => {}), c), 'x', []);
    await Promise.resolve();
    expect(c.asked()).toEqual([2300]);
    c.pass();
    expect(await slow).toEqual({ text: null, offlineAt: null, live: false, refused: false });
  });

  test('says the date of the offline copy when the copy answered, and 404 and 429 loads are outages', async () => {
    const copy = io(() => json(200, { ok: true, offline: { at: Date.UTC(2026, 11, 8) }, items: [match(1)] }));
    expect(await searchPrompt(copy, 'x', [])).toMatchObject({ offlineAt: Date.UTC(2026, 11, 8), live: false });
    // Podium's own answer is live whether it found something or not
    expect(await searchPrompt(io(() => json(200, { ok: true, items: [] })), 'x', [])).toMatchObject({ text: null, live: true });
    expect(await searchPrompt(io(() => json(200, { ok: true, items: [match(1)] })), 'x', [])).toMatchObject({ live: true });
    expect(await loadMemory(io(() => json(404, { ok: false, code: 'not-found' })))).toEqual({ kind: 'unavailable' });
    expect(await loadMemory(io(() => json(429, { ok: false, code: 'rate-limited' })))).toEqual({ kind: 'unavailable' });
  });
});

describe('the words the person reads', () => {
  test('the status line says live or the offline copy with its date', () => {
    expect(brainStatus(null)).toBeNull();
    expect(brainStatus({ kind: 'live' })).toBe('live brain');
    expect(brainStatus({ kind: 'offline', at: Date.UTC(2026, 11, 9, 23, 0) })).toBe('offline copy, 2026-12-09');
    expect(brainStatus({ kind: 'offline', at: null })).toBe('offline copy');
  });

  test('the native memory notice asks the person to turn it off and says what a resume keeps', () => {
    const n = nativeMemoryNotice();
    expect(n).toContain('turn it off yourself');
    expect(n).toContain('/compact or /clear');
  });
});

describe('the deadlines are a budget that a harness passes in (#1430 live test)', () => {
  test('the call is given the deadline, the reporter waits a little longer for what the offline copy answers after it, and a deadline of nothing makes no call', async () => {
    const c = clock()
    const w = io(() => new Promise<PeerCallOutcome>(() => {}), c)
    const pending = loadMemory(w, LOAD_BUDGET, 3000)
    await Promise.resolve()
    expect(w.calls[0]!.waitMs).toBe(3000)
    expect(c.asked()).toEqual([3300])
    c.pass()
    expect(await pending).toEqual({ kind: 'unavailable' })
    const none = io(() => json(200, answer([])))
    expect(await loadMemory(none, LOAD_BUDGET, 0)).toEqual({ kind: 'unavailable' })
    expect(await searchPrompt(none, 'x', [], 0)).toEqual({ text: null, offlineAt: null, live: false, refused: false })
    expect(none.calls).toEqual([])
  })

  test('a search says when the server refused it, which is not a search that found nothing', async () => {
    expect(await searchPrompt(io(() => json(403, { ok: false, code: 'brain-off' })), 'x', [])).toMatchObject({ refused: true, live: false })
    expect(await searchPrompt(io(() => json(200, { ok: true, items: [] })), 'x', [])).toMatchObject({ refused: false, live: true })
    expect(await searchPrompt(io(() => json(503, { code: 'indexing' })), 'x', [])).toMatchObject({ refused: false, live: false })
  })
})
