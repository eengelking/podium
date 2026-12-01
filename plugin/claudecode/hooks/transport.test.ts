import { describe, test, expect } from 'claude-code/testing'
import { Transport, BACKOFF_MS, QUEUE_MAX, plainHttpRemote, type FetchLike, type HttpResult } from '../../core/transport.ts'
import type { ActivityEvent, Report } from '../../core/protocol.ts'
import { scriptedReport } from './scripted.ts'

const ev = (i: number): ActivityEvent => ({ id: `e${i}`, t: i, kind: 'note', agentId: null, text: `n${i}`, data: null })
const build = (events: ActivityEvent[]): Report => ({ ...scriptedReport(), events })

function fake(responses: (HttpResult | Error)[]) {
  const calls: { url: string; headers: Record<string, string>; body: Report }[] = []
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body ?? '') as Report })
    const r = responses.shift() ?? { status: 200, ok: true, text: '{"ok":true}' }
    if (r instanceof Error) throw r
    return r
  }
  return { fetch, calls }
}

const ok = (acked?: number, live?: number): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, ackedEvents: acked, liveSessions: live }) })

describe('transport', () => {
  test('posts one JSON report with the content type, and the token only when configured', async () => {
    const a = fake([ok()])
    await new Transport(a.fetch, { serverUrl: 'http://h:1/', token: '', heartbeatMs: 5000, version: '0.11.0' }).send(build, 0)
    expect(a.calls).toHaveLength(1)
    expect(a.calls[0]!.url).toBe('http://h:1/api/fleet/report')
    expect(a.calls[0]!.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(a.calls[0]!.body.v).toBe(1)
    const b = fake([ok()])
    await new Transport(b.fetch, { serverUrl: 'http://h:1', token: 's3', heartbeatMs: 5000, version: '0.11.0' }).send(build, 0)
    expect(b.calls[0]!.headers['X-Podium-Token']).toBe('s3')
  })

  test('success clears the acknowledged events and records the live count', async () => {
    const f = fake([ok(2, 4)])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    t.enqueue([ev(1), ev(2), ev(3)])
    expect(await t.send(build, 10)).toBe('ok')
    expect(f.calls[0]!.body.events.map((e) => e.id)).toEqual(['e1', 'e2', 'e3'])
    expect(t.queue.map((e) => e.id)).toEqual(['e3'])
    expect(t.statusText()).toBe('podium v0.11.0 ● 4 live')
    expect(t.online).toBe(true)
  })

  test('the status line names the context after the version when there is one (#606)', async () => {
    const t = new Transport(fake([ok(2, 4)]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(t.statusText(null, 'work')).toBe('podium v0.11.0 [work] ○ connecting')
    expect(t.statusText('certificate expired', 'work')).toBe('podium v0.11.0 [work] ○ certificate expired')
    expect(t.statusText(null, undefined)).toBe('podium v0.11.0 ○ connecting')
  })

  test('reads which loops someone is watching from the reply, and nothing from a server that does not say (#118)', async () => {
    const reply = (watch: unknown): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, watch }) })
    const run = async (r: HttpResult) => {
      const t = new Transport(fake([r]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.13.0' })
      await t.send(build, 0)
      return t.watch
    }
    expect(await run(reply(['a1', '@orchestrator']))).toEqual(['a1', '@orchestrator'])
    expect(await run(reply(['a1', 7, null]))).toEqual(['a1'])
    expect(await run(reply('a1'))).toEqual([])
    expect(await run(ok())).toEqual([])
  })

  test('reads which loops have a viewer on the feed from watchOutput, and nothing from a server that does not say (#431)', async () => {
    const reply = (watchOutput: unknown): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, watch: ['a1'], watchOutput }) })
    const run = async (r: HttpResult) => {
      const t = new Transport(fake([r]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.13.0' })
      await t.send(build, 0)
      return t.watchOutput
    }
    expect(await run(reply(['a1', '@orchestrator']))).toEqual(['a1', '@orchestrator'])
    expect(await run(reply(['a1', 7, null]))).toEqual(['a1'])
    expect(await run(reply('a1'))).toEqual([])
    expect(await run(ok())).toEqual([])
    expect(await run({ status: 200, ok: true, text: 'not json' })).toEqual([])
  })

  test('reads whether the server takes answers, and the messages it hands over, and nothing from an older server (#206)', async () => {
    const d = { id: 'dlv_1', askId: null, by: 'Ed', at: 1, kind: 'message', text: 'hi' }
    const run = async (body: unknown) => {
      const t = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify(body) }]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.14.0' })
      await t.send(build, 0)
      return [t.respond, t.deliveries]
    }
    expect(await run({ ok: true, respond: true, deliveries: [d, { id: 7 }, null] })).toEqual([true, [d]])
    expect(await run({ ok: true, respond: false, deliveries: [d] })).toEqual([false, []])
    expect(await run({ ok: true })).toEqual([false, []])
  })

  test('reads the file diffs the server asks for, at most four, and nothing from a server that does not say (#319)', async () => {
    const run = async (body: unknown) => {
      const t = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify(body) }]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.2.0' })
      await t.send(build, 0)
      return t.diffs
    }
    const r = (n: number) => ({ id: `r${n}`, path: `f${n}.ts` })
    expect(await run({ ok: true, diffs: [r(1), { id: 7, path: 'x' }, { id: 'y' }, { id: '', path: 'z' }, null, r(2)] })).toEqual([r(1), r(2)])
    expect(await run({ ok: true, diffs: [1, 2, 3, 4, 5, 6].map(r) })).toEqual([1, 2, 3, 4].map(r))
    expect(await run({ ok: true, diffs: 'nope' })).toEqual([])
    expect(await run({ ok: true })).toEqual([])
  })

  test('reads the session recording grant from the reply, and nothing from a server that does not send one (#353)', async () => {
    const run = async (body: unknown) => {
      const t = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify(body) }]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.3.0' })
      await t.send(build, 0)
      return t.recording
    }
    const g = { state: 'recording', consent: { admin: true, chosen: true, owner: true }, loops: ['@orchestrator'], limit: null, startedBy: 'Ed', startedAt: 1, stoppedBy: null, stoppedAt: null, keptUntil: 2, bytes: 0 }
    expect(await run({ ok: true, recording: g })).toEqual(g)
    expect(await run({ ok: true, recording: { ...g, state: 'bogus' } })).toBeNull()
    expect(await run({ ok: true })).toBeNull()
  })

  test('reads whether the session takes part in messaging, its messages and notices, and its requests, and nothing from an older server (#414)', async () => {
    const run = async (body: unknown) => {
      const t = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify(body) }]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.2.0' })
      await t.send(build, 0)
      return [t.peers, t.peerDeliveries, t.peerRequests]
    }
    const m = { id: 'dlv_1', kind: 'message', at: 1, from: { name: 'a', machine: 'b', owner: 'Ed' }, text: 'hi' }
    const n = { id: 'dlv_2', kind: 'notice', at: 2, from: null, text: 'dropped' }
    const q = { id: 'prq_1', kind: 'access', at: 1, from: { machine: 'a', name: 'x' }, to: { machine: 'b', name: null }, level: 'send', by: 'x', reason: 'r', text: null }
    const bad = [null, { id: 'dlv_3', kind: 'command', at: 1, text: 'clear' }, { id: '', kind: 'message', at: 1, text: 'x' }, { id: 'dlv_4', kind: 'message', at: 1 }]
    const badReq = [null, { ...q, id: '' }, { ...q, kind: 'other' }, { ...q, from: null }, { ...q, by: 7 }]
    expect(await run({ ok: true, peers: true, peerDeliveries: [m, ...bad, n], peerRequests: [q, ...badReq] })).toEqual([true, [m, n], [q]])
    expect(await run({ ok: true, peers: false, peerDeliveries: [m], peerRequests: [q] })).toEqual([false, [], []])
    expect(await run({ ok: true, peers: true, peerDeliveries: Array.from({ length: 30 }, (_, i) => ({ ...m, id: `d${i}` })) }).then((r) => (r[1] as unknown[]).length)).toBe(20)
    expect(await run({ ok: true })).toEqual([false, [], []])
  })

  test('reads where the server places this reporter, and says what to do about it', async () => {
    const reply = (c: unknown): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, liveSessions: 2, serverVersion: '0.3.0', reporterCompat: c }) })
    const run = async (r: HttpResult) => {
      const t = new Transport(fake([r]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
      await t.send(build, 0)
      return t
    }
    const outdated = await run(reply('outdated'))
    expect(outdated.statusText()).toBe('podium v0.11.0 ● 2 live · update mod')
    expect(outdated.versionNotice()).toContain('update the podium-reporter mod')
    const newer = await run(reply('newer'))
    expect(newer.statusText()).toBe('podium v0.11.0 ● 2 live · upgrade server')
    expect(newer.versionNotice()).toContain('upgrade the Podium server')
    for (const quiet of [reply('ok'), reply('unknown'), reply('garbage'), ok(0, 2)]) {
      const t = await run(quiet)
      expect(t.statusText()).toBe('podium v0.11.0 ● 2 live')
      expect(t.versionNotice()).toBeNull()
    }
  })

  test('clears the notice once the server says the versions match again', async () => {
    const bad = { status: 200, ok: true, text: '{"ok":true,"reporterCompat":"outdated"}' }
    const good = { status: 200, ok: true, text: '{"ok":true,"reporterCompat":"ok"}' }
    const t = new Transport(fake([bad, good]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    await t.send(build, 0)
    expect(t.versionNotice()).not.toBeNull()
    await t.send(build, 10)
    expect(t.versionNotice()).toBeNull()
  })

  test('puts the label of a dev mod after podium v in every state (#400, #1394)', async () => {
    const cfg = { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.1.0', build: 'a1b2c3d4' }
    expect(new Transport(fake([]).fetch, cfg).statusText()).toBe('podium v1.1.0-dev+a1b2c3d4 ○ connecting')
    const live = new Transport(fake([ok(0, 2)]).fetch, cfg)
    await live.send(build, 0)
    expect(live.statusText()).toBe('podium v1.1.0-dev+a1b2c3d4 ● 2 live')
    const offline = new Transport(fake([{ status: 500, ok: false, text: '' }]).fetch, cfg)
    await offline.send(build, 0)
    expect(offline.statusText()).toBe('podium v1.1.0-dev+a1b2c3d4 ○ offline')
    const refused = new Transport(fake([{ status: 401, ok: false, text: '' }]).fetch, cfg)
    await refused.send(build, 0)
    expect(refused.statusText()).toBe('podium v1.1.0-dev+a1b2c3d4 ○ token refused')
    const behind = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify({ ok: true, liveSessions: 2, serverVersion: '1.2.0', reporterSupport: { min: '0.9.0', max: '1.2.0' }, reporterCompat: 'ok' }) }]).fetch, cfg)
    await behind.send(build, 0)
    expect(behind.statusText()).toBe('podium v1.1.0-dev+a1b2c3d4 ● 2 live · update available')
  })

  test('a nightly mod and its dirty local edits show their label, and the reply names a nightly server (#1394)', async () => {
    const base = { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.1.0', build: 'a1b2c3d4' }
    expect(new Transport(fake([]).fetch, { ...base, nightly: '20261201' }).statusText()).toBe('podium v1.1.0-nightly.20261201+a1b2c3d4 ○ connecting')
    expect(new Transport(fake([]).fetch, { ...base, build: 'a1b2c3d4-dirty' }).statusText()).toBe('podium v1.1.0-dev+a1b2c3d4.dirty ○ connecting')
    const t = new Transport(fake([{ status: 200, ok: true, text: JSON.stringify({ ok: true, liveSessions: 1, serverVersion: '1.2.0', serverBuild: '9f8e7d6c', serverNightly: '20261130' }) }]).fetch, base)
    await t.send(build, 0)
    expect([t.serverBuild, t.serverNightly]).toEqual(['9f8e7d6c', '20261130'])
  })

  test('a release mod, and one with no build, show the version alone, with the warning in front over plain http (#400)', () => {
    expect(new Transport(fake([]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.1.0', build: null }).statusText()).toBe('podium v1.1.0 ○ connecting')
    expect(new Transport(fake([]).fetch, { serverUrl: 'http://203.0.113.5:4317', token: '', heartbeatMs: 5000, version: '1.1.0', build: 'a1b2c3d4' }).statusText()).toBe('⚠ podium v1.1.0-dev+a1b2c3d4 ○ connecting')
  })

  test('reads the server build from the reply, and nothing from a server that does not say (#400)', async () => {
    const reply = (b: unknown): HttpResult => ({ status: 200, ok: true, text: JSON.stringify({ ok: true, serverVersion: '1.1.0', serverBuild: b }) })
    const run = async (r: HttpResult) => {
      const t = new Transport(fake([r]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '1.1.0' })
      await t.send(build, 0)
      return t.serverBuild
    }
    expect(await run(reply('a1b2c3d4'))).toBe('a1b2c3d4')
    expect(await run(reply(null))).toBeNull()
    expect(await run(reply(7))).toBeNull()
    expect(await run(ok())).toBeNull()
  })

  test('shows the version before the server has answered', () => {
    const t = new Transport(fake([]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(t.statusText()).toBe('podium v0.11.0 ○ connecting')
  })

  test('says an update is available when the server supports a newer minor, and not at or above it', async () => {
    const reply = (version: string, max: string, compat = 'ok'): HttpResult => ({
      status: 200,
      ok: true,
      text: JSON.stringify({ ok: true, liveSessions: 3, serverVersion: '0.12.0', reporterSupport: { min: '0.9.0', max }, reporterCompat: compat }),
    })
    const run = async (version: string, r: HttpResult) => {
      const t = new Transport(fake([r]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version })
      await t.send(build, 0)
      return t
    }
    const behind = await run('0.11.0', reply('0.11.0', '0.12.0'))
    expect(behind.statusText()).toBe('podium v0.11.0 ● 3 live · update available')
    // the mild hint is for /podium only: versionNotice also drives a toast
    expect(behind.versionNotice()).toBeNull()
    expect(behind.updateNotice()).toContain('0.12')
    // a patch difference is not flagged
    expect((await run('0.11.0', reply('0.11.0', '0.11.4'))).statusText()).toBe('podium v0.11.0 ● 3 live')
    expect((await run('0.12.0', reply('0.12.0', '0.12.0'))).statusText()).toBe('podium v0.12.0 ● 3 live')
    // below min keeps the stronger hint, and only that one
    expect((await run('0.8.0', reply('0.8.0', '0.12.0', 'outdated'))).statusText()).toBe('podium v0.8.0 ● 3 live · update mod')
    expect((await run('0.13.0', reply('0.13.0', '0.12.0', 'newer'))).statusText()).toBe('podium v0.13.0 ● 3 live · upgrade server')
    // an older server never says what it supports: no hint
    expect((await run('0.11.0', ok(0, 3))).statusText()).toBe('podium v0.11.0 ● 3 live')
  })

  test('sends at most 100 events per report', async () => {
    const f = fake([ok()])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    t.enqueue(Array.from({ length: 250 }, (_, i) => ev(i)))
    await t.send(build, 0)
    expect(f.calls[0]!.body.events).toHaveLength(100)
    expect(t.queue).toHaveLength(150)
  })

  test('a 400 drops that report and its events, and is not retried', async () => {
    const f = fake([{ status: 400, ok: false, text: '{"ok":false,"error":"bad","path":"$.v"}' }])
    const logs: string[] = []
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' }, (l) => logs.push(l))
    t.enqueue([ev(1)])
    expect(await t.send(build, 0)).toBe('rejected')
    expect(t.queue).toEqual([])
    expect(t.rejected).toBe(1)
    expect(logs).toHaveLength(1)
  })

  test('a 403 from the connection helper is a refusal that is not retried soon; a 403 from the server is an outage as before (#672)', async () => {
    const helper: HttpResult = { status: 403, ok: false, text: '', headers: { 'x-podium-helper-error': 'ROUTE_NOT_ALLOWED' } }
    const f = fake([helper, { status: 403, ok: false, text: '{"ok":false,"error":"messaging is off"}' }])
    const logs: string[] = []
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' }, (l) => logs.push(l))
    t.enqueue([ev(1)])
    expect(await t.send(build, 0)).toBe('refused')
    expect(t.queue).toHaveLength(1) // kept for when the mod and the helper agree
    expect(t.nextAttemptAt).toBeGreaterThanOrEqual(60_000)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('connection helper')
    expect(await t.send(build, 120_000)).toBe('failed')
    expect(t.queue).toHaveLength(1)
    expect(t.nextAttemptAt).toBeLessThan(120_000 + 60_000)
  })

  test('a server that never answers costs one timeout, then the backoff, and the next report is sent (#757)', async () => {
    let calls = 0
    const fetch: FetchLike = () => {
      calls++
      return calls === 1 ? new Promise<HttpResult>(() => undefined) : Promise.resolve(ok())
    }
    const t = new Transport(fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0', timeoutMs: 20 })
    t.enqueue([ev(1)])
    expect(await t.send(build, 0)).toBe('failed')
    expect(t.inFlight).toBe(false)
    expect(t.queue).toHaveLength(1) // kept, not acked
    expect(t.lastError).toContain('timed out')
    expect(t.nextAttemptAt).toBe(BACKOFF_MS[0])
    expect(t.due(BACKOFF_MS[0]!, false)).toBe(true)
    expect(await t.send(build, BACKOFF_MS[0]!)).toBe('ok')
    expect(t.queue).toHaveLength(0)
  })

  test('a 409 (the session belongs to someone else) is a rejection, not an outage', async () => {
    const f = fake([{ status: 409, ok: false, text: '{"ok":false,"error":"that session belongs to someone else"}' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    t.enqueue([ev(1)])
    expect(await t.send(build, 0)).toBe('rejected')
    expect(t.queue).toEqual([])
    expect(t.failures).toBe(0)
  })

  test('a v2 report an older server cannot read is refused with a clear notice, not a bare 400 (#850)', async () => {
    const v2 = (events: ActivityEvent[]): Report => ({ ...build(events), v: 2 })
    const f = fake([{ status: 400, ok: false, text: '{"ok":false,"error":"unsupported protocol version","path":"$.v"}' }])
    const logs: string[] = []
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' }, (l) => logs.push(l))
    t.enqueue([ev(1)])
    expect(await t.send(v2, 0)).toBe('rejected')
    expect(t.rejectNotice()).toMatch(/only reads report version 1.*update Podium/i)
    expect(logs.join('\n')).toMatch(/only reads report version 1/i)
    expect(t.statusText()).toContain('server too old')
  })

  test('a version refusal does not outlive the attempt after it (#850)', async () => {
    const f = fake([{ status: 400, ok: false, text: '{"ok":false,"path":"$.v"}' }, { status: 401, ok: false, text: '' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    await t.send((e) => ({ ...build(e), v: 2 }), 0)
    expect(t.rejectNotice()).not.toBeNull()
    await t.send(build, 100_000)
    expect(t.rejectNotice()).toBeNull()
  })

  test('a 400 at $.v for a v1 report gets no version notice, and a reply that is not JSON gets none either (#850)', async () => {
    const f = fake([{ status: 400, ok: false, text: '{"ok":false,"path":"$.v"}' }, { status: 400, ok: false, text: 'nope' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    await t.send(build, 0)
    expect(t.rejectNotice()).toBeNull()
    await t.send((e) => ({ ...build(e), v: 2 }), 100_000)
    expect(t.rejectNotice()).toBeNull()
  })

  test('a 409 at $.harness.id says the session belongs to another harness, not to someone else (#850)', async () => {
    const f = fake([{ status: 409, ok: false, text: '{"ok":false,"error":"that session belongs to another harness","path":"$.harness.id"}' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(await t.send(build, 0)).toBe('rejected')
    expect(t.rejectNotice()).toMatch(/another harness/i)
    expect(t.ownerNotice()).toBeNull()
  })

  test('a rejected report backs off like a failure, so a persistently rejected snapshot is not re-posted every tick', async () => {
    const bad: HttpResult = { status: 400, ok: false, text: '{"ok":false}' }
    const f = fake([bad, bad, bad, ok()])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(await t.send(build, 100)).toBe('rejected')
    expect(t.due(100, true)).toBe(false)
    expect(t.due(1099, true)).toBe(false)
    expect(t.due(1100, true)).toBe(true)
    expect(await t.send(build, 1100)).toBe('rejected')
    expect(t.nextAttemptAt).toBe(1100 + 2000)
    expect(await t.send(build, 3100)).toBe('rejected')
    expect(t.nextAttemptAt).toBe(3100 + 5000)
    // a success clears the backoff
    expect(await t.send(build, 8100)).toBe('ok')
    expect(t.nextAttemptAt).toBe(0)
    expect(t.due(8101, true)).toBe(true)
  })

  test('a 401 keeps the events, logs once, waits a minute, and a later success clears the refusal', async () => {
    const no: HttpResult = { status: 401, ok: false, text: '{"ok":false,"error":"missing or wrong X-Podium-Token","path":"$"}' }
    const f = fake([no, no, ok()])
    const logs: string[] = []
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: 'pdm_x', heartbeatMs: 5000, version: '0.11.0' }, (l) => logs.push(l))
    t.enqueue([ev(1)])
    expect(await t.send(build, 100)).toBe('refused')
    expect(t.queue.map((e) => e.id)).toEqual(['e1'])
    expect(t.nextAttemptAt).toBe(100 + 60_000)
    expect(t.due(100 + 59_999, true)).toBe(false)
    expect(t.due(100 + 60_000, true)).toBe(true)
    expect(t.statusText()).toBe('podium v0.11.0 ○ token refused')
    expect(t.refusalNotice()).toContain('token')
    expect(await t.send(build, 60_100)).toBe('refused')
    expect(logs).toHaveLength(1)
    expect(logs.join('')).not.toContain('pdm_x')
    expect(await t.send(build, 120_100)).toBe('ok')
    expect(t.refusalNotice()).toBeNull()
    expect(t.queue).toEqual([])
  })

  test('a 409 says the session belongs to someone else instead of "connecting", logs once, and a later success clears it (#209)', async () => {
    const conflict: HttpResult = { status: 409, ok: false, text: '{"ok":false,"error":"that session belongs to someone else","path":"$.session.id"}' }
    const f = fake([conflict, conflict, ok()])
    const logs: string[] = []
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: 'pdm_x', heartbeatMs: 5000, version: '0.11.0' }, (l) => logs.push(l))
    expect(t.ownerNotice()).toBeNull()
    expect(await t.send(build, 100)).toBe('rejected')
    expect(t.statusText()).toBe('podium v0.11.0 ○ refused: session belongs to someone else')
    expect(t.ownerNotice()).toContain('Start a new session')
    expect(await t.send(build, 1100)).toBe('rejected')
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('belongs to someone else')
    expect(logs.join('')).not.toContain('pdm_x')
    expect(await t.send(build, 4100)).toBe('ok')
    expect(t.statusText()).toBe('podium v0.11.0 ● 1 live')
    expect(t.ownerNotice()).toBeNull()
  })

  test('a 400 is not shown as a refusal by someone else (#209)', async () => {
    const f = fake([{ status: 400, ok: false, text: '{"ok":false}' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(await t.send(build, 100)).toBe('rejected')
    expect(t.ownerNotice()).toBeNull()
    expect(t.statusText()).toBe('podium v0.11.0 ○ connecting')
  })

  test('a network error keeps the events and backs off 1, 2, 5, 10, 10 s', async () => {
    const f = fake([new Error('ECONNREFUSED'), new Error('x'), new Error('x'), new Error('x'), { status: 503, ok: false, text: '' }])
    const t = new Transport(f.fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    t.enqueue([ev(1), ev(2)])
    const waits: number[] = []
    let now = 0
    for (let i = 0; i < 5; i++) {
      expect(await t.send(build, now)).toBe('failed')
      waits.push(t.nextAttemptAt - now)
      expect(t.due(now + waits[i]! - 1, true)).toBe(false)
      now = t.nextAttemptAt
      expect(t.due(now, true)).toBe(true)
    }
    expect(waits).toEqual([...BACKOFF_MS, 10_000])
    expect(t.queue.map((e) => e.id)).toEqual(['e1', 'e2'])
    expect(t.statusText()).toBe('podium v0.11.0 ○ offline')
    expect(t.lastError).toBe('HTTP 503')
    // the first success afterwards sends the full snapshot plus every queued event, and resets the backoff
    expect(await t.send(build, now)).toBe('ok')
    expect(f.calls.at(-1)!.body.events.map((e) => e.id)).toEqual(['e1', 'e2'])
    expect(t.failures).toBe(0)
    expect(t.queue).toEqual([])
  })

  test('the queue holds at most 500 events, dropping the oldest', () => {
    const t = new Transport(fake([]).fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    t.enqueue(Array.from({ length: 520 }, (_, i) => ev(i)))
    expect(t.queue).toHaveLength(QUEUE_MAX)
    expect(t.queue[0]!.id).toBe('e20')
    expect(t.dropped).toBe(20)
  })

  test('due: on change, on queued events, or when the heartbeat is due; never twice at once', async () => {
    let release: (r: HttpResult) => void = () => {}
    const fetch: FetchLike = () => new Promise((res) => (release = res))
    const t = new Transport(fetch, { serverUrl: 'http://127.0.0.1', token: '', heartbeatMs: 5000, version: '0.11.0' })
    expect(t.due(1000, false)).toBe(true) // never sent: heartbeat due
    const p = t.send(build, 1000)
    expect(t.due(1001, true)).toBe(false)
    expect(await t.send(build, 1001)).toBe('busy')
    release(ok())
    await p
    expect(t.due(2000, false)).toBe(false)
    expect(t.due(2000, true)).toBe(true)
    expect(t.due(6000, false)).toBe(true)
  })

  test('plainHttpRemote is true only for http: to a host that is not loopback (#306)', () => {
    for (const u of ['http://192.168.1.5:4317', 'http://podium.lan', 'http://10.0.0.2:4317/', 'http://[fe80::1]:4317', 'HTTP://Podium.LAN']) expect(plainHttpRemote(u), u).toBe(true)
    for (const u of ['http://127.0.0.1:4317', 'http://localhost:4317', 'http://127.4.5.6', 'http://[::1]:4317', 'https://podium.example', 'https://192.168.1.5', 'not a url', '']) expect(plainHttpRemote(u), u).toBe(false)
  })

  test('the status line starts with a warning mark when the server is plain http beyond loopback, in every state, and reporting continues (#306)', async () => {
    const mk = (serverUrl: string, r: (HttpResult | Error)[] = []) => new Transport(fake(r).fetch, { serverUrl, token: '', heartbeatMs: 5000, version: '1.0.2' })
    expect(mk('http://192.168.1.5:4317').statusText()).toBe('⚠ podium v1.0.2 ○ connecting')
    const live = mk('http://192.168.1.5:4317', [ok(0, 6)])
    expect(await live.send(build, 0)).toBe('ok')
    expect(live.statusText()).toBe('⚠ podium v1.0.2 ● 6 live')
    const off = mk('http://192.168.1.5:4317', [new Error('down')])
    await off.send(build, 0)
    expect(off.statusText()).toBe('⚠ podium v1.0.2 ○ offline')
    const loop = mk('http://127.0.0.1:4317', [ok(0, 6)])
    await loop.send(build, 0)
    expect(loop.statusText()).toBe('podium v1.0.2 ● 6 live')
    const tls = mk('https://podium.example', [ok(0, 6)])
    await tls.send(build, 0)
    expect(tls.statusText()).toBe('podium v1.0.2 ● 6 live')
  })

  test('plainHttpNotice says what travels unencrypted for a plain-http remote and is null otherwise (#306)', () => {
    const mk = (serverUrl: string) => new Transport(fake([]).fetch, { serverUrl, token: 't', heartbeatMs: 5000, version: '1.0.2' })
    expect(mk('http://192.168.1.5:4317').plainHttpNotice()).toMatch(/token.*not encrypted/i)
    expect(mk('http://192.168.1.5:4317').plainHttpNotice()).not.toContain('192.168.1.5')
    expect(mk('http://127.0.0.1:4317').plainHttpNotice()).toBeNull()
    expect(mk('https://podium.example').plainHttpNotice()).toBeNull()
  })
})
