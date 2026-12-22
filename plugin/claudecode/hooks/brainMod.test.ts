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
  const files = new Map<string, string>()
  const server = { routes: {} as Record<string, { status: number; body: unknown }>, grant: null as RecordingGrant | null, reportStatus: 200, down: false as boolean | 'helper' }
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
    // The TLS helper does not throw when the server is stopped: it answers 502 and names the failure in a header and in the body.
    if (server.down === 'helper' && url.pathname.startsWith(BASE)) return { value: { status: 502, ok: false, headers: { 'x-podium-helper-error': 'ECONNREFUSED' }, text: JSON.stringify({ error: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:4380' }) } }
    if (server.down && url.pathname.startsWith(BASE)) throw new Error('connect ECONNREFUSED')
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
  return { calls, posts, registered, defs, server, clock, files }
}

type World = ReturnType<typeof world>

async function settle(w: World, rounds = 10) {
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

  // One world holds both checks: the report fails first (no tools), then goes through (all fourteen, the request and reviewer tools too: a harness cannot take one back, so the server refuses). Each step has its own message.
  test('the fourteen tools, as core defines them, only once a report went through with the option on', ON, async ($, on) => {
    const w = world(on)
    w.server.reportStatus = 500
    expect(w.registered, 'before the session started').toEqual([])
    await started($, w)
    expect(w.registered.filter((t) => t.startsWith('podium_brain_')), 'while the first report fails').toEqual([])
    w.server.reportStatus = 200
    await w.clock.advance(60_000)
    await settle(w)
    // In sync mode Claude Code offers one more, `podium_brain_sync` (#1409), which is its own and not in core's list (`syncMod.test.ts`).
    expect(w.registered.filter((t) => t.startsWith('podium_brain_')), 'once a report went through').toEqual([...BRAIN_TOOL_NAMES, 'podium_brain_sync'])
    expect(w.defs.filter((d) => d.name.startsWith('podium_brain_') && d.name !== 'podium_brain_sync'), 'the definitions are core\'s').toEqual(brainToolDefinitions())
  })
})

describe('a brain tool call', () => {
  // One world and one session for every call; each step reads only the requests made since the step before it.
  test('GET, PUT and DELETE, a subagent refused with no request, and a refusal shown in the server\'s words and not retried', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: memoryBody }
    w.server.routes['PUT /brain/memories/m1'] = { status: 200, body: { ok: true, created: false, id: 'm1', version: 'v2', changed: true } }
    w.server.routes['DELETE /brain/memories/m1'] = { status: 200, body: { ok: true, id: 'm1', trashedAt: 5 } }
    w.server.routes['POST /brain/search'] = { status: 403, body: { ok: false, error: 'The brain is read-only for this session.', code: 'read-only' } }
    await started($, w)
    let seen = 0
    const since = () => {
      const all = brainCalls(w)
      const fresh = all.slice(seen)
      seen = all.length
      return fresh
    }

    const out = await callTool($, w, 'podium_brain_get', { id: 'm1' })
    expect(since().map((c) => `${c.method} ${c.path}`), 'GET reads a memory').toEqual([`GET ${BASE}/memories/m1`])
    expect(out, 'GET answer in the frame').toContain('written by: agent "build-pi"')

    expect(await callTool($, w, 'podium_brain_save', { id: 'm1', version: 'v1', body: 'new' }), 'a change is a PUT').toContain('now version v2')
    expect(await callTool($, w, 'podium_brain_delete', { id: 'm1', version: 'v2', reason: 'No longer true' }), 'a delete is a DELETE').toContain('Recently deleted')
    const made = since()
    expect(made.map((c) => `${c.method} ${c.path}${c.search}`), 'PUT then DELETE with the version in the query').toEqual([`PUT ${BASE}/memories/m1`, `DELETE ${BASE}/memories/m1?version=v2`])
    expect(made[1]!.body, 'the reason travels in the body').toEqual({ reason: 'No longer true' })

    expect(await callTool($, w, 'podium_brain_search', { query: 'a', agentId: 'a-sub' }), 'a subagent\'s call is refused').toContain('Only an orchestrator')
    expect(since(), 'nothing leaves the machine for a subagent').toEqual([])

    const refused = await callTool($, w, 'podium_brain_search', { query: 'a' })
    expect(refused, 'a refusal in the server\'s own words').toBe('Not found. The brain is read-only for this session. Do not retry this call.')
    expect(since(), 'a refusal is not retried').toHaveLength(1)
  })
})

