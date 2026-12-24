import { describe, test, expect } from 'claude-code/testing';
import { FIRST_REPORT_HOLD_MS, holdForPlace, type HoldTimers } from './firstReport.ts';

/** A timer driven by hand: nothing waits in real time. */
function manual(): { timers: HoldTimers; fire: () => void; live: () => number; lastMs: () => number | null } {
  let pending: { fn: () => void; ms: number } | null = null;
  let last: number | null = null;
  return {
    timers: { set: (fn, ms) => ((pending = { fn, ms }), (last = ms), pending), clear: (h) => { if (pending === h) pending = null; } },
    fire: () => { const p = pending; pending = null; p?.fn(); },
    live: () => (pending ? 1 : 0),
    lastMs: () => last,
  };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('holdForPlace (#1396)', () => {
  test('waits for about two seconds at most', () => {
    expect(FIRST_REPORT_HOLD_MS).toBe(2000);
  });

  test('lets the report go as soon as the place read answers, and leaves no timer running', async () => {
    const m = manual();
    let answer!: () => void;
    let released = false;
    void holdForPlace(new Promise<void>((r) => { answer = r; }), m.timers).then(() => { released = true; });
    await flush();
    expect(released).toBe(false);
    expect(m.lastMs()).toBe(2000);
    answer();
    await flush();
    expect(released).toBe(true);
    expect(m.live()).toBe(0);
  });

  test('lets the report go at the cap when the read never answers', async () => {
    const m = manual();
    let released = false;
    void holdForPlace(new Promise<void>(() => undefined), m.timers).then(() => { released = true; });
    await flush();
    expect(released).toBe(false);
    m.fire();
    await flush();
    expect(released).toBe(true);
  });

  test('treats a read that fails as answered, and has nothing to wait for without a read', async () => {
    const m = manual();
    await holdForPlace(Promise.reject(new Error('git')), m.timers);
    await holdForPlace(null, m.timers);
    await holdForPlace(undefined, m.timers);
    expect(m.live()).toBe(0);
  });
});
