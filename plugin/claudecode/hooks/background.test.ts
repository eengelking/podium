import { describe, test, expect } from 'claude-code/testing'
import { MAIN_LOOP } from '../../core/protocol.ts'
import { backgroundStartOf, bgFile, bgItems, bgStarted, readBackground, setTasksDir, setWatchedBackground, tasksDirOf, tasksDirOfResult } from './background.ts'
import { newSession, type SessionState } from './state.ts'

describe('the tasks folder beside a hook’s scratchpad folder (#897)', () => {
  test('is the tasks folder beside it, with or without separators at the end', () => {
    for (const tail of ['', '/', '///', '/\\/', '\\\\']) expect(tasksDirOf(`/tmp/s/scratch${tail}`)).toBe('/tmp/s/tasks')
  })

  test('keeps the separator kind of the last one in the path', () => {
    expect(tasksDirOf('C:\\s\\scratch\\')).toBe('C:\\s\\tasks')
    expect(tasksDirOf('C:\\s\\scratch\\\\\\')).toBe('C:\\s\\tasks')
    expect(tasksDirOf('/a\\b/')).toBe('/a\\tasks')
  })

  test('is null for no path, an empty one, one that is only separators, and one with no parent', () => {
    for (const v of [undefined, null, 5, '', '/', '///', '\\/\\', 'scratch', '/scratch', '/scratch//']) expect(tasksDirOf(v)).toBeNull()
  })
})

// #1157: on Claude Code 2.1.357 the scratchpad is under `s/<hash>/`, and only the background Bash call's result names the output folder.
describe('the tasks folder a background Bash result names (#1157)', () => {
  const said = (path: string, after = '. You will be notified when it completes.') => `Command running in background with ID: b1. Output is being written to: ${path}${after}`

  test('is the folder of the file the text names for the call\'s own id, whatever follows the name', () => {
    expect(tasksDirOfResult({}, said('/private/tmp/claude-501/-Users-me-proj/0a1b-2c/tasks/b1.output'), 'b1')).toBe('/private/tmp/claude-501/-Users-me-proj/0a1b-2c/tasks')
    expect(tasksDirOfResult({}, said('/t/tasks/b1.output', ''), 'b1')).toBe('/t/tasks')
    expect(tasksDirOfResult({}, said('/t/tasks/b1.output', '\nmore'), 'b1')).toBe('/t/tasks')
    expect(tasksDirOfResult({}, said('C:\\Users\\Jo Smith\\Temp\\claude\\p\\s\\tasks\\b1.output'), 'b1')).toBe('C:\\Users\\Jo Smith\\Temp\\claude\\p\\s\\tasks')
    expect(tasksDirOfResult({}, said('D:/tmp/p/tasks/b1.output'), 'b1')).toBe('D:/tmp/p/tasks')
  })

  test('takes the record\'s backgroundOutputPath first, and the text when the record has none or names no plain tasks file', () => {
    expect(tasksDirOfResult({ backgroundOutputPath: '/r/sess/tasks/b1.output' }, said('/t/tasks/b1.output'), 'b1')).toBe('/r/sess/tasks')
    expect(tasksDirOfResult({ backgroundOutputPath: 'C:\\r\\tasks\\b1.output' }, undefined, 'b1')).toBe('C:\\r\\tasks')
    for (const bad of ['/r/tasks/b2.output', '/r/../tasks/b1.output', 'r/tasks/b1.output', '/tasks/b1.output', 'C:\\tasks\\b1.output', 5]) {
      expect(tasksDirOfResult({ backgroundOutputPath: bad }, said('/t/tasks/b1.output'), 'b1')).toBe('/t/tasks')
      expect(tasksDirOfResult({ backgroundOutputPath: bad }, 'running', 'b1')).toBeNull()
    }
  })

  test('is null for a result that names no file, another id, another folder, a path that is not plain and absolute, or a longer name', () => {
    const bad = [
      'Command running in background with ID: b1',
      said('/t/tasks/b2.output'),
      said('/t/other/b1.output'),
      said('t/tasks/b1.output'),
      said('/t/../etc/tasks/b1.output'),
      said('/t/./tasks/b1.output'),
      said('/t//tasks/b1.output'),
      said('/t\u0007/tasks/b1.output'),
      said('/tasks/b1.output'),
      said('/t/tasks/b1.outputs'),
      said('\\\\host\\share\\tasks\\b1.output'),
    ]
    for (const text of bad) expect(tasksDirOfResult({}, text, 'b1')).toBeNull()
    for (const text of [undefined, null, 5, {}]) expect(tasksDirOfResult({}, text, 'b1')).toBeNull()
    expect(tasksDirOfResult({ backgroundOutputPath: '/t/tasks/../x.output' }, said('/t/tasks/../x.output'), '../x')).toBeNull()
  })

  test('backgroundStartOf carries it for a Bash call, never for a Monitor', () => {
    const text = said('/t/tasks/b1.output')
    expect(backgroundStartOf('Bash', { run_in_background: true, command: 'make' }, { result: { backgroundTaskId: 'b1' }, text })).toEqual({ id: 'b1', kind: 'shell', command: 'make', tasksDir: '/t/tasks' })
    expect(backgroundStartOf('Bash', { run_in_background: true }, { result: { backgroundTaskId: 'b1', backgroundOutputPath: '/r/tasks/b1.output' } })).toMatchObject({ tasksDir: '/r/tasks' })
    expect(backgroundStartOf('Bash', { run_in_background: true }, { result: { backgroundTaskId: 'b1' }, text: 'running' })).toEqual({ id: 'b1', kind: 'shell', command: '', tasksDir: null })
    expect(backgroundStartOf('Monitor', { command: 'tail' }, { result: { taskId: 'm1' }, text })).toEqual({ id: 'm1', kind: 'monitor', command: 'tail', tasksDir: null })
  })

  test('a named folder wins over the scratchpad\'s, a newer named one replaces it, and a new folder reads settled tasks again', () => {
    let s = newSession({ id: 's1', cwd: '/p', startedAt: 1 })
    s = bgStarted(s, { id: 'b1', kind: 'shell', command: 'x', agentId: null, now: 1 })
    s = { ...s, bg: s.bg.map((t) => ({ ...t, settled: true })) }
    s = setTasksDir(s, '/s/123/tasks')
    expect([s.tasksDir, s.tasksDirNamed, s.bg[0]!.settled]).toEqual(['/s/123/tasks', false, false])
    s = { ...s, bg: s.bg.map((t) => ({ ...t, settled: true })) }
    s = setTasksDir(s, '/p/sess/tasks', true)
    expect([s.tasksDir, s.tasksDirNamed, s.bg[0]!.settled]).toEqual(['/p/sess/tasks', true, false])
    expect(setTasksDir(s, '/s/123/tasks')).toBe(s)
    expect(setTasksDir(s, '/p/sess/tasks', true)).toBe(s)
    expect(setTasksDir(s, null, true)).toBe(s)
    expect(setTasksDir(s, '/p/sess2/tasks', true).tasksDir).toBe('/p/sess2/tasks')
    // The scratchpad's folder, when a result then names the same one, becomes named without a re-read
    const plain = setTasksDir(newSession({ id: 's2', cwd: '/p', startedAt: 1 }), '/p/sess/tasks')
    const same = setTasksDir(plain, '/p/sess/tasks', true)
    expect([same.tasksDir, same.tasksDirNamed, same.bg]).toEqual(['/p/sess/tasks', true, plain.bg])
    expect(setTasksDir(plain, '/p/sess/tasks')).toBe(plain)
  })
})

