// The offline copy and the outbox (#1432, SPEC 13.12): what is kept, when it expires, what leaves it, what waits and how it is sent. Fake clock, fake files and a fake server, no network.
import { describe, test, expect } from 'claude-code/testing';
import { createBrainOffline, offlineKey, COPY_TTL_MS, OfflineSessions, type BrainOffline, type OfflineFs } from './brainOffline.ts';
import { runBrainTool } from './brainTools.ts';
import type { PeerCallOutcome } from './peerTools.ts';
import type { BrainMode } from './protocol.ts';

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);

class MemFs implements OfflineFs {
  files = new Map<string, string>();
  writes = 0;
  async read(path: string) {
    return this.files.get(path) ?? null;
  }
  async write(path: string, text: string) {
    this.writes++;
    this.files.set(path, text);
  }
  async remove(path: string) {
    this.files.delete(path);
  }
  names() {
    return [...this.files.keys()].map((p) => p.split('/').pop());
  }
}

const json = (status: number, body: unknown): PeerCallOutcome => ({ status, text: JSON.stringify(body) });
const memory = (id: string, over: Record<string, unknown> = {}) => ({
  id, kind: 'personal', project: null, flagged: false, writtenBy: { kind: 'person', name: 'Maya' }, weight: 1, type: 'feedback', name: `name ${id}`, description: `about ${id}`, body: `body of ${id}`,
  tags: ['alpha'], resources: [], version: 'v1', updatedAt: T0, checkedAt: null, links: [], supersededBy: [], ...over,
});
const projectMemory = (id: string, over: Record<string, unknown> = {}) => memory(id, { kind: 'project', project: { id: 7, name: 'podium' }, ...over });
const item = (m: ReturnType<typeof memory>) => ({ id: m.id, kind: m.kind, projectId: (m.project as { id: number } | null)?.id ?? null, type: m.type, state: 'active', name: m.name, description: m.description, tags: m.tags, resources: [], weight: m.weight, supersededBy: [] });
/** The session-start load's answer (#1430): the summaries given, in the project 7 unless `project` is null. */
const loadOf = (items: Record<string, unknown>[], over: Record<string, unknown> = {}) => ({ ok: true, mode: 'memory', project: { id: 7, name: 'podium' }, items, total: items.length, ...over });
const loaded = (m: ReturnType<typeof memory>, over: Record<string, unknown> = {}) => ({ ...item(m), pinned: false, writtenBy: m.writtenBy, ...over });
const BRAIN = '/api/fleet/sessions/s1/brain';

interface Sent {
  method: string;
  path: string;
  body?: unknown;
}

/** A server that can be stopped: `answer` makes the reply to a call that gets through. */
function world(answer: (method: string, path: string, body: unknown) => PeerCallOutcome, over: { sessionId?: string; fs?: MemFs; ownSend?: boolean } = {}) {
  const fs = over.fs ?? new MemFs();
  const w = {
    fs,
    t: T0,
    down: false as false | PeerCallOutcome,
    sent: [] as Sent[],
    off: null as unknown as BrainOffline,
    conflicts: [] as unknown[],
    shownSent: [] as unknown[][],
    sendShown: undefined as ((r: unknown[]) => Promise<boolean>) | undefined,
  };
  const raw = async (method: string, path: string, body?: unknown): Promise<PeerCallOutcome> => {
    if (w.down) return w.down;
    w.sent.push({ method, path, body });
    return answer(method, path, body);
  };
  const real = createBrainOffline({
    fs, dir: '/home/me/.podium', key: 'maya', sessionId: over.sessionId ?? 's1', now: () => w.t, call: raw, tell: (line) => w.conflicts.push(line) > 0,
    ...(over.ownSend ? {} : { sendShown: async (r: unknown[]) => (w.sendShown ? w.sendShown(r) : false) }),
  });
  // A call settles what it started in the background before the test goes on, so a run does not depend on timing.
  w.off = {
    ...real,
    call: async (method, path, body) => {
      const out = await real.call(method, path, body);
      await real.idle();
      return out;
    },
  };
  return w;
}

const okAnswer = (method: string, path: string): PeerCallOutcome => {
  if (method === 'GET' && path.endsWith('/memories/m1')) return json(200, { ok: true, memory: memory('m1') });
  if (method === 'GET' && path.endsWith('/memories/p1')) return json(200, { ok: true, memory: projectMemory('p1') });
  if (method === 'GET' && path.endsWith('/status')) return json(200, { ok: true, mode: 'memory', access: 'readwrite', projectMemoryCount: 1 });
  if (method === 'GET' && path.endsWith('/load')) return json(200, loadOf([loaded(memory('m1')), loaded(projectMemory('p1', { name: 'deploy notes' }))]));
  if (method === 'POST' && path.endsWith('/search')) return json(200, { ok: true, items: [item(memory('m1')), item(projectMemory('p1', { name: 'deploy notes', description: 'how to ship', tags: ['ops'] }))], more: false });
  if (method === 'PUT') return json(200, { ok: true, created: false, id: 'm1', version: 'v2', changed: true });
  if (method === 'POST' && path.endsWith('/memories')) return json(200, { ok: true, created: true, id: 'm9', version: 'v1' });
  if (method === 'POST' && path.endsWith('/requests')) return json(201, { ok: true, applied: false, request: { id: 'r1', action: 'update' }, warnings: [] });
  return json(200, { ok: true });
};

describe('offlineKey', () => {
  test('names a person on a server, safe as a file name', () => {
    expect(offlineKey('Maya Ruiz', 'https://podium.local:7443/')).toBe('maya-ruiz_podium.local-7443');
    expect(offlineKey('', 'https://x')).toBeNull();
    expect(offlineKey('../../etc', 'https://x')).toBe('etc_x');
  });

  test('trims leading dashes and dots and trailing dashes, and keeps a trailing dot', () => {
    expect(offlineKey('--.-Ed', 'https://x')).toBe('ed_x');
    expect(offlineKey('Ed--  ', 'https://x')).toBe('ed_x');
    expect(offlineKey('Ed.', 'https://x')).toBe('ed._x');
    expect(offlineKey('Ed.-', 'https://x')).toBe('ed._x');
    expect(offlineKey('.-.Ed.-.', 'https://x')).toBe('ed.-._x');
    expect(offlineKey('A  B__C', 'https://x')).toBe('a-b-c_x');
  });

  test('is null for a name of nothing but punctuation, and the host is cleaned the same way', () => {
    expect(offlineKey('--..--', 'https://x')).toBeNull();
    expect(offlineKey('!!!', 'https://x')).toBeNull();
    expect(offlineKey('Ed', 'not a url - ')).toBe('ed_not-a-url');
    expect(offlineKey('Ed', '---')).toBe('ed_');
  });

  test('a very long run of dashes, dots or punctuation is trimmed fast', () => {
    const start = Date.now();
    expect(offlineKey(`${'-'.repeat(50_000)}Ed${'-'.repeat(50_000)}`, 'https://x')).toBe('ed_x');
    expect(offlineKey(`${'.-'.repeat(25_000)}Ed${'-.'.repeat(25_000)}`, 'https://x')).toBe(`ed${'-.'.repeat(25_000)}_x`);
    expect(offlineKey('-'.repeat(50_000), 'https://x')).toBeNull();
    expect(Date.now() - start).toBeLessThan(2_000);
  });
});

