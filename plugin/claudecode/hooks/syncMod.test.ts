// The sync of the brain with Claude Code's memory files as `register.ts` wires it (#1409, SPEC 13.5 and 13.7): the tool, the sync at a start, a resume and the end, after a save, and the person's notices. `syncSession.test.ts` holds the session logic itself.
import { describe, test, expect, mock, type Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Report } from '../../core/protocol.ts'
import { BRAIN_TOOL_NAMES } from '../../core/brainTools.ts'
import { FakeHost } from './syncFakeHost.ts'
import { AUTO_MEMORY_OFF } from './syncSession.ts'
import { ScriptedBrain, SESSION as SID, record, write } from './syncSessionWorld.ts'
import { syncToolDefinition } from './syncTool.ts'
import { TLS_HOME, TLS_NODE, tlsConfigPath, tlsRead, tlsRun } from './tlsWorld.ts'

// The sync of the brain with Claude Code's memory files in the reporter (#1409, SPEC 13.5, 13.7): the tool is registered in sync mode only, a start or a resume syncs once in the background and a compaction does not, a subagent is
// refused, nothing is said when the brain is off or the server is stopped, a memory the model saved is written to its file, the end of a session tries once more inside its bound, and the person is told what Claude Code
// does not load. The pieces are in `syncSession.test.ts`; this is the wiring in `register.ts`. The world beneath the plugin is a fake Podium server and a fake host.

const CWD = '/Users/dev/app'
const NOW = 1_800_000_000_000
const BASE = `/api/fleet/sessions/${SID}`
const FOLDER = `${TLS_HOME}/.claude/projects/-Users-dev-app/memory`
const SYNC = { options: { brain: 'sync', userName: 'Ed' } }

interface Call {
  method: string
  path: string
  body: unknown
}

