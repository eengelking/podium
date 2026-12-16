import { describe, test, expect } from 'claude-code/testing'
import { hostSyncFs, syncHostIO, type SyncEngineSubset } from './syncHost.ts'
import { FakeHost } from './syncFakeHost.ts'

// The files of a brain sync in Claude Code (#1409, SPEC 13.5 "Files"): what a path is, a file replaced whole by a temporary file moved over it, a removal by `rm`, and every path given to a process as its own argument
// after `--`. The host is a fake with files, folders and links.

const DIR = '/home/me/.claude/projects/-home-me-app/memory'

function setup(o: ConstructorParameters<typeof FakeHost>[0] = {}) {
  const host = new FakeHost(o)
  host.mkdirs(DIR)
  return { host, fs: hostSyncFs(host.io(), () => 'r1') }
}

describe('what a path is', () => {
  test('a path that is not there is none, a file has its mode, a folder has none, and a link says where it really goes', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/a.md`, 'x', 0o640)
    host.link(`${DIR}/l.md`, `${DIR}/a.md`)
    host.link(`${DIR}/dead.md`, `${DIR}/nowhere.md`)
    expect(await fs.stat(`${DIR}/none.md`)).toEqual({ kind: 'none', isLink: false, realPath: null, mode: null })
    expect(await fs.stat(`${DIR}/a.md`)).toEqual({ kind: 'file', isLink: false, realPath: `${DIR}/a.md`, mode: 0o640 })
    expect(await fs.stat(DIR)).toEqual({ kind: 'dir', isLink: false, realPath: DIR, mode: null })
    expect(await fs.stat(`${DIR}/l.md`)).toMatchObject({ kind: 'file', isLink: true, realPath: `${DIR}/a.md` })
    expect(await fs.stat(`${DIR}/dead.md`)).toMatchObject({ kind: 'file', isLink: true, realPath: null })
  })

  test('the mode is read with GNU stat, then BSD stat, and is null when neither answers', async () => {
    for (const [flavor, want] of [['gnu', 0o600], ['bsd', 0o600], ['none', null]] as const) {
      const { host, fs } = setup({ stat: flavor })
      host.put(`${DIR}/a.md`, 'x', 0o600)
      expect((await fs.stat(`${DIR}/a.md`)).mode).toBe(want)
    }
    const { host, fs } = setup({ missing: ['stat'] })
    host.put(`${DIR}/a.md`, 'x')
    expect((await fs.stat(`${DIR}/a.md`)).mode).toBeNull()
  })

  test('a folder is listed by name, and a missing one or a file is null', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/b.md`, 'x').put(`${DIR}/a.md`, 'y').mkdirs(`${DIR}/a.resources`)
    expect(await fs.list(DIR)).toEqual(['a.md', 'a.resources', 'b.md'])
    expect(await fs.list(`${DIR}/nope`)).toBeNull()
    expect(await fs.list(`${DIR}/a.md`)).toBeNull()
  })

  test('a file is read, and a missing one is null', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/a.md`, 'text')
    expect(await fs.read(`${DIR}/a.md`)).toBe('text')
    expect(await fs.read(`${DIR}/none.md`)).toBeNull()
  })
})

describe('replacing a file', () => {
  test('a new file is written to a hidden temporary file in its folder and moved over the target, after its folder is made for its user only', async () => {
    const { host, fs } = setup()
    await fs.writeReplace(`${DIR}/tabs.resources/note.md`, 'new', null)
    expect(host.ran.filter((a) => a[0] === 'mkdir')).toEqual([['mkdir', '-p', '-m', '700', '--', `${DIR}/tabs.resources`]])
    expect(host.ran.find((a) => a[0] === 'mv')).toEqual(['mv', '-f', '--', `${DIR}/tabs.resources/.note.md.r1.sync-tmp`, `${DIR}/tabs.resources/note.md`])
    expect(host.text(`${DIR}/tabs.resources/note.md`)).toBe('new')
    expect(host.names(`${DIR}/tabs.resources`)).toEqual(['note.md'])
  })

  test('an existing folder is not made again, and the file keeps its permission bits', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/a.md`, 'old', 0o664)
    await fs.writeReplace(`${DIR}/a.md`, 'new', 0o664)
    expect(host.ran.some((a) => a[0] === 'mkdir')).toBe(false)
    expect(host.ran).toContainEqual(['chmod', '664', '--', `${DIR}/.a.md.r1.sync-tmp`])
    expect(host.files.get(`${DIR}/a.md`)).toEqual({ text: 'new', mode: 0o664 })
  })

  test('a file with no mode asked is left at the host\'s default for a file it writes', async () => {
    const { host, fs } = setup()
    await fs.writeReplace(`${DIR}/a.md`, 'new', null)
    expect(host.ran.some((a) => a[0] === 'chmod')).toBe(false)
    expect(host.files.get(`${DIR}/a.md`)!.mode).toBe(0o600)
  })

  test('a move that fails leaves the old file as it was and no temporary file, and the write is not made in place', async () => {
    for (const how of ['null', 'throw'] as const) {
      const { host, fs } = setup({ fail: (a) => (a[0] === 'mv' ? how : undefined) })
      host.put(`${DIR}/a.md`, 'old')
      await expect(fs.writeReplace(`${DIR}/a.md`, 'new', null)).rejects.toThrow()
      expect(host.text(`${DIR}/a.md`)).toBe('old')
      expect(host.names(DIR)).toEqual(['a.md'])
    }
  })

  test('a temporary file that cannot be written leaves nothing and the old file', async () => {
    const { host, fs } = setup({ failWrite: () => true })
    host.put(`${DIR}/a.md`, 'old')
    await expect(fs.writeReplace(`${DIR}/a.md`, 'new', null)).rejects.toThrow('EIO')
    expect(host.names(DIR)).toEqual(['a.md'])
  })

  test('a move onto a link replaces the link and never writes through it', async () => {
    const { host, fs } = setup()
    host.put('/home/me/other/target.md', 'target text').link(`${DIR}/a.md`, '/home/me/other/target.md')
    await fs.writeReplace(`${DIR}/a.md`, 'new', null)
    expect(host.links.has(`${DIR}/a.md`)).toBe(false)
    expect(host.text(`${DIR}/a.md`)).toBe('new')
    expect(host.text('/home/me/other/target.md')).toBe('target text')
  })

  test('a folder in the way, and a path that is not absolute, are refused', async () => {
    const { host, fs } = setup()
    host.mkdirs(`${DIR}/a.md`)
    await expect(fs.writeReplace(`${DIR}/a.md`, 'x', null)).rejects.toThrow('folder')
    await expect(fs.writeReplace('-rf', 'x', null)).rejects.toThrow('absolute')
    await expect(fs.writeReplace('a.md', 'x', null)).rejects.toThrow('absolute')
    await expect(fs.remove('-rf')).rejects.toThrow('absolute')
  })

  test('a name that starts with a hyphen goes after `--` as part of an absolute path, never alone', async () => {
    const { host, fs } = setup()
    await fs.writeReplace(`${DIR}/-rf.md`, 'x', null)
    await fs.remove(`${DIR}/-rf.md`)
    for (const argv of host.ran.filter((a) => ['mv', 'rm', 'mkdir'].includes(a[0]!))) {
      const at = argv.indexOf('--')
      expect(at, argv.join(' ')).toBeGreaterThan(0)
      for (const p of argv.slice(at + 1)) expect(p.startsWith('/')).toBe(true)
    }
  })

  test('a host without mkdir rejects, so no file is written', async () => {
    const { host, fs } = setup({ missing: ['mkdir'] })
    await expect(fs.writeReplace(`${DIR}/new/a.md`, 'x', null)).rejects.toThrow()
    expect(host.names(DIR)).toEqual([])
  })
})

