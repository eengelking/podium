import { describe, test, expect } from 'claude-code/testing'
import { compactWindowFor, costOf, family,PRICES_AS_OF, priceOf, shortName, windowOf } from './models.ts'

describe('models', () => {
  test('maps aliases and full ids to families', () => {
    expect(family('opus')).toBe('opus')
    expect(family('claude-opus-5-5')).toBe('opus')
    expect(family('sonnet')).toBe('sonnet')
    expect(family('claude-sonnet-5-5')).toBe('sonnet')
    expect(family('haiku')).toBe('haiku')
    expect(family('FABLE')).toBe('fable')
    expect(family('gpt-x')).toBe('other')
    expect(family(null)).toBe('other')
  })

  test('windows: 1M for current models, 200K for Haiku 4.5', () => {
    expect(windowOf('claude-opus-5-5')).toBe(1_000_000)
    expect(windowOf('haiku')).toBe(1_000_000)
    expect(windowOf('claude-haiku-5-5')).toBe(1_000_000)
    expect(windowOf('claude-haiku-4-5')).toBe(200_000)
  })

  test('the compaction window applies to a loop on the main loop\'s model only (#1561)', () => {
    expect(compactWindowFor('claude-opus-5-5[1m]', 'claude-opus-5-5', 400_000)).toBe(400_000)
    expect(compactWindowFor('claude-sonnet-5-5', 'claude-opus-5-5', 400_000)).toBeNull()
    expect(compactWindowFor('claude-opus-5-5', 'claude-opus-5-5', null)).toBeNull()
  })

  test('prices per family and for older ids, dated', () => {
    expect(PRICES_AS_OF).toBe('2026-10-13')
    expect(priceOf('claude-opus-5-5')).toEqual({ input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 })
    expect(priceOf('opus')).toEqual(priceOf('claude-opus-5-5'))
    expect(priceOf('claude-opus-5')?.input).toBe(5)
    expect(priceOf('claude-sonnet-5-5')).toEqual({ input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 })
    expect(priceOf('claude-opus-4-1-20250805')).toEqual({ input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 })
    expect(priceOf('claude-opus-4-20250514')?.input).toBe(15)
    expect(priceOf('claude-opus-4-8')?.input).toBe(5)
    expect(priceOf('claude-haiku-3-5')).toEqual({ input: 0.8, output: 4, cacheRead: 0.08, cacheWrite: 1 })
    expect(priceOf('claude-haiku-5-5')?.output).toBe(0.5)
    expect(priceOf('claude-haiku-4-5')?.input).toBe(1)
    expect(priceOf('claude-fable-5-1')).toEqual({ input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 })
    expect(priceOf('fable')).toEqual(priceOf('claude-fable-5-1'))
  })

  test('a non-Claude model is other, even when its name contains a family word', () => {
    expect(family('llama3.1:8b')).toBe('other')
    expect(family('qwen2.5-coder:32b')).toBe('other')
    expect(family('my-sonnet-finetune:latest')).toBe('other')
    expect(family('opus[1m]')).toBe('opus')
    expect(family('opusplan')).toBe('opus')
    expect(family('us.anthropic.claude-sonnet-5-5')).toBe('sonnet')
  })

  test('a non-Claude model has no price, no window and no cost', () => {
    for (const m of ['llama3.1:8b', 'my-sonnet-finetune:latest', null, undefined]) {
      expect(priceOf(m)).toBeNull()
      expect(windowOf(m)).toBeNull()
      expect(costOf({ input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }, m)).toBeNull()
    }
  })

  test('cost is the sum of tokens times price over a million', () => {
    expect(costOf({ input: 1_000_000, output: 1_000_000, cacheRead: 1_000_000, cacheWrite: 1_000_000 }, 'opus')).toBe(4 + 20 + 0.2 + 5)
    expect(shortName('claude-sonnet-5-5')).toBe('Sonnet')
    expect(shortName('mystery')).toBe('mystery')
  })
})