describe('the request tools (#1404) make their own calls and show the server\'s refusals', () => {
  test('a request, the list, a decision, a withdrawal and a flag cleared, each one call; a refusal is in the server\'s words and not retried', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['POST /brain/requests'] = { status: 201, body: { ok: true, applied: false, request: { id: 'rq1', action: 'update' }, warnings: [] } }
    w.server.routes['GET /brain/requests'] = { status: 200, body: { ok: true, project: { id: 4, name: 'podium' }, counts: { pending: 1, decided: 0 }, total: 1, page: 1, pageSize: 25, rows: [{ id: 'rq1', action: 'update', memoryId: 'm1', name: 'N', requester: { id: 2, name: 'Maya' }, baseVersion: 'v1', state: 'open', stale: false }] } }
    w.server.routes['POST /brain/requests/rq1/decide'] = { status: 403, body: { ok: false, code: 'own-request', error: 'An agent never decides a request that its own person sent.' } }
    w.server.routes['POST /brain/requests/rq1/withdraw'] = { status: 200, body: { ok: true, request: { id: 'rq1', state: 'withdrawn' } } }
    w.server.routes['DELETE /brain/memories/m1/flag'] = { status: 200, body: { ok: true, state: 'active' } }
    await started($, w)
    let seen = 0
    const since = () => {
      const all = brainCalls(w)
      const fresh = all.slice(seen)
      seen = all.length
      return fresh.map((c) => `${c.method} ${c.path.replace(BASE, '')}${c.search}`)
    }

    expect(await callTool($, w, 'podium_brain_request', { action: 'update', id: 'm1', version: 'v1', body: 'new' }), 'a request waits').toContain('Sent: request rq1')
    expect(since(), 'a request is a POST').toEqual(['POST /requests'])
    expect(await callTool($, w, 'podium_brain_requests', { state: 'pending' })).toContain('Requests from Podium')
    expect(since(), 'the list is a GET with its state').toEqual(['GET /requests?state=pending'])
    expect(await callTool($, w, 'podium_brain_approve', { requestId: 'rq1', outcome: 'approve' }), 'own-request is final').toBe('Not decided. An agent never decides a request that its own person sent. Do not retry this call.')
    expect(since()).toEqual(['POST /requests/rq1/decide'])
    expect(await callTool($, w, 'podium_brain_request', { action: 'withdraw', requestId: 'rq1' })).toContain('Withdrawn')
    expect(await callTool($, w, 'podium_brain_flag', { id: 'm1', clear: true })).toContain('Cleared')
    expect(since()).toEqual(['POST /requests/rq1/withdraw', 'DELETE /memories/m1/flag'])
    expect(await callTool($, w, 'podium_brain_approve', { requestId: 'rq1', outcome: 'reject', reason: 'short', agentId: 'a-sub' }), 'a subagent is refused').toContain('Only an orchestrator')
    expect(since(), 'nothing leaves the machine for a subagent').toEqual([])
  })
})

