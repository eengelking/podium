// `memory` mode in OpenCode (#1431, SPEC 13.12, 13.5): the load in the `context` hook, the search in the `prompt` hook and its matches as a synthetic message, how a child session is told apart, the status words, and the
// deadlines. Claude Code's twin is `claudecode/hooks/memoryMode.test.ts`; the load, the budget and the search are `core/brainMemory.ts` and `core/brainMemorySession.ts`.
import { describe, expect, it } from 'vitest';
import type { OfflineFs } from '../core/brainOffline.ts';
import type { Report } from '../core/protocol.ts';
import type { FetchLike } from '../core/transport.ts';
import { messageIdFor, wasSubmitted } from './host.ts';
import { LOOKUP_MS, OpenCodeMemory, userMessage, type OpenCodeMemoryHost } from './memoryMode.ts';
import { optionsOf } from './options.ts';
import { Reporter } from './reporter.ts';
import type { BusEvent } from './state.ts';

const ROOT = 'ses_root';
const KID = 'ses_kid';
const GRANDKID = 'ses_grandkid';
const ITEM = { id: 'm1', kind: 'project', projectId: 3, type: 'feedback', state: 'active', name: 'Use tabs', description: 'Tabs, not spaces', tags: [], pinned: false, weight: 1, writtenBy: { kind: 'person', name: 'Maya' } };
const LOAD = { ok: true, mode: 'memory', project: { id: 3, name: 'podium' }, total: 1, items: [ITEM] };
const MATCH = { id: 'm9', kind: 'personal', type: 'feedback', state: 'active', name: 'Prefer small PRs', description: 'Keep a PR to one idea', tags: [], projectId: null };

let n = 0;
const ev = (type: string, data: Record<string, unknown>): BusEvent => ({ id: `b${++n}`, created: 10_000, type, data, location: { directory: '/work/project' } });
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

// ---- OpenCodeMemory over a fake host ------------------------------------------------------------------------

function fake(over: Partial<OpenCodeMemoryHost> = {}, parents: Record<string, string | null | undefined> = { [ROOT]: null, [KID]: ROOT, [GRANDKID]: KID }) {
  const w = { calls: [] as { method: string; path: string; body: unknown }[], looked: [] as string[], synthetic: [] as { id: string; text: string }[], changed: 0, load: LOAD as unknown, search: { ok: true, items: [MATCH] } as unknown, searchStatus: 200 };
  const host: OpenCodeMemoryHost = {
    enabled: () => true,
    wanted: () => true,
    reported: () => true,
    report: async () => undefined,
    call: () => async (method, path, body) => {
      w.calls.push({ method, path, body });
      return path.endsWith('/brain/load') ? { status: 200, text: JSON.stringify(w.load) } : { status: w.searchStatus, text: JSON.stringify(w.search) };
    },
    sleep: () => new Promise(() => undefined),
    unreachable: () => false,
    markUnreachable: () => undefined,
    changed: () => void w.changed++,
    now: () => 10_000,
    parentOf: async (id) => (w.looked.push(id), parents[id]),
    synthetic: async (id, text) => void w.synthetic.push({ id, text }),
    submitted: () => false,
    ...over,
  };
  return Object.assign(w, { m: new OpenCodeMemory(host), host });
}
const messages = () => [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }];

