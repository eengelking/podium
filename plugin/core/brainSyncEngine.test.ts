// The shared sync engine (#1409, SPEC 13.5): every row of the table of rules that is the reporter's job and every guard, over a fake folder, a fake state file, a toy memory format and a fake server that answers
// with the real wire types. The fake server decides outcomes the way the real planner does for the rows it needs (`server/src/brain/syncPlan.ts`), and a test may script a plan answer to reach a row it does not.
import { describe, test, expect } from 'claude-code/testing';
import { syncCleanRecord, syncRecordHash, syncNormalizedName, type SyncPlanAnswer, type SyncPlanEntry, type SyncPlanRequest, type SyncRecord, type SyncRecordIn } from './brainSync.ts';
import { runSync, syncReport, type SyncIo } from './brainSyncEngine.ts';
import { applySyncPatch, type MemoryFormat, type SyncFolderState, type SyncFs, type SyncParsed, type SyncResourceFormat, type SyncStat, type SyncStateStore, type SyncSummary } from './brainSyncEngineTypes.ts';
import { secretPatternNames } from './diffRedact.ts';
import type { PeerCallOutcome } from './peerTools.ts';

const ROOT = '/mem';
/** An edit of the toy memory's body that is not a shrink to under half of it. */
const EDITED = 'one\ntwo\nthree\nfour\nfive edited';
const KEY =`AKIA${'Q3EGWXLZ7P2NRTVB'}`;
const rec = (over: Partial<SyncRecord> = {}): SyncRecord => ({ type: 'feedback', name: 'Tabs', description: 'When editing', body: 'one\ntwo\nthree\nfour\nfive', tags: ['style'], resources: [], ...over });

// ---- a fake folder -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------

class FakeFs implements SyncFs {
  files = new Map<string, { text: string; mode: number }>();
  links = new Map<string, string>();
  writes: string[] = [];
  removes: string[] = [];
  /** Changes what a write leaves on disk, to reach the read-back check. */
  corrupt: ((text: string) => string) | null = null;
  rootMissing = false;
  /** Called with every read, to change a file between the engine's read and its write. */
  onRead: ((path: string) => void) | null = null;

  private dirs(): Set<string> {
    const out = new Set<string>(this.rootMissing ? [] : [ROOT]);
    for (const p of this.files.keys()) for (let i = p.lastIndexOf('/'); i > ROOT.length; i = p.lastIndexOf('/', i - 1)) out.add(p.slice(0, i));
    return out;
  }

  async stat(path: string): Promise<SyncStat> {
    const link = this.links.get(path);
    if (link !== undefined) return { kind: this.dirs().has(link) ? 'dir' : 'file', isLink: true, realPath: link, mode: 0o644 };
    const f = this.files.get(path);
    if (f) return { kind: 'file', isLink: false, realPath: path, mode: f.mode };
    if (this.dirs().has(path)) return { kind: 'dir', isLink: false, realPath: path, mode: 0o755 };
    return { kind: 'none', isLink: false, realPath: null, mode: null };
  }

  async list(dir: string): Promise<string[] | null> {
    if (!this.dirs().has(dir)) return null;
    const out = new Set<string>();
    for (const p of [...this.files.keys(), ...this.links.keys()]) if (p.startsWith(`${dir}/`)) out.add(p.slice(dir.length + 1).split('/')[0]!);
    return [...out];
  }

  async read(path: string): Promise<string | null> {
    this.onRead?.(path);
    return this.files.get(this.links.get(path) ?? path)?.text ?? null;
  }

  async writeReplace(path: string, text: string, mode: number | null): Promise<void> {
    this.writes.push(path);
    this.files.set(path, { text: this.corrupt ? this.corrupt(text) : text, mode: mode ?? 0o644 });
  }

  async remove(path: string): Promise<void> {
    this.removes.push(path);
    this.files.delete(path);
  }

  put(name: string, text: string, mode = 0o644): void {
    this.files.set(`${ROOT}/${name}`, { text, mode });
  }

  text(name: string): string | undefined {
    return this.files.get(`${ROOT}/${name}`)?.text;
  }
}

// ---- a toy memory format ------------------------------------------------------------------------------------------------------------------------------------------------------------------

/** `TYPE|NAME|DESCRIPTION|TAGS|KEEP` on the first line, the body after it. The KEEP field stands for frontmatter the brain does not own. */
const toy: MemoryFormat = {
  isManaged: (n) => n.endsWith('.md') && n !== 'MEMORY.md' && !n.includes('/'),
  parse(_f, text): SyncParsed {
    const nl = text.indexOf('\n');
    const head = (nl < 0 ? text : text.slice(0, nl)).split('|');
    if (head.length !== 5) return { ok: false };
    return { ok: true, main: { type: head[0] as SyncRecord['type'], name: head[1]!, description: head[2]!, tags: head[3] ? head[3].split(',') : [], body: nl < 0 ? '' : text.slice(nl + 1) }, keep: head[4] };
  },
  render: (m, keep) => `${m.type}|${m.name}|${m.description}|${m.tags.join(',')}|${(keep as string | null) ?? ''}\n${m.body}\n`,
  fileNameFor: (n) => `${n}.md`,
  resources: <SyncResourceFormat>{
    dir: (f) => f.replace(/\.md$/, '.res'),
    fileNameFor: (n) => `${n}.txt`,
    parse: (_f, text) => {
      const nl = text.indexOf('\n');
      const head = text.slice(0, nl).split('|');
      return head.length === 2 ? { name: head[0]!, description: head[1]!, content: text.slice(nl + 1) } : null;
    },
    render: (p) => `${p.name}|${p.description}\n${p.content}\n`,
  },
  index: {
    fileName: 'MEMORY.md',
    apply(text, changes) {
      let lines = (text ?? '').split('\n').filter((l, i, a) => l !== '' || i < a.length - 1);
      for (const c of changes) {
        const at = lines.findIndex((l) => l.includes(`](${c.fileName})`));
        if (c.kind === 'remove') lines = lines.filter((_, i) => i !== at);
        else if (at >= 0) lines[at] = `- [${c.main.name}](${c.fileName})`;
        else lines.push(`- [${c.main.name}](${c.fileName})`);
      }
      return `${lines.join('\n')}\n`;
    },
  },
  links: { extract: (b) => [...b.matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1]!) },
};

/** A local file the toy format reads back as `record` (a resource goes in `res`). */
const fileOf = (r: SyncRecord | SyncRecordIn, keep = ''): string => toy.render({ type: r.type, name: r.name, description: r.description, body: r.body, tags: r.tags }, keep);

// ---- a fake state file ------------------------------------------------------------------------------------------------------------------------------------------------------------------

class FakeState implements SyncStateStore {
  value: SyncFolderState | null = null;
  held = false;
  locks = 0;
  /** Another session's write between this one's read and write. */
  interleave: ((s: FakeState) => void) | null = null;
  async read(): Promise<SyncFolderState | null> {
    return this.value && structuredClone(this.value);
  }
  async update(_id: string, change: (c: SyncFolderState | null) => SyncFolderState): Promise<void> {
    this.interleave?.(this);
    this.interleave = null;
    this.value = change(this.value && structuredClone(this.value));
  }
  /** The state of another folder this one can take over (#1411), and the ids it was asked to take over. */
  adoptable: SyncFolderState | null = null;
  adopted: string[] = [];
  async adopt(folderId: string, from: string): Promise<boolean> {
    this.adopted.push(from);
    if (!this.adoptable) return false;
    this.value = { ...structuredClone(this.adoptable), folderId, path: this.value?.path ?? this.adoptable.path };
    this.adoptable = null;
    return true;
  }
  async lock(): Promise<(() => Promise<void>) | null> {
    if (this.held) return null;
    this.held = true;
    this.locks++;
    return async () => void (this.held = false);
  }
}

// ---- a fake server ------------------------------------------------------------------------------------------------------------------------------------------------------------------------

interface Mem {
  id: string;
  state: 'active' | 'trashed';
  cur: string;
}

const out = (status: number, body: Record<string, unknown>): PeerCallOutcome => ({ status, text: JSON.stringify(body) });
const hashOf = (r: SyncRecord): Promise<string> => syncRecordHash(syncCleanRecord(r));

/** The server's side of the six routes with the rules of the plan the tests need. A test may set `script` to answer the next plan itself, or `refuse` to refuse a route. */
class FakeServer {
  mems = new Map<string, Mem>();
  versions = new Map<string, SyncRecord>();
  hashes = new Map<string, string>();
  mirrors = new Map<string, string>();
  uploads = new Map<string, { kind: string; files: { name: string; memoryId?: string | null; scan?: string; content?: SyncRecordIn }[]; approved: boolean }>();
  conflicts = new Map<string, string>();
  calls: { method: string; route: string; body: unknown }[] = [];
  direction: 'pull' | 'both' = 'both';
  script: Partial<SyncPlanAnswer> | null = null;
  /** What the person chose for the folder, which every plan answers when it is set (#1411). */
  settings: SyncPlanAnswer['settings'] | undefined;
  refuse: Record<string, { status: number; code: string }> = {};
  /** Runs before the route is answered. */
  before: ((route: string) => Promise<void> | void) | null = null;
  unreachable: 'unreachable' | 'unanswered' | null = null;
  trashesPaused = false;
  n = 0;
  change = 'c1';
  forgetChange = false;

  id = (p: string): string => `${p}${++this.n}`;
  routes = (r: string): { method: string; route: string; body: unknown }[] => this.calls.filter((c) => c.route === r);