describe('removing a file', () => {
  test('a file is removed with rm, and one that cannot be removed throws', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/a.md`, 'x')
    await fs.remove(`${DIR}/a.md`)
    expect(host.ran).toContainEqual(['rm', '-f', '--', `${DIR}/a.md`])
    expect(host.text(`${DIR}/a.md`)).toBeNull()
    host.put(`${DIR}/b.md`, 'x')
    const failing = hostSyncFs(new FakeHost({ fail: () => 'null' }).io())
    await expect(failing.remove(`${DIR}/b.md`)).rejects.toThrow('removed')
    expect(host.text(`${DIR}/b.md`)).toBe('x')
  })

  test('the folder of a memory\'s resources goes with its last file, and stays while it has another', async () => {
    const { host, fs } = setup()
    host.put(`${DIR}/tabs.resources/a.md`, '1').put(`${DIR}/tabs.resources/b.md`, '2')
    await fs.remove(`${DIR}/tabs.resources/a.md`)
    expect(host.dirs.has(`${DIR}/tabs.resources`)).toBe(true)
    await fs.remove(`${DIR}/tabs.resources/b.md`)
    expect(host.dirs.has(`${DIR}/tabs.resources`)).toBe(false)
    host.put(`${DIR}/plain/a.md`, '1')
    await fs.remove(`${DIR}/plain/a.md`)
    expect(host.dirs.has(`${DIR}/plain`)).toBe(true)
  })
})

describe('the engine\'s files and processes', () => {
  test('stat asks for the real path, list gives names, and a command that exits non-zero is null', async () => {
    const calls: string[] = []
    const $: SyncEngineSubset = {
      fs: {
        read: async () => 'text',
        write: async (p, d) => void calls.push(`write ${p} ${d}`),
        stat: async (p, o) => (calls.push(`stat ${p} ${o.resolve}`), { kind: 'file', isLink: false, realPath: p }),
        list: async () => [{ name: 'a.md' }, { name: 'b.md' }],
      },
      process: { run: async (argv, o) => (calls.push(`run ${argv.join(' ')} ${o.timeoutMs}`), { exitCode: argv[0] === 'ok' ? 0 : 1, stdout: 'out' }) },
    }
    const io = syncHostIO($)
    expect(await io.read('/x')).toBe('text')
    await io.write('/x', 'd')
    expect(await io.stat('/x')).toEqual({ kind: 'file', isLink: false, realPath: '/x' })
    expect(await io.list('/d')).toEqual(['a.md', 'b.md'])
    expect(await io.run(['ok'])).toBe('out')
    expect(await io.run(['bad'])).toBeNull()
    expect(calls).toEqual(['write /x d', 'stat /x true', 'run ok 5000', 'run bad 5000'])
  })
})