describe('the offline copy', () => {
  test('is made from what a session reads, with a date, and answers when Podium cannot be reached', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    w.down = 'unreachable';
    w.t += 2 * DAY;
    const out = await w.off.call('GET', `${BRAIN}/memories/m1`);
    expect(out).not.toBe('unreachable');
    const body = JSON.parse((out as { text: string }).text);
    expect(body.memory.body).toBe('body of m1');
    expect(body.offline.at).toBe(T0);
    expect(w.fs.names()).toEqual(['copy-maya.json', 'copy-maya.summary.json']);
    expect([...w.fs.files.keys()][0]).toBe('/home/me/.podium/brain/copy-maya.json');
  });

  test('says its date to the model, and that a save waits', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    const io = { sessionId: 's1', call: w.off.call };
    const text = await runBrainTool('podium_brain_get', { id: 'm1' }, { subagent: false, io, off: () => 'off' });
    expect(text).toContain('offline copy of 2026-12-10');
    expect(text).toContain('body of m1');
    const saved = await runBrainTool('podium_brain_save', { id: 'm1', version: 'v1', body: 'new' }, { subagent: false, io, off: () => 'off' });
    expect(saved).toContain('Queued');
    expect(saved).toContain('offline copy of 2026-12-10');
  });

  test('is not served for a memory it only has a summary of', async () => {
    const w = world(okAnswer);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'deploy' });
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/p1`)).toMatchObject({ status: 503 });
    expect(await w.off.call('GET', `${BRAIN}/memories/nope`)).toBe('unreachable');
  });

  test('answers a search and the tags from the copy', async () => {
    const w = world(okAnswer);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    w.down = 'unreachable';
    const found = JSON.parse(((await w.off.call('POST', `${BRAIN}/search`, { query: 'deploy ship' })) as { text: string }).text);
    expect(found.items.map((i: { id: string }) => i.id)).toEqual(['p1']);
    const narrowed = JSON.parse(((await w.off.call('POST', `${BRAIN}/search`, { query: 'name', kind: 'personal', type: 'feedback', tags: ['alpha'], limit: 5 })) as { text: string }).text);
    expect(narrowed.items.map((i: { id: string }) => i.id)).toEqual(['m1']);
    const none = JSON.parse(((await w.off.call('POST', `${BRAIN}/search`, { query: 'zebra' })) as { text: string }).text);
    expect(none.items).toEqual([]);
    const tags = JSON.parse(((await w.off.call('GET', `${BRAIN}/tags`)) as { text: string }).text);
    expect(tags.tags).toEqual([{ tag: 'alpha', count: 1 }, { tag: 'ops', count: 1 }]);
    const reference = JSON.parse(((await w.off.call('POST', `${BRAIN}/search`, { query: 'name', reference: 'zzz' })) as { text: string }).text);
    expect(reference.items).toEqual([]);
  });

  test('serves nothing before the first contact, and treats a rebuilding index as offline', async () => {
    const w = world((m, p) => (p.endsWith('/search') && w.t === T0 ? okAnswer(m, p) : json(503, { ok: false, code: 'indexing', error: 'indexing' })));
    expect(await w.off.call('GET', `${BRAIN}/tags`)).toMatchObject({ status: 503 });
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    w.t += 10;
    const out = await w.off.call('POST', `${BRAIN}/search`, { query: 'name' });
    expect(JSON.parse((out as { text: string }).text).offline).toBeTruthy();
  });

  test('expires after 3 days without contact, and is removed', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    w.t += COPY_TTL_MS - 1;
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).not.toBe('unreachable');
    w.t += 1;
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
    expect(w.fs.names()).toEqual([]);
  });

  test('counts only an answer as contact: a dead server leaves the copy to expire from the last one', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.t += 2 * DAY;
    w.down = 'unanswered';
    await w.off.call('GET', `${BRAIN}/tags`);
    w.t += 2 * DAY;
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unanswered');
    expect(w.fs.names()).toEqual([]);
  });

  test('drops a memory that is gone for this person when Podium says so', async () => {
    let gone = false;
    const w = world((m, p) => (gone && p.endsWith('/memories/m1') ? json(404, { ok: false, code: 'not-found', error: 'x' }) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    gone = true;
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toMatchObject({ status: 404 });
    gone = false;
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
  });

  test('is removed when Podium says the brain is off, or the mode is no longer memory', async () => {
    let mode = 'memory';
    let code: string | null = null;
    const w = world((m, p) => (code && p.endsWith('/tags') ? json(403, { ok: false, code, error: 'off' }) : p.endsWith('/status') ? json(200, { ok: true, mode, projectMemoryCount: 1 }) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.idle();
    expect(w.fs.names()).toContain('copy-maya.json');
    code = 'brain-off';
    await w.off.call('GET', `${BRAIN}/tags`);
    expect(w.fs.names()).not.toContain('copy-maya.json');
    code = null;
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    mode = 'sync';
    w.t += 16 * 60_000;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.fs.names()).not.toContain('copy-maya.json');
  });

  test('drops the memories of a project the person has left, when the session is refused or the status counts none', async () => {
    let refuse: string | null = null;
    let count: number | null = 1;
    const w = world((m, p) => (refuse && p.endsWith('/tags') ? json(403, { ok: false, code: refuse, error: 'not a member' }) : p.endsWith('/status') ? json(200, { ok: true, mode: 'memory', projectMemoryCount: count }) : p.endsWith('/load') && count === null ? json(200, loadOf([loaded(memory('m1'))], { project: null })) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    refuse = 'not-a-member';
    await w.off.call('GET', `${BRAIN}/tags`);
    refuse = null;
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/p1`)).toBe('unreachable');
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).not.toBe('unreachable');
    // by the status on the next contact
    w.down = false;
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.idle();
    count = null;
    w.t += 16 * 60_000;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/p1`)).toBe('unreachable');
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).not.toBe('unreachable');
  });

  test('asks for the load again on contact after an outage, and drops a memory that was purged', async () => {
    let purged = false;
    const w = world((m, p) => (purged && p.endsWith('/load') ? json(200, loadOf([loaded(projectMemory('p1', { name: 'deploy notes' }))])) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.idle();
    purged = true;
    w.down = 'unreachable';
    await w.off.call('GET', `${BRAIN}/tags`);
    w.down = false;
    w.t += DAY;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
    expect(await w.off.call('GET', `${BRAIN}/memories/p1`)).not.toBe('unreachable');
  });

  test('forgets a memory after a save or a delete that went through', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'x' });
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
    w.down = false;
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('DELETE', `${BRAIN}/memories/m1?version=v1`);
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
  });

  test('keeps at most a bounded size, dropping the oldest', async () => {
    const w = world((m, p) => (p.includes('/memories/big') ? json(200, { ok: true, memory: memory(p.split('/').pop()!, { body: 'x'.repeat(900_000) }) }) : okAnswer(m, p)));
    for (const id of ['big1', 'big2', 'big3', 'big4', 'big5']) {
      w.t += 1;
      await w.off.call('GET', `${BRAIN}/memories/${id}`);
    }
    const size = [...w.fs.files.values()][0]!.length;
    expect(size).toBeLessThan(3_300_000);
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/big1`)).toBe('unreachable');
    expect(await w.off.call('GET', `${BRAIN}/memories/big5`)).toMatchObject({ status: 200 });
  });

  test('ignores a copy that cannot be read', async () => {
    const w = world(okAnswer);
    w.fs.files.set('/home/me/.podium/brain/copy-maya.json', '{not json');
    w.fs.files.set('/home/me/.podium/brain/outbox-maya.json', '[1]');
    w.down = 'unreachable';
    expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe('unreachable');
    expect(await w.off.queued()).toEqual([]);
  });
});

