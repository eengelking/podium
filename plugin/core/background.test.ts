// Background shell and monitor payloads, output budgets and loop-agent items (#897, #1242).
import { describe, test, expect } from 'claude-code/testing'
import {
  BACKGROUND_CUT_MARKER,
  BACKGROUND_DETAIL_CHARS_PER_REPORT,
  BACKGROUND_DETAIL_LIMIT,
  BACKGROUND_KEPT_FINISHED,
  BACKGROUND_MAX_ITEMS,
  BACKGROUND_TAIL_BYTES,
  backgroundItem,
  exitCodeOf,
  keepBackground,
  labelOf,
  loopChain,
  outputTimes,
  readTail,
  WHOLE_FILE_MAX_BYTES,
  withinBackgroundBudget,
  withoutExitLine,
  type OutputFs,
  type OutputStat,
  type RawBackgroundItem,
} from './background.ts'
import { MAIN_LOOP, type BackgroundItem, type Report } from './protocol.ts'

const SECRET = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz'
const T0 = 1_791_648_000_000

const raw = (over: Partial<RawBackgroundItem> = {}): RawBackgroundItem => ({ id: 'b1', kind: 'shell', state: 'running', startedAt: T0, startedKnown: false, ...over })
const done = (id: string, startedAt: number): BackgroundItem => ({ id, kind: 'shell', state: 'exited', startedAt, startedKnown: false, label: 'x' })
const live = (id: string, startedAt: number): BackgroundItem => ({ id, kind: 'shell', state: 'running', startedAt, startedKnown: false, label: 'x' })

describe('the label (#897)', () => {
  test('is the first word that is not an assignment, without its folder, so an inline secret is never the label', () => {
    expect(labelOf('API_KEY=abc ./scripts/seed.sh --rows 5', 'shell')).toBe('seed.sh')
    expect(labelOf('  npm run test', 'shell')).toBe('npm')
    expect(labelOf(undefined, 'monitor')).toBe('monitor')
    expect(labelOf('FOO=1', 'shell')).toBe('shell')
  })

  test('takes a quoted assignment value, spaces and all, off the front so no part of it is the label', () => {
    expect(labelOf('TOKEN="abc def" ./run.sh --x', 'shell')).toBe('run.sh')
    expect(labelOf("A=1 B='x y' npm test", 'shell')).toBe('npm')
  })

  test('is redacted and cut', () => {
    expect(labelOf(SECRET, 'shell')).toBe('[redacted]')
    expect(labelOf('x'.repeat(500), 'shell')).toHaveLength(80)
  })
})

describe('an item as a report carries it (#897)', () => {
  test('without detail, holds the label and the times and nothing of the command or the output', () => {
    const item = backgroundItem(raw({ command: `curl -H "Authorization: Bearer ${SECRET}" x`, output: `TOKEN=${SECRET}`, lastOutputAt: T0 + 9 }), false)
    expect(item).toEqual({ id: 'b1', kind: 'shell', state: 'running', startedAt: T0, startedKnown: false, label: 'curl', lastOutputAt: T0 + 9 })
  })

  test('with detail, redacts the command and the output and strips terminal codes', () => {
    const esc = String.fromCharCode(27)
    const item = backgroundItem(raw({ command: `echo ${SECRET}`, output: `${esc}[31mred${esc}[0m ${SECRET}\n` }), true)
    expect(item.command).toBe('echo [redacted]')
    expect(item.output).toBe('red [redacted]\n')
    expect(JSON.stringify(item)).not.toContain(SECRET)
  })

  test('cuts a long command at its end and a long output at its start, each with a visible marker', () => {
    const long = 'a'.repeat(BACKGROUND_DETAIL_LIMIT + 500)
    const item = backgroundItem(raw({ command: long, output: `${'o'.repeat(BACKGROUND_DETAIL_LIMIT)}NEWEST` }), true)
    expect(item.command!.startsWith('a'.repeat(100))).toBe(true)
    expect(item.command!.endsWith('[cut off at 20,000 characters]')).toBe(true)
    expect(item.commandCut).toBe(true)
    expect(item.output!.startsWith(BACKGROUND_CUT_MARKER)).toBe(true)
    expect(item.output!.endsWith('NEWEST')).toBe(true)
    expect(item.outputCut).toBe(true)
  })

  test('marks an output cut at the front when the file held more than was read', () => {
    const item = backgroundItem(raw({ output: 'tail\n', outputCutAtStart: true }), true)
    expect(item.output).toBe(`${BACKGROUND_CUT_MARKER}tail\n`)
    expect(item.outputCut).toBe(true)
  })

  test('keeps an empty output as an empty string, an item that printed nothing', () => {
    expect(backgroundItem(raw({ output: '' }), true).output).toBe('')
  })

  test('carries the time it ended only on an item that exited', () => {
    expect(backgroundItem(raw({ state: 'exited', endedAt: T0 + 50 }), false).endedAt).toBe(T0 + 50)
    expect(backgroundItem(raw({ state: 'running', endedAt: T0 + 50 }), false)).not.toHaveProperty('endedAt')
  })

  test('carries an exit code only on an item that exited, and none for one that ended without one', () => {
    expect(backgroundItem(raw({ state: 'exited', exitCode: 2 }), false).exitCode).toBe(2)
    expect(backgroundItem(raw({ state: 'running', exitCode: 2 }), false)).not.toHaveProperty('exitCode')
    expect(backgroundItem(raw({ state: 'exited' }), false)).not.toHaveProperty('exitCode')
  })
})

