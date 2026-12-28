// What the OpenCode reporter tells the person (#969): the transport's notices as console lines said once, the text of `/podium`, and the
// toast the TUI part shows when the connection changes. Pure; index.ts and tui.ts only carry the text to where it is shown.
import { connectionLine } from '../core/podiumCommand.ts';
import { podiumSays, SERVER_FLAG_OFF } from '../core/messagingStatus.ts';
import { ADMIN_NOTICE_TOAST_MS } from '../core/adminNotice.ts';
import { joinToasts, TOAST_RANK } from '../core/toastBatch.ts';
import type { NoticeEvent } from './bridge.ts';
import type { ConfigUi } from './configWindow.ts';
import type { Summary } from './reporter.ts';
import { versionsLine } from '../core/versionLabel.ts';

/** A logger that says each distinct line once. It remembers at most `max` lines, so a long run cannot make it grow without end. */
export function dedupe(sink: (line: string) => void, max = 100): (line: string) => void {
  const said = new Set<string>();
  return (line) => {
    if (said.has(line)) return;
    said.add(line);
    if (said.size > max) said.delete(said.values().next().value as string);
    sink(line);
  };
}

export interface PodiumFacts {
  /** The address reports go to (the reporter config file's, when there is one). */
  serverUrl: string;
  home: string;
  /** What the secure connection says, or null when there is no reporter config file. */
  tls: string | null;
  version: string;
  /** The commit of a dev build, or null/absent for a release (#987). */
  build?: string | null;
  /** The day of the nightly this reporter is (#1394), or null/absent. */
  nightly?: string | null;
  /** How the reporter signs in: the reporter config file (#987, #683). */
  signIn: { configPath: string | null };
  /** Whether the person is signed in as someone: a reporter config file. Messaging needs it. */
  signedIn: boolean;
  /** The context that chose the reporter config file, or null. */
  context: string | null;
}

const connection = (online: boolean | null): string => (online === null ? 'not tried yet' : online ? 'online' : 'offline, retrying');

/** Why messaging is off, in the order the reporter can know it, in plain words; null when it is on. */
export function messagingOffReason(m: Summary['messaging'], signedIn: boolean): string | null {
  if (!m.option) return 'PODIUM_PEERS is off on this machine: turn it on in the environment or ~/.podium/config.env';
  if (!m.canPrompt) return 'this OpenCode cannot submit a prompt, so no message could enter a session';
  if (!signedIn) return "there is no reporter config file: messaging is only between one person's own reporters, so put the person's reporter config in ~/.podium/";
  if (!m.reported) return 'no session has reported yet: send it a prompt';
  if (!m.serverSays) return SERVER_FLAG_OFF;
  return null;
}

/** The `Messaging:` line of `/podium`: the verdict, then each fact behind it. */
export function messagingLine(m: Summary['messaging'], signedIn: boolean): string {
  const why = messagingOffReason(m, signedIn);
  const says = podiumSays(m.reported, m.serverSays);
  return `Messaging: ${why === null ? 'on' : `off, because ${why}`}. PODIUM_PEERS: ${m.option ? 'on' : 'off'}; Podium says: ${says}`;
}

/** The `/podium` answer: the same facts the Claude Code `/podium` gives that OpenCode has. */
export function podiumText(s: Summary, f: PodiumFacts): string {
  return [
    f.serverUrl ? `Podium fleet console: ${withoutTrailingSlashes(f.serverUrl)}/#/` : 'Podium fleet console: no server address, because there is no reporter config file',
    f.tls ? `TLS: ${f.tls}` : '',
    f.context ? `Context: ${f.context}${f.serverUrl ? ` (${withoutTrailingSlashes(f.serverUrl)})` : ''}. Switch it for the next session with /podium context use <name>.` : '',
    `Home folder: ${f.home}`,
    `Connection: ${connection(s.online)}${s.liveSessions === null ? '' : ` (${s.liveSessions} live sessions)`}`,
    versionsLine(f, { version: s.serverVersion, build: s.serverBuild, nightly: s.serverNightly }),
    ...s.notices,
    connectionLine(f.signIn),
    messagingLine(s.messaging, f.signedIn),
    `Reports sent: ${s.sent}, failed: ${s.failed}, rejected: ${s.rejected}; events queued: ${s.queued}${s.dropped ? `, dropped: ${s.dropped}` : ''}`,
    `Last error: ${s.lastError ?? 'none'}`,
    `Sessions: ${s.sessions}`,
    'Name this session: /podium name <text>. Contexts (which Podium server): /podium context',
  ]
    .filter(Boolean)
    .join('\n');
}

/** The address without the slashes at its end. A loop, because a regular expression for this backtracks badly on a long run of slashes. */
function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === '/') end--;
  return url.slice(0, end);
}

/** The count of live sessions changes all the time and is no news. Drops the digits before the first ` live`; a loop for the same reason as above. */
function withoutCount(text: string): string {
  for (let at = text.indexOf(' live'); at !== -1; at = text.indexOf(' live', at + 1)) {
    let start = at;
    while (start > 0 && text.charCodeAt(start - 1) >= 48 && text.charCodeAt(start - 1) <= 57) start--;
    if (start < at) return text.slice(0, start) + text.slice(at + 1);
  }
  return text;
}

