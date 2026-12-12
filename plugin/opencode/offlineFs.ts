// The files of the brain's offline copy and outbox in OpenCode (#1432, SPEC 13.12), over node:fs. The folder is made for its user only (0700) and each file is written for its user
// only (0600) through a temporary file and a rename, so a reader never sees half a file. Claude Code's twin is `claudecode/hooks/offlineFs.ts`, over the host's `$.fs`.
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { OfflineFs } from '../core/brainOffline.ts';

export function nodeOfflineFs(): OfflineFs {
  return {
    read: (path) => readFile(path, 'utf8').catch(() => null),
    async write(path, text) {
      const dir = dirname(path);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      // A folder made earlier keeps its mode, so make sure of it. Best effort: some file systems have no modes.
      await chmod(dir, 0o700).catch(() => undefined);
      const tmp = `${path}.${process.pid}.tmp`;
      await writeFile(tmp, text, { mode: 0o600 });
      await rename(tmp, path);
    },
    remove: (path) => rm(path, { force: true }),
  };
}