  async add(r: SyncRecord, mirrored = false): Promise<string> {
    const id = this.id('m');
    const v = await this.version(r.resources.length > 0 ? this.withIds(r) : r);
    this.mems.set(id, { id, state: 'active', cur: v });
    if (mirrored) this.mirrors.set(id, v);
    return id;
  }

  withIds = (r: SyncRecordIn): SyncRecord => ({ ...r, resources: r.resources.map((x) => ({ ...x, id: x.id ?? this.id('r') })) });

  async version(r: SyncRecord): Promise<string> {
    const v = this.id('v');
    this.versions.set(v, structuredClone(r));
    this.hashes.set(v, await hashOf(r));
    return v;
  }

  async edit(id: string, r: SyncRecord): Promise<string> {
    const v = await this.version(r);
    this.mems.get(id)!.cur = v;
    return v;
  }

  current = (id: string): SyncRecord => this.versions.get(this.mems.get(id)!.cur)!;
  approveAll(id: string): void {
    this.uploads.get(id)!.approved = true;
  }

  async call(method: 'GET' | 'POST', route: string, body?: unknown): Promise<PeerCallOutcome> {
    this.calls.push({ method, route, body });
    if (this.unreachable) return this.unreachable;
    await this.before?.(route);
    const r = this.refuse[route];
    if (r) return out(r.status, { ok: false, code: r.code });
    const b = body as Record<string, any>;
    if (route === '/plan') return out(200, { ...(await this.plan(b as SyncPlanRequest)) });
    if (route.startsWith('/versions/')) {
      const rec = this.versions.get(decodeURIComponent(route.slice(10)));
      return rec ? out(200, { ok: true, record: rec, memoryId: 'x', version: route.slice(10), parent: null, mergedFrom: null }) : out(404, { ok: false, code: 'not-found' });
    }
    if (route === '/push') return out(...(await this.push(b)));
    if (route === '/conflicts') {
      const side = await this.version(this.withIds(b.record));
      const made = !this.conflicts.has(b.memoryId);
      this.conflicts.set(b.memoryId, side);
      return out(200, { ok: true, conflictId: `k-${b.memoryId}`, made, serverVersion: this.mems.get(b.memoryId)!.cur, sideVersion: side, change: this.change });
    }
    if (route === '/uploads') {
      const id = this.id('u');
      this.uploads.set(id, { kind: b.kind, files: b.files, approved: false });
      return out(201, { ok: true, id, files: b.files.length, change: this.change });
    }
    return out(...(await this.confirm(b)));
  }

  private async push(b: Record<string, any>): Promise<[number, Record<string, unknown>]> {
    const rec = this.withIds(b.record);
    if (b.memoryId === null) {
      const id = await this.add(rec);
      return [201, { ok: true, memoryId: id, version: this.mems.get(id)!.cur, created: true, changed: true, change: this.change }];
    }
    const m = this.mems.get(b.memoryId)!;
    if (m.cur !== b.version) return [409, { ok: false, code: 'version-mismatch' }];
    const same = (await hashOf(rec)) === this.hashes.get(m.cur);
    const v = same ? m.cur : await this.edit(m.id, rec);
    return [200, { ok: true, memoryId: m.id, version: v, created: false, changed: !same, change: this.change }];
  }

  private async confirm(b: Record<string, any>): Promise<[number, Record<string, unknown>]> {
    if (b.trashed.length > 0 && this.trashesPaused) return [409, { ok: false, code: 'paused' }];
    for (const e of b.entries) this.mirrors.set(e.memoryId, e.version);
    for (const id of b.dropped) this.mirrors.delete(id);
    const trashed: string[] = [];
    for (const t of b.trashed) {
      this.mems.get(t.memoryId)!.state = 'trashed';
      this.mirrors.delete(t.memoryId);
      trashed.push(t.memoryId);
    }
    if (b.upload) this.uploads.delete(b.upload);
    return [200, { ok: true, mirrors: b.entries.length, dropped: b.dropped.length, trashed, notTrashed: [], change: this.change }];
  }

  private async plan(req: SyncPlanRequest): Promise<SyncPlanAnswer> {
    const up = req.upload ? this.uploads.get(req.upload) : undefined;
    const upload = up ? { approved: up.approved ? up.files.length : 0, total: up.files.length } : null;
    const answer = (entries: SyncPlanEntry[], over: Partial<SyncPlanAnswer> = {}): SyncPlanAnswer => ({
      ok: true, status: entries.some((e) => e.held) ? 'paused' : 'ok', direction: this.direction, change: this.change, pause: null, notices: this.forgetChange ? ['restore'] : [], entries, upload, ...(this.settings ? { settings: this.settings } : {}), ...over,
    });
    if (this.script) return answer(this.script.entries ?? [], this.script);
    const first = req.entries.length === 0 && this.mirrors.size === 0;
    if (!req.folder.exists || !req.folder.readable || (!first && req.folder.managedFiles < 1)) {
      return answer(req.entries.map((e) => this.e('nothing', 'folder', { memoryId: e.memoryId })), { notices: ['folder'] });
    }
    const entries: SyncPlanEntry[] = [];
    const seen = new Set<string>();
    for (const e of req.entries) {
      seen.add(e.memoryId);
      entries.push(await this.entry(e));
    }
    const taken = new Set<string>();
    for (const f of req.files) {
      const hit = [...this.mems.values()].find((m) => m.state === 'active' && !seen.has(m.id) && !taken.has(m.id) && this.hashes.get(m.cur) === f.hash);
      if (hit) {
        taken.add(hit.id);
        entries.push(this.e('nothing', 'adopt', { memoryId: hit.id, file: f.file, version: hit.cur, rebase: true }));
      } else entries.push(this.direction === 'pull' ? this.e('nothing', 'not-uploaded', { file: f.file }) : this.e('import-needed', 'new-file', { file: f.file }));
    }
    for (const m of this.mems.values()) if (m.state === 'active' && !seen.has(m.id) && !taken.has(m.id)) entries.push(this.e('write', 'new-on-server', { memoryId: m.id, version: m.cur, name: this.versions.get(m.cur)!.name }));
    if (first && !up?.approved) for (const e of entries) if (e.outcome !== 'nothing') e.held = 'first-sync';
    return answer(entries, first ? { pause: { reasons: ['first-sync'], localChanges: 0, trashes: 0, trashesToday: 0 } } : {});
  }

  private e(outcome: SyncPlanEntry['outcome'], reason: SyncPlanEntry['reason'], over: Partial<SyncPlanEntry> = {}): SyncPlanEntry {
    return { outcome, reason, memoryId: null, file: null, name: null, version: null, base: null, ...over };
  }

  /** The rows of SPEC 13.5 for a file that has an entry. */
  private async entry(e: SyncPlanRequest['entries'][number]): Promise<SyncPlanEntry> {
    const m = this.mems.get(e.memoryId)!;
    const base = this.mirrors.get(e.memoryId) ?? null;
    const at = (outcome: SyncPlanEntry['outcome'], reason: SyncPlanEntry['reason'], over: Partial<SyncPlanEntry> = {}): SyncPlanEntry => this.e(outcome, reason, { memoryId: e.memoryId, base, version: m.cur, name: this.versions.get(m.cur)!.name, ...over });
    if (e.hash === 'unreadable') return at('nothing', 'unreadable');
    const baseHash = this.hashes.get(base!);
    const gone = m.state !== 'active';
    if (gone) return e.hash === 'missing' ? at('drop', 'gone') : e.hash === baseHash ? at('delete', 'server-delete', { on: 'file', version: null }) : at('conflict', 'delete-against-edit', { version: null });
    const serverSame = this.hashes.get(m.cur) === baseHash;
    if (e.hash === 'missing') return !serverSame ? at('conflict', 'edit-against-delete') : this.direction === 'pull' ? at('nothing', 'deleted-here') : at('delete', 'local-delete', { on: 'server' });
    if (e.hash === baseHash) return serverSame ? at('nothing', 'same') : at('write', 'fast-forward');
    if (serverSame) return this.direction === 'pull' ? at('nothing', 'not-uploaded') : at('push', 'local-edit');
    if (e.hash === this.hashes.get(m.cur)) return at('nothing', 'converged', { rebase: true });
    return at(this.direction === 'pull' || this.conflicts.has(e.memoryId) ? 'conflict' : 'merge', 'both-changed');
  }

  /** What the console's resolution does: the server's version is the chosen text, and the stored side becomes the mirror's base. */
  async settle(id: string, text: SyncRecord): Promise<void> {
    await this.edit(id, text);
    this.mirrors.set(id, this.conflicts.get(id)!);
    this.conflicts.delete(id);
  }
}

const emptySum = (): SyncSummary => ({
  ran: false, reason: null, direction: null,
  counts: { written: 0, pushed: 0, merged: 0, imported: 0, converged: 0, adopted: 0, removed: 0, trashed: 0, dropped: 0, conflicts: 0, notUploaded: 0, unreadable: 0, left: 0, held: 0, refused: 0 },
  conflicts: [], skipped: [], secrets: [], shrunk: [], awaiting: null, notices: [], links: [],
});

interface Setup {
  fs: FakeFs;
  server: FakeServer;
  state: FakeState;
  io: SyncIo;
  run: () => Promise<SyncSummary>;
}

function setup(over: Partial<SyncIo> = {}): Setup {
  const fs = new FakeFs();
  const server = new FakeServer();
  const state = new FakeState();
  const io: SyncIo = { harness: 'toy', folderId: 'f1', root: ROOT, includeGlobal: false, format: toy, fs, call: (m, r, b) => server.call(m, r, b), state, scan: secretPatternNames, now: () => 1000, ...over };
  fs.put('MEMORY.md', '# Memory\n');
  return { fs, server, state, io, run: () => runSync(io) };
}

