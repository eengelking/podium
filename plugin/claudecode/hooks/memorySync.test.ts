// The sync engine of `plugin/core/` run end to end with Claude Code's own format, host files and state (#1409, SPEC 13.5): the pieces of this harness fit the shared engine, which `brainSyncEngine.test.ts` tests with a toy format.
import { describe, test, expect } from 'claude-code/testing'
import { syncCleanRecord, syncRecordHash, type SyncPlanAnswer, type SyncPlanEntry, type SyncPlanRequest, type SyncRecord, type SyncRecordIn } from '../../core/brainSync.ts'
import { runSync, syncReport, type SyncIo } from '../../core/brainSyncEngine.ts'
import type { SyncSummary } from '../../core/brainSyncEngineTypes.ts'
import { secretPatternNames } from '../../core/diffRedact.ts'
import type { PeerCallOutcome } from '../../core/peerTools.ts'
import { claudeCodeMemoryFormat } from './memoryFormat.ts'
import { FakeHost } from './syncFakeHost.ts'
import { hostSyncFs } from './syncHost.ts'
import { hostSyncState } from './syncState.ts'

// Claude Code's pieces together (#1409): the shared engine of `plugin/core/` over Claude Code's real memory format, its file access and its state file, on a fake host and a fake server that answers with the wire types
// and decides outcomes the way the planner does for the rows these tests need. A first sync, a pull, a push, a conflict, resources, an unreadable file and a link.

const ROOT = '/home/me/.claude/projects/-home-me-app/memory'
const PODIUM = '/home/me/.podium/brain'

const out = (status: number, body: Record<string, unknown>): PeerCallOutcome => ({ status, text: JSON.stringify(body) })
const hashOf = (r: SyncRecord): Promise<string> => syncRecordHash(syncCleanRecord(r))
const rec = (over: Partial<SyncRecord> = {}): SyncRecord => ({ type: 'feedback', name: 'Tabs', description: 'Use tabs in this repo', body: 'one\ntwo\nthree\nfour\nfive', tags: [], resources: [], ...over })

interface Mem {
  id: string
  state: 'active' | 'trashed'
  cur: string
}

class FakeServer {
  mems = new Map<string, Mem>()
  versions = new Map<string, SyncRecord>()
  hashes = new Map<string, string>()
  mirrors = new Map<string, string>()
  uploads = new Map<string, { files: unknown[]; approved: boolean }>()
  conflicts = new Map<string, string>()
  calls: { route: string; body: unknown }[] = []
  n = 0
  id = (p: string): string => `${p}${++this.n}`
  routes = (r: string) => this.calls.filter((c) => c.route === r)

  async add(r: SyncRecord): Promise<string> {
    const id = this.id('m')
    this.mems.set(id, { id, state: 'active', cur: await this.version(this.withIds(r)) })
    return id
  }

  withIds = (r: SyncRecordIn): SyncRecord => ({ ...r, resources: r.resources.map((x) => ({ ...x, id: x.id ?? this.id('r') })) })

  async version(r: SyncRecord): Promise<string> {
    const v = this.id('v')
    this.versions.set(v, structuredClone(r))
    this.hashes.set(v, await hashOf(r))
    return v
  }

  async edit(id: string, r: SyncRecord): Promise<void> {
    this.mems.get(id)!.cur = await this.version(r)
  }

  current = (id: string): SyncRecord => this.versions.get(this.mems.get(id)!.cur)!
  approveAll(): void {
    for (const u of this.uploads.values()) u.approved = true
  }

