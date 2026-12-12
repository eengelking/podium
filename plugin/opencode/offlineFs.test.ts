// The OpenCode files of the brain's offline copy (#1432): readable by the user only.
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { nodeOfflineFs } from './offlineFs.ts';

let root = '';
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = '';
});

describe('the offline files', () => {
  it('make a folder and a file only their user can open, and read and remove them', async () => {
    root = await mkdtemp(join(tmpdir(), 'podium-offline-'));
    const fs = nodeOfflineFs();
    const file = join(root, 'brain', 'copy-maya.json');
    expect(await fs.read(file)).toBeNull();
    await fs.write(file, '{"a":1}');
    await fs.write(file, '{"a":2}');
    expect(await readFile(file, 'utf8')).toBe('{"a":2}');
    expect(await fs.read(file)).toBe('{"a":2}');
    if (process.platform !== 'win32') {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(join(root, 'brain'))).mode & 0o777).toBe(0o700);
    }
    expect(await readdir(join(root, 'brain'))).toEqual(['copy-maya.json']);
    await fs.remove(file);
    await fs.remove(file);
    expect(await fs.read(file)).toBeNull();
  });
});
