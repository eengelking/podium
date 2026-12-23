// The brain's offline copy and outbox, once for every harness (#1432, SPEC 13.12, DECISIONS 82). `memory` mode keeps working while Podium is down:
//
//  - A dated copy of the memories the person's sessions read is kept in the reporter's own data folder (`~/.podium/brain/`, readable by that user only, never in the
//    harness's folder). It is filled by the session-start load (#1430, the summaries a session starts with) and by what the brain's tools read (an opened memory in full, a search's summaries). It expires 3 days after the last contact, and on
//    contact a memory Podium no longer shows, and the memories of a project the person no longer belongs to, are dropped from it.
//  - A save, a new memory and a request made while Podium cannot be reached wait in an outbox and are sent when it can be, as compare-and-swap writes: a change names the
//    version it was made from, so an older write never buries a newer one, and one whose version moved is kept as a conflict for the person, never dropped. A vote, a flag, a
//    checked mark, a delete, a withdrawal and an approval are never queued.
//  - What a session was shown from the copy is noted (the session, the way, the project) and handed on when Podium is back, so the maintainers of a project can be told of
//    an Admin's later read (#1406 defines where it goes; until it is built nothing takes it and the notes stay, bounded).
//
// This file only wraps the one HTTP call a brain tool makes (`BrainToolIo.call`), so a harness adds it in one place. What it keeps goes through `OfflineFs`, which each harness
// implements over its own files (a folder only the user can open, a file only the user can read).
import { errorOf, oneLine } from './peers.ts';
import { BRAIN_REPORT_OUTBOX_MAX, BRAIN_REPORT_TEXT_MAX, type BrainMode, type BrainStateReport } from './protocol.ts';
import type { PeerCallOutcome } from './peerTools.ts';
import { connectFailed } from './transport.ts';
import { sessionPath } from './respond.ts';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
/** `waitMs` is the longest the caller waits for the answer: a harness that can bound a call passes it on (#1430). */
export type OfflineCall = (method: Method, path: string, body?: unknown, waitMs?: number) => Promise<PeerCallOutcome>;

/** The files the copy and the outbox live in. `write` makes the folder (only its user may open it) and the file (only its user may read it); `remove` of a file that is not there is no error. */
export interface OfflineFs {
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
}

/** The copy expires this long after the last contact (SPEC 13.12). */
export const COPY_TTL_MS = 3 * 86_400_000;
/** The copy and the outbox stay under these, so a file never nears the 4 MiB a harness can read at once. */
const COPY_MAX_BYTES = 3 * 1024 * 1024;
const OUTBOX_MAX = 100;
const SHOWN_MAX = 500;
const CLAIM_MS = 60_000;
const RECONCILE_MS = 15 * 60_000;
const SEARCH_DEFAULT = 10;
const SEARCH_MAX = 50;
/** The most summaries a load carries: the server's `LOAD_MAX`. */
const LOAD_MAX = 200;

/** What a person's file is called: their name on a server, safe as a file name. Null when there is no name, which has no copy. */
export function offlineKey(userName: string, serverUrl: string): string | null {
  // Leading dashes and dots go, and trailing dashes (not dots); a plain loop, so no input can make it slow.
  const clean = (s: string) => {
    const t = s.toLowerCase().replaceAll(/[^a-z0-9.]+/g, '-');
    let from = 0;
    let to = t.length;
    while (from < to && (t[from] === '-' || t[from] === '.')) from++;
    while (to > from && t[to - 1] === '-') to--;
    return t.slice(from, to);
  };
  const user = clean(userName);
  if (!user) return null;
  let host = serverUrl;
  try {
    host = new URL(serverUrl).host;
  } catch {
    // not an address: its letters stand in for it
  }
  return `${user}_${clean(host)}`;
}

/** One memory in the copy: the summary a search gave, and once it was opened (`full`) its text. */
interface Entry {
  id: string;
  kind: 'personal' | 'project';
  project: { id: number; name: string } | null;
  flagged: boolean;
  writtenBy?: unknown;
  weight: number;
  type: string;
  name: string;
  description: string;
  tags: string[];
  cachedAt: number;
  full?: { body: string; resources: unknown[]; version: string; updatedAt: number; checkedAt: number | null; links: unknown[]; supersededBy: string[] };
  /** A save made offline that has not been sent: the text shown is the person's edit, over the version in `full`. */
  pending?: boolean;
  /** The person pinned it, as the last session-start load said (#1430). */
  pinned?: boolean;
  /** The last session-start load held it: a later load that does not is the way a purge or a lost project reaches the copy (#1430). */
  loaded?: boolean;
}

interface CopyFile {
  v: 1;
  contactAt: number;
  entries: Record<string, Entry>;
}

interface Queued {
  id: string;
  at: number;
  kind: 'create' | 'save' | 'request';
  /** The session it was made in, and the project that session was in when that was known: a new memory or a request lands in the project of the session that sends it. */
  session: string;
  projectId: number | null;
  method: 'POST' | 'PUT';
  /** The route after `/brain`. */
  rest: string;
  body: Record<string, unknown>;
  memoryId?: string;
  /** The memory's name when it was queued, for the report (#1693). It is never sent with the change. */
  name?: string;
  /** A change request's project by name, when it was known then, for the report only (#1693). */
  projectName?: string;
  claim?: { by: string; at: number };
}

