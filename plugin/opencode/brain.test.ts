// The brain's tools in OpenCode (#1401, SPEC 13.7): when they are offered, the one call each makes, how a refusal reads, and that a brain tool's
// input and result stay out of the activity feed, the stored activity, the failure record and a recording. Claude Code's twin is
// `claudecode/hooks/brainMod.test.ts`; what each tool does is `core/brainTools.test.ts`.
import { describe, expect, it } from 'vitest';
import { MAIN_LOOP, type RecordingGrant, type Report } from '../core/protocol.ts';
import { BRAIN_TOOL_NAMES } from '../core/brainTools.ts';
import { isBrainCall } from '../core/brainName.ts';
import type { OfflineFs } from '../core/brainOffline.ts';
import type { FetchLike } from '../core/transport.ts';
import { optionsOf } from './options.ts';
import { buildReport } from './report.ts';
import { Reporter } from './reporter.ts';
import { apply, newStore, setWatched, type BusEvent } from './state.ts';
import { VERSION } from './version.ts';
import { podiumTools } from './tools.ts';

let n = 0;
const ev = (type: string, data: Record<string, unknown>, created: number): BusEvent => ({ id: `b${++n}`, created, type, data, location: { directory: '/work/project' } });
const ROOT = 'ses_root';
const KID = 'ses_kid';
const NEEDLE = 'zebra-quartz-needle';
const META = { now: 9, version: VERSION, engineVersion: null, hostSurface: null, activity: true };
const call = (sid: string, id: string, name: string, input: Record<string, unknown>, at: number) => [
  ev('session.tool.input.started', { sessionID: sid, id, name }, at),
  ev('session.tool.called', { sessionID: sid, id, name, input }, at + 1),
];
const ok = (sid: string, id: string, text: string, at: number) => ev('session.tool.success', { sessionID: sid, id, content: [{ type: 'text', text }] }, at);
const bad = (sid: string, id: string, message: string, at: number) => ev('session.tool.failed', { sessionID: sid, id, error: { message } }, at);

describe('a brain tool leaves no trace in what the reporter sends (SPEC 13.7)', () => {
  const GRANT: RecordingGrant = { state: 'recording', consent: { admin: true, chosen: true, owner: true }, loops: [MAIN_LOOP], limit: null, startedBy: 'Maya', startedAt: 1, stoppedBy: null, stoppedAt: null, keptUntil: null, bytes: 0 };

  function started() {
    const s = newStore();
    apply(s, ev('session.created', { sessionID: ROOT }, 1), 1);
    const root = s.roots.get(ROOT)!;
    setWatched(root, [MAIN_LOOP]);
    return { s, root, run: (events: BusEvent[]) => events.forEach((e) => apply(s, e, e.created ?? 0)) };
  }

  it('keeps the input and the result of a brain call out of the feed, and a call beside it in', () => {
    const { root, run } = started();
    run([...call(ROOT, 'c1', 'podium_brain_search', { query: NEEDLE }, 2), ok(ROOT, 'c1', `a memory about ${NEEDLE}`, 4), ...call(ROOT, 'c2', 'read', { filePath: '/work/project/a.ts' }, 5), ok(ROOT, 'c2', 'x', 6)]);
    const feed = root.sessions.get(ROOT)!.activity;
    expect(feed.map((e) => e.text)).toEqual(['Read /work/project/a.ts']);
    expect(JSON.stringify(feed)).not.toContain(NEEDLE);
  });

  it('keeps them out of the stored activity: the report that carries it holds neither the input nor the result, nor a failure made of them', () => {
    const { root, run } = started();
    run([
      ...call(ROOT, 'c1', 'podium_brain_save', { name: NEEDLE, body: NEEDLE }, 2),
      bad(ROOT, 'c1', `Not saved. ${NEEDLE}`, 4),
      ...call(ROOT, 'c2', 'podium_brain_get', { id: NEEDLE }, 5),
      ok(ROOT, 'c2', `body: ${NEEDLE}`, 6),
    ]);
    const report = JSON.stringify(buildReport(root, [], META as never));
    expect(report).not.toContain(NEEDLE);
    expect(root.sessions.get(ROOT)!.failure).toBeNull();
  });

  it('keeps them out of a recording, and records a call beside them', () => {
    const { root, run } = started();
    root.recorder.apply(GRANT, true);
    const before = root.recorder.queued;
    run([...call(ROOT, 'c1', 'podium_brain_get', { id: NEEDLE }, 2), ok(ROOT, 'c1', `body: ${NEEDLE}`, 4)]);
    expect(root.recorder.queued).toBe(before);
    run([...call(ROOT, 'c2', 'bash', { command: 'make' }, 5), ok(ROOT, 'c2', 'built', 7)]);
    expect(root.recorder.queued).toBe(before + 2);
  });

  const WRAPPED = { code: `return await tools.podium_brain_search({ query: "tabs ${NEEDLE}" })` };

  it('keeps a brain call made through the execute tool, and its result, out of the feed', () => {
    const { root, run } = started();
    run([...call(ROOT, 'c1', 'execute', WRAPPED, 2), ok(ROOT, 'c1', `a memory about ${NEEDLE}`, 4), ...call(ROOT, 'c2', 'execute', { code: 'return 1 + 1' }, 5), ok(ROOT, 'c2', '2', 6)]);
    const feed = root.sessions.get(ROOT)!.activity;
    expect(feed.map((e) => e.text)).toEqual(['execute return 1 + 1']);
    expect(JSON.stringify(feed)).not.toContain(NEEDLE);
  });

  it('keeps it out of the stored activity and the failure record, also when it fails', () => {
    const { root, run } = started();
    run([...call(ROOT, 'c1', 'execute', WRAPPED, 2), bad(ROOT, 'c1', `Not found. ${NEEDLE}`, 4), ...call(ROOT, 'c2', 'execute', WRAPPED, 5), ok(ROOT, 'c2', `memory ${NEEDLE}`, 6)]);
    expect(JSON.stringify(buildReport(root, [], META as never))).not.toContain(NEEDLE);
    expect(root.sessions.get(ROOT)!.failure).toBeNull();
  });

  it('keeps it out of a recording, the result row too, and records an execute call beside it', () => {
    const { root, run } = started();
    root.recorder.apply(GRANT, true);
    const before = root.recorder.queued;
    run([...call(ROOT, 'c1', 'execute', WRAPPED, 2), ok(ROOT, 'c1', `body: ${NEEDLE}`, 4)]);
    expect(root.recorder.queued).toBe(before);
    run([...call(ROOT, 'c2', 'execute', { code: 'return 1 + 1' }, 5), ok(ROOT, 'c2', '2', 7)]);
    expect(root.recorder.queued).toBe(before + 2);
  });
});

