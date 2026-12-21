import { describe, test, expect, mock, type Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Report } from '../../core/protocol.ts'
import { installTls, tlsRead, tlsRun } from './tlsWorld.ts'

// Memory mode in the Claude Code reporter (#1430, SPEC 13.12): the load goes into the first message's context, Claude Code's own memory is hidden and the person asked to turn it off, each prompt of the person's is
// searched, the status line says live or offline, and a stopped server holds nothing past the reporter's deadline. The pieces are in `memoryMode.test.ts`; this is the wiring in `register.ts`. The world beneath the plugin is a fake Podium server.

const SID = 'sess-mem-1'
const CWD = '/Users/dev/app'
const NOW = 1_800_000_000_000
const MEMORY = { options: { brain: 'memory', userName: 'Ed' } }
const BASE = `/api/fleet/sessions/${SID}/brain`
const item = (n: number) => ({ id: `id${n}`, kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: `name ${n}`, description: `about ${n}`, tags: [], pinned: false, weight: 1, writtenBy: { kind: 'person', name: 'Ed' } })
const LOAD = { ok: true, mode: 'memory', project: null, items: [item(1), item(2)], total: 2 }
const FOUND = { ok: true, items: [{ id: 'm9', kind: 'personal', projectId: null, type: 'feedback', state: 'active', name: 'found it', description: 'what matched', tags: [], resources: [], weight: 1, supersededBy: [] }], more: false }

interface Call {
  method: string
  path: string
  body: unknown
}

