import { describe, test, expect } from 'claude-code/testing'
import type { Ask, Delivery } from './protocol.ts'
import { ACTED_KEPT, OUTBOX_MAX, Responder, deliveryOf, newResponderState, sessionPath } from './respond.ts'
import type { FetchLike } from './transport.ts'

const ASK: Ask = { id: 'per_1', kind: 'permission', agentId: null, openedAt: 1, tool: { name: 'read', input: {}, cut: false } }
const DELIVERY: Delivery = { id: 'd1', askId: 'per_1', by: 'Ed', at: 5, kind: 'allow-once' }

interface Call { method: string; url: string; body: unknown; token: string | undefined }

/** A responder over a fake server that answers each request with the next scripted reply (an Error is a network failure). */
function world(replies: ({ status: number; text?: string } | Error)[]) {
  const calls: Call[] = []
  const sleeps: number[] = []
  let sleepOk = true
  const fetch: FetchLike = async (url, init) => {
    calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined, token: init.headers['X-Podium-Token'] })
    const r = replies.shift() ?? { status: 204 }
    if (r instanceof Error) throw r
    return { status: r.status, ok: r.status < 300, text: r.text ?? '' }
  }
  const r = new Responder(fetch, { serverUrl: 'http://podium.test/' }, { now: () => 42, sleep: async (ms) => { sleeps.push(ms); return sleepOk } })
  return { r, calls, sleeps, stopSleeping: () => { sleepOk = false } }
}

const delivery = (d: Partial<Delivery> = {}) => ({ status: 200, text: JSON.stringify({ delivery: { ...DELIVERY, ...d } }) })
/** What the TLS helper answers in place of the server when its own request upstream failed (helper.mjs): the status and `{ error: code }`. */
const helper = (code: string, status = 502) => ({ status, text: JSON.stringify({ error: code, message: 'from the helper' }) })

describe('Responder: calls and announce (#858)', () => {
  test('announce puts the ask, with no token header, and returns the status', async () => {
    const w = world([{ status: 200 }])
    expect(await w.r.announce('s 1', ASK)).toBe(200)
    expect(w.calls[0]).toMatchObject({ method: 'PUT', url: `http://podium.test${sessionPath('s 1')}/asks/per_1`, body: ASK })
    expect(w.calls[0]!.token).toBeUndefined()
    expect(w.calls[0]!.url).toContain('s%201')
  })

  test('an unreachable server is status 0', async () => {
    const w = world([new Error('offline')])
    expect(await w.r.announce('s', ASK)).toBe(0)
    expect(w.calls[0]!.token).toBeUndefined()
  })

  test('a call with no body sends none', async () => {
    const w = world([{ status: 204 }])
    expect(await w.r.call('GET', '/x')).toEqual({ status: 204, text: '' })
    expect(w.calls[0]!.body).toBeUndefined()
  })
})