describe('the reviewer\'s tools (#1407)', () => {
  test('the queue is a GET, a proposal a POST, a subagent is refused with no request, and no-run is shown in the server\'s words and not retried', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/review/queue'] = { status: 200, body: { ok: true, items: [{ memoryId: 'm1', kind: 'project', type: 'feedback', name: 'N', description: 'D', version: 'v1', reasons: ['new'], flagged: false, updatedAt: 0, checkedAt: null, lastReviewed: null }], done: false, left: { memories: 1, proposals: 5 }, expiresAt: 5 } }
    w.server.routes['POST /brain/review/proposals'] = { status: 201, body: { ok: true, proposal: { id: 'p1', memoryId: 'm1', change: 'flag' }, run: { open: true, endedHow: null, left: { proposals: 4 } } } }
    await started($, w)
    expect(await callTool($, w, 'podium_brain_review_queue', { limit: 3 })).toContain('1. id: m1')
    expect(await callTool($, w, 'podium_brain_review_propose', { memoryId: 'm1', version: 'v1', change: 'flag', reason: 'doubtful' })).toContain('Nothing has changed')
    expect(brainCalls(w).map((c) => `${c.method} ${c.path}${c.search}`)).toEqual([`GET ${BASE}/review/queue?limit=3`, `POST ${BASE}/review/proposals`])
    expect(await callTool($, w, 'podium_brain_review_queue', { agentId: 'a-sub' })).toContain('Only an orchestrator')
    expect(await callTool($, w, 'podium_brain_review_propose', { memoryId: 'm1', version: 'v1', change: 'flag', reason: 'x', agentId: 'a-sub' })).toContain('Only an orchestrator')
    expect(brainCalls(w), 'nothing leaves the machine for a subagent').toHaveLength(2)
    w.server.routes['GET /brain/review/queue'] = { status: 403, body: { ok: false, code: 'no-run', error: 'There is no review run for this session.' } }
    expect(await callTool($, w, 'podium_brain_review_queue', {})).toBe('Not listed. There is no review run for this session. Do not retry this call.')
    expect(brainCalls(w)).toHaveLength(3)
    // A run that is over says how, in Podium's words, to the model (#1686).
    w.server.routes['GET /brain/review/queue'] = { status: 403, body: { ok: false, code: 'no-run', error: 'This run ended: the Reviewer was switched off.' } }
    expect(await callTool($, w, 'podium_brain_review_queue', {})).toBe('Not listed. This run ended: the Reviewer was switched off. Do not retry this call.')
  })

  test('their calls leave no trace in the feed, the stored activity or a recording', { options: { brain: 'sync', userName: 'Ed', activityFeed: true, sessionRecording: true } }, async ($, on) => {
    const w = world(on)
    w.server.grant = GRANT
    w.server.routes['POST /brain/review/proposals'] = { status: 422, body: { ok: false, error: `Nothing was proposed: ${NEEDLE}`, code: 'secret-found' } }
    await started($, w)
    await callTool($, w, 'podium_brain_review_propose', { memoryId: NEEDLE, version: 'v1', change: 'flag', reason: NEEDLE })
    await $.tool.call({ tool: 'Read', file_path: '/x' })
    await w.clock.advance(1000)
    expect(JSON.stringify(w.posts)).not.toContain(NEEDLE)
    expect(w.posts.at(-1)!.session.activity?.map((e) => e.text)).toEqual(['Read /x'])
  })
})

describe('a brain tool leaves no trace in what the reporter sends (SPEC 13.7)', () => {
  const FEED = { options: { brain: 'sync', userName: 'Ed', activityFeed: true, sessionRecording: true } }
  const recEntries = (w: World): RecordingEntry[] => w.calls.filter((c) => c.path.endsWith('/recording')).flatMap((c) => (c.body as RecordingBatch).entries)

  // One world and one session: a search, a failed save and a get (each with the needle in it) and then one Read beside them.
  test('the feed, the stored activity, the failure record and a recording hold a call beside the brain calls and not a word of them', FEED, async ($, on) => {
    const w = world(on)
    w.server.grant = GRANT
    w.server.routes['POST /brain/search'] = { status: 200, body: { ok: true, items: [], more: false, cursor: null } }
    w.server.routes['POST /brain/memories'] = { status: 422, body: { ok: false, error: `Nothing was saved: ${NEEDLE}`, code: 'secret-found' } }
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: { ...memoryBody, memory: { ...memoryBody.memory, body: NEEDLE } } }
    await started($, w)
    await callTool($, w, 'podium_brain_search', { query: NEEDLE })
    await callTool($, w, 'podium_brain_save', { type: 'user', name: NEEDLE, description: 'd', body: NEEDLE })
    await callTool($, w, 'podium_brain_get', { id: 'm1' })
    await $.tool.call({ tool: 'Read', file_path: '/x' })
    await w.clock.advance(1000)
    const sent = JSON.stringify(w.posts)
    expect(sent, 'the feed holds the Read').toContain('Read /x')
    expect(sent, 'no report (feed, activity, failure) holds the needle').not.toContain(NEEDLE)
    expect(w.posts.at(-1)!.session.activity?.map((e) => e.text), 'the stored activity is the Read alone').toEqual(['Read /x'])
    for (let i = 0; i < 3; i++) {
      await w.clock.advance(5000)
      await settle(w, 10)
    }
    const e = recEntries(w)
    expect(e.map((x) => x.kind), 'the recording keeps the Read and its result only').toEqual(['tool', 'result'])
    expect(JSON.stringify(e), 'the recording holds no needle').not.toContain(NEEDLE)
    expect(JSON.stringify(e), 'the recording names no brain tool').not.toContain('podium_brain')
  })
})

