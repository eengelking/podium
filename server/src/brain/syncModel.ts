// The model test of a sync (#1408, SPEC 13.5 "The model test"): two reporters, each with a folder of files kept in memory, and one server, driven through random sequences of local edits, server-side edits, deletes on
// either side, conflicts and their resolutions, restores from the trash, restarts and a database restore, over every registered adapter. The reporter here is a small reference one: it does what SPEC 13.5 "The steps of
// a sync" says and nothing else (plan, read versions, push or merge, post a conflict, upload the list of a held plan and wait for its approval, confirm), against the server's own service and parsers, so the plan, the
// routes' shapes, the store and the merge are exercised together. A sequence is made from a seed, so a failure names the seed and replays.
//
// The invariants, each checked where the comment says:
//  1. nothing is lost: every text a mirror read from a changed file, and every text a surface wrote on the server, is still in a version, a conflict's side or a file at the end (`nothingLost`);
//  2. a memory trashed does not come back on its own (`staysTrashed`);
//  3. a second sync with nothing in between changes nothing (`secondSyncChangesNothing`, after every sync and at the end);
//  4. two mirrors that have synced with no edits since hold the same files for the memories they share (`mirrorsAgree`);
//  5. a resolved conflict does not reopen (`resolvedStaysResolved`);
//  6. no sync changes a project memory (`projectMemoryUntouched`).
// What is not modeled, and why: the reporter's mirror in `pull` direction (its rows are in `syncPlan.test.ts` and the routes' test), a file the format cannot read, and the retention sweep (`contractBrain*.ts` hold it).
import { expect } from 'vitest';
import { onEachAdapter, type Openers } from '../storage/contractSame.js';
import type { Storage } from '../storage/types.js';
import type { BrainActor, BrainContentIn, VersionRow } from '../storage/brainRows.js';
import { BrainSync, confirmIn, conflictIn, planIn, pushIn, uploadIn, type SyncCaller } from '../fleet/brainSync.js';
import { MemoryLog, auditedBrain } from './memoryLog.js';
import { syncCleanRecord, syncNormalizeText, syncRecordHash, type SyncPlanAnswer, type SyncPlanEntry, type SyncRecord, type SyncRecordIn } from '../../../plugin/core/brainSync.js';
import { mergeRecords } from '../../../plugin/core/brainMerge.js';

const T0 = 1_800_000_000_000;
const MINUTE = 60_000;
const STEPS = 60;
/** What a step may be, each as many times as its weight. */
const OPS = [...Array(7).fill('sync'), ...Array(6).fill('edit'), ...Array(5).fill('server-edit'), 'new-file', ...Array(3).fill('delete'), 'create', 'trash', 'trash', 'restore', ...Array(2).fill('resolve'), 'restart', 'forget'] as const;
const SEEDS = [1408, 80, 13, 5, 2026, 77, 114, 279];
const AGENT: BrainActor = { kind: 'agent', id: '7', name: 'worker' };
const ED: BrainActor = { kind: 'person', id: '1', name: 'ed' };
const FORGOTTEN = '00000000-0000-4000-8000-000000000000';

/** A seeded generator (mulberry32): the same sequence on every machine and every run. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What two records say, apart from the ids the server gave their resources and the line end a file ends with. */
const textKey = (r: SyncRecordIn | SyncRecord | BrainContentIn): string =>
  JSON.stringify([r.type, r.name, r.description, syncNormalizeText(r.body), [...r.tags].sort((a, b) => a.localeCompare(b)), r.resources.map((x) => [x.name, x.description, syncNormalizeText(x.content)])]);

/** What crosses the wire is JSON, so the server's own parsers read exactly that. */
const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

interface Entry {
  file: string;
  base: string;
}

/** The state of one reporter: its files, its state file and what it last heard of the server. A restart keeps all of it. */
interface State {
  files: Map<string, SyncRecordIn>;
  entries: Map<string, Entry>;
  /** A memory whose file the reporter dropped: never uploaded again. Its file, which stays. */
  released: Map<string, string>;
  lastChange: string | null;
}