/** The status text to show now, or null when it is not news: no status yet, still connecting, or the same apart from the live count. */
export function statusChange(prev: string | null, next: string | null): string | null {
  if (!next || next.endsWith('connecting')) return null;
  return prev !== null && withoutCount(prev) === withoutCount(next) ? null : next;
}

/** A toast for a status text: a warning for any state marked `○`, information otherwise. */
export function noticeOf(text: string): { title: string; message: string; variant: 'info' | 'warning' } {
  return { title: 'Podium', message: text, variant: text.includes('○') ? 'warning' : 'info' };
}

export type Notice = ReturnType<typeof noticeOf>;

/** What the reporter says with a line for the person (`ReporterDeps.notify`). */
export interface NotifyOptions extends Pick<NoticeEvent, 'id' | 'admin' | 'severity' | 'replaces' | 'requests' | 'closed'> {
  durationMs?: number;
}

/** The toast the TUI part is handed for a line the reporter tells the person: information, carrying each option that was given. */
export function toastOf(line: string, o: NotifyOptions = {}): Notice & Omit<NoticeEvent, 'title' | 'message' | 'variant'> {
  const { durationMs, ...rest } = o;
  return { title: 'Podium', message: line, variant: 'info', ...(durationMs ? { duration: durationMs } : {}), ...rest };
}

/** Turns the reporter's status into toasts: one per change worth showing. */
export class StatusWatcher {
  private last: string | null = null;
  poll(text: string | null): Notice | null {
    const next = statusChange(this.last, text);
    if (next === null) return null;
    this.last = next;
    return noticeOf(next);
  }
}

/** Shows a notice in the TUI part when one is attached. With none, or when the send fails, the fallback gets the text instead; a notice with no words (that a request closed) gets none. */
export async function deliver(n: Notice, emit: ((n: Notice) => Promise<void>) | undefined, fallback: (line: string) => void): Promise<void> {
  const instead = (): void => {
    if (n.message) fallback(n.message);
  };
  if (!emit) return instead();
  try {
    await emit(n);
  } catch {
    instead();
  }
}

/**
 * The status line for the prompt's footer (#999): sent when the text changes and when a TUI part attaches, not on every flush. A status
 * that goes away is sent as an empty text, so the footer clears; a status that was never there is not sent at all.
 */
export class StatusRelay {
  private current = '';
  constructor(public send?: (s: { text: string }) => Promise<void>) {}
  push(text: string | null): void {
    const next = text ?? '';
    if (next === this.current) return;
    this.current = next;
    this.emit();
  }
  /** A TUI part attached: it gets the current text, when there is one. */
  attached(): void {
    if (this.current) this.emit();
  }
  private emit(): void {
    void this.send?.({ text: this.current }).catch(() => undefined);
  }
}

/** How long a toast that is not an Admin callout is taken to stay up, when it names no time (the host's own default is about this). */
const OTHER_TOAST_MS = 5000;
const RESHOW_GAP_MS = 300;

/** The longest a request's toast is kept, seen or not, so the keeping ends even while other toasts keep covering it (#1761). */
const REQUEST_KEPT_MS = 5 * 60_000;

/** A request toast that is kept (#1761): the requests in it that are still open, the time it has left to be seen, and when it is let go whatever that is. */
interface KeptRequest {
  n: NoticeEvent;
  parts: NonNullable<NoticeEvent['requests']>;
  left: number;
  until: number;
}

/**
 * The TUI part's toasts. The host shows one toast at a time: a new one replaces the one up (found in a live run, where the connection's status toast, 14 ms behind
 * an Admin callout, replaced it). The Admin callout is the one thing the person must see (#1051), so any other toast is shown as it comes, and the callout is shown
 * again, for the time it has left, once the last of them has had its time.
 *
 * A request's toast is the only place its words are (#1761), so it is brought back too, after the callouts. What counts for it is the time it was seen, so a toast that
 * covers it takes none of its time. A request that closed leaves it, and it is let go with its last one, or after `REQUEST_KEPT_MS`. Raised while a callout has time
 * left, it is shown for an ordinary toast's time, so the callout loses no more to it than to any other toast, and the rest comes after the callout.
 */
export class ToastKeeper {
  private readonly admin: { n: NoticeEvent; until: number }[] = [];
  private requests: KeptRequest[] = [];
  /** The request toast that is up now, and since when. */
  private up: { r: KeptRequest; since: number } | null = null;
  private generation = 0;

  constructor(
    private readonly show: (n: NoticeEvent) => void,
    private readonly now: () => number,
    private readonly later: (ms: number, fn: () => void) => void,
  ) {}