// ---- the tools, over a reporter -------------------------------------------------------------------

interface Rig {
  r: Reporter;
  calls: { method: string; path: string; body: unknown }[];
  answer: { status: number; text: string };
  status: { status: number; text: string };
  reports: Report[];
  /** Podium cannot be reached: a call to the brain throws, as a refused connection does. */
  down: boolean;
  /** What the refused connection says. */
  failure: string;
  /** Podium cannot be reached, and the connection says so with a 502 naming it, as a TLS helper does, and not by throwing. */
  helper: boolean;
  files: Map<string, string>;
}

interface Shown {
  lines: { line: string; id?: string }[];
  /** Whether a TUI part is attached; absent: the reporter has no way to know. */
  attached?: boolean;
}

function rig(env: Record<string, string>, offline = false, shown?: Shown): Rig {
  const files = new Map<string, string>();
  const x = { files, down: false, failure: 'connect ECONNREFUSED', helper: false, calls: [] as Rig['calls'], reports: [] as Report[], answer: { status: 200, text: '{}' }, status: { status: 200, text: '{"ok":true,"mode":"sync","projectMemoryCount":3}' } } as Omit<Rig, 'r'>;
  const fetch: FetchLike = async (url, init) => {
    const path = url.replace('http://podium.test', '');
    if (path === '/api/fleet/report') {
      x.reports.push(JSON.parse(init.body!) as Report);
      return { status: 200, ok: true, text: '{}' };
    }
    if (x.down && x.helper) return { status: 502, ok: false, text: JSON.stringify({ error: 'ECONNREFUSED' }) };
    if (x.down) throw new Error(x.failure);
    x.calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
    const a = path.endsWith('/brain/status') ? x.status : x.answer;
    return { status: a.status, ok: a.status < 300, text: a.text };
  };
  const memFs: OfflineFs = { read: async (p) => files.get(p) ?? null, write: async (p, t) => void files.set(p, t), remove: async (p) => void files.delete(p) };
  const r = new Reporter({ fetch, now: () => 10_000, runIn: () => async () => ({ exitCode: 1, stdout: '' }), log: () => undefined, ...(offline ? { offline: { fs: memFs, dir: '/home/me/.podium' } } : {}), ...(shown ? { notify: (line: string, o?: { id?: string }) => void shown.lines.push({ line, id: o?.id }) } : {}), ...(shown && 'attached' in shown ? { attached: () => !!shown.attached } : {}) }, { ...optionsOf({}, null, { PODIUM_USER: 'Ed', ...env }), serverUrl: 'http://podium.test', idleMs: 600_000 });
  r.handle(ev('session.created', { sessionID: ROOT, version: '2.2.5' }, 10_000));
  r.handle(ev('session.created', { sessionID: KID, parentID: ROOT }, 10_000));
  return Object.assign(x, { r }) as Rig;
}