  async call(_method: 'GET' | 'POST', route: string, body?: unknown): Promise<PeerCallOutcome> {
    this.calls.push({ route, body })
    const b = body as Record<string, any>
    if (route === '/plan') return out(200, { ...(await this.plan(b as SyncPlanRequest)) })
    if (route.startsWith('/versions/')) {
      const record = this.versions.get(decodeURIComponent(route.slice(10)))
      return record ? out(200, { ok: true, record, memoryId: 'x', version: route.slice(10), parent: null, mergedFrom: null }) : out(404, { ok: false, code: 'not-found' })
    }
    if (route === '/push') {
      const rec = this.withIds(b.record)
      if (b.memoryId === null) {
        const id = await this.add(rec)
        return out(201, { ok: true, memoryId: id, version: this.mems.get(id)!.cur, created: true, changed: true, change: 'c1' })
      }
      const m = this.mems.get(b.memoryId)!
      if (m.cur !== b.version) return out(409, { ok: false, code: 'version-mismatch' })
      await this.edit(m.id, rec)
      return out(200, { ok: true, memoryId: m.id, version: m.cur, created: false, changed: true, change: 'c1' })
    }
    if (route === '/conflicts') {
      const side = await this.version(this.withIds(b.record))
      this.conflicts.set(b.memoryId, side)
      return out(200, { ok: true, conflictId: `k-${b.memoryId}`, made: true, serverVersion: this.mems.get(b.memoryId)!.cur, sideVersion: side, change: 'c1' })
    }
    if (route === '/uploads') {
      const id = this.id('u')
      this.uploads.set(id, { files: b.files, approved: false })
      return out(201, { ok: true, id, files: b.files.length, change: 'c1' })
    }
    for (const e of b.entries) this.mirrors.set(e.memoryId, e.version)
    for (const id of b.dropped) this.mirrors.delete(id)
    if (b.upload) this.uploads.delete(b.upload)
    return out(200, { ok: true, mirrors: b.entries.length, dropped: b.dropped.length, trashed: [], notTrashed: [], change: 'c1' })
  }

  private e(outcome: SyncPlanEntry['outcome'], reason: SyncPlanEntry['reason'], over: Partial<SyncPlanEntry> = {}): SyncPlanEntry {
    return { outcome, reason, memoryId: null, file: null, name: null, version: null, base: null, ...over }
  }

  private async plan(req: SyncPlanRequest): Promise<SyncPlanAnswer> {
    const up = req.upload ? this.uploads.get(req.upload) : undefined
    const upload = up ? { approved: up.approved ? up.files.length : 0, total: up.files.length } : null
    const first = req.entries.length === 0 && this.mirrors.size === 0
    const entries: SyncPlanEntry[] = []
    const seen = new Set<string>()
    for (const e of req.entries) {
      seen.add(e.memoryId)
      entries.push(await this.entry(e))
    }
    const taken = new Set<string>()
    for (const f of req.files) {
      const hit = [...this.mems.values()].find((m) => m.state === 'active' && !seen.has(m.id) && !taken.has(m.id) && this.hashes.get(m.cur) === f.hash)
      if (hit) {
        taken.add(hit.id)
        entries.push(this.e('nothing', 'adopt', { memoryId: hit.id, file: f.file, version: hit.cur, rebase: true }))
      } else entries.push(this.e('import-needed', 'new-file', { file: f.file }))
    }
    for (const m of this.mems.values()) if (m.state === 'active' && !seen.has(m.id) && !taken.has(m.id)) entries.push(this.e('write', 'new-on-server', { memoryId: m.id, version: m.cur, name: this.versions.get(m.cur)!.name }))
    if (first && !up?.approved) for (const e of entries) if (e.outcome !== 'nothing') e.held = 'first-sync'
    return { ok: true, status: entries.some((e) => e.held) ? 'paused' : 'ok', direction: 'both', change: 'c1', pause: null, notices: [], entries, upload }
  }

  private async entry(e: SyncPlanRequest['entries'][number]): Promise<SyncPlanEntry> {
    const m = this.mems.get(e.memoryId)!
    const base = this.mirrors.get(e.memoryId) ?? null
    const at = (outcome: SyncPlanEntry['outcome'], reason: SyncPlanEntry['reason'], over: Partial<SyncPlanEntry> = {}): SyncPlanEntry => this.e(outcome, reason, { memoryId: e.memoryId, base, version: m.cur, name: this.versions.get(m.cur)!.name, ...over })
    if (e.hash === 'unreadable') return at('nothing', 'unreadable')
    const baseHash = this.hashes.get(base!)
    const serverSame = this.hashes.get(m.cur) === baseHash
    if (e.hash === baseHash) return serverSame ? at('nothing', 'same') : at('write', 'fast-forward')
    if (serverSame) return at('push', 'local-edit')
    if (e.hash === this.hashes.get(m.cur)) return at('nothing', 'converged', { rebase: true })
    return at(this.conflicts.has(e.memoryId) ? 'conflict' : 'merge', 'both-changed')
  }
}

