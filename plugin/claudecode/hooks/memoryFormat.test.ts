import { describe, test, expect } from 'claude-code/testing'
import { syncCleanRecord, syncRecordHash, type SyncRecord } from '../../core/brainSync.ts'
import type { SyncMain } from '../../core/brainSyncEngineTypes.ts'
import { claudeCodeMemoryFormat as fmt, INDEX_MAX_BYTES, INDEX_MAX_LINES } from './memoryFormat.ts'
import { parseFrontmatter, renderFrontmatter, yamlScalar } from './memoryFrontmatter.ts'

// Claude Code's memory format (#1409, SPEC 13.5 "The format of a local file"): a file is read into the brain's record and written back with only what the brain owns changed, a file it cannot read is `ok: false`, a
// resource is a file in a folder beside its memory, and the index is edited on its managed lines only. Every fixture is made up for the test.

const main = (over: Partial<SyncMain> = {}): SyncMain => ({ type: 'feedback', name: 'tabs', description: 'Use tabs in this repo', body: 'Use tabs.\n\nWhy: the linter.', tags: [], ...over })
const parsed = (text: string) => {
  const p = fmt.parse('tabs.md', text)
  if (!p.ok) throw new Error('not readable')
  return p
}
const hashOf = async (m: SyncMain): Promise<string> => syncRecordHash(syncCleanRecord({ ...m, resources: [] } as SyncRecord))

const FILE = '---\nname: tabs\ndescription: Use tabs in this repo\ntype: feedback\n---\n\nUse tabs.\n\nWhy: the linter.\n'
const NESTED = '---\nname: tabs\ndescription: "Use tabs: always"\nmetadata:\n  node_type: memory\n  type: feedback\n  originSessionId: abc-123\n  modified: 2026-11-04T03:41:08.643Z\n---\n\nUse tabs.\n\nWhy: the linter.\n'

describe('reading a file', () => {
  test('a file with a top-level type is read into the record', () => {
    const p = parsed(FILE)
    expect(p.main).toEqual(main())
  })

  test('a type under metadata is found, and the quoted description is read', () => {
    const p = parsed(NESTED)
    expect(p.main).toEqual(main({ description: 'Use tabs: always' }))
  })

  test('tags are read from a flow list and from a block list', () => {
    expect(parsed('---\nname: a\ndescription: d\ntype: user\ntags: [one, "two words"]\n---\nbody\n').main.tags).toEqual(['one', 'two words'])
    expect(parsed('---\nname: a\ndescription: d\ntype: user\ntags:\n  - one\n  - two\n---\nbody\n').main.tags).toEqual(['one', 'two'])
    expect(parsed('---\nname: a\ndescription: d\ntype: user\ntags: []\n---\nbody\n').main.tags).toEqual([])
  })

  test('quoted, folded and block descriptions are read', () => {
    expect(parsed("---\nname: a\ndescription: 'it''s fine'\ntype: user\n---\n").main.description).toBe("it's fine")
    expect(parsed('---\nname: a\ndescription: "a \\"quoted\\" word"\ntype: user\n---\n').main.description).toBe('a "quoted" word')
    expect(parsed('---\nname: a\ndescription: one\n  two\ntype: user\n---\n').main.description).toBe('one two')
    expect(parsed('---\nname: a\ndescription: >-\n  one\n  two\n\n  three\ntype: user\n---\n').main.description).toBe('one two\nthree')
    expect(parsed('---\nname: a\ndescription: |\n  one\n  two\ntype: user\n---\n').main.description).toBe('one\ntwo')
    expect(parsed('---\nname: a\ndescription: plain # a comment\ntype: user\n---\n').main.description).toBe('plain')
  })

  test('a missing description is empty and a CRLF file reads like an LF one', () => {
    expect(parsed('---\nname: a\ntype: user\n---\n').main.description).toBe('')
    expect(parsed(FILE.replace(/\n/g, '\r\n')).main).toEqual(main())
  })

  test('a body is the text after the frontmatter with its line ends and trailing newline normalized', () => {
    expect(parsed(FILE.replace(/\n/g, '\r\n') + '\r\n\r\n').main.body).toBe('Use tabs.\n\nWhy: the linter.')
    expect(parsed('---\nname: a\ntype: user\n---\nno blank line\n').main.body).toBe('no blank line')
    expect(parsed('﻿---\nname: a\ntype: user\n---\n\nbom\n').main.body).toBe('bom')
  })

  test('a file the format cannot read is not ok: no frontmatter, no closing line, no name, no type, a type of another kind, a repeated key or a shape it does not know', () => {
    const bad = [
      'just text\n',
      '',
      '---\nname: a\ntype: user\nno close\n',
      '---\ndescription: d\ntype: user\n---\n',
      '---\nname: a\ndescription: d\n---\n',
      '---\nname: a\ntype: note\n---\n',
      '---\nname: a\nname: b\ntype: user\n---\n',
      '---\nname: [a, b]\ntype: user\n---\n',
      '---\nname: a\ndescription: "not closed\ntype: user\n---\n',
      '---\nname: a\ndescription: "bad \\q escape"\ntype: user\n---\n',
      '---\nname: a\ntype: user\ntags: {x: 1}\n---\n',
      '---\nname: a\ntype: user\ntags: [a, [b]]\n---\n',
      '---\nname: a\ntype: user\ntags:\n  - [x]\n---\n',
      '---\nname: a\ndescription: |x\n  y\ntype: user\n---\n',
      '---\nname: a\ntype: user\nmetadata:\n  type: [x]\n---\n',
    ]
    for (const t of bad) expect(fmt.parse('a.md', t).ok, JSON.stringify(t)).toBe(false)
  })
})