describe('the outbox', () => {
  test('queues a save made offline as a change from the version read, and sends it when Podium is back', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    const out = await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'edited' });
    expect(out).toMatchObject({ status: 202 });
    const queued = await w.off.queued();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ kind: 'save', memoryId: 'm1', method: 'PUT', rest: '/memories/m1', body: { version: 'v1', body: 'edited' } });
    // the copy shows the edit while offline
    const read = JSON.parse(((await w.off.call('GET', `${BRAIN}/memories/m1`)) as { text: string }).text);
    expect(read.memory.body).toBe('edited');
    expect(read.memory.version).toBe('v1');
    expect(w.fs.names()).toContain('outbox-maya.json');
    w.down = false;
    w.t += 1000;
    w.sent.length = 0;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.sent.find((s) => s.method === 'PUT')).toEqual({ method: 'PUT', path: `${BRAIN}/memories/m1`, body: { version: 'v1', body: 'edited' } });
    expect(await w.off.queued()).toEqual([]);
    expect(await w.off.conflicts()).toEqual([]);
  });

  test('merges a second offline save of the same memory into the first, from the same version', async () => {
    const w = world(okAnswer);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'a', name: 'n' });
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'b' });
    const queued = await w.off.queued();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.body).toEqual({ version: 'v1', body: 'b', name: 'n' });
  });

  test('never overwrites a newer change: a version that moved is kept as a conflict for the person', async () => {
    const w = world((m, p, b) => (m === 'PUT' ? json(409, { ok: false, code: 'version-mismatch', error: 'The memory changed after you read it.' }) : okAnswer(m, p)));
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'edited' });
    w.down = false;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(await w.off.queued()).toEqual([]);
    const conflicts = await w.off.conflicts();
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ memoryId: 'm1', status: 409, code: 'version-mismatch', body: { version: 'v1', body: 'edited' } });
    expect(w.conflicts).toHaveLength(1);
  });

  test('keeps a refused save as a conflict too, and a held-back create', async () => {
    const w = world((m, p) => (m === 'PUT' ? json(403, { ok: false, code: 'read-only', error: 'Your person set this reporter to Read.' }) : m === 'POST' && p.endsWith('/memories') ? json(200, { ok: true, created: false, similar: [{ id: 'm3' }] }) : okAnswer(m, p)));
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    await w.off.call('POST', `${BRAIN}/memories`, { type: 'user', name: 'n', description: 'd', body: 'b' });
    w.down = false;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    const conflicts = await w.off.conflicts();
    expect(conflicts.map((c) => c.code)).toEqual(['read-only', 'similar']);
    expect(await w.off.queued()).toEqual([]);
  });

  test('keeps what it could not send for the next contact', async () => {
    let status = 429;
    const w = world((m, p) => (m === 'PUT' ? json(status, { ok: false, code: 'rate-limited', error: 'slow down' }) : okAnswer(m, p)));
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    w.down = false;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(await w.off.queued()).toHaveLength(1);
    expect((await w.off.queued())[0]!.claim).toBeUndefined();
    status = 200;
    w.t += 1000;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(await w.off.queued()).toEqual([]);
  });

  test('stops sending when Podium goes away again in the middle', async () => {
    const w = world((m, p) => {
      if (m === 'PUT') w.down = 'unreachable';
      return okAnswer(m, p);
    });
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    await w.off.call('PUT', `${BRAIN}/memories/m2`, { version: 'v1', body: 'e' });
    w.down = false;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.sent.filter((s) => s.method === 'PUT').map((s) => s.path.split('/').pop())).toEqual(['m1']);
    const left = await w.off.queued();
    expect(left.map((q) => q.memoryId)).toEqual(['m2']);
    expect(left[0]!.claim).toBeUndefined();
  });

  test('queues a new memory and a request, and holds a create for the project it was made in', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    w.down = 'unreachable';
    expect(await w.off.call('POST', `${BRAIN}/memories`, { type: 'user', name: 'n', description: 'd', body: 'b' })).toMatchObject({ status: 202 });
    expect(await w.off.call('POST', `${BRAIN}/requests`, { action: 'update', memoryId: 'p1', version: 'v1', body: 'x' })).toMatchObject({ status: 202 });
    const queued = await w.off.queued();
    expect(queued.map((q) => [q.kind, q.projectId, q.session])).toEqual([['create', 7, 's1'], ['request', 7, 's1']]);
    w.down = false;
    w.sent.length = 0;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.sent.map((s) => `${s.method} ${s.path.replace(BRAIN, '')}`)).toEqual(['GET /tags', 'POST /memories', 'POST /requests', 'GET /status', 'GET /load']);
  });

  test('sends a create from another session only when that session is in the same project, and a global one from any', async () => {
    const fs = new MemFs();
    const a = world(okAnswer, { fs, sessionId: 's1' });
    await a.off.call('GET', `${BRAIN}/memories/p1`);
    a.down = 'unreachable';
    await a.off.call('POST', `${BRAIN}/memories`, { type: 'user', name: 'n', description: 'd', body: 'b' });
    await a.off.call('POST', `${BRAIN}/memories`, { type: 'user', name: 'g', description: 'd', body: 'b', global: true });
    const b = world(okAnswer, { fs, sessionId: 's2' });
    await b.off.call('GET', '/api/fleet/sessions/s2/brain/memories/m1');
    await b.off.idle();
    expect(b.sent.filter((s) => s.method === 'POST').map((s) => (s.body as { name: string }).name)).toEqual(['g']);
    expect(await b.off.queued()).toHaveLength(1);
    const c = world((m, p) => (p.endsWith('/memories/p1') ? json(200, { ok: true, memory: projectMemory('p1') }) : okAnswer(m, p)), { fs, sessionId: 's3' });
    await c.off.call('GET', '/api/fleet/sessions/s3/brain/memories/p1');
    await c.off.idle();
    expect(c.sent.filter((s) => s.method === 'POST').map((s) => (s.body as { name: string }).name)).toEqual(['n']);
    expect(c.sent.find((s) => s.method === 'POST')!.path).toBe('/api/fleet/sessions/s3/brain/memories');
    expect(await c.off.queued()).toEqual([]);
  });

  test('never queues an approval, a withdrawal, a delete, a vote, a flag or a checked mark', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    for (const [m, p, b] of [
      ['POST', '/requests/r1/decide', { outcome: 'approve' }],
      ['POST', '/requests/r1/withdraw', undefined],
      ['POST', '/requests', { action: 'withdraw', requestId: 'r1' }],
      ['DELETE', '/memories/m1?version=v1', undefined],
      ['POST', '/memories/m1/vote', { reason: 'up' }],
      ['POST', '/memories/m1/flag', { reason: 'x' }],
      ['DELETE', '/memories/m1/flag', undefined],
      ['POST', '/memories/m1/checked', undefined],
    ] as const) {
      expect(await w.off.call(m, `${BRAIN}${p}`, b), `${m} ${p}`).toBe('unreachable');
    }
    expect(await w.off.queued()).toEqual([]);
  });

  test('does not queue a write that may already have been taken', async () => {
    const w = world(okAnswer);
    w.down = 'unanswered';
    expect(await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' })).toBe('unanswered');
    expect(await w.off.queued()).toEqual([]);
  });

  test('queues while the index is rebuilding', async () => {
    const w = world((m, p) => (m === 'PUT' && w.t === T0 ? json(503, { ok: false, code: 'indexing', error: 'indexing' }) : okAnswer(m, p)));
    expect(await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' })).toMatchObject({ status: 202 });
    expect(await w.off.queued()).toHaveLength(1);
  });

  test('says so when the outbox is full, and passes a body it cannot keep through', async () => {
    const w = world(okAnswer);
    w.down = 'unreachable';
    for (let i = 0; i < 100; i++) await w.off.call('PUT', `${BRAIN}/memories/m${i}`, { version: 'v1', body: 'e' });
    const full = await w.off.call('PUT', `${BRAIN}/memories/mx`, { version: 'v1', body: 'e' });
    expect(full).toMatchObject({ status: 503 });
    expect(JSON.parse((full as { text: string }).text).code).toBe('outbox-full');
    expect(await w.off.queued()).toHaveLength(100);
    expect(await w.off.call('POST', `${BRAIN}/requests`, 'nope')).toBe('unreachable');
    expect(await w.off.call('PUT', `${BRAIN}/memories/m1`)).toBe('unreachable');
  });

  test('does not send an entry another session has claimed, until the claim is old', async () => {
    const fs = new MemFs();
    const a = world(okAnswer, { fs, sessionId: 's1' });
    a.down = 'unreachable';
    await a.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    const key = '/home/me/.podium/brain/outbox-maya.json';
    const file = JSON.parse(fs.files.get(key)!);
    file.queued[0].claim = { by: 's9', at: T0 };
    fs.files.set(key, JSON.stringify(file));
    const b = world(okAnswer, { fs, sessionId: 's2' });
    b.t = T0 + 10_000;
    await b.off.call('GET', '/api/fleet/sessions/s2/brain/tags');
    await b.off.idle();
    expect(b.sent.some((s) => s.method === 'PUT')).toBe(false);
    b.t = T0 + 120_000;
    await b.off.call('GET', '/api/fleet/sessions/s2/brain/tags');
    await b.off.idle();
    expect(b.sent.some((s) => s.method === 'PUT')).toBe(true);
    expect(await b.off.queued()).toEqual([]);
  });

  test('survives the process: a new reporter finds the queue and sends it', async () => {
    const fs = new MemFs();
    const a = world(okAnswer, { fs });
    a.down = 'unreachable';
    await a.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    const b = world(okAnswer, { fs });
    await b.off.call('GET', `${BRAIN}/tags`);
    await b.off.idle();
    expect(b.sent.some((s) => s.method === 'PUT')).toBe(true);
  });

  test('is not lost when the copy expires', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    w.t += 5 * DAY;
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    expect(w.fs.names()).toEqual(['outbox-maya.json']);
    expect(await w.off.queued()).toHaveLength(1);
  });
});

