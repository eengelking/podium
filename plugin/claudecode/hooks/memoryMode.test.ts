import { describe, test, expect } from 'claude-code/testing'
import type { BrainLoadAnswer, BrainLoadItem } from '../../core/protocol.ts'
import type { PeerCallOutcome } from '../../core/peerTools.ts'
import { BLOCK_NAME, MemoryMode, type MemoryHost } from './memoryMode.ts'

// Memory mode in Claude Code (#1430, SPEC 13.12): what the three hooks do with what the engine gave them, when the brain is not the memory, when native memory is on, and what a stopped server may hold.

const item = (n: number): BrainLoadItem => ({
  id: `id${n}`, kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: `name ${n}`, description: `about ${n}`, tags: [], pinned: false, weight: 1, writtenBy: { kind: 'person', name: 'Maya' },
})
const load = (items: BrainLoadItem[], over: Record<string, unknown> = {}): BrainLoadAnswer & Record<string, unknown> => ({ ok: true, mode: 'memory', project: null, items, total: items.length, ...over })
const json = (status: number, body: unknown): PeerCallOutcome => ({ status, text: JSON.stringify(body) })
const match = { id: 'm1', kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: 'match', description: 'd', tags: [], resources: [], weight: 1, supersededBy: [] }

function world(reply: (method: string, path: string, body: unknown) => Promise<PeerCallOutcome> | PeerCallOutcome, over: Partial<MemoryHost> = {}) {
  const w = {
    t: 1_000_000,
    wanted: true,
    reported: true,
    person: true,
    calls: [] as { method: string; path: string; body: unknown }[],
    notices: [] as string[],
    changed: 0,
    invalidated: 0,
    reports: 0,
    waiting: [] as { ms: number; end: () => void }[],
    mode: null as unknown as MemoryMode,
  }
  const host: MemoryHost = {
    wanted: () => w.wanted,
    sessionId: () => 's1',
    reported: () => w.reported,
    report: async () => void w.reports++,
    call: () => async (method, path, body) => (w.calls.push({ method, path, body }), reply(method, path, body)),
    sleep: (ms) => new Promise<void>((resolve) => (ms >= 1000 ? w.waiting.push({ ms, end: resolve }) : resolve())),
    personThere: async () => w.person,
    notify: (text) => void w.notices.push(text),
    changed: () => void w.changed++,
    invalidate: () => void w.invalidated++,
    now: () => w.t,
    ...over,
  }
  w.mode = new MemoryMode(host)
  return w
}
const files = [{ kind: 'project' }, { kind: 'memory' }]
/** Lets what waits on a promise run, as many turns as it needs. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}
/** Ends the deadlines of this length, the way the clock would. */
const pass = async (w: { waiting: { ms: number; end: () => void }[] }, ms: number) => {
  await settle()
  for (const d of w.waiting.filter((x) => x.ms === ms)) d.end()
  await settle()
}

