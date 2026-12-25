import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../serverRoot.js';
import { waitUntilReachable, type ReachOptions } from './reach.js';
import { atInDatabaseName, urlLabel } from './urlLabel.js';
import type { Storage, StorageOptions } from './types.js';
import type { ContractAdapter } from './contractAdapter.js';

export type { Storage } from './types.js';

/** Opens the storage a target names. `target` is what follows the kind: a file for a file-based kind. `options` are the store's own values (#1623), `{}` for the defaults. */
type StorageOpener = (target: string, options: StorageOptions) => Storage | Promise<Storage>;

/** Imports a kind's adapter module and returns its opener. Called only when that kind is chosen, so a server never loads another kind's driver. */
type StorageLoader = () => Promise<StorageOpener>;

/** A registered implementation. `fileBased` is true when its target is a file, so the folder holding it is a data directory. `defaultTarget` is what it opens when PODIUM_DB is not set. */
export interface StorageKind {
  fileBased: boolean;
  defaultTarget(): string;
  load: StorageLoader;
  /** What the log and the health check show for a target. It never carries a password. */
  label(target: string): string;
  /** Imports the adapter's entry for the storage tests (#1008). The contract, the upgrade cases and the differential test run over every kind that has one. */
  testing?: () => Promise<ContractAdapter>;
  /** How a target carries a password (#1624). A kind without it takes none, and PODIUM_DB_PASSWORD_FILE is refused for it. */
  password?: TargetPassword;
  /** Imports the adapter's check that its database answers (#1624). A kind without it (a file) has nothing to wait for. */
  reach?: () => Promise<(target: string, timeoutMs?: number) => Promise<void>>;
}

/** Reading and setting the password a target holds. */
interface TargetPassword {
  /** The password the target itself holds, or '' for none. */
  of(target: string): string;
  /** The target with `password` in it. */
  with(target: string, password: string): string;
}

/** The password of a target that is the part of a `scheme://` URL after the scheme. An unparseable one holds none, and the adapter refuses it as before. */
function urlPassword(scheme: string): TargetPassword {
  const parse = (target: string): URL | null => (URL.canParse(`${scheme}://${target}`) ? new URL(`${scheme}://${target}`) : null);
  return {
    of: (target) => {
      const u = parse(target);
      if (!u?.password) return '';
      try {
        return decodeURIComponent(u.password);
      } catch {
        // The engine's own words ("URI malformed") name no setting; these name it and never the password.
        throw new Error(`PODIUM_DB: the password in the ${scheme} URL is not valid percent-encoding: a % must be followed by two hex digits, so write a % in the password as %25`);
      }
    },
    with: (target, password) => {
      const u = parse(target);
      if (!u) throw new Error(`PODIUM_DB: the ${scheme} URL cannot be read`);
      // Encoded first, so a `%` in the password is not read back as an escape; the drivers decode it.
      u.password = encodeURIComponent(password);
      return u.toString().slice(`${scheme}://`.length);
    },
  };
}

/** The kind PODIUM_DB means when it names none: a plain path or `:memory:`, or nothing at all. */
export const DEFAULT_STORAGE_KIND = 'sqlite';

/** The label of a value that is a mistyped database URL and not a file (#1450). */
const MISTYPED_LABEL = `${DEFAULT_STORAGE_KIND}://<unparseable>`;

const REPO_ROOT = repoRoot(import.meta.url);

/** The one place that knows which implementations exist: a new database is a registration here. */
const registry = new Map<string, StorageKind>([
  [DEFAULT_STORAGE_KIND, { fileBased: true, defaultTarget: () => path.join(REPO_ROOT, 'data', 'podium.sqlite'), label: (target) => target,
    load: async () => { const { openSqliteStorage } = await import('./sqlite/index.js'); return (target, options) => openSqliteStorage(target, Date.now(), options); },
    testing: async () => (await import('./sqlite/contractAdapter.js')).sqliteContractAdapter() }],
  ['postgres', {
    fileBased: false,
    defaultTarget: () => { throw new Error('postgres has no default target'); },
    load: async () => { const { openPostgresStorage } = await import('./postgres/index.js'); return (target, options) => openPostgresStorage(target, Date.now(), undefined, undefined, options); },
    testing: async () => (await import('./postgres/contractAdapter.js')).postgresContractAdapter(),
    label: (target) => urlLabel(`postgres://${target}`),
    password: urlPassword('postgres'),
    reach: async () => (await import('./postgres/reach.js')).reachPostgres,
  }],
  ['mariadb', {
    fileBased: false,
    defaultTarget: () => { throw new Error('mariadb has no default target'); },
    load: async () => { const { openMariaDbStorage } = await import('./mariadb/index.js'); return (target, options) => openMariaDbStorage(target, Date.now(), undefined, undefined, options); },
    testing: async () => (await import('./mariadb/contractAdapter.js')).mariadbContractAdapter(),
    label: (target) => urlLabel(`mariadb://${target}`),
    password: urlPassword('mariadb'),
    reach: async () => (await import('./mariadb/reach.js')).reachMariaDb,
  }],
]);