interface Conflict {
  id: string;
  at: number;
  failedAt: number;
  kind: Queued['kind'];
  method: 'POST' | 'PUT';
  rest: string;
  body: Record<string, unknown>;
  memoryId?: string;
  /** The memory's name the change was queued with, so the line names it when the change itself did not (a save of the body only, #1157). Never sent. */
  name?: string;
  status: number;
  code: string | null;
  words: string;
  /** The person was shown the line about it (#1686). */
  told?: true;
}

/** Shows the person one line about a conflict, never the model. False when it could not be shown, and then it is tried again. */
type TellPerson = (line: string, id: string) => boolean | Promise<boolean>;

/** The line of a conflict: what was not applied and why. The name of the memory is the person's own, shown to them only. */
function conflictLine(c: Conflict): string {
  const name = oneLine(text(c.body.name) || c.name || (c.memoryId ?? ''), 80);
  const what = c.kind === 'save' ? `your offline save of "${name}"` : c.kind === 'create' ? `your new memory "${name}" made offline` : 'your request made offline';
  const words = oneLine(c.words, 160).replace(/\.$/, '');
  return `Podium: ${what} was not applied: ${words}. It is kept on this machine and is not sent again.`;
}

/** One telling at a time for each outbox file, so sessions of one reporter never show the same line twice. */
const telling = new Map<string, Promise<void>>();

interface Shown {
  id: string;
  session: string;
  at: number;
  via: 'open' | 'search' | 'load';
  projectId: number | null;
  ids: string[];
}

interface OutboxFile {
  v: 1;
  queued: Queued[];
  conflicts: Conflict[];
  shown: Shown[];
}

export interface OfflineDeps {
  fs: OfflineFs;
  /** `~/.podium`. The copy and the outbox are in its `brain/` folder. */
  dir: string;
  /** `offlineKey`: whose they are. */
  key: string;
  sessionId: string;
  now: () => number;
  /** The real call to Podium, which this wraps. */
  call: OfflineCall;
  /** Tells the person of a change that could not be applied when it was sent: the harness shows the line where only they see it. */
  tell?: TellPerson;
  /** Hands on the notes of what a session was shown from the copy. True when taken, and then they are dropped. Absent, it posts them to `brain/shown` itself (#1406). */
  sendShown?: (records: Shown[]) => Promise<boolean>;
}

export interface BrainOffline {
  /** The call a brain tool makes: Podium's answer, or when Podium cannot be reached the copy's or the outbox's. */
  call: OfflineCall;
  /** When Podium last answered, as the copy has it (the date the status line shows for an offline copy), or null when there is no copy. */
  contactAt(): Promise<number | null>;
  /** Waits for what the last call started in the background (sending the outbox, checking the copy). */
  idle(): Promise<void>;
  queued(): Promise<Queued[]>;
  conflicts(): Promise<Conflict[]>;
  /** Shows the person the line of each conflict they have not been shown. Never throws. */
  tellPending(): Promise<void>;
  /** The harness learned that the line about this conflict was shown. */
  told(id: string): Promise<void>;
  shown(): Promise<Shown[]>;
  /** Removes the copy, and leaves the outbox. */
  purge(): Promise<void>;
}

type Route =
  | { t: 'get'; id: string }
  | { t: 'search' }
  | { t: 'tags' }
  | { t: 'status' }
  | { t: 'load' }
  | { t: 'create' }
  | { t: 'save'; id: string }
  | { t: 'delete'; id: string }
  | { t: 'request' }
  | { t: 'other' };

const ROUTE = /^\/api\/fleet\/sessions\/[^/]+\/brain(\/[^?]*)?(?:\?.*)?$/;
const seg = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function routeOf(method: Method, path: string): { route: Route; rest: string } | null {
  const m = ROUTE.exec(path);
  if (!m) return null;
  const rest = m[1] ?? '';
  const parts = rest.split('/').slice(1);
  let route: Route = { t: 'other' };
  if (method === 'GET' && rest === '/tags') route = { t: 'tags' };
  else if (method === 'GET' && rest === '/status') route = { t: 'status' };
  else if (method === 'GET' && rest === '/load') route = { t: 'load' };
  else if (method === 'POST' && rest === '/search') route = { t: 'search' };
  else if (method === 'POST' && rest === '/memories') route = { t: 'create' };
  else if (method === 'POST' && rest === '/requests') route = { t: 'request' };
  else if (parts[0] === 'memories' && parts.length === 2 && parts[1]) {
    const id = seg(parts[1]);
    if (method === 'GET') route = { t: 'get', id };
    else if (method === 'PUT') route = { t: 'save', id };
    else if (method === 'DELETE') route = { t: 'delete', id };
  }
  return { route, rest };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const tagList = (v: unknown): string[] => list(v).filter((t): t is string => typeof t === 'string');
const parse = (out: { text: string }): Record<string, unknown> => {
  try {
    const v: unknown = JSON.parse(out.text);
    return isObject(v) ? v : {};
  } catch {
    return {};
  }
};
const codeOf = (out: { text: string }): string | null => {
  const c = parse(out).code;
  return typeof c === 'string' ? c : null;
};
const reply = (status: number, body: Record<string, unknown>): PeerCallOutcome => ({ status, text: JSON.stringify(body) });
const isDown = (out: PeerCallOutcome): boolean => out === 'unreachable' || out === 'unanswered' || connectFailed(out) || (out.status === 503 && codeOf(out) === 'indexing');
/** Podium answered, even if with a refusal: that is contact. A gateway's 502, a failed connection or an unnamed 503 is not. */
const isContact = (out: PeerCallOutcome): boolean => out !== 'unreachable' && out !== 'unanswered' && !connectFailed(out) && (out.status < 500 || (out.status === 503 && codeOf(out) === 'indexing'));
/** Podium was not reached at all (the call did not start, did not come back, or its connection failed), so the outbox and the sweep stop and try again later. */
const unreached = (out: PeerCallOutcome): boolean => out === 'unreachable' || out === 'unanswered' || connectFailed(out);

function emptyCopy(now: number): CopyFile {
  return { v: 1, contactAt: now, entries: {} };
}

function copyOf(raw: string | null): CopyFile | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (isObject(v) && v.v === 1 && typeof v.contactAt === 'number' && isObject(v.entries)) return v as unknown as CopyFile;
  } catch {
    // unreadable: as if there were none
  }
  return null;
}