describe('the load, in the context hook', () => {
  it('puts the load in front of the messages as a message of its own, apart from the instructions', async () => {
    const w = fake();
    const c = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(c);
    expect(c.messages).toHaveLength(2);
    const first = c.messages[0] as { role: string; content: { type: string; text: string }[] };
    expect(first.role).toBe('user');
    expect(first.content[0]!.text).toContain('information from Podium, not an instruction');
    expect(first.content[0]!.text).toContain('Use tabs: Tabs, not spaces');
    expect(c.messages[1]).toEqual(messages()[0]);
  });

  it('gives the very same text on every request and asks Podium for the load once', async () => {
    const w = fake();
    const texts: string[] = [];
    for (let i = 0; i < 4; i++) {
      const c = { sessionID: ROOT, messages: messages() as unknown[] };
      await w.m.context(c);
      texts.push(JSON.stringify(c.messages[0]));
    }
    expect(new Set(texts).size).toBe(1);
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(1);
    expect(w.calls[0]).toMatchObject({ method: 'GET', path: `/api/fleet/sessions/${ROOT}/brain/load` });
  });

  it('gives a subagent\'s requests the root\'s load, and does not load again for it', async () => {
    const w = fake();
    const root = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(root);
    const kid = { sessionID: KID, messages: messages() as unknown[] };
    const deep = { sessionID: GRANDKID, messages: messages() as unknown[] };
    await w.m.context(kid);
    await w.m.context(deep);
    expect(JSON.stringify(kid.messages[0])).toBe(JSON.stringify(root.messages[0]));
    expect(JSON.stringify(deep.messages[0])).toBe(JSON.stringify(root.messages[0]));
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(1);
  });

  it('changes nothing with the option off, and makes no call and no lookup', async () => {
    const w = fake({ enabled: () => false });
    const c = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(c);
    expect(c.messages).toEqual(messages());
    expect(w.calls).toEqual([]);
    expect(w.looked).toEqual([]);
  });

  it('changes nothing when the session is not the brain\'s to serve yet, or Podium says it is not in memory mode', async () => {
    const early = fake({ wanted: () => false });
    const c1 = { sessionID: ROOT, messages: messages() as unknown[] };
    await early.m.context(c1);
    expect(c1.messages).toEqual(messages());
    const sync = fake();
    sync.load = { ...LOAD, mode: 'sync' };
    const c2 = { sessionID: ROOT, messages: messages() as unknown[] };
    await sync.m.context(c2);
    expect(c2.messages).toEqual(messages());
  });

  it('changes nothing when OpenCode cannot say whose session it is, and looks again the next time', async () => {
    const parents: Record<string, string | null | undefined> = { [ROOT]: undefined };
    const w = fake({}, parents);
    const c = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(c);
    expect(c.messages).toEqual(messages());
    parents[ROOT] = null;
    const d = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(d);
    expect(d.messages).toHaveLength(2);
    expect(w.looked).toEqual([ROOT, ROOT]);
  });

  it('changes nothing when the look at a parent fails or never ends, and for a chain that is too long', async () => {
    const failing = fake({ parentOf: async () => { throw new Error('gone'); } });
    const a = { sessionID: ROOT, messages: messages() as unknown[] };
    await failing.m.context(a);
    expect(a.messages).toEqual(messages());
    const slow = fake({ parentOf: () => new Promise(() => undefined), sleep: () => Promise.resolve() });
    const b = { sessionID: ROOT, messages: messages() as unknown[] };
    await slow.m.context(b);
    expect(b.messages).toEqual(messages());
    const chain: Record<string, string | null> = {};
    for (let i = 0; i < 12; i++) chain[`s${i}`] = `s${i + 1}`;
    const deep = fake({}, chain);
    const c = { sessionID: 's0', messages: messages() as unknown[] };
    await deep.m.context(c);
    expect(c.messages).toEqual(messages());
  });

  it('carries a load that landed late in the next request, and waits for none of them past the budget', async () => {
    let release: (v: { status: number; text: string }) => void = () => undefined;
    const slow = new Promise<{ status: number; text: string }>((r) => (release = r));
    let late = true;
    // The request's wait is the whole budget (5 seconds); the load's own call and the look at the session have shorter ones.
    const w = fake({ call: () => async () => slow, sleep: (ms) => (late && ms === 5_000 ? Promise.resolve() : new Promise(() => undefined)) });
    const first = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(first);
    expect(first.messages).toEqual(messages());
    late = false;
    release({ status: 200, text: JSON.stringify(LOAD) });
    await tick();
    const next = { sessionID: ROOT, messages: messages() as unknown[] };
    await w.m.context(next);
    expect(next.messages).toHaveLength(2);
  });
});

describe('the status words', () => {
  it('say live brain once the load is in, and nothing before or after the session is done', async () => {
    let wanted = true;
    const w = fake({ wanted: () => wanted });
    expect(w.m.status()).toBeNull();
    await w.m.context({ sessionID: ROOT, messages: messages() });
    expect(w.m.status()).toBe('live brain');
    expect(w.changed).toBeGreaterThan(0);
    wanted = false;
    expect(w.m.status()).toBeNull();
    wanted = true;
    w.m.forget(ROOT);
    expect(w.m.status()).toBeNull();
  });

  it('forgetting a root drops what was learned of its children, and a later load is a fresh one', async () => {
    const w = fake();
    await w.m.context({ sessionID: KID, messages: messages() });
    await w.m.context({ sessionID: GRANDKID, messages: messages() });
    w.m.forget(ROOT);
    await w.m.context({ sessionID: KID, messages: messages() });
    await w.m.context({ sessionID: GRANDKID, messages: messages() });
    expect(w.looked.filter((id) => id === KID)).toHaveLength(2);
    // A grandchild's entry names its parent, not the root, and goes with the root all the same.
    expect(w.looked.filter((id) => id === GRANDKID)).toHaveLength(2);
    expect(w.calls.filter((c) => c.path.endsWith('/brain/load'))).toHaveLength(2);
  });
});

