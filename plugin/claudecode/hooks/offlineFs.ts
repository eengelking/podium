// The files of the brain's offline copy and outbox in Claude Code (#1432, SPEC 13.12), over the host's files and processes (`HostIO`, as the machine id uses). The mod's own
// `$.fs.write` takes no mode, so the folder is made for its user only (0700) and each file is made 0600 here, and a file is written whole to a temporary name and moved into place so a
// second session never reads half of it. Where `mkdir`, `chmod` or `mv` do not exist (Windows), the folder's own protection and a plain write are what is left. OpenCode's twin is
// `opencode/offlineFs.ts`, over node:fs.
import type { OfflineFs } from '../../core/brainOffline.ts';
import type { HostIO } from '../../core/machineHost.ts';

const attempt = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await fn();
  } catch {
    return fallback;
  }
};

export function hostOfflineFs(io: HostIO, random: () => string = () => Math.random().toString(36).slice(2, 8)): OfflineFs {
  const prepared = new Set<string>();
  return {
    read: (path) => attempt(() => io.read(path), null),
    async write(path, text) {
      const dir = path.slice(0, path.lastIndexOf('/'));
      if (!prepared.has(dir)) {
        await attempt(() => io.run(['mkdir', '-p', '-m', '700', dir]), null);
        await attempt(() => io.run(['chmod', '700', dir]), null);
        prepared.add(dir);
      }
      const tmp = `${path}.${random()}.tmp`;
      await io.write(tmp, text);
      await attempt(() => io.run(['chmod', '600', tmp]), null);
      if ((await attempt(() => io.run(['mv', '-f', tmp, path]), null)) !== null) return;
      await io.write(path, text);
      await attempt(() => io.run(['chmod', '600', path]), null);
      await attempt(() => io.run(['rm', '-f', tmp]), null);
    },
    async remove(path) {
      // A host with no `rm` empties a file that is there: an empty file is no copy.
      if ((await attempt(() => io.run(['rm', '-f', path]), null)) === null && (await attempt(() => io.read(path), null))) await attempt(() => io.write(path, ''), undefined);
    },
  };
}