describe('the record of what was shown from the copy', () => {
  test('notes an open and a search of project memory made offline, with the session, and sends it when Podium is back', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    w.down = 'unreachable';
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'deploy' });
    await w.off.call('POST', `${BRAIN}/search`, { query: 'zebra' });
    const shown = await w.off.shown();
    expect(shown.map((s) => [s.session, s.via, s.projectId, s.ids])).toEqual([['s1', 'open', 7, ['p1']], ['s1', 'search', 7, ['p1']]]);
    w.down = false;
    w.sendShown = async (records) => {
      w.shownSent.push(records);
      return true;
    };
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.shownSent).toHaveLength(1);
    expect(w.shownSent[0]).toHaveLength(2);
    expect(await w.off.shown()).toEqual([]);
  });

  test('sends the notes to Podium itself when nothing else takes them, with the ids and the project and no text, and drops them once taken (#1406)', async () => {
    let status = 503;
    const w = world((method, path) => (method === 'POST' && path.endsWith('/shown') ? json(status, { ok: status === 200, taken: 2, kept: [] }) : okAnswer(method, path)), { ownSend: true });
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    w.down = 'unreachable';
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'deploy' });
    w.down = false;
    // Podium is back but cannot take them yet: they wait.
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(w.sent.filter((s) => s.path.endsWith('/shown'))).toHaveLength(1);
    expect(await w.off.shown()).toHaveLength(2);
    status = 200;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    const posts = w.sent.filter((s) => s.path.endsWith('/shown'));
    expect(posts).toHaveLength(2);
    expect(posts[1]!.path).toBe(`${BRAIN}/shown`);
    expect(posts[1]!.body).toEqual({ notes: [{ id: expect.any(String), session: 's1', at: T0, projectId: 7, ids: ['p1'] }, { id: expect.any(String), session: 's1', at: T0, projectId: 7, ids: ['p1'] }] });
    expect(JSON.stringify(posts[1]!.body)).not.toContain('deploy');
    expect(await w.off.shown()).toEqual([]);
    // A refusal that says the notes are not ones Podium reads would only come again, so they are dropped too.
    w.down = 'unreachable';
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    w.down = false;
    status = 400;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(await w.off.shown()).toEqual([]);
  });

  test('keeps a note Podium asks it to keep, because it does not hold that session yet, and sends it again until Podium takes it (#1406)', async () => {
    let keep: string[] | 'first' = 'first';
    const w = world((method, path, body) => {
      if (!(method === 'POST' && path.endsWith('/shown'))) return okAnswer(method, path);
      const notes = (body as { notes: { id: string }[] }).notes;
      const kept = keep === 'first' ? [notes[0]!.id] : keep;
      return json(200, { ok: true, taken: notes.length - kept.length, kept });
    }, { ownSend: true });
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    w.down = 'unreachable';
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'deploy' });
    w.down = false;
    const before = await w.off.shown();
    expect(before).toHaveLength(2);
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    // The one Podium asked to keep stays; the other is gone.
    expect((await w.off.shown()).map((r) => r.id)).toEqual([before[0]!.id]);
    // It is sent again on the next contact, and let go when Podium no longer asks.
    keep = [];
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    const posts = w.sent.filter((s) => s.path.endsWith('/shown'));
    expect((posts.at(-1)!.body as { notes: unknown[] }).notes).toHaveLength(1);
    expect(await w.off.shown()).toEqual([]);
  });

  test('keeps the record, bounded, while nothing takes it', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/p1`);
    w.down = 'unreachable';
    for (let i = 0; i < 520; i++) await w.off.call('GET', `${BRAIN}/memories/p1`);
    w.down = false;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
    expect(await w.off.shown()).toHaveLength(500);
  });
});

describe('purge', () => {
  test('removes the copy and keeps the outbox', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'e' });
    await w.off.purge();
    expect(w.fs.names()).toEqual(['outbox-maya.json']);
  });
});

describe('telling the person of a conflict (#1686)', () => {
  const refused = (m: string, p: string): PeerCallOutcome => (m === 'PUT' ? json(409, { ok: false, code: 'version-mismatch', error: 'The memory changed after you read it.' }) : okAnswer(m, p));

  /** A reporter's sessions over one machine's files, with the line it was able to show or not. */
  function sessions(fs = new MemFs()) {
    const w = { fs, down: false, seen: true, lines: [] as { line: string; id: string }[], s: null as unknown as OfflineSessions };
    const raw = async (method: string, path: string): Promise<PeerCallOutcome> => (w.down ? 'unreachable' : refused(method, path));
    w.s = new OfflineSessions({
      fs, dir: '/home/me/.podium', now: () => T0, mode: () => 'memory', user: () => 'Maya', server: () => 'https://podium.local',
      tell: async (line, id) => {
        if (!w.seen) return false;
        w.lines.push({ line, id });
        return true;
      },
    });
    const call = async (sid: string, method: 'GET' | 'PUT' | 'POST', path: string, body?: unknown) => {
      const o = w.s.for(sid, raw)!;
      await o.call(method, `/api/fleet/sessions/${sid}/brain${path}`, body);
      await o.idle();
    };
    const offlineSaves = async (...ids: string[]) => {
      w.down = true;
      for (const id of ids) await call('s1', 'PUT', `/memories/${id}`, { version: 'v1', name: `note ${id}`, body: 'edited' });
      w.down = false;
    };
    return { w, call, offlineSaves };
  }

  test('one line for each conflict, naming the memory and why, once', async () => {
    const { w, call, offlineSaves } = sessions();
    await offlineSaves('m1', 'm2');
    await call('s1', 'GET', '/tags');
    await call('s1', 'GET', '/tags');
    await call('s2', 'GET', '/tags');
    expect(w.lines.map((l) => l.line)).toEqual([
      'Podium: your offline save of "note m1" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.',
      'Podium: your offline save of "note m2" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.',
    ]);
    expect(new Set(w.lines.map((l) => l.id)).size).toBe(2);
  });

  test('a save that sends only the body is named by the name it was queued with, not by its id (#1157)', async () => {
    const { w, call } = sessions();
    await call('s1', 'GET', '/memories/m1');
    w.down = true;
    await call('s1', 'PUT', '/memories/m1', { version: 'v1', body: 'edited' });
    // A memory the copy never held has no name to queue: its id stands in.
    await call('s1', 'PUT', '/memories/m7', { version: 'v1', body: 'edited' });
    w.down = false;
    await call('s1', 'GET', '/tags');
    expect(w.lines.map((l) => l.line)).toEqual([
      'Podium: your offline save of "name m1" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.',
      'Podium: your offline save of "m7" was not applied: The memory changed after you read it. It is kept on this machine and is not sent again.',
    ]);
  });

  test('keeps an untold conflict until the line can be shown, and then shows it once, in a later session too', async () => {
    const { w, call, offlineSaves } = sessions();
    w.seen = false;
    await offlineSaves('m1');
    await call('s1', 'GET', '/tags');
    expect(w.lines).toEqual([]);
    const later = sessions(w.fs);
    await later.call('s9', 'GET', '/tags');
    await later.call('s9', 'GET', '/tags');
    expect(later.w.lines).toHaveLength(1);
  });

  test('shows it once when two sessions of the reporter are told at the same time, and when asked again', async () => {
    const { w, call, offlineSaves } = sessions();
    w.seen = false;
    await offlineSaves('m1');
    await call('s1', 'GET', '/tags');
    await call('s2', 'GET', '/tags');
    w.seen = true;
    await Promise.all([w.s.tellPending(), w.s.tellPending()]);
    await w.s.tellPending();
    expect(w.lines).toHaveLength(1);
  });

  test('a harness that learns later that the line was shown marks it, so it is not shown again', async () => {
    const { w, call, offlineSaves } = sessions();
    w.seen = false;
    await offlineSaves('m1');
    await call('s1', 'GET', '/tags');
    const [c] = await w.s.for('s1', async () => 'unreachable')!.conflicts();
    await w.s.told('not-a-conflict');
    await w.s.told(c!.id);
    w.seen = true;
    await w.s.tellPending();
    expect(w.lines).toEqual([]);
  });

  test('a line that throws is tried again, and a new memory and a request are named as what they are', async () => {
    let fail = true;
    const lines: string[] = [];
    let down = true;
    const s = new OfflineSessions({
      fs: new MemFs(), dir: '/home/me/.podium', now: () => T0, mode: () => 'memory', user: () => 'Maya', server: () => 'https://podium.local',
      tell: async (line) => {
        if (fail) throw new Error('no terminal');
        lines.push(line);
        return true;
      },
    });
    const o = s.for('s1', async (method, path) => (down ? 'unreachable' : method === 'POST' ? json(403, { ok: false, code: 'read-only', error: 'This reporter is set to Read' }) : okAnswer(method, path)))!;
    await o.call('POST', `${BRAIN}/memories`, { type: 'user', name: 'two\nlines', description: 'd', body: 'b' });
    await o.call('POST', `${BRAIN}/requests`, { action: 'update', memoryId: 'p1' });
    down = false;
    await o.call('GET', `${BRAIN}/tags`);
    await o.idle();
    fail = false;
    await s.tellPending();
    expect(lines).toEqual([
      'Podium: your new memory "two lines" made offline was not applied: This reporter is set to Read. It is kept on this machine and is not sent again.',
      'Podium: your request made offline was not applied: This reporter is set to Read. It is kept on this machine and is not sent again.',
    ]);
  });
});

describe('OfflineSessions', () => {
  const setup = (mode: 'off' | 'sync' | 'memory', user = 'Maya') => {
    const fs = new MemFs();
    let m = mode;
    const sessions = new OfflineSessions({ fs, dir: '/home/me/.podium', now: () => T0, mode: () => m, user: () => user, server: () => 'https://podium.local' });
    const raw = async (): Promise<PeerCallOutcome> => 'unreachable';
    return { fs, sessions, raw, setMode: (x: typeof m) => (m = x) };
  };

  test('gives one wrapper to a session in memory mode, and forgets it', () => {
    const s = setup('memory');
    const a = s.sessions.for('s1', s.raw);
    expect(a).not.toBeNull();
    expect(s.sessions.for('s1', s.raw)).toBe(a);
    expect(s.sessions.for('s2', s.raw)).not.toBe(a);
    s.sessions.forget('s1');
    expect(s.sessions.for('s1', s.raw)).not.toBe(a);
  });

  test('gives none to an unnamed person', () => {
    expect(setup('memory', '').sessions.for('s1', setup('memory').raw)).toBeNull();
  });

  test('removes the copy once when the mode is not memory, and keeps the outbox', async () => {
    const s = setup('memory');
    s.fs.files.set('/home/me/.podium/brain/copy-maya_podium.local.json', '{}');
    s.fs.files.set('/home/me/.podium/brain/outbox-maya_podium.local.json', '{}');
    s.setMode('sync');
    expect(s.sessions.for('s1', s.raw)).toBeNull();
    await Promise.resolve();
    expect(s.fs.names()).toEqual(['outbox-maya_podium.local.json']);
    s.fs.files.set('/home/me/.podium/brain/copy-maya_podium.local.json', '{}');
    expect(s.sessions.for('s1', s.raw)).toBeNull();
    await Promise.resolve();
    expect(s.fs.names()).toContain('copy-maya_podium.local.json');
    s.setMode('memory');
    expect(s.sessions.for('s1', s.raw)).not.toBeNull();
    s.setMode('off');
    expect(s.sessions.for('s1', s.raw)).toBeNull();
    await Promise.resolve();
    expect(s.fs.names()).toEqual(['outbox-maya_podium.local.json']);
  });
});

describe('a connection that failed is down, in every form the call path reports it (#1432)', () => {
  // The Claude Code helper answers a refused or reset connection with a 502 whose body names the failure; a harness that has no helper
  // reports `unreachable`. A real answer from Podium (4xx, 5xx) is not a failure to connect.
  const helperFailure = (code: string): PeerCallOutcome => json(502, { error: code, message: `connect ${code} 127.0.0.1:4380` });
  const CODES = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EAI_AGAIN', 'UPSTREAM_ERROR'];

  for (const code of CODES) {
    test(`${code}: a read is served from the copy and a save waits`, async () => {
      const w = world(okAnswer);
      await w.off.call('GET', `${BRAIN}/memories/m1`);
      w.down = helperFailure(code);
      const read = await w.off.call('GET', `${BRAIN}/memories/m1`);
      expect(JSON.parse((read as { text: string }).text).offline.at).toBe(T0);
      const io = { sessionId: 's1', call: w.off.call };
      const saved = await runBrainTool('podium_brain_save', { id: 'm1', version: 'v1', body: 'new' }, { subagent: false, io, off: () => 'off' });
      expect(saved).toContain('Queued');
      expect(saved).not.toContain(code);
    });
  }

  test('a thrown connection error that reached the caller as text is down too', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    for (const text of ['fetch failed', 'connect ECONNREFUSED 127.0.0.1:4380', 'getaddrinfo ENOTFOUND podium.test']) {
      w.down = { status: 502, text: JSON.stringify({ error: text }) };
      expect(JSON.parse(((await w.off.call('GET', `${BRAIN}/memories/m1`)) as { text: string }).text).offline.at).toBe(T0);
    }
  });

  test('a real answer from Podium is not down, and is not mistaken for a failure to connect', async () => {
    for (const out of [json(404, { error: 'No such memory' }), json(403, { code: 'read-only', error: 'ECONNREFUSED is in the words' }), json(500, { error: 'boom' }), json(502, { error: 'bad gateway' }), json(503, { error: 'busy' })]) {
      const w = world(okAnswer);
      await w.off.call('GET', `${BRAIN}/memories/m1`);
      w.down = out;
      expect(await w.off.call('GET', `${BRAIN}/memories/m1`)).toBe(out);
      expect(await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'x' })).toBe(out);
    }
  });
});

describe('a failed connection with nothing to serve or queue answers as unreachable does (#1432)', () => {
  const helperDown = json(502, { error: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:4380' });
  const CASES: [string, Record<string, unknown>][] = [
    ['podium_brain_delete', { id: 'm1', version: 'v1', reason: 'out of date' }],
    ['podium_brain_flag', { id: 'm1', reason: 'out of date' }],
    ['podium_brain_flag', { id: 'm1', clear: true }],
    ['podium_brain_vote', { id: 'm1', reason: 'up' }],
    ['podium_brain_checked', { id: 'm1' }],
    ['podium_brain_approve', { requestId: 'r1', outcome: 'approve' }],
    ['podium_brain_request', { action: 'withdraw', requestId: 'r1' }],
    ['podium_brain_requests', { state: 'pending' }],
    ['podium_brain_resource', { id: 'm1', resource: 'x1' }],
  ];
  const READS: [string, Record<string, unknown>][] = [['podium_brain_get', { id: 'm1' }], ['podium_brain_search', { query: 'deploy' }], ['podium_brain_tags', {}]];
  const run = (w: ReturnType<typeof world>, name: string, input: Record<string, unknown>) => runBrainTool(name as 'podium_brain_get', input, { subagent: false, io: { sessionId: 's1', call: w.off.call }, off: () => 'off' });

  for (const [name, input] of [...CASES, ...READS]) {
    test(`${name} ${JSON.stringify(input)} with an empty copy`, async () => {
      const a = world(okAnswer);
      a.down = 'unreachable';
      const want = await run(a, name, input);
      expect(want).toContain('cannot be reached');
      const b = world(okAnswer);
      b.down = helperDown;
      const got = await run(b, name, input);
      expect(got).toBe(want);
      expect(got).not.toContain('ECONNREFUSED');
    });
  }

  test('without the offline layer (sync mode) a failed connection reads the same', async () => {
    for (const [name, input] of [...CASES, ...READS]) {
      const io = (out: PeerCallOutcome) => ({ sessionId: 's1', call: async () => out });
      const want = await runBrainTool(name as 'podium_brain_get', input, { subagent: false, io: io('unreachable'), off: () => 'off' });
      expect(await runBrainTool(name as 'podium_brain_get', input, { subagent: false, io: io(helperDown), off: () => 'off' })).toBe(want);
    }
  });

  test('a real answer keeps its own words', async () => {
    for (const out of [json(404, { error: 'No such memory' }), json(403, { code: 'read-only', error: 'ECONNREFUSED is in the words' }), json(500, { error: 'boom' }), json(502, { error: 'bad gateway' })]) {
      const text = await runBrainTool('podium_brain_vote', { id: 'm1', reason: 'up' }, { subagent: false, io: { sessionId: 's1', call: async () => out }, off: () => 'off' });
      expect(text).not.toContain('cannot be reached');
    }
  });
});

describe('what a sent save leaves in the copy (#1432)', () => {
  /** A server that applies a save: the memory is then at v2 with the text sent. */
  const applying = () => {
    let current = memory('m1');
    return (method: string, path: string, body: unknown): PeerCallOutcome => {
      if (method === 'PUT' && path.endsWith('/memories/m1')) {
        current = memory('m1', { version: 'v2', body: (body as { body: string }).body });
        return json(200, { ok: true, created: false, id: 'm1', version: 'v2', changed: true });
      }
      if (method === 'GET' && path.endsWith('/memories/m1')) return json(200, { ok: true, memory: current });
      return okAnswer(method, path);
    };
  };
  const readOffline = async (w: ReturnType<typeof world>) => JSON.parse(((await w.off.call('GET', `${BRAIN}/memories/m1`)) as { text: string }).text).memory as { body: string; version: string };
  const settle = async (w: ReturnType<typeof world>) => {
    w.down = false;
    w.t += 1000;
    await w.off.call('GET', `${BRAIN}/tags`);
    await w.off.idle();
  };

  test('once the save is sent the copy no longer shows its text over the old version, so the next save is from the version the server has', async () => {
    const w = world(applying());
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'edited' });
    expect(await readOffline(w)).toMatchObject({ body: 'edited', version: 'v1' });
    await settle(w);
    expect(await w.off.queued()).toEqual([]);
    // online again, the memory is read at the version the server has
    expect(await readOffline(w)).toMatchObject({ body: 'edited', version: 'v2' });
    w.down = 'unreachable';
    const again = await readOffline(w);
    expect(again.version).toBe('v2');
    // a second save made from what was just read carries v2 and is sent without a conflict
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: again.version, body: 'second' });
    await settle(w);
    expect(await w.off.conflicts()).toEqual([]);
    expect(await w.off.queued()).toEqual([]);
  });

  test('a copy made before the save is not shown with the sent text over its old version', async () => {
    const w = world(applying());
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'edited' });
    await settle(w);
    w.down = 'unreachable';
    // nothing was read since the send: the copy holds no entry for it, rather than 'edited' over v1
    const out = await w.off.call('GET', `${BRAIN}/memories/m1`);
    const shown = typeof out === 'string' ? null : (JSON.parse(out.text) as { memory?: { body: string; version: string } }).memory;
    expect(shown && shown.body === 'edited' && shown.version === 'v1').toBeFalsy();
  });

  test('keeps the entry while another save of the same memory is still queued', async () => {
    // A second save is made while the first is on its way: it is a new entry, since the first is claimed, and the copy keeps showing it.
    const inner = applying();
    let during: (() => Promise<unknown>) | null = null;
    let second: Promise<unknown> | null = null;
    const w = world((m, p, b) => {
      const out = inner(m, p, b);
      if (m === 'PUT' && during) {
        w.down = 'unreachable';
        second = during();
        during = null;
      }
      return out;
    });
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    w.down = 'unreachable';
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'edited' });
    during = () => w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'third' });
    await settle(w);
    await second;
    await w.off.idle();
    expect(await w.off.queued()).toHaveLength(1);
    w.down = 'unreachable';
    expect(await readOffline(w)).toMatchObject({ body: 'third' });
  });

  test('keeps only the last 100 conflicts', async () => {
    const w = world((m, p) => (m === 'PUT' ? json(409, { ok: false, code: 'version-mismatch', error: 'moved' }) : okAnswer(m, p)));
    for (let i = 0; i < 105; i++) {
      w.down = 'unreachable';
      await w.off.call('PUT', `${BRAIN}/memories/m${i}`, { version: 'v1', body: `b${i}` });
      await settle(w);
    }
    const kept = await w.off.conflicts();
    expect(kept).toHaveLength(100);
    expect(kept[99]!.memoryId).toBe('m104');
    expect(kept[0]!.memoryId).toBe('m5');
  });
});

describe('the session-start load (#1430)', () => {
  const stopped = (w: ReturnType<typeof world>) => (w.down = 'unreachable');
  const loadBody = async (w: ReturnType<typeof world>) => JSON.parse(((await w.off.call('GET', `${BRAIN}/load`)) as { text: string }).text);

  test('fills the copy with the summaries it holds, dated, and answers the same load from it when Podium cannot be reached', async () => {
    const w = world((m, p) => (p.endsWith('/load') ? json(200, loadOf([loaded(memory('m1'), { pinned: true, weight: 1 }), loaded(projectMemory('p1', { name: 'deploy notes' }), { weight: 5 })])) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/load`);
    expect(await w.off.contactAt()).toBe(T0);
    w.t += 2 * DAY;
    stopped(w);
    const body = await loadBody(w);
    expect(body).toMatchObject({ ok: true, mode: 'memory', offline: { at: T0 }, project: { id: 7, name: 'podium' }, projectKnown: true, total: 2 });
    // pinned first, then by weight
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['m1', 'p1']);
    expect(body.items[0]).toMatchObject({ pinned: true, name: 'name m1' });
    expect(JSON.stringify(body)).not.toContain('body of');
    const noted = await w.off.shown();
    expect(noted.map((s) => [s.via, s.projectId, s.ids])).toEqual([['load', 7, ['p1']]]);
  });

  test('a load of another project is not answered with this one\'s memories, and a session that never saw its project gets only the Global ones', async () => {
    const fs = new MemFs();
    const first = world((m, p) => (p.endsWith('/load') ? json(200, loadOf([loaded(memory('m1')), loaded(projectMemory('p1'))])) : okAnswer(m, p)), { fs });
    await first.off.call('GET', `${BRAIN}/load`);
    // a new process: the copy is there, the session has not seen a project
    const second = world(okAnswer, { fs });
    second.down = 'unreachable';
    const body = await loadBody(second);
    expect(body.projectKnown).toBe(false);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['m1']);
  });

  test('a load drops what the copy held for the same scope and the load no longer holds: a purge, or a lost project', async () => {
    let items = [loaded(memory('m1')), loaded(projectMemory('p1')), loaded(projectMemory('p2'))];
    const w = world((m, p) => (p.endsWith('/load') ? json(200, loadOf(items)) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/load`);
    items = [loaded(projectMemory('p2'))];
    await w.off.call('GET', `${BRAIN}/load`);
    stopped(w);
    const body = await loadBody(w);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(['p2']);
  });

  test('a load cut to its list drops only what an earlier load held, and leaves what a search or an open cached', async () => {
    let items = [loaded(memory('m1')), loaded(projectMemory('p1'))];
    let total = 2;
    const w = world((m, p) => (p.endsWith('/load') ? json(200, loadOf(items, { total })) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m9`).catch(() => undefined);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    await w.off.call('GET', `${BRAIN}/load`);
    items = [loaded(projectMemory('p1'))];
    total = 400;
    await w.off.call('GET', `${BRAIN}/load`);
    stopped(w);
    const ids = (await loadBody(w)).items.map((i: { id: string }) => i.id);
    // m1 was in the first load and not in the second (dropped); the search's p1 stays and so would any memory only a search saw
    expect(ids).toEqual(['p1']);
  });

  test('drops a memory only a search or an open cached when a load does not hold it, in any project, and keeps what another project\'s load held', async () => {
    const other = (id: string) => ({ ...loaded(projectMemory(id)), projectId: 8 });
    let items: Record<string, unknown>[] = [loaded(projectMemory('p1')), other('o1')];
    const w = world((m, p) => (p.endsWith('/load') ? json(200, loadOf(items, { total: 400 })) : okAnswer(m, p)));
    // a body opened here, and a search's summary of another project that no load held
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    await w.off.call('POST', `${BRAIN}/search`, { query: 'x' });
    await w.off.call('GET', `${BRAIN}/load`);
    stopped(w);
    const ids = (await loadBody(w)).items.map((i: { id: string }) => i.id);
    // m1 (opened, never in a load) is gone; p1 stays as the load held it; o1 is another project's and is not in this session's answer
    expect(ids).toEqual(['p1']);
    w.down = false;
    items = [loaded(projectMemory('p1'))];
    await w.off.call('GET', `${BRAIN}/load`);
    expect(JSON.parse(w.fs.files.get('/home/me/.podium/brain/copy-maya.json')!).entries.o1).toBeDefined();
  });

  test('a load that says the session is not in memory mode removes the copy', async () => {
    let mode = 'memory';
    const w = world((m, p) => (p.endsWith('/load') ? json(200, loadOf([], { mode })) : okAnswer(m, p)));
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    expect(w.fs.names()).toContain('copy-maya.json');
    mode = 'sync';
    await w.off.call('GET', `${BRAIN}/load`);
    expect(w.fs.names()).not.toContain('copy-maya.json');
    expect(await w.off.contactAt()).toBeNull();
  });

  test('does not touch a memory with a save waiting', async () => {
    const w = world(okAnswer);
    await w.off.call('GET', `${BRAIN}/memories/m1`);
    stopped(w);
    await w.off.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', name: 'edited' });
    w.down = false;
    // the load runs on the next contact; the pending edit is kept until it is sent
    await w.off.call('GET', `${BRAIN}/load`);
    await w.off.idle();
    expect(await w.off.queued()).toHaveLength(0);
  });
});