const copy = (s: State): State => ({
  files: new Map([...s.files].map(([k, v]) => [k, structuredClone(v)])),
  entries: new Map([...s.entries].map(([k, v]) => [k, { ...v }])),
  released: new Map(s.released),
  lastChange: s.lastChange,
});

interface Mirror extends State {
  key: string;
  folderId: string;
  caller: SyncCaller;
  /** The plan of the last round of its last sync. */
  last: SyncPlanEntry[];
}

/** What the sequences of each adapter reached, so a model that never gets to a merge or a conflict is a failure and not a pass. */
const reached = new Map<string, Map<string, number>>();
const REQUIRED = [
  'write/fast-forward', 'write/new-on-server', 'push/local-edit', 'merge/both-changed', 'merged', 'merge-conflict', 'conflict-posted', 'conflict-resolved', 'delete/local-delete', 'delete/server-delete',
  'import-needed/new-file', 'nothing/converged', 'held', 'restart', 'restore-from-trash', 'database-restored', 'version-mismatch', 'conflict/edit-against-delete', 'conflict/delete-against-edit',
];

export function brainSyncModelCases(o: Openers): void {
  for (const seed of SEEDS) {
    onEachAdapter(o, `a model of sync holds six invariants for two mirrors and a server over random edits, deletes, conflicts, restores, restarts and a database restore (seed ${seed}, #1408)`, (s, adapter) => model(s, seed, reached.get(adapter) ?? reached.set(adapter, new Map()).get(adapter)!), 120_000);
  }
  onEachAdapter(o, 'a model of sync reaches every row it is meant to: a fast-forward, a push, a clean merge and a conflicting one, a conflict and its resolution, deletes both ways, an import, a hold, a restart, a restore and a restored database (#1408)', async (_s, adapter) => {
    const seen = reached.get(adapter) ?? new Map<string, number>();
    expect(REQUIRED.filter((k) => !seen.has(k)), `what the sequences did not reach: ${JSON.stringify([...seen])}`).toEqual([]);
  });
}

