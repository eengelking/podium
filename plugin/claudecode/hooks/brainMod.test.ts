import { describe, test, expect, mock, type Engine } from 'claude-code/testing'
import type { On } from 'claude-code'
import { MAIN_LOOP, type RecordingBatch, type RecordingEntry, type RecordingGrant, type Report } from '../../core/protocol.ts'
import { BRAIN_TOOL_NAMES, brainToolDefinitions } from '../../core/brainTools.ts'
import { installTls, tlsRead, tlsRun } from './tlsWorld.ts'

// The brain's tools in the Claude Code reporter (#1401, SPEC 13.7): when they are registered, the one call each makes, how a refusal reads, and that a
// brain tool's input and result stay out of the activity feed, the stored activity, the failure record and a recording. OpenCode's twin is
// `opencode/brain.test.ts`; what each tool does is `core/brainTools.test.ts`. The world beneath the plugin is a fake Podium server.

const SID = 'sess-brain-1'
const CWD = '/Users/dev/app'
const NOW = 1_800_000_000_000
const NEEDLE = 'zebra-quartz-needle'
const ON = { options: { brain: 'sync', userName: 'Ed' } }
const GRANT: RecordingGrant = { state: 'recording', consent: { admin: true, chosen: true, owner: true }, loops: [MAIN_LOOP], limit: null, startedBy: 'Maya', startedAt: NOW, stoppedBy: null, stoppedAt: null, keptUntil: NOW + 3_600_000, bytes: 0 }
const BASE = `/api/fleet/sessions/${SID}/brain`

interface Call {
  method: string
  path: string
  search: string
  body: unknown
}

function world(on: On) {
  const calls: Call[] = []
  const posts: Report[] = []
  const registered: string[] = []
  const defs: { name: string; description?: string; inputSchema?: unknown }[] = []
  const server = { routes: {} as Record<string, { status: number; body: unknown }>, grant: null as RecordingGrant | null, reportStatus: 200 }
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
    'ui.toast': undefined,
    'fs.write': undefined,
  }
  for (const [event, value] of Object.entries(values)) stub(event, () => ({ value }))
  on('session.id', () => ({ value: SID }))
  on('tool.register', (_$, e) => {
    registered.push(e.name)
    defs.push(e as never)
    return { value: { tool: `mcp__podium-reporter__${e.name}` } }
  })
  on('ui.log', () => ({ value: undefined }))
  installTls(on, 'Ed')
  on('fs.read', (_$, e) => {
    const t = tlsRead(e.path, 'Ed')
    if (t !== undefined) return { value: t }
    throw new Error('ENOENT')
  })
  on('process.run', (_$, e) => tlsRun(e.argv) ?? { value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('http.fetch', (_$, e) => {
    const url = new URL(e.url)
    const method = e.init?.method ?? 'GET'
    const body = typeof e.init?.body === 'string' ? JSON.parse(e.init.body) : undefined
    calls.push({ method, path: url.pathname, search: url.search, body })
    if (url.pathname === '/api/fleet/report') {
      posts.push(body as Report)
      if (server.reportStatus !== 200) return ok({ ok: false }, server.reportStatus)
      return ok({ ok: true, ackedEvents: (body as Report).events.length, liveSessions: 1, watch: [MAIN_LOOP], respond: false, deliveries: [], ...(server.grant ? { recording: server.grant } : {}) })
    }
    if (url.pathname.endsWith('/recording')) return ok({ ok: true, stored: (body as RecordingBatch).entries.length, recording: server.grant })
    const route = server.routes[`${method} ${url.pathname.replace(`/api/fleet/sessions/${SID}`, '')}`]
    return route ? ok(route.body, route.status) : ok({ ok: true })
  })
  on('session.start', () => ({ cwd: CWD }))
  on('session.end', (_$, e) => ({ sessionId: e.sessionId }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('tool.call', () => ({ result: { ok: true }, text: 'ok' }))
  return { calls, posts, registered, defs, server, clock }
}

type World = ReturnType<typeof world>

async function settle(w: World, rounds = 30) {
  for (let i = 0; i < rounds; i++) await w.clock.advance(0)
}

async function started($: Engine, w: World) {
  await $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
  await w.clock.advance(1000) // the first report, whose reply lets the tools be registered
  await settle(w)
}

/** A tool the model calls, answered after the flush timer made the call it waits on. */
async function callTool($: Engine, w: World, tool: string, input: Record<string, unknown>): Promise<string> {
  const call = $.tool.call({ tool: `mcp__podium-reporter__${tool}`, ...input } as never)
  await settle(w)
  await w.clock.advance(1000)
  await settle(w)
  return ((await call) as { result: string }).result
}

const brainCalls = (w: World) => w.calls.filter((c) => c.path.startsWith(BASE))
const memoryBody = { ok: true, memory: { id: 'm1', kind: 'personal', project: null, flagged: false, writtenBy: { kind: 'agent', name: 'build-pi' }, weight: 2, type: 'feedback', name: 'N', description: 'D', body: 'B', tags: [], resources: [], version: 'v1', updatedAt: 0, checkedAt: null, links: [], supersededBy: [] } }

describe('the brain tools are registered only with the machine\'s brain option on', () => {
  test('none while the option is off, and a call is answered in words without a request', async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(w.registered.filter((t) => t.startsWith('podium_brain_'))).toEqual([])
    expect(await callTool($, w, 'podium_brain_search', { query: 'a' })).toContain('The brain is off on this machine')
    expect(brainCalls(w)).toEqual([])
  })

  test('the nine tools, as core defines them, once a reply came with the option on', ON, async ($, on) => {
    const w = world(on)
    expect(w.registered).toEqual([])
    await started($, w)
    expect(w.registered.filter((t) => t.startsWith('podium_brain_'))).toEqual([...BRAIN_TOOL_NAMES])
    expect(w.defs.filter((d) => d.name.startsWith('podium_brain_'))).toEqual(brainToolDefinitions())
  })
})

describe('the brain tools wait for the first report that went through', () => {
  test('none while the session has not reported, the nine once it has', ON, async ($, on) => {
    const w = world(on)
    w.server.reportStatus = 500
    await started($, w)
    expect(w.registered.filter((t) => t.startsWith('podium_brain_'))).toEqual([])
    w.server.reportStatus = 200
    await w.clock.advance(60_000)
    await settle(w)
    expect(w.registered.filter((t) => t.startsWith('podium_brain_'))).toEqual([...BRAIN_TOOL_NAMES])
  })
})

describe('a brain tool call', () => {
  test('GET reads a memory and the answer is in the frame', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: memoryBody }
    await started($, w)
    const out = await callTool($, w, 'podium_brain_get', { id: 'm1' })
    expect(brainCalls(w).map((c) => `${c.method} ${c.path}`)).toEqual([`GET ${BASE}/memories/m1`])
    expect(out).toContain('written by: agent "build-pi"')
  })

  test('a change is a PUT and a delete a DELETE with the version in the query', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['PUT /brain/memories/m1'] = { status: 200, body: { ok: true, created: false, id: 'm1', version: 'v2', changed: true } }
    w.server.routes['DELETE /brain/memories/m1'] = { status: 200, body: { ok: true, id: 'm1', trashedAt: 5 } }
    await started($, w)
    expect(await callTool($, w, 'podium_brain_save', { id: 'm1', version: 'v1', body: 'new' })).toContain('now version v2')
    expect(await callTool($, w, 'podium_brain_delete', { id: 'm1', version: 'v2' })).toContain('Recently deleted')
    expect(brainCalls(w).map((c) => `${c.method} ${c.path}${c.search}`)).toEqual([`PUT ${BASE}/memories/m1`, `DELETE ${BASE}/memories/m1?version=v2`])
  })

  test('a subagent\'s call is refused, and nothing leaves the machine', ON, async ($, on) => {
    const w = world(on)
    await started($, w)
    expect(await callTool($, w, 'podium_brain_search', { query: 'a', agentId: 'a-sub' })).toContain('Only an orchestrator')
    expect(brainCalls(w)).toEqual([])
  })

  test('a refusal is shown in the server\'s own words and not retried', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['POST /brain/search'] = { status: 403, body: { ok: false, error: 'The brain is read-only for this session.', code: 'read-only' } }
    await started($, w)
    const out = await callTool($, w, 'podium_brain_search', { query: 'a' })
    expect(out).toBe('Not found. The brain is read-only for this session. Do not retry this call.')
    expect(brainCalls(w)).toHaveLength(1)
  })
})