describe('writing a file', () => {
  test('a file nothing owned changed in is written back to the same bytes, whatever else it holds', () => {
    for (const text of [FILE, NESTED, FILE.replace(/\n/g, '\r\n'), `${FILE}trailing\r\n`, '---\nname: a\ntype: user\n# a comment\nfoo: [1, 2]\nbar:\n  - x\n---\nbody with no end line', '﻿---\nname: a\ntype: user\n---\n']) {
      const p = parsed(text)
      expect(fmt.render(p.main, p.keep)).toBe(text)
    }
  })

  test('keys the brain does not own survive a change of the body, the name or the description', () => {
    const p = parsed(NESTED)
    const out = fmt.render({ ...p.main, name: 'spaces', description: 'Use spaces', body: 'Spaces.' }, p.keep)
    expect(out).toBe('---\nname: spaces\ndescription: Use spaces\nmetadata:\n  node_type: memory\n  type: feedback\n  originSessionId: abc-123\n  modified: 2026-11-04T03:41:08.643Z\n---\n\nSpaces.\n')
    const back = parsed(out)
    expect(back.main).toEqual({ ...p.main, name: 'spaces', description: 'Use spaces', body: 'Spaces.' })
  })

  test('a changed type is written where the file has it, top level or nested', () => {
    expect(fmt.render(main({ type: 'user' }), parsed(FILE).keep)).toBe(FILE.replace('type: feedback', 'type: user'))
    expect(fmt.render(main({ type: 'project', description: 'Use tabs: always' }), parsed(NESTED).keep)).toBe(NESTED.replace('type: feedback', 'type: project'))
  })

  test('a changed body keeps the line end of the file, and a file with no blank line gets one', () => {
    const crlf = parsed(FILE.replace(/\n/g, '\r\n'))
    expect(fmt.render(main({ body: 'one\ntwo' }), crlf.keep)).toBe('---\r\nname: tabs\r\ndescription: Use tabs in this repo\r\ntype: feedback\r\n---\r\n\r\none\r\ntwo\r\n')
    expect(fmt.render(main({ body: 'new' }), parsed('---\nname: tabs\ndescription: Use tabs in this repo\ntype: feedback\n---\nold\n').keep)).toBe(FILE.replace('Use tabs.\n\nWhy: the linter.', 'new'))
    expect(fmt.render(main({ body: '' }), parsed(FILE).keep)).toBe('---\nname: tabs\ndescription: Use tabs in this repo\ntype: feedback\n---\n')
    expect(fmt.render(main({ body: 'x', description: '' }), parsed('---\nname: tabs\ntype: feedback\n---').keep)).toBe('---\nname: tabs\ntype: feedback\n---\n\nx\n')
  })

  test('tags are added, changed and removed, and their order or case alone is no change', () => {
    const tagged = '---\nname: a\ndescription: d\ntype: user\ntags: [b, a]\n---\n\nx\n'
    const p = parsed(tagged)
    expect(fmt.render({ ...p.main, tags: ['a', 'B'] }, p.keep)).toBe(tagged)
    expect(fmt.render({ ...p.main, tags: ['a', 'c'] }, p.keep)).toBe(tagged.replace('[b, a]', '[a, c]'))
    expect(fmt.render({ ...p.main, tags: [] }, p.keep)).toBe('---\nname: a\ndescription: d\ntype: user\n---\n\nx\n')
    const plain = parsed('---\nname: a\ndescription: d\ntype: user\n---\n\nx\n')
    expect(fmt.render({ ...plain.main, tags: ['one'] }, plain.keep)).toBe('---\nname: a\ndescription: d\ntype: user\ntags: [one]\n---\n\nx\n')
    const block = parsed('---\nname: a\ndescription: d\ntype: user\ntags:\n  - x\n  - y\nother: 1\n---\n')
    expect(fmt.render({ ...block.main, tags: ['z'] }, block.keep)).toBe('---\nname: a\ndescription: d\ntype: user\ntags: [z]\nother: 1\n---\n')
  })

  test('a description is added when the file had none, and removed when it is empty', () => {
    const none = parsed('---\nname: a\ntype: user\n---\n')
    expect(fmt.render({ ...none.main, description: 'now' }, none.keep)).toBe('---\nname: a\ntype: user\ndescription: now\n---\n')
    const had = parsed('---\nname: a\ndescription: gone soon\ntype: user\nfoo: 1\n---\n')
    expect(fmt.render({ ...had.main, description: '' }, had.keep)).toBe('---\nname: a\ntype: user\nfoo: 1\n---\n')
  })

  test('a multi-line description of the file is left as it is when the brain holds its one-line form', () => {
    const text = '---\nname: a\ndescription: >-\n  one\n  two\ntype: user\n---\n'
    const p = parsed(text)
    expect(fmt.render({ ...p.main, description: 'one two' }, p.keep)).toBe(text)
    expect(fmt.render({ ...p.main, description: 'other' }, p.keep)).toBe('---\nname: a\ndescription: other\ntype: user\n---\n')
  })

  test('a new file has name, description and type at the top level, and tags only when there are some', () => {
    expect(fmt.render(main(), null)).toBe(FILE)
    expect(fmt.render(main({ tags: ['x', 'y z', 'a, b'], description: 'Why: because', body: '' }), null)).toBe('---\nname: tabs\ndescription: "Why: because"\ntype: feedback\ntags: [x, y z, "a, b"]\n---\n')
    expect(parsed(fmt.render(main({ tags: ['x', 'y z', 'a, b'], description: 'Why: because' }), null)).main).toEqual(main({ tags: ['x', 'y z', 'a, b'], description: 'Why: because' }))
  })

  test('what is written reads back as the same record, and the hash is the same', async () => {
    const m = main({ name: 'Weird: "name" # here', description: "it's: 100%", body: '---\nnot frontmatter\n\n\nafter blanks', tags: ['a'] })
    const back = parsed(fmt.render(m, null)).main
    expect(back).toEqual(m)
    expect(await hashOf(back)).toBe(await hashOf(m))
    const lead = main({ body: '\nstarts with a blank line' })
    expect(parsed(fmt.render(lead, null)).main.body).toBe(lead.body)
  })

  test('scalars that could be read as something else are quoted', () => {
    expect([yamlScalar('plain words'), yamlScalar('true'), yamlScalar('a: b'), yamlScalar('a #b'), yamlScalar(''), yamlScalar('3'), yamlScalar('ends '), yamlScalar('tabs-and_more')]).toEqual(['plain words', '"true"', '"a: b"', '"a #b"', '""', '"3"', '"ends "', 'tabs-and_more'])
  })

  test('the frontmatter functions are the same as the format', () => {
    const f = parseFrontmatter(FILE)!
    expect(renderFrontmatter({ name: f.name, description: f.description, type: f.type, tags: f.tags, body: f.body }, f.keep)).toBe(FILE)
  })
})

