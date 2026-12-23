// The call side and the shared bookkeeping of a sync (#1409, SPEC 13.5, 13.11): one call to a sync route decoded into its answer or into the way it failed, the context one sync carries, and what each round
// collects to confirm. A call that cannot go on (the brain is off, the server cannot be reached) is `Fatal` and ends the sync quietly; `version-mismatch` is `Mismatch` and plans again; any other refusal is the
// refusal of one file and the sync goes on with the rest. Words for a person are `syncReport` in `brainSyncEngine.ts`.
import type { SyncRecordIn, SyncPlanAnswer, SyncVersionAnswer } from './brainSync.ts';
import type { PeerCallOutcome } from './peerTools.ts';
import { connectFailed } from './transport.ts';
import type { LocalEnv, LocalMemory, LocalRead } from './brainSyncEngineLocal.ts';
import type { MemoryFormat, SyncCall, SyncCount, SyncEntryState, SyncFs, SyncIndexChange, SyncReleased, SyncStateStore, SyncSummary } from './brainSyncEngineTypes.ts';
import type { SyncRecord } from './brainSync.ts';

/** What a harness gives `runSync`. `scan` is `secretPatternNames` of `diffRedact.ts`. `importsAreGlobal` is true for a folder with no project, whose new files become Global memories. */
export interface SyncIo {
  harness: string;
  folderId: string;
  root: string;
  includeGlobal: boolean;
  importsAreGlobal?: boolean;
  format: MemoryFormat;
  fs: SyncFs;
  call: SyncCall;
  state: SyncStateStore;
  scan: (text: string) => string[];
  now: () => number;
  /** When `now()` reaches it (epoch milliseconds) the sync starts no new work: it stops between entries and before a local write, lets go of the lock and says `out-of-time`. The session's end sets it, because a hook that is cut off mid-sync would leave the lock and a temporary file. */
  deadline?: number;
  /** What the console calls the folder (#1411), sent with each plan: the harness's own words for it, never a path. */
  label?: string;
  /** The ids of this harness's other folders in the state file whose paths are gone, sent with each plan so that the console can offer to re-link them (#1411). */
  missing?: string[];
}

/** A call that ends the sync: the reason is `unreachable`, `unanswered` or the `code` of the refusal. */
export class Fatal extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}

/** A push whose version is not the memory's now: the sync plans again. */
export class Mismatch extends Error {}

/** A refusal of one call that leaves the rest of the sync alone. */
export class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** The codes after which no other call of this sync would be answered any differently. `paused` is the confirm that waits for the person. */
const ENDS_THE_SYNC = new Set(['brain-off', 'no-project', 'read-only', 'no-person', 'reporter-too-old', 'server-too-old', 'rate-limited', 'indexing', 'paused']);

/** What a call came to: the body of its 2xx answer, or the way it failed. */
function decode(out: PeerCallOutcome): Record<string, unknown> {
  if (out === 'unreachable' || out === 'unanswered') throw new Fatal(out);
  if (connectFailed(out)) throw new Fatal('unreachable');
  let body: Record<string, unknown> = {};
  try {
    const v: unknown = JSON.parse(out.text);
    if (v && typeof v === 'object' && !Array.isArray(v)) body = v as Record<string, unknown>;
  } catch {
    // An answer that is no JSON object is a failure with no code.
  }
  if (out.status >= 200 && out.status < 300) return body;
  const code = typeof body.code === 'string' ? body.code : `http-${out.status}`;
  if (code === 'version-mismatch') throw new Mismatch(code);
  if (ENDS_THE_SYNC.has(code) || out.status >= 500) throw new Fatal(code);
  throw new Refused(code);
}

/** The memory-wide facts of one file the sync puts in its confirm, its state file and its report. */
export interface Acc {
  entries: { memoryId: string; version: string }[];
  dropped: string[];
  trashed: { memoryId: string; version: string }[];
  upsert: SyncEntryState[];
  remove: Set<string>;
  release: SyncReleased[];
  index: SyncIndexChange[];
  /** Entries the plan holds for the person. */
  held: { entry: SyncPlanAnswer['entries'][number]; local: LocalRead | undefined }[];
  /** Files held back by the reporter's own guards, with what the person sees of them. */
  shrunk: { key: string; name: string; memoryId: string | null; content: SyncRecordIn; hash: string }[];
  secret: { name: string; memoryId: string | null; patterns: string[] }[];
  again: boolean;
}

export const newAcc = (): Acc => ({ entries: [], dropped: [], trashed: [], upsert: [], remove: new Set(), release: [], index: [], held: [], shrunk: [], secret: [], again: false });

/** One sync: what the harness gave, where the folder really is, the summary so far, and what the server said last. */
export interface Ctx {
  io: SyncIo;
  env: LocalEnv;
  sum: SyncSummary;
  change: string | null;
  versions: Map<string, SyncVersionAnswer>;
  /** The files of the folder as read this round. */
  locals: Map<string, LocalRead>;
  entryOf: Map<string, SyncEntryState>;
  taken: Set<string>;
  /** The files the person already approved to upload past the reporter's own shrink guard. */
  approvedShrunk: Set<string>;
  plan: SyncPlanAnswer | null;
  /** The folder whose state this folder took over after a re-link (#1411), named in the plan that follows so that the server ends the re-link. */
  adopted?: string;
}

/** Whether the sync's deadline has passed. It says so in the summary, once, so that the report tells the person why the sync stopped. */
export function outOfTime(c: Ctx): boolean {
  if (c.io.deadline === undefined || c.io.now() < c.io.deadline) return false;
  c.sum.reason = 'out-of-time';
  return true;
}

export const bump =(c: Ctx, k: SyncCount, n = 1): void => void (c.sum.counts[k] += n);

export function skip(c: Ctx, file: string, why: string): void {
  c.sum.skipped.push({ file, why });
  bump(c, why === 'unreadable' ? 'unreadable' : why.startsWith('refused') ? 'refused' : 'left');
}

/** One call, decoded. The id of the server's latest change, which every answer carries, is kept for the next plan. */
export async function send<T>(c: Ctx, method: 'GET' | 'POST', route: string, body?: unknown): Promise<T> {
  const out = decode(await c.io.call(method, route, body));
  if ('change' in out && (typeof out.change === 'string' || out.change === null)) c.change = out.change;
  return out as T;
}

/** A version of a memory, once for the whole sync. */
export async function versionOf(c: Ctx, id: string): Promise<SyncVersionAnswer> {
  const had = c.versions.get(id);
  if (had) return had;
  const v = await send<SyncVersionAnswer>(c, 'GET', `/versions/${encodeURIComponent(id)}`);
  c.versions.set(id, v);
  return v;
}

/** A record as the wire takes it: a resource that is new has no id. */
export function toIn(r: SyncRecord | SyncRecordIn): SyncRecordIn {
  return { ...r, resources: r.resources.map(({ id, ...x }) => (id === undefined || id === '' ? x : { id, ...x })) };
}

/** A local memory as it is read, or null when it cannot be used. */
export const okLocal = (l: LocalRead | undefined): LocalMemory | null => (l && l.state === 'ok' ? l : null);
