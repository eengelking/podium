import { describe, test, expect } from 'claude-code/testing'
import { applySyncPatch, type SyncFolderState } from '../../core/brainSyncEngineTypes.ts'
import { FakeHost } from './syncFakeHost.ts'
import { hostSyncState, newFolderId } from './syncState.ts'

// The reporter's state of its mirrors in Claude Code (#1409, SPEC 13.5): one file in the reporter's own folder that a write merges into, a lock per folder that two sessions on one machine take, and the id of a folder.

const DIR = '/home/me/.podium/brain'
const FILE = `${DIR}/sync-claudecode.json`

function world(o: ConstructorParameters<typeof FakeHost>[0] = {}) {
  const host = new FakeHost(o)
  const clock = { now: 1_800_000_000_000, slept: 0 }
  let n = 0
  const make = () =>
    hostSyncState({
      io: host.io(),
      dir: DIR,
      harness: 'claudecode',
      now: () => clock.now,
      random: () => ((n = (n * 7 + 3) % 97), n / 97),
      sleep: async (ms) => void ((clock.now += ms), (clock.slept += ms)),
    })
  return { host, clock, make }
}

const folder = (id: string, path: string, entries = 0): SyncFolderState =>
  applySyncPatch(null, { upsert: Array.from({ length: entries }, (_, i) => ({ memoryId: `m${i}`, baseVersion: 'v1', fileName: `f${i}.md`, hash: 'h', resources: [], syncedAt: 1 })), remove: [], release: [], lastChange: 'c1' }, { folderId: id, path, includeGlobal: false })

describe('the id of a folder', () => {
  test('an id is 1 to 64 characters the server accepts', () => {
    const id = newFolderId(Math.random)
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/)
    expect(newFolderId(() => 0)).toBe('f-000000000000000000000000')
  })

  test('a folder gets an id once, kept by its path, and another path gets another', async () => {
    const w = world()
    const state = w.make()
    const a = await state.folderIdFor('/home/me/.claude/projects/-a/memory')
    expect(await state.folderIdFor('/home/me/.claude/projects/-a/memory')).toBe(a)
    expect(await w.make().folderIdFor('/home/me/.claude/projects/-a/memory')).toBe(a)
    const b = await state.folderIdFor('/home/me/.claude/projects/-b/memory')
    expect(b).not.toBe(a)
    expect(await state.read(a)).toMatchObject({ folderId: a, path: '/home/me/.claude/projects/-a/memory', includeGlobal: false, entries: [], released: [], lastChange: null, pending: null })
  })

  test('an id the file already has is never made again', async () => {
    const w = world()
    w.host.put(FILE, JSON.stringify({ version: 1, folders: { 'f-000000000000000000000000': folder('f-000000000000000000000000', '/x') } }))
    const state = hostSyncState({ io: w.host.io(), dir: DIR, harness: 'claudecode', now: () => 1, random: (() => { let i = 0; return () => (i++ < 24 ? 0 : 0.5) })(), sleep: async () => {} })
    const id = await state.folderIdFor('/y')
    expect(id).not.toBe('f-000000000000000000000000')
    expect(id).toMatch(/^f-[0-9a-f]{24}$/)
    expect(await state.read('f-000000000000000000000000')).toMatchObject({ path: '/x' })
  })
})

