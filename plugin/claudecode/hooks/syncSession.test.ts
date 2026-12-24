import { describe, test, expect } from 'claude-code/testing'
import { SUBAGENT_BRAIN } from '../../core/brainTools.ts'
import { AUTO_MEMORY_OFF, LINK_SAVES_MAX, SyncSession, TOOL_WAIT_MS, tookSave } from './syncSession.ts'
import { pass, PODIUM, record, ROOT, SESSION, settle, world, write, type World } from './syncSessionWorld.ts'

// The reporter's side of the sync of the brain with Claude Code's memory files (#1409, SPEC 13.5): when a sync runs (a session's start or resume, the tool, a save, the end), that it is one at a time and never held for a turn,
// what the person is told, and the `[[name]]` links. The engine is the real one over Claude Code's real format and files on a fake host; the server is a script. The wiring in `register.ts` is in `syncMod.test.ts`.

describe('which call is a save Podium took (#1409)', () => {
  const ok = (body: unknown) => ({ status: 200, text: JSON.stringify(body) })
  test('a new memory and a change that changed something are saves taken', () => {
    expect(tookSave('POST', '/api/fleet/sessions/s/brain/memories', ok({ ok: true, created: true }))).toBe(true)
    expect(tookSave('PUT', '/api/fleet/sessions/s/brain/memories/m1', ok({ ok: true, changed: true }))).toBe(true)
  })
  test('a list of similar memories, a queued save, an unchanged one and a refusal are not', () => {
    expect(tookSave('POST', '/x/brain/memories', ok({ ok: true, similar: [] }))).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', ok({ ok: true, queued: true }))).toBe(false)
    expect(tookSave('PUT', '/x/brain/memories/m1', ok({ ok: true, changed: false }))).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', ok({ ok: false }))).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', { status: 403, text: '{"ok":true,"created":true}' })).toBe(false)
  })
  test('another call, an unreachable server and text that is not JSON are not', () => {
    expect(tookSave('GET', '/x/brain/memories', ok({ ok: true, created: true }))).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', 'unreachable')).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', 'unanswered')).toBe(false)
    expect(tookSave('POST', '/x/brain/memories', { status: 200, text: 'not json' })).toBe(false)
  })
})

const ID = (n: number) => `m${n}`
/** A server with some memories, all written to the folder by the first sync. */
function serving(w: World, memories: { name: string; body?: string }[]) {
  const entries = memories.map((m, i) => {
    w.brain.versions.set(`v${i}`, record(m.name, m.body ?? 'text'))
    return write(ID(i), `v${i}`, m.name)
  })
  w.brain.plans = [entries]
}

/** Lets a sync that nothing waits for finish. */
const done = () => settle()