describe('the offline copy (#1432, SPEC 13.12)', () => {
  const MEMORY = { ...memoryBody, memory: { ...memoryBody.memory, body: 'the body' } }
  const MEMORY_MODE = { options: { brain: 'memory', userName: 'Ed' } }
  const COPY = '/Users/dev/.podium/brain/copy-ed_podium.lan-4318.json'

  test('answers from a dated copy in the reporter\'s own folder when Podium is stopped, and queues a save that is sent, from the version read, when it is back', MEMORY_MODE, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: MEMORY }
    w.server.routes['PUT /brain/memories/m1'] = { status: 200, body: { ok: true, created: false, id: 'm1', version: 'v2', changed: true } }
    w.server.routes['GET /brain/status'] = { status: 200, body: { ok: true, mode: 'memory', access: 'readwrite', projectMemoryCount: null } }
    await started($, w)
    expect(await callTool($, w, 'podium_brain_get', { id: 'm1' })).not.toContain('offline copy')
    await settle(w)
    expect([...w.files.keys()].filter((p) => p.includes('/.podium/brain/') && !p.endsWith('.tmp')), 'the copy is in ~/.podium/brain').toContain(COPY)

    w.server.down = true
    const offline = await callTool($, w, 'podium_brain_get', { id: 'm1' })
    expect(offline).toMatch(/offline copy of \d{4}-\d{2}-\d{2}/) // the date is the clock's own, which the world's mock clock does not move; core's tests pin it
    expect(offline).toContain('the body')
    expect(await callTool($, w, 'podium_brain_save', { id: 'm1', version: 'v1', body: 'later' })).toContain('Queued')
    expect(await callTool($, w, 'podium_brain_vote', { id: 'm1', reason: 'up' }), 'a vote is never queued').toContain('cannot be reached')

    w.server.down = false
    await callTool($, w, 'podium_brain_tags', {})
    for (let i = 0; i < 6; i++) {
      await w.clock.advance(1000)
      await settle(w)
    }
    const put = w.calls.find((c) => c.method === 'PUT')
    expect(put?.path).toBe(`${BASE}/memories/m1`)
    expect(put?.body).toEqual({ version: 'v1', body: 'later' })
  })

  test('serves a read from the copy and queues a save when the helper answers 502 ECONNREFUSED, as it does with Podium stopped (live test of #1432)', MEMORY_MODE, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: MEMORY }
    await started($, w)
    await callTool($, w, 'podium_brain_get', { id: 'm1' })
    await settle(w)
    w.server.down = 'helper'
    // Every other call used to be refused with the raw words, so ask several times.
    for (let i = 0; i < 4; i++) {
      const read = await callTool($, w, 'podium_brain_get', { id: 'm1' })
      // The first read shows the seeded body; after a save is queued the copy shows that save's text instead.
      expect(read).toContain('offline copy')
      expect(read).toContain(i === 0 ? 'the body' : `later ${i - 1}`)
      expect(read).not.toContain('ECONNREFUSED')
      const saved = await callTool($, w, 'podium_brain_save', { id: 'm1', version: 'v1', body: `later ${i}` })
      expect(saved).toContain('Queued')
      expect(saved).not.toContain('ECONNREFUSED')
    }
  })

  test('every tool that cannot be served or queued answers as unreachable does when the helper answers 502 ECONNREFUSED', MEMORY_MODE, async ($, on) => {
    const w = world(on)
    await started($, w)
    w.server.down = 'helper'
    const calls: [string, Record<string, unknown>][] = [
      ['podium_brain_delete', { id: 'm1', version: 'v1', reason: 'out of date' }],
      ['podium_brain_flag', { id: 'm1', reason: 'out of date' }],
      ['podium_brain_vote', { id: 'm1', reason: 'up' }],
      ['podium_brain_checked', { id: 'm1' }],
      ['podium_brain_approve', { requestId: 'r1', outcome: 'approve' }],
      ['podium_brain_request', { action: 'withdraw', requestId: 'r1' }],
      ['podium_brain_get', { id: 'nothing-cached' }],
      ['podium_brain_search', { query: 'nothing cached' }],
      ['podium_brain_tags', {}],
    ]
    for (const [name, input] of calls) {
      const text = await callTool($, w, name, input)
      expect(text, name).toContain('cannot be reached')
      expect(text, name).not.toContain('ECONNREFUSED')
    }
  })

  test('keeps no copy with the option on sync', ON, async ($, on) => {
    const w = world(on)
    w.server.routes['GET /brain/memories/m1'] = { status: 200, body: MEMORY }
    await started($, w)
    await callTool($, w, 'podium_brain_get', { id: 'm1' })
    await settle(w)
    expect([...w.files.keys()].filter((p) => p.includes('/.podium/brain/') && !p.includes('/line-'))).toEqual([])
    w.server.down = true
    expect(await callTool($, w, 'podium_brain_get', { id: 'm1' })).toContain('cannot be reached')
  })
})