describe('Responder: acted ids and the outbox', () => {
  test('a delivery id acts once, and only the last ones are kept', () => {
    const w = world([])
    expect(w.r.markActed('a')).toBe(true)
    expect(w.r.markActed('a')).toBe(false)
    for (let i = 0; i < ACTED_KEPT; i++) w.r.markActed(`x${i}`)
    expect(w.r.markActed('a')).toBe(true)
  })

  test('results and closes go out in order; an offline pass keeps the rest', async () => {
    const w = world([{ status: 200 }, new Error('offline'), { status: 200 }, { status: 404 }])
    w.r.queueResult('s', 'd 1', 'took')
    w.r.queueClose('s', 'per_1', 'terminal', { answer: 'allowed' })
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(1)
    expect(w.calls[0]).toMatchObject({ method: 'POST', body: { result: 'took', at: 42 } })
    expect(w.calls[0]!.url).toContain('/deliveries/d%201/result')
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(0)
    expect(w.calls[2]).toMatchObject({ body: { outcome: 'terminal', at: 42, answer: 'allowed' } })
    expect(w.calls[2]!.url).toContain('/asks/per_1/close')
  })

  test('flushes from two places at once send each item once', async () => {
    const w = world([{ status: 200 }, { status: 200 }, { status: 200 }])
    w.r.queueResult('s', 'd1', 'took')
    w.r.queueResult('s', 'd2', 'took')
    await Promise.all([w.r.flush(), w.r.flush(), w.r.flush()])
    expect(w.calls.map((c) => c.url.split('/').slice(-2, -1)[0])).toEqual(['d1', 'd2'])
    expect(w.r.outbox).toHaveLength(0)
  })

  test('a server error drops the item instead of retrying it forever', async () => {
    const w = world([{ status: 500 }])
    w.r.queueResult('s', 'd', 'refused')
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(0)
  })

  test('a failed connection through the helper keeps the item for the next pass, and a refusal still drops it (#1157)', async () => {
    const w = world([helper('ECONNREFUSED'), { status: 200 }, helper('CLIENT_CERT_REJECTED')])
    w.r.queueResult('s', 'd1', 'took')
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(1)
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(0)
    w.r.queueResult('s', 'd2', 'took')
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(0)
  })

  test('a connection closed after the handshake, as a restart cuts one, keeps the item and the rest for the next pass (#1157)', async () => {
    const w = world([helper('CLOSED_AFTER_HANDSHAKE'), { status: 200 }, { status: 200 }])
    w.r.queueResult('s', 'd1', 'took')
    w.r.queueClose('s', 'per_1', 'terminal')
    await w.r.flush()
    expect(w.calls).toHaveLength(1)
    expect(w.r.outbox).toHaveLength(2)
    await w.r.flush()
    expect(w.calls.map((c) => c.url.split('/').slice(-2).join('/'))).toEqual(['d1/result', 'd1/result', 'per_1/close'])
    expect(w.r.outbox).toHaveLength(0)
  })

  test('a connection closed after the handshake twice in a row is a lasting refusal: the item goes and the ones behind it are sent (#1157)', async () => {
    const w = world([helper('CLOSED_AFTER_HANDSHAKE'), helper('CLOSED_AFTER_HANDSHAKE'), { status: 200 }])
    w.r.queueResult('s', 'd1', 'took')
    w.r.queueResult('s', 'd2', 'took')
    await w.r.flush()
    await w.r.flush()
    expect(w.calls.map((c) => c.url.split('/').slice(-2, -1)[0])).toEqual(['d1', 'd1', 'd2'])
    expect(w.r.outbox).toHaveLength(0)
  })

  test('only a second closed connection in a row drops the item: a failed connection between them starts the count again (#1157)', async () => {
    const w = world([helper('CLOSED_AFTER_HANDSHAKE'), helper('ECONNREFUSED'), helper('CLOSED_AFTER_HANDSHAKE'), new Error('offline'), helper('CLOSED_AFTER_HANDSHAKE'), { status: 200 }])
    w.r.queueResult('s', 'd1', 'took')
    for (let i = 0; i < 5; i++) await w.r.flush()
    expect(w.r.outbox).toHaveLength(1)
    await w.r.flush()
    expect(w.r.outbox).toHaveLength(0)
    expect(w.calls).toHaveLength(6)
  })

  test('the outbox keeps the newest OUTBOX_MAX', () => {
    const w = world([])
    for (let i = 0; i < OUTBOX_MAX + 5; i++) w.r.queueResult('s', `d${i}`, 'took')
    expect(w.r.outbox).toHaveLength(OUTBOX_MAX)
    expect((w.r.outbox[0]!.path)).toContain('d5')
  })
})

