// The memory log's write path and the audited store (#1427, SPEC 13.13). The adapters are compared in `contractBrainLog.ts`; this runs on the default one.
// The last block is the guard of the issue's Definition of Done: every method of the store is named by `BRAIN_METHODS`, and every one that touches a memory leaves its entry, so a method added
// to the store, or a call a route makes that leaves none, fails here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSqliteStorage } from '../storage/sqlite/index.js';
import { BrainError, type BrainActor, type BrainContentIn, type LogEntry, type MemoryAct, type NewLogEntry, type NewShown } from '../storage/brainRows.js';
import type { BrainStore, Storage } from '../storage/types.js';
import { BRAIN_METHODS, MemoryLog, auditedBrain, type AuditedBrain, type Of, type Toucher } from './memoryLog.js';
import type { Logger } from '../logging/logger.js';

const T0 = 1_800_000_000_000;
const WHY = 'it does not fit our rules';
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ADMIN: BrainActor = { kind: 'person', id: '1', name: 'Root' };

const entry = (over: Partial<NewLogEntry> = {}): NewLogEntry => ({
  t: T0, act: 'open', memoryId: 'm', ownerId: null, projectId: null, personId: 1, agentId: null, agentName: null, sessionId: null, loaded: null, ...over,
});

function logger() {
  const lines: { event: string; fields: Record<string, unknown> }[] = [];
  const out = { debug: () => {}, info: () => {}, warn: () => {}, error: (event: string, _m: string, fields?: Record<string, unknown>) => lines.push({ event, fields: fields ?? {} }), log: () => {}, isEnabled: () => true } as unknown as Logger;
  return { out, lines };
}

describe('the write path', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const fake = (fail?: () => Error | null) => {
    const calls: NewLogEntry[][] = [];
    const store = {
      recordShown: async () => 0,
      appendLog: async (entries: NewLogEntry[]) => {
        const err = fail?.();
        if (err) throw err;
        calls.push(entries);
        return entries.length;
      },
    };
    return { calls, store };
  };

  it('notes at once without waiting, and writes what is held a moment later in one call', async () => {
    const { calls, store } = fake();
    const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 100 });
    expect(log.note(entry({ memoryId: 'a' }))).toBeUndefined();
    log.note(entry({ memoryId: 'b' }));
    expect(log.pending()).toBe(2);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(99);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['a', 'b']]);
    expect(log.pending()).toBe(0);
  });

  it('writes a full batch at once and a long run in batches of the size, in the order noted', async () => {
    const { calls, store } = fake();
    const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 10_000, batch: 2 });
    for (const id of ['a', 'b', 'c', 'd', 'e']) log.note(entry({ memoryId: id }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
  });

  it('flush writes what is held and resolves when it is written; stop ends the timer and flush still works', async () => {
    const { calls, store } = fake();
    const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 10_000 });
    log.note(entry());
    log.stop();
    log.note(entry({ memoryId: 'later' }));
    await vi.advanceTimersByTimeAsync(60_000);
    await log.flush();
    expect(calls.flat().map((e) => e.memoryId)).toEqual(['m', 'later']);
    await log.flush();
    expect(calls.flat()).toHaveLength(2);
  });

  it('holds entries a database refused and writes them in order when it comes back, saying so in the log', async () => {
    let down: Error | null = new Error('connection lost');
    const { calls, store } = fake(() => down);
    const { out, lines } = logger();
    const log = new MemoryLog(store, out, () => T0, { delayMs: 10 });
    log.note(entry({ memoryId: 'a' }));
    await vi.advanceTimersByTimeAsync(20);
    expect(log.pending()).toBe(1);
    expect(lines).toEqual([{ event: 'brain.log_failed', fields: { held: 1, reason: 'connection lost' } }]);
    log.note(entry({ memoryId: 'b' }));
    down = null;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['a', 'b']]);
  });

  it('drops a batch the store refuses as invalid, so it does not block the entries behind it, and says so without any text', async () => {
    let bad = true;
    const { calls, store } = fake(() => (bad ? new BrainError('invalid', 'A log entry is of a known act') : null));
    const { out, lines } = logger();
    const log = new MemoryLog(store, out, () => T0, { delayMs: 10, batch: 1 });
    log.note(entry({ memoryId: 'a' }));
    await vi.advanceTimersByTimeAsync(20);
    bad = false;
    log.note(entry({ memoryId: 'b' }));
    await vi.advanceTimersByTimeAsync(20);
    expect(lines).toEqual([{ event: 'brain.log_refused', fields: { dropped: 1, acts: 'open' } }]);
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['b']]);
  });