describe('files, names and links', () => {
  test('a managed file is a top-level Markdown file with a safe name, and not the index', () => {
    const yes = ['tabs.md', 'feedback_rm-literal-paths.md', 'a.b.md', '1.md']
    const no = ['MEMORY.md', 'notes.txt', '.hidden.md', '-dash.md', 'two words.md', 'sub/file.md', 'tabs.resources', '.tabs.md.x1.sync-tmp', 'md', '.md']
    for (const n of yes) expect(fmt.isManaged(n), n).toBe(true)
    for (const n of no) expect(fmt.isManaged(n), n).toBe(false)
  })

  test('a new file is named from the normalized name, in a-z, 0-9 and hyphens', () => {
    expect(fmt.fileNameFor('use-tabs')).toBe('use-tabs.md')
    expect(fmt.resources.fileNameFor('a-note')).toBe('a-note.md')
  })

  test('links name the memories a body points to, each once, and are never rewritten', () => {
    expect(fmt.links.extract('See [[Use tabs]] and [[Use tabs]], [[other|an alias]], [ [x] ] and [[ ]] and a [[broken')).toEqual(['Use tabs', 'other'])
    expect(fmt.links.extract('no links')).toEqual([])
    expect(fmt.links.rewrite).toBeUndefined()
  })
})