function world(on: On, env: Record<string, string> = {}) {
  const calls: Call[] = []
  /** The requests to Podium in the order they were made: `report` for a report, the sync route's path for a sync call. */
  const order: string[] = []
  const reportAt: number[] = []
  const toasts: string[] = []
  const registered: { name: string; description?: string; inputSchema?: unknown }[] = []
  const host = new FakeHost()
  host.mkdirs(FOLDER)
  host.mkdirs(`${TLS_HOME}/.podium`)
  const brain = new ScriptedBrain()
  const server = { routes: {} as Record<string, { status: number; body: unknown }>, down: false }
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
    'session.surfaces': ['terminal'],
    'agent.list': [],
    'command.register': { command: 'podium' },
    'ui.status': undefined,
    'ui.invalidate': undefined,
    'ui.log': undefined,
  }
  for (const [event, value] of Object.entries(values)) stub(event, () => ({ value }))
  on('session.id', () => ({ value: SID }))
  const refuse = { names: new Set<string>() }
  on('tool.register', (_$, e) => {
    if (refuse.names.delete(e.name)) throw new Error('refused')
    registered.push(e as never)
    return { value: { tool: `mcp__podium-reporter__${e.name}` } }
  })
  on('ui.toast', (_$, e) => {
    // the connection's own toast is not what these tests are about
    if (!String(e.text).startsWith('Podium: reporting to')) toasts.push(String(e.text))
    return { value: undefined }
  })
  on('env.get', (_$, e) => ({ value: { HOME: TLS_HOME, PODIUM_NODE: TLS_NODE, ...env }[e.name] }))
  on('fs.exists', (_$, e) => ({ value: e.path === TLS_NODE || e.path === tlsConfigPath('Ed') }))
  on('fs.list', (_$, e) => {
    if (e.path === `${TLS_HOME}/.podium`) return { value: [{ name: tlsConfigPath('Ed').slice(e.path.length + 1), kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }] }
    return { value: host.names(e.path).map((name) => ({ name, kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false })) }
  })
  on('fs.stat', async (_$, e) => ({ value: (await host.io().stat(e.path)) as never }))
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: 'ready\n' }
    await new Promise(() => {})
  })
  on('fs.write', async (_$, e) => {
    host.mkdirs(e.path.slice(0, e.path.lastIndexOf('/')) || '/')
    await host.io().write(e.path, e.text)
    return { value: undefined }
  })
  on('fs.read', async (_$, e) => {
    const t = tlsRead(e.path, 'Ed')
    if (t !== undefined) return { value: t }
    return { value: (await host.io().read(e.path)) as string }
  })
  on('process.run', async (_$, e) => {
    const t = tlsRun(e.argv)
    if (t) return t
    const stdout = await host.io().run([...e.argv])
    return { value: { exitCode: stdout === null ? 1 : 0, stdout: stdout ?? '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('http.fetch', async (_$, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const body = typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined
    if (url.pathname === '/api/fleet/report') {
      order.push('report')
      reportAt.push(clock.now())
    }
    else if (url.pathname.startsWith(`${BASE}/brain/sync`)) order.push(url.pathname.slice(`${BASE}/brain/sync`.length))
    if (url.pathname === '/api/fleet/report') return ok({ ok: true, ackedEvents: (body as Report).events.length, liveSessions: 1, watch: [], respond: false, deliveries: [] })
    if (server.down && url.pathname.startsWith(BASE)) throw new Error('connect ECONNREFUSED')
    if (url.pathname.startsWith(BASE)) calls.push({ method, path: url.pathname.slice(BASE.length), body })
    if (url.pathname.startsWith(`${BASE}/brain/sync`)) {
      const out = await brain.call(method, url.pathname, body)
      return out === 'unreachable' || out === 'unanswered' ? { value: { status: 502, ok: false, headers: {}, text: '' } } : { value: { status: out.status, ok: out.status < 300, headers: {}, text: out.text } }
    }
    const route = server.routes[`${method} ${url.pathname.replace(BASE, '')}`]
    return route ? ok(route.body, route.status) : ok({ ok: true })
  })
  on('classic.SessionStart', () => ({}))
  on('session.start', () => ({ cwd: CWD }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('prompt.section', (_$, e) => ({ text: e.text }))
  on('tool.call', () => ({ result: { ok: true }, text: 'ok' }))
  return { calls, order, reportAt, toasts, registered, host, brain, server, clock, refuse }
}

type World = ReturnType<typeof world>
const settle = async (w: World, rounds = 10) => {
  for (let i = 0; i < rounds; i++) await w.clock.advance(0)
}

/** The flush timer makes a sync's calls one after another, each a short while after it was asked for: the clock moves in small steps until they are all made. */
async function drive(w: World, steps = 60) {
  for (let i = 0; i < steps; i++) {
    await settle(w, 3)
    await w.clock.advance(100)
  }
  await settle(w)
}

async function started($: Engine, w: World) {
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
  await w.clock.advance(1000) // the first report, whose reply lets the tools be registered
  await settle(w)
}

/** One memory on the server for the first sync to write. */
function serving(w: World, name = 'Tabs') {
  w.brain.versions.set('v1', record(name))
  w.brain.plans = [[write('m1', 'v1', name)]]
}

const plans = (w: World) => w.brain.routes('/plan').length
const file = (w: World, name: string) => w.host.text(`${FOLDER}/${name}`)

async function callTool($: Engine, w: World, tool: string, input: Record<string, unknown>, steps = 60): Promise<string> {
  const call = $.tool.call({ tool: `mcp__podium-reporter__${tool}`, ...input } as never)
  await drive(w, steps)
  return ((await call) as { result: string }).result
}

describe('the tool is registered in sync mode only', () => {
  test('podium_brain_sync is offered beside the other brain tools in sync mode, and with memory or off it is not', SYNC, async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(w.registered.map((t) => t.name).filter((n) => n.startsWith('podium_brain_'))).toEqual([...BRAIN_TOOL_NAMES, 'podium_brain_sync'])
    expect(w.registered.at(-1)).toEqual(syncToolDefinition())
    expect(BRAIN_TOOL_NAMES, 'core\'s list, which OpenCode registers whole, does not hold it').not.toContain('podium_brain_sync')
  })

  test('a failure to register podium_brain_sync is tried again alone: the other brain tools are not registered a second time', SYNC, async ($, on) => {
    const w = world(on)
    w.refuse.names.add('podium_brain_sync')
    await started($, w)
    const brainNames = () => w.registered.map((t) => t.name).filter((n) => n.startsWith('podium_brain_'))
    expect(brainNames()).toEqual([...BRAIN_TOOL_NAMES])
    for (let i = 0; i < 5; i++) {
      await w.clock.advance(30_000)
      await settle(w)
    }
    expect(brainNames()).toEqual([...BRAIN_TOOL_NAMES, 'podium_brain_sync'])
  })

  test('in memory mode the brain tools are offered and the sync is not', { options: { brain: 'memory', userName: 'Ed' } }, async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(w.registered.map((t) => t.name).filter((n) => n.startsWith('podium_brain_'))).toEqual([...BRAIN_TOOL_NAMES])
  })

  test('with the option off nothing is offered and a call is answered in words', { options: { userName: 'Ed' } }, async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(w.registered.filter((t) => t.name.startsWith('podium_brain_'))).toEqual([])
    expect(await callTool($, w, 'podium_brain_sync', {})).toContain('not syncing memory files')
    expect(w.calls).toEqual([])
  })
})

