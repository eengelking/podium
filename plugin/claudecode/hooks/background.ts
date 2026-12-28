// A session's background shells and monitors in the Claude Code reporter (#897). Pure: each function takes a SessionState and returns the next one. The
// register module finds the tasks (a Bash call with `run_in_background`, a Monitor call, the Stop and SubagentStop hooks' `background_tasks`) and reads
// their output files through `$.fs`; this file holds what it learned and turns it into the items a report carries.
import { backgroundItem, exitCodeOf, keepBackground, loopChain, outputTimes, readTail, withoutExitLine, type OutputFs, type RawBackgroundItem } from '../../core/background.ts';
import { MAIN_LOOP, type BackgroundItem } from '../../core/protocol.ts';
import { ARTIFACT_WATCHER, TASK_DONE, type BgTask, type SessionState } from './state.ts';

/** Tasks the session holds at most; a finished one is dropped first, oldest first. */
const MAX_TASKS = 200;

const loopOf = (t: BgTask): string => t.agentId ?? MAIN_LOOP;

/** The loops a task's owner sits under (#1242): the owner, each parent up to the orchestrator. */
const chainOf = (s: SessionState, owner: string): string[] => loopChain(owner, (id) => s.agents[id]?.parentId, MAX_TASKS);

const trimTasks = (bg: BgTask[]): BgTask[] => {
  if (bg.length <= MAX_TASKS) return bg;
  const drop = new Set(bg.filter((t) => t.exited).slice(0, bg.length - MAX_TASKS));
  const kept = bg.filter((t) => !drop.has(t));
  return kept.length > MAX_TASKS ? kept.slice(kept.length - MAX_TASKS) : kept;
};

/**
 * A Bash call with `run_in_background`, or a Monitor call, just returned the id Claude Code gave the task (`backgroundTaskId`, `taskId`). The task belongs to
 * the agent whose call it was (null: the orchestrator's). A task already held is left as it is.
 */
export function bgStarted(s: SessionState, i: { id: string; kind: 'shell' | 'monitor'; command: string; description?: string; agentId: string | null | undefined; now: number }): SessionState {
  const existing = s.bg.find((t) => t.id === i.id);
  if (existing) {
    // The Stop hook may have listed it first as a shell, with no owner better than the hook's; the call that started it knows both.
    const agentId = i.agentId ?? null;
    if (existing.owned && existing.kind === i.kind && existing.agentId === agentId && (existing.command !== '' || i.command === '')) return s;
    return { ...s, bg: s.bg.map((t) => (t.id === i.id ? { ...t, kind: i.kind, agentId, owned: true, command: t.command || i.command, ...(i.description ? { description: i.description } : {}) } : t)), dirty: true };
  }
  const task: BgTask = { id: i.id, kind: i.kind, agentId: i.agentId ?? null, owned: true, command: i.command, ...(i.description ? { description: i.description } : {}), startedAt: i.now, exited: false, endedAt: null, exitCode: null, lastOutputAt: null, output: null, outputCutAtStart: false, settled: false };
  return { ...s, bg: trimTasks([...s.bg, task]), dirty: true };
}

/** One entry of a Stop or SubagentStop hook's `background_tasks`. */
export interface ListedTask {
  id?: string;
  type?: string;
  status?: string;
  description?: string;
  command?: string;
}

/**
 * What a Stop (`sessionWide`, the orchestrator's: it lists every task of the session) or a SubagentStop hook says is in flight. A shell or monitor not held yet
 * (it started before the reporter loaded, or by a call the reporter did not see) is added under `owner`, the loop of the hook. A held task the list calls
 * finished is marked exited. A Stop that no longer lists a task still running means it ended and was cleared: it is marked exited, with no code.
 * Subagents and workflows are not shells; they stay in the agent list.
 */