describe('a sync at the start of a session', () => {
  test('a start syncs once, in the background, and a resume or a fork does too; a compaction and a /clear do not', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    s.begin('compact')
    s.begin('clear')
    s.begin(undefined)
    await done()
    expect(w.brain.routes('/plan')).toHaveLength(0)
    s.begin('startup')
    s.begin('startup')
    await done()
    expect(w.brain.routes('/plan'), 'once for the session').toHaveLength(1)
    // a resumed session is another id, and so is one forked
    for (const source of ['resume', 'fork']) {
      w.set.sessionId = `${source}-id`
      s.begin(source)
      await done()
    }
    expect(w.brain.routes('/plan')).toHaveLength(3)
  })

  test('the hook that comes before the session is known waits for it: the sync goes when the session starts', async () => {
    const w = world()
    w.set.sessionId = null
    const s = new SyncSession(w.host)
    s.begin('startup')
    s.launch()
    await done()
    expect(w.brain.routes('/plan')).toHaveLength(0)
    w.set.sessionId = SESSION
    s.launch()
    await done()
    expect(w.brain.routes('/plan')).toHaveLength(1)
    s.launch()
    await done()
    expect(w.brain.routes('/plan'), 'a start is synced once').toHaveLength(1)
  })

  test('nothing runs when the brain option is not sync or the session is over', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    w.set.wanted = false
    s.begin('startup')
    await done()
    w.set.wanted = true
    w.set.live = false
    s.begin('startup')
    await done()
    expect(w.brain.calls).toEqual([])
    expect(w.notices).toEqual([])
  })

  test('the first report is made when the session has none yet, and nothing is asked of a Podium that was not reached', async () => {
    const w = world()
    w.set.reported = false
    const s = new SyncSession(w.host)
    s.begin('startup')
    await done()
    expect(w.reports).toBe(1)
    expect(w.brain.calls, 'no report went through').toEqual([])
    expect(w.notices).toEqual([])
  })

  test('the person\'s direction or the memory mode makes it a quiet nothing: no notice, no word of the direction, and no write after a save', async () => {
    const w = world()
    w.brain.refuse.set('/plan', { status: 403, code: 'brain-off' })
    const s = new SyncSession(w.host)
    s.begin('startup')
    await done()
    expect(w.brain.routes('/plan')).toHaveLength(1)
    expect(w.notices).toEqual([])
    s.afterSave()
    await done()
    expect(w.brain.routes('/plan'), 'the folder does not sync, so a save writes nothing').toHaveLength(1)
    const answer = await s.tool(false)
    expect(answer).toContain('not syncing for this session')
    expect(answer).not.toMatch(/pull|both|direction/)
  })

  test('a server that cannot be reached is quiet at the start, and says so to the model that asked', async () => {
    const w = world()
    w.host.call = async () => 'unreachable'
    const s = new SyncSession(w.host)
    s.begin('startup')
    await done()
    expect(w.notices).toEqual([])
    expect(await s.tool(false)).toContain('cannot be reached')
  })

  test('a memory folder that cannot be found syncs nothing', async () => {
    const w = world()
    w.set.place = false
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toContain('memory folder could not be found')
    expect(w.brain.calls).toEqual([])
  })
})

describe('the tool', () => {
  test('a subagent is refused in the other tools\' words and nothing is asked of Podium', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    expect(await s.tool(true)).toBe(SUBAGENT_BRAIN)
    expect(w.brain.calls).toEqual([])
  })

  test('it is not offered a sync when the option is not sync or the session ended', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    w.set.wanted = false
    expect(await s.tool(false)).toContain('not syncing memory files')
    w.set.wanted = true
    w.set.live = false
    expect(await s.tool(false)).toContain('not syncing memory files')
    expect(w.brain.calls).toEqual([])
  })

  test('the answer is the report of the sync, the file is written, and the person is told too', async () => {
    const w = world()
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 1 written.')
    expect(w.files.text(`${ROOT}/tabs.md`)).toContain('name: Tabs')
    expect(w.notices).toEqual(['Podium: Synced: 1 written.'])
    // the second sync has nothing to change
    w.brain.plans = [[]]
    expect(await s.tool(false)).toBe('Synced: nothing to change.')
    expect(w.notices, 'a sync with nothing to say says nothing').toHaveLength(1)
    expect(w.files.names(PODIUM).filter((n) => n.endsWith('.lock')), 'the folder\'s lock is let go').toEqual([])
  })

  test('a sync that takes longer than the tool\'s wait answers "still running", goes on, and a second call is given the one that runs', async () => {
    const w = world()
    w.brain.hang.add('/plan')
    const s = new SyncSession(w.host)
    const first = s.tool(false)
    await settle()
    expect(w.clock.waiting.some((x) => x.ms === TOOL_WAIT_MS)).toBe(true)
    await pass(w)
    expect(await first).toContain('still running')
    const second = s.tool(false)
    await pass(w)
    expect(await second).toContain('still running')
    expect(w.brain.routes('/plan'), 'one sync, not two').toHaveLength(1)
  })

  test('a call that comes while the start\'s sync runs is given its answer', async () => {
    const w = world()
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    s.begin('startup')
    expect(await s.tool(false)).toBe('Synced: 1 written.')
    expect(w.brain.routes('/plan')).toHaveLength(1)
  })

  test('a call that failed to be made is answered in words and does not throw', async () => {
    const w = world()
    w.host.place = async () => {
      throw new Error('boom')
    }
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toContain('could not finish')
  })
})

