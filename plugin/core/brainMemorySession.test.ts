// The load of one session in `memory` mode, once for every harness (#1431, SPEC 13.12): the one budget, the load asked for once, the retry, the remembered outage, and the words that follow the last answer.
import { describe, test, expect } from 'claude-code/testing';
import { BUDGET_MS, MemorySession, REPORT_DEADLINE_MS, RETRY_MS, UNREACHABLE_MS, type MemorySessionHost } from './brainMemorySession.ts';
import { isOwnMemoryPath, type LoadOutcome, type MemoryIo } from './brainMemory.ts';
import type { PeerCallOutcome } from './peerTools.ts';

const json = (status: number, body: unknown): PeerCallOutcome => ({ status, text: JSON.stringify(body) });
const LOAD = { ok: true, mode: 'memory', project: { id: 3, name: 'podium' }, total: 1, items: [{ id: 'm1', kind: 'project', projectId: 3, type: 'feedback', state: 'active', name: 'Use tabs', description: 'Tabs, not spaces', tags: [], pinned: false, weight: 1, writtenBy: { kind: 'person', name: 'Maya' } }] };

/** A session over a fake host: a clock the test moves, a sleep that never ends (the work decides), and a call that is whatever the test says. */
function world(reply: (method: string, path: string, body: unknown) => PeerCallOutcome | Promise<PeerCallOutcome> = () => json(200, LOAD), over: Partial<MemorySessionHost> = {}) {
  const w = { at: 1_000, calls: [] as { method: string; path: string; body: unknown; waitMs?: number }[], reports: 0, changed: 0, marked: 0, down: false, sent: true, wanted: true };
  const call: MemoryIo['call'] = async (method, path, body, waitMs) => (w.calls.push({ method, path, body, waitMs }), reply(method, path, body));
  const host: MemorySessionHost = {
    wanted: () => w.wanted,
    sessionId: () => 's1',
    reported: () => w.sent,
    report: async () => void (w.reports++, (w.sent = true)),
    call: () => call,
    sleep: () => new Promise(() => undefined),
    unreachable: () => w.down,
    markUnreachable: () => void w.marked++,
    changed: () => void w.changed++,
    now: () => w.at,
    ...over,
  };
  class Probe extends MemorySession {
    landedWith: LoadOutcome[] = [];
    protected override landed(out: LoadOutcome): void {
      this.landedWith.push(out);
    }
    load() {
      return this.ensure();
    }
    begin() {
      this.windowAt = this.host.now();
    }
    search(text: string, ids: string[] = []) {
      return this.searchWith('s1', call, { ids }, text);
    }
    drop() {
      this.held = null;
    }
    get windowStart() {
      return this.windowAt;
    }
  }
  return Object.assign(w, { s: new Probe(host) });
}