describe('a sync at the start of a session', () => {
  test('a start syncs once in the background and writes the file, the person is told, and a compaction or a /clear does not sync again', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await $.classic.SessionStart({ source: 'startup', cwd: CWD })
    // the hook returns at once: nothing has been asked of Podium yet
    expect(plans(w)).toBe(0)
    await drive(w)
    expect(plans(w)).toBe(1)
    expect(file(w, 'tabs.md')).toContain('name: Tabs')
    expect(w.toasts).toEqual(['Podium: Synced: 1 written.'])
    await $.classic.SessionStart({ source: 'compact', cwd: CWD })
    await $.classic.SessionStart({ source: 'clear', cwd: CWD })
    await drive(w)
    expect(plans(w)).toBe(1)
  })

  test('a resumed session syncs too, and a start that comes before the hook is the same one', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await $.classic.SessionStart({ source: 'resume', cwd: CWD })
    await started($, w)
    await drive(w)
    expect(plans(w), 'the hook came first, the session after it').toBe(1)
    expect(file(w, 'tabs.md')).toContain('name: Tabs')
  })

  test('in memory mode, or with the option off, nothing is synced and nothing is asked of Podium', { options: { brain: 'memory', userName: 'Ed' } }, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await $.classic.SessionStart({ source: 'startup', cwd: CWD })
    await drive(w)
    expect(w.calls.filter((c) => c.path.includes('/sync/'))).toEqual([])
    expect(w.toasts).toEqual([])
  })

  test('when Podium says the brain is off for the person, no notice and no word of why; a stopped server is as quiet', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    w.brain.refuse.set('/plan', { status: 403, code: 'brain-off' })
    await started($, w)
    await $.classic.SessionStart({ source: 'startup', cwd: CWD })
    await drive(w)
    expect(plans(w)).toBe(1)
    expect(w.toasts).toEqual([])
    expect(file(w, 'tabs.md')).toBeNull()
    const model = await callTool($, w, 'podium_brain_sync', {})
    expect(model).toContain('not syncing for this session')
    w.brain.refuse.clear()
    w.server.down = true
    expect(await callTool($, w, 'podium_brain_sync', {})).toContain('cannot be reached')
    expect(w.toasts).toEqual([])
  })

  test('a start does not hold the first turn: the hook and the first message are answered while the server never answers', SYNC, async ($, on) => {
    const w = world(on)
    w.brain.hang.add('/plan')
    await started($, w)
    // the hook is awaited here, and the clock does not move: it did not wait for the sync, which is still asking
    await $.classic.SessionStart({ source: 'startup', cwd: CWD })
    await drive(w)
    expect(plans(w)).toBe(1)
    expect(w.toasts).toEqual([])
    // the call gave up at its own deadline (8 seconds, as the tool's own wait does): the tool is given the answer of the sync that runs, which is that Podium did not answer
    expect(await callTool($, w, 'podium_brain_sync', {}, 120)).toContain('did not answer in time')
    expect(plans(w), 'one sync, not two').toBe(1)
  })
})