/** Other schemes that mean a registered kind. */
const ALIASES = new Map([['postgresql', 'postgres']]);

/**
 * True for a value that is not a `kind://` URL and is not meant as a file either: a database URL with its scheme mistyped (one slash,
 * a capital letter) or left out (#1450). It would be opened as a SQLite file of that name, and a label that is a path would print the
 * password. Only a value that starts with a database server's scheme and a `:`, or has a `:` and then an `@` before any `/`, is one:
 * `./` before a file's name says it is a file.
 */
function isMistypedUrl(value: string): boolean {
  const scheme = /^([a-z]+):/i.exec(value)?.[1]?.toLowerCase();
  const named = scheme === undefined ? undefined : registry.get(ALIASES.get(scheme) ?? scheme);
  // A `:` before the first `/`, with an `@` anywhere after it. Found by position, so a long value costs one pass.
  const colon = value.indexOf(':');
  const slash = value.indexOf('/');
  return Boolean(named?.password) || (colon !== -1 && (slash === -1 || colon < slash) && value.includes('@', colon + 1));
}

/** Adds a kind to the registry and returns a function that removes it again. For tests: the server registers its own kinds above. A kind with no `defaultTarget` cannot be the default. */
export function registerStorageKind(kind: string, entry: Omit<StorageKind, 'defaultTarget' | 'label'> & Partial<Pick<StorageKind, 'defaultTarget' | 'label'>>): () => void {
  registry.set(kind, { defaultTarget: () => { throw new Error(`${kind} has no default target`); }, label: (target) => target, ...entry });
  return () => { registry.delete(kind); };
}

/** The names of the registered kinds that have an entry for the storage tests, in registration order. Tests only. */
export const testedStorageKinds = (): string[] => [...registry].filter(([, k]) => k.testing).map(([name]) => name);

/** The storage tests' entry for a registered kind (#1008). Tests only. */
export async function contractAdapterFor(kind: string): Promise<ContractAdapter> {
  const entry = registry.get(kind);
  if (!entry?.testing) throw new Error(`storage kind "${kind}" has no entry for the storage tests`);
  return entry.testing();
}

/** The default kind's default target: what the server opens when PODIUM_DB is unset or empty. */
export const defaultDbFile = (): string => registry.get(DEFAULT_STORAGE_KIND)!.defaultTarget();

/**
 * What PODIUM_DB names: the kind of storage and its target. A plain path or `:memory:` is a SQLite file; `kind://target`
 * picks another registered kind, and an unregistered one throws. `target` is also what the rest of the server derives
 * its label in the log and the health check, so `sqlite://x` and `x` agree.
 */
export function storageSpec(env: NodeJS.ProcessEnv = process.env): { kind: string; target: string; label: string } {
  const value = env.PODIUM_DB || defaultDbFile();
  const m = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/.exec(value);
  const named = m ? m[1]! : DEFAULT_STORAGE_KIND;
  const kind = ALIASES.get(named) ?? named;
  if (!registry.has(kind)) throw new Error(`PODIUM_DB: unknown storage kind "${named}" (known: ${[...registry.keys()].join(', ')})`);
  const target = m ? m[2]! : value;
  return { kind, target, label: !m && isMistypedUrl(value) ? MISTYPED_LABEL : registry.get(kind)!.label(target) };
}

/**
 * The folder for what the server keeps of its own: the TLS CA. PODIUM_DATA_DIR when set;
 * otherwise the folder of a file target, as before. A database that is not a file has no such folder, so it must be named.
 */
export function dataDir(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PODIUM_DATA_DIR) return env.PODIUM_DATA_DIR;
  const { kind, target } = storageSpec(env);
  if (!registry.get(kind)!.fileBased) throw new Error(`PODIUM_DATA_DIR is required when PODIUM_DB is ${kind}://...`);
  return path.dirname(target);
}

/**
 * What the server opens: PODIUM_DB's kind, target and label, with the password from PODIUM_DB_PASSWORD_FILE put into the target when that
 * is set (#1624, SPEC 7.2). `target` may then hold a password: it is passed to the adapter and nowhere else, and `secrets` lists every
 * password it holds so a message can be cleared of them. `label` never holds one.
 */