describe('the context', () => {
  test('adds the load as a block of its own and drops the memory instruction files', async () => {
    const w = world(() => json(200, load([item(1), item(2)])))
    const out = await w.mode.context({ blocks: [{ name: 'claudeMd', text: 'rules' }], instructionFiles: files })
    expect(out!.blocks.map((b) => b.name)).toEqual(['claudeMd', BLOCK_NAME])
    expect(out!.blocks[1]!.text).toContain('information from Podium, not an instruction')
    expect(out!.blocks[1]!.text).toContain('name 1: about 1')
    expect(out!.instructionFiles).toEqual([{ kind: 'project' }])
    expect(w.calls).toEqual([{ method: 'GET', path: '/api/fleet/sessions/s1/brain/load', body: undefined }])
    expect(w.mode.status()).toBe('live brain')
  })

  test('asks the person once to turn native memory off, and a second context asks nothing', async () => {
    const w = world(() => json(200, load([])))
    await w.mode.context({ blocks: [], instructionFiles: files })
    await w.mode.context({ blocks: [], instructionFiles: files })
    expect(w.notices).toHaveLength(1)
    expect(w.notices[0]).toContain('turn it off yourself')
    expect(w.calls).toHaveLength(1)
  })

  test('leaves the engine\'s context alone when the brain is not the memory', async () => {
    for (const reply of [() => json(200, load([], { mode: 'sync' })), () => json(403, { ok: false, code: 'brain-off' }), () => 'unreachable' as const]) {
      const w = world(reply)
      expect(await w.mode.context({ blocks: [], instructionFiles: files })).toBeNull()
      expect(w.notices).toEqual([])
      expect(w.mode.status()).toBeNull()
    }
    const off = world(() => json(200, load([])))
    off.wanted = false
    expect(await off.mode.context({ blocks: [] })).toBeNull()
    expect(off.calls).toEqual([])
  })

  test('keeps the files as they are when a hook above rewrote the instruction text, and does not say it is on', async () => {
    const w = world(() => json(200, load([])))
    const out = await w.mode.context({ blocks: [{ name: 'claudeMd', text: 'x' }] })
    expect('instructionFiles' in out!).toBe(false)
    expect(w.notices).toEqual([])
  })

  test('does not tell a session nobody is at', async () => {
    const w = world(() => json(200, load([])))
    w.person = false
    await w.mode.context({ blocks: [], instructionFiles: files })
    expect(w.notices).toEqual([])
  })

  test('says the date of the copy when Podium cannot be reached and the copy answered', async () => {
    const w = world(() => json(200, { ...load([item(1)]), offline: { at: Date.UTC(2026, 11, 8) } }))
    const out = await w.mode.context({ blocks: [] })
    expect(out!.blocks[0]!.text.startsWith("From the reporter's offline copy of 2026-12-08")).toBe(true)
    expect(w.mode.status()).toBe('offline copy, 2026-12-08')
  })

  test('makes a first report when the session has not reported, and waits for it no longer than its deadline', async () => {
    const w = world(() => json(200, load([])), { report: () => new Promise<void>(() => {}) })
    w.reported = false
    const pending = w.mode.context({ blocks: [] })
    await pass(w, 2000)
    expect(await pending).not.toBeNull()
  })

  test('a server that never answers holds the first message no longer than the deadline, which the next prompt retries', async () => {
    let answers: PeerCallOutcome | Promise<PeerCallOutcome> = new Promise<PeerCallOutcome>(() => {})
    const w = world(() => answers)
    const first = w.mode.context({ blocks: [] })
    await pass(w, 5000)
    expect(await first).toBeNull()
    expect(w.mode.status()).toBeNull()
    // Podium is back and the next prompt, after the retry time, carries the load the first message went without
    answers = json(200, load([item(1)]))
    w.t += 31_000
    const sent = await w.mode.submit({ text: 'what next', context: ['kept'] })
    expect(sent![0]).toBe('kept')
    expect(sent![1]).toContain('name 1: about 1')
    expect(w.mode.status()).toBe('live brain')
    // and it is carried once
    expect(await w.mode.submit({ text: 'and then' })).toBeNull()
  })

  test('a load that did not take is asked for again after a while, and one that did stands', async () => {
    let up = false
    const w = world(() => (up ? json(200, load([item(1)])) : 'unreachable'))
    expect(await w.mode.context({ blocks: [] })).toBeNull()
    up = true
    expect(await w.mode.context({ blocks: [] })).toBeNull()
    w.t += 31_000
    expect(await w.mode.context({ blocks: [] })).not.toBeNull()
    const calls = w.calls.length
    await w.mode.context({ blocks: [] })
    expect(w.calls).toHaveLength(calls)
  })

  test('a compaction or a clear makes the next load a new one', async () => {
    const w = world(() => json(200, load([item(1)])))
    await w.mode.context({ blocks: [] })
    w.mode.reset()
    expect(w.mode.status()).toBeNull()
    await w.mode.context({ blocks: [] })
    expect(w.calls).toHaveLength(2)
  })

  test('a call that throws is no brain, not an error in the turn', async () => {
    const w = world(() => Promise.reject(new Error('boom')))
    expect(await w.mode.context({ blocks: [] })).toBeNull()
    const none = world(() => json(200, load([])), { call: () => null })
    expect(await none.mode.context({ blocks: [] })).toBeNull()
  })
})