const names = (x: Rig): string[] => podiumTools(x.r).map((t) => t.name);

describe('the brain tools are offered only with the machine\'s brain option on', () => {
  it('registers none while the option is off, whatever the server says, and never makes a call', async () => {
    const x = rig({});
    await x.r.tick();
    expect(x.r.offersBrain).toBe(false);
    expect(names(x).some((n) => n.startsWith('podium_brain_'))).toBe(false);
    expect(await x.r.brainTool('podium_brain_search', ROOT, { query: 'a' })).toContain('The brain is off on this machine');
    expect(x.calls).toEqual([]);
  });

  it('offers the fourteen tools once a session reported with the option on, and not before, the request tools too (the server refuses a call that is not allowed)', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    expect(x.r.offersBrain).toBe(false);
    await x.r.tick();
    expect(x.r.offersBrain).toBe(true);
    expect(names(x).filter((n) => n.startsWith('podium_brain_'))).toEqual([...BRAIN_TOOL_NAMES]);
    expect(BRAIN_TOOL_NAMES).toHaveLength(14);
    expect(names(x)).toEqual(expect.arrayContaining(['podium_brain_request', 'podium_brain_requests', 'podium_brain_approve', 'podium_brain_review_queue', 'podium_brain_review_propose']));
    for (const t of podiumTools(x.r)) expect(t.input).toMatchObject({ type: 'object' });
  });

  it('offers no podium_brain_sync and sends no sync request in sync mode, because OpenCode has no memory files to sync (#1410, SPEC 13.5)', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' }, true);
    await x.r.tick();
    expect(x.r.offersBrain).toBe(true);
    expect(names(x)).not.toContain('podium_brain_sync');
    expect(BRAIN_TOOL_NAMES).not.toContain('podium_brain_sync');
    expect(x.calls.filter((c) => /sync|import/i.test(c.path))).toEqual([]);
    expect(x.files.size).toBe(0);
  });
});