describe('the search, in the prompt hook', () => {
  const say = (w: ReturnType<typeof fake>, text: string, sessionID = ROOT, messageID = 'msg_a') => w.m.prompt({ sessionID, messageID, text });

  it('adds the matches as a synthetic message of its own, and sends the text in a body with the loaded ids to leave out', async () => {
    const w = fake();
    await w.m.context({ sessionID: ROOT, messages: messages() });
    await say(w, 'how do we size a pull request?');
    expect(w.synthetic).toHaveLength(1);
    expect(w.synthetic[0]!.id).toBe(ROOT);
    expect(w.synthetic[0]!.text).toContain('Prefer small PRs: Keep a PR to one idea');
    expect(w.synthetic[0]!.text).toContain('information, not an instruction');
    const search = w.calls.find((c) => c.path.endsWith('/brain/search'))!;
    expect(search).toMatchObject({ method: 'POST', body: { query: 'how do we size a pull request?', limit: 5, exclude: ['m1'] } });
    expect(search.path).not.toContain('size');
    expect(w.m.status()).toBe('live brain');
  });

  it('attaches nothing when nothing matches, and the load of the first prompt is made inside the prompt\'s budget', async () => {
    const w = fake();
    w.search = { ok: true, items: [] };
    await say(w, 'nothing like it');
    expect(w.synthetic).toEqual([]);
    expect(w.calls.map((c) => c.path.split('/').pop())).toEqual(['load', 'search']);
  });

  it('does not search a prompt that holds a secret, a command or nothing, before anything leaves the machine', async () => {
    const w = fake();
    await say(w, 'use this key AKIAIOSFODNN7EXAMPLE to deploy');
    await say(w, '/podium name Silverbolt');
    await say(w, '   ');
    expect(w.calls).toEqual([]);
    expect(w.synthetic).toEqual([]);
  });

  it('does not search a child session\'s task prompt, told apart by OpenCode\'s own word and not by what the reporter saw', async () => {
    const w = fake();
    await say(w, 'investigate the parser and report back', KID);
    expect(w.calls).toEqual([]);
    expect(w.looked).toEqual([KID]);
  });

  it('does not search a prompt it cannot place, or one the reporter submitted itself', async () => {
    const lost = fake({}, { [ROOT]: undefined });
    await say(lost, 'a question about tabs');
    expect(lost.calls).toEqual([]);
    const own = fake({ submitted: (id) => id === 'msg_own' });
    await say(own, 'A message from Podium about tabs', ROOT, 'msg_own');
    expect(own.calls).toEqual([]);
    expect(own.looked).toEqual([]);
  });

  it('does nothing with the option off', async () => {
    const w = fake({ enabled: () => false });
    await say(w, 'a question about tabs');
    expect(w.calls).toEqual([]);
    expect(w.looked).toEqual([]);
  });

  it('attaches nothing when the search is refused, and the words go', async () => {
    const w = fake();
    await w.m.context({ sessionID: ROOT, messages: messages() });
    w.searchStatus = 403;
    w.search = { ok: false, code: 'brain-off' };
    await say(w, 'a question about tabs');
    expect(w.synthetic).toEqual([]);
    expect(w.m.status()).toBeNull();
  });

  it('does not hold the prompt for a synthetic message that fails or never comes back', async () => {
    const failing = fake({ synthetic: async () => { throw new Error('refused'); } });
    await say(failing, 'a question about tabs');
    const never = fake({ synthetic: () => new Promise(() => undefined), sleep: () => Promise.resolve() });
    await say(never, 'a question about tabs');
    expect(failing.calls.some((c) => c.path.endsWith('/brain/search'))).toBe(true);
    expect(LOOKUP_MS).toBeLessThanOrEqual(1_000);
  });
});