describe('the tool', () => {
  test('runs a sync now and answers with its report; a subagent is refused in the other tools\' words with nothing asked of Podium', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    expect(await callTool($, w, 'podium_brain_sync', {})).toBe('Synced: 1 written.')
    expect(file(w, 'tabs.md')).toContain('name: Tabs')
    const before = w.calls.length
    expect(await callTool($, w, 'podium_brain_sync', { agentId: 'a-sub' })).toContain('Only an orchestrator')
    expect(w.calls, 'nothing leaves the machine for a subagent').toHaveLength(before)
  })
})

describe('a memory the model saved', () => {
  const SAVE = { type: 'feedback', name: 'Saved', description: 'about Saved', body: 'text' }

  /** A session whose own sync ran (so its folder syncs), with a save of the model's that the server's script answers. */
  async function syncing($: Engine, w: World, status: number, body: unknown) {
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    expect(plans(w)).toBe(1)
    w.brain.versions.set('v2', record('Saved'))
    w.brain.plans = [[write('m2', 'v2', 'Saved')]]
    w.server.routes['POST /brain/memories'] = { status, body }
  }

  test('is written to its file by a sync when this session\'s folder syncs', SYNC, async ($, on) => {
    const w = world(on)
    await syncing($, w, 201, { ok: true, created: true, id: 'm2', version: 'v2' })
    expect(await callTool($, w, 'podium_brain_save', SAVE)).toContain('Saved a new memory: id m2')
    await drive(w)
    expect(plans(w)).toBe(2)
    expect(file(w, 'saved.md')).toContain('name: Saved')
  })

  test('a list of similar memories is no save: nothing is written', SYNC, async ($, on) => {
    const w = world(on)
    await syncing($, w, 200, { ok: true, created: false, similar: [] })
    expect(await callTool($, w, 'podium_brain_save', SAVE)).toContain('Nothing was created')
    await drive(w)
    expect(plans(w)).toBe(1)
    expect(file(w, 'saved.md')).toBeNull()
  })

  test('a refusal is no save: nothing is written', SYNC, async ($, on) => {
    const w = world(on)
    await syncing($, w, 422, { ok: false, code: 'secret-found', error: 'no' })
    expect(await callTool($, w, 'podium_brain_save', SAVE)).toContain('Not saved')
    await drive(w)
    expect(plans(w)).toBe(1)
    expect(file(w, 'saved.md')).toBeNull()
  })

  test('is not written when the session\'s own sync did not run: the folder does not sync', SYNC, async ($, on) => {
    const w = world(on)
    w.brain.refuse.set('/plan', { status: 403, code: 'brain-off' })
    w.server.routes['POST /brain/memories'] = { status: 201, body: { ok: true, created: true, id: 'm2', version: 'v2' } }
    await started($, w)
    await $.classic.SessionStart({ source: 'startup', cwd: CWD })
    await drive(w)
    expect(plans(w)).toBe(1)
    await callTool($, w, 'podium_brain_save', SAVE)
    await drive(w)
    expect(plans(w), 'the save is Podium\'s alone').toBe(1)
    expect(file(w, 'saved.md')).toBeNull()
  })
})