describe('the state file', () => {
  test('it is made for its user only, in a folder made for its user only, and holds each folder by id', async () => {
    const w = world()
    const state = w.make()
    await state.update('f1', () => folder('f1', '/p1', 2))
    expect(w.host.ran).toContainEqual(['mkdir', '-p', '-m', '700', '--', DIR])
    expect(w.host.ran).toContainEqual(['chmod', '700', '--', DIR])
    expect(w.host.files.get(FILE)!.mode).toBe(0o600)
    expect(JSON.parse(w.host.text(FILE)!)).toMatchObject({ version: 1, folders: { f1: { folderId: 'f1', path: '/p1' } } })
    expect(w.host.names(DIR)).toEqual(['sync-claudecode.json'])
    expect((await state.read('f1'))!.entries).toHaveLength(2)
    expect(await state.read('f2')).toBeNull()
  })

  test('a change gets what is there now, and writes made at the same time by two sessions both stay', async () => {
    const w = world()
    const one = w.make()
    const two = w.make()
    await Promise.all([one.update('fa', (c) => (expect(c).toBeNull(), folder('fa', '/a', 1))), two.update('fb', (c) => (expect(c === null || c.folderId === 'fb').toBe(true), folder('fb', '/b', 2))), one.update('fc', () => folder('fc', '/c'))])
    const file = JSON.parse(w.host.text(FILE)!)
    expect(Object.keys(file.folders).sort()).toEqual(['fa', 'fb', 'fc'])
    await two.update('fa', (c) => ({ ...c!, lastChange: 'c2' }))
    expect((await one.read('fa'))!.lastChange).toBe('c2')
    expect((await one.read('fb'))!.entries).toHaveLength(2)
  })

  test('a write that cannot be moved into place leaves the old file, no temporary file and no lock, and says so', async () => {
    const w = world()
    const state = w.make()
    await state.update('f1', () => folder('f1', '/p1', 1))
    const before = w.host.text(FILE)
    const bad = hostSyncState({ io: failingMv(w.host), dir: DIR, harness: 'claudecode', now: () => w.clock.now, random: Math.random, sleep: async () => {} })
    await expect(bad.update('f1', () => folder('f1', '/p1', 5))).rejects.toThrow('moved')
    expect(w.host.text(FILE)).toBe(before)
    expect(w.host.names(DIR)).toEqual(['sync-claudecode.json'])
  })

  test('a file that is not the state is moved aside, not built on and not lost', async () => {
    for (const text of ['not json', '{"version":2,"folders":{}}', '{"version":1,"folders":[]}', 'null']) {
      const w = world()
      w.host.put(FILE, text)
      const state = w.make()
      expect(await state.read('f1')).toBeNull()
      await state.update('f1', () => folder('f1', '/p'))
      expect(w.host.names(DIR).filter((n) => n.startsWith('sync-claudecode.json.unreadable-'))).toHaveLength(1)
      expect(Object.keys(JSON.parse(w.host.text(FILE)!).folders)).toEqual(['f1'])
    }
  })

  test('a read that fails is not a file that is not there: the update throws and the file keeps every other folder', async () => {
    const w = world()
    await w.make().update('fa', () => folder('fa', '/a', 3))
    const before = w.host.text(FILE)
    const failing = world({ failRead: (p) => p === FILE })
    failing.host.files = w.host.files
    failing.host.dirs = w.host.dirs
    const state = failing.make()
    await expect(state.read('fa')).rejects.toThrow('state file')
    await expect(state.update('fb', () => folder('fb', '/b'))).rejects.toThrow('state file')
    await expect(state.folderIdFor('/c')).rejects.toThrow('state file')
    expect(failing.host.text(FILE)).toBe(before)
    expect(failing.host.names(DIR)).toEqual(['sync-claudecode.json'])
  })

  test('a file that is not there, in a folder that is or is not there, is a state with nothing in it', async () => {
    const w = world()
    w.host.mkdirs(DIR)
    expect(await w.make().read('f1')).toBeNull()
    expect(await world().make().read('f1')).toBeNull()
  })

  test('a file that is empty is a state with nothing in it, and is not moved aside', async () => {
    const w = world()
    w.host.put(FILE, '  \n')
    expect(await w.make().read('f1')).toBeNull()
    expect(w.host.names(DIR)).toEqual(['sync-claudecode.json'])
  })

  test('an id that is not a folder id is refused', async () => {
    const w = world()
    const state = w.make()
    for (const id of ['', '../x', 'a/b', '-x', 'x'.repeat(65)]) {
      await expect(state.read(id)).rejects.toThrow('folder id')
      await expect(state.update(id, () => folder('x', '/'))).rejects.toThrow('folder id')
      await expect(Promise.resolve().then(() => state.lock(id))).rejects.toThrow('folder id')
    }
  })

  test('with no way to make a lock folder the write goes on, because the file is still read again and replaced whole', async () => {
    const w = world({ missing: ['mkdir'] })
    w.host.mkdirs(DIR)
    await w.make().update('f1', () => folder('f1', '/p'))
    expect(JSON.parse(w.host.text(FILE)!).folders.f1.path).toBe('/p')
  })
})

