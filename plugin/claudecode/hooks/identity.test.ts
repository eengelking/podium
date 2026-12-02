import { describe, test, expect } from 'claude-code/testing'
import { nameArg, pickIdentity, worthHolding } from './identity.ts'

const none = { userName: '' }
const ed = { userName: 'Ed' }
const dana = { userName: 'Dana' }

describe('which Podium identity a session reports as (#226)', () => {
  test('a session already reporting as a person keeps that name when the shared settings change under it', () => {
    // Claude Code reloads every session's module when a plugin option changes, so the settings now say Dana.
    expect(pickIdentity({ held: ed, env: {}, options: dana })).toEqual(ed)
  })

  test('a session with no identity yet takes the terminal environment ahead of the shared settings', () => {
    expect(pickIdentity({ held: undefined, env: { user: 'Ed' }, options: dana })).toEqual(ed)
  })

  test('the shared settings apply when the terminal sets nothing', () => {
    expect(pickIdentity({ held: undefined, env: {}, options: ed })).toEqual(ed)
    expect(pickIdentity({ held: undefined, env: { user: '  ' }, options: ed })).toEqual(ed)
  })

  test('only a name is held: a held identity with no name gives way to the settings, which may name the config file link', () => {
    expect(worthHolding(ed)).toBe(true)
    expect(worthHolding(none)).toBe(false)
    expect(pickIdentity({ held: none, env: {}, options: ed })).toEqual(ed)
  })

  test('an identity an older reporter held, with a token beside the name, still holds by its name and drops the token', () => {
    const old = { userName: 'Ed', token: 'ed-token' } as { userName: string }
    expect(worthHolding(old)).toBe(true)
    expect(pickIdentity({ held: old, env: {}, options: dana })).toEqual(ed)
  })

  test('a PODIUM_TOKEN in the terminal is ignored, and a stray newline or space around the name is dropped', () => {
    expect(pickIdentity({ held: undefined, env: { user: ' Ed\n', token: 'ed-token' } as never, options: none })).toEqual(ed)
    expect(pickIdentity({ held: undefined, env: { token: 'ed-token' } as never, options: dana })).toEqual(dana)
  })

  test('/podium name takes the text after name, trimmed and cut to 80, in linear time (#515)', () => {
    expect(nameArg('name  x')).toBe('x')
    expect(nameArg('NAME Silverbolt ')).toBe('Silverbolt')
    expect(nameArg('name two words')).toBe('two words')
    expect(nameArg('name ' + 'y'.repeat(100))).toBe('y'.repeat(80))
    expect(nameArg('name')).toBeNull()
    expect(nameArg('names x')).toBeNull()
    expect(nameArg('rename x')).toBeNull()
    expect(nameArg('name' + ' '.repeat(100_000))).toBeNull()
    const long = 'name' + ' '.repeat(100_000) + 'x' + ' '.repeat(100_000)
    const start = Date.now()
    expect(nameArg(long)).toBe('x')
    expect(Date.now() - start).toBeLessThan(1000)
  })
})