describe('the end of a session', () => {
  const end = ($: Engine) => $.session.end({ reason: 'prompt_input_exit', sessionId: SID, resume: { id: SID } })

  test('tries once more inside the one bound all hooks share, and says nothing', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    w.toasts.length = 0
    w.brain.plans = [[]]
    const before = plans(w)
    const began = w.clock.now()
    const done = end($)
    await drive(w, 12)
    await done
    expect(plans(w)).toBe(before + 1)
    expect(w.clock.now() - began).toBeLessThanOrEqual(2000)
    expect(w.toasts).toEqual([])
  })

  test('a server that does not answer does not hold the exit past the bound, and the folder\'s lock is let go', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    w.toasts.length = 0
    w.brain.hang.add('/plan')
    const began = w.clock.now()
    let over = false
    const done = end($).then(() => (over = true))
    for (let i = 0; i < 40 && !over; i++) {
      await w.clock.advance(100)
      await settle(w, 3)
    }
    await done
    expect(w.clock.now() - began, 'the bound is 1 second, and the exit is not held by the sync').toBeLessThanOrEqual(1500)
    expect(w.toasts).toEqual([])
  })

  test('the courtesy sync is made before the final report, which is what marks the session done for the server', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    w.brain.plans = [[]]
    w.order.length = 0
    const done = end($)
    await drive(w, 12)
    await done
    expect(w.order.includes('/plan'), 'the courtesy sync was made').toBe(true)
    expect(w.order.includes('report'), 'the final report was sent').toBe(true)
    expect(w.order.lastIndexOf('/plan'), 'every sync call comes before the report').toBeLessThan(w.order.indexOf('report'))
  })

  test('a server that never answers the courtesy sync costs the final report at most half of the bound', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    w.brain.hang.add('/plan')
    w.order.length = 0
    w.reportAt.length = 0
    const began = w.clock.now()
    const done = end($)
    for (let i = 0; i < 30; i++) {
      await w.clock.advance(50)
      await settle(w, 3)
    }
    await done
    expect(w.order, 'the hung sync call was tried first').toContain('/plan')
    expect(w.reportAt.length, 'the final report was still sent').toBeGreaterThan(0)
    expect(w.reportAt[0]! - began, 'the report waited no more than the courtesy\'s half of the bound').toBeLessThanOrEqual(550)
  })

  test('with no sync run in the session nothing is tried', SYNC, async ($, on) => {
    const w = world(on)
    await started($, w)
    const done = end($)
    await drive(w, 12)
    await done
    expect(plans(w)).toBe(0)
  })

  test('a /clear is no end: nothing is tried', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    const clear = $.session.end({ reason: 'clear', sessionId: SID, resume: { id: SID } })
    await drive(w, 12)
    await clear
    expect(plans(w)).toBe(1)
  })
})

describe('what the person is told of Claude Code\'s memory', () => {
  test('with auto memory off by the environment the toast says Claude Code does not load the files, and it goes to the person alone', { options: { brain: 'sync', userName: 'Ed' } }, async ($, on) => {
    const w = world(on, { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' })
    serving(w)
    await started($, w)
    expect(await callTool($, w, 'podium_brain_sync', {}), 'the model\'s answer is the report alone').toBe('Synced: 1 written.')
    expect(w.toasts).toEqual([`Podium: Synced: 1 written. ${AUTO_MEMORY_OFF}`])
  })

  test('the system prompt\'s memory section says it when the environment did not: told once, and never with auto memory on', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    expect(w.toasts).toEqual(['Podium: Synced: 1 written.'])
    await $.prompt.section({ name: 'memory', text: null })
    await $.prompt.section({ name: 'memory', text: null })
    expect(w.toasts).toEqual(['Podium: Synced: 1 written.', `Podium: ${AUTO_MEMORY_OFF}`])
  })

  test('with auto memory on (the section has a text) nothing is said of it', SYNC, async ($, on) => {
    const w = world(on)
    serving(w)
    await started($, w)
    await callTool($, w, 'podium_brain_sync', {})
    await $.prompt.section({ name: 'memory', text: 'native memory' })
    expect(w.toasts).toEqual(['Podium: Synced: 1 written.'])
  })
})