describe('what the person is told', () => {
  test('with auto memory off by the environment, the person is told that Claude Code does not load the files, once', async () => {
    const w = world()
    w.set.autoMemoryOff = true
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    await s.tool(false)
    expect(w.notices).toEqual([`Podium: Synced: 1 written. ${AUTO_MEMORY_OFF}`])
    w.brain.plans = [[write('m9', 'v9', 'More')]]
    w.brain.versions.set('v9', record('More'))
    await s.tool(false)
    expect(w.notices[1], 'told once for the session').toBe('Podium: Synced: 1 written.')
  })

  test('when it is not known yet the system prompt\'s section says it later, and that is when the person is told; with it on they are not', async () => {
    const w = world()
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    await s.tool(false)
    expect(w.notices).toEqual(['Podium: Synced: 1 written.'])
    s.nativeMemory(false)
    expect(w.notices).toEqual(['Podium: Synced: 1 written.', `Podium: ${AUTO_MEMORY_OFF}`])
    s.nativeMemory(false)
    expect(w.notices, 'once').toHaveLength(2)

    const on = world()
    serving(on, [{ name: 'Tabs' }])
    const t = new SyncSession(on.host)
    await t.tool(false)
    t.nativeMemory(true)
    t.nativeMemory(false)
    expect(on.notices, 'on, then a later off with nothing owed').toEqual(['Podium: Synced: 1 written.'])
  })

  test('a sync that wrote no file does not say anything of auto memory', async () => {
    const w = world()
    w.set.autoMemoryOff = true
    w.brain.plans = [[{ outcome: 'conflict', reason: 'edit-against-delete', memoryId: 'm1', file: null, name: 'Tabs', version: 'v1', base: 'v0' }]]
    const s = new SyncSession(w.host)
    const answer = await s.tool(false)
    expect(answer).toContain('1 conflict')
    expect(w.notices).toHaveLength(1)
    expect(w.notices[0]).not.toContain('auto memory')
  })

  test('a steady state that repeats at every start (an edit a reporter that only reads does not upload, a file left alone) is in the answer but is not told to the person', async () => {
    const w = world()
    w.brain.direction = 'pull'
    w.brain.plans = [[{ outcome: 'nothing', reason: 'not-uploaded', memoryId: 'm1', file: 'a.md', name: 'A', version: 'v1', base: 'v1' }]]
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 1 edit not uploaded (this reporter only reads).')
    expect(w.notices).toEqual([])
    w.brain.plans = [[write('m2', 'v2', 'New')]]
    w.brain.versions.set('v2', record('New'))
    await s.tool(false)
    expect(w.notices).toEqual(['Podium: Synced: 1 written.'])
  })

  test('a courtesy that runs out of its time starts no more work, writes nothing, lets go of the lock and says nothing', async () => {
    const w = world()
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    await s.tool(false)
    w.notices.length = 0
    w.brain.plans = [[write('m9', 'v9', 'More')]]
    w.brain.versions.set('v9', record('More'))
    // The plan takes longer than the time the courtesy was given.
    w.brain.gate = new Promise((r) => setTimeout(r, 250))
    await s.courtesy(w.clock.now + 150)
    expect(w.files.text(`${ROOT}/more.md`)).toBeNull()
    expect(w.notices).toEqual([])
    expect(w.files.names(PODIUM).filter((n) => n.endsWith('.lock'))).toEqual([])
  })

  test('a courtesy at the end of a session says nothing', async () => {
    const w = world()
    serving(w, [{ name: 'Tabs' }])
    const s = new SyncSession(w.host)
    await s.tool(false)
    w.notices.length = 0
    w.brain.plans = [[write('m9', 'v9', 'More')]]
    w.brain.versions.set('v9', record('More'))
    await s.courtesy(w.clock.now + 800)
    expect(w.files.text(`${ROOT}/more.md`)).toContain('name: More')
    expect(w.notices).toEqual([])
  })
})