it('keeps its five second wait after a failed write: notes of a full batch do not try again each time (code review)', async () => {
    const tries: number[] = [];
    const store = { recordShown: async () => 0, appendLog: async (e: NewLogEntry[]) => (tries.push(e.length), Promise.reject(new Error('down'))) };
    const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 10, batch: 2 });
    log.note(entry({ memoryId: 'a' }));
    log.note(entry({ memoryId: 'b' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toHaveLength(1);
    for (let i = 0; i < 300; i++) log.note(entry({ memoryId: `n${i}` }));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(tries).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(tries.length).toBeGreaterThan(1);
    expect(tries.length).toBeLessThanOrEqual(2);
    log.stop();
  });

  it('survives a write that rejects with something that is not an Error, so a later flush still resolves and writes', async () => {
    let fail = true;
    const calls: NewLogEntry[][] = [];
    const store = { recordShown: async () => 0, appendLog: async (e: NewLogEntry[]) => { if (fail) throw undefined; calls.push(e); return e.length; } };
    const { out, lines } = logger();
    const log = new MemoryLog(store, out, () => T0, { delayMs: 10_000 });
    log.note(entry({ memoryId: 'a' }));
    await expect(log.flush()).resolves.toBeUndefined();
    expect(lines).toEqual([{ event: 'brain.log_failed', fields: { held: 1, reason: 'undefined' } }]);
    fail = false;
    await expect(log.flush()).resolves.toBeUndefined();
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['a']]);
    log.stop();
  });

  it('drops a batch after five failed attempts so one bad entry cannot block the rest, and says so', async () => {
    const calls: string[][] = [];
    const store = { recordShown: async () => 0, appendLog: async (e: NewLogEntry[]) => { if (e.some((x) => x.memoryId === 'bad')) throw new Error('constraint'); calls.push(e.map((x) => x.memoryId!)); return e.length; } };
    const { out, lines } = logger();
    const log = new MemoryLog(store, out, () => T0, { delayMs: 10, batch: 1 });
    log.note(entry({ memoryId: 'bad' }));
    log.note(entry({ memoryId: 'good' }));
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(5_000);
    expect(lines.filter((l) => l.event === 'brain.log_failed')).toHaveLength(4);
    expect(lines.filter((l) => l.event === 'brain.log_dropped')).toEqual([{ event: 'brain.log_dropped', fields: { dropped: 1, attempts: 5, acts: 'open' } }]);
    expect(calls).toEqual([['good']]);
    expect(log.pending()).toBe(0);
  });

  it('stop writes what is held before it returns, so a caller that stops it and then closes storage loses nothing', async () => {
    const { calls, store } = fake();
    const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 10_000 });
    log.note(entry({ memoryId: 'a' }));
    log.stop();
    expect(calls.map((c) => c.map((e) => e.memoryId))).toEqual([['a']]);
  });

  describe('what a session was shown (#1406)', () => {
    const shown = (sessionId: string, id: string): NewShown => ({ sessionId, t: T0, items: [{ id, projectId: 4 }] });
    const shownStore = (fail?: () => Error | null) => {
      const calls: NewShown[][] = [];
      return {
        calls,
        store: {
          appendLog: async (e: NewLogEntry[]) => e.length,
          recordShown: async (e: NewShown[]) => {
            const err = fail?.();
            if (err) throw err;
            calls.push(e);
            return e.length;
          },
        },
      };
    };

    it('is noted at once, counted for its session, and written with the log by a flush; an entry naming nothing is not held', async () => {
      const { calls, store } = shownStore();
      const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 100 });
      log.noteShown({ sessionId: 's1', t: T0, items: [] });
      expect(log.pendingShown('s1')).toBe(0);
      log.noteShown(shown('s1', 'a'));
      log.noteShown(shown('s2', 'b'));
      expect([log.pendingShown('s1'), log.pendingShown('s2'), log.pendingShown('s3')]).toEqual([1, 1, 0]);
      expect(calls).toEqual([]);
      await log.flush();
      expect(calls).toEqual([[shown('s1', 'a'), shown('s2', 'b')]]);
      expect(log.pendingShown('s1')).toBe(0);
      log.noteShown(shown('s1', 'c'));
      await vi.advanceTimersByTimeAsync(101);
      expect(calls).toHaveLength(2);
      log.stop();
    });

    it('is kept and tried again when the database refuses it, and is dropped after five tries or when the store says it is invalid, with a line each', async () => {
      let err: Error | null = new Error('down');
      const { calls, store } = shownStore(() => err);
      const { out, lines } = logger();
      const log = new MemoryLog(store, out, () => T0, { delayMs: 10 });
      log.noteShown(shown('s1', 'a'));
      await log.flush();
      expect(log.pendingShown('s1')).toBe(1);
      expect(lines.map((l) => l.event)).toEqual(['brain.shown_failed']);
      err = null;
      await vi.advanceTimersByTimeAsync(5_001);
      expect(calls).toEqual([[shown('s1', 'a')]]);
      expect(log.pendingShown('s1')).toBe(0);
      err = new BrainError('invalid', 'bad');
      log.noteShown(shown('s1', 'b'));
      await log.flush();
      expect(lines.at(-1)!.event).toBe('brain.shown_refused');
      expect(log.pendingShown('s1')).toBe(0);
      err = new Error('down');
      log.noteShown(shown('s1', 'c'));
      for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(5_000);
      expect(lines.filter((l) => l.event === 'brain.shown_failed')).toHaveLength(5);
      expect(lines.at(-1)).toEqual({ event: 'brain.shown_dropped', fields: { dropped: 1, attempts: 5 } });
      expect(log.pendingShown('s1')).toBe(0);
      log.stop();
    });

    it('retries a batch the store refuses one entry at a time and drops only the entry it refuses, which leaves no session incomplete', async () => {
      const calls: NewShown[][] = [];
      const store = {
        appendLog: async (e: NewLogEntry[]) => e.length,
        recordShown: async (e: NewShown[]) => {
          if (e.some((x) => x.items.some((i) => i.id === 'bad'))) throw new BrainError('invalid', 'bad');
          calls.push(e);
          return e.length;
        },
      };
      const { out, lines } = logger();
      const log = new MemoryLog(store, out, () => T0, { delayMs: 10_000 });
      log.noteShown(shown('s1', 'a'));
      log.noteShown(shown('s1', 'bad'));
      log.noteShown(shown('s2', 'c'));
      await log.flush();
      expect(calls).toEqual([[shown('s1', 'a')], [shown('s2', 'c')]]);
      expect(lines.filter((l) => l.event === 'brain.shown_refused')).toEqual([{ event: 'brain.shown_refused', fields: { dropped: 1 } }]);
      expect([log.pendingShown('s1'), log.shownIncomplete('s1'), log.shownIncomplete('s2')]).toEqual([0, false, false]);
      log.stop();
    });

    it('marks a session incomplete when entries of it were dropped for any other reason, until it is forgotten, so a read of it keeps being refused', async () => {
      const { store } = shownStore(() => new Error('down'));
      const log = new MemoryLog(store, logger().out, () => T0, { delayMs: 10 });
      log.noteShown(shown('s1', 'a'));
      for (let i = 0; i < 7; i++) await vi.advanceTimersByTimeAsync(5_000);
      expect(log.pendingShown('s1')).toBe(0);
      expect(log.shownIncomplete('s1')).toBe(true);
      expect(log.shownIncomplete('s2')).toBe(false);
      log.forgetShown('s1');
      expect(log.shownIncomplete('s1')).toBe(false);
      // Entries dropped for want of room mark their sessions too.
      const full = new MemoryLog(shownStore(() => new Error('down')).store, logger().out, () => T0, { delayMs: 10_000, batch: 2, maxHeld: 3 });
      for (const [s, id] of [['s1', 'a'], ['s2', 'b'], ['s3', 'c'], ['s4', 'd']] as const) full.noteShown(shown(s, id));
      expect([full.shownIncomplete('s1'), full.shownIncomplete('s2'), full.shownIncomplete('s4')]).toEqual([true, false, false]);
      full.stop();
      log.stop();
    });

    it('holds at most so many entries while the database is down, drops the oldest and says so', () => {
      const { store } = shownStore(() => new Error('down'));
      const { out, lines } = logger();
      const log = new MemoryLog(store, out, () => T0, { delayMs: 10_000, batch: 2, maxHeld: 3 });
      for (const id of ['a', 'b', 'c', 'd']) log.noteShown(shown('s1', id));
      expect(log.pendingShown('s1')).toBe(3);
      expect(lines.filter((l) => l.event === 'brain.shown_dropped')).toEqual([{ event: 'brain.shown_dropped', fields: { dropped: 1 } }]);
      log.stop();
    });

    it('an agent opening a project memory is shown it, a personal memory is not, and a load and a search record only the project memories they name', async () => {
      const storage = openSqliteStorage(':memory:', T0);
      const log = new MemoryLog(storage.brain, logger().out, () => T0 + 5, { delayMs: 10_000 });
      const crew = await storage.people.createGroup('crew', T0);
      const ed = await storage.people.createPerson('ed', [crew.id], T0);
      const shop = await storage.projects.create('shop', T0);
      const a = auditedBrain(storage.brain, log, { personId: ed.person.id, agent: { id: '7', name: 'worker' }, sessionId: 'sess-1' });
      const mine = await a.createMemory({ kind: 'personal', ownerId: ed.person.id, projectId: null, content: { type: 'feedback', name: 'n', description: 'd', body: 'b', tags: [], resources: [] }, author: { kind: 'agent', id: '7', name: 'worker' } }, T0);
      const shared = await a.createMemory({ kind: 'project', projectId: shop.id, content: { type: 'project', name: 'n', description: 'd', body: 'b', tags: [], resources: [] }, author: { kind: 'agent', id: '7', name: 'worker' } }, T0);
      await a.memoryView(mine.id);
      await a.memoryView(shared.id);
      a.searched({ sessionId: null, ownerId: ed.person.id, projectId: shop.id, returned: [shared.id], shown: [{ id: shared.id, projectId: shop.id }], now: T0 });
      expect(log.pendingShown('sess-1')).toBe(1);
      a.sessionLoaded({ sessionId: 'sess-2', ownerId: ed.person.id, projectId: shop.id, loaded: [shared.id], shown: [{ id: shared.id, projectId: shop.id }], now: T0 });
      a.searched({ sessionId: 'sess-3', ownerId: ed.person.id, projectId: shop.id, returned: [shared.id, mine.id], shown: [{ id: shared.id, projectId: shop.id }], now: T0 });
      await log.flush();
      expect(await storage.brain.projectsShown('sess-1')).toEqual([{ projectId: shop.id, memories: 1 }]);
      expect(await storage.brain.projectsShown('sess-2')).toEqual([{ projectId: shop.id, memories: 1 }]);
      expect(await storage.brain.projectsShown('sess-3')).toEqual([{ projectId: shop.id, memories: 1 }]);
      log.stop();
    });
  });

  it('holds at most so many entries while the database is down, drops the oldest and says so', async () => {
    const { store } = fake(() => new Error('down'));
    const { out, lines } = logger();
    const log = new MemoryLog(store, out, () => T0, { delayMs: 10_000, batch: 2, maxHeld: 3 });
    for (const id of ['a', 'b', 'c', 'd']) log.note(entry({ memoryId: id }));
    expect(log.pending()).toBe(3);
    expect(lines.filter((l) => l.event === 'brain.log_dropped')).toEqual([{ event: 'brain.log_dropped', fields: { dropped: 1 } }]);
    log.stop();
  });
});