describe('the lock of a folder', () => {
  test('the first session gets it, the second does not until the first lets go', async () => {
    const w = world()
    const one = w.make()
    const two = w.make()
    const release = await one.lock('f1')
    expect(release).not.toBeNull()
    expect(await two.lock('f1')).toBeNull()
    expect(await two.lock('f2')).not.toBeNull()
    await release!()
    const again = await two.lock('f1')
    expect(again).not.toBeNull()
    await again!()
    expect(w.host.names(DIR).filter((n) => n.endsWith('.lock'))).toEqual(['sync-claudecode-f2.lock'])
  })

  test('two sessions asking at once: one holds it', async () => {
    const w = world()
    const got = await Promise.all([w.make().lock('f1'), w.make().lock('f1'), w.make().lock('f1')])
    expect(got.filter((g) => g !== null)).toHaveLength(1)
  })

  test('a lock held for longer than its limit is taken over, and the old holder\'s release then leaves the new one alone', async () => {
    const w = world()
    const old = await w.make().lock('f1')
    w.clock.now += 5 * 60_000 + 1
    const fresh = await w.make().lock('f1')
    expect(fresh).not.toBeNull()
    expect(await w.make().lock('f1')).toBeNull()
    await old!()
    expect(await w.make().lock('f1')).toBeNull()
    await fresh!()
    expect(await w.make().lock('f1')).not.toBeNull()
    expect(w.host.names(DIR).filter((n) => n.includes('stale'))).toEqual([])
  })

  test('a lock held for less than its limit is not taken over', async () => {
    const w = world()
    await w.make().lock('f1')
    w.clock.now += 5 * 60_000 - 1
    expect(await w.make().lock('f1')).toBeNull()
  })

  test('a lock folder with no holder file is waited for once and then taken over, and one that is not a date is too', async () => {
    const w = world()
    w.host.mkdirs(`${DIR}/sync-claudecode-f1.lock`)
    expect(await w.make().lock('f1')).not.toBeNull()
    expect(w.clock.slept).toBe(150)
    const x = world()
    x.host.put(`${DIR}/sync-claudecode-f1.lock/holder`, '{"holder":"x","at":"soon"}')
    expect(await x.make().lock('f1')).not.toBeNull()
  })

  test('a holder file that arrives during the wait keeps the lock', async () => {
    const w = world()
    w.host.mkdirs(`${DIR}/sync-claudecode-f1.lock`)
    const state = hostSyncState({
      io: w.host.io(), dir: DIR, harness: 'claudecode', now: () => w.clock.now, random: Math.random,
      sleep: async () => void w.host.put(`${DIR}/sync-claudecode-f1.lock/holder`, JSON.stringify({ holder: 'other', at: w.clock.now })),
    })
    expect(await state.lock('f1')).toBeNull()
  })

  test('a host that cannot make a folder cannot lock, so no sync runs', async () => {
    const w = world({ missing: ['mkdir'] })
    expect(await w.make().lock('f1')).toBeNull()
    const x = world({ fail: (a) => (a[0] === 'mkdir' ? 'null' : undefined) })
    x.host.mkdirs(DIR)
    expect(await x.make().lock('f1')).toBeNull()
  })

  test('a folder id with a colon makes a file name without one', async () => {
    const w = world()
    await w.make().lock('a:b')
    expect(w.host.names(DIR).filter((n) => n.endsWith('.lock'))).toEqual(['sync-claudecode-a_b.lock'])
  })

  test('a stale lock another session already moved aside is made again by the one that asks next', async () => {
    const w = world({ fail: (a) => (a[0] === 'mv' && a[2]!.endsWith('.lock') ? 'null' : undefined) })
    await w.make().lock('f1')
    w.clock.now += 6 * 60_000
    expect(await w.make().lock('f1')).toBeNull()
  })
})

/** The same host, but a move of a state file temporary fails. */
function failingMv(inner: FakeHost) {
  const io = inner.io()
  return { ...io, run: async (argv: string[]) => (argv[0] === 'mv' && argv[3]?.endsWith('.tmp') ? null : io.run(argv)) }
}

// A folder that moved is a new id; the person re-links it in the console (#1411, SPEC 13.5), and the new folder takes over the old one's state.
describe('a folder that was re-linked', () => {
  test('lists the other folders of the file with their paths, so the engine can say which are gone', async () => {
    const w = world()
    const state = w.make()
    const a = await state.folderIdFor('/a/memory')
    const b = await state.folderIdFor('/b/memory')
    expect(await state.others(a)).toEqual([{ folderId: b, path: '/b/memory' }])
    expect(await state.others('nope')).toHaveLength(2)
  })

  test('takes over the entries, the released files and the last change of the old folder, keeps its own path and forgets the old one', async () => {
    const w = world()
    const state = w.make()
    const old = await state.folderIdFor('/old/memory')
    const now = await state.folderIdFor('/new/memory')
    await state.update(old, () => ({ ...folder(old, '/old/memory', 2), includeGlobal: true, lastChange: 'c9', released: [{ memoryId: 'r1', fileName: 'r.md' }] }))
    expect(await state.adopt(now, old)).toBe(true)
    expect(await state.read(now)).toMatchObject({ folderId: now, path: '/new/memory', includeGlobal: true, lastChange: 'c9', released: [{ memoryId: 'r1', fileName: 'r.md' }] })
    expect((await state.read(now))!.entries.map((e) => e.memoryId)).toEqual(['m0', 'm1'])
    expect(await state.read(old)).toBeNull()
    // Another session reading the file sees the same, and there is nothing left to take.
    expect(await w.make().adopt(now, old)).toBe(false)
    expect(await state.adopt(now, now)).toBe(false)
  })

  test('refuses an id that is not a folder id', async () => {
    const state = world().make()
    await expect(state.adopt('bad id', 'f1')).rejects.toThrow('not a folder id')
    await expect(state.adopt('f1', 'bad id')).rejects.toThrow('not a folder id')
  })
})