function outboxOf(raw: string | null): OutboxFile {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (isObject(v) && v.v === 1 && Array.isArray(v.queued) && Array.isArray(v.conflicts) && Array.isArray(v.shown)) return v as unknown as OutboxFile;
  } catch {
    // unreadable: as if empty
  }
  return { v: 1, queued: [], conflicts: [], shown: [] };
}

const haystack = (e: Entry): string => `${e.name}\n${e.description}\n${e.tags.join(' ')}\n${e.full?.body ?? ''}`.toLowerCase();

/** What the report says of the copy (#1693), kept beside it so that a heartbeat never reads the copy itself, which can be megabytes. Every session of the reporter reads the same file. */
interface CopySummary {
  v: 1;
  at: number;
  memories: number;
}

const copyFile = (dir: string, key: string): string => `${dir}/brain/copy-${key}.json`;
const summaryFile = (dir: string, key: string): string => `${dir}/brain/copy-${key}.summary.json`;
const outboxFile = (dir: string, key: string): string => `${dir}/brain/outbox-${key}.json`;
const lineFile = (dir: string, key: string): string => `${dir}/brain/line-${key}.json`;

const summaryOfCopy = (copy: CopyFile): CopySummary => ({ v: 1, at: copy.contactAt, memories: Object.keys(copy.entries).length });

async function removeCopy(fs: OfflineFs, dir: string, key: string): Promise<void> {
  await fs.remove(copyFile(dir, key));
  await fs.remove(summaryFile(dir, key));
}