describe('what a report says of the brain (#1693)', () => {
  const COPY = '/d/brain/copy-maya_podium.test.json';
  const OUTBOX = '/d/brain/outbox-maya_podium.test.json';
  const BASE_LINE = 'podium v1.8.0 ● 2 live';

  function sessions(over: { mode?: BrainMode; user?: string; fs?: MemFs } = {}) {
    const x = { mode: over.mode ?? ('memory' as BrainMode), t: T0, fs: over.fs ?? new MemFs(), reads: [] as string[] };
    const read = x.fs.read.bind(x.fs);
    x.fs.read = async (path) => {
      x.reads.push(path);
      return read(path);
    };
    const s = new OfflineSessions({ fs: x.fs, dir: '/d', now: () => x.t, mode: () => x.mode, user: () => over.user ?? 'Maya', server: () => 'https://podium.test' });
    return Object.assign(x, { s });
  }
  const shown = (words: string | null, base = BASE_LINE) => ({ base, words });

  test('says nothing with the brain off', async () => {
    const x = sessions({ mode: 'off' });
    expect(await x.s.report(shown('live brain'))).toBeUndefined();
    expect(x.fs.writes).toBe(0);
  });

  test('the copy by its date and count, and each waiting change by name, kind and time, never its text', async () => {
    const x = sessions();
    let down = false;
    const call = async (method: string, path: string): Promise<PeerCallOutcome> => (down ? 'unreachable' : okAnswer(method, path));
    const o = x.s.for('s1', call)!;
    await o.call('GET', `${BRAIN}/memories/m1`);
    await o.idle();
    down = true;
    x.t = T0 + 1000;
    await o.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'SECRET TEXT' });
    await o.call('POST', `${BRAIN}/memories`, { name: 'a new one', body: 'SECRET TEXT' });
    await o.call('POST', `${BRAIN}/requests`, { action: 'remove', memoryId: 'm1', version: 'v1', reason: 'SECRET TEXT' });
    await o.call('POST', `${BRAIN}/requests`, { action: 'link', memoryId: 'gone', version: 'v1' });
    x.reads.length = 0;
    const state = await x.s.report(shown('offline copy'));
    expect(state).toEqual({
      line: `${BASE_LINE} · offline copy`,
      copy: { at: T0, memories: 1 },
      waiting: 4,
      outbox: [
        { name: 'name m1', kind: 'save', at: T0 + 1000 },
        { name: 'a new one', kind: 'create', at: T0 + 1000 },
        { name: 'name m1', kind: 'request', at: T0 + 1000 },
        { name: 'A memory', kind: 'request', at: T0 + 1000 },
      ],
    });
    expect(JSON.stringify(state)).not.toContain('SECRET TEXT');
    expect(x.reads, 'a heartbeat never reads the copy').not.toContain(COPY);
  });

  test('a change request says its project by name, from the memory it is about or the session\'s, and nothing else does', async () => {
    const x = sessions();
    let down = false;
    const o = x.s.for('s1', async (method, path) => (down ? 'unreachable' : okAnswer(method, path)))!;
    await o.call('GET', `${BRAIN}/load`);
    await o.idle();
    down = true;
    await o.call('POST', `${BRAIN}/requests`, { action: 'update', memoryId: 'p1', version: 'v1' });
    await o.call('POST', `${BRAIN}/requests`, { action: 'add', name: 'a new rule' });
    await o.call('POST', `${BRAIN}/memories`, { name: 'a new one', body: 'b' });
    expect((await x.s.report(null))!.outbox.map((e) => e.project)).toEqual(['podium', 'podium', undefined]);
  });

  test('a queued save renamed while it waits shows its new name, and the name is not sent', async () => {
    const x = sessions();
    let down = true;
    const bodies: unknown[] = [];
    const o = x.s.for('s1', async (method, path, body) => {
      if (down) return 'unreachable';
      bodies.push(body);
      return okAnswer(method, path);
    })!;
    await o.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', body: 'b' });
    expect((await x.s.report(null))!.outbox[0]!.name).toBe('A memory');
    await o.call('PUT', `${BRAIN}/memories/m1`, { version: 'v1', name: 'renamed' });
    expect((await x.s.report(null))!.outbox[0]!.name).toBe('renamed');
    down = false;
    await o.call('GET', `${BRAIN}/tags`);
    await o.idle();
    expect(bodies).toContainEqual({ version: 'v1', body: 'b', name: 'renamed' });
    expect((await x.s.report(null))!.waiting).toBe(0);
  });

  test('outside memory mode nothing is drained, so nothing is said to wait, and what is on disk stays', async () => {
    const x = sessions({ mode: 'sync' });
    const file = JSON.stringify({ v: 1, queued: [{ id: 'q1', at: 1, kind: 'create', body: { name: 'left behind' } }], conflicts: [], shown: [] });
    x.fs.files.set(OUTBOX, file);
    expect(await x.s.report(null)).toMatchObject({ waiting: 0, outbox: [] });
    expect(x.fs.files.get(OUTBOX)).toBe(file);
    x.mode = 'memory';
    expect((await x.s.report(null))!.waiting).toBe(1);
  });

  test('cuts a long outbox and a long name, and counts all that wait; a conflict does not wait', async () => {
    const x = sessions();
    const queued = Array.from({ length: 130 }, (_, i) => ({ id: `q${i}`, at: i, kind: 'create', body: { name: 'n'.repeat(400) } }));
    x.fs.files.set(OUTBOX, JSON.stringify({ v: 1, queued, conflicts: [{ id: 'c', body: { name: 'conflicted' } }], shown: [] }));
    const state = (await x.s.report(null))!;
    expect(state.copy).toBeNull();
    expect(state.waiting).toBe(130);
    expect(state.outbox).toHaveLength(100);
    expect(state.outbox[0]!.name.length).toBeLessThanOrEqual(200);
  });

  test('a copy from before the summary gets one, an expired copy is none, and a removed one leaves no summary', async () => {
    const x = sessions();
    x.fs.files.set(COPY, JSON.stringify({ v: 1, contactAt: T0, entries: { a: {}, b: {} } }));
    expect((await x.s.report(null))!.copy).toEqual({ at: T0, memories: 2 });
    x.reads.length = 0;
    expect((await x.s.report(null))!.copy).toEqual({ at: T0, memories: 2 });
    expect(x.reads).not.toContain(COPY);
    x.t = T0 + COPY_TTL_MS;
    expect((await x.s.report(null))!.copy).toBeNull();
    x.t = T0;
    await x.s.for('s1', async () => 'unreachable')!.purge();
    expect(x.fs.names()).toEqual([]);
    expect((await x.s.report(null))!.copy).toBeNull();
  });

  test('a line is kept when it changes, so two sessions that differ do not take turns', async () => {
    const fs = new MemFs();
    const one = sessions({ fs });
    const two = sessions({ fs });
    const first = `${BASE_LINE} · live brain`;
    expect((await one.s.report(shown('live brain')))!.line).toBe(first);
    // Another session that has not asked the brain yet, and one still connecting or cut off, keep nothing.
    expect((await two.s.report(shown(null)))!.line).toBe(first);
    expect((await two.s.report(shown('offline copy', 'podium v1.8.0 ○ offline')))!.line).toBe(first);
    const second = `${BASE_LINE} · offline copy`;
    expect((await two.s.report(shown('offline copy')))!.line).toBe(second);
    expect((await one.s.report(shown('live brain')))!.line).toBe(second);
    expect((await two.s.report(shown('offline copy')))!.line).toBe(second);
    // With the status line off there is none.
    expect((await one.s.report(null))!.line).toBeUndefined();
  });

  test('in sync mode the line has no words for the brain', async () => {
    const x = sessions({ mode: 'sync' });
    expect((await x.s.report(shown(null)))!.line).toBe(BASE_LINE);
  });

  test('with no user name there is no copy or outbox to say, and files that cannot be read say nothing', async () => {
    const x = sessions({ user: '' });
    expect(await x.s.report(shown('live brain'))).toEqual({ line: `${BASE_LINE} · live brain`, copy: null, waiting: 0, outbox: [] });
    const broken = sessions();
    broken.fs.read = async () => {
      throw new Error('no');
    };
    expect(await broken.s.report(null)).toBeUndefined();
  });
});