/** A folder with a memory the server and the folder both have at one version, with a mirror entry and its base. */
async function synced(s: Setup, r: SyncRecord = rec(), file = 'tabs.md'): Promise<string> {
  const id = await s.server.add(r, true);
  s.fs.put(file, fileOf(r, 'K1'));
  const hash = await hashOf(r);
  const entry = { memoryId: id, baseVersion: s.server.mems.get(id)!.cur, fileName: file, hash, resources: [], syncedAt: 1 };
  s.state.value = s.state.value ? { ...s.state.value, entries: [...s.state.value.entries, entry] } : { folderId: 'f1', path: ROOT, includeGlobal: false, lastChange: 'c1', pending: null, released: [], entries: [entry] };
  return id;
}

const entryOf = (s: Setup, id: string) => s.state.value!.entries.find((e) => e.memoryId === id);

// ---- the first sync, a pause and an approval ------------------------------------------------------------------------------------------------------------------------------------

describe('a first sync is a dry run', () => {
  test('it writes and uploads nothing, lists every file it would upload and write, and waits for the person', async () => {
    const s = setup();
    s.fs.put('mine.md', fileOf(rec({ name: 'Mine', body: 'my text' })));
    s.fs.put('secret.md', fileOf(rec({ name: 'Key', body: `key ${KEY}` })));
    await s.server.add(rec({ name: 'Theirs' }));
    const sum = await s.run();
    expect(s.server.routes('/push')).toEqual([]);
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(s.fs.writes).toEqual([]);
    const list = s.server.routes('/uploads')[0]!.body as { kind: string; files: { name: string; scan?: string; content?: SyncRecordIn; memoryId?: string | null }[] };
    expect(list.kind).toBe('import');
    const byName = Object.fromEntries(list.files.map((f) => [f.name, f]));
    expect(byName['mine.md']!.content?.body).toBe('my text');
    // The secret file is listed with the name of the pattern and never its text.
    expect(byName['secret.md']!.scan).toBeTruthy();
    expect(byName['secret.md']!.content).toBeUndefined();
    expect(JSON.stringify(list)).not.toContain(KEY);
    // A write is listed by its memory, and the server fills in its text.
    expect(list.files.some((f) => f.memoryId && f.content === undefined && f.scan === undefined)).toBe(true);
    expect(sum.awaiting?.files).toBe(3);
    expect(sum.counts.held).toBe(3);
    expect(s.state.value!.pending?.id).toBe(sum.awaiting?.uploadId);
    expect(syncReport(sum)).toContain('wait for your approval');
  });

  test('the next sync does not make the same list again, and once approved carries it out and ends the list', async () => {
    const s = setup();
    s.fs.put('mine.md', fileOf(rec({ name: 'Mine', body: 'my text' })));
    const theirs = await s.server.add(rec({ name: 'Theirs', body: 'server text' }));
    const first = await s.run();
    await s.run();
    expect(s.server.routes('/uploads').length).toBe(1);
    s.server.approveAll(first.awaiting!.uploadId);
    const sum = await s.run();
    expect(sum.counts).toMatchObject({ written: 1, imported: 1, held: 0 });
    expect(s.fs.text('theirs.md')).toContain('server text');
    expect(s.server.mems.size).toBe(2);
    const confirm = s.server.routes('/confirm')[0]!.body as { entries: unknown[]; upload: string };
    expect(confirm.entries.length).toBe(2);
    expect(confirm.upload).toBe(first.awaiting!.uploadId);
    expect(s.state.value!.pending).toBeNull();
    expect(s.state.value!.entries.map((e) => e.fileName).sort()).toEqual(['mine.md', 'theirs.md']);
    expect(entryOf(s, theirs)!.baseVersion).toBe(s.server.mems.get(theirs)!.cur);
    // The index lists the new file and keeps what was there.
    expect(s.fs.text('MEMORY.md')).toBe('# Memory\n- [Theirs](theirs.md)\n');
  });

  test('a second sync with nothing in between changes nothing', async () => {
    const s = setup();
    s.fs.put('mine.md', fileOf(rec({ name: 'Mine' })));
    await s.server.add(rec({ name: 'Theirs' }));
    s.server.approveAll((await s.run()).awaiting!.uploadId);
    await s.run();
    const writes = s.fs.writes.length;
    const calls = s.server.calls.length;
    const state = structuredClone(s.state.value);
    const sum = await s.run();
    expect(s.fs.writes.length).toBe(writes);
    expect(s.fs.removes).toEqual([]);
    expect(s.server.calls.slice(calls).map((c) => c.route)).toEqual(['/plan']);
    expect(s.state.value).toEqual(state);
    expect(Object.values(sum.counts).reduce((a, b) => a + b, 0)).toBe(0);
  });

  test('a list that waits is forgotten when the server no longer has it, and a new one is made', async () => {
    const s = setup();
    s.fs.put('mine.md', fileOf(rec({ name: 'Mine' })));
    const first = await s.run();
    s.server.uploads.delete(first.awaiting!.uploadId);
    s.server.refuse['/plan'] = { status: 404, code: 'not-found' };
    const calls = s.server.calls.length;
    s.server.before = (route) => {
      if (route === '/plan' && s.server.calls.length > calls + 1) delete s.server.refuse['/plan'];
    };
    const sum = await s.run();
    expect(sum.awaiting).not.toBeNull();
    expect(sum.awaiting!.uploadId).not.toBe(first.awaiting!.uploadId);
  });
});

// ---- one memory: every row of the table --------------------------------------------------------------------------------------------------------------------------------------------

