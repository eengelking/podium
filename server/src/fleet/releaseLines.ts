// The product's release lines (major.minor) in order, oldest first, for the brain's three-version window (SPEC 13.7, DECISIONS 84).
// Order is the position in this list and never arithmetic on the numbers, because a major release does not follow a fixed minor.
// No imports, so scripts/release-lines-check.mjs can load it with Node alone.

/**
 * It starts at 1.7, the line before the floor, so that a development build of 1.7.2 counts as 1.8. The last entry is this server's own
 * line, and may be the next, unreleased one: /podium-pre-release adds it and release-prep confirms or removes it (/podium-release).
 */
export const RELEASE_LINES: readonly string[] = ["1.7", "1.8"];

/** The first release with the brain. The window never reaches below it. */
export const BRAIN_FLOOR = "1.8";

/** The release line of a MAJOR.MINOR.PATCH version, or null when it is not one. */
export function lineOf(version: string | null | undefined): string | null {
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(version ?? "");
  return m ? `${m[1]}.${m[2]}` : null;
}
