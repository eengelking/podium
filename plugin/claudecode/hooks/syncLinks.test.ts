import { describe, test, expect } from 'claude-code/testing'
import type { SyncFolderState } from '../../core/brainSyncEngineTypes.ts'
import { claudeCodeMemoryFormat } from './memoryFormat.ts'
import { LINKS_PER_SAVE, linkEdits, namesOf, resolveName, type LinkSource } from './syncLinks.ts'

// `[[name]]` links of a sync turned into related edges (#1409, SPEC 13.5): a name is a memory of the folder's mirror only when exactly one has it, and never the memory that holds the link.

const ROOT = '/m'
const file = (name: string) => `---\nname: ${name}\ndescription: d\ntype: feedback\n---\n\nbody\n`

function source(files: Record<string, string | null>, entries: { memoryId: string; fileName: string; baseVersion?: string }[]): LinkSource {
  const state: SyncFolderState = {
    folderId: 'f1', path: ROOT, includeGlobal: false, lastChange: null, pending: null, released: [],
    entries: entries.map((e) => ({ memoryId: e.memoryId, baseVersion: e.baseVersion ?? `v-${e.memoryId}`, fileName: e.fileName, hash: 'h', resources: [], syncedAt: 1 })),
  }
  return { folderId: 'f1', root: ROOT, format: claudeCodeMemoryFormat, fs: { read: async (p) => files[p.slice(ROOT.length + 1)] ?? null }, state: { read: async () => state } }
}

describe('the names of a folder', () => {
  test('are the normalized names of the files that can be read, and a file that cannot is nobody\'s', async () => {
    const src = source({ 'a.md': file('Alpha Beta'), 'b.md': file('alpha-beta'), 'c.md': 'no frontmatter at all', 'd.md': null }, [])
    const index = await namesOf(src, [{ memoryId: 'm1', fileName: 'a.md' }, { memoryId: 'm2', fileName: 'b.md' }, { memoryId: 'm3', fileName: 'c.md' }, { memoryId: 'm4', fileName: 'd.md' }])
    expect([...index]).toEqual([['alpha-beta', ['m1', 'm2']]])
  })

  test('a name is one memory, not the one that holds the link, and not two', () => {
    const index = new Map([['a', ['m1']], ['twin', ['m2', 'm3']]])
    expect(resolveName(index, 'm9', 'A')).toBe('m1')
    expect(resolveName(index, 'm1', 'a'), 'never itself').toBeNull()
    expect(resolveName(index, 'm9', 'Twin')).toBeNull()
    expect(resolveName(index, 'm9', 'Nobody')).toBeNull()
  })
})

describe('the edits of a sync', () => {
  const entries = [{ memoryId: 'm1', fileName: 'a.md' }, { memoryId: 'm2', fileName: 'b.md' }]
  const files = { 'a.md': file('Alpha'), 'b.md': file('Beta') }

  test('are the memories each name resolves to, once each, at the version the state holds', async () => {
    const edits = await linkEdits(source(files, entries), [{ memoryId: 'm1', names: ['Beta', 'beta', 'Nowhere', 'Alpha'] }, { memoryId: 'm2', names: ['Nowhere'] }])
    expect(edits).toEqual([{ memoryId: 'm1', version: 'v-m1', to: ['m2'] }])
  })

  test('a memory the state does not hold, and no links at all, make none', async () => {
    expect(await linkEdits(source(files, entries), [{ memoryId: 'm7', names: ['Beta'] }])).toEqual([])
    expect(await linkEdits(source(files, entries), [])).toEqual([])
  })

  test('are at most the server\'s own cap for one save', async () => {
    const many = Array.from({ length: LINKS_PER_SAVE + 4 }, (_, i) => ({ memoryId: `t${i}`, fileName: `t${i}.md` }))
    const named = Object.fromEntries(many.map((e, i) => [e.fileName, file(`Target ${i}`)]))
    const edits = await linkEdits(source({ ...files, ...named }, [...entries, ...many]), [{ memoryId: 'm1', names: many.map((_, i) => `Target ${i}`) }])
    expect(edits[0]!.to).toHaveLength(LINKS_PER_SAVE)
  })
})