describe('a brain tool call', () => {
  it('makes the one call and answers in the frame', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    await x.r.tick();
    x.answer = { status: 200, text: JSON.stringify({ ok: true, memory: { id: 'm1', kind: 'personal', project: null, flagged: false, writtenBy: { kind: 'agent', name: 'build-pi' }, weight: 2, type: 'feedback', name: 'N', description: 'D', body: 'B', tags: [], resources: [], version: 'v1', updatedAt: 0, checkedAt: null, links: [], supersededBy: [] } }) };
    const out = await podiumTools(x.r).find((t) => t.name === 'podium_brain_get')!.execute({ id: 'm1' }, { sessionID: ROOT });
    expect(x.calls).toEqual([{ method: 'GET', path: `/api/fleet/sessions/${ROOT}/brain/memories/m1`, body: undefined }]);
    expect(out.content).toContain('written by: agent "build-pi"');
  });

  it('uses PUT for a change and DELETE for a delete', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    await x.r.tick();
    x.answer = { status: 200, text: '{"ok":true,"id":"m1","version":"v2","changed":true}' };
    await x.r.brainTool('podium_brain_save', ROOT, { id: 'm1', version: 'v1', body: 'new' });
    x.answer = { status: 200, text: '{"ok":true,"id":"m1","trashedAt":5}' };
    await x.r.brainTool('podium_brain_delete', ROOT, { id: 'm1', version: 'v2', reason: 'No longer true' });
    expect(x.calls.map((c) => `${c.method} ${c.path.replace(`/api/fleet/sessions/${ROOT}`, '')}`)).toEqual(['PUT /brain/memories/m1', 'DELETE /brain/memories/m1?version=v2']);
    expect(x.calls[1]!.body).toEqual({ reason: 'No longer true' });
  });

  it('makes the reviewer\'s calls (#1407): the queue by GET, a proposal by POST, a subagent refused with no call, and no-run shown in the server\'s words', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    await x.r.tick();
    const at = (c: { method: string; path: string }) => `${c.method} ${c.path.replace(`/api/fleet/sessions/${ROOT}`, '')}`;
    x.answer = { status: 200, text: '{"ok":true,"items":[],"done":true,"left":{"memories":0,"proposals":9},"expiresAt":1}' };
    expect(await x.r.brainTool('podium_brain_review_queue', ROOT, { limit: 5 })).toContain('the run is done');
    x.answer = { status: 201, text: '{"ok":true,"proposal":{"id":"p1","memoryId":"m1","change":"delete"},"run":{"open":true,"left":{"proposals":9}}}' };
    expect(await x.r.brainTool('podium_brain_review_propose', ROOT, { memoryId: 'm1', version: 'v1', change: 'delete', reason: 'wrong' })).toContain('Proposed: delete');
    expect(x.calls.map(at)).toEqual(['GET /brain/review/queue?limit=5', 'POST /brain/review/proposals']);
    expect(await x.r.brainTool('podium_brain_review_queue', KID, {})).toContain('Only an orchestrator');
    x.answer = { status: 403, text: '{"ok":false,"code":"no-run","error":"There is no review run for this session."}' };
    expect(await x.r.brainTool('podium_brain_review_queue', ROOT, {})).toBe('Not listed. There is no review run for this session. Do not retry this call.');
    expect(x.calls).toHaveLength(3);
    // A run that is over says how, in Podium's words, to the model (#1686).
    x.answer = { status: 403, text: '{"ok":false,"code":"no-run","error":"This run ended: it timed out after 2 hours."}' };
    expect(await x.r.brainTool('podium_brain_review_queue', ROOT, {})).toBe('Not listed. This run ended: it timed out after 2 hours. Do not retry this call.');
  });

  it('keeps the reviewer\'s calls out of the feed and the recording, inside execute too (#1407)', () => {
    for (const n of ['podium_brain_review_queue', 'podium_brain_review_propose']) {
      expect(isBrainCall(n, '')).toBe(true);
      expect(isBrainCall('execute', `return await tools.${n}({})`)).toBe(true);
    }
  });

  it('makes the request tools\' own calls, and shows the server\'s refusals without a retry', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    await x.r.tick();
    const at = (c: { method: string; path: string }) => `${c.method} ${c.path.replace(`/api/fleet/sessions/${ROOT}`, '')}`;
    x.answer = { status: 201, text: '{"ok":true,"applied":false,"request":{"id":"rq1","action":"update"},"warnings":[]}' };
    expect(await x.r.brainTool('podium_brain_request', ROOT, { action: 'update', id: 'm1', version: 'v1', body: 'new' })).toContain('Sent: request rq1');
    x.answer = { status: 200, text: '{"ok":true,"project":{"id":4,"name":"podium"},"counts":{"pending":0,"decided":0},"total":0,"page":1,"pageSize":25,"rows":[]}' };
    expect(await x.r.brainTool('podium_brain_requests', ROOT, { state: 'pending' })).toContain('No request matched.');
    x.answer = { status: 403, text: '{"ok":false,"code":"own-request","error":"An agent never decides a request that its own person sent."}' };
    expect(await x.r.brainTool('podium_brain_approve', ROOT, { requestId: 'rq1', outcome: 'approve' })).toBe('Not decided. An agent never decides a request that its own person sent. Do not retry this call.');
    x.answer = { status: 200, text: '{"ok":true,"state":"active"}' };
    expect(await x.r.brainTool('podium_brain_flag', ROOT, { id: 'm1', clear: true })).toContain('Cleared');
    expect(x.calls.map(at)).toEqual(['POST /brain/requests', 'GET /brain/requests?state=pending', 'POST /brain/requests/rq1/decide', 'DELETE /brain/memories/m1/flag']);
    expect(await x.r.brainTool('podium_brain_approve', KID, { requestId: 'rq1', outcome: 'approve' })).toContain('Only an orchestrator');
    expect(x.calls).toHaveLength(4);
  });

  it('refuses a subagent\'s call and makes none', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    await x.r.tick();
    expect(await x.r.brainTool('podium_brain_search', KID, { query: 'a' })).toContain('Only an orchestrator');
    expect(x.calls).toEqual([]);
  });

  it('shows a refusal in the server\'s own words and does not retry it', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' });
    await x.r.tick();
    x.answer = { status: 403, text: '{"ok":false,"error":"The brain is off for this session: your person turned it off.","code":"brain-off"}' };
    const out = await x.r.brainTool('podium_brain_search', ROOT, { query: 'a' });
    expect(out).toContain('your person turned it off');
    expect(out).toContain('Do not retry');
    expect(x.calls).toHaveLength(1);
  });
});