describe('which items a loop keeps (#897)', () => {
  test('keeps every running item and the 20 latest finished ones, oldest first', () => {
    const items = [...Array.from({ length: 30 }, (_, i) => done(`d${i}`, T0 + i)), live('r1', T0 - 1000), live('r2', T0 + 500)]
    const kept = keepBackground(items)
    expect(kept.filter((i) => i.state === 'exited')).toHaveLength(BACKGROUND_KEPT_FINISHED)
    expect(kept.filter((i) => i.state === 'running').map((i) => i.id)).toEqual(['r1', 'r2'])
    expect(kept.map((i) => i.startedAt)).toEqual([...kept.map((i) => i.startedAt)].sort((a, b) => a - b))
    expect(kept.find((i) => i.id === 'd9')).toBeUndefined()
    expect(kept.find((i) => i.id === 'd10')).toBeDefined()
  })

  test('never passes the most the server takes', () => {
    const kept = keepBackground(Array.from({ length: 100 }, (_, i) => live(`r${i}`, T0 + i)))
    expect(kept).toHaveLength(BACKGROUND_MAX_ITEMS)
    expect(kept[kept.length - 1]!.id).toBe('r99')
  })
})

describe('the report budget (#897)', () => {
  const big = (id: string) => ({ ...live(id, T0), command: 'c'.repeat(20_000), output: 'o'.repeat(20_000) })
  const report = (session: BackgroundItem[], agent: BackgroundItem[]) => ({ session: { backgroundItems: session }, agents: [{ backgroundItems: agent }] }) as unknown as Report

  test('keeps the newest items inside 200,000 characters and drops output before command', () => {
    const r = withinBackgroundBudget(report(Array.from({ length: 4 }, (_, i) => big(`s${i}`)), Array.from({ length: 4 }, (_, i) => big(`a${i}`))))
    const all = [...r.session.backgroundItems!, ...r.agents[0]!.backgroundItems!]
    expect(all.reduce((n, i) => n + (i.command?.length ?? 0) + (i.output?.length ?? 0), 0)).toBeLessThanOrEqual(BACKGROUND_DETAIL_CHARS_PER_REPORT)
    expect(r.session.backgroundItems![3]).toHaveProperty('output')
    expect(r.agents[0]!.backgroundItems![0]).not.toHaveProperty('output')
    expect(r.agents[0]!.backgroundItems![0]).toHaveProperty('label')
  })
})

type Entry = { kind: 'file' | 'dir' | 'other'; text?: string; size?: number; mtimeMs?: number; link?: string }

/** A file system in memory with the shape of the host's: a path may be a link, and `realPath` is where it lands. */
function fakeFs(files: Record<string, Entry>, tail = false): OutputFs {
  const norm = (p: string): string => {
    const out: string[] = []
    for (const part of p.split('/')) {
      if (part === '..') out.pop()
      else if (part !== '' && part !== '.') out.push(part)
    }
    return '/' + out.join('/')
  }
  const stat = async (p: string, options?: { resolve?: boolean }): Promise<OutputStat> => {
    const path = norm(p)
    const e = files[path]
    if (!e) throw Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' })
    const target = e.link ? files[norm(e.link)] : e
    return {
      kind: target?.kind ?? 'other',
      size: target?.size ?? target?.text?.length ?? 0,
      mtimeMs: target?.mtimeMs ?? 0,
      isLink: !!e.link,
      ...(options?.resolve && target ? { realPath: e.link ? norm(e.link) : path } : {}),
    }
  }
  const text = (p: string) => files[norm(p)]?.text ?? ''
  return {
    stat,
    read: async (p) => text(p),
    ...(tail ? { tail: async (p: string, bytes: number) => text(p).slice(-bytes) } : {}),
  }
}