describe('the load', () => {
  test('is asked for once and the block is the same string every time, with the live words and a landed call', async () => {
    const w = world();
    const first = await w.s.load();
    const second = await w.s.load();
    expect(first?.kind).toBe('memory');
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(1);
    expect((first as { block: string }).block).toBe((second as { block: string }).block);
    expect(w.s.status()).toBe('live brain');
    expect(w.s.landedWith).toHaveLength(1);
    expect(w.changed).toBe(1);
  });

  test('is not asked for while the session is not wanted or has no id', async () => {
    const off = world(undefined, { wanted: () => false });
    expect(await off.s.load()).toBeNull();
    const none = world(undefined, { sessionId: () => null });
    expect(await none.s.load()).toBeNull();
    expect(off.calls).toEqual([]);
    expect(none.calls).toEqual([]);
  });

  test('is unavailable when the host has no call, and says nothing of the brain', async () => {
    const w = world(undefined, { call: () => null });
    expect(await w.s.load()).toEqual({ kind: 'unavailable' });
    expect(w.s.status()).toBeNull();
  });

  test('makes a first report when the session has not reported, and remembers a server that did not take it', async () => {
    const reported = world(undefined, { reported: () => false });
    await reported.s.load();
    expect(reported.reports).toBe(1);
    const lost = world(undefined, { reported: () => false, report: async () => undefined });
    await lost.s.load();
    expect(lost.marked).toBe(1);
  });

  test('does not try a report while Podium is remembered as down', async () => {
    const w = world(undefined, { reported: () => false, unreachable: () => true });
    await w.s.load();
    expect(w.reports).toBe(0);
    expect(w.marked).toBe(0);
  });

  test('gives its report no more than the deadline and what the budget leaves', async () => {
    const waits: number[] = [];
    const w = world(undefined, { reported: () => false, sleep: (ms) => (waits.push(ms), new Promise(() => undefined)) });
    await w.s.load();
    // The hook's own wait is the whole budget, and the report's is the deadline that is shorter than what the budget leaves.
    expect(waits).toContain(BUDGET_MS);
    expect(waits).toContain(REPORT_DEADLINE_MS);
  });

  test('a load that did not take is asked for again only after the retry time, and one that did stands', async () => {
    let up = false;
    const w = world(() => (up ? json(200, LOAD) : json(503, { error: 'down' })));
    expect((await w.s.load())?.kind).toBe('unavailable');
    w.at += RETRY_MS - 1;
    await w.s.load();
    expect(w.calls).toHaveLength(1);
    up = true;
    w.at += 1;
    expect((await w.s.load())?.kind).toBe('memory');
    expect(w.calls).toHaveLength(2);
    w.at += RETRY_MS * 5;
    await w.s.load();
    expect(w.calls).toHaveLength(2);
  });

  test('a hook gives up on a load that is late and the load goes on, so the next ask has it', async () => {
    let release: (o: PeerCallOutcome) => void = () => undefined;
    const slow = new Promise<PeerCallOutcome>((r) => (release = r));
    let late = true;
    let asked = 0;
    // The load's own call deadline is asked first and never ends; the hook's wait is the second, and it ends at once while `late`.
    const w = world(() => slow, { sleep: () => (late && ++asked === 2 ? Promise.resolve() : new Promise(() => undefined)) });
    expect(await w.s.load()).toBeNull();
    late = false;
    release(json(200, LOAD));
    await new Promise((r) => setTimeout(r, 5));
    expect((await w.s.load())?.kind).toBe('memory');
    expect(w.s.landedWith).toHaveLength(1);
  });

  test('a fresh load after reset, and the words are cleared with the host told', async () => {
    const w = world();
    await w.s.load();
    const before = w.changed;
    w.s.reset();
    expect(w.s.status()).toBeNull();
    expect(w.changed).toBe(before + 1);
    expect(w.s.windowStart).toBeNull();
    await w.s.load();
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(2);
  });

  test('the budget is what is left of the turn: none left when the turn began long ago, and a new turn has it all again', async () => {
    const w = world();
    await w.s.load();
    w.at += BUDGET_MS * 3;
    // The load stood already: a spent budget still reads it.
    expect((await w.s.load())?.kind).toBe('memory');
    w.s.begin();
    expect(w.s.windowStart).toBe(w.at);
  });
});

describe('a prompt\'s search and the words after it', () => {
  const SEARCH = { ok: true, items: [{ id: 'm2', kind: 'personal', type: 'feedback', state: 'active', name: 'Tabs', description: 'd', tags: [], projectId: null }] };

  test('the words are live when Podium answered, even with no match', async () => {
    const w = world((m, p) => (p.endsWith('/brain/search') ? json(200, { ok: true, items: [] }) : json(200, LOAD)));
    await w.s.load();
    expect(await w.s.search('tabs', ['m1'])).toBeNull();
    expect(w.s.status()).toBe('live brain');
    expect(w.calls.at(-1)?.body).toMatchObject({ query: 'tabs', exclude: ['m1'] });
  });

  test('gives the text to attach, and the offline copy\'s date when the copy answered', async () => {
    const w = world((m, p) => (p.endsWith('/brain/search') ? json(200, { ...SEARCH, offline: { at: 10_000 } }) : json(200, LOAD)));
    await w.s.load();
    expect(await w.s.search('tabs')).toContain('Tabs');
    expect(w.s.status()).toBe('offline copy, 1970-01-01');
  });

  test('a refusal drops the words and the load, so the next prompt asks again', async () => {
    const w = world((m, p) => (p.endsWith('/brain/search') ? json(403, { ok: false, code: 'brain-off' }) : json(200, LOAD)));
    await w.s.load();
    expect(await w.s.search('tabs')).toBeNull();
    expect(w.s.status()).toBeNull();
    await w.s.load();
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(2);
  });

  test('a search nobody answered says nothing of the brain', async () => {
    const w = world((m, p) => (p.endsWith('/brain/search') ? 'unreachable' : json(200, LOAD)));
    await w.s.load();
    expect(await w.s.search('tabs')).toBeNull();
    expect(w.s.status()).toBeNull();
  });

  test('is not asked when no budget is left', async () => {
    const w = world();
    await w.s.load();
    w.at += BUDGET_MS;
    expect(await w.s.search('tabs')).toBeNull();
    expect(w.calls.some((c) => c.path.endsWith('/brain/search'))).toBe(false);
  });
});

describe('what is shared', () => {
  test('the two paths memory mode remembers an outage for are the load and the search, and the outage is remembered for 30 seconds', () => {
    expect(isOwnMemoryPath('/api/fleet/sessions/s1/brain/load')).toBe(true);
    expect(isOwnMemoryPath('/api/fleet/sessions/s1/brain/search')).toBe(true);
    expect(isOwnMemoryPath('/api/fleet/sessions/s1/brain/memories/m1')).toBe(false);
    expect(UNREACHABLE_MS).toBe(30_000);
  });
});