export function bgListed(s: SessionState, tasks: readonly ListedTask[], owner: string | null, sessionWide: boolean, now: number): SessionState {
  let bg = s.bg;
  const seen = new Set<string>();
  const change = (id: string, fn: (t: BgTask) => BgTask) => {
    bg = bg.map((t) => (t.id === id ? fn(t) : t));
  };
  for (const l of tasks) {
    const type = (l.type ?? '').toLowerCase();
    if (!l.id || (type !== 'shell' && type !== 'bash' && type !== 'monitor')) continue;
    if (type === 'monitor' && ARTIFACT_WATCHER.test((l.description ?? '').trim())) continue;
    seen.add(l.id);
    const done = TASK_DONE.test(l.status || 'running');
    const held = bg.find((t) => t.id === l.id);
    if (!held) {
      const kind: BgTask['kind'] = type === 'monitor' ? 'monitor' : 'shell';
      bg = trimTasks([...bg, { id: l.id, kind, agentId: owner, command: l.command ?? '', ...(l.description ? { description: l.description } : {}), startedAt: now,exited: done, endedAt: done ? now : null, exitCode: null, lastOutputAt: null, output: null, outputCutAtStart: false, settled: false }]);
    } else {
      if (done && !held.exited) change(l.id, (t) => ({ ...t, exited: true, endedAt: now, settled: false }));
      if (!held.command && l.command) change(l.id, (t) => ({ ...t, command: l.command ?? '' }));
    }
  }
  if (sessionWide) for (const t of s.bg) if (!t.exited && !seen.has(t.id)) change(t.id, (x) => ({ ...x, exited: true, endedAt: now, settled: false }));
  return bg === s.bg ? s : { ...s, bg, dirty: true };
}

/** How a background task ended, as Claude Code's notification says it: the task's id, and the exit code its summary states, null when it states none. */
export interface TaskEnd {
  id: string;
  exitCode: number | null;
}

const NOTICE = '<task-notification>';

/**
 * The end of a task that a conversation row (`session.append`) tells of; null for any other row (#1552). It is the one signal Claude Code gives when a
 * subagent's shell ends while the subagent waits: no hook lists the finished task, and the orchestrator may sit idle with no Stop. Only the engine's own rows
 * are read: the queue row, written when the task ends even while the owner is busy, and a `task-notification` row, written when a loop is handed it. The same
 * words from a person, a tool or the model are not. Only the tags before the summary are trusted to name the task and its status (a monitor's event and an
 * agent's result follow it, and are not Claude Code's words); a monitor's event names no status and ends nothing.
 */
export function taskEndOf(row: { door?: unknown; origin?: unknown; message?: unknown }): TaskEnd | null {
  const origin = (row.origin as { kind?: unknown } | undefined)?.kind;
  const queued = row.door === 'queue' && origin === 'engine';
  if (!queued && origin !== 'task-notification') return null;
  const content = (row.message as { content?: unknown } | undefined)?.content;
  if (!Array.isArray(content)) return null;
  const text = content.map((b) => (b as { text?: unknown }).text).filter((t) => typeof t === 'string').join('\n');
  // A queue row is the notification alone; a delivered one may have the engine's preamble before it.
  const at = queued ? (text.startsWith(NOTICE) ? 0 : -1) : text.indexOf(NOTICE);
  if (at < 0) return null;
  const summaryAt = text.indexOf('<summary>', at);
  if (summaryAt < 0) return null;
  const head = text.slice(at, summaryAt);
  const id = /<task-id>([A-Za-z0-9_-]{1,64})<\/task-id>/.exec(head)?.[1];
  const status = /<status>([A-Za-z]{1,20})<\/status>/.exec(head)?.[1];
  if (!id || !status || !TASK_DONE.test(status)) return null;
  const summaryEnd = text.indexOf('</summary>', summaryAt);
  // The code ends the summary, after the command's own description, so a description cannot state one.
  const code = summaryEnd < 0 ? null : /(?:\(exit code (-?\d{1,10})\)|failed with exit code (-?\d{1,10}))$/.exec(text.slice(summaryAt, summaryEnd));
  return { id, exitCode: code ? Number(code[1] ?? code[2]) : null };
}