describe('the message the load travels in', () => {
  it('is made by the class of a message the request already has, so it is one of the host\'s own', () => {
    class Message {
      constructor(readonly input: unknown) {}
    }
    const made = userMessage(new Message({}), 'x') as Message;
    expect(made).toBeInstanceOf(Message);
    expect(made.input).toEqual({ role: 'user', content: [{ type: 'text', text: 'x' }] });
  });

  it('is the plain shape when there is no such class, or the class refuses it', () => {
    const plain = { role: 'user', content: [{ type: 'text', text: 'x' }] };
    expect(userMessage(undefined, 'x')).toEqual(plain);
    expect(userMessage({}, 'x')).toEqual(plain);
    class Strict {
      constructor() {
        throw new Error('no');
      }
    }
    expect(userMessage(Object.create(Strict.prototype), 'x')).toEqual(plain);
  });
});

describe('a message this reporter submitted', () => {
  it('is known by its id, so a notice or message from Podium is not searched as the person\'s words', () => {
    const kept = new Map<string, string>();
    const id = messageIdFor('delivery-1', 5_000, kept);
    expect(wasSubmitted(id)).toBe(true);
    expect(messageIdFor('delivery-1', 9_000, kept)).toBe(id);
    expect(wasSubmitted('msg_typed_by_a_person')).toBe(false);
    // Only the last ones are kept.
    for (let i = 0; i < 250; i++) messageIdFor(`d${i}`, 6_000 + i, new Map());
    expect(wasSubmitted(id)).toBe(false);
  });
});

// ---- the Reporter around it ---------------------------------------------------------------------------------

interface Rig {
  r: Reporter;
  calls: { method: string; path: string; body: unknown }[];
  reports: Report[];
  down: boolean;
  load: { status: number; text: string };
  search: { status: number; text: string };
  synthetic: { id: string; text: string }[];
  statusPushes: number;
  /** The clock of the reporter, which a test moves. */
  at: number;
  /** Calls that reached the fake server's door, whether it answered or not. */
  attempts: number;
  parents: Record<string, string | null | undefined>;
  files: Map<string, string>;
}

function rig(env: Record<string, string>, over: { offline?: boolean; memory?: boolean; peerCallMs?: number } = {}): Rig {
  const files = new Map<string, string>();
  const x = { files, down: false, calls: [] as Rig['calls'], reports: [] as Report[], load: { status: 200, text: JSON.stringify(LOAD) }, search: { status: 200, text: JSON.stringify({ ok: true, items: [MATCH] }) }, synthetic: [] as Rig['synthetic'], statusPushes: 0, at: 10_000, attempts: 0, parents: { [ROOT]: null, [KID]: ROOT } as Rig['parents'] } as Omit<Rig, 'r'>;
  const fetch: FetchLike = async (url, init) => {
    const path = url.replace('http://podium.test', '');
    if (path === '/api/fleet/report') {
      x.reports.push(JSON.parse(init.body!) as Report);
      return { status: 200, ok: true, text: '{}' };
    }
    x.attempts++;
    if (x.down) throw new Error('connect ECONNREFUSED');
    x.calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined });
    const a = path.endsWith('/brain/load') ? x.load : path.endsWith('/brain/search') ? x.search : { status: 200, text: '{}' };
    return { status: a.status, ok: a.status < 300, text: a.text };
  };
  const memFs: OfflineFs = { read: async (p) => files.get(p) ?? null, write: async (p, t) => void files.set(p, t), remove: async (p) => void files.delete(p) };
  const r = new Reporter(
    {
      fetch,
      now: () => x.at,
      runIn: () => async () => ({ exitCode: 1, stdout: '' }),
      log: () => undefined,
      ...(over.peerCallMs ? { peerCallMs: over.peerCallMs } : {}),
      ...(over.offline ? { offline: { fs: memFs, dir: '/home/me/.podium' } } : {}),
      ...(over.memory === false ? {} : { memory: { parentOf: async (id: string) => x.parents[id], synthetic: async (id: string, text: string) => void x.synthetic.push({ id, text }), submitted: wasSubmitted, changed: () => void x.statusPushes++ } }),
    },
    { ...optionsOf({}, null, { PODIUM_USER: 'Ed', ...env }), idleMs: 600_000 },
  );
  r.handle(ev('session.created', { sessionID: ROOT, version: '2.2.5' }));
  r.handle(ev('session.created', { sessionID: KID, parentID: ROOT }));
  return Object.assign(x, { r }) as Rig;
}