describe('reading an output file (#897)', () => {
  const files: Record<string, Entry> = {
    '/tmp/s/tasks': { kind: 'dir' },
    '/tmp/s/tasks/a.output': { kind: 'file', text: 'hello\nworld\n', mtimeMs: 7000 },
    '/tmp/s/tasks/empty.output': { kind: 'file', text: '', mtimeMs: 1 },
    '/tmp/s/tasks/in-link.output': { kind: 'other', link: '/tmp/s/tasks/a.output' },
    '/tmp/s/tasks/out-link.output': { kind: 'other', link: '/tmp/s/transcript.jsonl' },
    '/tmp/s/tasks/sub': { kind: 'dir' },
    '/tmp/s/transcript.jsonl': { kind: 'file', text: 'secret' },
    '/tmp/s/outside.txt': { kind: 'file', text: 'secret' },
    '/tmp/s/tasks/big.output': { kind: 'file', text: 'é'.repeat(BACKGROUND_TAIL_BYTES + 10), mtimeMs: 9 },
    '/tmp/s/tasks/huge.output': { kind: 'file', text: 'x', size: WHOLE_FILE_MAX_BYTES + 1, mtimeMs: 9 },
  }
  const dir = '/tmp/s/tasks'

  test('reads a small file whole, with its time and size', async () => {
    expect(await readTail(fakeFs(files), `${dir}/a.output`, dir)).toEqual({ ok: true, text: 'hello\nworld\n', cutAtStart: false, mtimeMs: 7000, size: 12 })
  })

  test('reads an empty file as an empty text', async () => {
    expect(await readTail(fakeFs(files), `${dir}/empty.output`, dir)).toMatchObject({ ok: true, text: '', cutAtStart: false, size: 0 })
  })

  test('reads only the tail of a large file and says it cut the front, with or without a host that reads part of a file', async () => {
    for (const tail of [false, true]) {
      const r = await readTail(fakeFs(files, tail), `${dir}/big.output`, dir)
      expect(r.ok).toBe(true)
      if (!r.ok) continue
      expect(r.cutAtStart).toBe(true)
      expect(r.text.length).toBeLessThanOrEqual(BACKGROUND_TAIL_BYTES)
    }
  })

  test('refuses a path outside the folder, including one that climbs out with ..', async () => {
    expect(await readTail(fakeFs(files), '/tmp/s/outside.txt', dir)).toEqual({ ok: false, reason: 'outside' })
    expect(await readTail(fakeFs(files), `${dir}/../outside.txt`, dir)).toEqual({ ok: false, reason: 'outside' })
  })

  test('refuses a link, whether it points out of the folder or into it, and a folder', async () => {
    for (const name of ['in-link.output', 'out-link.output', 'sub']) expect(await readTail(fakeFs(files), `${dir}/${name}`, dir)).toEqual({ ok: false, reason: 'not-a-file' })
  })

  test('says a missing file is missing and a folder that is gone is not a place to read from, and never throws', async () => {
    expect(await readTail(fakeFs(files), `${dir}/gone.output`, dir)).toEqual({ ok: false, reason: 'missing' })
    expect(await readTail(fakeFs(files), `${dir}/a.output`, '/tmp/s/no-such-folder')).toEqual({ ok: false, reason: 'missing' })
    const broken: OutputFs = { stat: async () => { throw new Error('EACCES') }, read: async () => '' }
    expect(await readTail(broken, `${dir}/a.output`, dir)).toEqual({ ok: false, reason: 'unreadable' })
  })

  test('says a file too large for a host that cannot read part of a file is too large, and reads it where it can', async () => {
    expect(await readTail(fakeFs(files), `${dir}/huge.output`, dir)).toEqual({ ok: false, reason: 'too-large' })
    expect(await readTail(fakeFs(files, true), `${dir}/huge.output`, dir)).toMatchObject({ ok: true, cutAtStart: true })
  })

  test('reports a file’s time and size without reading it, under the same rules', async () => {
    expect(await outputTimes(fakeFs(files), `${dir}/a.output`, dir)).toEqual({ ok: true, mtimeMs: 7000, size: 12 })
    expect(await outputTimes(fakeFs(files), '/tmp/s/outside.txt', dir)).toEqual({ ok: false, reason: 'outside' })
    expect(await outputTimes(fakeFs(files), `${dir}/gone.output`, dir)).toEqual({ ok: false, reason: 'missing' })
  })
})