describe('a memory the model saved', () => {
  test('is written to its file by a sync when this session\'s folder syncs, and not otherwise', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    s.afterSave()
    await done()
    expect(w.brain.routes('/plan'), 'no sync ran in this session yet').toHaveLength(0)
    await s.tool(false)
    w.brain.plans = [[write('m7', 'v7', 'Saved')]]
    w.brain.versions.set('v7', record('Saved'))
    s.afterSave()
    await done()
    expect(w.files.text(`${ROOT}/saved.md`)).toContain('name: Saved')
  })

  test('a save during the first sync of the session, before it is known to sync, is written by one more sync after it', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    let release = () => {}
    w.brain.gate = new Promise<void>((resolve) => (release = resolve))
    s.begin('startup')
    await settle()
    w.brain.plans = [[write('m7', 'v7', 'Saved')]]
    w.brain.versions.set('v7', record('Saved'))
    s.afterSave()
    release()
    await done()
    expect(w.brain.routes('/plan'), 'the start sync, then one for the save').toHaveLength(2)
    expect(w.files.text(`${ROOT}/saved.md`)).toContain('name: Saved')
  })

  test('a save while a sync runs is followed by one more sync, not by one for each', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    await s.tool(false)
    const before = w.brain.routes('/plan').length
    let release = () => {}
    w.brain.gate = new Promise<void>((resolve) => (release = resolve))
    s.afterSave()
    await settle()
    s.afterSave()
    s.afterSave()
    expect(w.brain.routes('/plan'), 'the one that runs').toHaveLength(before + 1)
    release()
    await done()
    expect(w.brain.routes('/plan'), 'and one more after it').toHaveLength(before + 2)
  })

  test('is not written after the session ended or when the option is not sync', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    await s.tool(false)
    const plans = w.brain.routes('/plan').length
    w.set.live = false
    s.afterSave()
    w.set.live = true
    w.set.wanted = false
    s.afterSave()
    await done()
    expect(w.brain.routes('/plan')).toHaveLength(plans)
  })
})

describe('the end of a session', () => {
  test('a sync that ran this session tries once more, inside the time left, with every call bounded by it', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    await s.tool(false)
    const plans = w.brain.routes('/plan').length
    w.waits.length = 0
    await s.courtesy(w.clock.now + 800)
    expect(w.brain.routes('/plan')).toHaveLength(plans + 1)
    expect(Math.max(...w.waits), 'no call waits past the cutoff').toBeLessThanOrEqual(800)
  })

  test('it does not start when no sync ran, when one is running, or when too little time is left', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    await s.courtesy(w.clock.now + 800)
    expect(w.brain.calls, 'no sync ran in this session').toEqual([])
    await s.tool(false)
    const plans = w.brain.routes('/plan').length
    await s.courtesy(w.clock.now + 50)
    expect(w.brain.routes('/plan')).toHaveLength(plans)
  })

  test('a call after the cutoff is not made: the engine stops, lets go of the lock, and nothing is said', async () => {
    const w = world()
    const s = new SyncSession(w.host)
    await s.tool(false)
    const calls = w.brain.calls.length
    // the clock is past the cutoff by the time the engine makes its first call
    const now = w.host.now
    let reads = 0
    w.host.now = async () => (++reads > 1 ? w.clock.now + 5_000 : now())
    w.notices.length = 0
    await s.courtesy(w.clock.now + 800)
    expect(w.brain.calls, 'no call went out').toHaveLength(calls)
    expect(w.files.names(PODIUM).filter((n) => n.endsWith('.lock')), 'the lock is let go').toEqual([])
    expect(w.notices).toEqual([])
  })
})