function setup(o: ConstructorParameters<typeof FakeHost>[0] = {}) {
  const host = new FakeHost(o)
  host.mkdirs(ROOT)
  const server = new FakeServer()
  let tick = 0
  const state = hostSyncState({ io: host.io(), dir: PODIUM, harness: 'claudecode', now: () => 1_800_000_000_000, random: () => ((tick = (tick * 31 + 7) % 101), tick / 101), sleep: async () => {} })
  const run = async (): Promise<SyncSummary> => {
    const io: SyncIo = {
      harness: 'claudecode', folderId: await state.folderIdFor(ROOT), root: ROOT, includeGlobal: false, format: claudeCodeMemoryFormat, fs: hostSyncFs(host.io(), () => 'r1'),
      call: (m, r, b) => server.call(m, r, b), state, scan: secretPatternNames, now: () => 1_800_000_000_000,
    }
    return runSync(io)
  }
  return { host, server, state, run }
}

const claudeFile = (name: string, description: string, body: string, extra = '') => `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  node_type: memory\n  type: feedback\n  originSessionId: s-1\n${extra}---\n\n${body}\n`
const INDEX = '# Memory index\n\nSome notes of my own, not a link.\n- [Mine](mine.md) — my own memory\n- [Elsewhere](https://example.com/x) — not a file\n'

describe('a first sync, and the ones after it', () => {
  test('the first sync is a dry run that writes nothing and lists the files; once approved, a memory of the server is written as a Claude Code file and a local one is imported, with the index edited on its own lines only', async () => {
    const w = setup()
    w.host.put(`${ROOT}/mine.md`, claudeFile('Mine', 'my own memory', 'my text'))
    w.host.put(`${ROOT}/MEMORY.md`, INDEX)
    w.host.put(`${ROOT}/not-a-memory.txt`, 'leave me')
    await w.server.add(rec({ name: 'Theirs', description: 'from the server', body: 'server text', tags: ['a'] }))
    const before = new Map(w.host.files)
    const first = await w.run()
    expect(first.awaiting?.files).toBe(2)
    expect(w.server.routes('/push')).toEqual([])
    expect(new Map([...w.host.files].filter(([p]) => p.startsWith(ROOT)))).toEqual(new Map([...before].filter(([p]) => p.startsWith(ROOT))))
    w.server.approveAll()
    const sum = await w.run()
    expect(sum.counts).toMatchObject({ written: 1, imported: 1 })
    expect(w.host.text(`${ROOT}/theirs.md`)).toBe('---\nname: Theirs\ndescription: from the server\ntype: feedback\ntags: [a]\n---\n\nserver text\n')
    expect(w.host.text(`${ROOT}/mine.md`)).toBe(claudeFile('Mine', 'my own memory', 'my text'))
    expect(w.host.text(`${ROOT}/not-a-memory.txt`)).toBe('leave me')
    expect(w.host.text(`${ROOT}/MEMORY.md`)).toBe(`${INDEX}- [Theirs](theirs.md) — from the server\n`)
    expect([...w.server.mems.values()].map((m) => w.server.versions.get(m.cur)!.name).sort()).toEqual(['Mine', 'Theirs'])
    const kept = JSON.parse(w.host.text(`${PODIUM}/sync-claudecode.json`)!)
    expect(Object.values<any>(kept.folders)[0].entries.map((e: any) => e.fileName).sort()).toEqual(['mine.md', 'theirs.md'])
    expect(w.host.names(PODIUM).filter((n) => n.endsWith('.lock'))).toEqual([])
    expect(w.host.names(ROOT).filter((n) => n.includes('tmp'))).toEqual([])
  })

  test('a second sync with nothing in between changes nothing', async () => {
    const w = setup()
    w.host.put(`${ROOT}/mine.md`, claudeFile('Mine', 'my own memory', 'my text'))
    await w.server.add(rec({ name: 'Theirs' }))
    await w.run()
    w.server.approveAll()
    await w.run()
    const files = new Map(w.host.files)
    const ran = w.host.ran.length
    const sum = await w.run()
    expect(new Map(w.host.files)).toEqual(files)
    expect(w.host.ran.slice(ran).filter((a) => ['mv', 'rm'].includes(a[0]!) && !a.join(' ').includes('sync-claudecode'))).toEqual([])
    expect(Object.values(sum.counts).reduce((a, b) => a + b, 0)).toBe(0)
  })
})

/** A folder at rest: one memory, in both places, with a mirror. */
async function atRest(over: Partial<SyncRecord> = {}) {
  const w = setup()
  const r = rec(over)
  const id = await w.server.add(r)
  const text = claudeFile(r.name, r.description, r.body)
  w.host.put(`${ROOT}/tabs.md`, text)
  w.host.put(`${ROOT}/MEMORY.md`, INDEX)
  await w.run()
  w.server.approveAll()
  await w.run()
  return { ...w, id, text }
}