/**
 * A held task ended. A task not held is left alone: a subagent's and a workflow's notifications name no shell. One already exited keeps its end time and
 * takes a code it did not have. `settled` is cleared so its output file is read once more.
 */
export function bgEnded(s: SessionState, end: TaskEnd, now: number): SessionState {
  const t = s.bg.find((x) => x.id === end.id);
  if (!t || (t.exited && (t.exitCode !== null || end.exitCode === null))) return s;
  return bgFile(s, t.id, { exited: true, endedAt: t.exited ? t.endedAt : now, exitCode: end.exitCode, settled: false });
}

export type BgFilePatch = Partial<Pick<BgTask, 'exited' | 'endedAt' | 'exitCode' | 'lastOutputAt' | 'output' | 'outputCutAtStart' | 'settled'>>;

/** What reading a task's output file found. Nothing changes, and the session is not dirtied, when it is what is already held. */
export function bgFile(s: SessionState, id: string, patch: BgFilePatch): SessionState {
  const t = s.bg.find((x) => x.id === id);
  if (!t) return s;
  const next = { ...t, ...patch };
  const same = (Object.keys(patch) as (keyof BgFilePatch)[]).every((k) => t[k] === next[k]);
  const visible = (Object.keys(patch) as (keyof BgFilePatch)[]).some((k) => k !== 'settled' && t[k] !== next[k]);
  if (same) return s;
  return { ...s, bg: s.bg.map((x) => (x.id === id ? next : x)), ...(visible ? { dirty: true } : {}) };
}

/** The loops a viewer has the Background tab open on. A loop that drops off the list forgets the whole command's output its tasks held. */
export function setWatchedBackground(s: SessionState, ids: readonly string[]): SessionState {
  const next = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  if (next.length === s.watchedBackground.length && next.every((id, i) => id === s.watchedBackground[i])) return s;
  // A task keeps its output while its owner, or any loop above its owner, is on the list (#1242): that loop's list carries it too.
  const bg = s.bg.map((t) => (chainOf(s, loopOf(t)).some((l) => next.includes(l)) || (t.output === null && !t.settled) ? t : { ...t, output: null, outputCutAtStart: false, settled: false }));
  return { ...s, watchedBackground: next, bg, dirty: s.bg.length > 0 ? true : s.dirty };
}

/** The folder a hook's `scratchpad_dir` names the task output files in: the `tasks` folder beside it. */
export function tasksDirOf(scratchpadDir: unknown): string | null {
  if (typeof scratchpadDir !== 'string' || scratchpadDir === '') return null;
  // A loop, not a regex, so a long run of separators at the end cannot make it slow.
  let end = scratchpadDir.length;
  while (end > 0 && (scratchpadDir[end - 1] === '/' || scratchpadDir[end - 1] === '\\')) end--;
  const trimmed = scratchpadDir.slice(0, end);
  const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return cut <= 0 ? null : `${trimmed.slice(0, cut)}${trimmed[cut]}tasks`;
}

/** The words a background Bash call's result puts before its output file (seen on Claude Code 2.1.357, #1157). */
const WRITTEN_TO = 'Output is being written to: ';

/** An absolute folder with no empty, `.` or `..` part and no control character: `/a/b` or `C:\a\b`. */
function plainAbsolute(dir: string): boolean {
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(dir)) return false;
  const root = dir.startsWith('/') ? 1 : /^[A-Za-z]:[\\/]/.test(dir) ? 3 : 0;
  if (root === 0) return false;
  return dir.slice(root).split(/[\\/]/).every((part) => part !== '' && part !== '.' && part !== '..');
}

