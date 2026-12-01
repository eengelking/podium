// The brain's three-version window (SPEC 13.7, DECISIONS 84): the one exception to SPEC 6.8, where a mismatch only warns. Every brain
// call from a reporter is judged by it: the brain's tools, the sync protocol, `memory` mode, the per-prompt search and the outbox.
// Nothing else is: checkReporter (compat.ts) and its ranges are unchanged, and a reporter refused here still reports as before.
import { parseBuild } from "./parseBuild.js";
import { BRAIN_FLOOR, RELEASE_LINES, lineOf } from "./releaseLines.js";
import { canonicalReporterName, updateSentence } from "./reporterNames.js";

/** The server's own line and the two listed before it. */
const WINDOW = 3;

/** How a brain call is refused: the status and `code` of SPEC 13.11, and what to tell the person. */
interface BrainRefusal {
  status: 403;
  code: "reporter-too-old" | "server-too-old";
  error: string;
}

/** Whether `line`, which is not in the list, is numerically past `last`. The only arithmetic: a line the list does not hold has no position. */
function isPast(line: string, last: string): boolean {
  const [major, minor] = line.split(".").map(Number);
  const [lastMajor, lastMinor] = last.split(".").map(Number);
  return (major - lastMajor || minor - lastMinor) > 0;
}

/**
 * Null when the reporter may make a brain call. The server's own line is the last of `lines`. A reporter that sends a build (a commit
 * hash, so a development or nightly build) counts as the line listed after its version's line, when there is one. A missing or
 * unreadable version is too old. Every reporter is judged by the same list, whatever its name: unlike the report's warning, none is
 * left unchecked. The name only chooses the words that say how to update.
 */
export function brainRefusal(
  reporter: { name?: string | null; version?: string | null; build?: string | null },
  lines: readonly string[] = RELEASE_LINES,
): BrainRefusal | null {
  const tooOld: BrainRefusal = {
    status: 403,
    code: "reporter-too-old",
    error: `This reporter is older than the Podium brain supports. ${updateSentence(canonicalReporterName(reporter.name))}`,
  };
  const tooNew: BrainRefusal = {
    status: 403,
    code: "server-too-old",
    error: "This reporter is newer than this Podium server's brain supports: upgrade the Podium server.",
  };
  const line = lineOf(reporter.version);
  if (line === null) return tooOld;
  const server = lines.length - 1;
  let at = lines.indexOf(line);
  if (at === -1) return isPast(line, lines[server]) ? tooNew : tooOld;
  if (parseBuild(reporter.build) !== null) at = Math.min(at + 1, server);
  const oldest = Math.max(lines.indexOf(BRAIN_FLOOR), server - (WINDOW - 1));
  return at < oldest ? tooOld : null;
}