describe('resources', () => {
  test('the folder of a memory is beside its file and named after it', () => {
    expect(fmt.resources.dir('tabs.md')).toBe('tabs.resources')
    expect(fmt.resources.dir('use-tabs.md')).toBe('use-tabs.resources')
  })

  test('a resource file has a name, a description and its content as the body, and reads back the same', () => {
    const part = { name: 'the-rule', description: 'Why: the rule', content: 'Line one.\n\nLine two.' }
    const text = fmt.resources.render(part)
    expect(text).toBe('---\nname: the-rule\ndescription: "Why: the rule"\n---\n\nLine one.\n\nLine two.\n')
    expect(fmt.resources.parse('tabs.resources/the-rule.md', text)).toEqual(part)
  })

  test('a resource file with no frontmatter is read with its file name as its name', () => {
    expect(fmt.resources.parse('tabs.resources/loose-notes.md', 'Some notes.\r\n\r\n')).toEqual({ name: 'loose-notes', description: '', content: 'Some notes.' })
  })

  test('a resource file with a broken frontmatter cannot be read', () => {
    expect(fmt.resources.parse('tabs.resources/x.md', '---\nname: x\n')).toBeNull()
    expect(fmt.resources.parse('tabs.resources/x.md', '---\ndescription: no name\n---\nbody')).toBeNull()
  })
})