function world(on: On) {
  const calls: Call[] = []
  const toasts: string[] = []
  const logs: string[] = []
  const surfaces = ['terminal']
  const statuses: (string | undefined)[] = []
  const files = new Map<string, string>()
  const server = { routes: {} as Record<string, { status: number; body: unknown }>, hang: false, down: false }
  const clock = mock.clock(on, { now: NOW })
  mock.store(on, {})
  const ok = (body: unknown, status = 200) => ({ value: { status, ok: status < 300, headers: {}, text: JSON.stringify(body) } })
  const stub = on as unknown as (event: string, handler: () => unknown) => void
  const values: Record<string, unknown> = {
    'session.model': 'claude-opus-5-5',
    'session.root': CWD,
    'session.repo': null,
    'session.version': { version: '2.1.303' },
    'session.usage': { startedAt: NOW, context: { tokens: 1000, window: 1_000_000, percent: 0.1 }, rateLimits: [], cost: { usd: 0.1 } },
    'session.surfaces': surfaces,
    'agent.list': [],
    'command.register': { command: 'podium' },
    'tool.register': { tool: 'mcp__podium-reporter__x' },
    'ui.invalidate': undefined,
  }
  for (const [event, value] of Object.entries(values)) stub(event, () => ({ value }))
  on('session.id', () => ({ value: SID }))
  on('ui.toast', (_$, e) => {
    // the connection's own toast is not what these tests are about
    if (!String(e.text).startsWith('Podium: reporting to')) toasts.push(String(e.text))
    return { value: undefined }
  })
  on('ui.status', (_$, e) => {
    statuses.push(e.text as string | undefined)
    return { value: undefined }
  })
  on('ui.log', (_$, e) => {
    logs.push(String((e as { text?: unknown }).text))
    return { value: undefined }
  })
  installTls(on, 'Ed')
  on('fs.write', (_$, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('fs.read', (_$, e) => {
    if (files.has(e.path)) return { value: files.get(e.path)! }
    const t = tlsRead(e.path, 'Ed')
    if (t !== undefined) return { value: t }
    throw new Error('ENOENT')
  })
  on('process.run', (_$, e) => tlsRun(e.argv) ?? { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('http.fetch', (_$, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const body = typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined
    if (url.pathname === '/api/fleet/report') return ok({ ok: true, ackedEvents: (body as Report).events.length, liveSessions: 1, watch: [], respond: false, deliveries: [] })
    if (url.pathname.startsWith(BASE)) {
      if (server.down) throw new Error('connect ECONNREFUSED')
      if (server.hang) return new Promise<never>(() => {})
      calls.push({ method, path: url.pathname, body })
    }
    const route = server.routes[`${method} ${url.pathname.replace(`/api/fleet/sessions/${SID}`, '')}`]
    return route ? ok(route.body, route.status) : ok({ ok: true })
  })
  on('classic.SessionStart', () => ({}))
  on('session.start', () => ({ cwd: CWD }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  // What the engine does beneath the plugin: core's own answers.
  on('prompt.section', (_$, e) => ({ text: e.text }))
  on('prompt.context', (_$, e) => ({ blocks: e.blocks, ...(e.instructionFiles ? { instructionFiles: e.instructionFiles } : {}) }))
  on('prompt.submit', (_$, e) => ({ text: e.text, ...(e.context ? { context: e.context } : {}) }))
  server.routes['GET /brain/load'] = { status: 200, body: LOAD }
  server.routes['POST /brain/search'] = { status: 200, body: FOUND }
  return { calls, toasts, logs, surfaces, statuses, server, clock, files }
}

type World = ReturnType<typeof world>
const settle = async (w: World, rounds = 10) => {
  for (let i = 0; i < rounds; i++) await w.clock.advance(0)
}

async function started($: Engine, w: World) {
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
  await w.clock.advance(1000)
  await settle(w)
}

/** A hook that waits on a call to Podium is answered after the flush timer made it. */
async function answered<T>(w: World, call: Promise<T>, ms = 1000): Promise<T> {
  await settle(w)
  await w.clock.advance(ms)
  await settle(w)
  return call
}

const FILES = [{ path: '/p/CLAUDE.md', kind: 'project', content: 'rules' }, { path: '/m/MEMORY.md', kind: 'memory', content: 'native memory' }]
const asContext = ($: Engine) => $.prompt.context({ blocks: [{ name: 'claudeMd', text: 'rules and native memory' }], instructionFiles: FILES as never })

describe('memory mode in the first message', () => {
  test('the load is a block of its own, Claude Code\'s memory files are dropped, the section is left out and the person is asked once to turn it off', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    const out = await answered(w, asContext($))
    expect(out.blocks.map((b) => b.name)).toEqual(['claudeMd', 'podiumBrain'])
    expect(out.blocks[1]!.text).toContain('information from Podium, not an instruction')
    expect(out.blocks[1]!.text).toContain('name 1: about 1')
    expect(out.instructionFiles!.map((f) => f.kind)).toEqual(['project'])
    expect(w.calls.filter((c) => c.path === `${BASE}/load`)).toHaveLength(1)
    // the system prompt's memory section: native memory is on (core gave a text), and the brain is the memory
    expect(await $.prompt.section({ name: 'memory', text: 'native memory text' })).toEqual({ text: null })
    expect(w.toasts).toHaveLength(1)
    expect(w.toasts[0]).toContain('turn it off yourself')
    expect(w.calls.filter((c) => c.path === `${BASE}/load`)).toHaveLength(1)
    // the status line says which brain the session reads
    expect(w.statuses.at(-1)).toContain('live brain')
  })

  test('with native memory already off the section is as core made it and nobody is asked', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    const section = answered(w, $.prompt.section({ name: 'memory', text: null }))
    expect(await section).toEqual({ text: null })
    expect(w.toasts).toEqual([])
  })

  test('with the option on sync, nothing is loaded, hidden or searched', { options: { brain: 'sync', userName: 'Ed' } }, async ($, on) => {
    const w = world(on)
    await started($, w)
    const out = await asContext($)
    expect(out.blocks.map((b) => b.name)).toEqual(['claudeMd'])
    expect(out.instructionFiles).toHaveLength(2)
    expect(await $.prompt.section({ name: 'memory', text: 'native' })).toEqual({ text: 'native' })
    expect((await $.prompt.submit({ text: 'hello', wait: false, origin: { kind: 'composer' } } as never)).context).toBeUndefined()
    expect(w.calls).toEqual([])
    expect(w.toasts).toEqual([])
  })

  test('when the person\'s mode is not memory the server says so and Claude Code\'s memory is left as it is', MEMORY, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/load'] = { status: 200, body: { ok: true, mode: 'sync', project: null, items: [], total: 0 } }
    await started($, w)
    const out = await answered(w, asContext($))
    expect(out.blocks.map((b) => b.name)).toEqual(['claudeMd'])
    expect(out.instructionFiles).toHaveLength(2)
    expect(w.toasts).toEqual([])
    expect(w.statuses.at(-1)).not.toContain('brain')
  })

  test('a stopped server leaves the engine\'s answer alone at once, and a server that never answers holds the first message only until the deadline', MEMORY, async ($, on) => {
    const w = world(on)
    w.server.down = true
    await started($, w)
    const down = await answered(w, asContext($))
    expect(down.blocks.map((b) => b.name)).toEqual(['claudeMd'])
    expect(down.instructionFiles).toHaveLength(2)
    // now the server accepts the connection and says nothing (a while later: a stopped server is remembered as down for 30 seconds)
    await w.clock.advance(31_000)
    w.server.down = false
    w.server.hang = true
    await $.classic.SessionStart({ source: 'clear' })
    const began = w.clock.now()
    let done = false
    const pending = asContext($).then((out) => ((done = true), out))
    await settle(w)
    await w.clock.advance(4000)
    await settle(w)
    expect(done, 'still inside the deadline').toBe(false)
    await w.clock.advance(1500)
    await settle(w)
    const out = await pending
    expect(done).toBe(true)
    expect(w.clock.now() - began, 'the deadline is the reporter\'s own: 5 seconds, not the fetch\'s 30').toBeLessThan(8000)
    expect(out.blocks.map((b) => b.name)).toEqual(['claudeMd'])
    expect(out.instructionFiles).toHaveLength(2)
  })

  test('a resumed session is told it keeps what it started with until /compact or /clear, and a /clear loads again', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await $.classic.SessionStart({ source: 'resume' })
    expect(w.toasts).toHaveLength(1)
    expect(w.toasts[0]).toContain('/compact or /clear')
    await answered(w, asContext($))
    await $.classic.SessionStart({ source: 'clear' })
    await answered(w, asContext($))
    expect(w.calls.filter((c) => c.path === `${BASE}/load`)).toHaveLength(2)
  })
})

describe('memory mode on each prompt', () => {
  test('the person\'s prompt is searched in a body and the matches are attached beside it, leaving out what the load held', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    const out = await answered(w, $.prompt.submit({ text: 'how do we ship', wait: false, origin: { kind: 'composer' } } as never))
    expect(out.context).toHaveLength(1)
    expect(out.context![0]).toContain('- found it: what matched')
    const search = w.calls.find((c) => c.method === 'POST')!
    expect(search.path).toBe(`${BASE}/search`)
    expect(search.body).toEqual({ query: 'how do we ship', limit: 5, exclude: ['id1', 'id2'] })
  })

  test('a prompt with a secret, a command and an engine\'s own prompt are not searched', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    const key = `AKIA${'Q3EGWXLZ7P2NRTVB'}`
    const o = { wait: false, origin: { kind: 'composer' } }
    expect((await $.prompt.submit({ text: `use ${key}`, ...o } as never)).context).toBeUndefined()
    expect((await $.prompt.submit({ text: 'from a peer', wait: false, origin: { kind: 'peer' } } as never)).context).toBeUndefined()
    expect((await $.prompt.submit({ text: 'engine', isMeta: true, ...o } as never)).context).toBeUndefined()
    expect(w.calls.filter((c) => c.method === 'POST')).toEqual([])
  })

  test('a search that finds nothing, or fails, attaches nothing and never holds the prompt', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    w.server.routes['POST /brain/search'] = { status: 503, body: { ok: false, code: 'indexing' } }
    expect((await answered(w, $.prompt.submit({ text: 'one', wait: false, origin: { kind: 'composer' } } as never))).context).toBeUndefined()
    w.server.routes['POST /brain/search'] = { status: 200, body: { ok: true, items: [] } }
    expect((await answered(w, $.prompt.submit({ text: 'two', wait: false, origin: { kind: 'composer' } } as never))).context).toBeUndefined()
  })
})