  offer(n: NoticeEvent): void {
    if (n.closed) return this.close(n.closed);
    const now = this.now();
    if (n.requests) {
      const r = { n, parts: n.requests, left: n.duration ?? OTHER_TOAST_MS, until: now + REQUEST_KEPT_MS };
      this.requests.push(r);
      return this.putRequest(r, now);
    }
    // The callout this one takes the place of (#1460) is not brought back.
    if (n.replaces) {
      const old = this.admin.findIndex((a) => a.n.id === n.replaces);
      if (old !== -1) this.admin.splice(old, 1);
    }
    if (n.admin) this.admin.push({ n, until: now + (n.duration ?? ADMIN_NOTICE_TOAST_MS) });
    this.put(n, now, n.duration ?? (n.admin ? ADMIN_NOTICE_TOAST_MS : OTHER_TOAST_MS));
  }

  private close(ids: string[]): void {
    for (const r of this.requests) r.parts = r.parts.filter((p) => !ids.includes(p.id));
    this.requests = this.requests.filter((r) => r.parts.length > 0);
  }

  /** Shows a toast now and, while something is kept, comes back once it has had `ms` to show the next kept one. */
  private put(n: NoticeEvent, now: number, ms: number): void {
    this.settle(now);
    const mine = ++this.generation;
    this.show(n);
    if (!this.live(now) && this.requests.length === 0) return;
    this.later(ms + RESHOW_GAP_MS, () => {
      if (mine === this.generation) this.next();
    });
  }

  private putRequest(r: KeptRequest, now: number): void {
    const message = joinToasts(r.parts.map((p) => ({ text: p.text, rank: TOAST_RANK.request })))!.text;
    this.put({ ...r.n, message, duration: r.left }, now, this.live(now) ? Math.min(r.left, OTHER_TOAST_MS) : r.left);
    this.up = { r, since: now };
  }

  /** The request toast that was up stops counting: the time it was seen comes off what it has left. */
  private settle(now: number): void {
    if (this.up) this.up.r.left -= now - this.up.since;
    this.up = null;
  }

  /** What comes back once a toast has had its time: the newest callout with time left, else the newest request toast with time left to be seen. */
  private next(): void {
    const at = this.now();
    this.settle(at);
    const callout = this.live(at);
    if (callout && callout.until - at > 1000) return this.put({ ...callout.n, duration: callout.until - at }, at, callout.until - at);
    this.requests = this.requests.filter((r) => r.left > 1000 && r.until > at);
    const r = this.requests.at(-1);
    if (r) this.putRequest(r, at);
  }

  /** The newest Admin toast with time left, or null. */
  private live(now: number): { n: NoticeEvent; until: number } | null {
    for (let i = this.admin.length - 1; i >= 0; i--) if (this.admin[i]!.until > now) return this.admin[i]!;
    this.admin.length = 0;
    return null;
  }
}

/** The settings window's `ui` with its toasts going through the keeper, so what one of them replaces is brought back (#1761). */
export function throughKeeper(ui: ConfigUi, keeper: ToastKeeper): ConfigUi {
  return { dialog: ui.dialog, router: ui.router, toast: { show: (o) => keeper.offer(o) } };
}

/** How many lines the board holds. */
const BOARD_LINES = 5;
/** How long a line stays on the board: twice the time the server hands a callout over, so it is there for as long as the reading is. */
const BOARD_KEEP_MS = 10 * 60_000;

/** The id of a count line the server made (`noticeFold.ts`): its start names what it counts. */
const SERVER_COUNT = /^(?:an|gn|pn|cr|cap)-more-/;

/**
 * The Admin callouts that stay in view (#1051). OpenCode has no transcript a plugin may write to without the model reading it, so a toast, which passes, is
 * backed by a board in the session screen that stays. Each line once, oldest first. Past its room only information lines leave it, counted in a last line; a warning, a critical line and a line with no
 * severity are never dropped (#1686), so the board grows past its room for them. A count line from the server takes the place of the earlier one of its source, so counts do not pile up.
 */
export class AdminBoard {
  private readonly rows = new Map<string, { text: string; at: number; info: boolean }>();
  /** When each folded line was added, so the count lasts as long as they would have. */
  private folded: number[] = [];

  constructor(
    private readonly keepMs = BOARD_KEEP_MS,
    private readonly max = BOARD_LINES,
  ) {}

  add(id: string, text: string, now: number, severity?: string, replaces?: string): void {
    if (replaces) this.rows.delete(replaces);
    if (this.rows.has(id)) return;
    const source = SERVER_COUNT.exec(id)?.[0];
    if (source) for (const old of this.rows.keys()) if (old.startsWith(source)) this.rows.delete(old);
    this.rows.set(id, { text, at: now, info: severity === 'info' });
    for (const [old, r] of this.rows) {
      if (this.rows.size <= this.max) break;
      if (!r.info) continue;
      this.rows.delete(old);
      this.folded.push(r.at);
    }
  }

  lines(now: number): string[] {
    for (const [id, r] of this.rows) if (now - r.at >= this.keepMs) this.rows.delete(id);
    this.folded = this.folded.filter((at) => now - at < this.keepMs);
    const lines = [...this.rows.values()].map((r) => r.text);
    if (this.folded.length) lines.push(`${this.folded.length} more notices are in the console.`);
    return lines;
  }
}