describe('the index', () => {
  const index = fmt.index!
  const line = (file: string, name: string, hook: string) => `- [${name}](${file}) — ${hook}`

  test('it is MEMORY.md', () => {
    expect(index.fileName).toBe('MEMORY.md')
  })

  test('a new memory adds one line at the end and leaves every other line as it is, byte for byte', () => {
    const text = '# My notes\r\n\r\n- [Mine](mine.md) — kept\r\nfree text   \r\n- [Other](other.md) — also kept'
    const out = index.apply(text, [{ kind: 'set', fileName: 'tabs.md', main: main() }])!
    expect(out).toBe(`${text}\r\n${line('tabs.md', 'tabs', 'Use tabs in this repo')}\r\n`)
  })

  test('a changed memory updates its own line in place, keeping its line end, and a line that is already right is not touched', () => {
    const text = `# Index\n${line('tabs.md', 'old', 'old hook')}\n- [Next](next.md) — hook\n`
    expect(index.apply(text, [{ kind: 'set', fileName: 'tabs.md', main: main({ name: 'Tabs & spaces' }) }])).toBe(`# Index\n${line('tabs.md', 'Tabs & spaces', 'Use tabs in this repo')}\n- [Next](next.md) — hook\n`)
    expect(index.apply(`${line('tabs.md', 'tabs', 'Use tabs in this repo')}\r\n`, [{ kind: 'set', fileName: 'tabs.md', main: main() }])).toBe(`${line('tabs.md', 'tabs', 'Use tabs in this repo')}\r\n`)
  })

  test('a removed memory drops its line, and another memory whose name is a prefix is left', () => {
    const text = `${line('tabs.md', 'tabs', 'x')}\n${line('tabs-2.md', 'tabs 2', 'y')}\n* [Bullet](tabs.md)\nplain text about tabs.md\n`
    expect(index.apply(text, [{ kind: 'remove', fileName: 'tabs.md' }])).toBe(`${line('tabs-2.md', 'tabs 2', 'y')}\nplain text about tabs.md\n`)
  })

  test('a line the reporter does not manage is never changed, even one that looks like a memory line', () => {
    const text = '- [Web](https://example.com/page.md) — a link\n- [Sub](sub/tabs.md) — a subfolder\n'
    expect(index.apply(text, [{ kind: 'set', fileName: 'tabs.md', main: main() }, { kind: 'remove', fileName: 'other.md' }])).toBe(`${text}${line('tabs.md', 'tabs', 'Use tabs in this repo')}\n`)
  })

  test('no index and nothing to add is no index, and no index with a memory makes one', () => {
    expect(index.apply(null, [{ kind: 'remove', fileName: 'tabs.md' }])).toBeNull()
    expect(index.apply(null, [{ kind: 'set', fileName: 'tabs.md', main: main() }])).toBe(`${line('tabs.md', 'tabs', 'Use tabs in this repo')}\n`)
  })

  test('a title with brackets is escaped, a long hook is cut and an empty one is left out', () => {
    expect(index.apply(null, [{ kind: 'set', fileName: 'a.md', main: main({ name: 'a [b] c', description: '' }) }])).toBe('- [a \\[b\\] c](a.md)\n')
    const out = index.apply(null, [{ kind: 'set', fileName: 'a.md', main: main({ description: 'x'.repeat(300) }) }])!
    expect(out).toBe(`- [tabs](a.md) — ${'x'.repeat(119)}…\n`)
    expect(index.apply(out, [{ kind: 'set', fileName: 'a.md', main: main({ description: 'x'.repeat(300) }) }])).toBe(out)
  })

  test('a new line is not added past the 200 lines or the 25 KB of the harness, and an update or a removal still is', () => {
    const full = Array.from({ length: INDEX_MAX_LINES }, (_, i) => `- [m${i}](m${i}.md) — h`).join('\n') + '\n'
    expect(index.apply(full, [{ kind: 'set', fileName: 'new.md', main: main() }])).toBe(full)
    expect(index.apply(full, [{ kind: 'set', fileName: 'm3.md', main: main({ name: 'renamed' }) }])).toContain('[renamed](m3.md)')
    expect(index.apply(full, [{ kind: 'remove', fileName: 'm3.md' }])!.split('\n').length).toBe(INDEX_MAX_LINES)
    const big = `${'x'.repeat(INDEX_MAX_BYTES - 10)}\n`
    expect(index.apply(big, [{ kind: 'set', fileName: 'new.md', main: main() }])).toBe(big)
    const nearly = `${'x'.repeat(INDEX_MAX_BYTES - 200)}`
    expect(index.apply(nearly, [{ kind: 'set', fileName: 'new.md', main: main() }])).toBe(`${nearly}\n${line('new.md', 'tabs', 'Use tabs in this repo')}\n`)
  })

  test('several changes apply in order, and a duplicate line for one file collapses into one', () => {
    const text = `${line('a.md', 'a', 'x')}\n${line('b.md', 'b', 'y')}\n${line('a.md', 'a again', 'z')}\n`
    const out = index.apply(text, [{ kind: 'set', fileName: 'a.md', main: main({ name: 'a' }) }, { kind: 'remove', fileName: 'b.md' }, { kind: 'set', fileName: 'c.md', main: main({ name: 'c' }) }])
    expect(out).toBe(`${line('a.md', 'a', 'Use tabs in this repo')}\n${line('c.md', 'c', 'Use tabs in this repo')}\n`)
  })
})