describe('the rules for one memory', () => {
  test('same as base on both sides: nothing, and no call but the plan', async () => {
    const s = setup();
    await synced(s);
    const sum = await s.run();
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
    expect(sum.ran).toBe(true);
    expect(Object.values(sum.counts).every((n) => n === 0)).toBe(true);
  });

  test('the file as the harness wrote it, with a different line end and a trailing newline, is the same text', async () => {
    const s = setup();
    await synced(s);
    s.fs.put('tabs.md', fileOf(rec(), 'K1').replace(/\n/g, '\r\n') + '\r\n');
    await s.run();
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
  });

  test('server changed, file as base: a fast-forward writes the server text, keeps what the format keeps, and moves the base', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('MEMORY.md', '# Memory\n- [Other](other.md)\n- [Tabs](tabs.md)\n');
    s.fs.files.get(`${ROOT}/tabs.md`)!.mode = 0o600;
    const v = await s.server.edit(id, rec({ body: 'one\ntwo\nTHREE\nfour\nfive', name: 'Tabs 2' }));
    const sum = await s.run();
    expect(sum.counts.written).toBe(1);
    expect(s.fs.text('tabs.md')).toBe('feedback|Tabs 2|When editing|style|K1\none\ntwo\nTHREE\nfour\nfive\n');
    expect(s.fs.files.get(`${ROOT}/tabs.md`)!.mode).toBe(0o600);
    expect(s.fs.text('MEMORY.md')).toBe('# Memory\n- [Other](other.md)\n- [Tabs 2](tabs.md)\n');
    expect(entryOf(s, id)!.baseVersion).toBe(v);
    expect(s.server.mirrors.get(id)).toBe(v);
    await s.run();
    expect(s.server.routes('/confirm').length).toBe(1);
  });

  test('file changed, server as base: a push whose version is the base, and the base becomes the new version', async () => {
    const s = setup();
    const id = await synced(s);
    const base = s.server.mems.get(id)!.cur;
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    const sum = await s.run();
    expect(sum.counts.pushed).toBe(1);
    const push = s.server.routes('/push')[0]!.body as { memoryId: string; version: string; record: SyncRecordIn };
    expect(push).toMatchObject({ memoryId: id, version: base });
    expect(push.record.body).toBe(EDITED);
    expect(entryOf(s, id)!.baseVersion).toBe(s.server.mems.get(id)!.cur);
    expect(s.server.mirrors.get(id)).toBe(s.server.mems.get(id)!.cur);
    expect(s.fs.writes).toEqual([]);
    await s.run();
    expect(s.server.routes('/push').length).toBe(1);
  });

  test('both changed to the same content: the base becomes the server version and nothing is written or pushed', async () => {
    const s = setup();
    const id = await synced(s);
    const v = await s.server.edit(id, rec({ body: 'same edit' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'same edit' }), 'K1'));
    const sum = await s.run();
    expect(sum.counts.converged).toBe(1);
    expect(s.server.routes('/push')).toEqual([]);
    expect(s.fs.writes).toEqual([]);
    expect(entryOf(s, id)!.baseVersion).toBe(v);
  });

  test('both changed, different lines: a three-way merge, pushed with its two parents and written to the file', async () => {
    const s = setup();
    const id = await synced(s);
    const base = s.server.mems.get(id)!.cur;
    const cur = await s.server.edit(id, rec({ body: 'one\ntwo\nthree\nfour\nFIVE' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'ONE\ntwo\nthree\nfour\nfive' }), 'K1'));
    const sum = await s.run();
    expect(sum.counts.merged).toBe(1);
    const push = s.server.routes('/push')[0]!.body as { version: string; mergedFrom: string; record: SyncRecordIn };
    expect(push).toMatchObject({ version: cur, mergedFrom: base });
    expect(push.record.body).toBe('ONE\ntwo\nthree\nfour\nFIVE');
    expect(s.fs.text('tabs.md')).toBe('feedback|Tabs|When editing|style|K1\nONE\ntwo\nthree\nfour\nFIVE\n');
    expect(entryOf(s, id)!.baseVersion).toBe(s.server.mems.get(id)!.cur);
  });

  test('a push that finds the memory at another version plans again, and the second plan merges', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: 'ONE\ntwo\nthree\nfour\nfive' }), 'K1'));
    let raced = false;
    s.server.before = async (route) => {
      if (route === '/push' && !raced) {
        raced = true;
        await s.server.edit(id, rec({ body: 'one\ntwo\nthree\nfour\nFIVE' }));
      }
    };
    const sum = await s.run();
    expect(s.server.routes('/plan').length).toBe(2);
    expect(sum.counts.merged).toBe(1);
    expect(s.fs.text('tabs.md')).toContain('ONE\ntwo\nthree\nfour\nFIVE');
    expect(sum.reason).toBeNull();
  });

  test('a memory that keeps moving stops after three plans and says so', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    s.server.before = async (route) => {
      if (route === '/push') await s.server.edit(id, rec({ description: `moved ${s.server.n}` }));
    };
    const sum = await s.run();
    expect(s.server.routes('/plan').length).toBe(3);
    expect(sum.reason).toBe('version-mismatch');
  });

  test('a clash is kept: the local side goes to the server, the file is not touched, and the same clash again adds nothing', async () => {
    const s = setup();
    const id = await synced(s);
    const base = s.server.mems.get(id)!.cur;
    await s.server.edit(id, rec({ body: 'one\ntwo\nSERVER\nfour\nfive' }));
    const local = fileOf(rec({ body: 'one\ntwo\nLOCAL\nfour\nfive' }), 'K1');
    s.fs.put('tabs.md', local);
    const sum = await s.run();
    const post = s.server.routes('/conflicts')[0]!.body as { harness: string; folderId: string; memoryId: string; base: string };
    expect(post).toMatchObject({ harness: 'toy', folderId: 'f1', memoryId: id, base });
    expect(s.fs.text('tabs.md')).toBe(local);
    expect(sum.conflicts).toEqual([{ memoryId: id, file: 'tabs.md', name: 'Tabs', conflictId: `k-${id}`, made: true }]);
    expect(entryOf(s, id)!.baseVersion).toBe(base);
    expect(syncReport(sum)).toContain('1 conflict kept');
    // The next sync sees the same file against the same base: the server keeps one conflict.
    const again = await s.run();
    expect(again.conflicts[0]!.made).toBe(false);
    expect(s.fs.text('tabs.md')).toBe(local);
  });

  test('a resolved conflict does not reopen: the stored side is the base, so the next sync is a fast-forward', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'one\ntwo\nSERVER\nfour\nfive' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'one\ntwo\nLOCAL\nfour\nfive' }), 'K1'));
    await s.run();
    await s.server.settle(id, rec({ body: 'one\ntwo\nCHOSEN\nfour\nfive' }));
    const calls = s.server.calls.length;
    const sum = await s.run();
    expect(sum.counts.written).toBe(1);
    expect(sum.conflicts).toEqual([]);
    expect(s.server.calls.slice(calls).some((c) => c.route === '/conflicts')).toBe(false);
    expect(s.fs.text('tabs.md')).toContain('CHOSEN');
    await s.run();
    expect(s.server.routes('/conflicts').length).toBe(1);
  });

  test('a conflict with a new resource file reads the side back for the ids the server gave it, so the next hash is the side\'s', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'one\ntwo\nSERVER\nfour\nfive' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'one\ntwo\nLOCAL\nfour\nfive' }), 'K1'));
    s.fs.put('tabs.res/notes.txt', 'Notes|about\nresource text\n');
    await s.run();
    const side = s.server.conflicts.get(id)!;
    const sideRes = s.server.versions.get(side)!.resources;
    expect(sideRes.length).toBe(1);
    expect(entryOf(s, id)!.resources).toEqual([{ id: sideRes[0]!.id, file: 'tabs.res/notes.txt' }]);
    expect(entryOf(s, id)!.hash).toBe(s.server.hashes.get(side));
  });

  test('a pull sync keeps a clash without sending anything', async () => {
    const s = setup();
    const id = await synced(s);
    s.server.direction = 'pull';
    await s.server.edit(id, rec({ body: 'one\ntwo\nSERVER\nfour\nfive' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'one\ntwo\nLOCAL\nfour\nfive' }), 'K1'));
    const sum = await s.run();
    expect(sum.counts.conflicts).toBe(1);
    expect(sum.conflicts[0]!.conflictId).toBeNull();
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
  });

  test('a pull sync never uploads: an edit, a new file and a deleted file are kept and nothing is sent', async () => {
    const s = setup();
    await synced(s);
    await synced(s, rec({ name: 'Other' }), 'other.md');
    s.server.direction = 'pull';
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    s.fs.put('new.md', fileOf(rec({ name: 'New' })));
    s.fs.files.delete(`${ROOT}/other.md`);
    const sum = await s.run();
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
    expect(sum.counts.notUploaded).toBe(2);
    expect(s.fs.writes).toEqual([]);
    expect(s.fs.removes).toEqual([]);
    expect(s.server.mems.size).toBe(2);
  });

  test('a reporter that is told to pull sends nothing whatever the plan lists', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    s.fs.put('new.md', fileOf(rec({ name: 'New' })));
    const cur = s.server.mems.get(id)!.cur;
    const row = (outcome: SyncPlanEntry['outcome'], over: Partial<SyncPlanEntry>): SyncPlanEntry => ({ outcome, reason: 'local-edit', memoryId: id, file: null, name: 'Tabs', version: cur, base: cur, ...over });
    s.server.direction = 'pull';
    s.server.script = { entries: [row('push', {}), row('merge', {}), row('import-needed', { memoryId: null, file: 'new.md', version: null, base: null })] };
    await s.run();
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
  });

  test('a missing file with the memory as the base trashes it on the server from the base version; in pull it keeps the entry', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    s.fs.files.delete(`${ROOT}/tabs.md`);
    const base = entryOf(s, id)!.baseVersion;
    const sum = await s.run();
    const confirm = s.server.routes('/confirm')[0]!.body as { trashed: { memoryId: string; version: string }[] };
    expect(confirm.trashed).toEqual([{ memoryId: id, version: base }]);
    expect(sum.counts.trashed).toBe(1);
    expect(s.server.mems.get(id)!.state).toBe('trashed');
    expect(entryOf(s, id)).toBeUndefined();

    const p = setup();
    const pid = await synced(p);
    p.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    p.fs.files.delete(`${ROOT}/tabs.md`);
    p.server.direction = 'pull';
    await p.run();
    expect(p.server.routes('/confirm')).toEqual([]);
    expect(entryOf(p, pid)).toBeDefined();
    expect(p.fs.writes).toEqual([]);
  });

  test('a missing file with the memory changed is a conflict that is kept: nothing is deleted or uploaded', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'changed on the server' }));
    await synced(s, rec({ name: 'Other' }), 'other.md');
    s.fs.files.delete(`${ROOT}/tabs.md`);
    const sum = await s.run();
    expect(sum.conflicts).toEqual([{ memoryId: id, file: 'tabs.md', name: 'Tabs', conflictId: null, made: false }]);
    expect(s.server.calls.map((c) => c.route)).toEqual(['/plan']);
    expect(s.server.mems.get(id)!.state).toBe('active');
  });

  test('a memory in the trash with the file as the base removes the file, its resources and its index line, and drops the entry', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.res/a.txt', 'A|d\nx\n');
    s.state.value!.entries[0]!.resources = [{ id: 'r1', file: 'tabs.res/a.txt' }];
    // The base the file was at has the resource, so the file is "as base".
    const withRes = rec({ resources: [{ id: 'r1', name: 'A', description: 'd', content: 'x' }] });
    s.server.versions.set(s.server.mems.get(id)!.cur, withRes);
    s.server.hashes.set(s.server.mems.get(id)!.cur, await hashOf(withRes));
    s.fs.put('MEMORY.md', '# Memory\n- [Tabs](tabs.md)\n- [Keep](keep.md)\n');
    s.server.mems.get(id)!.state = 'trashed';
    s.fs.put('keep.md', fileOf(rec({ name: 'Keep' })));
    const sum = await s.run();
    expect(s.fs.text('tabs.md')).toBeUndefined();
    expect(s.fs.text('tabs.res/a.txt')).toBeUndefined();
    expect(s.fs.text('MEMORY.md')).toBe('# Memory\n- [Keep](keep.md)\n');
    expect(sum.counts.removed).toBe(1);
    expect(s.server.routes('/confirm')[0]!.body).toMatchObject({ dropped: [id] });
    expect(entryOf(s, id)).toBeUndefined();
  });

  test('a memory in the trash with the file edited is a conflict: the file stays', async () => {
    const s = setup();
    const id = await synced(s);
    s.server.mems.get(id)!.state = 'trashed';
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    const sum = await s.run();
    expect(sum.conflicts.length).toBe(1);
    expect(s.fs.text('tabs.md')).toContain(EDITED);
    expect(s.fs.removes).toEqual([]);
  });

  test('a missing file and a memory in the trash: the entry is dropped', async () => {
    const s = setup();
    const id = await synced(s);
    s.server.mems.get(id)!.state = 'trashed';
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    s.fs.files.delete(`${ROOT}/tabs.md`);
    const sum = await s.run();
    expect(sum.counts.dropped).toBe(1);
    expect(entryOf(s, id)).toBeUndefined();
    expect(s.server.routes('/confirm')[0]!.body).toMatchObject({ dropped: [id] });
  });

  test('a memory that left the folder\'s set is dropped, its file stays, and it is never uploaded again', async () => {
    const s = setup();
    const id = await synced(s);
    s.server.script = { entries: [{ outcome: 'drop', reason: 'left-the-set', memoryId: id, file: null, name: null, version: null, base: null }] };
    const sum = await s.run();
    expect(sum.counts.dropped).toBe(1);
    expect(s.fs.text('tabs.md')).toBeDefined();
    expect(s.state.value!.released).toEqual([{ memoryId: id, fileName: 'tabs.md' }]);
    s.server.script = null;
    s.server.mirrors.delete(id);
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    await s.run();
    const files = (s.server.routes('/plan')[1]!.body as SyncPlanRequest).files.map((f) => f.file);
    expect(files).not.toContain('tabs.md');
    expect((s.server.routes('/plan')[1]!.body as SyncPlanRequest).released).toEqual([id]);
  });

  test('a file with no entry that is a memory already is adopted: the mirror is made and nothing is written or uploaded', async () => {
    const s = setup();
    const r = rec();
    const id = await s.server.add(r, true);
    s.fs.put('tabs.md', fileOf(r));
    s.state.value = { folderId: 'f1', path: ROOT, includeGlobal: false, lastChange: 'c1', pending: null, released: [], entries: [{ memoryId: 'z', baseVersion: 'v0', fileName: 'z.md', hash: 'x', resources: [], syncedAt: 1 }] };
    s.server.mems.set('z', { id: 'z', state: 'active', cur: 'vz' });
    s.server.versions.set('vz', rec({ name: 'Z' }));
    s.server.hashes.set('vz', 'x');
    s.server.mirrors.set('z', 'vz');
    s.fs.put('z.md', fileOf(rec({ name: 'Z' })));
    const sum = await s.run();
    expect(sum.counts.adopted).toBe(1);
    expect(entryOf(s, id)).toMatchObject({ fileName: 'tabs.md', baseVersion: s.server.mems.get(id)!.cur });
    expect(s.server.routes('/push')).toEqual([]);
    expect(s.fs.writes).toEqual([]);
  });

  test('a hidden file in a resource folder (a leftover temporary file, a .DS_Store) is not a resource', async () => {
    const s = setup();
    await synced(s);
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh' })));
    s.fs.put('fresh.res/ref.txt', 'Ref|d\nref text\n');
    s.fs.put('fresh.res/.ref.txt.r1.sync-tmp', 'Ref|d\nhalf written\n');
    s.fs.put('fresh.res/.DS_Store', 'not a resource');
    const sum = await s.run();
    expect(sum.counts.imported).toBe(1);
    expect(sum.counts.unreadable).toBe(0);
    const push = s.server.routes('/push')[0]!.body as { record: SyncRecordIn };
    expect(push.record.resources).toEqual([{ name: 'Ref', description: 'd', content: 'ref text' }]);
  });

  test('a new file after the first sync is a new memory, a new resource file is part of it, and the ids the server gave are kept', async () => {
    const s = setup();
    await synced(s);
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', body: 'see [[Tabs]] and [[Other]]' })));
    s.fs.put('fresh.res/ref.txt', 'Ref|d\nref text\n');
    const sum = await s.run();
    expect(sum.counts.imported).toBe(1);
    const push = s.server.routes('/push')[0]!.body as { memoryId: null; global?: boolean; record: SyncRecordIn };
    expect(push.memoryId).toBeNull();
    expect(push.global).toBeUndefined();
    expect(push.record.resources).toEqual([{ name: 'Ref', description: 'd', content: 'ref text' }]);
    const id = [...s.server.mems.keys()].at(-1)!;
    const e = entryOf(s, id)!;
    expect(e.resources).toEqual([{ id: s.server.current(id).resources[0]!.id, file: 'fresh.res/ref.txt' }]);
    expect(e.hash).toBe(s.server.hashes.get(s.server.mems.get(id)!.cur));
    expect(sum.links).toEqual([{ memoryId: id, names: ['Tabs', 'Other'] }]);
    // The hash the next plan sends is the server's, so the file is not a change.
    await s.run();
    expect(s.server.routes('/push').length).toBe(1);
    // The harness keeps its own index lines for a file it wrote itself: the sync adds none for an import.
    expect(s.fs.text('MEMORY.md')).toBe('# Memory\n');
  });

  test('a folder without a project imports as Global memories', async () => {
    const s = setup({ importsAreGlobal: true });
    await synced(s);
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', type: 'user' })));
    await s.run();
    expect(s.server.routes('/push')[0]!.body).toMatchObject({ memoryId: null, global: true });
  });

  test('a new file names its folder in the push, so that the server uses the project the person chose for it (#1411)', async () => {
    const s = setup();
    s.server.settings = { includeGlobal: false, pinnedOnly: false, projectId: 7 };
    await synced(s);
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', type: 'user' })));
    await s.run();
    expect(s.server.routes('/push')[0]!.body).toMatchObject({ memoryId: null, harness: 'toy', folderId: 'f1' });
    expect(s.server.routes('/push')[0]!.body).not.toHaveProperty('global');
  });

  test('a new file of a folder the person gave no project, with Include Global on, is pushed as a Global memory (#1411)', async () => {
    const s = setup();
    s.server.settings = { includeGlobal: true, pinnedOnly: false, projectId: null };
    await synced(s);
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', type: 'user' })));
    await s.run();
    expect(s.server.routes('/push')[0]!.body).toMatchObject({ memoryId: null, global: true, harness: 'toy', folderId: 'f1' });
  });

  test('a push from a server that sends no settings does not say Global, and a merge or an edit names no folder', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server side' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'local side' }), 'K1'));
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', type: 'user' })));
    await s.run();
    const pushes = s.server.routes('/push').map((c) => c.body as Record<string, unknown>);
    expect(pushes.find((b) => b.memoryId === null)).not.toHaveProperty('global');
    expect(pushes.filter((b) => b.memoryId !== null).every((b) => b.folderId === undefined)).toBe(true);
  });

  test('a file with no memory from a server that wrote one of the same name is not merged: the plan decides, and a new memory is a push', async () => {
    const s = setup();
    await synced(s);
    s.fs.put('tabs-2.md', fileOf(rec({ name: 'Tabs', body: 'a second one' })));
    await s.run();
    expect(s.server.routes('/push').length).toBe(1);
    expect(s.server.mems.size).toBe(2);
  });

  test('a mirror the server forgot, with the file edited and the base the server version, is a push and not a conflict', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    const cur = s.server.mems.get(id)!.cur;
    s.server.script = { entries: [{ outcome: 'conflict', reason: 'unknown-mirror', memoryId: id, file: null, name: 'Tabs', version: cur, base: null }] };
    const sum = await s.run();
    expect(sum.counts.pushed).toBe(1);
    expect(s.server.routes('/conflicts')).toEqual([]);
  });

  test('a file the server refuses is skipped alone, and the rest is done', async () => {
    const s = setup();
    await synced(s);
    await synced(s, rec({ name: 'Other' }), 'other.md');
    s.fs.put('tabs.md', fileOf(rec({ body: `${EDITED} a` }), 'K1'));
    s.fs.put('other.md', fileOf(rec({ name: 'Other', body: `${EDITED} b` })));
    // The server refuses the first push and answers the second.
    let first = true;
    s.server.refuse['/push'] = { status: 422, code: 'secret-found' };
    s.server.before = (route) => {
      if (route !== '/push') return;
      if (first) first = false;
      else delete s.server.refuse['/push'];
    };
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'refused:secret-found' }]);
    expect(sum.counts).toMatchObject({ pushed: 1, refused: 1 });
  });
});