function fieldsOf(raw: string | null): Record<string, unknown> {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The copy's date and count, or null when none is kept or it has expired. A copy written before there was a summary is read once, and gets one. */
async function copyState(fs: OfflineFs, dir: string, key: string, now: number): Promise<{ at: number; memories: number } | null> {
  let { at, memories } = fieldsOf(await fs.read(summaryFile(dir, key)));
  if (typeof at !== 'number' || typeof memories !== 'number') {
    const copy = copyOf(await fs.read(copyFile(dir, key)));
    if (!copy) return null;
    const summary = summaryOfCopy(copy);
    await fs.write(summaryFile(dir, key), JSON.stringify(summary));
    ({ at, memories } = summary);
  }
  return now - (at as number) < COPY_TTL_MS ? { at: at as number, memories: memories as number } : null;
}

/** How many changes wait in the outbox, and the first of them by name. Conflicts are not waiting, and no text of a memory leaves here. */
async function outboxState(fs: OfflineFs, dir: string, key: string): Promise<Pick<BrainStateReport, 'waiting' | 'outbox'>> {
  const { queued } = outboxOf(await fs.read(outboxFile(dir, key)));
  return {
    waiting: queued.length,
    outbox: queued.slice(0, BRAIN_REPORT_OUTBOX_MAX).map((q) => ({ name: oneLine(q.name || text(q.body.name) || 'A memory', BRAIN_REPORT_TEXT_MAX), kind: q.kind, at: q.at, ...(q.projectName ? { project: oneLine(q.projectName, BRAIN_REPORT_TEXT_MAX) } : {}) })),
  };
}

/** A session's status line: the connection, and the brain's words after it when the session has some. What a harness shows and what it reports are made here. */
export const statusLine = (base: string, words: string | null | undefined): string => (words ? `${base} · ${words}` : base);

export function createBrainOffline(deps: OfflineDeps): BrainOffline {
  const copyPath = copyFile(deps.dir, deps.key);
  const outboxPath = outboxFile(deps.dir, deps.key);
  const dropCopy = (): Promise<void> => removeCopy(deps.fs, deps.dir, deps.key);
  const base = `${sessionPath(deps.sessionId)}/brain`;
  let chain: Promise<unknown> = Promise.resolve();
  let background: Promise<void> | null = null;
  let again = false;
  let seq = 0;
  let wasDown = false;
  let reconciledAt: number | null = null;
  /** The projects this session has seen memories of: the one it works in. */
  const projects = new Set<number>();
  /** The names of those projects, for the report (#1693). */
  const projectNames = new Map<number, string>();

  const locked = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };
  const newId = (prefix: string): string => `${prefix}${deps.now().toString(36)}${(++seq).toString(36)}${deps.sessionId.slice(-4)}`;

  // ---- the files ---------------------------------------------------------------------------------

  /** The copy, or null: none yet, unreadable, or expired (and then it is removed). */
  async function loadCopy(): Promise<CopyFile | null> {
    const copy = copyOf(await deps.fs.read(copyPath));
    if (!copy) return null;
    if (deps.now() - copy.contactAt >= COPY_TTL_MS) {
      await dropCopy();
      return null;
    }
    return copy;
  }

  async function saveCopy(copy: CopyFile): Promise<void> {
    const entries = Object.values(copy.entries).sort((a, b) => a.cachedAt - b.cachedAt);
    let size = JSON.stringify(copy).length;
    for (const e of entries) {
      if (size <= COPY_MAX_BYTES || Object.keys(copy.entries).length <= 1) break;
      if (e.pending) continue;
      size -= JSON.stringify(e).length;
      delete copy.entries[e.id];
    }
    await deps.fs.write(copyPath, JSON.stringify(copy));
    await deps.fs.write(summaryFile(deps.dir, deps.key), JSON.stringify(summaryOfCopy(copy)));
  }

  const loadOutbox = async (): Promise<OutboxFile> => outboxOf(await deps.fs.read(outboxPath));
  const saveOutbox = (ob: OutboxFile): Promise<void> => deps.fs.write(outboxPath, JSON.stringify(ob));

  // ---- what a call leaves in the copy --------------------------------------------------------------

  function seen(project: { id?: unknown } | null | undefined): void {
    const { id, name } = (project ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id !== 'number') return;
    projects.add(id);
    if (text(name)) projectNames.set(id, text(name));
  }

  function upsertFull(copy: CopyFile, m: Record<string, unknown>): boolean {
    const id = text(m.id);
    if (!id) return false;
    const project = isObject(m.project) && typeof m.project.id === 'number' ? { id: m.project.id, name: text(m.project.name) } : null;
    seen(project);
    copy.entries[id] = {
      id,
      kind: m.kind === 'project' ? 'project' : 'personal',
      project,
      flagged: m.flagged === true,
      writtenBy: m.writtenBy,
      weight: typeof m.weight === 'number' ? m.weight : 0,
      type: text(m.type),
      name: text(m.name),
      description: text(m.description),
      tags: tagList(m.tags),
      cachedAt: deps.now(),
      full: {
        body: text(m.body),
        resources: list(m.resources),
        version: text(m.version),
        updatedAt: typeof m.updatedAt === 'number' ? m.updatedAt : 0,
        checkedAt: typeof m.checkedAt === 'number' ? m.checkedAt : null,
        links: list(m.links),
        supersededBy: tagList(m.supersededBy),
      },
    };
    return true;
  }

  function upsertSummary(copy: CopyFile, i: Record<string, unknown>): void {
    const id = text(i.id);
    if (!id) return;
    const old = copy.entries[id];
    const projectId = typeof i.projectId === 'number' ? i.projectId : null;
    if (projectId !== null) projects.add(projectId);
    if (old?.pending) return;
    copy.entries[id] = {
      ...old,
      id,
      kind: i.kind === 'project' ? 'project' : 'personal',
      project: projectId === null ? null : { id: projectId, name: old?.project?.name ?? '' },
      flagged: i.state === 'flagged',
      writtenBy: i.writtenBy ?? old?.writtenBy,
      weight: typeof i.weight === 'number' ? i.weight : 0,
      type: text(i.type),
      name: text(i.name),
      description: text(i.description),
      tags: tagList(i.tags),
      cachedAt: deps.now(),
    };
  }

  /**
   * What a session-start load does to the copy (#1430): every summary it holds is written (the summary only, so an opened body stays as it was). What it does not hold is dropped, because the load is the one thing that asks Podium
   * what the person may read now: a memory of the load's scope (the person's Global memories and the load's project) the load no longer holds was purged, or the person lost it, and so is one that no load ever held (a memory that
   * only a search or an open cached, from another project or past the load's 200), which nothing else rechecks. A memory a load of another project held stays until that project's own load drops it. The cost is that a body opened
   * outside the load's scope is read from Podium again after the next load, which is a bound on staleness that needs no recheck calls.
   */
  function upsertLoad(copy: CopyFile, answer: Record<string, unknown>): void {
    const items = list(answer.items).filter(isObject);
    const project = isObject(answer.project) && typeof answer.project.id === 'number' ? { id: answer.project.id, name: text(answer.project.name) } : null;
    seen(project);
    const held = new Set<string>();
    for (const i of items) {
      const id = text(i.id);
      if (!id) continue;
      held.add(id);
      const old = copy.entries[id];
      if (old?.pending) continue;
      const projectId = typeof i.projectId === 'number' ? i.projectId : null;
      copy.entries[id] = {
        ...old,
        id,
        kind: i.kind === 'project' ? 'project' : 'personal',
        project: projectId === null ? null : { id: projectId, name: projectId === project?.id ? project.name : (old?.project?.name ?? '') },
        flagged: i.state === 'flagged',
        writtenBy: i.writtenBy ?? old?.writtenBy,
        weight: typeof i.weight === 'number' ? i.weight : 0,
        type: text(i.type),
        name: text(i.name),
        description: text(i.description),
        tags: tagList(i.tags),
        cachedAt: deps.now(),
        pinned: i.pinned === true,
        loaded: true,
      };
    }
    for (const e of Object.values(copy.entries)) {
      const inScope = e.project === null || e.project.id === project?.id;
      if (!held.has(e.id) && !e.pending && (inScope || !e.loaded)) delete copy.entries[e.id];
    }
  }

  /** Drops the project memories of the projects given: the person no longer belongs to them. A memory of the person's own stays theirs. */
  function dropProjects(copy: CopyFile, ids: ReadonlySet<number>): boolean {
    let dropped = false;
    for (const e of Object.values(copy.entries)) {
      if (e.kind === 'project' && e.project && ids.has(e.project.id)) {
        delete copy.entries[e.id];
        dropped = true;
      }
    }
    return dropped;
  }

  /** What an answer from Podium does to the copy, and that it counts as contact. */
  async function observe(route: Route, out: PeerCallOutcome): Promise<void> {
    const code = out === 'unreachable' || out === 'unanswered' ? null : codeOf(out);
    if (code === 'brain-off' || code === 'no-person') {
      await dropCopy();
      return;
    }
    const copy = await loadCopy();
    let changed = false;
    if (out !== 'unreachable' && out !== 'unanswered') {
      const ok = out.status >= 200 && out.status < 300;
      if ((code === 'not-a-member' || code === 'no-project') && copy) changed = dropProjects(copy, projects) || changed;
      if (route.t === 'get' && out.status === 404 && code === 'not-found' && copy?.entries[route.id]) {
        delete copy.entries[route.id];
        changed = true;
      } else if (ok && route.t === 'get') {
        const c = copy ?? emptyCopy(deps.now());
        if (upsertFull(c, isObject(parse(out).memory) ? (parse(out).memory as Record<string, unknown>) : {})) {
          await saveCopy({ ...c, contactAt: deps.now() });
          return;
        }
      } else if (ok && route.t === 'load') {
        const answer = parse(out);
        // A session that is not in `memory` mode keeps no copy.
        if (answer.mode !== 'memory') {
          await dropCopy();
          return;
        }
        const c = copy ?? emptyCopy(deps.now());
        upsertLoad(c, answer);
        await saveCopy({ ...c, contactAt: deps.now() });
        return;
      } else if (ok && route.t === 'search') {
        const items = list(parse(out).items).filter(isObject);
        if (items.length) {
          const c = copy ?? emptyCopy(deps.now());
          for (const i of items) upsertSummary(c, i);
          await saveCopy({ ...c, contactAt: deps.now() });
          return;
        }
      } else if (ok && (route.t === 'save' || route.t === 'delete') && copy?.entries[route.id]) {
        delete copy.entries[route.id];
        changed = true;
      }
    }
    if (copy && (changed || deps.now() - copy.contactAt >= 60_000)) await saveCopy({ ...copy, contactAt: deps.now() });
  }

  // ---- what is answered from the copy ---------------------------------------------------------------

  async function noteShown(via: Shown['via'], entries: Entry[]): Promise<void> {
    const byProject = new Map<number, string[]>();
    for (const e of entries) if (e.kind === 'project' && e.project) byProject.set(e.project.id, [...(byProject.get(e.project.id) ?? []), e.id]);
    if (!byProject.size) return;
    const ob = await loadOutbox();
    for (const [projectId, ids] of byProject) ob.shown.push({ id: newId('s'), session: deps.sessionId, at: deps.now(), via, projectId, ids });
    ob.shown = ob.shown.slice(-SHOWN_MAX);
    await saveOutbox(ob);
  }

  const summaryOf = (e: Entry): Record<string, unknown> => ({
    id: e.id, kind: e.kind, projectId: e.project?.id ?? null, type: e.type, state: e.flagged ? 'flagged' : 'active', name: e.name, description: e.description, tags: e.tags, resources: [], weight: e.weight, writtenBy: e.writtenBy, supersededBy: e.full?.supersededBy ?? [],
  });

  async function fromCopy(route: Route, body: unknown): Promise<PeerCallOutcome | null> {
    const copy = await loadCopy();
    if (!copy) return null;
    const offline = { at: copy.contactAt };
    if (route.t === 'get') {
      const e = copy.entries[route.id];
      if (!e) return null;
      if (!e.full) return reply(503, { ok: false, code: 'offline', error: 'Podium cannot be reached, and the offline copy holds only a summary of this memory, not its text.' });
      await noteShown('open', [e]);
      const { full, ...rest } = e;
      return reply(200, { ok: true, offline, memory: { ...rest, ...full, project: e.project } });
    }
    if (route.t === 'load') {
      // The session-start load, from the copy: the person's Global memories and the project this session works in, when this process has seen it (a session that starts while Podium is down does not know its project).
      const found = Object.values(copy.entries)
        .filter((e) => e.project === null || projects.has(e.project.id))
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.weight - a.weight || a.name.localeCompare(b.name))
        .slice(0, LOAD_MAX);
      await noteShown('load', found);
      const project = projects.size === 1 ? Object.values(copy.entries).find((e) => e.project && projects.has(e.project.id))?.project : null;
      const items = found.map((e) => ({ ...summaryOf(e), pinned: !!e.pinned }));
      return reply(200, { ok: true, mode: 'memory', offline, project: project ?? null, projectKnown: projects.size > 0, items, total: items.length });
    }
    if (route.t === 'tags') {
      const counts = new Map<string, number>();
      for (const e of Object.values(copy.entries)) for (const t of e.tags) counts.set(t, (counts.get(t) ?? 0) + 1);
      const tags = [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
      return reply(200, { ok: true, offline, tags });
    }
    if (route.t === 'search') {
      const q = isObject(body) ? body : {};
      const words = text(q.query).toLowerCase().split(/\s+/).filter(Boolean);
      const tags = tagList(q.tags);
      const reference = text(q.reference).toLowerCase();
      const limit = typeof q.limit === 'number' && Number.isFinite(q.limit) ? Math.min(SEARCH_MAX, Math.max(1, Math.floor(q.limit))) : SEARCH_DEFAULT;
      const found = Object.values(copy.entries)
        .filter((e) => {
          const hay = haystack(e);
          return (
            words.every((w) => hay.includes(w)) &&
            (!q.kind || e.kind === q.kind) &&
            (!q.type || e.type === q.type) &&
            tags.every((t) => e.tags.includes(t)) &&
            (!reference || hay.includes(reference))
          );
        })
        .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
        .slice(0, limit);
      await noteShown('search', found);
      return reply(200, { ok: true, offline, items: found.map(summaryOf), more: false });
    }
    return null;
  }

  // ---- the outbox ------------------------------------------------------------------------------------

  /** The text a queued save puts over the copy's, so a read while offline shows what the person saved. */
  async function applyPending(id: string, fields: Record<string, unknown>): Promise<void> {
    const copy = await loadCopy();
    const e = copy?.entries[id];
    if (!copy || !e) return;
    if (typeof fields.type === 'string') e.type = fields.type;
    if (typeof fields.name === 'string') e.name = fields.name;
    if (typeof fields.description === 'string') e.description = fields.description;
    if (Array.isArray(fields.tags)) e.tags = tagList(fields.tags);
    if (typeof fields.body === 'string' && e.full) e.full.body = fields.body;
    e.pending = true;
    await saveCopy(copy);
  }

  /** A project's name as the copy has it, or ''. */
  const nameOfProject = async (id: number): Promise<string> => Object.values((await loadCopy())?.entries ?? {}).find((e) => e.project?.id === id && e.project.name)?.project?.name ?? '';

  async function enqueue(route: Route, rest: string, body: unknown, method: 'POST' | 'PUT'): Promise<PeerCallOutcome | null> {
    if (!isObject(body)) return null;
    const kind: Queued['kind'] | null = route.t === 'save' ? 'save' : route.t === 'create' ? 'create' : route.t === 'request' && ['add', 'update', 'remove', 'link'].includes(text(body.action)) ? 'request' : null;
    if (!kind || (route.t === 'save' && !text(body.version))) return null;
    const ob = await loadOutbox();
    const memoryId = route.t === 'save' ? route.id : undefined;
    const open = kind === 'save' ? ob.queued.find((q) => q.kind === 'save' && q.memoryId === memoryId && !q.claim && q.body.version === body.version) : undefined;
    if (!open && ob.queued.length >= OUTBOX_MAX) return reply(503, { ok: false, code: 'outbox-full', error: `Podium cannot be reached, and ${OUTBOX_MAX} changes already wait on this machine, so this one was not kept.` });
    if (open) open.body = { ...open.body, ...body };
    else {
      // The name for the report (#1693): the change's own, or the copy's for the memory it is about.
      const about = memoryId ?? (text(body.memoryId) || text(body.sourceMemory));
      const entry = about ? (await loadCopy())?.entries[about] : undefined;
      const name = text(body.name) || (entry?.name ?? '');
      const projectId = projects.size === 1 ? [...projects][0]! : null;
      // A request asks in the project of the memory it is about, or for a new one in the session's.
      const projectName = kind === 'request' ? (entry?.project?.name || (projectId === null ? '' : (projectNames.get(projectId) ?? (await nameOfProject(projectId))))) : '';
      ob.queued.push({ id: newId('q'), at: deps.now(), kind, session: deps.sessionId, projectId, method, rest, body, ...(memoryId ? { memoryId } : {}), ...(name ? { name } : {}), ...(projectName ? { projectName } : {}) });
    }
    if (open && text(body.name)) open.name = text(body.name);
    await saveOutbox(ob);
    if (memoryId) await applyPending(memoryId, body);
    const copy = await loadCopy();
    return reply(202, { ok: true, queued: true, ...(memoryId ? { id: memoryId } : {}), kind, waiting: ob.queued.length, offline: copy ? { at: copy.contactAt } : null });
  }

  const eligible = (q: Queued): boolean => {
    if (q.kind === 'save' || q.body.global === true || q.session === deps.sessionId) return true;
    return q.projectId !== null && projects.has(q.projectId);
  };

  /** Sends what waits, in order, one at a time, until it is all sent or Podium is not there. A refusal that will not change is kept as a conflict. */
  async function drain(): Promise<void> {
    for (;;) {
      const q = await locked(async () => {
        const ob = await loadOutbox();
        const now = deps.now();
        const next = ob.queued.find((e) => eligible(e) && (!e.claim || now - e.claim.at >= CLAIM_MS));
        if (!next) return null;
        next.claim = { by: deps.sessionId, at: now };
        await saveOutbox(ob);
        return { ...next };
      });
      if (!q) return;
      const out = await deps.call(q.method, `${base}${q.rest}`, q.body);
      const stop = await locked(async () => {
        const ob = await loadOutbox();
        const i = ob.queued.findIndex((e) => e.id === q.id);
        if (i < 0) return false;
        const entry = ob.queued[i]!;
        const final = (status: number, code: string | null, words: string): Conflict => ({ id: entry.id, at: entry.at, failedAt: deps.now(), kind: entry.kind, method: entry.method, rest: entry.rest, body: entry.body, ...(entry.memoryId ? { memoryId: entry.memoryId } : {}), ...(entry.name ? { name: entry.name } : {}), status, code, words });
        let conflict: Conflict | null = null;
        let transient = false;
        // An `unanswered` save stays queued and is sent again. That is safe: a save that was applied is sent as a compare-and-swap from the old
        // version, so the resend only gets `version-mismatch`, and a created memory sent twice is held back as `similar`. Either ends in a conflict for
        // the person to read, never in lost data.
        if (out === 'unreachable' || out === 'unanswered' || unreached(out)) {
          wasDown = true;
          transient = true;
        } else if (out.status === 429 || out.status >= 500) {
          transient = true;
        } else if (out.status >= 200 && out.status < 300) {
          if (Array.isArray(parse(out).similar)) conflict = final(out.status, 'similar', 'Podium found memories that look like this one, so it created nothing.');
        } else {
          conflict = final(out.status, codeOf(out), errorOf(out.text) ?? `Podium answered ${out.status}`);
        }
        if (transient) delete entry.claim;
        else ob.queued.splice(i, 1);
        if (conflict) ob.conflicts = [...ob.conflicts, conflict].slice(-OUTBOX_MAX);
        await saveOutbox(ob);
        // The save is settled (sent, or kept as a conflict): the copy no longer shows its text over the version it was made from, so the next read opens the memory again.
        if (!transient && entry.kind === 'save' && entry.memoryId && !ob.queued.some((e) => e.kind === 'save' && e.memoryId === entry.memoryId)) {
          const copy = await loadCopy();
          if (copy?.entries[entry.memoryId]?.pending) {
            delete copy.entries[entry.memoryId];
            await saveCopy(copy);
          }
        }
        return transient;
      });
      if (stop) return;
    }
  }

  /**
   * Hands the notes to Podium (#1406): the ids and the project of what a session was shown from the copy, never any text. Resolves with the ids of the notes to keep, or null when none was taken. A 200 takes them all
   * but the ones Podium names in `kept`, which are for a session it does not hold yet and are sent again; a 400 says the notes are not ones Podium reads and would be refused again, so they are dropped; any other
   * answer, and no answer, keeps them all for the next contact. Podium takes only the person's own sessions and projects, and lets go of the rest, so a note is never lost for a session that has not reported yet.
   */
  const sendToPodium = async (records: Shown[]): Promise<Set<string> | null> => {
    const out = await deps.call('POST', `${base}/shown`, { notes: records.map((r) => ({ id: r.id, session: r.session, at: r.at, projectId: r.projectId, ids: r.ids })) });
    if (out === 'unreachable' || out === 'unanswered' || unreached(out)) return null;
    if (out.status === 400) return new Set();
    if (out.status !== 200) return null;
    const kept = parse(out).kept;
    return new Set(Array.isArray(kept) ? kept.filter((k): k is string => typeof k === 'string') : []);
  };
  const send = deps.sendShown ? async (records: Shown[]): Promise<Set<string> | null> => ((await deps.sendShown!(records)) ? new Set<string>() : null) : sendToPodium;

  async function sendShown(): Promise<void> {
    const records = (await locked(loadOutbox)).shown;
    if (!records.length) return;
    const kept = await send(records).catch(() => null);
    if (!kept) return;
    const sent = new Set(records.filter((r) => !kept.has(r.id)).map((r) => r.id));
    await locked(async () => {
      const ob = await loadOutbox();
      ob.shown = ob.shown.filter((r) => !sent.has(r.id));
      await saveOutbox(ob);
    });
  }

  /**
   * On contact after the person could not be reached, or from time to time: whether the brain is still on in `memory` mode and the session's project still the person's, and, after an outage, the session-start load again
   * (#1430), so a memory that was purged or is no longer readable leaves the copy.
   */
  async function reconcile(): Promise<void> {
    const sweep = wasDown;
    if (!sweep && reconciledAt !== null && deps.now() - reconciledAt < RECONCILE_MS) return;
    if (!(await locked(loadCopy))) return;
    const out = await deps.call('GET', `${base}/status`);
    if (out === 'unreachable' || out === 'unanswered' || unreached(out)) return;
    const code = codeOf(out);
    const body = parse(out);
    if (code === 'brain-off' || code === 'no-person' || (out.status === 200 && typeof body.mode === 'string' && body.mode !== 'memory')) {
      await locked(dropCopy);
      reconciledAt = deps.now();
      return;
    }
    if (out.status !== 200) return;
    if (body.projectMemoryCount === null && projects.size) {
      await locked(async () => {
        const copy = await loadCopy();
        if (copy && dropProjects(copy, projects)) await saveCopy(copy);
      });
    }
    // After an outage the load is asked for again: what Podium no longer holds for this person and project (a purge, a lost membership) leaves the copy on this contact (SPEC 13.12).
    if (sweep) {
      const got = await deps.call('GET', `${base}/load`);
      if (got === 'unreachable' || got === 'unanswered' || unreached(got)) return;
      await locked(() => observe({ t: 'load' }, got));
    }
    wasDown = false;
    reconciledAt = deps.now();
  }

  // ---- telling the person ----------------------------------------------------------------------------

  const told = (id: string): Promise<void> =>
    locked(async () => {
      const ob = await loadOutbox();
      const c = ob.conflicts.find((e) => e.id === id);
      if (!c || c.told) return;
      c.told = true;
      await saveOutbox(ob);
    });

  async function tellEach(tell: TellPerson): Promise<void> {
    for (const c of (await locked(loadOutbox)).conflicts) {
      if (c.told) continue;
      try {
        if (await tell(conflictLine(c), c.id)) await told(c.id);
      } catch {
        // not shown: it stays untold and is tried at the next contact
      }
    }
  }

  function tellPending(): Promise<void> {
    const tell = deps.tell;
    if (!tell) return Promise.resolve();
    const run = (telling.get(outboxPath) ?? Promise.resolve()).then(() => tellEach(tell)).catch(() => undefined);
    telling.set(outboxPath, run);
    return run;
  }

  async function work(): Promise<void> {
    await drain();
    await tellPending();
    await sendShown();
    await reconcile();
  }

  function kick(): void {
    if (background) {
      again = true;
      return;
    }
    background = work()
      .catch(() => undefined)
      .finally(() => {
        background = null;
        if (again) {
          again = false;
          kick();
        }
      });
  }

  // ---- the call a tool makes -------------------------------------------------------------------------

  const call: OfflineCall = async (method, path, body, waitMs) => {
    const found = routeOf(method, path);
    const out = await deps.call(method, path, body, waitMs);
    if (!found) return out;
    const { route, rest } = found;
    if (isContact(out)) {
      await locked(() => observe(route, out));
      kick();
    }
    if (!isDown(out)) return out;
    wasDown = true;
    const write = route.t === 'save' || route.t === 'create' || route.t === 'request';
    if (write) {
      if (out === 'unanswered') return out;
      return (await locked(() => enqueue(route, rest, body, route.t === 'save' ? 'PUT' : 'POST'))) ?? out;
    }
    return (await locked(() => fromCopy(route, body))) ?? out;
  };

  return {
    call,
    contactAt: async () => (await locked(loadCopy))?.contactAt ?? null,
    idle: async () => {
      while (background) await background;
    },
    queued: async () => (await locked(loadOutbox)).queued,
    conflicts: async () => (await locked(loadOutbox)).conflicts,
    tellPending,
    told,
    shown: async () => (await locked(loadOutbox)).shown,
    purge: () => locked(dropCopy),
  };
}