describe('a brain tool leaves no trace in what the reporter sends (SPEC 13.7)', () => {
  const FEED = { options: { brain: 'sync', userName: 'Ed', activityFeed: true, sessionRecording: true } }
  const recEntries = (w: World): RecordingEntry[] => w.calls.filter((c) => c.path.endsWith('/recording')).flatMap((c) => (c.body as RecordingBatch).entries)

  test('the feed and the stored activity hold a call beside it and not a word of it', FEED, async ($, on) => {
    const w = world(on)
    w.server.routes['POST /brain/search'] = { status: 200, body: { ok: true, items: [], more: false, cursor: null } }
    await started($, w)
    await callTool($, w, 'podium_brain_search', { query: NEEDLE })
    await $.tool.call({ tool: 'Read', file_path: '/x' })
    await w.clock.advance(1000)
    const sent = JSON.stringify(w.posts)
    expect(sent).toContain('Read /x')
    expect(sent).not.toContain(NEEDLE)
    expect(w.posts.at(-1)!.session.activity?.map((e) => e.text)).toEqual(['Read /x'])
  })

  test('a failed brain call is no failure in the report', FEED, async ($, on) => {
    const w = world(on)
    w.server.routes['POST /brain/memories'] = { status: 422, body: { ok: false, error: `Nothing was saved: ${NEEDLE}`, code: 'secret-found' } }
    await started($, w)
    await callTool($, w, 'podium_brain_save', { type: 'user', name: NEEDLE, description: 'd', body: NEEDLE })
    await w.clock.advance(1000)
    expect(JSON.stringify(w.posts)).not.toContain(NEEDLE)
  })

  test('a recording keeps no brain call and no result, and keeps a call beside them', FEED, async ($, on) => {
    const w = world(on)
    w.server.grant = GRANT
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: { ...memoryBody, memory: { ...memoryBody.memory, body: NEEDLE } } }
    await started($, w)
    await callTool($, w, 'podium_brain_get', { id: 'm1' })
    await $.tool.call({ tool: 'Read', file_path: '/x' })
    for (let i = 0; i < 3; i++) {
      await w.clock.advance(5000)
      await settle(w, 10)
    }
    const e = recEntries(w)
    expect(e.map((x) => x.kind)).toEqual(['tool', 'result'])
    expect(JSON.stringify(e)).not.toContain(NEEDLE)
    expect(JSON.stringify(e)).not.toContain('podium_brain')
  })
})