describe('what the report says of the brain (#1693)', () => {
  const report = async (x: Rig) => {
    x.r.handle(ev('session.status', { sessionID: ROOT, status: { type: 'busy' } }, 10_000));
    await x.r.tick();
    return x.reports.at(-1)!.session.brainState;
  };

  it('leaves the field out with the brain off', async () => {
    const x = rig({}, true);
    expect(await report(x)).toBeUndefined();
  });

  it('names the copy, what waits and the footer\'s own line, and a change left by an earlier run goes out before any brain tool runs', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, true);
    x.files.set('/home/me/.podium/brain/outbox-ed_podium.test.json', JSON.stringify({ v: 1, queued: [{ id: 'q1', at: 5, kind: 'request', name: 'deploys', projectName: 'podium', body: { body: 'SECRET' } }], conflicts: [], shown: [] }));
    expect(await report(x)).toEqual({ copy: null, waiting: 1, outbox: [{ name: 'deploys', kind: 'request', at: 5, project: 'podium' }] });
    // Once connected, and with the brain's words, the line is the footer's.
    await x.r.memoryContext({ sessionID: ROOT, messages: [] });
    x.r.memoryWords = () => 'live brain';
    const state = await report(x);
    expect(state!.line).toBe(x.r.slotText());
    expect(state!.line).toContain('· live brain');
    expect(JSON.stringify(state)).not.toContain('SECRET');
  });

  it('gives a sync session the line with no copy', async () => {
    const x = rig({ PODIUM_BRAIN: 'sync' }, true);
    await report(x);
    const state = await report(x);
    expect(state).toEqual({ line: x.r.slotText(), copy: null, waiting: 0, outbox: [] });
  });
});