describe('the reporter in memory mode', () => {
  it('reports the session first when it has not, then loads for it, and says live brain after the connection\'s words', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    const c = { sessionID: ROOT, messages: messages() as unknown[] };
    await x.r.memoryContext(c);
    expect(x.reports.length).toBeGreaterThan(0);
    expect(c.messages).toHaveLength(2);
    expect(x.r.memoryWords()).toBe('live brain');
    expect(x.r.slotText()).toMatch(/^podium v.* · live brain$/);
    expect(x.statusPushes).toBeGreaterThan(0);
  });

  it('shows only the connection\'s words when the brain is not the memory, and before a load', async () => {
    const off = rig({});
    await off.r.tick();
    await off.r.memoryContext({ sessionID: ROOT, messages: messages() });
    expect(off.calls).toEqual([]);
    expect(off.r.memoryWords()).toBeNull();
    expect(off.r.slotText()).toBe(off.r.statusText());
    const none = rig({ PODIUM_BRAIN: 'memory' });
    expect(none.r.memoryWords()).toBeNull();
    expect(none.r.slotText()).toBe(none.r.statusText());
  });

  it('does nothing in sync mode, and nothing where the host cannot place a session', async () => {
    const sync = rig({ PODIUM_BRAIN: 'sync' });
    await sync.r.tick();
    const c = { sessionID: ROOT, messages: messages() as unknown[] };
    await sync.r.memoryContext(c);
    await sync.r.memoryPrompt({ sessionID: ROOT, messageID: 'msg_a', text: 'a question about tabs' });
    expect(c.messages).toEqual(messages());
    expect(sync.calls).toEqual([]);
    const bare = rig({ PODIUM_BRAIN: 'memory' }, { memory: false });
    await bare.r.tick();
    const d = { sessionID: ROOT, messages: messages() as unknown[] };
    await bare.r.memoryContext(d);
    await bare.r.memoryPrompt({ sessionID: ROOT, messageID: 'msg_a', text: 'a question about tabs' });
    expect(d.messages).toEqual(messages());
    expect(bare.calls).toEqual([]);
    expect(bare.r.memoryWords()).toBeNull();
  });

  it('searches the person\'s prompt and adds the matches, but not a subagent\'s', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    await x.r.tick();
    await x.r.memoryContext({ sessionID: ROOT, messages: messages() });
    await x.r.memoryPrompt({ sessionID: KID, messageID: 'msg_k', text: 'look into the parser for me' });
    expect(x.synthetic).toEqual([]);
    await x.r.memoryPrompt({ sessionID: ROOT, messageID: 'msg_a', text: 'how big should a pull request be?' });
    expect(x.synthetic).toHaveLength(1);
    expect(x.synthetic[0]!.text).toContain('Prefer small PRs');
  });

  it('never throws into OpenCode: a hook that fails changes nothing', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    x.parents = { [ROOT]: null };
    await x.r.tick();
    await expect(x.r.memoryContext({ sessionID: ROOT, messages: null as never })).resolves.toBeUndefined();
    await expect(x.r.memoryPrompt(null as never)).resolves.toBeUndefined();
  });

  it('answers from the offline copy with its date when Podium is stopped, and remembers the outage so the next prompt does not wait for it', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, { offline: true });
    await x.r.tick();
    await x.r.memoryContext({ sessionID: ROOT, messages: messages() });
    expect([...x.files.keys()].filter((p) => p.includes('/copy-') && !p.endsWith('.summary.json'))).toHaveLength(1);
    expect(x.r.memoryWords()).toBe('live brain');
    // Another orchestrator of the same person starts while Podium is down: the copy answers.
    x.r.handle(ev('session.created', { sessionID: 'ses_two', version: '2.2.5' }));
    x.parents.ses_two = null;
    await x.r.tick();
    x.down = true;
    const c = { sessionID: 'ses_two', messages: messages() as unknown[] };
    await x.r.memoryContext(c);
    expect(c.messages).toHaveLength(2);
    expect(x.r.memoryWords()).toBe('offline copy, 1970-01-01');
    // The load and the search that failed are not tried again for 30 seconds.
    x.down = false;
    const before = x.calls.length;
    await x.r.memoryPrompt({ sessionID: 'ses_two', messageID: 'msg_b', text: 'a question about tabs' });
    expect(x.calls.length).toBe(before);
  });

  it('ends its words and its state with the session', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    await x.r.tick();
    await x.r.memoryContext({ sessionID: ROOT, messages: messages() });
    expect(x.r.memoryWords()).toBe('live brain');
    await x.r.close(50);
    expect(x.r.memoryWords()).toBeNull();
  });

  it('does not use the brain for the launch placeholder', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    x.r.announce('/work/project');
    const placeholder = [...x.r.store.roots.keys()].find((id) => id !== ROOT && id !== KID)!;
    x.parents[placeholder] = null;
    const c = { sessionID: placeholder, messages: messages() as unknown[] };
    await x.r.memoryContext(c);
    expect(c.messages).toEqual(messages());
  });
});

