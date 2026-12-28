// The product's release lines (major.minor) in order, oldest first, for the brain's three-version window (SPEC 13.7, DECISIONS 84).
// Order is the position in this list and never arithmetic on the numbers, because a major release does not follow a fixed minor.

/**
 * It starts at 1.8, the first release with the brain, which is the window's floor: a line below the list is refused. The last entry
 * is the line of the version in package.json (scripts/versions.test.ts). The change that starts the cycle of a new minor appends it, and a
 * release that turns out to be a major or a patch changes the last entry in release-prep (/podium-release).
 */
export const RELEASE_LINES: readonly string[] = ["1.8"];

/** The release line of a MAJOR.MINOR.PATCH version, or null when it is not one. */
export function lineOf(version: string | null | undefined): string | null {
  const m = /^(\d+)\.(\d+)\.\d+$/.exec(version ?? "");
  return m ? `${m[1]}.${m[2]}` : null;
}