describe('Responder.wait', () => {
  const always = () => true

  test('returns the delivery that answers the ask', async () => {
    const w = world([{ status: 204 }, delivery()])
    const d = await w.r.wait('s', ASK, always, (x) => x.kind === 'allow-once')
    expect(d?.id).toBe('d1')
    expect(w.calls).toHaveLength(2)
    expect(w.calls[0]!.url).toContain('/asks/per_1/answer?wait=20')
  })

  test('stops at once when the ask is not active', async () => {
    const w = world([])
    expect(await w.r.wait('s', ASK, () => false, always)).toBeNull()
    expect(w.calls).toHaveLength(0)
  })

  test('an answer that arrives after the ask closed is reported closed', async () => {
    const w = world([delivery()])
    let open = true
    const first = w.r.wait('s', ASK, () => open, always)
    open = false
    expect(await first).toBeNull()
    expect(w.r.outbox).toHaveLength(1)
    expect(w.r.outbox[0]!.body).toMatchObject({ result: 'closed' })
  })

  test('a late reply that is not a delivery queues nothing', async () => {
    const w = world([{ status: 204 }])
    let open = true
    const p = w.r.wait('s', ASK, () => open, always)
    open = false
    expect(await p).toBeNull()
    expect(w.r.outbox).toHaveLength(0)
  })

  test('an offline server is retried after the first backoff, and a cut sleep ends the wait', async () => {
    const w = world([new Error('offline'), new Error('offline')])
    w.stopSleeping()
    expect(await w.r.wait('s', ASK, always, always)).toBeNull()
    expect(w.sleeps).toEqual([1000])
    expect(w.calls).toHaveLength(1)
  })

  test('a 404 announces the ask again, then asks again', async () => {
    const w = world([{ status: 404 }, { status: 200 }, delivery()])
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(w.calls.map((c) => c.method)).toEqual(['GET', 'PUT', 'GET'])
    expect(w.sleeps).toEqual([])
  })

  test('a 404 whose announce fails waits before asking again, and a cut sleep ends the wait', async () => {
    const w = world([{ status: 404 }, { status: 500 }])
    w.stopSleeping()
    expect(await w.r.wait('s', ASK, always, always)).toBeNull()
    expect(w.sleeps).toEqual([1000])
  })

  test('an error status or a reply with no delivery ends the wait', async () => {
    expect(await world([{ status: 410 }]).r.wait('s', ASK, always, always)).toBeNull()
  })

  test('a server that stays unreachable is asked again after 1, 2, 5 and then every 10 s (SPEC 6.7, #1764)', async () => {
    const down = [new Error('offline'), helper('ECONNREFUSED'), new Error('offline'), helper('ECONNRESET'), new Error('offline'), new Error('offline')]
    const w = world([...down, delivery()])
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(w.sleeps).toEqual([1000, 2000, 5000, 10_000, 10_000, 10_000])
  })

  test('the backoff starts over once the server answers, and an ask it cannot take back is one more failure (#1764)', async () => {
    const down = () => new Error('offline')
    const w = world([down(), down(), { status: 204 }, down(), { status: 404 }, { status: 500 }, { status: 404 }, { status: 200 }, down(), delivery()])
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(w.sleeps).toEqual([1000, 2000, 1000, 2000, 1000])
  })

  // #1157: where the TLS helper makes the connection (Claude Code), a server that is down is not a thrown error but the helper's 502 naming
  // the failure. It is waited out as an offline server is (SPEC 5.3), so the wait is still there to announce the ask again once the server is back.
  test('a failed connection through the helper is waited out, and the restarted server hears the ask again (#1157)', async () => {
    const w = world([helper('ECONNRESET'), helper('ECONNREFUSED'), { status: 404 }, { status: 200 }, delivery()])
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(w.calls.map((c) => c.method)).toEqual(['GET', 'GET', 'GET', 'PUT', 'GET'])
    expect(w.sleeps).toEqual([1000, 2000])
  })

  test("a 504 naming a failed connection, and the helper's UPSTREAM_ERROR, are waited out too (#1157)", async () => {
    const w = world([helper('ETIMEDOUT', 504), helper('UPSTREAM_ERROR'), helper('EHOSTUNREACH'), delivery()])
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(w.sleeps).toEqual([1000, 2000, 5000])
  })

  test('a refusal that will not pass by waiting ends the wait at once (#1157)', async () => {
    const lasting = [
      helper('CLIENT_CERT_REJECTED'),
      helper('CERT_EXPIRED'),
      helper('ALTNAME'),
      helper('SELF_SIGNED_CERT_IN_CHAIN'),
      helper('ROUTE_NOT_ALLOWED', 403),
      helper('BAD_REQUEST', 400),
      // A 500 from the server itself is not a failed connection, whatever its body says.
      helper('ECONNREFUSED', 500),
      // A gateway's own 502 page names no failure.
      { status: 502, text: '<html>Bad gateway</html>' },
    ]
    for (const reply of lasting) {
      const w = world([reply, delivery()])
      expect(await w.r.wait('s', ASK, always, always)).toBeNull()
      expect(w.calls).toHaveLength(1)
      expect(w.sleeps).toEqual([])
    }
  })

  test('a connection closed right after the handshake is tried once more: a restart passes, a refused certificate ends the wait (#1157)', async () => {
    // A restart that cut a held request on a fresh connection: the next try finds the server down, then back.
    const restart = world([helper('CLOSED_AFTER_HANDSHAKE'), helper('ECONNREFUSED'), helper('CLOSED_AFTER_HANDSHAKE'), delivery()])
    expect((await restart.r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(restart.sleeps).toEqual([1000, 2000, 5000])
    // The server turns the certificate away in the handshake, so every try closes the same way: the second ends the wait.
    const refused = world([helper('CLOSED_AFTER_HANDSHAKE'), helper('CLOSED_AFTER_HANDSHAKE'), delivery()])
    expect(await refused.r.wait('s', ASK, always, always)).toBeNull()
    expect(refused.calls).toHaveLength(2)
    expect(refused.sleeps).toEqual([1000])
  })

  test('a cut sleep while the helper says the connection failed ends the wait (#1157)', async () => {
    const w = world([helper('ECONNREFUSED'), delivery()])
    w.stopSleeping()
    expect(await w.r.wait('s', ASK, always, always)).toBeNull()
    expect(w.calls).toHaveLength(1)
  })

  test('a delivery already acted on is not acted on again; the wait asks again after a pause', async () => {
    const w = world([delivery(), delivery({ id: 'd2' })])
    w.r.markActed('d1')
    expect((await w.r.wait('s', ASK, always, always))?.id).toBe('d2')
    expect(w.sleeps).toEqual([1000])
  })

  test('a pause cut short while waiting out an acted delivery ends the wait', async () => {
    const w = world([delivery()])
    w.r.markActed('d1')
    w.stopSleeping()
    expect(await w.r.wait('s', ASK, always, always)).toBeNull()
  })

  test('a delivery for another ask, or of a kind not wanted, is refused and the wait goes on', async () => {
    const w = world([delivery({ id: 'o', askId: 'other' }), delivery({ id: 'k', kind: 'deny' }), delivery({ id: 'ok' })])
    const d = await w.r.wait('s', ASK, always, (x) => x.kind === 'allow-once')
    expect(d?.id).toBe('ok')
    expect(w.r.outbox.map((i) => (i.body as { result: string }).result)).toEqual(['refused', 'refused'])
  })
})

describe('Responder: what a reporter with its own plumbing adds (#971)', () => {
  const always = () => true
  const clock = { now: () => 42, sleep: async () => true }
  const cfg = { serverUrl: 'http://podium.test' }

  test('a wait hands a delivery that `other` takes over and goes on', async () => {
    const w = world([delivery({ id: 'fb', kind: 'plan-feedback' }), delivery({ id: 'ok' })])
    const seen: string[] = []
    const d = await w.r.wait('s', ASK, always, (x) => x.kind === 'allow-once', { other: (x) => void seen.push(x.id) })
    expect(d?.id).toBe('ok')
    expect(seen).toEqual(['fb'])
    expect(w.r.outbox).toEqual([])
  })

  test('a wait leaves a delivery that `skip` names alone, asks again after half a second, and does not mark it acted', async () => {
    const w = world([delivery({ id: 'sk' }), delivery({ id: 'sk' })])
    let skipping = true
    const d = await w.r.wait('s', ASK, always, always, { skip: () => { const s = skipping; skipping = false; return s } })
    expect(d?.id).toBe('sk')
    expect(w.sleeps).toEqual([500])
    expect(w.r.outbox).toEqual([])
  })

  test('a cut sleep while skipping ends the wait', async () => {
    const w = world([delivery()])
    w.stopSleeping()
    expect(await w.r.wait('s', ASK, always, always, { skip: () => true })).toBeNull()
  })

  test('onAnnounce hears every announce, including the one a wait makes after a 404', async () => {
    const heard: number[] = []
    const replies = [{ status: 404, text: '' }, { status: 200, text: '' }, delivery()]
    const r = new Responder(async () => ({ ok: true, ...replies.shift()! }), cfg, clock, newResponderState(), { onAnnounce: (_ask, status) => void heard.push(status) })
    expect((await r.wait('s', ASK, always, always))?.id).toBe('d1')
    expect(heard).toEqual([200])
    const down = new Responder(async () => { throw new Error('down') }, cfg, clock, newResponderState(), { onAnnounce: (_ask, status) => void heard.push(status) })
    expect(await down.announce('s', ASK)).toBe(0)
    expect(heard).toEqual([200, 0])
  })

  test('state is shared between responders, and onActed sees each new id', async () => {
    const state = newResponderState()
    const kept: string[][] = []
    const a = new Responder(async () => ({ status: 200, ok: true, text: '' }), cfg, clock, state, { onActed: (ids) => kept.push([...ids]) })
    const b = new Responder(async () => ({ status: 200, ok: true, text: '' }), cfg, clock, state)
    expect(a.markActed('x')).toBe(true)
    expect(b.markActed('x')).toBe(false)
    a.queue({ path: '/p', body: 1 })
    expect(b.outbox).toEqual([{ path: '/p', body: 1 }])
    expect(kept).toEqual([['x']])
  })

  test('seedActed replaces the remembered ids and keeps the newest ACTED_KEPT', () => {
    const w = world([])
    w.r.seedActed(Array.from({ length: ACTED_KEPT + 5 }, (_, i) => `i${i}`))
    expect(w.r.markActed('i0')).toBe(true)
    expect(w.r.markActed(`i${ACTED_KEPT + 4}`)).toBe(false)
  })

  test('afterSend runs after each call the server took, and not after one that could not be made', async () => {
    let after = 0
    const r = new Responder(async () => ({ status: 200, ok: true, text: '' }), cfg, clock, newResponderState(), { afterSend: async () => { after++ } })
    r.queue({ path: '/a', body: {} })
    r.queue({ path: '/b', body: {} })
    await r.flush()
    expect(after).toBe(2)
    expect(r.outbox).toEqual([])
    const down = new Responder(async () => { throw new Error('down') }, cfg, clock, newResponderState(), { afterSend: async () => { after++ } })
    down.queue({ path: '/a', body: {} })
    await down.flush()
    expect(after).toBe(2)
    expect(down.outbox).toHaveLength(1)
  })
})

describe('deliveryOf', () => {
  test('reads only a 200 holding a delivery', () => {
    expect(deliveryOf(delivery())?.id).toBe('d1')
    expect(deliveryOf(null)).toBeNull()
    expect(deliveryOf({ status: 204, text: '' })).toBeNull()
    expect(deliveryOf({ status: 200, text: 'not json' })).toBeNull()
    expect(deliveryOf({ status: 200, text: '{"delivery":{"id":1}}' })).toBeNull()
  })
})