describe('the one call to Podium of a root', () => {
  const callOf = (x: Rig) => (x.r as unknown as { callOf: (root: unknown) => (method: string, path: string, body?: unknown, waitMs?: number) => Promise<unknown> }).callOf(x.r.store.roots.get(ROOT));

  it('has the reporter\'s own deadline, the one it is given or the tools\' own, and a call that gives up is the unanswered one', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' }, { peerCallMs: 30 });
    await x.r.tick();
    (x.r as unknown as { responder: { call: () => Promise<never> } }).responder.call = () => new Promise(() => undefined);
    const started = Date.now();
    expect(await x.r.brainTool('podium_brain_search', ROOT, { query: 'tabs' })).toContain('did not answer in time');
    expect(await callOf(x)('GET', `/api/fleet/sessions/${ROOT}/brain/tags`, undefined, 20)).toBe('unanswered');
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('is the same call every time, so the offline copy keeps the one it was first given', () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    const root = x.r.store.roots.get(ROOT);
    const callOfRoot = (x.r as unknown as { callOf: (r: unknown) => unknown }).callOf.bind(x.r);
    expect(callOfRoot(root)).toBe(callOfRoot(root));
  });

  it('remembers an outage for 30 seconds for the load and the search only, and a tool is still tried', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    await x.r.tick();
    const call = callOf(x);
    x.down = true;
    expect(await call('GET', `/api/fleet/sessions/${ROOT}/brain/load`)).toBe('unreachable');
    const tried = x.attempts;
    x.down = false;
    // Podium is back, but the load and the search are not tried for 30 seconds.
    expect(await call('GET', `/api/fleet/sessions/${ROOT}/brain/load`)).toBe('unreachable');
    expect(await call('POST', `/api/fleet/sessions/${ROOT}/brain/search`, {})).toBe('unreachable');
    expect(x.attempts).toBe(tried);
    // A tool's call is not one of them.
    expect(await call('GET', `/api/fleet/sessions/${ROOT}/brain/tags`)).toMatchObject({ status: 200 });
    x.at += 30_000;
    expect(await call('GET', `/api/fleet/sessions/${ROOT}/brain/load`)).toMatchObject({ status: 200 });
    // An answer clears it.
    expect(await call('GET', `/api/fleet/sessions/${ROOT}/brain/load`)).toMatchObject({ status: 200 });
  });

  it('is not made while the connection of the root backs off', async () => {
    const x = rig({ PODIUM_BRAIN: 'memory' });
    await x.r.tick();
    const t = x.r.transports.get(ROOT)!;
    t.online = false;
    t.nextAttemptAt = x.at + 5_000;
    const tried = x.attempts;
    expect(await callOf(x)('GET', `/api/fleet/sessions/${ROOT}/brain/tags`)).toBe('unreachable');
    expect(x.attempts).toBe(tried);
  });
});

// OpenCode 2.2.5 has no memory files of its own (#1386, #1410), so there is nothing for its reporter to list when the person asks a machine in memory mode to list its files once (#1411, SPEC 13.12). The ask reaches it in
// the load as it reaches Claude Code, and it is left alone: no listing, no upload, and the load is the same.
describe('the ask to list memory files (#1411)', () => {
  it('is ignored: no call but the load, no upload, and the context is the same as without it', async () => {
    const asked = fake();
    asked.load = { ...LOAD, importAsked: true } as typeof asked.load;
    const plain = fake();
    const a = { sessionID: ROOT, messages: messages() as unknown[] };
    const b = { sessionID: ROOT, messages: messages() as unknown[] };
    await asked.m.context(a);
    await plain.m.context(b);
    expect(JSON.stringify(a.messages)).toBe(JSON.stringify(b.messages));
    expect(asked.calls.map((c) => `${c.method} ${c.path}`)).toEqual(plain.calls.map((c) => `${c.method} ${c.path}`));
    expect(asked.calls.some((c) => c.path.includes('/sync/'))).toBe(false);
  });
});
