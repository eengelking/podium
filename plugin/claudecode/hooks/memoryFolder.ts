// Where Claude Code keeps a project's memory files (#1409, SPEC 13.5 "What each harness can do", "Memory folder"): `<config folder>/projects/<project>/memory/`, one for a repository and its git worktrees. The config folder
// is `CLAUDE_CONFIG_DIR` when set, else `~/.claude` (the rule the reporter's machine id and settings paths use). The project's folder name is the project's root path with every character other than a letter or a digit
// made a hyphen (`/Users/me/dev/app` is `-Users-me-dev-app`), which was read from the folders Claude Code made on the machine that built this; a root whose name would pass 200 characters is not mapped here (Claude Code
// shortens such a name, in a way that was not checked), and no folder is found for it.
//
// The engine gives the mod no call for this folder, so the reporter works it out: the root of a worktree's repository is the folder holding its `.git` (`git rev-parse --git-common-dir`), and when Claude Code made a
// folder for the worktree's own path instead, that folder is the one used if it is there.
import { trimTrailingSlashes } from '../../core/machine.ts';
import type { SyncHostIO } from './syncHost.ts';

/** The longest folder name this maps; Claude Code does something else with a longer one. */
const NAME_MAX = 200;

/** Claude Code's folder name for a project root, or null when it is too long to know. */
export function projectFolderName(root: string): string | null {
  const name = root.replace(/[^A-Za-z0-9]/g, '-');
  return name === '' || name.length > NAME_MAX ? null : name;
}

/** `<config folder>/projects/<project>/memory` for a project root, or null when the config folder is not an absolute path or the root's name is too long. */
export function memoryFolderPath(configDir: string | undefined, home: string | undefined, projectRoot: string): string | null {
  const trim = (p: string | undefined) => trimTrailingSlashes((p ?? '').trim());
  const base = trim(configDir) || (trim(home) ? `${trim(home)}/.claude` : '');
  const name = projectFolderName(trimTrailingSlashes(projectRoot));
  return name !== null && /^(\/|[A-Za-z]:[\\/])/.test(base) ? `${base}/projects/${name}/memory` : null;
}

/** The root of the repository a working folder belongs to, the same for each of its git worktrees: the folder that holds `.git`. Null outside a repository, or for one that has no folder of that kind (a bare one). */
export async function repositoryRoot(io: Pick<SyncHostIO, 'run'>, cwd: string): Promise<string | null> {
  const out = await (async () => {
    try {
      return await io.run(['git', '-C', cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir']);
    } catch {
      return null;
    }
  })();
  const common = trimTrailingSlashes((out ?? '').trim());
  return common.endsWith('/.git') ? common.slice(0, -'/.git'.length) : null;
}

/**
 * The memory folder of a session: the repository's (shared by its worktrees), or the one Claude Code made for the working folder's own root when only that one is there. `projectRoot` is the session's project root
 * (its git top-level, else its working folder). The path is returned whether or not the folder exists yet, because a first sync of a project with no memory is the engine's `folder` notice, not an error here.
 */
export async function findMemoryFolder(io: Pick<SyncHostIO, 'run' | 'stat'>, o: { configDir: string | undefined; home: string | undefined; cwd: string; projectRoot: string }): Promise<string | null> {
  const repo = await repositoryRoot(io, o.cwd);
  const candidates = [...new Set([repo, o.projectRoot].filter((r): r is string => !!r).map((r) => memoryFolderPath(o.configDir, o.home, r)))].filter((p): p is string => p !== null);
  for (const path of candidates) {
    try {
      if ((await io.stat(path)).kind === 'dir') return path;
    } catch {
      // not there: the next one
    }
  }
  return candidates[0] ?? null;
}
