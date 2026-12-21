// What a session's reporter is handed of the callouts owed to its person (#1686): only lines the console shows as information fold into a count ("N more notices are in the console").
// A warning, a critical line and a line with no severity (an Admin's read or stop) is never folded. A reporter from before this keeps only the first 8 notices of a reply, so a longer reply puts
// what matters most first and a count in the 8th place, marked `legacy` so that a reporter that keeps more does not show it.
import type { AdminNotice } from './chatAdminNotices.js';
import { codeOf } from './requestReads.js';

/** The notices a reporter from before #1686 keeps of one reply. */
const OLD_REPORTER_KEEPS = 8;
/** The most notices a reply holds (`MAX_ADMIN_NOTICES` of `plugin/core/transport.ts`). */
export const NOTICES_MAX = 64;

const oldestFirst = (a: AdminNotice, b: AdminNotice): number => a.at - b.at || a.id.localeCompare(b.id);
const newestFirst = (a: AdminNotice, b: AdminNotice): number => oldestFirst(b, a);
const rank = (l: AdminNotice): number => (l.severity === 'critical' ? 0 : l.severity === 'info' ? 2 : 1);
const moreWords = (n: number): string => `${n} more notices are in the console.`;

/** The line that counts what was left out. Its id changes with what it counts, so a reporter shows it again when more was left out. */
const countLine = (prefix: string, rest: AdminNotice[], words: (n: number) => string): AdminNotice => ({ id: `${prefix}-more-${rest.length}-${codeOf(rest.map((l) => l.id).join('|'))}`, at: rest[0]!.at, text: words(rest.length) });

/**
 * The lines of one kind of notice, oldest first. Past `max`, the information lines that do not fit in the room the others leave are counted in one line; the others are all kept. A count of one is
 * never written, because it would take the place of the line it counts.
 */
export function foldInfo(lines: AdminNotice[], max: number, prefix: string, words: (n: number) => string): AdminNotice[] {
  if (lines.length <= max) return [...lines].sort(oldestFirst);
  const info = lines.filter((l) => l.severity === 'info').sort(newestFirst);
  const kept = lines.filter((l) => l.severity !== 'info');
  const rest = info.slice(Math.max(0, max - 1 - kept.length));
  if (rest.length < 2) return [...lines].sort(oldestFirst);
  const shown = [...kept, ...info.slice(0, info.length - rest.length)].sort(oldestFirst);
  return [...shown, countLine(prefix, rest, words)];
}

/** A whole reply's callouts, as one list in the order given. */
export function capReply(lines: AdminNotice[]): AdminNotice[] {
  if (lines.length <= OLD_REPORTER_KEEPS) return lines;
  const byWeight = [...lines].sort((a, b) => rank(a) - rank(b) || newestFirst(a, b));
  const fits = byWeight.length <= NOTICES_MAX ? byWeight : byWeight.slice(0, NOTICES_MAX - 1);
  const first = fits.slice(0, OLD_REPORTER_KEEPS - 1).sort(oldestFirst);
  const later = fits.slice(OLD_REPORTER_KEEPS - 1).sort(oldestFirst);
  if (fits.length < byWeight.length) later.push(countLine('cap', byWeight.slice(fits.length), moreWords));
  return [...first, { ...countLine('cap-old', byWeight.slice(first.length), moreWords), legacy: true }, ...later];
}