// ---- the guards -----------------------------------------------------------------------------------------------------------------------------------------------------------------------------

describe('guards on the folder and the call', () => {
  test('a missing folder is not a deleted folder: nothing is trashed, written or removed, and the reason says so', async () => {
    const s = setup();
    await synced(s);
    s.fs.files.clear();
    s.fs.rootMissing = true;
    const sum = await s.run();
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(sum.reason).toBe('folder');
    expect(sum.notices).toEqual(['folder']);
    expect((s.server.routes('/plan')[0]!.body as SyncPlanRequest).folder).toEqual({ exists: false, readable: false, managedFiles: 0 });
    expect(syncReport(sum)).toContain('missing');
  });

  test('a folder with no memory file is not a deleted folder either', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.files.delete(`${ROOT}/tabs.md`);
    const sum = await s.run();
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(s.server.mems.get(id)!.state).toBe('active');
    expect(sum.reason).toBe('folder');
  });

  test('a file the format cannot read is skipped and counted, never missing or changed, and never rewritten', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.fs.put('tabs.md', 'garbage with no fields');
    s.fs.put('stray.md', 'also garbage');
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    const sum = await s.run();
    const plan = s.server.routes('/plan')[0]!.body as SyncPlanRequest;
    expect(plan.entries[0]!.hash).toBe('unreadable');
    expect(plan.files.map((f) => f.file)).toEqual(['other.md']);
    expect(sum.counts.unreadable).toBe(2);
    expect(sum.skipped.map((k) => k.file).sort()).toEqual(['stray.md', 'tabs.md']);
    expect(s.fs.text('tabs.md')).toBe('garbage with no fields');
    expect(s.fs.writes).toEqual([]);
  });

  test('a resource file the format cannot read makes the memory unreadable', async () => {
    const s = setup();
    await synced(s);
    s.fs.put('tabs.res/bad.txt', 'no header');
    await s.run();
    expect((s.server.routes('/plan')[0]!.body as SyncPlanRequest).entries[0]!.hash).toBe('unreadable');
  });

  test('a secret is never uploaded: it is named by its pattern and never by its text', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: `token ${KEY}` }), 'K1'));
    s.fs.put('fresh.md', fileOf(rec({ name: 'Fresh', body: `token ${KEY}` })));
    const sum = await s.run();
    expect(s.server.routes('/push')).toEqual([]);
    expect(sum.secrets.map((x) => x.file).sort()).toEqual(['fresh.md', 'tabs.md']);
    expect(sum.secrets[0]!.patterns.length).toBeGreaterThan(0);
    expect(JSON.stringify(sum)).not.toContain(KEY);
    expect(syncReport(sum)).not.toContain(KEY);
    expect(syncReport(sum)).toContain('secret');
    expect(entryOf(s, id)!.baseVersion).toBe(s.server.mirrors.get(id));
  });

  test('a body that shrank to under half is not uploaded until the person confirms it; once approved, the next sync uploads it', async () => {
    const s = setup();
    const id = await synced(s, rec({ body: 'a long body that is much longer than the short one it becomes' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'short' }), 'K1'));
    const sum = await s.run();
    expect(s.server.routes('/push')).toEqual([]);
    expect(sum.shrunk).toEqual(['tabs.md']);
    expect(syncReport(sum)).toContain('shrank');
    const list = s.server.routes('/uploads')[0]!.body as { kind: string; files: { content: SyncRecordIn; memoryId: string }[] };
    expect(list.kind).toBe('pause');
    expect(list.files[0]).toMatchObject({ memoryId: id, content: { body: 'short' } });
    expect(s.state.value!.pending!.shrunk).toEqual([id]);
    // Still waiting: the same list is kept, and nothing is pushed.
    await s.run();
    expect(s.server.routes('/uploads').length).toBe(1);
    expect(s.server.routes('/push')).toEqual([]);
    s.server.approveAll(sum.awaiting!.uploadId);
    const done = await s.run();
    expect(done.counts.pushed).toBe(1);
    expect(s.server.current(id).body).toBe('short');
    expect(s.state.value!.pending).toBeNull();
  });

  test('a body that shrank a little is pushed', async () => {
    const s = setup();
    const id = await synced(s, rec({ body: 'abcdefghij' }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'abcdef' }), 'K1'));
    await s.run();
    expect(s.server.current(id).body).toBe('abcdef');
  });

  test('a write is refused through a symbolic link, and the entry is not confirmed', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.fs.files.set('/elsewhere/target.md', { text: fileOf(rec(), 'K1'), mode: 0o644 });
    s.fs.links.set(`${ROOT}/tabs.md`, '/elsewhere/target.md');
    s.fs.files.delete(`${ROOT}/tabs.md`);
    const sum = await s.run();
    expect(s.fs.writes).toEqual([]);
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'link' }]);
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(entryOf(s, id)!.baseVersion).not.toBe(s.server.mems.get(id)!.cur);
  });

  test('a write to a real path outside the folder is refused, and so is a name that climbs out of it', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.fs.links.clear();
    // The file is not a link itself but its folder resolves outside: the stat says where it really is.
    const stat = s.fs.stat.bind(s.fs);
    s.fs.stat = async (p) => (p === `${ROOT}/tabs.md` ? { kind: 'file', isLink: false, realPath: '/other/tabs.md', mode: 0o644 } : stat(p));
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'outside' }]);
    expect(s.fs.writes).toEqual([]);

    const t = setup({ format: { ...toy, fileNameFor: () => '../escape.md' } });
    await t.server.add(rec({ name: 'Theirs' }));
    t.fs.put('seed.md', fileOf(rec({ name: 'Seed' })));
    const first = await t.run();
    t.server.approveAll(first.awaiting!.uploadId);
    const done = await t.run();
    expect(done.skipped.some((k) => k.why === 'outside')).toBe(true);
    expect(t.fs.writes.some((w) => w.includes('..'))).toBe(false);
  });

  test('a resource folder that is a link is refused', async () => {
    const s = setup();
    const r = rec({ resources: [{ id: 'r1', name: 'A', description: 'd', content: 'x' }] });
    const id = await s.server.add(r, true);
    s.server.versions.set(s.server.mems.get(id)!.cur, r);
    s.server.hashes.set(s.server.mems.get(id)!.cur, await hashOf(r));
    s.fs.put('MEMORY.md', '');
    s.state.value = { folderId: 'f1', path: ROOT, includeGlobal: false, lastChange: 'c1', pending: null, released: [], entries: [{ memoryId: id, baseVersion: s.server.mems.get(id)!.cur, fileName: 'tabs.md', hash: 'old', resources: [], syncedAt: 1 }] };
    s.fs.put('tabs.md', fileOf(rec()));
    s.fs.links.set(`${ROOT}/tabs.res`, '/elsewhere');
    const stat = s.fs.stat.bind(s.fs);
    s.fs.stat = async (p) => (p === `${ROOT}/tabs.res` ? { kind: 'dir', isLink: true, realPath: '/elsewhere', mode: 0o755 } : stat(p));
    s.server.script = { entries: [{ outcome: 'write', reason: 'fast-forward', memoryId: id, file: null, name: 'Tabs', version: s.server.mems.get(id)!.cur, base: 'old' }] };
    const sum = await s.run();
    expect(sum.skipped.some((k) => k.why === 'link')).toBe(true);
    expect(s.fs.writes).toEqual([]);
  });

  test('a file that changed since it was read is left for the next sync, and the next sync does it', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    let edited = false;
    s.server.before = (route) => {
      if (route.startsWith('/versions/') && !edited) {
        edited = true;
        s.fs.put('tabs.md', fileOf(rec({ body: 'typed meanwhile' }), 'K1'));
      }
    };
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'changed' }]);
    expect(s.fs.text('tabs.md')).toContain('typed meanwhile');
    expect(s.fs.writes).toEqual([]);
    expect(entryOf(s, id)!.baseVersion).not.toBe(s.server.mems.get(id)!.cur);
    // The edit is now a change on both sides, which the next sync merges.
    s.server.before = null;
    const next = await s.run();
    expect(next.counts.merged + next.conflicts.length).toBe(1);
  });

  test('a file that is there now but was not when the plan was made is left alone', async () => {
    const s = setup();
    await synced(s);
    const id2 = await s.server.add(rec({ name: 'New One' }), false);
    void id2;
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    s.server.before = (route) => {
      if (route.startsWith('/versions/')) s.fs.put('new-one.md', 'appeared meanwhile');
    };
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'new-one.md', why: 'changed' }]);
    expect(s.fs.text('new-one.md')).toBe('appeared meanwhile');
  });

  test('a write whose read back is not the record is not confirmed', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.fs.corrupt = (t) => t.replace('server edit', 'sERVER edit');
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'mismatch' }]);
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(entryOf(s, id)!.baseVersion).not.toBe(s.server.mems.get(id)!.cur);
  });

  test('a write that throws is skipped', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.fs.writeReplace = async () => {
      throw new Error('disk full');
    };
    const sum = await s.run();
    expect(sum.skipped).toEqual([{ file: 'tabs.md', why: 'failed' }]);
  });

  test('a file the person edited under a name the sync wants for a new memory is not written over', async () => {
    const s = setup();
    await synced(s);
    await s.server.add(rec({ name: 'Tabs' }));
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    await s.run();
    // The new memory shares the normalized name of an existing file, so it gets another name.
    expect(s.fs.text('tabs.md')).toContain('K1');
    expect(s.fs.text('tabs-2.md')).toBeDefined();
    expect(syncNormalizedName('Tabs')).toBe('tabs');
  });

  test('another session holds the folder: nothing is done, and the lock is released after a sync, even one that fails', async () => {
    const s = setup();
    await synced(s);
    s.state.held = true;
    const sum = await s.run();
    expect(sum).toMatchObject({ ran: false, reason: 'locked' });
    expect(s.server.calls).toEqual([]);
    expect(syncReport(sum)).toContain('Another session');
    s.state.held = false;
    await s.run();
    expect(s.state.held).toBe(false);
    s.server.unreachable = 'unreachable';
    await s.run();
    expect(s.state.held).toBe(false);
    s.server.unreachable = null;
    s.io.fs.stat = async () => {
      throw new Error('boom');
    };
    await expect(s.run()).rejects.toThrow('boom');
    expect(s.state.held).toBe(false);
  });

  test('the state file write merges what another session wrote meanwhile', async () => {
    const s = setup();
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.state.interleave = (st) => {
      st.value!.entries.push({ memoryId: 'other', baseVersion: 'v9', fileName: 'other.md', hash: 'h', resources: [], syncedAt: 5 });
      st.value!.released.push({ memoryId: 'gone', fileName: 'gone.md' });
    };
    await s.run();
    expect(s.state.value!.entries.map((e) => e.memoryId).sort()).toEqual([id, 'other'].sort());
    expect(s.state.value!.released).toEqual([{ memoryId: 'gone', fileName: 'gone.md' }]);
    expect(entryOf(s, id)!.baseVersion).toBe(s.server.mems.get(id)!.cur);
  });

  test('a patch over no state makes it, and over a state keeps what it does not name', () => {
    const fresh = { folderId: 'f', path: '/p', includeGlobal: true };
    const e = (memoryId: string) => ({ memoryId, baseVersion: 'v', fileName: `${memoryId}.md`, hash: 'h', resources: [], syncedAt: 1 });
    const made = applySyncPatch(null, { upsert: [e('a')], remove: [], release: [], lastChange: 'c' }, fresh);
    expect(made).toMatchObject({ folderId: 'f', path: '/p', includeGlobal: true, lastChange: 'c', pending: null });
    const next = applySyncPatch(made, { upsert: [{ ...e('a'), baseVersion: 'w' }, e('b')], remove: [], release: [{ memoryId: 'a', fileName: 'a.md' }], lastChange: null, pending: { id: 'u', key: 'k', shrunk: [] } }, fresh);
    expect(next.entries.map((x) => `${x.memoryId}:${x.baseVersion}`)).toEqual(['a:w', 'b:v']);
    expect(next).toMatchObject({ lastChange: 'c', released: [{ memoryId: 'a', fileName: 'a.md' }], pending: { id: 'u' } });
    expect(applySyncPatch(next, { upsert: [], remove: ['a'], release: [], lastChange: null }, fresh).entries.map((x) => x.memoryId)).toEqual(['b']);
  });

  test('the id of the last change is kept and sent next time, and a notice of a restore is passed on', async () => {
    const s = setup();
    await synced(s);
    s.server.change = 'c7';
    await s.run();
    expect(s.state.value!.lastChange).toBe('c7');
    await s.run();
    expect((s.server.routes('/plan')[1]!.body as SyncPlanRequest).lastChange).toBe('c7');
    s.server.forgetChange = true;
    expect((await s.run()).notices).toEqual(['restore']);
  });

  test('a folder with more entries than one plan may name is not planned, and nothing is done', async () => {
    const s = setup();
    const id = await synced(s);
    s.state.value!.entries = Array.from({ length: 1001 }, (_, i) => ({ ...s.state.value!.entries[0]!, memoryId: `${id}-${i}` }));
    const sum = await s.run();
    expect(sum).toMatchObject({ ran: false, reason: 'too-many' });
    expect(s.server.calls).toEqual([]);
    expect(syncReport(sum)).toContain('1000');
  });
});

