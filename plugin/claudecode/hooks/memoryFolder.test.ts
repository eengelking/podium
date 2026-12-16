import { describe, test, expect } from 'claude-code/testing'
import { FakeHost } from './syncFakeHost.ts'
import { findMemoryFolder, memoryFolderPath, projectFolderName, repositoryRoot } from './memoryFolder.ts'

// Where Claude Code keeps a project's memory (#1409, SPEC 13.5 "Memory folder"): `<config folder>/projects/<project>/memory`, one for a repository and its worktrees.

describe('the project folder name', () => {
  test('every character other than a letter or a digit becomes a hyphen', () => {
    expect(projectFolderName('/Users/me/dev/app')).toBe('-Users-me-dev-app')
    expect(projectFolderName('/tmp/a b.c_d/éx')).toBe('-tmp-a-b-c-d--x')
  })

  test('a name Claude Code would shorten is not mapped', () => {
    expect(projectFolderName(`/${'a'.repeat(200)}`)).toBeNull()
    expect(projectFolderName(`/${'a'.repeat(199)}`)).toBe(`-${'a'.repeat(199)}`)
    expect(projectFolderName('')).toBeNull()
  })
})

describe('the memory folder of a project root', () => {
  test('it is under CLAUDE_CONFIG_DIR when that is set, and under ~/.claude when it is not', () => {
    expect(memoryFolderPath('/cfg/claude/', '/home/me', '/home/me/app/')).toBe('/cfg/claude/projects/-home-me-app/memory')
    expect(memoryFolderPath(undefined, '/home/me', '/home/me/app')).toBe('/home/me/.claude/projects/-home-me-app/memory')
    expect(memoryFolderPath('  ', '/home/me/', '/x')).toBe('/home/me/.claude/projects/-x/memory')
  })

  test('with no absolute config folder or home, or a root too long, there is none', () => {
    expect(memoryFolderPath('relative/dir', '/home/me', '/x')).toBeNull()
    expect(memoryFolderPath(undefined, undefined, '/x')).toBeNull()
    expect(memoryFolderPath(undefined, '/home/me', `/${'a'.repeat(300)}`)).toBeNull()
  })
})

describe('the repository root', () => {
  const git = (out: string | null) => new FakeHost({ git: () => out }).io()

  test('it is the folder that holds .git, the same from every worktree', async () => {
    expect(await repositoryRoot(git('/home/me/app/.git\n'), '/home/me/app/.claude/worktrees/x')).toBe('/home/me/app')
    expect(await repositoryRoot(git('/home/me/app/.git/'), '/home/me/app')).toBe('/home/me/app')
  })

  test('outside a repository, in a bare one, or with no git, there is none', async () => {
    expect(await repositoryRoot(git(null), '/tmp/x')).toBeNull()
    expect(await repositoryRoot(git('/srv/repo.git\n'), '/srv')).toBeNull()
    expect(await repositoryRoot(new FakeHost({ missing: ['git'] }).io(), '/tmp/x')).toBeNull()
  })

  test('the working folder goes to git as an argument', async () => {
    const host = new FakeHost({ git: () => '/a/.git' })
    await repositoryRoot(host.io(), '/a/-b')
    expect(host.ran[0]).toEqual(['git', '-C', '/a/-b', 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  })
})

describe('the folder of a session', () => {
  const o = { configDir: undefined, home: '/home/me', cwd: '/home/me/app/.claude/worktrees/x', projectRoot: '/home/me/app/.claude/worktrees/x' }
  const repoMemory = '/home/me/.claude/projects/-home-me-app/memory'
  const treeMemory = '/home/me/.claude/projects/-home-me-app--claude-worktrees-x/memory'

  test('a worktree uses its repository\'s folder', async () => {
    const host = new FakeHost({ git: () => '/home/me/app/.git' })
    host.mkdirs(repoMemory)
    expect(await findMemoryFolder(host.io(), o)).toBe(repoMemory)
  })

  test('a folder Claude Code made for the worktree\'s own path is used when the repository has none', async () => {
    const host = new FakeHost({ git: () => '/home/me/app/.git' })
    host.mkdirs(treeMemory)
    expect(await findMemoryFolder(host.io(), o)).toBe(treeMemory)
  })

  test('when neither is there, the repository\'s path is the answer, for a folder that is made later', async () => {
    const host = new FakeHost({ git: () => '/home/me/app/.git' })
    expect(await findMemoryFolder(host.io(), o)).toBe(repoMemory)
  })

  test('outside a repository the project root decides, and an unmappable root gives none', async () => {
    const host = new FakeHost({ git: () => null })
    expect(await findMemoryFolder(host.io(), { ...o, cwd: '/home/me/notes', projectRoot: '/home/me/notes' })).toBe('/home/me/.claude/projects/-home-me-notes/memory')
    expect(await findMemoryFolder(host.io(), { ...o, configDir: 'relative' })).toBeNull()
  })
})
