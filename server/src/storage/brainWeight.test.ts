// The weight arithmetic of the brain (#1400, SPEC 13.4): amounts, lazy fading by half-life, the cap on the use part and a half-life change that is still being applied.
import { describe, expect, it } from 'vitest';
import { DAY_MS } from './brainRows.js';
import { DEFAULT_WEIGHT_SETTINGS, WEIGHT_KEYS, WEIGHT_RANGES, addToWeight, dayOf, fadeTo, settledWeight, settingsOf, useAmount, voteAmount, weightAt, weightSettingError, weightStateOf } from './brainWeight.js';

const S = weightStateOf(undefined);
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 9);

describe('the weight settings', () => {
  it('start at the amounts of SPEC 13.4 and stand for a saved value, taking a default for a field that is missing or out of range', () => {
    expect(settingsOf(S)).toEqual({ use: 1, up: 3, notRelevant: -1, down: -4, useCap: 10, halfLifeDays: 90 });
    expect(settingsOf(weightStateOf({ up: 5, down: 99, useCap: 'x' }))).toEqual({ ...DEFAULT_WEIGHT_SETTINGS, up: 5 });
    expect(weightStateOf({ fade: { until: 5, halfLifeDays: 30 } }).fade).toEqual({ until: 5, halfLifeDays: 30 });
    expect(weightStateOf({ fade: { until: 'x', halfLifeDays: 30 } }).fade).toBeNull();
    expect(weightStateOf({ fade: { until: 5, halfLifeDays: 0 } }).fade).toBeNull();
  });

  it('checks each value against its range', () => {
    for (const k of WEIGHT_KEYS) {
      const { min, max } = WEIGHT_RANGES[k];
      expect(weightSettingError(k, min)).toBeNull();
      expect(weightSettingError(k, max)).toBeNull();
      expect(weightSettingError(k, max + 1)).toEqual(expect.any(String));
      expect(weightSettingError(k, 'x')).toEqual(expect.any(String));
    }
  });

  it('picks the amount of a vote reason and of a use kind', () => {
    expect(voteAmount(S, 'up')).toBe(3);
    for (const r of ['wrong', 'outdated', 'unsafe'] as const) expect(voteAmount(S, r)).toBe(-4);
    expect(useAmount(S, 'use')).toBe(1);
    expect(useAmount(S, 'not-relevant')).toBe(-1);
  });
});

describe('fading and adding', () => {
  it('halves after the half-life, and time running backwards fades nothing', () => {
    near(fadeTo(8, 0, 90 * DAY_MS, S), 4);
    near(fadeTo(8, 90 * DAY_MS, 0, S), 8);
  });

  it('caps the use part when it is written and adds a vote without a cap', () => {
    let w = { use: 9.5, vote: 0, at: 0 };
    w = addToWeight(w, 'use', 1, 0, 0, S);
    expect(w.use).toBe(10);
    w = addToWeight(w, 'vote', 3, 0, 0, S);
    expect(weightAt(w, 0, S)).toBe(13);
    w = addToWeight(w, 'vote', -4, 3, 0, S);
    expect(w.vote).toBe(-4);
  });

  it('reads the use part at the cap when the cap is lowered', () => {
    expect(weightAt({ use: 10, vote: 1, at: 0 }, 0, { ...S, useCap: 4 })).toBe(5);
  });

  it('reads a half-life change that is still being applied as the old half-life up to the change and the new one after', () => {
    const state = { ...S, halfLifeDays: 30, fade: { until: 90 * DAY_MS, halfLifeDays: 90 } };
    near(fadeTo(8, 0, 120 * DAY_MS, state), 8 * 0.5 * 0.5 ** 1);
    near(fadeTo(8, 0, 45 * DAY_MS, state), 8 * 0.5 ** 0.5);
    const w = settledWeight({ use: 8, vote: 4, at: 0 }, state);
    expect(w).toMatchObject({ at: 90 * DAY_MS });
    near(w.use, 4);
    near(w.vote, 2);
    const done = { use: 1, vote: 1, at: 91 * DAY_MS };
    expect(settledWeight(done, state)).toBe(done);
    expect(settledWeight(done, S)).toBe(done);
  });

  it('counts UTC days', () => {
    expect(dayOf(DAY_MS - 1)).toBe(0);
    expect(dayOf(DAY_MS)).toBe(1);
  });
});