describe('a pull, a push and a conflict', () => {
  test('a change on the server is written to the file, and the keys the brain does not own are as they were', async () => {
    const w = await atRest()
    await w.server.edit(w.id, rec({ description: 'Use tabs, now with a reason', body: 'one\ntwo\nthree\nfour\nfive\nsix' }))
    const sum = await w.run()
    expect(sum.counts.written).toBe(1)
    expect(w.host.text(`${ROOT}/tabs.md`)).toBe(claudeFile('Tabs', 'Use tabs, now with a reason', 'one\ntwo\nthree\nfour\nfive\nsix'))
    expect(w.host.text(`${ROOT}/tabs.md`)).toContain('originSessionId: s-1')
    expect(w.host.text(`${ROOT}/MEMORY.md`)).toContain('- [Tabs](tabs.md) — Use tabs, now with a reason\n')
    expect(w.host.text(`${ROOT}/MEMORY.md`)).toContain('- [Mine](mine.md) — my own memory\n- [Elsewhere](https://example.com/x) — not a file\n')
  })

  test('an edit of the file is pushed with the base it was made from, the extra frontmatter is not sent, and a CRLF file is the same text', async () => {
    const w = await atRest()
    w.host.put(`${ROOT}/tabs.md`, claudeFile('Tabs', 'Use tabs in this repo', 'one\ntwo\nthree\nfour\nfive\nsix').replace(/\n/g, '\r\n'))
    const sum = await w.run()
    expect(sum.counts.pushed).toBe(1)
    expect(w.server.current(w.id).body).toBe('one\ntwo\nthree\nfour\nfive\nsix')
    const push = w.server.routes('/push').at(-1)!.body as { record: Record<string, unknown> }
    expect(JSON.stringify(push)).not.toContain('originSessionId')
    expect(w.host.text(`${ROOT}/tabs.md`)).toContain('\r\n')
  })

  test('a file only its line ends or trailing newline changed is no change', async () => {
    const w = await atRest()
    w.host.put(`${ROOT}/tabs.md`, claudeFile('Tabs', 'Use tabs in this repo', 'one\ntwo\nthree\nfour\nfive').replace(/\n/g, '\r\n') + '\r\n\r\n')
    const pushes = w.server.routes('/push').length
    const sum = await w.run()
    expect(Object.values(sum.counts).reduce((a, b) => a + b, 0)).toBe(0)
    expect(w.server.routes('/push').length).toBe(pushes)
  })

  test('edits of different lines on both sides merge, and the merged text is in the file', async () => {
    const w = await atRest()
    w.host.put(`${ROOT}/tabs.md`, claudeFile('Tabs', 'Use tabs in this repo', 'ONE\ntwo\nthree\nfour\nfive'))
    await w.server.edit(w.id, rec({ body: 'one\ntwo\nthree\nfour\nFIVE' }))
    const sum = await w.run()
    expect(sum.counts.merged).toBe(1)
    expect(w.host.text(`${ROOT}/tabs.md`)).toContain('ONE\ntwo\nthree\nfour\nFIVE')
    expect(w.server.current(w.id).body).toBe('ONE\ntwo\nthree\nfour\nFIVE')
  })

  test('edits of the same line on both sides are a conflict: kept for the person, and the file is not touched', async () => {
    const w = await atRest()
    const local = claudeFile('Tabs', 'Use tabs in this repo', 'one\ntwo\nLOCAL\nfour\nfive')
    w.host.put(`${ROOT}/tabs.md`, local)
    await w.server.edit(w.id, rec({ body: 'one\ntwo\nREMOTE\nfour\nfive' }))
    const sum = await w.run()
    expect(sum.counts.conflicts).toBe(1)
    expect(sum.conflicts[0]).toMatchObject({ memoryId: w.id, made: true })
    expect(w.host.text(`${ROOT}/tabs.md`)).toBe(local)
    expect(w.server.current(w.id).body).toBe('one\ntwo\nREMOTE\nfour\nfive')
  })
})