// #1242: an orchestrator's Background list holds what it and every agent under it started; an agent's holds its own and its descendants'.
describe('whose background items a loop lists (#1242)', () => {
  const agent = (id: string, parentId: string | null) => ({ id, parentId }) as unknown as SessionState['agents'][string]
  // The orchestrator O; subagents A and B under it; K a child of A. Each loop runs one shell.
  function tree(): SessionState {
    let s = newSession({ id: 's1', cwd: '/p', startedAt: 1 })
    s = { ...s, agents: { A: agent('A', null), B: agent('B', null), K: agent('K', 'A') }, order: ['A', 'B', 'K'] }
    const start = (id: string, agentId: string | null) => (s = bgStarted(s, { id, kind: 'shell', command: `run ${id}`, agentId, now: 10 }))
    start('o1', null)
    start('a1', 'A')
    start('b1', 'B')
    start('k1', 'K')
    return s
  }
  const ids = (s: SessionState, loop: string) => bgItems(s, loop, false).map((i) => i.id).sort()

  test('the orchestrator lists its own and every descendant’s, nested ones included', () => {
    expect(ids(tree(), MAIN_LOOP)).toEqual(['a1', 'b1', 'k1', 'o1'])
  })

  test('an agent lists its own and its descendants’, never its parent’s or a sibling’s', () => {
    expect(ids(tree(), 'A')).toEqual(['a1', 'k1'])
    expect(ids(tree(), 'B')).toEqual(['b1'])
    expect(ids(tree(), 'K')).toEqual(['k1'])
  })

  test('an item a descendant started names its owner; an item the loop started itself does not', () => {
    const items = bgItems(tree(), MAIN_LOOP, false)
    expect(items.find((i) => i.id === 'o1')).not.toHaveProperty('ownerId')
    expect(items.find((i) => i.id === 'k1')).toMatchObject({ ownerId: 'K' })
    expect(bgItems(tree(), 'A', false).find((i) => i.id === 'a1')).not.toHaveProperty('ownerId')
  })

  test('an item whose agent has finished stays listed while it runs', () => {
    const s = tree()
    const done = { ...s, agents: { ...s.agents, A: { ...s.agents.A!, status: 'done' } } } as SessionState
    expect(ids(done, MAIN_LOOP)).toContain('a1')
  })

  test('output is read for a task when its owner or any loop above it is watched', async () => {
    const s = { ...tree(), tasksDir: '/t', watched: [MAIN_LOOP], watchedBackground: [MAIN_LOOP] }
    const seen: string[] = []
    const fs = { stat: async (f: string) => { seen.push(f); throw new Error('missing') }, read: async () => { throw new Error('missing') } }
    await readBackground(fs, s, true, 100)
    // a child-owned task (k1, under A, under the orchestrator) is looked at because the orchestrator is watched
    expect(seen.some((f) => f.includes('k1.output'))).toBe(true)
  })

  test('a task’s output is kept while any loop above its owner stays on the watch list, and dropped when none does', () => {
    const base = tree()
    let s = { ...base, watchedBackground: [MAIN_LOOP] }
    s = bgFile(s, 'k1', { output: 'built', settled: true })
    // another loop's tab opens: the orchestrator is still watched, so its list keeps the child's output
    s = setWatchedBackground(s, [MAIN_LOOP, 'B'])
    expect(s.bg.find((t) => t.id === 'k1')!.output).toBe('built')
    // the orchestrator's tab closes too: nothing above k1 is watched any more
    s = setWatchedBackground(s, ['B'])
    expect(s.bg.find((t) => t.id === 'k1')!.output).toBeNull()
  })
})