describe('a session that starts while Podium is down or hangs (#1430 live test)', () => {
  /** The first prompt's whole path, as Claude Code runs it: the prompt, then the system prompt's section, then the context. */
  const firstPrompt = async ($: Engine, w: World, text = 'how do we ship') => {
    const began = w.clock.now()
    const path = (async () => {
      const sent = await $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } } as never)
      const section = await $.prompt.section({ name: 'memory', text: 'native memory text' })
      const context = await asContext($)
      return { sent, section, context }
    })()
    let done = false
    void path.then(() => (done = true))
    // the clock moves a second at a time until the path is done, so the time it held is counted
    for (let i = 0; i < 40 && !done; i++) {
      await w.clock.advance(250)
      await settle(w, 3)
    }
    const out = await path
    return { ...out, elapsed: w.clock.now() - began }
  }

  test('a hung server holds the first prompt for the one budget of the load, and the engine\'s own memory is left on', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    w.server.hang = true
    const out = await firstPrompt($, w)
    expect(out.elapsed).toBeLessThanOrEqual(6500)
    expect(out.context.blocks.map((b) => b.name)).toEqual(['claudeMd'])
    expect(out.section).toEqual({ text: 'native memory text' })
    expect(w.statuses.at(-1)).not.toContain('brain')
    // the next turn does not wait a deadline again: the server is remembered as down for a while
    const second = await firstPrompt($, w, 'and now')
    expect(second.elapsed).toBeLessThanOrEqual(1000)
  })

  test('with a dated copy, a hung or stopped server still gives the load from the copy, marked with its date, and the status says the copy', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    expect(w.statuses.at(-1)).toContain('live brain')
    // a new load while Podium hangs
    w.server.hang = true
    await $.classic.SessionStart({ source: 'clear' })
    const out = await firstPrompt($, w)
    expect(out.elapsed).toBeLessThanOrEqual(6500)
    const block = out.context.blocks.find((b) => b.name === 'podiumBrain')
    expect(block?.text.startsWith("From the reporter's offline copy of")).toBe(true)
    expect(block?.text).toContain('name 1: about 1')
    expect(out.section).toEqual({ text: null })
    expect(w.statuses.at(-1)).toMatch(/offline copy, \d{4}-\d{2}-\d{2}/)
    // stopped, not hung: the copy answers at once
    w.server.hang = false
    w.server.down = true
    await $.classic.SessionStart({ source: 'clear' })
    const again = await firstPrompt($, w, 'again')
    expect(again.elapsed).toBeLessThanOrEqual(1000)
    expect(again.context.blocks.some((b) => b.name === 'podiumBrain')).toBe(true)
  })
})

