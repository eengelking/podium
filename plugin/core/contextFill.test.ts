import { describe, expect, test } from 'claude-code/testing';
import { effectiveWindow, pct } from './contextFill.ts';

describe('effectiveWindow', () => {
  test('is the compaction window when that is under the model\'s', () => expect(effectiveWindow(1_000_000, 400_000)).toBe(400_000));
  test('never goes over the model\'s window', () => expect(effectiveWindow(200_000, 900_000)).toBe(200_000));
  test('is whichever one is known', () => {
    expect(effectiveWindow(1_000_000, null)).toBe(1_000_000);
    expect(effectiveWindow(1_000_000, undefined)).toBe(1_000_000);
    expect(effectiveWindow(null, 400_000)).toBe(400_000);
    expect(effectiveWindow(null, null)).toBeNull();
  });
});

describe('pct', () => {
  test('rounds to one decimal', () => expect(pct(1, 3)).toBe(33.3));
  test('never goes over 100', () => expect(pct(300, 200)).toBe(100));
  test('is null when the tokens or the window are unknown, or the window is 0', () => {
    expect(pct(null, 200)).toBeNull();
    expect(pct(10, null)).toBeNull();
    expect(pct(10, 0)).toBeNull();
  });
  test('0 tokens is 0, not null', () => expect(pct(0, 200)).toBe(0));
});