export interface StorageTarget {
  kind: string;
  target: string;
  label: string;
  secrets: string[];
}

/** The name of the setting that points to the file holding the database password. */
const PASSWORD_FILE_SETTING ='PODIUM_DB_PASSWORD_FILE';

/**
 * The password in `file`: its whole content with one trailing newline dropped and nothing else trimmed. A file that cannot be read, or that
 * is empty, throws a message that names the file and never holds its content.
 */
export function readPasswordFile(file: string): string {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(`${PASSWORD_FILE_SETTING}: the file ${file} cannot be read (${code ?? (err as Error).message})`);
  }
  const password = text.endsWith('\n') ? text.slice(0, -1) : text;
  if (!password) throw new Error(`${PASSWORD_FILE_SETTING}: the file ${file} is empty; it must hold the database password`);
  return password;
}

/**
 * Reads PODIUM_DB and PODIUM_DB_PASSWORD_FILE once, at start. Without the file setting the target is PODIUM_DB's, as before. With it,
 * the password is read from the file and put into the target; a PODIUM_DB that holds a password too, or that names a kind that takes
 * none (a SQLite file), throws, so the server stops before it opens anything. So does a database URL with an `@` in its database name
 * (#1450), which would send the password to the database as a name and print it in the database's error, and a database URL with its
 * scheme mistyped or left out, which would be opened as a SQLite file of that name.
 */
export function storageTarget(env: NodeJS.ProcessEnv = process.env, read: (file: string) => string = readPasswordFile): StorageTarget {
  const spec = storageSpec(env);
  const entry = registry.get(spec.kind)!;
  if (spec.label === MISTYPED_LABEL) {
    throw new Error('PODIUM_DB: this looks like a database URL with its scheme mistyped or left out, so it was not opened as a SQLite file. A database URL starts with postgres://, postgresql:// or mariadb://, in lower case with two slashes. For a SQLite file with such a name, write ./ before it.');
  }
  if (entry.password && atInDatabaseName(`${spec.kind}://${spec.target}`)) {
    throw new Error(`PODIUM_DB: the ${spec.kind} URL has an @ in its database name, which is what a mistyped URL does. Check that ${spec.kind}: is followed by two slashes, not three, and write a / in the password as %2F.`);
  }
  const inUrl = entry.password?.of(spec.target) ?? '';
  const file = env.PODIUM_DB_PASSWORD_FILE;
  if (!file) return { ...spec, secrets: inUrl ? [inUrl] : [] };
  if (!entry.password) {
    throw new Error(`${PASSWORD_FILE_SETTING} is set, and PODIUM_DB names a ${spec.kind === DEFAULT_STORAGE_KIND ? 'SQLite file' : `${spec.kind} database`} (${spec.label}), which takes no password. Unset ${PASSWORD_FILE_SETTING}.`);
  }
  if (inUrl) {
    throw new Error(`PODIUM_DB holds a password and ${PASSWORD_FILE_SETTING} is set too. Give the password one way: take it out of the PODIUM_DB URL, or unset ${PASSWORD_FILE_SETTING}.`);
  }
  const password = read(file);
  return { ...spec, target: entry.password.with(spec.target, password), secrets: [password] };
}

/** Opens what `storageTarget` returned. `options` reach the adapter as they are; the server passes only what the test timings set (#1623), so a real server opens with the defaults. */
export function openStorageTarget(t: StorageTarget, options: StorageOptions = {}): Promise<Storage> {
  return registry.get(t.kind)!.load().then((open) => open(t.target, options));
}

/** PODIUM_DB is a SQLite file by default; `kind://target` picks another registered implementation. An unknown kind, or a password file that is refused or unreadable, throws at once, not as a rejection. */
export function openStorage(env: NodeJS.ProcessEnv = process.env, options: StorageOptions = {}): Promise<Storage> {
  return openStorageTarget(storageTarget(env), options); // throws now, before a loader runs or anything reads the path
}

/**
 * The check before start (#1624, SPEC 7.2): resolves once the database answers, waiting while it cannot be reached yet, and throws a
 * `DatabaseUnreachable` when it gives up or when waiting cannot help. A kind with no server to reach (a file) resolves at once.
 */
export async function reachStorage(t: StorageTarget, opts: ReachOptions = {}): Promise<void> {
  const reach = registry.get(t.kind)?.reach;
  if (!reach) return;
  const probe = await reach();
  await waitUntilReachable(() => probe(t.target, opts.tryMs), t.label, t.secrets, opts);
}

/** True when the kind has a server the start-up check waits for. */
export const kindReaches = (kind: string): boolean => Boolean(registry.get(kind)?.reach);