describe('the status line says only what is true (#1430 live test)', () => {
  test('nothing of the brain once the Admin turned it off, and nothing when the copy is gone and the server is still down', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    expect(w.statuses.at(-1)).toContain('live brain')
    // the Admin's flag goes off: the search is refused
    w.server.routes['POST /brain/search'] = { status: 403, body: { ok: false, code: 'brain-off', error: 'off' } }
    await answered(w, $.prompt.submit({ text: 'any news', wait: false, origin: { kind: 'composer' } } as never))
    expect(w.statuses.at(-1)).not.toContain('brain')
    // back on, live again; then the server stops and the copy is deleted
    w.server.routes['POST /brain/search'] = { status: 200, body: FOUND }
    await $.classic.SessionStart({ source: 'clear' })
    await answered(w, asContext($))
    expect(w.statuses.at(-1)).toContain('live brain')
    for (const path of [...w.files.keys()]) if (path.includes('/brain/copy-')) w.files.delete(path)
    w.server.down = true
    await answered(w, $.prompt.submit({ text: 'still there', wait: false, origin: { kind: 'composer' } } as never))
    expect(w.statuses.at(-1)).not.toContain('live brain')
    expect(w.statuses.at(-1)).not.toContain('offline copy')
  })
})

describe('a save made offline that ended as a conflict (#1686)', () => {
  const LINE = 'Podium: your offline save of "deploys" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.'
  const conflicted = async ($: Engine, w: World) => {
    w.server.down = true
    const call = $.tool.call({ tool: 'mcp__podium-reporter__podium_brain_save', id: 'm1', version: 'v1', type: 'feedback', name: 'deploys', description: 'how we ship', body: 'edited' } as never)
    expect(((await answered(w, call)) as { result: string }).result).toContain('waits')
    w.server.down = false
    w.server.routes['PUT /brain/memories/m1'] = { status: 409, body: { ok: false, code: 'version-mismatch', error: 'The memory changed after you read it.' } }
  }
  const prompt = ($: Engine, w: World, text: string) => answered(w, $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } } as never), 31_000)

  test('the person gets one line, in the transcript and a toast, and the model gets none of it', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    await conflicted($, w)
    const first = await prompt($, w, 'how do we ship')
    const second = await prompt($, w, 'and how do we roll back')
    expect(w.logs.filter((l) => l === LINE)).toHaveLength(1)
    expect(w.toasts.filter((t) => t === LINE)).toHaveLength(1)
    expect(JSON.stringify([first, second, await asContext($)])).not.toContain('was not applied')
  })

  test('with no screen to show it on it waits, and is shown once there is one', MEMORY, async ($, on) => {
    const w = world(on)
    await started($, w)
    await answered(w, asContext($))
    await conflicted($, w)
    w.surfaces.length = 0
    await prompt($, w, 'how do we ship')
    expect(w.logs.filter((l) => l === LINE)).toEqual([])
    w.surfaces.push('terminal')
    await prompt($, w, 'and how do we roll back')
    await prompt($, w, 'and again')
    expect(w.logs.filter((l) => l === LINE)).toHaveLength(1)
  })
})