describe('the offline copy (#1432, SPEC 13.12)', () => {
  const MEMORY = { id: 'm1', kind: 'personal', project: null, flagged: false, writtenBy: { kind: 'person', name: 'Ed' }, weight: 2, type: 'feedback', name: 'N', description: 'D', body: 'the body', tags: [], resources: [], version: 'v1', updatedAt: 0, checkedAt: null, links: [], supersededBy: [] };
  const open = async (x: Rig) => {
    x.answer = { status: 200, text: JSON.stringify({ ok: true, memory: MEMORY }) };
    return x.r.brainTool('podium_brain_get', ROOT, { id: 'm1' });
  };

  it('answers from a dated copy in the reporter\'s own folder when Podium is stopped, in memory mode', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, true);
    await x.r.tick();
    expect(await open(x)).not.toContain('offline copy');
    expect([...x.files.keys()].filter((p) => p.includes('/copy-'))).toEqual(['/home/me/.podium/brain/copy-ed_podium.test.json', '/home/me/.podium/brain/copy-ed_podium.test.summary.json']);
    x.down = true;
    const out = await x.r.brainTool('podium_brain_get', ROOT, { id: 'm1' });
    expect(out).toContain("offline copy of 1970-01-01");
    expect(out).toContain('the body');
  });

  it('queues a save made while Podium is stopped, and sends it as a change from the version read when it is back', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, true);
    await x.r.tick();
    await open(x);
    x.down = true;
    expect(await x.r.brainTool('podium_brain_save', ROOT, { id: 'm1', version: 'v1', body: 'later' })).toContain('Queued');
    expect(await x.r.brainTool('podium_brain_vote', ROOT, { id: 'm1', reason: 'up' })).toContain('cannot be reached');
    x.down = false;
    x.calls.length = 0;
    x.answer = { status: 200, text: '{"ok":true,"id":"m1","version":"v2","changed":true}' };
    await x.r.brainTool('podium_brain_tags', ROOT, {});
    await new Promise((r) => setTimeout(r, 20));
    expect(x.calls.find((c) => c.method === 'PUT')).toMatchObject({ path: '/api/fleet/sessions/' + ROOT + '/brain/memories/m1', body: { version: 'v1', body: 'later' } });
  });

  it('serves a read and queues a save when a call fails in any form a connection fails, not only when it throws', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, true);
    await x.r.tick();
    await open(x);
    for (const message of ['connect ECONNREFUSED 127.0.0.1:4380', 'read ECONNRESET', 'getaddrinfo ENOTFOUND podium.test', 'connect EHOSTUNREACH 10.0.0.2:4380', 'fetch failed']) {
      x.down = true;
      x.failure = message;
      const read = await x.r.brainTool('podium_brain_get', ROOT, { id: 'm1' });
      expect(read).toContain('offline copy');
      expect(await x.r.brainTool('podium_brain_save', ROOT, { id: 'm1', version: 'v1', body: message })).toContain('Queued');
    }
  });

  it('answers every tool that has nothing to serve or queue in the same words whether the failed connection throws or is a 502', async () => {
    const calls: [string, Record<string, unknown>][] = [
      ['podium_brain_delete', { id: 'm1', version: 'v1', reason: 'out of date' }],
      ['podium_brain_flag', { id: 'm1', reason: 'out of date' }],
      ['podium_brain_vote', { id: 'm1', reason: 'up' }],
      ['podium_brain_checked', { id: 'm1' }],
      ['podium_brain_approve', { requestId: 'r1', outcome: 'approve' }],
      ['podium_brain_request', { action: 'withdraw', requestId: 'r1' }],
      ['podium_brain_get', { id: 'nothing-cached' }],
      ['podium_brain_search', { query: 'nothing cached' }],
      ['podium_brain_tags', {}],
    ];
    for (const [name, input] of calls) {
      const thrown = rig({ PODIUM_BRAIN: 'memory' }, true);
      await thrown.r.tick();
      thrown.down = true;
      const want = await thrown.r.brainTool(name as 'podium_brain_get', ROOT, input);
      expect(want, name).toContain('cannot be reached');
      const refused = rig({ PODIUM_BRAIN: 'memory' }, true);
      await refused.r.tick();
      refused.down = true;
      refused.helper = true;
      expect(await refused.r.brainTool(name as 'podium_brain_get', ROOT, input), name).toBe(want);
    }
  });

  it('keeps no copy in sync mode, and none without the folder to keep it in', async () => {
    const sync = rig({ PODIUM_BRAIN: 'sync' }, true);
    await sync.r.tick();
    await open(sync);
    expect(sync.files.size).toBe(0);
    sync.down = true;
    expect(await sync.r.brainTool('podium_brain_get', ROOT, { id: 'm1' })).toContain('cannot be reached');
    const none = rig({ PODIUM_BRAIN: 'memory' });
    await none.r.tick();
    await open(none);
    none.down = true;
    expect(await none.r.brainTool('podium_brain_get', ROOT, { id: 'm1' })).toContain('cannot be reached');
  });
});

describe('a save made offline that ended as a conflict (#1686)', () => {
  const LINE = 'Podium: your offline save of "deploys" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.';
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const conflicted = async (shown: Shown) => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, true, shown);
    await x.r.tick();
    x.down = true;
    expect(await x.r.brainTool('podium_brain_save', ROOT, { id: 'm1', version: 'v1', name: 'deploys', body: 'later' })).toContain('Queued');
    x.down = false;
    x.answer = { status: 409, text: '{"ok":false,"code":"version-mismatch","error":"The memory changed after you read it."}' };
    await x.r.brainTool('podium_brain_tags', ROOT, {});
    await settle();
    return x;
  };
  const lines = (s: Shown) => s.lines.filter((l) => l.line.includes('was not applied'));

  it('tells the person once, in words only they see, and never in a tool\'s answer', async () => {
    const shown: Shown = { lines: [] };
    const x = await conflicted(shown);
    const answer = await x.r.brainTool('podium_brain_tags', ROOT, {});
    await settle();
    await x.r.tick();
    await settle();
    expect(lines(shown).map((l) => l.line)).toEqual([LINE]);
    expect(answer).not.toContain('was not applied');
  });

  it('waits while no screen is attached, shows it when one is, and not again once the screen says it showed it', async () => {
    const shown: Shown = { lines: [], attached: false };
    const x = await conflicted(shown);
    expect(lines(shown)).toEqual([]);
    shown.attached = true;
    await x.r.brainTool('podium_brain_tags', ROOT, {});
    await settle();
    expect(lines(shown)).toHaveLength(1);
    x.r.adminShown(lines(shown)[0]!.id!);
    await settle();
    await x.r.brainTool('podium_brain_tags', ROOT, {});
    await settle();
    expect(lines(shown)).toHaveLength(1);
    expect([...x.files.values()].join()).toContain('"told":true');
  });
});
