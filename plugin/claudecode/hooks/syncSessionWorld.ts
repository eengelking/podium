// A world for the tests of the session's sync (#1409): a fake host for the files, and a brain that answers the sync's routes from a script (a plan is a list of entries a test names, a version is a record a test gives), so a test
// decides what the server said and reads what the reporter sent. Tests only; register.ts never imports it.
import type { SyncPlanAnswer, SyncPlanEntry, SyncRecord } from '../../core/brainSync.ts'
import type { PeerCallOutcome } from '../../core/peerTools.ts'
import { FakeHost } from './syncFakeHost.ts'
import { hostSyncFs } from './syncHost.ts'
import { hostSyncState } from './syncState.ts'
import type { SyncPlace, SyncSessionHost } from './syncSession.ts'

export const ROOT = '/home/me/.claude/projects/-home-me-app/memory'
export const PODIUM = '/home/me/.podium/brain'
export const SESSION = 'sess-1'

export const record = (name: string, body = 'text', over: Partial<SyncRecord> = {}): SyncRecord => ({ type: 'feedback', name, description: `about ${name}`, body, tags: [], resources: [], ...over })

const out = (status: number, body: Record<string, unknown>): PeerCallOutcome => ({ status, text: JSON.stringify(body) })

/** An entry of a plan: a memory the server has that this folder has no file for. */
export const write = (memoryId: string, version: string, name: string): SyncPlanEntry => ({ outcome: 'write', reason: 'new-on-server', memoryId, file: null, name, version, base: null })

/** What the server says, from a script. */
export class ScriptedBrain {
  /** The plan's entries; each plan call answers the next list, and the last one is answered again. */
  plans: SyncPlanEntry[][] = [[]]
  direction: 'pull' | 'both' = 'both'
  versions = new Map<string, SyncRecord>()
  /** A route that is refused, with its status and code (`/plan`: 403, `brain-off`). */
  refuse = new Map<string, { status: number; code: string }>()
  /** A route that never answers. */
  hang = new Set<string>()
  /** The plan waits for this before it answers, so a test can hold a sync in the middle. */
  gate: Promise<void> | null = null
  /** The path (after the session's) of a call that is not a sync route, as `PUT .../brain/memories/m1`, with the status it answers. */
  saves = { status: 200 }
  calls: { method: string; route: string; body: unknown }[] = []
  other: { method: string; path: string; body: unknown }[] = []
  planned = 0
  private n = 0

  routes = (route: string) => this.calls.filter((c) => c.route === route)

  async call(method: string, path: string, body?: unknown): Promise<PeerCallOutcome> {
    const at = /^\/api\/fleet\/sessions\/[^/]+\/brain\/sync/.exec(path)
    if (!at) {
      this.other.push({ method, path, body })
      return this.saves.status >= 200 && this.saves.status < 300 ? out(this.saves.status, { ok: true, created: false, id: 'x', version: 'v', changed: false }) : out(this.saves.status, { ok: false, code: this.saves.status === 429 ? 'rate-limited' : 'refused' })
    }
    const route = path.slice(at[0].length)
    this.calls.push({ method, route, body })
    if (this.hang.has(route)) return new Promise<never>(() => {})
    const refused = this.refuse.get(route)
    if (refused) return out(refused.status, { ok: false, code: refused.code, error: refused.code })
    if (route === '/plan') {
      await this.gate
      const entries = this.plans[Math.min(this.planned++, this.plans.length - 1)]!
      const answer: SyncPlanAnswer = { ok: true, status: 'ok', direction: this.direction, change: 'c1', pause: null, notices: [], entries, upload: null }
      return out(200, answer as unknown as Record<string, unknown>)
    }
    if (route.startsWith('/versions/')) {
      const id = decodeURIComponent(route.slice('/versions/'.length))
      const rec = this.versions.get(id)
      return rec ? out(200, { ok: true, record: rec, memoryId: 'x', version: id, parent: null, mergedFrom: null, change: 'c1' }) : out(404, { ok: false, code: 'not-found' })
    }
    if (route === '/push') {
      const version = `vp${++this.n}`
      const b = body as { memoryId: string | null; record: SyncRecord }
      this.versions.set(version, b.record)
      return out(b.memoryId === null ? 201 : 200, { ok: true, memoryId: b.memoryId ?? `mp${this.n}`, version, created: b.memoryId === null, changed: true, change: 'c1' })
    }
    return out(200, { ok: true, mirrors: 0, dropped: 0, trashed: [], notTrashed: [], change: 'c1' })
  }
}

export interface World {
  files: FakeHost
  brain: ScriptedBrain
  host: SyncSessionHost
  notices: string[]
  reports: number
  /** What the host is told it may do and what it knows. */
  set: { wanted: boolean; live: boolean; sessionId: string | null; reported: boolean; place: boolean; autoMemoryOff: boolean }
  /** The engine's clock, which a test moves. */
  clock: { now: number; waiting: { ms: number; end: () => void }[] }
  /** `waitMs` of each call. */
  waits: number[]
}

/** A host over a fake folder: a session that has reported, with a memory folder that is there, and the brain's script. Time stands still until a test moves it, and a sleep of a second or more waits for the test. */
export function world(): World {
  const files = new FakeHost()
  files.mkdirs(ROOT)
  const brain = new ScriptedBrain()
  let tick = 0
  const w: World = {
    files, brain, notices: [], reports: 0, waits: [],
    set: { wanted: true, live: true, sessionId: SESSION, reported: true, place: true, autoMemoryOff: false },
    clock: { now: 1_800_000_000_000, waiting: [] },
    host: undefined as unknown as SyncSessionHost,
  }
  const place = (): SyncPlace => ({
    root: ROOT,
    fs: hostSyncFs(files.io(), () => 'r1'),
    state: hostSyncState({ io: files.io(), dir: PODIUM, harness: 'claudecode', now: () => w.clock.now, random: () => ((tick = (tick * 31 + 7) % 101), tick / 101), sleep: async () => {} }),
  })
  w.host = {
    wanted: () => w.set.wanted,
    live: () => w.set.live,
    sessionId: () => w.set.sessionId,
    reported: () => w.set.reported,
    report: async () => void w.reports++,
    call: (method, path, body, waitMs) => (w.waits.push(waitMs), brain.call(method, path, body)),
    place: async () => (w.set.place ? place() : null),
    autoMemoryOff: async () => w.set.autoMemoryOff,
    sleep: (ms) => new Promise<void>((resolve) => (ms >= 1000 ? w.clock.waiting.push({ ms, end: resolve }) : resolve())),
    now: async () => w.clock.now,
    notify: (text) => void w.notices.push(text),
  }
  return w
}

/** Lets everything that waits on a microtask go on, to its end: each round is a turn of the event loop, which runs the microtasks dry. Nothing here waits on a timer, so a few rounds are enough. */
export const settle = async (rounds = 5): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

/** Ends every sleep of a second or more that is waiting, as if its time had passed. */
export const pass = async (w: World): Promise<void> => {
  for (const s of w.clock.waiting.splice(0)) s.end()
  await settle()
}
