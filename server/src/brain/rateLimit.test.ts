// The brain's rate limits (#1398, SPEC 13.7): sliding windows, nothing counted for a refused call, and a bounded number of keys.
import { describe, expect, it } from 'vitest';
import { CALL_RATES, RateWindows, SAVE_RATES } from './rateLimit.js';

describe('RateWindows', () => {
  it('lets 60 calls a minute through, says how long to wait, and counts nothing for a refused one', () => {
    let now = 0;
    const w = new RateWindows(() => now);
    for (let i = 0; i < 60; i++) expect(w.take('a', CALL_RATES)).toBe(0);
    expect(w.take('a', CALL_RATES)).toBe(60);
    expect(w.take('b', CALL_RATES)).toBe(0);
    now = 59_001;
    expect(w.take('a', CALL_RATES)).toBe(1);
    now = 60_000;
    expect(w.take('a', CALL_RATES)).toBe(0);
  });

  it('holds saves to 20 a minute and 200 an hour, and waits for the longer of the two', () => {
    let now = 0;
    const w = new RateWindows(() => now);
    for (let minute = 0; minute < 10; minute++) {
      now = minute * 60_000;
      for (let i = 0; i < 20; i++) expect(w.take('s', SAVE_RATES)).toBe(0);
      expect(w.take('s', SAVE_RATES)).toBeGreaterThan(0);
    }
    // 200 in the hour: the minute has room again and the hour does not, until the first minute's calls leave it.
    now = 10 * 60_000;
    expect(w.take('s', SAVE_RATES)).toBe(3000);
    now = 3_600_000;
    expect(w.take('s', SAVE_RATES)).toBe(0);
  });

  it('gives back a counted call, and does nothing for a key it does not hold', () => {
    const w = new RateWindows(() => 0);
    const one = [{ max: 1, ms: 1000 }];
    expect(w.take('a', one)).toBe(0);
    w.giveBack('a');
    w.giveBack('never');
    expect(w.take('a', one)).toBe(0);
    expect(w.take('a', one)).toBe(1);
  });

  it('forgets the key used longest ago when it holds too many', () => {
    const w = new RateWindows(() => 0, 2);
    const one = [{ max: 1, ms: 1000 }];
    expect([w.take('a', one), w.take('b', one), w.take('c', one)]).toEqual([0, 0, 0]);
    expect(w.take('c', one)).toBe(1);
    expect(w.take('a', one)).toBe(0);
  });
});