// The store a route is given.
interface Fixture {
  storage: Storage;
  log: MemoryLog;
  /** The audited store, as the session of `ed` with an agent. */
  a: AuditedBrain;
  ed: number;
  dana: number;
  project: number;
  /** The entries written so far, newest first, from every log a memory or a project shows in. */
  entries(): Promise<LogEntry[]>;
  personal(over?: { projectId?: number | null }): ReturnType<BrainStore['createMemory']>;
  shared(): ReturnType<BrainStore['createMemory']>;
}

const open: Storage[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.close();
});
const text = (name = 'n', over: Partial<BrainContentIn> = {}): BrainContentIn => ({ type: 'project', name, description: 'd', body: 'body text', tags: [], resources: [], ...over });
const WHO: Toucher = { personId: null, agent: { id: '7', name: 'worker' }, sessionId: 'sess-1' };

async function fixture(): Promise<Fixture> {
  const storage = openSqliteStorage(':memory:', T0);
  open.push(storage);
  const ed = (await storage.people.createPerson('ed', [], T0)).person.id;
  const dana = (await storage.people.createPerson('dana', [], T0)).person.id;
  const project = (await storage.projects.create('alpha', T0)).id;
  const log = new MemoryLog(storage.brain, logger().out, () => T0 + 5, { delayMs: 10_000 });
  const a = auditedBrain(storage.brain, log, { ...WHO, personId: ed });
  return {
    storage, log, a, ed, dana, project,
    async entries() {
      await log.flush();
      const seen = new Map<number, LogEntry>();
      for (const page of [await storage.brain.projectLog(project), await storage.brain.personLog(ed), await storage.brain.personLog(dana)]) for (const e of page.rows) seen.set(e.id, e);
      return [...seen.values()].sort((x, y) => y.id - x.id);
    },
    personal: (over = {}) => storage.brain.createMemory({ kind: 'personal', ownerId: ed, projectId: over.projectId ?? null, content: text('mine', { type: 'feedback' }), author: AGENT }, T0),
    shared: () => storage.brain.createMemory({ kind: 'project', projectId: project, content: text('shared'), author: AGENT }, T0),
  };
}