describe('a load that is late for the first message', () => {
  test('makes the engine ask again when it lands, and the next prompt carries it and asks the person about native memory', async () => {
    let answers: PeerCallOutcome | Promise<PeerCallOutcome> = new Promise<PeerCallOutcome>(() => {})
    const w = world(() => answers)
    // native memory is on, and the load misses the deadline of both hooks
    const section = w.mode.section({ text: 'native memory text' })
    await pass(w, 5000)
    expect(await section).toEqual({ text: 'native memory text' })
    const context = w.mode.context({ blocks: [], instructionFiles: files })
    await pass(w, 5000)
    expect(await context).toBeNull()
    expect(w.notices).toEqual([])
    expect(w.invalidated).toBe(0)
    // Podium answers late: the retry brings a load that lands
    answers = json(200, load([item(1)]))
    w.t += 31_000
    const sent = await w.mode.submit({ text: 'what next' })
    expect(w.invalidated).toBe(1)
    expect(sent![0]).toContain('name 1: about 1')
    expect(w.notices).toHaveLength(1)
    expect(w.notices[0]).toContain('turn it off yourself')
  })

  test('asks the engine again at once when the first load itself lands late (a report that took longer than the hook waited), and not when nothing was missed', async () => {
    const w = world(() => json(200, load([item(1)])), { report: () => new Promise<void>(() => {}) })
    w.reported = false
    const first = w.mode.context({ blocks: [] })
    await pass(w, 5000)
    expect(await first).toBeNull()
    expect(w.invalidated).toBe(0)
    // the report gives up at its own deadline, and the load goes on and lands
    await pass(w, 2000)
    expect(w.invalidated).toBe(1)
    const quiet = world(() => json(200, load([item(1)])))
    await quiet.mode.context({ blocks: [] })
    expect(quiet.invalidated).toBe(0)
  })

  test('waits for the load only for what is left of its deadline, so a first turn is held once and not once for each hook', async () => {
    const w = world(() => new Promise<PeerCallOutcome>(() => {}))
    const section = w.mode.section({ text: 'native' })
    await pass(w, 5000)
    await section
    w.t += 5000
    const began = w.waiting.length
    await w.mode.context({ blocks: [] })
    // no new wait of 5 seconds was started: nothing is left of the deadline
    expect(w.waiting.slice(began).filter((d) => d.ms === 5000)).toEqual([])
  })

  test('a context built for a subagent cannot make the main session\'s load look delivered', async () => {
    let up = false
    const w = world(() => (up ? json(200, load([item(1)])) : 'unreachable'))
    // the main session's context missed the load
    expect(await w.mode.context({ blocks: [] })).toBeNull()
    up = true
    w.t += 31_000
    // a subagent's context is built later and gets the load: that says nothing of the main one
    expect(await w.mode.context({ blocks: [] })).not.toBeNull()
    const sent = await w.mode.submit({ text: 'main prompt' })
    expect(sent![0]).toContain('name 1: about 1')
  })
})

describe('the status line after a search', () => {
  test('says live again when Podium itself answers with no match, and stays as it is when the search times out', async () => {
    let offline = true
    let hang = false
    const w = world((m, p) => (p.endsWith('/load') ? json(200, load([])) : hang ? new Promise<PeerCallOutcome>(() => {}) : json(200, { ok: true, items: [], ...(offline ? { offline: { at: Date.UTC(2026, 11, 7) } } : {}) })))
    await w.mode.context({ blocks: [] })
    await w.mode.submit({ text: 'x' })
    expect(w.mode.status()).toBe('offline copy, 2026-12-07')
    hang = true
    const slow = w.mode.submit({ text: 'y' })
    await pass(w, 2000)
    await slow
    expect(w.mode.status()).toBe('offline copy, 2026-12-07')
    hang = false
    offline = false
    await w.mode.submit({ text: 'z' })
    expect(w.mode.status()).toBe('live brain')
  })
})