describe('the folder a file must be in, when the host names it with trailing separators (#897)', () => {
  // Answers a file's real path as `file` and the folder's real path as `folder`, so only the trailing separators differ between cases.
  const fsWith = (folder: string, file: string): OutputFs => ({
    stat: async (p) => (p === 'f' ? { kind: 'file', size: 1, mtimeMs: 5, isLink: false, realPath: file } : { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, realPath: folder }),
    read: async () => 'x',
  })
  const ok = { ok: true, mtimeMs: 5, size: 1 }
  const outside = { ok: false, reason: 'outside' }

  test('takes a folder with no separator, one, many, or a mix of both kinds at the end', async () => {
    for (const tail of ['', '/', '///', '/\\/', '//\\\\']) expect(await outputTimes(fsWith(`/tmp/s/tasks${tail}`, '/tmp/s/tasks/a.output'), 'f', 'd')).toEqual(ok)
  })

  test('takes a Windows folder the same way', async () => {
    for (const tail of ['', '\\', '\\\\\\']) expect(await outputTimes(fsWith(`C:\\s\\tasks${tail}`, 'C:\\s\\tasks\\a.output'), 'f', 'd')).toEqual(ok)
  })

  test('a folder that is only separators is the root, and an empty one is not a place', async () => {
    expect(await outputTimes(fsWith('///', '/a.output'), 'f', 'd')).toEqual(ok)
    expect(await outputTimes(fsWith('', '/a.output'), 'f', 'd')).toEqual(outside)
  })

  test('still refuses a file beside the folder, and a separator in the middle is kept', async () => {
    expect(await outputTimes(fsWith('/tmp/s/tasks//', '/tmp/s/tasks2/a.output'), 'f', 'd')).toEqual(outside)
    expect(await outputTimes(fsWith('/tmp/s//tasks/', '/tmp/s/tasks/a.output'), 'f', 'd')).toEqual(outside)
  })
})