describe('what is left alone, and what is refused', () => {
  test('a file the format cannot read is skipped and counted, never rewritten, and the rest still syncs', async () => {
    const w = await atRest()
    w.host.put(`${ROOT}/broken.md`, '---\nname: broken\nno end of frontmatter\n')
    w.host.put(`${ROOT}/plain.md`, 'just text, no frontmatter\n')
    await w.server.edit(w.id, rec({ body: 'one\ntwo\nthree\nfour\nfive\nsix' }))
    const sum = await w.run()
    expect(sum.counts.written).toBe(1)
    expect(w.host.text(`${ROOT}/broken.md`)).toBe('---\nname: broken\nno end of frontmatter\n')
    expect(w.host.text(`${ROOT}/plain.md`)).toBe('just text, no frontmatter\n')
    expect(w.server.routes('/push').filter((c) => JSON.stringify(c.body).includes('broken'))).toEqual([])
  })

  test('a memory file that is a link is never written through, and a link out of the folder is refused', async () => {
    const w = await atRest()
    w.host.put('/home/me/elsewhere/target.md', claudeFile('Tabs', 'Use tabs in this repo', 'one\ntwo\nthree\nfour\nfive'))
    const original = w.host.text(`${ROOT}/tabs.md`)
    w.host.files.delete(`${ROOT}/tabs.md`)
    w.host.link(`${ROOT}/tabs.md`, '/home/me/elsewhere/target.md')
    await w.server.edit(w.id, rec({ body: 'one\ntwo\nthree\nfour\nfive\nsix' }))
    const sum = await w.run()
    expect(sum.skipped.map((s) => s.why)).toContain('link')
    expect(w.host.text('/home/me/elsewhere/target.md')).toBe(claudeFile('Tabs', 'Use tabs in this repo', 'one\ntwo\nthree\nfour\nfive'))
    expect(original).not.toBeNull()
  })

  test('a memory folder that is itself a link out is not written to', async () => {
    const w = setup()
    w.host.mkdirs('/home/me/outside')
    const host = w.host
    host.dirs.delete(ROOT)
    host.link(ROOT, '/home/me/outside')
    await w.server.add(rec({ name: 'Theirs' }))
    await w.run()
    w.server.approveAll()
    const sum = await w.run()
    expect(sum.counts.written).toBe(0)
    expect(host.names('/home/me/outside')).toEqual([])
  })
})

describe('resources', () => {
  test('a memory with resources is a main file and a folder of its own, one mirror entry, and an edit of a resource is pushed', async () => {
    const w = setup()
    await w.server.add(rec({ name: 'Deploy', description: 'How to deploy', body: 'See the notes.', resources: [{ id: 'x', name: 'checklist', description: 'The steps', content: 'step one\nstep two' }] }))
    await w.run()
    w.server.approveAll()
    const sum = await w.run()
    expect(sum.counts.written).toBe(1)
    expect(w.host.text(`${ROOT}/deploy.md`)).toBe('---\nname: Deploy\ndescription: How to deploy\ntype: feedback\n---\n\nSee the notes.\n')
    expect(w.host.text(`${ROOT}/deploy.resources/checklist.md`)).toBe('---\nname: checklist\ndescription: The steps\n---\n\nstep one\nstep two\n')
    expect(w.host.names(ROOT)).toEqual(['MEMORY.md', 'deploy.md', 'deploy.resources'])
    expect(w.host.text(`${ROOT}/MEMORY.md`)).toBe('- [Deploy](deploy.md) — How to deploy\n')
    w.host.put(`${ROOT}/deploy.resources/checklist.md`, '---\nname: checklist\ndescription: The steps\n---\n\nstep one\nstep two\nstep three\n')
    const again = await w.run()
    expect(again.counts.pushed).toBe(1)
    const id = [...w.server.mems.keys()][0]!
    expect(w.server.current(id).resources.map((r) => r.content)).toEqual(['step one\nstep two\nstep three'])
    expect(JSON.parse(w.host.text(`${PODIUM}/sync-claudecode.json`)!).folders).toBeDefined()
  })
})