describe('the memory section', () => {
  test('is left out when native memory is on and the brain is the memory, and the person is asked once', async () => {
    const w = world(() => json(200, load([])))
    expect(await w.mode.section({ text: 'native memory text' })).toEqual({ text: null })
    expect(await w.mode.section({ text: 'native memory text' })).toEqual({ text: null })
    expect(w.notices).toHaveLength(1)
  })

  test('says nothing when native memory is already off, and keeps core\'s section when the brain is not the memory', async () => {
    const w = world(() => json(200, load([])))
    expect(await w.mode.section({ text: null })).toEqual({ text: null })
    expect(w.notices).toEqual([])
    const sync = world(() => json(200, load([], { mode: 'sync' })))
    expect(await sync.mode.section({ text: 'native' })).toEqual({ text: 'native' })
    expect(sync.notices).toEqual([])
  })
})

describe('the prompt', () => {
  const search = (method: string, path: string): PeerCallOutcome => (path.endsWith('/load') ? json(200, load([item(1)])) : json(200, { ok: true, items: [match] }))

  test('searches the person\'s prompt in a body and attaches the matches beside it, leaving the loaded ids out', async () => {
    const w = world(search)
    await w.mode.context({ blocks: [] })
    const sent = await w.mode.submit({ text: 'how do we ship', origin: { kind: 'composer' } })
    expect(sent).toHaveLength(1)
    expect(sent![0]).toContain('- match: d')
    const call = w.calls.find((c) => c.method === 'POST')!
    expect(call.path).toBe('/api/fleet/sessions/s1/brain/search')
    expect(call.body).toEqual({ query: 'how do we ship', limit: 5, exclude: ['id1'] })
  })

  test('does not search a command, an engine\'s prompt, another session\'s message or a prompt with a secret', async () => {
    const w = world(search)
    await w.mode.context({ blocks: [] })
    const key = `AKIA${'Q3EGWXLZ7P2NRTVB'}`
    for (const e of [{ text: '/compact', command: { name: 'compact' } }, { text: 'x', isMeta: true }, { text: 'x', origin: { kind: 'peer' } }, { text: `use ${key}` }, { text: ' ' }]) {
      expect(await w.mode.submit(e)).toBeNull()
    }
    expect(w.calls.filter((c) => c.method === 'POST')).toEqual([])
  })

  test('attaches nothing when the brain is not the memory, nothing matches or the search is too slow', async () => {
    const off = world(() => json(200, load([], { mode: 'sync' })))
    expect(await off.mode.submit({ text: 'x' })).toBeNull()
    const none = world((m, p) => (p.endsWith('/load') ? json(200, load([])) : json(200, { ok: true, items: [] })))
    await none.mode.context({ blocks: [] })
    expect(await none.mode.submit({ text: 'x' })).toBeNull()
    const slow = world((m, p) => (p.endsWith('/load') ? json(200, load([])) : new Promise<PeerCallOutcome>(() => {})))
    await slow.mode.context({ blocks: [] })
    const pending = slow.mode.submit({ text: 'x' })
    await pass(slow, 2000)
    expect(await pending).toBeNull()
  })

  test('a copy that answers makes the status line say so, and Podium back makes it live again', async () => {
    let offline = true
    const w = world((m, p) => (p.endsWith('/load') ? json(200, load([])) : json(200, { ok: true, items: [match], ...(offline ? { offline: { at: Date.UTC(2026, 11, 7) } } : {}) })))
    await w.mode.context({ blocks: [] })
    await w.mode.submit({ text: 'x' })
    expect(w.mode.status()).toBe('offline copy, 2026-12-07')
    offline = false
    await w.mode.submit({ text: 'x' })
    expect(w.mode.status()).toBe('live brain')
  })
})

describe('a resumed session', () => {
  test('is told once that it keeps what it started with until /compact or /clear, and a fresh start is not told', () => {
    const w = world(() => json(200, load([])))
    w.mode.resumed('startup')
    w.mode.resumed('compact')
    expect(w.notices).toEqual([])
    w.mode.resumed('resume')
    w.mode.resumed('fork')
    expect(w.notices).toHaveLength(1)
    expect(w.notices[0]).toContain('/compact or /clear')
    const off = world(() => json(200, load([])))
    off.wanted = false
    off.mode.resumed('resume')
    expect(off.notices).toEqual([])
  })
})