describe('the output without the exit line, edge cases (#897)', () => {
  test('keeps text with no marker, drops a marker alone, and keeps a negative code out of the text', () => {
    expect(withoutExitLine('')).toBe('')
    expect(withoutExitLine('plain\n\n  ')).toBe('plain\n\n  ')
    expect(withoutExitLine('[exited with code 0]')).toBe('')
    expect(withoutExitLine('[exited with code -9]\n')).toBe('\n')
    expect(withoutExitLine('out\n[exited with code -1]')).toBe('out')
  })

  test('drops the blank lines before the marker and the whitespace after it, and keeps a final line break only when the text ends in one', () => {
    expect(withoutExitLine('a\n\n\n\n[exited with code 2]  \t \n')).toBe('a\n')
    expect(withoutExitLine('a\n\n[exited with code 2]  \t ')).toBe('a')
    expect(withoutExitLine('a  \n[exited with code 2]\r\n')).toBe('a  \n')
    expect(withoutExitLine('\n\n[exited with code 2]')).toBe('')
  })

  test('keeps a marker in the middle, a malformed marker, and text after a marker', () => {
    expect(withoutExitLine('x\n[exited with code 1]\ny\n')).toBe('x\n[exited with code 1]\ny\n')
    expect(withoutExitLine('[exited with code ]')).toBe('[exited with code ]')
    expect(withoutExitLine('[exited with code --1]')).toBe('[exited with code --1]')
    expect(withoutExitLine('[exited with code 1')).toBe('[exited with code 1')
    expect(withoutExitLine('[exited with code 1] x')).toBe('[exited with code 1] x')
  })

  test('drops only the last of two markers', () => {
    expect(withoutExitLine('[exited with code 1]\n[exited with code 2]\n')).toBe('[exited with code 1]\n')
  })

  // Slowness is judged by how the time grows, not by a clock limit. One call on a text 8 times longer is timed against 8 calls on the short one, the
  // same number of characters: a linear function takes about as long for both (a growth of 1), a quadratic one about 8 times as long for the long
  // text. The limit of 3 sits between them. The two timings last equally long and take turns, so a busy machine slows and pauses both alike, and
  // each keeps its fastest run, so a pause (a garbage collection, a descheduled thread) in some runs is ignored.
  //
  // The texts are short on purpose (#1583). Claude Code's test runner takes about 90 ns a character, about ten times what Node takes, and stops a
  // test at 5 seconds. 8,000 characters take it under 1 ms, so some runs finish without a pause on a loaded machine; 400,000 took 40 ms each, and
  // all the runs together reached the 5 seconds.
  const SHORT = 1000
  const TIMES_LONGER = 8
  const growth = (make: (size: number) => string): number => {
    const short = make(SHORT)
    const long = make(SHORT * TIMES_LONGER)
    const timed = (text: string, calls: number): number => {
      const start = performance.now()
      for (let i = 0; i < calls; i++) withoutExitLine(text)
      const took = performance.now() - start
      // A timing this slow is a catastrophe (a thousand times the usual), so stop at once instead of running the other timings of it.
      if (took > 1000) throw new Error(`withoutExitLine took ${Math.round(took)} ms for ${calls} call(s) on ${text.length} characters`)
      return took
    }
    let fastestShort = Infinity
    let fastestLong = Infinity
    for (let i = 0; i < 30; i++) {
      fastestShort = Math.min(fastestShort, timed(short, TIMES_LONGER))
      fastestLong = Math.min(fastestLong, timed(long, 1))
    }
    return fastestLong / Math.max(fastestShort, 0.01)
  }
  const LINEAR_GROWTH_LIMIT = 3

  // The growth is checked first: on a slow version it fails with the ratio, before the longer text below runs into the runner's time limit.
  test('returns a long run of line breaks or spaces that does not end in a marker unchanged, and fast', () => {
    for (const unit of ['\n', ' ', '\n ']) {
      expect(growth((size) => unit.repeat(size / unit.length))).toBeLessThan(LINEAR_GROWTH_LIMIT)
      const text = unit.repeat(100_000 / unit.length)
      expect(withoutExitLine(text)).toBe(text)
      const tailless = text + '[exited with code 1'
      expect(withoutExitLine(tailless)).toBe(tailless)
    }
  })

  test('still drops the marker after a long run of line breaks, and fast', () => {
    const make = (size: number): string => '\n'.repeat(size) + '[exited with code 3]' + ' '.repeat(size)
    expect(growth(make)).toBeLessThan(LINEAR_GROWTH_LIMIT)
    expect(withoutExitLine(make(100_000))).toBe('')
  })
})

describe('the output without the exit line (#897)', () => {
  test('drops the trailing exit line and keeps what the shell printed, with its final line break', () => {
    expect(withoutExitLine('tick 1\ntick 2\n\n[exited with code 0]\n')).toBe('tick 1\ntick 2\n')
    expect(withoutExitLine('[exited with code 143]')).toBe('')
    expect(withoutExitLine('still printing\n')).toBe('still printing\n')
    expect(withoutExitLine('[exited with code 1]\nmore')).toBe('[exited with code 1]\nmore')
  })
})

describe('the exit code a Claude Code output file ends with (#897)', () => {
  test('reads the trailing marker and nothing else', () => {
    expect(exitCodeOf('done\n[exited with code 0]\n')).toBe(0)
    expect(exitCodeOf('ERROR\n[exited with code 2]')).toBe(2)
    expect(exitCodeOf('[exited with code -1]')).toBe(-1)
    expect(exitCodeOf('[exited with code 3]\nmore output')).toBeNull()
    expect(exitCodeOf('still running')).toBeNull()
  })
})

describe('the loops an owner sits under (#1242)', () => {
  const parents: Record<string, string | null> = { K: 'A', A: null, B: null }
  const of = (id: string) => parents[id]

  test('is the owner, each parent and the orchestrator last', () => {
    expect(loopChain('K', of)).toEqual(['K', 'A', MAIN_LOOP])
    expect(loopChain('B', of)).toEqual(['B', MAIN_LOOP])
    expect(loopChain(MAIN_LOOP, of)).toEqual([MAIN_LOOP])
  })

  test('an owner nobody knows sits directly under the orchestrator', () => {
    expect(loopChain('gone', of)).toEqual(['gone', MAIN_LOOP])
  })

  test('a cycle, or a chain past the limit, ends instead of looping', () => {
    expect(loopChain('X', (id) => (id === 'X' ? 'Y' : 'X'))).toEqual(['X', 'Y'])
    expect(loopChain('n0', (id) => `n${Number(id.slice(1)) + 1}`, 3)).toEqual(['n0', 'n1', 'n2', 'n3'])
  })
})
