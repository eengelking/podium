// The callout an Admin's reading or stopping of the person's Podium conversation shows the person (#1034, PROJECT.md "An Admin Never Reads in Silence").
// It is one content-free sentence from Podium, shown to the person only (a toast and a transcript line, as each harness does them). It is never a prompt,
// a turn, a tool result or system text: the model does not need it and must not be handed it. No `$` here; the harnesses do the showing.
import type { AdminNotice } from './protocol.ts';
import { oneLine } from './peers.ts';
import { localStamp } from './tls/problems.ts';

const TEXT_MAX = 300;
/** How many ids are remembered to show each notice once; the server hands one over for a few minutes, so a short memory is enough. */
const SEEN_KEPT = 500;

/** Remembers which notices were shown, so a notice the server keeps handing over is shown once. */
export class AdminNoticeSeen {
  private readonly ids = new Set<string>();

  constructor(private readonly kept = SEEN_KEPT) {}

  /** Whether a notice was shown. */
  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** Marks a notice as shown, for a harness that is told when it was. */
  add(id: string): void {
    this.ids.add(id);
    for (const old of this.ids) {
      if (this.ids.size <= this.kept) break;
      this.ids.delete(old);
    }
  }

  /** The notices of a reply not shown before, oldest first. A line that takes an earlier one's place (#1460) marks that one as shown, so one still on its way is not said after it. */
  fresh(list: readonly AdminNotice[]): AdminNotice[] {
    const out: AdminNotice[] = [];
    for (const n of list) {
      if (typeof n.replaces === 'string') this.ids.add(n.replaces);
      if (this.ids.has(n.id)) continue;
      this.ids.add(n.id);
      out.push(n);
    }
    for (const id of this.ids) {
      if (this.ids.size <= this.kept) break;
      this.ids.delete(id);
    }
    return out;
  }
}

/** Whether a notice's `span` is a position inside its text: two whole numbers, the first before the second, the second no further than the end. */
const validSpan = (n: AdminNotice): n is AdminNotice & { span: [number, number] } =>
  Array.isArray(n.span) && n.span.length === 2 && Number.isInteger(n.span[0]) && Number.isInteger(n.span[1]) && n.span[0] >= 0 && n.span[0] < n.span[1] && n.span[1] <= n.text.length;

/**
 * The sentence, on one line. The server writes it whole, with a time in UTC, so a reporter that knows nothing more shows it as it is. When the notice says where its time is (`span`, #1434), the time
 * is told in this machine's local time instead, 12-hour with no zone, from the notice's own `at`. It is a position the server gave, and no text is searched for: a name that looks like a time or a
 * placeholder is left as it is.
 */
export const adminNoticeLine = (n: AdminNotice): string => oneLine(validSpan(n) ? `${n.text.slice(0, n.span[0])}${localStamp(n.at)}${n.text.slice(n.span[1])}` : n.text, TEXT_MAX);

/** The toast: it says whom it is from, since a toast stands alone. */
export const adminNoticeToast = (n: AdminNotice): string => `Podium: ${adminNoticeLine(n)}`;

/** How long the toast stays up: long enough to be read away from the keyboard. */
export const ADMIN_NOTICE_TOAST_MS = 60_000;
