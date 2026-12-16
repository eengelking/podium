import { describe, test, expect } from 'claude-code/testing'
import { isBlockHeader, keyLine, listItem, parseFrontmatter, splitLines, stripComment, trimEndNewlines } from './memoryFrontmatter.ts'

// The line readers of a memory file's frontmatter (#1409). They replaced regular expressions that backtracked badly on a long line, so each one is checked against the expression it replaced on a set of lines, and against a
// long line that is built to make that expression slow. The long cases check the result, not the time. Every fixture is made up for the test.

const LINES = [
  '', ' ', 'a', 'a:', 'a: ', 'a:  b', 'a:\tb', 'a :b', 'a : b', 'a:b', 'a.b-c_d: x', '_k: 1', '9k: 1', '-k: 1', 'a b: 1', 'a:\u2028', 'a: x\u2028y', 'a: x\ry', 'a:  \n', 'type: feedback', 'type : feedback',
  '  - item', '- item', '-item', '-', '- ', '-  x  ', '\t-\tx', '- x\ny', '- [a, b]', '--- x',
  '| ', '>', '|+', '>-', '|2', '|+2', '>2-', '|  # c', '| #c\u2028d', '|x', '|\n', '|  \n  ', '> # a # b', '|-9 #', '||',
  'a #b', 'a  # b', 'a #', '#b', 'a# b', 'a b # c d # e', 'a \t# b', 'a\n# b', 'a #b\nc', 'a #b\n#c', ' #', 'a  #  ', 'x\u2028 #y', 'a #b\u2029',
]

// What each reader replaced.
const KEY = /^([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/
const BLOCK = /^[|>][+-]?[0-9]?\s*(#.*)?$/
const ITEM = /^[ \t]*-[ \t]+(.*)$/

describe('the line readers keep the language of the expressions they replaced', () => {
  test('keyLine reads a `key: value` line as the key expression did', () => {
    for (const l of LINES) {
      const m = KEY.exec(l)
      expect(keyLine(l), JSON.stringify(l)).toEqual(m ? { key: m[1], value: m[2] } : null)
    }
  })

  test('isBlockHeader accepts what the block header expression did', () => {
    for (const l of LINES) expect(isBlockHeader(l), JSON.stringify(l)).toBe(BLOCK.test(l))
  })

  test('listItem reads a `- item` line as the item expression did', () => {
    for (const l of LINES) {
      const m = ITEM.exec(l)
      expect(listItem(l), JSON.stringify(l)).toBe(m ? m[1]! : null)
    }
  })

  test('stripComment cuts a trailing comment as the comment expression did', () => {
    for (const l of LINES) expect(stripComment(l), JSON.stringify(l)).toBe(l.replace(/\s+#.*$/, ''))
  })

  test('trimEndNewlines cuts the line breaks at the end as the trailing expression did', () => {
    for (const l of [...LINES, 'a\n\n', '\n\n\n', 'a\n\nb\n', 'a\r\n', '\nb']) expect(trimEndNewlines(l), JSON.stringify(l)).toBe(l.replace(/\n+$/, ''))
  })

  test('splitLines cuts a text into its lines, each with its line end, as the match expression did', () => {
    for (const t of ['', '\n', 'a', 'a\n', 'a\nb', 'a\n\nb\n', '\n\na', 'a\r\nb\r\n', ...LINES]) expect(splitLines(t), JSON.stringify(t)).toEqual(t.match(/[^\n]*\n|[^\n]+/g) ?? [])
  })
})

describe('a long line built against the old expressions is read at once', () => {
  const N = 50_000

  test('a long run of line breaks, blanks, dashes and hashes gives the result the expressions gave', () => {
    expect(trimEndNewlines(`${'\n'.repeat(N)}x${'\n'.repeat(N)}`)).toBe(`${'\n'.repeat(N)}x`)
    expect(trimEndNewlines('\n'.repeat(N))).toBe('')
    expect(splitLines('\n'.repeat(N))).toHaveLength(N)
    expect(splitLines('a'.repeat(N))).toEqual(['a'.repeat(N)])
    expect(stripComment(`a${' '.repeat(N)}x${' '.repeat(N)}#c`)).toBe(`a${' '.repeat(N)}x`)
    expect(stripComment(`a${' '.repeat(N)}#${'\n'.repeat(2)}`)).toBe(`a${' '.repeat(N)}#${'\n'.repeat(2)}`)
    expect(stripComment(`${' #'.repeat(N)}`)).toBe('')
    expect(keyLine(`a${' '.repeat(N)}:`)).toEqual({ key: 'a', value: undefined })
    expect(keyLine(`a:${' '.repeat(N)}\u2028`)).toBeNull()
    expect(keyLine(`${'a'.repeat(N)}!`)).toBeNull()
    expect(keyLine(`k:${' '.repeat(N)}v`)).toEqual({ key: 'k', value: 'v' })
    expect(isBlockHeader(`|${' '.repeat(N)}x`)).toBe(false)
    expect(isBlockHeader(`|${' '.repeat(N)}# c`)).toBe(true)
    expect(listItem(`${' '.repeat(N)}-${' '.repeat(N)}\u2028`)).toBeNull()
    expect(listItem(`${' '.repeat(N)}-${' '.repeat(N)}x`)).toBe('x')
    expect(listItem(`${' '.repeat(N)}x`)).toBeNull()
  })

  test('a file with a long frontmatter line is read, or refused, and the same as before for a short one', () => {
    const f = parseFrontmatter(`---\nname: n\ndescription: ${'x '.repeat(N)}#${'c'.repeat(N)}\ntags:\n${'  - t\n'.repeat(1000)}---\n\nbody\n\n\n`)
    expect(f?.description).toBe('x '.repeat(N).trim())
    expect(f?.tags).toHaveLength(1000)
    expect(f?.body).toBe('body')
    expect(parseFrontmatter(`---\nname: n\nmetadata:\n  ${'type '.repeat(N)}: x\n---\n`)?.type).toBeNull()
  })
})