describe('[[name]] links become related edges', () => {
  const links = (w: World) => w.brain.other.filter((o) => o.method === 'PUT')

  test('a name that is exactly one memory of this folder is a link, made by the save route with the version just synced, and a repeat sync makes none', async () => {
    const w = world()
    serving(w, [{ name: 'Alpha', body: 'see [[Beta]] and [[beta|the other]] and [[Nobody]] and [[Alpha]]' }, { name: 'Beta' }])
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 2 written. Made 1 related link from [[name]] in the files.')
    expect(links(w)).toEqual([{ method: 'PUT', path: `/api/fleet/sessions/${SESSION}/brain/memories/m0`, body: { version: 'v0', links: [{ kind: 'related', id: 'm1' }] } }])
    // the next sync has nothing to write, so the engine names no link
    w.brain.plans = [[]]
    expect(await s.tool(false)).toBe('Synced: nothing to change.')
    expect(links(w)).toHaveLength(1)
  })

  test('a name that two memories have, or none, is kept as text and makes no edge', async () => {
    const w = world()
    serving(w, [{ name: 'Alpha', body: '[[Twin]] [[Missing]]' }, { name: 'Twin' }, { name: 'Twin!' }])
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 3 written.')
    expect(links(w)).toEqual([])
  })

  test('a reporter at Read, or set to pull, changes nothing in the brain: no link is made', async () => {
    const w = world()
    w.brain.direction = 'pull'
    serving(w, [{ name: 'Alpha', body: '[[Beta]]' }, { name: 'Beta' }])
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 2 written.')
    expect(links(w)).toEqual([])
  })

  test('a refused link, a stale version and a server that stops are the links\' alone: the sync is reported as it was, and a spent rate ends the rest', async () => {
    const w = world()
    const memories = Array.from({ length: 4 }, (_, i) => ({ name: `Note ${i}`, body: `[[Hub]]` }))
    serving(w, [...memories, { name: 'Hub' }])
    w.brain.saves.status = 429
    const s = new SyncSession(w.host)
    expect(await s.tool(false)).toBe('Synced: 5 written.')
    expect(links(w), 'the first answer 429 ended the links').toHaveLength(1)
  })

  test('at most LINK_SAVES_MAX memories are linked in one sync', async () => {
    const w = world()
    const memories = Array.from({ length: LINK_SAVES_MAX + 3 }, (_, i) => ({ name: `Note ${i}`, body: `[[Hub]]` }))
    serving(w, [...memories, { name: 'Hub' }])
    const s = new SyncSession(w.host)
    await s.tool(false)
    expect(links(w)).toHaveLength(LINK_SAVES_MAX)
  })

  test('a link from a memory is not made through a file that cannot be read', async () => {
    const w = world()
    serving(w, [{ name: 'Alpha', body: '[[Beta]]' }, { name: 'Beta' }])
    const s = new SyncSession(w.host)
    // Beta's file goes missing between the sync and the names being read: it is not a target
    const files = w.host.place
    w.host.place = async () => {
      const p = (await files())!
      const read = p.fs.read
      p.fs.read = async (path) => (path.endsWith('/beta.md') && w.brain.routes('/confirm').length > 0 ? null : read(path))
      return p
    }
    expect(await s.tool(false)).toBe('Synced: 2 written.')
    expect(links(w)).toEqual([])
  })
})

// What the console needs of a plan (#1411, SPEC 13.5): what the folder is called, and which of the machine's other folders are gone, so that a moved folder can be re-linked.
describe('what a plan says of the folder', () => {
  test('names the folder and the other folders of the machine whose paths are gone, and no folder that is still there', async () => {
    const w = world()
    const place = await w.host.place()
    const there = '/home/me/.claude/projects/-home-me-there/memory'
    const gone = '/home/me/.claude/projects/-home-me-gone/memory'
    w.files.mkdirs(there)
    const thereId = await place!.state.folderIdFor(there)
    const goneId = await place!.state.folderIdFor(gone)
    const base = w.host.place
    w.host.place = async () => ({ ...(await base())!, label: 'The app memory folder' })
    const s = new SyncSession(w.host)
    await s.tool(false)
    const folder = (w.brain.routes('/plan')[0]!.body as { folder: { label?: string; missing?: string[] } }).folder
    expect(folder.label).toBe('The app memory folder')
    expect(folder.missing).toEqual([goneId])
    expect(folder.missing).not.toContain(thereId)
  })

  test('says neither when it has no name and no other folder', async () => {
    const w = world()
    await new SyncSession(w.host).tool(false)
    const folder = (w.brain.routes('/plan')[0]!.body as { folder: object }).folder
    expect(folder).toEqual({ exists: true, readable: true, managedFiles: 0 })
  })
})