// ---- when the brain says no ------------------------------------------------------------------------------------------------------------------------------------------------------------

describe('a refusal or a missing server does nothing quietly', () => {
  for (const [code, status, words] of [['brain-off', 403, 'not syncing'], ['no-project', 422, 'no project'], ['read-only', 403, 'Read'], ['rate-limited', 429, 'refused the sync']] as const) {
    test(code, async () => {
      const s = setup();
      const id = await synced(s);
      await s.server.edit(id, rec({ body: 'server edit' }));
      s.server.refuse['/plan'] = { status, code };
      const sum = await s.run();
      expect(sum).toMatchObject({ ran: false, reason: code });
      expect(s.fs.writes).toEqual([]);
      expect(s.server.calls.length).toBe(1);
      expect(syncReport(sum)).toContain(words);
    });
  }

  for (const kind of ['unreachable', 'unanswered'] as const) {
    test(kind, async () => {
      const s = setup();
      await synced(s);
      s.server.unreachable = kind;
      const sum = await s.run();
      expect(sum).toMatchObject({ ran: false, reason: kind });
      expect(syncReport(sum)).toContain(kind === 'unreachable' ? 'cannot be reached' : 'did not answer');
    });
  }

  test('a refused connection reported as a status reads as unreachable', async () => {
    const s = setup({ call: async () => ({ status: 502, text: JSON.stringify({ error: 'ECONNREFUSED' }) }) });
    await synced(s);
    expect((await s.run()).reason).toBe('unreachable');
  });

  test('an answer that is not JSON is a failure with no code', async () => {
    const s = setup({ call: async () => ({ status: 400, text: 'oops' }) });
    await synced(s);
    expect(await s.run()).toMatchObject({ ran: false, reason: 'http-400' });
  });
});

