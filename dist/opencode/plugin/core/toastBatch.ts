// The toasts a reporter raises in one step, as one toast (#1157). A harness that keeps one waiting toast per plugin (Claude Code's notification bar: a newer toast takes the
// place of the plugin's own waiting one, and the engine says it gave way unseen) would otherwise show only the last of a reply's callouts. One toast holds every line, the
// weightiest first (a request, then critical, warning and ungraded lines), so none of them is the one that gives way. No `$` here; the harness raises the toast.

/**
 * How much a toast weighs: a lower rank is read first. A request comes before everything, a critical line included: a waiting message's text and a request's reason are
 * in its toast and in no other place in the terminal, and the bar cuts a toast at the terminal's width, while every callout has its own transcript line.
 */
export const TOAST_RANK = { request: 0, critical: 1, warning: 2, info: 3, status: 4 } as const;
export type ToastRank = (typeof TOAST_RANK)[keyof typeof TOAST_RANK];

/** An Admin callout's rank from its severity. A line with none (an Admin's read or stop) weighs as a warning, as the server ranks it (`noticeFold.ts`). */
export function rankOfSeverity(severity?: 'info' | 'warning' | 'critical'): ToastRank {
  if (severity === 'critical') return TOAST_RANK.critical;
  if (severity === 'info') return TOAST_RANK.info;
  return TOAST_RANK.warning;
}

export interface Toast {
  text: string;
  /** How long it stays; absent is the harness's default. */
  timeoutMs?: number;
}

interface Offered extends Toast {
  rank: ToastRank;
}

const PREFIX = 'Podium: ';
/** The characters a terminal draws of a toast. */
export const TOAST_DRAWN = 2000;

/** One line's words inside a joined toast: without its own `Podium: `, starting with a capital and ending a sentence. */
function body(text: string): string {
  const t = (text.startsWith(PREFIX) ? text.slice(PREFIX.length) : text).trim();
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?"')]$/.test(s) ? s : `${s}.`;
}

/**
 * The one toast for what was offered together, or null for nothing. One line is shown as it came. Several are one `Podium: ` toast, the weightiest first and in the order
 * offered within a rank, for the longest time any asked (a toast with no time counts as `defaultMs`). Lines that would pass what the terminal draws are counted at its end.
 */
export function joinToasts(offered: readonly Offered[], defaultMs = 4000): Toast | null {
  if (offered.length === 0) return null;
  const only = offered[0]!;
  if (offered.length === 1) return only.timeoutMs === undefined ? { text: only.text } : { text: only.text, timeoutMs: only.timeoutMs };
  const order = offered.map((t, i) => ({ t, i })).sort((a, b) => a.t.rank - b.t.rank || a.i - b.i);
  const parts: string[] = [];
  let length = PREFIX.length;
  let left = order.length;
  for (const { t } of order) {
    const part = body(t.text);
    const more = ` And ${left - 1} more.`;
    if (parts.length > 0 && length + 1 + part.length + (left > 1 ? more.length : 0) > TOAST_DRAWN) break;
    parts.push(part);
    length += (parts.length > 1 ? 1 : 0) + part.length;
    left--;
  }
  const text = `${PREFIX}${parts.join(' ')}${left > 0 ? ` And ${left} more.` : ''}`;
  const timeoutMs = Math.max(...offered.map((t) => t.timeoutMs ?? defaultMs));
  return { text, timeoutMs };
}

/**
 * Collects the toasts offered in one step and raises them as one, once the step is over (`soon` runs the raise after the code that is running now). A step is the
 * synchronous run that handles a reply, so a reply's callouts, requests and status lines are one toast; a later step raises its own. Each offer brings the way to raise
 * it (a harness's engine may only be named where it is called), and the last one offered raises the toast.
 */
export class ToastBatch {
  private offered: Offered[] = [];
  private raise: ((toast: Toast) => void) | null = null;

  constructor(private readonly soon: (fn: () => void) => void) {}

  add(text: string, rank: ToastRank, timeoutMs: number | undefined, raise: (toast: Toast) => void): void {
    if (this.offered.length === 0) this.soon(() => this.flush());
    this.offered.push(timeoutMs === undefined ? { text, rank } : { text, rank, timeoutMs });
    this.raise = raise;
  }

  /** Raises what was offered as one toast. */
  flush(): void {
    const toast = joinToasts(this.offered);
    const raise = this.raise;
    this.offered = [];
    this.raise = null;
    if (toast && raise) raise(toast);
  }
}
