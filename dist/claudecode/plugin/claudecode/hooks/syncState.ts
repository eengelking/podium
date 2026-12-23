// The reporter's state of its memory-folder mirrors in Claude Code (#1409, SPEC 13.5 "What is mirrored"): one JSON file in the reporter's own data folder (`~/.podium/brain/`, readable by its user only, never in Claude
// Code's memory folder) holding each folder's id, path, entries and released files, and a lock per folder that two sessions on one machine take. A write re-reads the file, applies the change and replaces the file whole
// (a temporary file moved into place), under a short lock of its own, so a write of another session is merged and never overwritten, and a failed write leaves the old file.
//
// A lock is a folder made with `mkdir`, which is atomic on the machines Claude Code runs on, with a `holder` file inside (who and when). A lock older than its limit, or one whose holder was never written, is taken
// over: the dead lock is moved aside and a new one made. Two sessions that find the same lock stale at the same instant can both take it over; the limits are long enough (minutes) that this needs a session that held
// a lock for that long and then continued. Where `mkdir` does not exist (Windows, not checked) no lock can be taken, so `lock` answers null and no sync runs.
import type { SyncHostIO } from './syncHost.ts';
import { applySyncPatch, type SyncFolderState, type SyncStateStore } from '../../core/brainSyncEngineTypes.ts';

export interface SyncStateOptions {
  io: SyncHostIO;
  /** The reporter's data folder for the brain: `<~/.podium>/brain`. Made for its user only (0700) when it is not there. */
  dir: string;
  /** Names the files, so the files of two harnesses never meet. */
  harness: string;
  now: () => number;
  /** A number in [0, 1), for ids and temporary names. */
  random: () => number;
  /** Waits that long (a lock held by another session for a moment). */
  sleep: (ms: number) => Promise<void>;
  /** A folder's lock older than this is taken over. Default 5 minutes. */
  lockStaleMs?: number;
  /** The short lock around a write of the state file. Default 30 seconds. */
  writeStaleMs?: number;
}

const FOLDER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const attempt = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await fn();
  } catch {
    return fallback;
  }
};

/** What the state file holds. */
interface StateFile {
  version: 1;
  folders: Record<string, SyncFolderState>;
}

const token = (random: () => number): string => Array.from({ length: 4 }, () => Math.floor(random() * 0x100000000).toString(36)).join('');

/** A folder id for the server (1 to 64 characters of `A-Za-z0-9._:-`): made once when a folder is mapped. */
export function newFolderId(random: () => number): string {
  let hex = '';
  for (let i = 0; i < 24; i++) hex += Math.floor(random() * 16).toString(16);
  return `f-${hex}`;
}

export type HostSyncState = SyncStateStore & {
  /** The id of the folder at this path: the one the state file has for it, else a new one, kept. A moved folder is a new id until the person re-links it in the console. */
  folderIdFor(path: string): Promise<string>;
  /** The folders in the state file other than this one, with their paths: the engine says which are gone, so that the console can offer to re-link them (#1411). */
  others(exceptId: string): Promise<{ folderId: string; path: string }[]>;
};