describe('what the report says of the brain (#1693)', () => {
  const OUTBOX = '/Users/dev/.podium/brain/outbox-ed_podium.lan-4318.json'
  const lastState = (w: World) => w.posts.at(-1)?.session.brainState
  async function reported($: Engine, w: World) {
    await started($, w)
    for (let i = 0; i < 2; i++) {
      await w.clock.advance(6000)
      await settle(w)
    }
  }

  test('leaves the field out with the brain off', async ($, on) => {
    const w = world(on)
    await reported($, w)
    expect(w.posts.length).toBeGreaterThan(0)
    expect(lastState(w)).toBeUndefined()
  })

  test('names what waits from an earlier session in memory mode, never its text', { options: { brain: 'memory', userName: 'Ed' } }, async ($, on) => {
    const w = world(on)
    w.files.set(OUTBOX, JSON.stringify({ v: 1, queued: [{ id: 'q1', at: 5, kind: 'request', projectName: 'podium', body: { name: 'deploys', body: 'SECRET' } }], conflicts: [], shown: [] }))
    await reported($, w)
    const state = lastState(w)!
    expect(state.copy).toBeNull()
    expect(state.waiting).toBe(1)
    expect(state.outbox).toEqual([{ name: 'deploys', kind: 'request', at: 5, project: 'podium' }])
    expect(JSON.stringify(state)).not.toContain('SECRET')
  })

  test('says the status line in the words shown, and in sync mode that nothing waits, whatever is left on disk', ON, async ($, on) => {
    const w = world(on)
    w.files.set(OUTBOX, JSON.stringify({ v: 1, queued: [{ id: 'q1', at: 5, kind: 'request', projectName: 'podium', body: { name: 'deploys', body: 'SECRET' } }], conflicts: [], shown: [] }))
    await reported($, w)
    const state = lastState(w)!
    expect(state.waiting).toBe(0)
    expect(state.outbox).toEqual([])
    expect(state.line).toMatch(/^podium v.+ ● 1 live/)
  })
})
