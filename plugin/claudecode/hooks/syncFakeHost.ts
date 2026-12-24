// A fake host for the sync's tests (#1409): files, folders and symbolic links in memory, and the few commands the sync runs on them (`mkdir`, `mv`, `rm`, `rmdir`, `chmod`, `stat` and `git`), behaving as the real ones do
// where the sync depends on it: `mv` onto a link replaces the link, a write through `io.write` follows a link, `mkdir` without `-p` fails when the folder is there. Tests only; nothing ships it in a way that runs.
import type { SyncHostIO } from './syncHost.ts';

/** Orders by UTF-16 code unit, as the sync does. */
const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface FakeHostOptions {
  /** Executables that are not there: running one rejects. */
  missing?: string[];
  /** The permission bits, as the host's `stat` prints them: GNU's `-c %a`, BSD's `-f %Lp`, or neither. */
  stat?: 'gnu' | 'bsd' | 'none';
  /** Answers `git`: the stdout, or null for a non-zero exit. */
  git?: (argv: string[]) => string | null;
  /** Makes a command fail: `null` is a non-zero exit, `throw` a rejection. */
  fail?: (argv: string[]) => 'null' | 'throw' | undefined;
  /** Makes a `write` through the engine's `io.write` throw. */
  failWrite?: (path: string) => boolean;
  /** Makes a `read` through the engine's `io.read` throw something other than a missing file (EIO, a permission). */
  failRead?: (path: string) => boolean;
}

export class FakeHost {
  files = new Map<string, { text: string; mode: number }>();
  dirs = new Set<string>(['/']);
  links = new Map<string, string>();
  ran: string[][] = [];
  private o: FakeHostOptions;
  constructor(o: FakeHostOptions = {}) {
    this.o = o;
  }

  /** Makes every folder on the way and a file in the last. */
  put(path: string, text: string, mode = 0o644): this {
    this.mkdirs(path.slice(0, path.lastIndexOf('/')) || '/');
    this.files.set(path, { text, mode });
    return this;
  }

  mkdirs(path: string): this {
    const parts = path.split('/').filter(Boolean);
    let at = '';
    this.dirs.add('/');
    for (const p of parts) this.dirs.add((at = `${at}/${p}`));
    return this;
  }

  link(path: string, target: string): this {
    this.mkdirs(path.slice(0, path.lastIndexOf('/')) || '/');
    this.links.set(path, target);
    return this;
  }

  text(path: string): string | null {
    return this.files.get(this.real(path))?.text ?? null;
  }

  names(dir: string): string[] {
    const prefix = dir === '/' ? '/' : `${dir}/`;
    const all = [...this.files.keys(), ...this.dirs, ...this.links.keys()];
    return [...new Set(all.filter((p) => p.startsWith(prefix) && p.length > prefix.length && !p.slice(prefix.length).includes('/')).map((p) => p.slice(prefix.length)))].sort(byCodeUnit);
  }

  /** The path with every link on the way followed. */
  real(path: string): string {
    let cur = path;
    for (let n = 0; n < 20; n++) {
      const parts = cur.split('/').filter(Boolean);
      let at = '';
      let moved = false;
      for (let i = 0; i < parts.length; i++) {
        at = `${at}/${parts[i]}`;
        const t = this.links.get(at);
        if (t !== undefined) {
          cur = `${t}${parts.slice(i + 1).map((p) => `/${p}`).join('')}`;
          moved = true;
          break;
        }
      }
      if (!moved) return cur;
    }
    return cur;
  }

  io(): SyncHostIO {
    return {
      read: async (p) => {
        if (this.o.failRead?.(p)) throw new Error('EIO');
        const f = this.files.get(this.real(p));
        if (!f) throw new Error('ENOENT');
        return f.text;
      },
      write: async (p, text) => {
        if (this.o.failWrite?.(p)) throw new Error('EIO');
        const r = this.real(p);
        if (!this.dirs.has(r.slice(0, r.lastIndexOf('/')) || '/')) throw new Error('ENOENT');
        this.files.set(r, { text, mode: this.files.get(r)?.mode ?? 0o600 });
      },
      stat: async (p) => {
        const r = this.real(p);
        const isLink = this.links.has(p);
        if (this.files.has(r)) return { kind: 'file', isLink, realPath: r };
        if (this.dirs.has(r)) return { kind: 'dir', isLink, realPath: r };
        if (isLink) return { kind: 'other', isLink };
        throw new Error('ENOENT');
      },
      list: async (p) => {
        if (!this.dirs.has(this.real(p))) throw new Error('ENOTDIR');
        return this.names(this.real(p));
      },
      run: async (argv) => {
        this.ran.push(argv);
        if (this.o.missing?.includes(argv[0]!)) throw new Error('not found');
        const f = this.o.fail?.(argv);
        if (f === 'throw') throw new Error('refused');
        if (f === 'null') return null;
        return this.command(argv);
      },
    };
  }

  private command(argv: string[]): string | null {
    const cmd = argv[0];
    const at = argv.indexOf('--');
    const args = at >= 0 ? argv.slice(at + 1) : argv.slice(1);
    const flags = at >= 0 ? argv.slice(1, at) : [];
    if (cmd === 'mkdir') {
      const path = args[0]!;
      if (flags.includes('-p')) {
        this.mkdirs(path);
        return '';
      }
      if (this.dirs.has(path) || this.files.has(path) || this.links.has(path)) return null;
      if (!this.dirs.has(path.slice(0, path.lastIndexOf('/')) || '/')) return null;
      this.dirs.add(path);
      return '';
    }
    if (cmd === 'mv') {
      const [from, to] = args as [string, string];
      const f = this.files.get(from);
      if (f) {
        this.links.delete(to);
        this.files.set(to, f);
        this.files.delete(from);
        return '';
      }
      if (!this.dirs.has(from)) return null;
      const moved = (p: string) => (p === from || p.startsWith(`${from}/`) ? `${to}${p.slice(from.length)}` : p);
      this.dirs = new Set([...this.dirs].map(moved));
      this.files = new Map([...this.files].map(([p, v]) => [moved(p), v]));
      return '';
    }
    if (cmd === 'rm') {
      const path = args[0]!;
      if (this.dirs.has(path)) return null;
      this.files.delete(path);
      this.links.delete(path);
      return '';
    }
    if (cmd === 'rmdir') {
      const path = args[0]!;
      if (!this.dirs.has(path) || this.names(path).length > 0) return null;
      this.dirs.delete(path);
      return '';
    }
    if (cmd === 'chmod') {
      const f = this.files.get(this.real(args[0]!));
      if (!f) return null;
      f.mode = Number.parseInt(argv[1]!, 8);
      return '';
    }
    if (cmd === 'stat') {
      const f = this.files.get(this.real(args[0]!));
      const flavor = this.o.stat ?? 'bsd';
      if (!f || flavor === 'none' || (flavor === 'gnu') !== (argv[1] === '-c')) return null;
      return `${f.mode.toString(8)}\n`;
    }
    if (cmd === 'test') {
      const p = this.real(args[args.length - 1]!);
      return this.files.has(p) || this.dirs.has(p) ? '' : null;
    }
    if (cmd === 'git') return this.o.git ? this.o.git(argv) : null;
    return null;
  }
}