async function model(s: Storage, seed: number, seen: Map<string, number>): Promise<void> {
  const reach = (k: string): void => void seen.set(k, (seen.get(k) ?? 0) + 1);
  const rnd = prng(seed);
  const int = (n: number): number => Math.floor(rnd() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)]!;
  let now = T0;
  let n = 0;
  const tick = (ms = 1000): number => (now += ms);

  const ed = (await s.people.createPerson(`ed${seed}`, [], T0)).person;
  const shop = await s.projects.create(`shop${seed}`, T0);
  const log = new MemoryLog(s.brain, undefined, () => now);
  const brain = auditedBrain(s.brain, log, { personId: ed.id, agent: { id: AGENT.id, name: AGENT.name }, sessionId: 's1' });
  const svc = new BrainSync(s.brain, s.brainAccess, () => now);
  const reader = { personId: ed.id, projectId: shop.id, memberOf: [shop.id] };
  try {
    const mirror = async (key: string, folderId: string): Promise<Mirror> => {
      await s.brainAccess.setMode(ed.id, key, 'sync', tick());
      await s.brainAccess.setAccess(ed.id, key, 'readwrite', tick());
      await s.brainAccess.setSyncDirection(ed.id, key, 'both', tick());
      const grant = { ok: true as const, mode: 'sync' as const, reporterKey: key, personId: ed.id, access: 'readwrite' as const };
      return { key, folderId, files: new Map(), entries: new Map(), released: new Map(), lastChange: null, caller: { reader, grant, author: AGENT, brain }, last: [] };
    };
    const a = await mirror(`rep-a-${seed}`, `folder-a-${seed}`);
    const b = await mirror(`rep-b-${seed}`, `folder-b-${seed}`);
    const mirrors = [a, b];

    // What the server's memories are and what has happened to them, for the invariants.
    const ids: string[] = [];
    const trashed = new Set<string>();
    /** Texts that must still be somewhere at the end. */
    const required = new Set<string>();
    /** The local text a mirror's open conflict holds for a memory, which a later text of the same file replaces. */
    const sideText = new Map<string, string>();
    /** What happened, in order, for the message of a failure. */
    const trace: string[] = [];
    let raced = false;
    const resolved: { memoryId: string; folderId: string; count: number; edited: boolean }[] = [];

    const hashOf = (r: SyncRecordIn): Promise<string> => syncRecordHash({ ...syncCleanRecord(r), resources: r.resources.map((x) => ({ ...x, id: x.id ?? '' })) });
    const folderOf = (m: Mirror) => ({ reporterKey: m.key, harness: 'claude-code', folderId: m.folderId });

    // ---- the reference reporter -------------------------------------------------------------------------------------------------------------------------------------------------------------------

    const version = async (m: Mirror, id: string): Promise<SyncRecord> => (await svc.version(m.caller, id)).record;
    const setEntry = (m: Mirror, memoryId: string, file: string, base: string): void => void m.entries.set(memoryId, { file, base });

    /** The record of a memory's version, written to the mirror's file for it and made its base. */
    const take = async (m: Mirror, memoryId: string, versionId: string, file = m.entries.get(memoryId)?.file ?? `f-${memoryId}`): Promise<void> => {
      m.files.set(file, structuredClone(await version(m, versionId)));
      setEntry(m, memoryId, file, versionId);
    };

    const postConflict = async (m: Mirror, memoryId: string, base: string, local: SyncRecordIn): Promise<void> => {
      reach('conflict-posted');
      const out = await svc.conflict(m.caller, conflictIn(wire({ ...folderOf(m), memoryId, base, record: local })), now);
      // The file stays as it is, but its new resources are known by the ids the side gave them from now on, or its hash would never be the side's.
      const key = m.entries.get(memoryId)?.file;
      if (key !== undefined && m.files.has(key)) {
        const side = await version(m, out.sideVersion);
        const file = m.files.get(key)!;
        file.resources = file.resources.map((r, i) => (r.id === undefined && side.resources[i] ? { ...r, id: side.resources[i]!.id } : r));
      }
      const was = sideText.get(`${m.key}/${memoryId}`);
      // A text that replaces the side of a conflict that is open replaces the one before it, which is no longer anywhere (SPEC 13.5).
      if (out.made && was !== undefined) required.delete(was);
      required.add(textKey(local));
      sideText.set(`${m.key}/${memoryId}`, textKey(local));
    };

    /** One sync of a mirror: plan, carry out what the plan allows, ask for what it holds, confirm. A version that moved meanwhile plans again. */
    const sync = async (m: Mirror): Promise<void> => {
      let upload: string | undefined;
      for (let round = 0; round < 6; round++) {
        /** The approved list this plan carries out, which its confirm ends. A list made in this round is for the next plan. */
        const planned = upload;
        const entries = await Promise.all([...m.entries].map(async ([memoryId, e]) => ({ memoryId, baseVersion: e.base, hash: m.files.has(e.file) ? await hashOf(m.files.get(e.file)!) : 'missing' })));
        const owned = new Set([...m.entries.values()].map((e) => e.file));
        const releasedFiles = new Set(m.released.values());
        const files = await Promise.all([...m.files].filter(([k]) => !owned.has(k) && !releasedFiles.has(k)).map(async ([k, r]) => ({ file: k, name: r.name, hash: await hashOf(r) })));
        const req = planIn(wire({ ...folderOf(m), lastChange: m.lastChange, includeGlobal: true, folder: { exists: true, readable: true, managedFiles: m.files.size }, entries, files, released: [...m.released.keys()], ...(upload ? { upload } : {}) }));
        const plan: SyncPlanAnswer = await svc.plan(m.caller, req);
        m.lastChange = plan.change;
        m.last = plan.entries;
        for (const x of plan.entries) {
          reach(`${x.outcome}/${x.reason}`);
          if (x.held) reach('held');
        }
        trace.push(`${m.key.slice(4, 5)} plan ${plan.status}: ${plan.entries.filter((x) => x.outcome !== 'nothing' || x.reason !== 'same').map((x) => `${x.memoryId?.slice(0, 4) ?? x.file}=${x.outcome}/${x.reason}${x.held ? `/held` : ''}`).join(' ')}`);
        const conf = { entries: [] as { memoryId: string; version: string }[], dropped: [] as string[], trashed: [] as { memoryId: string; version: string }[] };
        const held: SyncPlanEntry[] = [];
        let again = false;
        for (const e of [...plan.entries].sort((x, y) => order(x.memoryId) - order(y.memoryId) || (x.file ?? '').localeCompare(y.file ?? ''))) {
          if (e.held) {
            held.push(e);
            continue;
          }
          try {
            await carry(m, e, conf);
          } catch (err) {
            if ((err as { code?: string }).code !== 'version-mismatch') throw err;
            reach('version-mismatch');
            again = true;
          }
        }
        if (held.length > 0 && round < 3) {
          // The list a person approves, with each file's text where the reporter has one and the server's own where it is a write.
          const items = await Promise.all(held.map(async (e) => {
            const file = e.memoryId === null ? e.file : m.entries.get(e.memoryId)?.file ?? e.file;
            const local = file !== null && m.files.has(file) && e.outcome !== 'write' && e.outcome !== 'delete' ? syncCleanRecord(m.files.get(file)!) : undefined;
            return { name: file ?? e.memoryId ?? 'file', memoryId: e.memoryId, ...(local ? { content: local } : {}) };
          }));
          const list = await svc.uploadList(m.caller, uploadIn(wire({ ...folderOf(m), kind: plan.pause?.reasons.includes('first-sync') ? 'import' : 'pause', files: items })), now);
          await s.brain.approveSyncUpload(list.id, 'all');
          upload = list.id;
          again = true;
        }
        if (conf.entries.length + conf.dropped.length + conf.trashed.length > 0 || (planned && !again)) {
          try {
            const done = await svc.confirm(m.caller, confirmIn(wire({ ...folderOf(m), ...conf, ...(planned ? { upload: planned } : {}) })), now);
            m.lastChange = done.change;
            for (const id of done.trashed) {
              const e = m.entries.get(id);
              if (e) m.files.delete(e.file);
              m.entries.delete(id);
              trashed.add(id);
            }
          } catch (err) {
            if ((err as { code?: string }).code !== 'paused') throw err;
          }
          if (planned && upload === planned) upload = undefined;
        }
        if (!again) return;
        tick();
      }
    };

    const carry = async (m: Mirror, e: SyncPlanEntry, conf: { entries: { memoryId: string; version: string }[]; dropped: string[]; trashed: { memoryId: string; version: string }[] }): Promise<void> => {
      const entry = e.memoryId === null ? undefined : m.entries.get(e.memoryId);
      const file = entry?.file ?? e.file ?? (e.memoryId === null ? undefined : `f-${e.memoryId}`);
      const local = file !== undefined && m.files.has(file) ? m.files.get(file)! : undefined;
      // A mirror the server forgot cannot say which side changed, but the reporter knows its own base: when that is the server's version, only the file changed, which is a push (still held for approval).
      const outcome = e.outcome === 'conflict' && e.reason === 'unknown-mirror' && local && entry?.base === e.version ? 'push' : e.outcome;
      switch (outcome) {
        case 'nothing':
          if (e.rebase && e.memoryId !== null && file !== undefined) {
            setEntry(m, e.memoryId, file, e.version!);
            conf.entries.push({ memoryId: e.memoryId, version: e.version! });
          }
          return;
        case 'write':
          await take(m, e.memoryId!, e.version!, file);
          conf.entries.push({ memoryId: e.memoryId!, version: e.version! });
          return;
        case 'delete':
          if (e.on === 'file') {
            m.files.delete(file!);
            m.entries.delete(e.memoryId!);
            conf.dropped.push(e.memoryId!);
          } else conf.trashed.push({ memoryId: e.memoryId!, version: e.version! });
          return;
        case 'push':
        case 'merge': {
          if (chance(0.12)) {
            // Another machine pushed after the plan: the push is refused and the sync plans again, and a sync that was raced is not one a second sync can be compared with.
            raced = true;
            await serverEdit();
          }
          const clean = syncCleanRecord(local!);
          let record: SyncRecordIn = clean;
          if (outcome === 'push') {
            // A resource the server's version does not have is new to it, whatever id the file's copy was given from an older base: a push names only ids the memory has now.
            const have = new Set((await version(m, e.version!)).resources.map((r) => r.id));
            record = { ...clean, resources: clean.resources.map(({ id, ...r }) => (id !== undefined && have.has(id) ? { id, ...r } : r)) };
          }
          let mergedFrom: string | undefined;
          if (outcome === 'merge') {
            const baseRec = await version(m, e.base!);
            const theirs = await version(m, e.version!);
            const out = mergeRecords({ base: baseRec, local: clean, server: theirs });
            if (!('merged' in out)) {
              reach('merge-conflict');
              await postConflict(m, e.memoryId!, e.base!, clean);
              return;
            }
            record = out.merged;
            reach('merged');
            mergedFrom = e.base!;
            // What each side added to the body is in the merge: nothing a side wrote is lost in it.
            const have = new Set(record.body.split('\n'));
            for (const side of [clean, theirs]) {
              const was = new Set(baseRec.body.split('\n'));
              for (const l of syncNormalizeText(side.body).split('\n')) if (!was.has(l)) expect(have.has(l), `a line a side added is in the merge: ${l}`).toBe(true);
            }
          }
          const out = await svc.push(m.caller, pushIn(wire({ memoryId: e.memoryId, version: e.version, ...(mergedFrom ? { mergedFrom } : {}), record })), now);
          if (!mergedFrom) required.add(textKey(record));
          await take(m, e.memoryId!, out.version, file);
          conf.entries.push({ memoryId: e.memoryId!, version: out.version });
          return;
        }
        case 'conflict':
          // An edit against a delete keeps both as they are and asks (no side is stored for the first); a text that changed on both sides is kept on a side branch.
          if (e.reason === 'edit-against-delete' || e.reason === 'delete-against-edit' || !local || !entry) return;
          await postConflict(m, e.memoryId!, entry.base, syncCleanRecord(local));
          return;
        case 'drop':
          conf.dropped.push(e.memoryId!);
          m.entries.delete(e.memoryId!);
          if (e.reason === 'left-the-set' && file !== undefined) m.released.set(e.memoryId!, file);
          return;
        case 'import-needed': {
          const clean = syncCleanRecord(local!);
          const out = await svc.push(m.caller, pushIn(wire({ memoryId: null, record: clean })), now);
          required.add(textKey(clean));
          ids.push(out.memoryId);
          await take(m, out.memoryId, out.version, file);
          conf.entries.push({ memoryId: out.memoryId, version: out.version });
          return;
        }
      }
    };

    // ---- the surfaces and the person ---------------------------------------------------------------------------------------------------------------------------------------------------------

    const chance = (p: number): boolean => rnd() < p;

    const mutate = (r: SyncRecordIn): SyncRecordIn => {
      const out = structuredClone(r);
      const lines = out.body.split('\n');
      n++;
      switch (int(10)) {
        case 0: lines[int(lines.length)] = `edit ${n}`; break;
        case 1: lines.push(`add ${n}`); break;
        case 2: if (lines.length > 1) lines.splice(int(lines.length), 1); break;
        case 3: out.name = `name ${n}`; break;
        case 4: out.description = `description ${n}`; break;
        case 5: {
          const t = `t${int(4)}`;
          out.tags = out.tags.includes(t) ? out.tags.filter((x) => x !== t) : [...out.tags, t];
          break;
        }
        case 6: out.resources.push({ name: `resource ${n}`, description: '', content: `one ${n}\ntwo\nthree` }); break;
        case 7: if (out.resources.length > 0) pick(out.resources).content = `${pick(out.resources).content}\nmore ${n}`; break;
        case 8: if (out.resources.length > 0) out.resources.splice(int(out.resources.length), 1); break;
        default: out.type = out.type === 'user' ? 'feedback' : 'user';
      }
      out.body = lines.join('\n');
      return out;
    };
    const fresh = (): BrainContentIn => ({ type: 'feedback', name: `memory ${++n}`, description: 'about it', body: 'l0\nl1\nl2\nl3\nl4\nl5', tags: [], resources: [] });

    const create = async (): Promise<string> => {
      const content = fresh();
      const m = await s.brain.createMemory({ kind: 'personal', ownerId: ed.id, projectId: chance(0.3) ? null : shop.id, content, author: AGENT }, tick());
      ids.push(m.id);
      required.add(textKey(content));
      return m.id;
    };

    /** The folder's set, in the order the memories were made: the server's ids are random, and a sequence must not depend on them. */
    const order = (id: string | null): number => (id === null ? ids.length : ids.indexOf(id));
    const activeIds = async (): Promise<string[]> => (await s.brain.syncSet(ed.id, shop.id, true)).map((x) => x.memoryId).sort((x, y) => order(x) - order(y));

    const serverEdit = async (): Promise<void> => {
      const live = await activeIds();
      if (live.length === 0) return;
      const id = pick(live);
      const view = (await s.brain.memoryView(id))!;
      const content = mutate(view.current!.content);
      await s.brain.saveMemory(id, { version: view.versionId!, content, author: AGENT }, tick());
      required.add(textKey(content));
    };

    const localEdit = (m: Mirror): void => {
      const k = pick([...m.files.keys()]);
      m.files.set(k, mutate(m.files.get(k)!));
      trace.push(`${m.key.slice(4, 5)} edits ${k.slice(0, 6)}`);
      for (const r of resolved) if (m.entries.get(r.memoryId)?.file === k && r.folderId === m.folderId) r.edited = true;
    };

    const resolveOne = async (): Promise<boolean> => {
      for (const id of ids) {
        const open = (await s.brain.conflictsOf(id)).find((c) => c.resolvedAt === null);
        if (!open) continue;
        // A conflict on a memory that was trashed meanwhile is settled by a person who restores it first (a trashed memory has no version to settle against).
        if ((await s.brain.memoryHeader(id))?.state === 'trashed') {
          await s.brain.restoreMemory(id, tick());
          trashed.delete(id);
        }
        const view = (await s.brain.memoryView(open.memoryId))!;
        const side = (await s.brain.memoryVersion(open.sideVersion))!;
        const m = open.folderId === a.folderId ? a : b;
        const choice = pick(['server', 'local', 'merged'] as const);
        const content = { ...view.current!.content, body: `${view.current!.content.body}\nresolved ${++n}` };
        reach('conflict-resolved');
        const out = await s.brain.resolveConflict(open.id, choice === 'merged' ? { content } : choice, ED, tick());
        required.add(textKey(out.memory.current!.content));
        sideText.delete(`${open.reporterKey}/${open.memoryId}`);
        trace.push(`resolve ${open.memoryId.slice(0, 4)} for ${open.folderId.slice(7, 8)} with ${typeof choice === 'string' ? choice : 'text'}`);
        const mine = m.files.get(m.entries.get(open.memoryId)?.file ?? '');
        resolved.push({ memoryId: open.memoryId, folderId: open.folderId, count: (await s.brain.conflictsOf(open.memoryId)).filter((c) => c.folderId === open.folderId).length, edited: !mine || textKey(mine) !== textKey(side.content) });
        return true;
      }
      return false;
    };

    // ---- the checks --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

    /** What a second sync must leave as it is: the server's memories, conflicts and mirrors, the latest change, and the mirror's own files and state file. */
    const snapshot = async (m: Mirror): Promise<string> => {
      const memories = [];
      for (const id of ids) {
        const v = await s.brain.memoryView(id);
        memories.push([id, v?.state, v?.versionId, v?.rev, (await s.brain.conflictsOf(id)).map((c) => [c.id, c.sideVersion, c.resolvedAt])]);
      }
      const mirrorsOf = (await Promise.all(mirrors.map((x) => s.brain.mirrorsOf(folderOf(x), now)))).map((rows) => rows.map((r) => [r.memoryId, r.baseVersion, r.conflictId]));
      return JSON.stringify([memories, mirrorsOf, await s.brain.latestChange(), [...m.files], [...m.entries], [...m.released]]);
    };
    const secondSyncChangesNothing = async (m: Mirror): Promise<void> => {
      const before = await snapshot(m);
      await sync(m);
      const after = await snapshot(m);
      let at = 0;
      while (at < before.length && before[at] === after[at]) at++;
      expect(after, `a second sync of ${m.key} changed something (seed ${seed}) at ${at}: ${before.slice(Math.max(0, at - 150), at + 150)} <> ${after.slice(Math.max(0, at - 150), at + 150)}\n${trace.slice(-12).join('\n')}`).toBe(before);
    };

    // ---- a sequence --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------

    const projectMemory = await s.brain.createMemory({ kind: 'project', projectId: shop.id, content: { ...fresh(), type: 'project', name: 'the project memory' }, author: AGENT }, tick());
    const projectBefore = JSON.stringify([projectMemory.versionId, projectMemory.rev, projectMemory.state, projectMemory.updatedAt]);
    for (let i = 0; i < 3; i++) await create();
    // The first sync of each is a dry run that a person approves.
    await sync(a);
    await sync(b);

    for (let step = 0; step < STEPS; step++) {
      tick(int(20) * MINUTE);
      const m = pick(mirrors);
      const op = pick(OPS);
      if (op === 'sync') {
        raced = false;
        await sync(m);
        // A second sync of a mirror with nothing in between changes nothing.
        if (!raced) await secondSyncChangesNothing(m);
      } else if (op === 'edit' && m.files.size > 0) localEdit(m);
      else if (op === 'new-file') m.files.set(`new-${++n}`, fresh());
      else if (op === 'delete' && m.files.size > 1) {
        const k = pick([...m.files.keys()]);
        m.files.delete(k);
        for (const r of resolved) if (m.entries.get(r.memoryId)?.file === k) r.edited = true;
      } else if (op === 'server-edit') await serverEdit();
      else if (op === 'create') await create();
      else if (op === 'trash') {
        const live = await activeIds();
        if (live.length > 1) {
          const id = pick(live);
          await s.brain.trashMemory(id, ED, tick());
          trashed.add(id);
        }
      } else if (op === 'restore' && trashed.size > 0) {
        const id = pick([...trashed]);
        reach('restore-from-trash');
        await s.brain.restoreMemory(id, tick());
        trashed.delete(id);
      } else if (op === 'resolve') await resolveOne();
      else if (op === 'restart') {
        // A restart: the reporter loads its state file again.
        reach('restart');
        Object.assign(m, copy(m));
      } else if (op === 'forget') {
        // A database restored to an earlier point: it does not know the last change the reporter saw, and has no mirror for it.
        reach('database-restored');
        // A server that lost a mirror does not know a conflict was settled for it: the file is a difference to list again, as the rule for a mirror it does not know says, so no promise is made for it.
        for (const r of resolved) if (r.folderId === m.folderId) r.edited = true;
        await s.brain.removeMirrors(folderOf(m), [...m.entries.keys()]);
        m.lastChange = FORGOTTEN;
      }
    }

    // ---- the end: a person settles what is open, the mirrors sync until nothing moves, and every invariant is checked -------------------------------------------------------------------------------

    const settleOnce = async (): Promise<boolean> => {
      const before = JSON.stringify(await Promise.all(mirrors.map(snapshot)));
      while (await resolveOne());
      // A folder with no file the reporter manages is not a deleted folder: the sync does nothing and says why (SPEC 13.5, "Guards"), until a person puts a file there.
      for (const m of mirrors) if (m.files.size === 0) m.files.set(`keep-${++n}`, fresh());
      // A file the reporter released stays released until its person imports it: they take it to mean the memory in the set (the one that was in the trash, or out of the set, when the server forgot its mirror), and the file goes.
      for (const m of mirrors) {
        const inSet = new Set(await activeIds());
        for (const [id, file] of m.released) {
          if (!inSet.has(id)) continue;
          m.files.delete(file);
          m.released.delete(id);
          if (m.files.size === 0) m.files.set(`keep-${++n}`, fresh());
        }
      }
      for (const m of [a, b, a, b]) {
        await sync(m);
        // A person's answer to a delete and an edit that disagree: keep the memory's version, or let the file go.
        for (const e of m.last) {
          if (e.outcome !== 'conflict' || e.memoryId === null) continue;
          const entry = m.entries.get(e.memoryId)!;
          if (e.reason === 'edit-against-delete') {
            const view = (await s.brain.memoryView(e.memoryId))!;
            await take(m, e.memoryId, view.versionId!);
          } else if (e.reason === 'delete-against-edit') {
            required.delete(textKey(m.files.get(entry.file)!));
            m.files.delete(entry.file);
            if (m.files.size === 0) m.files.set(`keep-${++n}`, fresh());
          }
        }
      }
      return JSON.stringify(await Promise.all(mirrors.map(snapshot))) !== before;
    };
    let rounds = 0;
    while (await settleOnce()) expect(++rounds, `the mirrors settle (seed ${seed})`).toBeLessThan(10);

    // 3. a second sync with nothing in between changes nothing.
    for (const m of mirrors) await secondSyncChangesNothing(m);

    // 4. two mirrors with no edits since hold the same files for the memories they share, and those are the memories the folder's set holds.
    const live = (await activeIds()).sort((a, b) => a.localeCompare(b));
    for (const m of mirrors) expect([...m.entries.keys()].sort((a, b) => a.localeCompare(b)), `${m.key} mirrors the folder's set (seed ${seed}); released ${JSON.stringify([...m.released])}\n${trace.slice(-40).join('\n')}`).toEqual(live);
    for (const id of live) {
      const view = (await s.brain.memoryView(id))!;
      for (const m of mirrors) expect(m.files.has(m.entries.get(id)!.file), `${m.key} has the file of ${id} (seed ${seed}); its last plan: ${m.last.map((x) => `${x.memoryId?.slice(0, 4)}=${x.outcome}/${x.reason}${x.held ? '/held' : ''}`).join(' ')}; the trace ends:\n${trace.slice(-25).join('\n')}`).toBe(true);
      const files = mirrors.map((m) => textKey(m.files.get(m.entries.get(id)!.file)!));
      expect(files[0], `the mirrors hold one file for ${id} (seed ${seed})`).toBe(files[1]);
      expect(files[0], `and it is the memory's current text (seed ${seed})`).toBe(textKey(view.current!.content));
    }

    // 2. a memory trashed stays trashed, and no mirror holds a file for it.
    for (const id of trashed) {
      expect((await s.brain.memoryHeader(id))?.state, `${id} stays in the trash (seed ${seed})`).toBe('trashed');
      for (const m of mirrors) expect(m.entries.has(id), `${m.key} holds no file for a trashed memory (seed ${seed})`).toBe(false);
    }

    // 5. a resolved conflict does not reopen: each is still resolved, and a file nobody edited since has opened no other.
    for (const id of ids) for (const c of await s.brain.conflictsOf(id)) if (resolved.some((r) => r.memoryId === id && r.folderId === c.folderId)) expect(c.resolvedAt === null || c.resolvedAt > 0).toBe(true);
    for (const r of resolved.filter((x) => !x.edited)) {
      expect((await s.brain.conflictsOf(r.memoryId)).filter((c) => c.folderId === r.folderId).length, `a resolved conflict opened another (seed ${seed}): ${r.memoryId.slice(0, 4)} ${r.folderId}\n${trace.join('\n')}`).toBe(r.count);
    }
    for (const id of ids) expect((await s.brain.conflictsOf(id)).filter((c) => c.resolvedAt === null), `no conflict is open once settled (seed ${seed})`).toEqual([]);

    // 1. nothing is lost: each text that was written is in a version, a conflict's side or a file.
    const have = new Set<string>(mirrors.flatMap((m) => [...m.files.values()].map(textKey)));
    for (const id of ids) {
      for (const v of (await s.brain.memoryVersions(id)) as VersionRow[]) have.add(textKey(v.content));
      for (const c of await s.brain.conflictsOf(id)) {
        const side = await s.brain.memoryVersion(c.sideVersion);
        if (side) have.add(textKey(side.content));
      }
    }
    expect([...required].filter((t) => !have.has(t)), `a text that was written is lost (seed ${seed})`).toEqual([]);

    // 6. no sync changes a project memory, and none is in a folder.
    const after = (await s.brain.memoryView(projectMemory.id))!;
    expect(JSON.stringify([after.versionId, after.rev, after.state, after.updatedAt]), `a sync changed a project memory (seed ${seed})`).toBe(projectBefore);
    for (const m of mirrors) expect(m.entries.has(projectMemory.id)).toBe(false);
  } finally {
    log.stop();
  }
}