export function hostSyncState(o: SyncStateOptions): HostSyncState {
  const { io, dir } = o;
  const file = `${dir}/sync-${o.harness}.json`;
  const writeLock = `${dir}/sync-${o.harness}-state.lock`;
  let prepared = false;
  const run = (argv: string[]) => attempt(() => io.run(argv), undefined);

  async function prepare(): Promise<void> {
    if (prepared) return;
    await run(['mkdir', '-p', '-m', '700', '--', dir]);
    await run(['chmod', '700', '--', dir]);
    prepared = true;
  }

  /** Takes a lock folder. Returns how to let go of it, or null when another holds it (or no lock can be made here). */
  async function take(path: string, staleMs: number): Promise<(() => Promise<void>) | null> {
    await prepare();
    const mine = token(o.random);
    const made = async (): Promise<boolean | undefined> => {
      const out = await run(['mkdir', '-m', '700', '--', path]);
      if (out === undefined || out === null) return out === null ? false : undefined;
      await attempt(() => io.write(`${path}/holder`, JSON.stringify({ holder: mine, at: o.now() })), undefined);
      return true;
    };
    let got = await made();
    if (got === undefined) return null;
    if (!got) {
      const read = async () => {
        const text = await attempt(() => io.read(`${path}/holder`), null);
        try {
          const v = JSON.parse(text ?? '') as { at?: unknown };
          return typeof v.at === 'number' ? v.at : null;
        } catch {
          return null;
        }
      };
      let at = await read();
      // A lock folder made a moment ago has no holder file yet: wait once before calling it dead.
      if (at === null) {
        await o.sleep(150);
        at = await read();
      }
      if (at !== null && o.now() - at <= staleMs) return null;
      const aside = `${path}.stale-${mine}`;
      if ((await run(['mv', '--', path, aside])) !== null) {
        await run(['rm', '-f', '--', `${aside}/holder`]);
        await run(['rmdir', '--', aside]);
      }
      got = await made();
      if (!got) return null;
    }
    return async () => {
      const text = await attempt(() => io.read(`${path}/holder`), null);
      if (text === null || !text.includes(mine)) return;
      await run(['rm', '-f', '--', `${path}/holder`]);
      await run(['rmdir', '--', path]);
    };
  }

  /** Runs `fn` under the short lock of the state file. Waits for a lock another session holds for a moment; goes on without it when it cannot be had (the file is still re-read and replaced whole). */
  async function writing<T>(fn: () => Promise<T>): Promise<T> {
    let release: (() => Promise<void>) | null = null;
    for (let i = 0; i < 40 && !release; i++) {
      release = await take(writeLock, o.writeStaleMs ?? 30_000);
      if (!release) await o.sleep(50);
    }
    try {
      return await fn();
    } finally {
      await release?.();
    }
  }

  /**
   * The file's text, or null when the file is not there (the first run). `$.fs.read` rejects for a missing file as it does for a file it cannot read (EIO, a permission), so a rejection is told apart by looking: the file is missing
   * only when its folder lists without it, or the folder itself is not there. Anything else throws, so a failed read never looks like a first run and a write never replaces the file with one that holds only the current folder.
   */
  async function readFile(): Promise<string | null> {
    try {
      return await io.read(file);
    } catch (err) {
      const names = await attempt(() => io.list(dir), null);
      if (names ? !names.includes(file.slice(file.lastIndexOf('/') + 1)) : (await attempt(() => io.run(['test', '-e', dir]), undefined)) === null) return null;
      throw new Error(`the state file could not be read (${err instanceof Error ? err.message : 'unknown'})`);
    }
  }

  /** The file as it is, with nothing in it when it is not there. A file that is not ours to read is moved aside, so a write never builds on it and never loses it. */
  async function load(): Promise<StateFile> {
    const text = await readFile();
    if (text === null || text.trim() === '') return { version: 1, folders: {} };
    try {
      const v = JSON.parse(text) as StateFile;
      if (v && v.version === 1 && v.folders && typeof v.folders === 'object' && !Array.isArray(v.folders)) return v;
    } catch {
      // falls through: not JSON
    }
    await run(['mv', '-f', '--', file, `${file}.unreadable-${o.now()}`]);
    return { version: 1, folders: {} };
  }

  async function save(state: StateFile): Promise<void> {
    await prepare();
    const tmp = `${file}.${token(o.random)}.tmp`;
    try {
      await io.write(tmp, `${JSON.stringify(state, null, 1)}\n`);
      await run(['chmod', '600', '--', tmp]);
      if ((await io.run(['mv', '-f', '--', tmp, file])) === null) throw new Error('the state file could not be moved into place');
    } catch (err) {
      await run(['rm', '-f', '--', tmp]);
      throw err;
    }
  }

  const checked = (id: string): string => {
    if (!FOLDER_ID.test(id)) throw new Error('not a folder id');
    return id;
  };

  return {
    async read(folderId) {
      return (await load()).folders[checked(folderId)] ?? null;
    },
    async update(folderId, change) {
      const id = checked(folderId);
      await writing(async () => {
        const state = await load();
        state.folders[id] = change(state.folders[id] ?? null);
        await save(state);
      });
    },
    async adopt(folderId, from) {
      const id = checked(folderId);
      const old = checked(from);
      return writing(async () => {
        const state = await load();
        const was = state.folders[old];
        if (!was || old === id) return false;
        // The entries, the released files and the last change are the old folder's; the path is where this folder is.
        state.folders[id] = { ...was, folderId: id, path: state.folders[id]?.path ?? was.path };
        delete state.folders[old];
        await save(state);
        return true;
      });
    },
    async others(exceptId) {
      return Object.values((await load()).folders).filter((f) => f.folderId !== exceptId).map((f) => ({ folderId: f.folderId, path: f.path }));
    },
    lock(folderId) {
      return take(`${dir}/sync-${o.harness}-${checked(folderId).replace(/:/g, '_')}.lock`, o.lockStaleMs ?? 300_000);
    },
    async folderIdFor(path) {
      return writing(async () => {
        const state = await load();
        const known = Object.values(state.folders).find((f) => f.path === path);
        if (known) return known.folderId;
        let id = newFolderId(o.random);
        while (state.folders[id]) id = newFolderId(o.random);
        state.folders[id] = applySyncPatch(null, { upsert: [], remove: [], release: [], lastChange: null }, { folderId: id, path, includeGlobal: false });
        await save(state);
        return id;
      });
    },
  };
}