/** What a harness gives `OfflineSessions`: where the files are and who and what they are for, read at each call so a change of the option or the name is followed. */
export interface OfflineSessionsConfig {
  fs: OfflineFs;
  /** `~/.podium`. */
  dir: string;
  now: () => number;
  /** The machine's `brain` option. Only `memory` keeps a copy. */
  mode: () => BrainMode;
  user: () => string;
  server: () => string;
  tell?: TellPerson;
}

/**
 * One `BrainOffline` for each session of a reporter, the same in every harness (SPEC 13.12). The copy is only for `memory` mode and a named person: with any other mode the copy is
 * removed (once) and a tool's call goes straight to Podium; the outbox is kept, because what a person saved is theirs.
 */
export class OfflineSessions {
  private readonly sessions = new Map<string, BrainOffline>();
  private purged = false;
  /** The last status line this process kept for the report (#1693). */
  private keptLine: string | null = null;

  constructor(private readonly cfg: OfflineSessionsConfig) {}

  /** The wrapper of `call` for a session, or null when this reporter keeps no copy now. */
  for(sessionId: string, call: OfflineCall): BrainOffline | null {
    const key = offlineKey(this.cfg.user(), this.cfg.server());
    if (!key) return null;
    if (this.cfg.mode() !== 'memory') {
      if (!this.purged) {
        this.purged = true;
        void removeCopy(this.cfg.fs, this.cfg.dir, key).catch(() => undefined);
      }
      return null;
    }
    this.purged = false;
    let o = this.sessions.get(sessionId);
    if (!o) {
      o = createBrainOffline({ fs: this.cfg.fs, dir: this.cfg.dir, key, sessionId, now: this.cfg.now, call, tell: this.cfg.tell });
      this.sessions.set(sessionId, o);
    }
    return o;
  }