// A secret never leaves the machine (SPEC 13.5): every request body the reporter makes in a sync is recorded by the fake server, and none of them may hold the text of a secret. The `refused` count of a secret is the
// reporter's own, kept before any request.
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`
const LIVE = `sk-live-${'a1B2c3D4e5F6g7H8i9J0k1L2'}`
const wire = (w: { server: FakeServer }): string => JSON.stringify(w.server.calls)

describe('a secret is never in a request', () => {
  test('a first sync (the dry run), the one after the approval and a later edit send no secret, in a body, a name, a resource or a conflict', async () => {
    const w = setup()
    w.host.put(`${ROOT}/key.md`, claudeFile('Key', 'a key', `the key is ${LIVE}`))
    w.host.put(`${ROOT}/res.md`, claudeFile('Res', 'has a resource', 'clean text'))
    w.host.put(`${ROOT}/res.resources/note.md`, `---\nname: note\ndescription: a note\n---\n\ntoken ${KEY}\n`)
    w.host.put(`${ROOT}/fine.md`, claudeFile('Fine', 'no secret here', 'clean text'))
    const first = await w.run()
    expect(first.secrets.map((s) => s.file).sort()).toEqual(['key.md', 'res.md'])
    expect(wire(w)).not.toContain(LIVE)
    expect(wire(w)).not.toContain(KEY)
    expect(JSON.stringify(first)).not.toContain(LIVE)
    w.server.approveAll()
    const second = await w.run()
    expect(second.counts.imported).toBe(1)
    expect(second.counts.refused, 'Podium refused nothing: a file held back here for a secret is no refusal by Podium').toBe(0)
    expect(syncReport(second)).not.toContain('refused by Podium')
    expect(syncReport(second)).toContain('Held back here and not uploaded, because it looks like a secret')
    expect(w.server.routes('/push').length).toBe(1)
    expect(wire(w)).not.toContain(LIVE)
    expect(wire(w)).not.toContain(KEY)
    // A later edit of a synced file that adds a secret is not pushed.
    w.host.put(`${ROOT}/fine.md`, claudeFile('Fine', 'no secret here', `clean text\n${LIVE}`))
    const later = await w.run()
    expect(later.secrets.map((s) => s.file)).toContain('fine.md')
    expect(wire(w)).not.toContain(LIVE)
  })

  test('a merged result that holds a secret of the server\'s side is not pushed, and a conflict side with a secret is not stored', async () => {
    const w = await atRest()
    w.host.put(`${ROOT}/tabs.md`, claudeFile('Tabs', 'Use tabs in this repo', 'ONE\ntwo\nthree\nfour\nfive'))
    await w.server.edit(w.id, rec({ body: `one\ntwo\nthree\nfour\nfive\n${LIVE}` }))
    const pushes = w.server.routes('/push').length
    const sum = await w.run()
    expect(sum.secrets.map((s) => s.file)).toEqual(['tabs.md'])
    expect(w.server.routes('/push').length).toBe(pushes)
    expect(wire(w)).not.toContain(LIVE)
    // A conflict whose local side holds a secret stores nothing.
    const v = await atRest()
    v.host.put(`${ROOT}/tabs.md`, claudeFile('Tabs', 'Use tabs in this repo', `one\ntwo\n${LIVE}\nfour\nfive`))
    await v.server.edit(v.id, rec({ body: 'one\ntwo\nREMOTE\nfour\nfive' }))
    await v.run()
    expect(v.server.routes('/conflicts')).toEqual([])
    expect(wire(v)).not.toContain(LIVE)
  })

  test('a secret in a memory\'s name is not sent with the plan either', async () => {
    const w = setup()
    w.host.put(`${ROOT}/odd.md`, claudeFile(LIVE, 'a name that is a key', 'clean text'))
    await w.run()
    w.server.approveAll()
    await w.run()
    expect(wire(w)).not.toContain(LIVE)
  })
})

describe('a dry run writes nothing', () => {
  test('a first sync changes no byte of the memory folder, with no index in it, a folder of files with no entry and a memory on the server', async () => {
    const w = setup()
    w.host.put(`${ROOT}/mine.md`, claudeFile('Mine', 'my own memory', 'my text'))
    w.host.put(`${ROOT}/res.md`, claudeFile('Res', 'has a resource', 'clean text'))
    w.host.put(`${ROOT}/res.resources/note.md`, '---\nname: note\ndescription: a note\n---\n\ntext\n')
    await w.server.add(rec({ name: 'Theirs' }))
    const before = new Map(w.host.files)
    const inRoot = () => [...w.host.dirs].filter((d) => d.startsWith(ROOT)).sort()
    const dirs = inRoot()
    const sum = await w.run()
    expect(sum.awaiting?.files).toBe(3)
    expect(new Map([...w.host.files].filter(([p]) => p.startsWith(ROOT)))).toEqual(new Map([...before].filter(([p]) => p.startsWith(ROOT))))
    expect(w.host.names(ROOT)).not.toContain('MEMORY.md')
    expect(inRoot()).toEqual(dirs)
  })

  test('an imported file adds no line to the index, and no index is made for it: only a file the reporter writes is in it', async () => {
    const w = setup()
    w.host.put(`${ROOT}/mine.md`, claudeFile('Mine', 'my own memory', 'my text'))
    await w.run()
    w.server.approveAll()
    const sum = await w.run()
    expect(sum.counts.imported).toBe(1)
    expect(w.host.names(ROOT)).not.toContain('MEMORY.md')
  })
})