describe('the audited store', () => {
  it('a name or a version that cannot be read leaves the entry without it, and never fails the change that was made (#1680)', async () => {
    const f = await fixture();
    const out = logger();
    const log = new MemoryLog(f.storage.brain, out.out, () => T0 + 5, { delayMs: 10_000 });
    const down = async (): Promise<never> => {
      throw new Error('gone away');
    };
    const a = auditedBrain({ ...f.storage.brain, versionNumber: down }, log, { ...WHO, personId: f.ed });
    const m = await a.createMemory({ kind: 'personal', ownerId: f.ed, projectId: null, content: text('mine', { type: 'feedback' }), author: AGENT }, T0);
    await a.changeMemory(m.id, (current) => ({ version: current.id, content: { ...current.content, body: 'new' }, author: AGENT }), T0 + 1);
    await log.flush();
    const rows = (await f.storage.brain.personLog(f.ed)).rows;
    expect(rows.map((r) => [r.act, r.memoryName, r.version])).toEqual([['change', 'mine', undefined], ['create', 'mine', 1]]);
    expect(out.lines.map((l) => l.event)).toEqual(['brain.log_detail_failed']);
  });

  it('a change built from the current version writes one change and no open; a build that throws, or a memory that is not there, writes nothing (#1398)', async () => {
    const f = await fixture();
    const m = await f.a.createMemory({ kind: 'personal', ownerId: f.ed, projectId: null, content: text('mine', { type: 'feedback' }), author: AGENT }, T0);
    const out = await f.a.changeMemory(m.id, (current) => ({ version: current.id, content: { ...current.content, body: 'new' }, author: AGENT }), T0 + 1);
    expect(out.changed).toBe(true);
    await expect(f.a.changeMemory(m.id, () => {
      throw new Error('refused');
    }, T0 + 2)).rejects.toThrow('refused');
    await expect(f.a.changeMemory('00000000-0000-4000-8000-000000000000', () => {
      throw new Error('never built');
    }, T0 + 3)).rejects.toThrow('No such memory');
    expect((await f.entries()).map((e) => e.act).sort()).toEqual(['change', 'create']);
  });

  it('a create writes one entry with the person, the agent and its session, the memory and the act, and no text', async () => {
    const f = await fixture();
    const m = await f.a.createMemory({ kind: 'personal', ownerId: f.ed, projectId: null, content: text('mine', { type: 'feedback', body: 'a secret body' }), author: AGENT }, T0);
    const entries = await f.entries();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ id: expect.any(Number), t: T0, act: 'create', memoryId: m.id, ownerId: f.ed, projectId: null, personId: f.ed, agentId: '7', agentName: 'worker', sessionId: 'sess-1', loaded: null, memoryName: 'mine', version: 1 });
    expect(JSON.stringify(entries)).not.toContain('a secret body');
  });

  it("a personal memory in a project shows in its owner's log only, and a project's memory in the project's log only", async () => {
    const f = await fixture();
    const mine = await f.personal({ projectId: f.project });
    const shared = await f.shared();
    await f.a.memoryView(mine.id);
    await f.a.memoryView(shared.id);
    const byMemory = new Map((await f.entries()).map((e) => [e.memoryId, e]));
    expect(byMemory.get(mine.id)).toMatchObject({ ownerId: f.ed, projectId: null });
    expect(byMemory.get(shared.id)).toMatchObject({ ownerId: null, projectId: f.project });
    expect((await f.storage.brain.projectLog(f.project)).rows.map((e) => e.memoryId)).toEqual([shared.id]);
  });

  it('a save that changes nothing, a call that finds no memory and a refused call leave no entry', async () => {
    const f = await fixture();
    const m = await f.shared();
    const same = await f.a.saveMemory(m.id, { version: m.versionId!, content: text('shared'), author: AGENT }, T0 + 1);
    expect(same.changed).toBe(false);
    expect(await f.a.memoryView('nope')).toBeUndefined();
    expect(await f.a.memoryVersions('nope')).toEqual([]);
    expect(await f.a.memoryVersion('nope')).toBeUndefined();
    expect(await f.a.requestsFor(m.id)).toEqual([]);
    await expect(f.a.trashMemory('nope', ADMIN, T0)).rejects.toMatchObject({ code: 'not-found' });
    await expect(f.a.saveMemory(m.id, { version: 'stale', content: text('x'), author: AGENT }, T0)).rejects.toMatchObject({ code: 'version-mismatch' });
    expect(await f.a.removeEdge('nope')).toBe(false);
    await expect(f.a.markChecked('nope', ADMIN, T0)).rejects.toMatchObject({ code: 'not-found' });
    expect(await f.entries()).toEqual([]);
    // Trashing a memory that is in the trash changes nothing, so only the first delete is on record.
    await f.a.trashMemory(m.id, ADMIN, T0 + 2);
    await f.a.trashMemory(m.id, ADMIN, T0 + 3);
    expect((await f.entries()).map((e) => [e.act, e.t])).toEqual([['delete', T0 + 2]]);
  });

  it('a request to add names no memory and shows in the project, a decision names the request outcome as the act', async () => {
    const f = await fixture();
    const m = await f.shared();
    const add = await f.a.openRequest({ action: 'add', memoryId: null, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('new') }, T0);
    const upd = await f.a.openRequest({ action: 'update', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('shared 2') }, T0 + 1);
    const third = await f.a.openRequest({ action: 'remove', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed' }, T0 + 2);
    await f.a.decideRequest(add.id, 'rejected', ADMIN, T0 + 3, { reason: WHY });
    await f.a.decideRequest(upd.id, 'approved', ADMIN, T0 + 4);
    await f.a.decideRequest(third.id, 'withdrawn', ADMIN, T0 + 5);
    // The update was bound to a version that is still current, so it is approved; a stale one is a rejection.
    const acts = (await f.entries()).reverse().map((e) => [e.act, e.memoryId === m.id ? 'memory' : e.memoryId, e.projectId]);
    expect(acts).toEqual([
      ['request', null, f.project], ['request', 'memory', f.project], ['request', 'memory', f.project], ['rejection', null, f.project], ['approval', 'memory', f.project], ['request', 'memory', f.project],
    ]);
    const stale = await f.a.openRequest({ action: 'update', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('shared 3') }, T0 + 6);
    // The approved update made a version of its own, which is the one the next save is over.
    const current = (await f.storage.brain.memoryView(m.id))!;
    await f.storage.brain.saveMemory(m.id, { version: current.versionId!, content: text('shared changed'), author: AGENT }, T0 + 7);
    await f.a.decideRequest(stale.id, 'approved', ADMIN, T0 + 8);
    expect((await f.entries())[0]).toMatchObject({ act: 'rejection', memoryId: m.id });
  });

  it('a session load is one entry for the session with the ids and the person whose session it was', async () => {
    const f = await fixture();
    const m = await f.shared();
    f.a.sessionLoaded({ sessionId: 'sess-1', ownerId: f.ed, projectId: f.project, loaded: [m.id, 'x'], shown: [{ id: m.id, projectId: f.project }], now: T0 + 9 });
    const [e, ...rest] = await f.entries();
    expect(rest).toEqual([]);
    expect(e).toMatchObject({ act: 'session-load', memoryId: null, ownerId: f.ed, projectId: f.project, personId: f.ed, sessionId: 'sess-1', agentId: '7', loaded: [m.id, 'x'], t: T0 + 9 });
  });

  it('a search is one entry with the ids returned and no query, owned by the searcher and shown in the project as a count, and a search that found nothing is still one', async () => {
    const f = await fixture();
    f.a.searched({ sessionId: 'sess-1', ownerId: f.ed, projectId: f.project, returned: ['a', 'b'], shown: [], now: T0 + 3 });
    f.a.searched({ sessionId: 'sess-1', ownerId: f.ed, projectId: f.project, returned: [], shown: [], now: T0 + 4 });
    const entries = (await f.entries()).reverse();
    expect(entries.map((e) => [e.act, e.memoryId, e.ownerId, e.projectId, e.personId, e.agentId, e.sessionId, e.loaded])).toEqual([
      ['search', null, f.ed, f.project, f.ed, '7', 'sess-1', ['a', 'b']],
      ['search', null, f.ed, f.project, f.ed, '7', 'sess-1', []],
    ]);
  });

  it('an act of a maintainer is one entry for each memory it touched, a flag by the same person again is none, and a read of request text without the text is none', async () => {
    const f = await fixture();
    const m = await f.shared();
    const other = await f.shared();
    await f.a.actProject({ action: 'add', projectId: f.project, content: text('new') }, ADMIN, T0 + 1);
    await f.a.actProject({ action: 'link', memoryId: m.id, targetMemory: other.id, linkKind: 'related' }, ADMIN, T0 + 2);
    await f.a.actProject({ action: 'link', memoryId: m.id, targetMemory: other.id, linkKind: 'related' }, ADMIN, T0 + 3);
    await f.a.actProject({ action: 'remove', memoryId: other.id }, ADMIN, T0 + 4);
    await f.a.flag(m.id, f.ed, T0 + 5);
    await f.a.flag(m.id, f.ed, T0 + 6);
    await f.storage.brain.openRequest({ action: 'update', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('x') }, T0 + 7);
    await f.a.listRequests({ projectId: f.project });
    expect((await f.entries()).reverse().map((e) => [e.act, e.t])).toEqual([['create', T0 + 1], ['link', T0 + 2], ['link', T0 + 2], ['delete', T0 + 4], ['flag', T0 + 5]]);
  });

  it('is given only the methods that return no text or leave an entry', async () => {
    const f = await fixture();
    const given = Object.keys(f.a).sort();
    const expected = [...Object.entries(BRAIN_METHODS).filter(([, c]) => c === 'logged' || c === 'metadata').map(([k]) => k), 'sessionLoaded', 'searched', 'changeMemory', 'requestsWithText', 'outOfDate', 'linkedIds'].sort();
    expect(given).toEqual(expected);
    for (const [name, c] of Object.entries(BRAIN_METHODS)) if (c === 'internal' || c === 'system') expect(given, `${name} is for the server's own services`).not.toContain(name);
  });
});