/** The `tasks` folder of `file` when it is exactly `<plain absolute folder>/tasks/<id>.output`, never one under the root; otherwise null. */
function tasksDirOfFile(file: string, id: string): string | null {
  for (const sep of ['/', '\\']) {
    const tail = `${sep}tasks${sep}${id}.output`;
    if (!file.endsWith(tail)) continue;
    const parent = file.slice(0, file.length - tail.length);
    if (plainAbsolute(parent)) return `${parent}${sep}tasks`;
  }
  return null;
}

/**
 * The folder a background Bash call's result names its output file in (#1157). On Claude Code 2.1.357 the scratchpad is no longer beside that folder; the
 * tool's record carries the file as `backgroundOutputPath` (typed `@internal`, so it may go), and the text the model reads says "Output is being written to:
 * `<folder>/tasks/<id>.output`". Taken only for the call's own id, a folder named `tasks`, and a plain absolute path; anything else is null, and the folder
 * beside the scratchpad is used as before.
 */
export function tasksDirOfResult(record: Record<string, unknown>, text: unknown, id: string): string | null {
  if (!TASK_ID.test(id)) return null;
  const own = typeof record.backgroundOutputPath === 'string' ? tasksDirOfFile(record.backgroundOutputPath, id) : null;
  if (own || typeof text !== 'string') return own;
  const at = text.indexOf(WRITTEN_TO);
  if (at < 0) return null;
  const rest = text.slice(at + WRITTEN_TO.length);
  for (const sep of ['/', '\\']) {
    const tail = `${sep}tasks${sep}${id}.output`;
    const end = rest.indexOf(tail);
    // The file name ends the path: the sentence's full stop, a space or the end of the text follows it.
    const after = rest.charAt(end + tail.length);
    if (end < 0 || (after !== '' && after !== '.' && !/\s/.test(after))) continue;
    const dir = tasksDirOfFile(rest.slice(0, end + tail.length), id);
    if (dir) return dir;
  }
  return null;
}

/**
 * Remembers the output folder; a changed one is taken, so a session that moves reads from where Claude Code writes now. A folder a call's result `named`
 * wins over one worked out from a `scratchpad_dir`, which on Claude Code 2.1.357 is no longer beside the output files (#1157). A new folder reads each task
 * again: one settled while the folder was another was looked for in the wrong place.
 */
export function setTasksDir(s: SessionState, dir: string | null, named = false): SessionState {
  if (!dir || (s.tasksDirNamed && !named)) return s;
  if (dir === s.tasksDir) return named === s.tasksDirNamed ? s : { ...s, tasksDirNamed: named };
  return { ...s, tasksDir: dir, tasksDirNamed: named, bg: s.bg.some((t) => t.settled) ? s.bg.map((t) => (t.settled ? { ...t, settled: false } : t)) : s.bg };
}

/**
 * The items a loop's list makes in a report: the label, state and times always, the whole command and the output with `detail` (#897). A loop lists
 * what it started and what every agent under it started, nested ones included (#1242), so the orchestrator lists the whole session's and never another
 * orchestrator's. An item a descendant started carries its owner's id; one the loop started itself carries none. An owner that has finished keeps its items.
 */
export function bgItems(s: SessionState, loop: string, detail: boolean): BackgroundItem[] {
  const items = s.bg
    .filter((t) => chainOf(s, loopOf(t)).includes(loop))
    .map((t) => {
      const raw: RawBackgroundItem = {
        id: t.id,
        kind: t.kind,
        state: t.exited ? 'exited' : 'running',
        startedAt: t.startedAt,
        startedKnown: false,
        command: t.command,
      };
      if (t.exited && t.exitCode !== null) raw.exitCode = t.exitCode;
      if (t.exited && t.endedAt !== null) raw.endedAt = t.endedAt;
      if (t.lastOutputAt !== null) raw.lastOutputAt = t.lastOutputAt;
      if (detail && t.output !== null) {
        raw.output = t.output;
        raw.outputCutAtStart = t.outputCutAtStart;
      }
      const item = backgroundItem(raw, detail);
      if (loopOf(t) !== loop) item.ownerId = loopOf(t);
      return item;
    });
  return keepBackground(items);
}