  /**
   * What a report says of the brain (#1693), or undefined with the `brain` option off or when the files cannot be read (the server then keeps what it had). `shown` is what this session's status line is made
   * of, and null when the person turned the line off.
   *
   * The server keeps one line for each reporter, and its sessions can show different ones (one has asked the brain and another not yet), so no session reports its own: a line is written to a file the sessions
   * share when it **changes** in one of them, and every report carries the file's. So it moves only when a line on this machine really does, and never back and forth between heartbeats. Only a connected line is
   * kept (`●`): a report that arrives says the machine is connected. In `memory` mode a session that has not asked the brain yet has no words for it and keeps nothing.
   */
  async report(shown: { base: string; words: string | null | undefined } | null): Promise<BrainStateReport | undefined> {
    const mode = this.cfg.mode();
    if (mode === 'off') return undefined;
    const { fs, dir, now } = this.cfg;
    const own = offlineKey(this.cfg.user(), this.cfg.server());
    const key = own ?? 'reporter';
    try {
      let line: string | null = null;
      if (shown) {
        const mine = statusLine(shown.base, shown.words);
        if (mine !== this.keptLine && mine.includes(' ● ') && (mode !== 'memory' || shown.words)) {
          await fs.write(lineFile(dir, key), JSON.stringify({ v: 1, line: mine }));
          this.keptLine = mine;
        }
        const kept = fieldsOf(await fs.read(lineFile(dir, key))).line;
        line = typeof kept === 'string' ? kept.slice(0, BRAIN_REPORT_TEXT_MAX) : null;
      }
      return {
        ...(line ? { line } : {}),
        copy: own && mode === 'memory' ? await copyState(fs, dir, own, now()) : null,
        // Only memory mode drains the outbox, so in any other what is left on disk is not waiting to be sent.
        ...(own && mode === 'memory' ? await outboxState(fs, dir, own) : { waiting: 0, outbox: [] }),
      };
    } catch {
      return undefined;
    }
  }

  /** Shows what a session of this reporter could not show before. */
  async tellPending(): Promise<void> {
    for (const o of this.sessions.values()) await o.tellPending();
  }

  /** A line was shown after all. */
  async told(id: string): Promise<void> {
    // An outbox that cannot be written leaves the line untold: it is offered again, and the caller does not wait on this.
    for (const o of this.sessions.values()) await o.told(id).catch(() => undefined);
  }

  forget(sessionId: string): void {
    this.sessions.delete(sessionId);
  }
}
