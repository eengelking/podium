import { describe, test, expect } from 'claude-code/testing'
import { buildId, modBuild, modNightly, withBuild } from './build.ts'
import type { Runner } from './git.ts'

const ROOT = '/dev/podium/plugin/claudecode'

function runner(map: Record<string, { exitCode?: number; stdout?: string }>): Runner {
  return async (argv) => {
    const r = map[argv.slice(3).join(' ')]
    return { exitCode: r?.exitCode ?? (r ? 0 : 128), stdout: r?.stdout ?? '' }
  }
}

const checkout = {
  'ls-files --error-unmatch .claude-plugin/plugin.json': { stdout: '.claude-plugin/plugin.json\n' },
  'rev-parse --short=8 HEAD': { stdout: 'a1b2c3d4\n' },
  'status --porcelain -- .': { stdout: '' },
}

describe('buildId (#400)', () => {
  test('is none at a clean release tag and the hash anywhere else', () => {
    expect(buildId('a1b2c3d4', 'v1.1.0', false)).toBeNull()
    expect(buildId('a1b2c3d4', '', false)).toBe('a1b2c3d4')
    expect(buildId('a1b2c3d4', 'v1.1.0-rc1', false)).toBe('a1b2c3d4')
  })

  test('marks local edits, even on a release tag', () => {
    expect(buildId('a1b2c3d4', '', true)).toBe('a1b2c3d4-dirty')
    expect(buildId('a1b2c3d4', 'v1.1.0', true)).toBe('a1b2c3d4-dirty')
  })
})

describe('modBuild (#400)', () => {
  test('is the commit when the mod runs from a dev checkout', async () => {
    expect(await modBuild(runner(checkout), ROOT)).toBe('a1b2c3d4')
  })

  test('is none at a release tag', async () => {
    expect(await modBuild(runner({ ...checkout, 'describe --exact-match --tags HEAD': { stdout: 'v1.1.0\n' } }), ROOT)).toBeNull()
  })

  test('marks a checkout with edits under the mod folder', async () => {
    expect(await modBuild(runner({ ...checkout, 'status --porcelain -- .': { stdout: ' M hooks/register.ts\n' } }), ROOT)).toBe('a1b2c3d4-dirty')
  })

  test('is none for an installed copy, which is a release', async () => {
    expect(await modBuild(runner({}), ROOT)).toBeNull()
  })

  test('is none when the mod folder sits in some other repository, such as one that holds a home directory', async () => {
    const { 'ls-files --error-unmatch .claude-plugin/plugin.json': _tracked, ...other } = checkout
    expect(await modBuild(runner(other), ROOT)).toBeNull()
  })

  test('is none when git cannot name a commit, or the runner throws', async () => {
    expect(await modBuild(runner({ 'ls-files --error-unmatch .claude-plugin/plugin.json': { stdout: 'x' } }), ROOT)).toBeNull()
    expect(await modBuild(async () => { throw new Error('no git') }, ROOT)).toBeNull()
  })
})

describe('modNightly (#1394)', () => {
  const at = (text: string | null) => async (path: string) => (path === `${ROOT}/.claude-plugin/dev-build.json` ? text : null)
  const stamped = (o: object) => at(JSON.stringify(o))
  const base = { commit: 'a1b2c3d4', tag: '', dirty: false }

  test('is the day a nightly\'s stamp records', async () => {
    expect(await modNightly(ROOT, stamped({ ...base, nightly: '20261201' }))).toBe('20261201')
  })
  test('is none for a stamp without one, a day that is not a day, a stamp at a release tag, or a file that cannot be read', async () => {
    expect(await modNightly(ROOT, stamped(base))).toBeNull()
    expect(await modNightly(ROOT, stamped({ ...base, nightly: '2026-12-01' }))).toBeNull()
    expect(await modNightly(ROOT, stamped({ ...base, nightly: 20261201 }))).toBeNull()
    expect(await modNightly(ROOT, stamped({ ...base, tag: 'v1.8.0', nightly: '20261201' }))).toBeNull()
    expect(await modNightly(ROOT, at(null))).toBeNull()
    expect(await modNightly(ROOT, at('not json'))).toBeNull()
    expect(await modNightly(ROOT, async () => { throw new Error('denied') })).toBeNull()
  })
})

describe('modBuild from a built folder (#927)', () => {
  const untracked = {}
  const stamp = (o: object) => async (path: string) => (path === `${ROOT}/.claude-plugin/dev-build.json` ? JSON.stringify(o) : null)

  test('reads the stamp the build left when the folder is not tracked', async () => {
    expect(await modBuild(runner(untracked), ROOT, stamp({ commit: 'a1b2c3d4', tag: '', dirty: false }))).toBe('a1b2c3d4')
  })

  // A nightly's archive may be installed where there is no git, and the runner can then throw rather than exit (#1394).
  test('reads the stamp where git cannot be run at all', async () => {
    const noGit = async () => { throw new Error('no git') }
    expect(await modBuild(noGit, ROOT, stamp({ commit: 'a1b2c3d4', tag: '', dirty: false }))).toBe('a1b2c3d4')
  })

  test('marks a stamp taken from a checkout with edits', async () => {
    expect(await modBuild(runner(untracked), ROOT, stamp({ commit: 'a1b2c3d4', tag: '', dirty: true }))).toBe('a1b2c3d4-dirty')
  })

  test('is none for a stamp at a clean release tag', async () => {
    expect(await modBuild(runner(untracked), ROOT, stamp({ commit: 'a1b2c3d4', tag: 'v1.1.0', dirty: false }))).toBeNull()
  })

  test('is none for a corrupt, incomplete or missing stamp, or a reader that throws', async () => {
    expect(await modBuild(runner(untracked), ROOT, async () => '{not json')).toBeNull()
    expect(await modBuild(runner(untracked), ROOT, stamp({ tag: '' }))).toBeNull()
    expect(await modBuild(runner(untracked), ROOT, async () => null)).toBeNull()
    expect(await modBuild(runner(untracked), ROOT, async () => { throw new Error('denied') })).toBeNull()
  })

  test('lets the tracked checkout win over a stamp', async () => {
    expect(await modBuild(runner(checkout), ROOT, stamp({ commit: 'ffffffff', tag: '', dirty: false }))).toBe('a1b2c3d4')
  })
})

describe('withBuild (#400)', () => {
  test('puts a dev build after the version, set off by a pipe, and leaves a release as it was', () => {
    expect(withBuild('podium v1.1.0', 'a1b2c3d4')).toBe('podium v1.1.0 | dev: a1b2c3d4')
    expect(withBuild('podium v1.1.0', null)).toBe('podium v1.1.0')
    expect(withBuild('podium v1.1.0', undefined)).toBe('podium v1.1.0')
  })
})
