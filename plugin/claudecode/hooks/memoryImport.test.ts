import { describe, test, expect } from 'claude-code/testing'
import { importListing } from './memoryImport.ts'
import { PODIUM, ROOT, SESSION, world } from './syncSessionWorld.ts'
import { hostSyncFs } from './syncHost.ts'
import { hostSyncState } from './syncState.ts'
import type { SyncPlace } from './syncSession.ts'

// The one-time listing of Claude Code's memory files for memory mode (#1411, SPEC 13.12): the person asked, the reporter reads the session's folder and uploads the list, writes and changes nothing, and tells the person.

const file = (name: string, body: string, type = 'feedback') => `---\nname: ${name}\ndescription: about ${name}\ntype: ${type}\n---\n${body}\n`
/** A key of the shape the secret patterns catch, put together here so that no file holds one. */
const KEY = `AKIA${'Q3EGWXLZ7P2NRTVB'}`

function host(w: ReturnType<typeof world>, over: { place?: SyncPlace | null; sessionId?: string | null } = {}) {
  const place: SyncPlace = { root: ROOT, label: 'The app memory folder', fs: hostSyncFs(w.files.io(), () => 'r1'), state: hostSyncState({ io: w.files.io(), dir: PODIUM, harness: 'claudecode', now: () => w.clock.now, random: () => 0.5, sleep: async () => {} }) }
  return {
    sessionId: () => (over.sessionId === undefined ? SESSION : over.sessionId),
    place: async () => (over.place === undefined ? place : over.place),
    call: (method: 'GET' | 'POST', path: string, body: unknown, waitMs: number) => w.host.call(method, path, body, waitMs),
    notify: (text: string) => void w.notices.push(text),
  }
}

describe('listing the memory files for an import', () => {
  test('uploads each file as an import list with its record, names a file with a secret and sends none of its text, and writes nothing', async () => {
    const w = world()
    w.files.put(`${ROOT}/tabs.md`, file('Prefer tabs', 'Use tabs.'))
    w.files.put(`${ROOT}/leak.md`, file('Leak', `the key is ${KEY}`))
    w.files.put(`${ROOT}/MEMORY.md`, '# Memory\n- [Prefer tabs](tabs.md)\n')
    const before = [...w.files.files.entries()].map(([k, v]) => [k, v.text])
    await importListing(host(w))
    const up = w.brain.routes('/uploads')
    expect(up).toHaveLength(1)
    const body = up[0]!.body as { harness: string; kind: string; label: string; folderId: string; files: { name: string; scan?: string; content?: { name: string; body: string } }[] }
    expect(body).toMatchObject({ harness: 'claudecode', kind: 'import', label: 'The app memory folder' })
    expect(body.folderId).toMatch(/^f-/)
    expect(body.files.map((f) => f.name)).toEqual(['leak.md', 'tabs.md'])
    expect(body.files[0]).toEqual({ name: 'leak.md', scan: expect.stringContaining('') })
    expect(body.files[0]!.scan).not.toBe('')
    expect(JSON.stringify(body)).not.toContain(KEY)
    expect(body.files[1]!.content).toMatchObject({ name: 'Prefer tabs', body: 'Use tabs.' })
    expect(w.notices).toEqual(['Podium: listed 1 memory file from The app memory folder for you to approve in My memories > Import. Nothing was changed on this machine. 1 file holds a secret and stays here.'])
    // Nothing in the folder changed.
    expect([...w.files.files.entries()].filter(([k]) => k.startsWith(ROOT)).map(([k, v]) => [k, v.text])).toEqual(before.filter(([k]) => (k as string).startsWith(ROOT)))
  })

  test('says why nothing was listed: an empty folder, a missing one, too many files, a refusal and an unreachable server', async () => {
    const w = world()
    await importListing(host(w))
    expect(w.notices.at(-1)).toContain('holds no memory files')
    // The ask ends with an empty import list, which stores nothing: the next session does not list again.
    expect(w.brain.routes('/uploads').map((c) => (c.body as { kind: string; files: unknown[] }).files)).toEqual([[]])
    expect(w.brain.routes('/uploads')[0]!.body).toMatchObject({ harness: 'claudecode', kind: 'import', files: [] })
    const missing = world()
    missing.files.dirs.delete(ROOT)
    await importListing(host(missing))
    expect(missing.notices.at(-1)).toContain('holds no memory files')
    const refused = world()
    refused.files.put(`${ROOT}/tabs.md`, file('Prefer tabs', 'Use tabs.'))
    refused.brain.refuse.set('/uploads', { status: 403, code: 'brain-off' })
    await importListing(host(refused))
    expect(refused.notices.at(-1)).toContain('could not list The app memory folder for import (brain-off)')
    // A refusal that stays ends the ask too (the list and the empty list were both sent).
    expect(refused.brain.routes('/uploads').map((c) => (c.body as { files: unknown[] }).files.length)).toEqual([1, 0])
    const down = world()
    down.files.put(`${ROOT}/tabs.md`, file('Prefer tabs', 'Use tabs.'))
    down.host.call = async () => 'unreachable'
    await importListing({ ...host(down), call: async () => 'unreachable' })
    expect(down.notices.at(-1)).toContain('(unreachable)')
    // A server that was not reached keeps the ask for the next session: nothing was sent that ends it.
    expect(down.brain.routes('/uploads')).toEqual([])
    const many = world()
    for (let i = 0; i < 1001; i++) many.files.put(`${ROOT}/m${i}.md`, file(`M ${i}`, 'x'))
    await importListing(host(many))
    expect(many.notices.at(-1)).toContain('too many memory files')
    expect(many.brain.routes('/uploads').map((c) => (c.body as { files: unknown[] }).files.length)).toEqual([0])
  })

  test('does nothing for a session that is not there or a folder that cannot be worked out, and never throws', async () => {
    const w = world()
    await importListing(host(w, { sessionId: null }))
    await importListing(host(w, { place: null }))
    expect(w.notices).toEqual([])
    expect(w.brain.calls).toEqual([])
    await expect(importListing({ ...host(w), place: async () => Promise.reject(new Error('no')) })).resolves.toBeUndefined()
  })
})