// Every method that touches a memory, called through the audited store from a state the call needs, with the acts its entries are.
type Logged = Of<'logged'>;
const touches: Record<Logged, { acts: MemoryAct[]; run: (f: Fixture) => Promise<unknown> }> = {
  createMemory: { acts: ['create'], run: (f) => f.a.createMemory({ kind: 'project', projectId: f.project, content: text(), author: AGENT }, T0) },
  saveMemory: { acts: ['change'], run: async (f) => { const m = await f.shared(); return f.a.saveMemory(m.id, { version: m.versionId!, content: text('other'), author: AGENT }, T0 + 1); } },
  memoryView: { acts: ['open'], run: async (f) => f.a.memoryView((await f.shared()).id) },
  memoryVersions: { acts: ['open'], run: async (f) => f.a.memoryVersions((await f.shared()).id) },
  memoryVersion: { acts: ['open'], run: async (f) => f.a.memoryVersion((await f.shared()).versionId!) },
  trashMemory: { acts: ['delete'], run: async (f) => f.a.trashMemory((await f.shared()).id, ADMIN, T0 + 1) },
  markChecked: { acts: ['change'], run: async (f) => f.a.markChecked((await f.shared()).id, ADMIN, T0 + 1) },
  pinMemory: { acts: ['change'], run: async (f) => f.a.pinMemory((await f.personal()).id, true, T0 + 1) },
  attachPin: { acts: ['pin'], run: async (f) => f.a.attachPin((await f.shared()).id, { messageId: 'msg-1', thread: 'public', at: T0 }, T0 + 1) },
  unpinMemory: { acts: ['unpin'], run: async (f) => { const m = await f.shared(); await f.storage.brain.attachPin(m.id, { messageId: 'msg-1', thread: 'public', at: T0 }, T0); return f.a.unpinMemory(m.id, 'msg-1', T0 + 1); } },
  releaseChatSource: { acts: ['pin-release'], run: async (f) => { const m = await f.shared(); await f.storage.brain.attachPin(m.id, { messageId: 'msg-1', thread: 'public', at: T0 }, T0); return f.a.releaseChatSource(m.id, T0 + 1); } },
  assignMemory: { acts: ['pin-assign'], run: async (f) => { const m = await f.personal(); await f.storage.brain.attachPin(m.id, { messageId: 'msg-1', thread: 'public', at: T0 }, T0); return f.a.assignMemory(m.id, f.dana, T0 + 1); } },
  restoreMemory: { acts: ['change'], run: async (f) => { const m = await f.shared(); await f.storage.brain.trashMemory(m.id, ADMIN, T0); return f.a.restoreMemory(m.id, T0 + 1); } },
  resolveConflict: {
    acts: ['change'],
    run: async (f) => {
      const m = await f.personal();
      const kind = { type: 'feedback' as const };
      await f.storage.brain.saveMemory(m.id, { version: m.versionId!, content: text('server', kind), author: AGENT }, T0 + 1);
      const c = await f.storage.brain.openConflict({ reporterKey: 'k', harness: 'claude-code', folderId: 'f1', memoryId: m.id, ownerId: m.ownerId!, baseVersion: m.versionId!, content: text('local', kind), author: AGENT }, T0 + 2);
      return f.a.resolveConflict(c.conflict.id, 'server', ADMIN, T0 + 3);
    },
  },
  flagMemory: { acts: ['flag'], run: async (f) => f.a.flagMemory((await f.shared()).id, true, T0 + 1) },
  moveMemory: { acts: ['change'], run: async (f) => f.a.moveMemory((await f.personal()).id, f.project, T0 + 1) },
  purgeExposedSecret: { acts: ['purge'], run: async (f) => f.a.purgeExposedSecret((await f.shared()).id, ADMIN, T0 + 1) },
  addEdge: { acts: ['link', 'link'], run: async (f) => f.a.addEdge({ kind: 'related', fromId: (await f.shared()).id, toId: (await f.shared()).id, by: ADMIN }, T0 + 1) },
  removeEdge: { acts: ['link', 'link'], run: async (f) => { const e = await f.storage.brain.addEdge({ kind: 'related', fromId: (await f.shared()).id, toId: (await f.shared()).id, by: ADMIN }, T0); return f.a.removeEdge(e.id); } },
  recordUse: { acts: ['vote'], run: async (f) => f.a.recordUse({ memoryId: (await f.shared()).id, personId: f.ed, kind: 'not-relevant' }, T0 + 1) },
  castVote: { acts: ['vote'], run: async (f) => f.a.castVote({ memoryId: (await f.shared()).id, personId: f.ed, agent: { id: '7' }, reason: 'up' }, T0 + 1) },
  withdrawVote: {
    acts: ['vote'],
    run: async (f) => {
      const m = await f.shared();
      await f.storage.brain.castVote({ memoryId: m.id, personId: f.ed, agent: null, reason: 'up' }, T0);
      return f.a.withdrawVote(m.id, f.ed, T0 + 1);
    },
  },
  openRequest: { acts: ['request'], run: async (f) => f.a.openRequest({ action: 'remove', memoryId: (await f.shared()).id, projectId: f.project, requesterId: f.ed, requesterName: 'ed' }, T0 + 1) },
  requestsFor: { acts: ['open'], run: async (f) => { const m = await f.shared(); await f.storage.brain.openRequest({ action: 'remove', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed' }, T0); return f.a.requestsFor(m.id); } },
  listRequests: { acts: ['open'], run: async (f) => { const m = await f.shared(); await f.storage.brain.openRequest({ action: 'remove', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed' }, T0); await f.storage.brain.openRequest({ action: 'update', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('x') }, T0); return f.a.listRequests({ projectId: f.project }, undefined, { withContent: true }); } },
  getRequest: { acts: ['open'], run: async (f) => { const m = await f.shared(); const r = await f.storage.brain.openRequest({ action: 'update', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed', content: text('x') }, T0); return f.a.getRequest(r.id, { withContent: true }); } },
  actProject: { acts: ['change'], run: async (f) => { const m = await f.shared(); return f.a.actProject({ action: 'update', memoryId: m.id, version: m.versionId!, content: text('by a maintainer') }, ADMIN, T0 + 1); } },
  flag: { acts: ['flag'], run: async (f) => f.a.flag((await f.shared()).id, f.ed, T0 + 1) },
  clearFlags: { acts: ['unflag'], run: async (f) => f.a.clearFlags((await f.shared()).id, T0 + 1) },
  unflag: { acts: ['unflag'], run: async (f) => { const m = await f.shared(); await f.storage.brain.flag(m.id, f.ed, T0); return f.a.unflag(m.id, f.ed, T0 + 1); } },
  decideRequest: {
    acts: ['approval'],
    run: async (f) => {
      const m = await f.shared();
      const r = await f.storage.brain.openRequest({ action: 'remove', memoryId: m.id, projectId: f.project, requesterId: f.ed, requesterName: 'ed' }, T0);
      return f.a.decideRequest(r.id, 'approved', ADMIN, T0 + 1);
    },
  },
};

describe('every method that touches a memory leaves an entry (the guard of #1427)', () => {
  it('names every method of the store, so a method added to it is classified before it compiles or passes', async () => {
    const f = await fixture();
    expect(Object.keys(BRAIN_METHODS).sort()).toEqual(Object.keys(f.storage.brain).sort());
  });

  it('has a call below for every method that is logged, and none for another', () => {
    const logged = Object.entries(BRAIN_METHODS).filter(([, c]) => c === 'logged').map(([k]) => k).sort();
    expect(Object.keys(touches).sort()).toEqual(logged);
  });

  for (const [name, t] of Object.entries(touches)) {
    it(`${name} leaves ${t.acts.join(' and ')}`, async () => {
      const f = await fixture();
      // The state the call needs is made first, and any entry it left is not the call's: the raw store writes none.
      await t.run(f);
      const entries = (await f.entries()).reverse();
      expect(entries.map((e) => e.act)).toEqual(t.acts);
      expect(entries.every((e) => e.personId === f.ed && e.agentId === '7' && e.sessionId === 'sess-1' && e.memoryId !== null)).toBe(true);
    });
  }
});

describe('stop before the storage closes', () => {
  it('loses nothing: the write is queued before close, and the entry is there when the database is opened again', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-memlog-'));
    try {
      const file = path.join(dir, 'fleet.db');
      const first = openSqliteStorage(file, T0);
      const log = new MemoryLog(first.brain, logger().out, () => T0, { delayMs: 10_000 });
      log.note(entry({ act: 'create', memoryId: 'm1', projectId: 3 }));
      log.stop();
      await first.close();
      const second = openSqliteStorage(file, T0);
      open.push(second);
      expect((await second.brain.projectLog(3)).rows.map((e) => [e.act, e.memoryId])).toEqual([['create', 'm1']]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
