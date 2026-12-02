// Test support for the Claude Code reporter (#683), like peerChecks.ts: imported by the *.test.ts files only, never by register.ts.
// A reporter connects by a config file and nothing else, so a test world that reports needs one: a file in the home folder, a
// `node` that answers `--version`, and a helper that says `ready`. The world's own `http.fetch` then answers the requests the
// link sends over the helper's socket, exactly as it answered the plain ones.
import type { On } from 'claude-code'

export const TLS_HOME = '/Users/dev'
export const TLS_NODE = '/usr/local/bin/node'
export const tlsConfigPath = (user: string): string => `${TLS_HOME}/.podium/reporter-config-${user}-1767225600.pem`
export const tlsConfigText = (user: string, expires = '2099-01-01T00:00:00.000Z'): string =>
  `# podium-reporter-config v1\n# user: ${user}\n# server: https://podium.lan:4318\n# issued-at: 2026-01-01T00:00:00.000Z 1767225600\n# expires: ${expires}\n# fingerprint: AA\n-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n`

/** The text of the config file for `user` when `path` is its path, else undefined: a world's own `fs.read` asks this first. */
export const tlsRead = (path: string, user: string): string | undefined => (path === tlsConfigPath(user) ? tlsConfigText(user) : undefined);

/** What `<node> --version` prints, for a world's own `process.run`: the answer when `argv` asks for the version, else undefined. */
export const tlsRun = (argv: readonly string[]): { value: { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean } } | undefined =>
  argv[1] === '--version' ? { value: { exitCode: 0, stdout: 'v22.2.0\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } } : undefined;

/** Registers the environment, the folder listing, the existence check and the helper process for `user`'s config file. */
export function installTls(on: On, user: string): void {
  on('env.get', (_$, e) => ({ value: { HOME: TLS_HOME, PODIUM_NODE: TLS_NODE }[e.name as 'HOME' | 'PODIUM_NODE'] }));
  on('fs.list', (_$, e) => {
    if (e.path !== `${TLS_HOME}/.podium`) throw new Error('ENOENT');
    return { value: [{ name: tlsConfigPath(user).slice(e.path.length + 1), kind: 'file' as const, size: 0, mtimeMs: 0, isLink: false }] };
  });
  on('fs.exists', (_$, e) => ({ value: e.path === TLS_NODE || e.path === tlsConfigPath(user) }));
  on('process.spawn', async function* () {
    yield { stream: 'stdout' as const, text: 'ready\n' };
    await new Promise(() => {});
  });
}
