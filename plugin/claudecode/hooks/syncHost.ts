// The files a brain sync touches in Claude Code (#1409, SPEC 13.5 "What each harness can do", "Files"), over the host's files and processes. The mod's `$.fs.write` writes in place, is not atomic and follows a symbolic
// link, and has no mode, so a file is replaced by writing a temporary file in the same folder and moving it over the target with `mv`; a file is removed with `rm`, because the spike found no delete in `$.fs`. Every path
// goes to a process as its own argument, after `--`, never through a shell string, and only an absolute one. OpenCode has its own, over node:fs, if it ever syncs (the harness never imports another's).
import type { HostIO } from '../../core/machineHost.ts';
import type { SyncFs, SyncStat } from '../../core/brainSyncEngineTypes.ts';

/** What the sync reads from the host: `HostIO`'s files and processes, and what `$.fs` says of a path and of a folder. */
export interface SyncHostIO extends HostIO {
  /** `$.fs.stat(path, { resolve: true })`: what the path leads to, whether it is itself a link and where it really is. Rejects when the path is not there. */
  stat(path: string): Promise<{ kind: 'file' | 'dir' | 'other'; isLink: boolean; realPath?: string }>;
  /** The names in a folder (`$.fs.list`). Rejects when it cannot be read. */
  list(path: string): Promise<string[]>;
}

/** The part of the engine's `$` the sync uses, so `syncHostIO` is checked against the engine's types where it is wired and against a fake in tests. */
export interface SyncEngineSubset {
  fs: {
    read(path: string): Promise<unknown>;
    write(path: string, data: string): Promise<unknown>;
    stat(path: string, options: { resolve: true }): Promise<{ kind: 'file' | 'dir' | 'other'; isLink: boolean; realPath?: string }>;
    list(path: string): Promise<readonly { name: string }[]>;
  };
  process: { run(argv: string[], options: { timeoutMs: number }): Promise<{ exitCode: number; stdout: string }> };
}

/** The host's access for a sync, from the engine's `$`. A missing executable rejects, a non-zero exit is null (the way `HostIO.run` says). */
export function syncHostIO($: SyncEngineSubset): SyncHostIO {
  return {
    read: async (p) => (await $.fs.read(p)) as string,
    write: async (p, text) => void (await $.fs.write(p, text)),
    run: async (argv) => {
      const res = await $.process.run(argv, { timeoutMs: 5000 });
      return res.exitCode === 0 ? res.stdout : null;
    },
    stat: (p) => $.fs.stat(p, { resolve: true }),
    list: async (p) => (await $.fs.list(p)).map((e) => e.name),
  };
}

const attempt = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await fn();
  } catch {
    return fallback;
  }
};

const ABSOLUTE = /^(\/|[A-Za-z]:[\\/])/;

/** A path as a process argument: only an absolute one, so a name that starts with `-` can never be read as an option. */
function arg(path: string): string {
  if (!ABSOLUTE.test(path)) throw new Error('a sync path must be absolute');
  return path;
}

const dirOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf('/'), 0)) || '/';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The permission bits of a file (`644`), by the `stat` of the host: GNU's `-c %a` first (BSD's `stat` has no `-c` and exits non-zero), then BSD's `-f %Lp`. Null when neither says. */
async function modeOf(io: SyncHostIO, path: string): Promise<number | null> {
  for (const argv of [['stat', '-c', '%a', '--', path], ['stat', '-f', '%Lp', '--', path]]) {
    const out = await attempt(() => io.run(argv), null);
    const bits = out?.trim() ?? '';
    if (/^[0-7]{3,4}$/.test(bits)) return Number.parseInt(bits, 8);
  }
  return null;
}

/**
 * The files of a sync over the host. `random` makes the name of a temporary file. A write that cannot be moved into place leaves the old file as it was (no fallback to an in-place write, which would follow a link).
 * A removed resource file takes its folder with it when that is left empty.
 */
export function hostSyncFs(io: SyncHostIO, random: () => string = () => Math.random().toString(36).slice(2, 10)): SyncFs {
  return {
    async stat(path): Promise<SyncStat> {
      const st = await attempt(() => io.stat(path), null);
      if (!st) return { kind: 'none', isLink: false, realPath: null, mode: null };
      const kind = st.kind === 'dir' ? 'dir' : 'file';
      return { kind, isLink: st.isLink, realPath: st.realPath ?? null, mode: kind === 'file' ? await modeOf(io, arg(path)) : null };
    },
    list: (dir) => attempt(() => io.list(dir), null),
    read: (path) => attempt(async () => (await io.read(path)) ?? null, null),
    async writeReplace(path, text, mode) {
      const target = arg(path);
      const dir = dirOf(target);
      if ((await attempt(() => io.stat(dir), null))?.kind !== 'dir') await io.run(['mkdir', '-p', '-m', '700', '--', dir]);
      if ((await attempt(() => io.stat(target), null))?.kind === 'dir') throw new Error('a folder is in the way');
      const tmp = `${dir}/.${nameOf(target)}.${random()}.sync-tmp`;
      try {
        await io.write(tmp, text);
        if (mode !== null) await io.run(['chmod', mode.toString(8), '--', tmp]);
        if ((await io.run(['mv', '-f', '--', tmp, target])) === null) throw new Error('the file could not be moved into place');
      } catch (err) {
        await attempt(() => io.run(['rm', '-f', '--', tmp]), null);
        throw err;
      }
    },
    async remove(path) {
      const target = arg(path);
      if ((await io.run(['rm', '-f', '--', target])) === null) throw new Error('the file could not be removed');
      const dir = dirOf(target);
      if (nameOf(dir).endsWith('.resources')) await attempt(() => io.run(['rmdir', '--', dir]), null);
    },
  };
}