// ---- guards the plan holds ----------------------------------------------------------------------------------------------------------------------------------------------------------

describe('a paused plan', () => {
  test('does none of the held entries, lists them with the person\'s own text, and carries them out once approved', async () => {
    const s = setup();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await s.server.add(rec({ name: `M${i}` }), true));
    s.fs.put('m0.md', fileOf(rec({ name: 'M0' })));
    const entries = await Promise.all(ids.map(async (id, i) => ({ memoryId: id, baseVersion: s.server.mems.get(id)!.cur, fileName: `m${i}.md`, hash: await hashOf(rec({ name: `M${i}` })), resources: [], syncedAt: 1 })));
    for (const e of entries.slice(1)) s.fs.put(e.fileName, fileOf(rec({ name: `M${e.fileName[1]}` })));
    s.state.value = { folderId: 'f1', path: ROOT, includeGlobal: false, lastChange: 'c1', pending: null, released: [], entries };
    for (let i = 0; i < ids.length; i++) s.fs.put(`m${i}.md`, fileOf(rec({ name: `M${i}`, body: `${EDITED} ${i}` })));
    const mass = (held: boolean): Partial<SyncPlanAnswer> => ({
      status: held ? 'paused' : 'ok',
      pause: { reasons: ['mass-change'], localChanges: 0, trashes: 0, trashesToday: 11 },
      entries: ids.map((id, i) => ({ outcome: 'push', reason: 'local-edit', memoryId: id, file: null, name: `M${i}`, version: s.server.mems.get(id)!.cur, base: s.server.mems.get(id)!.cur, ...(held ? { held: 'mass-change' as const } : {}) })),
    });
    s.server.script = mass(true);
    const sum = await s.run();
    expect(s.server.routes('/push')).toEqual([]);
    expect(sum.counts.held).toBe(3);
    const list = s.server.routes('/uploads')[0]!.body as { kind: string; files: { content: SyncRecordIn }[] };
    expect(list.kind).toBe('pause');
    expect(list.files.map((f) => f.content.body)).toEqual([`${EDITED} 0`, `${EDITED} 1`, `${EDITED} 2`]);
    s.server.script = mass(false);
    s.server.script.upload = { approved: 3, total: 3 };
    const done = await s.run();
    expect(done.counts.pushed).toBe(3);
    expect(s.server.routes('/confirm')[0]!.body).toMatchObject({ upload: sum.awaiting!.uploadId });
    expect(s.state.value!.pending).toBeNull();
  });

  test('a list approved in part keeps waiting on the same list for the rest', async () => {
    const s = setup();
    const a = await synced(s);
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    const cur = s.server.mems.get(a)!.cur;
    const held = (h: boolean): SyncPlanEntry => ({ outcome: 'push', reason: 'local-edit', memoryId: a, file: null, name: 'Tabs', version: cur, base: cur, ...(h ? { held: 'mass-change' } : {}) });
    s.server.script = { status: 'paused', entries: [held(true)] };
    const first = await s.run();
    s.server.script = { status: 'paused', entries: [held(true)], upload: { approved: 0, total: 1 } };
    // The server knows the list (its summary is not null), and what is held is some of it: no second list.
    s.server.uploads.set(first.awaiting!.uploadId, { kind: 'pause', files: [{ name: 'tabs.md' }], approved: false });
    const second = await s.run();
    expect(s.server.routes('/uploads').length).toBe(1);
    expect(second.awaiting!.uploadId).toBe(first.awaiting!.uploadId);
  });

  test('a confirm the server holds for the person sends the rest and lists the trashes for approval', async () => {
    const s = setup();
    const id = await synced(s);
    s.fs.put('other.md', fileOf(rec({ name: 'Other' })));
    s.fs.files.delete(`${ROOT}/tabs.md`);
    s.server.trashesPaused = true;
    const sum = await s.run();
    const confirms = s.server.routes('/confirm');
    expect(confirms.length).toBe(2);
    expect((confirms[1]!.body as { trashed: unknown[] }).trashed).toEqual([]);
    expect(s.server.mems.get(id)!.state).toBe('active');
    expect(s.server.routes('/uploads')[0]!.body).toMatchObject({ kind: 'pause', files: [{ memoryId: id }] });
    expect(sum.awaiting).not.toBeNull();
    expect(sum.counts.trashed).toBe(0);
    expect(entryOf(s, id)).toBeDefined();
  });

  test('too long a list is not uploaded', async () => {
    const s = setup();
    const id = await synced(s);
    const mk = (i: number): SyncPlanEntry => ({ outcome: 'write', reason: 'fast-forward', memoryId: `${id}-${i}`, file: null, name: 'x', version: 'v', base: 'v', held: 'mass-change' });
    s.server.script = { status: 'paused', entries: Array.from({ length: 1001 }, (_, i) => mk(i)) };
    const sum = await s.run();
    expect(sum.reason).toBe('too-many');
    expect(s.server.routes('/uploads')).toEqual([]);
  });

  test('a confirm is sent in calls of at most a thousand of each list', async () => {
    const s = setup();
    const id = await synced(s);
    const mk = (i: number): SyncPlanEntry => ({ outcome: 'drop', reason: 'gone', memoryId: `${id}-${i}`, file: null, name: null, version: null, base: null });
    s.server.script = { entries: Array.from({ length: 1001 }, (_, i) => mk(i)) };
    await s.run();
    const sizes = s.server.routes('/confirm').map((c) => (c.body as { dropped: unknown[] }).dropped.length);
    expect(sizes).toEqual([1000, 1]);
  });
});