/** A background task's id as Claude Code names it: a short token, never a path. */
const TASK_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The task a Bash call with `run_in_background` or a Monitor call started, from what its result carries; null for any other call. A Bash call's result
 * (its record or its text) may also name the folder of the output files (`tasksDir`, #1157); a Monitor's does not.
 */
export function backgroundStartOf(tool: string, input: Record<string, unknown>, call: Record<string, unknown>): { id: string; kind: 'shell' | 'monitor'; command: string; description?: string; tasksDir: string | null } | null {
  // The tool's own result record is under `result`, as the Bash output is for `finishedCall`.
  const res = typeof call.result === 'object' && call.result !== null ? (call.result as Record<string, unknown>) : call;
  const command = typeof input.command === 'string' ? input.command : '';
  const described = typeof input.description === 'string' && input.description ? { description: input.description } : {};
  // A result with a `backgroundTaskId` is a shell in the background, asked for or moved there by the harness after its time limit (#1267).
  if (tool === 'Bash' && typeof res.backgroundTaskId === 'string' && TASK_ID.test(res.backgroundTaskId)) {
    return { id: res.backgroundTaskId, kind: 'shell', command, ...described, tasksDir: tasksDirOfResult(res, call.text, res.backgroundTaskId) };
  }
  if (tool === 'Monitor' && typeof res.taskId === 'string' && TASK_ID.test(res.taskId)) {
    return { id: res.taskId, kind: 'monitor', command, ...described, tasksDir: null };
  }
  return null;
}

/**
 * For each background task of a watched loop, reads the output file Claude Code writes in the folder a hook named (#897): when it last printed, the exit code
 * its last line states and, with the option and a viewer on the Background tab, its newest output. It returns what it found and changes nothing: the caller
 * keeps it. Locally only: what is read stays in this process until a report carries it, and a report carries output only for a loop in `watchBackground`. No
 * folder known, no file, a link or a refusal is no output. A file that has not changed since it was read is not read again.
 */
export async function readBackground(fs: OutputFs, s: SessionState, backgroundOutput: boolean, now: number): Promise<{ id: string; patch: BgFilePatch }[]> {
  const out: { id: string; patch: BgFilePatch }[] = [];
  const dir = s.tasksDir;
  if (!dir) return out;
  const sep = dir.includes('\\') && !dir.includes('/') ? '\\' : '/';
  for (const t of s.bg) {
    // A task is read for any loop above its owner that is watched: its output shows in that loop's list too (#1242).
    const chain = chainOf(s, loopOf(t));
    if (!TASK_ID.test(t.id) || !chain.some((l) => s.watched.includes(l))) continue;
    const detail = backgroundOutput && chain.some((l) => s.watchedBackground.includes(l));
    if (t.settled && (!detail || t.output !== null)) continue;
    const file = `${dir}${sep}${t.id}.output`;
    const seen = await outputTimes(fs, file, dir);
    if (seen.ok && t.lastOutputAt !== null && Math.round(seen.mtimeMs) === t.lastOutputAt && (!detail || t.output !== null)) {
      if (t.exited && !t.settled) out.push({ id: t.id, patch: { settled: true } });
      continue;
    }
    const got = await readTail(fs, file, dir);
    if (!got.ok) {
      if (t.exited) out.push({ id: t.id, patch: { settled: true } });
      continue;
    }
    const code = exitCodeOf(got.text);
    const patch: BgFilePatch = { lastOutputAt: got.size > 0 ? Math.round(got.mtimeMs) : null, settled: t.exited || code !== null };
    if (code !== null) Object.assign(patch, { exited: true, exitCode: code, ...(t.exited ? {} : { endedAt: now }) });
    if (detail) Object.assign(patch, { output: withoutExitLine(got.text), outputCutAtStart: got.cutAtStart });
    out.push({ id: t.id, patch });
  }
  return out;
}