describe('a merged result with a secret', () => {
  test('is not uploaded, and is on the list made for the person with the name of its pattern and never its text', async () => {
    const s = setup();
    const id = await synced(s);
    const other = await synced(s, rec({ name: 'Other' }), 'other.md');
    const base = s.server.mems.get(id)!.cur;
    const cur = await s.server.edit(id, rec({ body: `one\ntwo\nthree\nfour\ntoken ${KEY}` }));
    s.fs.put('tabs.md', fileOf(rec({ body: 'ONE\ntwo\nthree\nfour\nfive' }), 'K1'));
    s.fs.put('other.md', fileOf(rec({ name: 'Other', body: `${EDITED} other` }), 'K1'));
    const oc = s.server.mems.get(other)!.cur;
    const row = (memoryId: string, over: Partial<SyncPlanEntry>): SyncPlanEntry => ({ outcome: 'merge', reason: 'both-changed', memoryId, file: null, name: 'Tabs', version: cur, base, ...over });
    s.server.script = { status: 'paused', entries: [row(id, {}), row(other, { outcome: 'push', reason: 'local-edit', version: oc, base: oc, held: 'mass-change' })] };
    const sum = await s.run();
    expect(s.server.routes('/push')).toEqual([]);
    expect(sum.secrets.map((x) => x.file)).toEqual(['tabs.md']);
    const list = s.server.routes('/uploads')[0]!.body as { files: { name: string; memoryId: string | null; scan?: string }[] };
    const mine = list.files.find((f) => f.name === 'tabs.md');
    expect(mine).toMatchObject({ memoryId: id });
    expect(mine!.scan).toBeTruthy();
    expect(JSON.stringify(list)).not.toContain(KEY);
  });
});

describe('a sync that runs out of time', () => {
  test('stops between entries, starts no more work, confirms nothing, writes no state for what it did not confirm and lets go of the lock', async () => {
    let t = 1000;
    const s = setup({ now: () => t, deadline: 1500 });
    const a = await synced(s);
    const b = await synced(s, rec({ name: 'Other' }), 'other.md');
    s.fs.put('tabs.md', fileOf(rec({ body: EDITED }), 'K1'));
    s.fs.put('other.md', fileOf(rec({ name: 'Other', body: `${EDITED} other` }), 'K1'));
    const before = structuredClone(s.state.value);
    s.server.before = async (route) => {
      if (route === '/push') t = 2000;
    };
    const sum = await s.run();
    expect(s.server.routes('/push').length).toBe(1);
    expect(s.server.routes('/confirm')).toEqual([]);
    expect(sum).toMatchObject({ ran: true, reason: 'out-of-time' });
    expect(sum.counts.pushed).toBe(1);
    expect(s.state.value).toEqual(before);
    expect(s.state.held).toBe(false);
    expect(syncReport(sum)).toContain('ran out of time');
    expect([a, b].length).toBe(2);
  });

  test('writes no file once the time is up', async () => {
    let t = 1000;
    const s = setup({ now: () => t, deadline: 1500 });
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    s.server.before = async () => void (t = 2000);
    const sum = await s.run();
    expect(s.fs.writes).toEqual([]);
    expect(sum.reason).toBe('out-of-time');
    expect(s.state.held).toBe(false);
  });

  test('writes no file when the time ran out while it fetched the version to write', async () => {
    let t = 1000;
    const s = setup({ now: () => t, deadline: 1500 });
    const id = await synced(s);
    await s.server.edit(id, rec({ body: 'server edit' }));
    let fetched = false;
    s.server.before = async (route) => {
      if (route.startsWith('/versions/')) {
        fetched = true;
        t = 2000;
      }
    };
    const sum = await s.run();
    expect(fetched).toBe(true);
    expect(s.fs.writes).toEqual([]);
    expect(sum.reason).toBe('out-of-time');
    expect(s.server.routes('/confirm')).toEqual([]);
  });

  test('a deadline that is not reached changes nothing', async () => {
    const s = setup({ now: () => 1000, deadline: 5000 });
    await synced(s);
    const sum = await s.run();
    expect(sum.reason).toBeNull();
  });
});

describe('the words of a report', () => {
  test('a sync that planned and then stopped says why after what it did', () => {
    const base = { ...emptySum(), ran: true };
    const done = { ...base, counts: { ...base.counts, pushed: 2 } };
    expect(syncReport(done)).toBe('Synced: 2 uploaded.');
    expect(syncReport({ ...done, reason: 'rate-limited' })).toBe('Synced: 2 uploaded. Podium stopped the sync (rate-limited); the next sync carries on.')
    expect(syncReport({ ...done, reason: 'version-mismatch' })).toContain('Try again in a minute');
    expect(syncReport({ ...done, reason: 'out-of-time' })).toContain('ran out of time');
    expect(syncReport({ ...done, reason: 'too-many' })).toContain('more than 1000 files');
    expect(syncReport({ ...done, reason: 'unreachable' })).toContain('could not be reached');
    expect(syncReport({ ...done, reason: 'unanswered' })).toContain('did not answer');
    expect(syncReport({ ...done, reason: 'read-only' })).toContain('set to Read');
    expect(syncReport({ ...emptySum(), reason: 'out-of-time' })).toContain('before it began');
  });

  test('each count is said in plain words and never by its key', () => {
    const base = emptySum();
    const all = { ...base, ran: true, counts: Object.fromEntries(Object.keys(base.counts).map((k) => [k, 2])) as SyncSummary['counts'] };
    const text = syncReport(all);
    for (const key of ['notUploaded', 'unreadable', 'converged', 'adopted', 'held', 'trashed', 'dropped']) expect(text).not.toContain(key);
    expect(text).toContain('2 edits not uploaded (this reporter only reads)');
    expect(text).toContain('2 files left alone');
    expect(text).toContain('2 files could not be read');
    expect(syncReport({ ...base, ran: true, counts: { ...base.counts, left: 1, notUploaded: 1 } })).toBe('Synced: 1 edit not uploaded (this reporter only reads), 1 file left alone.');
  });

  test('a sync that changed nothing says so, and an unknown refusal is named', () => {
    const s = setup();
    return s.run().then((sum) => {
      expect(syncReport({ ...sum, ran: true })).toBe('Synced: nothing to change.');
      expect(syncReport({ ...sum, ran: false, reason: 'odd-code' })).toContain('odd-code');
      expect(syncReport({ ...sum, ran: true, reason: 'version-mismatch' })).toContain('Synced');
      expect(syncReport({ ...sum, ran: false, reason: 'version-mismatch' })).toContain('again and again');
    });
  });
});

describe('what the console settles for a folder (#1411)', () => {
  test('sends what the folder is called and which of its other folders are gone, and keeps what the person chose for Include Global', async () => {
    const s = setup({ label: 'The toy memory folder', missing: ['f0', 'f9'] });
    s.server.script = { settings: { includeGlobal: true, pinnedOnly: false, projectId: 7 } };
    const sum = await s.run();
    expect(sum.ran).toBe(true);
    expect((s.server.routes('/plan')[0]!.body as SyncPlanRequest).folder).toEqual({ exists: true, readable: true, managedFiles: 0, label: 'The toy memory folder', missing: ['f0', 'f9'] });
    expect(s.state.value?.includeGlobal).toBe(true);
    // A folder with no label and none gone says neither.
    const bare = setup();
    await bare.run();
    expect((bare.server.routes('/plan')[0]!.body as SyncPlanRequest).folder).toEqual({ exists: true, readable: true, managedFiles: 0 });
    expect((bare.server.routes('/plan')[0]!.body as SyncPlanRequest).adopted).toBeUndefined();
  });

  test('takes over the state of a folder the person re-linked, plans nothing until it did, and names it in the plan that follows', async () => {
    const s = setup();
    const old: SyncFolderState = { folderId: 'f0', path: '/old', includeGlobal: true, entries: [{ memoryId: 'm1', baseVersion: 'v1', fileName: 'tabs.md', hash: 'h', resources: [], syncedAt: 1 }], released: [], lastChange: 'c0', pending: null };
    s.state.adoptable = old;
    s.server.script = { adopt: 'f0', settings: { includeGlobal: true, pinnedOnly: false, projectId: 1 } };
    s.server.before = (route) => {
      if (route === '/plan' && s.server.routes('/plan').length === 2) s.server.script = null;
    };
    const sum = await s.run();
    expect(s.state.adopted).toEqual(['f0']);
    expect(s.server.routes('/plan').map((c) => (c.body as SyncPlanRequest).adopted)).toEqual([undefined, 'f0']);
    expect(sum.ran).toBe(true);
    expect(s.state.value).toMatchObject({ folderId: 'f1', path: ROOT, includeGlobal: true, lastChange: expect.any(String) });
    expect(s.fs.writes).toEqual([]);
  });

  test('names the folder in the next plan even when there is no state of it on this machine, so that the server ends the re-link and the folder starts as a first sync', async () => {
    const gone = setup();
    gone.server.script = { adopt: 'f0' };
    gone.server.before = (route) => {
      if (route === '/plan' && gone.server.routes('/plan').length === 2) gone.server.script = null;
    };
    const sum = await gone.run();
    expect(gone.state.adopted).toEqual(['f0']);
    expect(gone.server.routes('/plan').map((c) => (c.body as SyncPlanRequest).adopted)).toEqual([undefined, 'f0']);
    expect(sum).toMatchObject({ ran: true, reason: null });
    expect(gone.fs.writes).toEqual([]);
  });

  test('stops, once and loudly, when the server asks for the same folder again after it was named', async () => {
    const again = setup();
    again.state.adoptable = { folderId: 'f0', path: '/old', includeGlobal: false, entries: [], released: [], lastChange: null, pending: null };
    again.server.script = { adopt: 'f0' };
    expect(await again.run()).toMatchObject({ ran: false, reason: 'adopt' });
    expect(again.server.routes('/plan').length).toBe(2);
  });
});
