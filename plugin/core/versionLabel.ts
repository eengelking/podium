// The one label for a version (#1394, DECISIONS 84). Committed files and the `version` field on the wire stay a plain X.Y.Z; the label is
// put together where it is shown, from the version, the build (the commit, with -dirty after it for local edits) and, for a nightly, its day:
//   release 1.8.0 · development 1.8.0-dev+a1b2c3d4 · with local edits 1.8.0-dev+a1b2c3d4.dirty · nightly 1.8.0-nightly.20261201+a1b2c3d4
// It imports nothing, so the server, the console and the reporters all use it.

/** The day a nightly was made, YYYYMMDD, as a real calendar day; null for anything else. */
export function parseNightly(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{8}$/.test(value)) return null
  const y = Number(value.slice(0, 4))
  const m = Number(value.slice(4, 6))
  const d = Number(value.slice(6, 8))
  const day = new Date(Date.UTC(y, m - 1, d))
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d ? value : null
}

/** The label of `version`: the number alone for a release, otherwise what kind of build it is and its commit. A version that is not X.Y.Z comes back unchanged. */
export function versionLabel(version: string, build: string | null | undefined, nightly: string | null | undefined): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) return version
  const found = typeof build === 'string' ? /^([0-9a-f]{7,40})(-dirty)?$/.exec(build.trim()) : null
  const day = parseNightly(nightly)
  const commit = found ? `+${found[1]}${found[2] ? '.dirty' : ''}` : ''
  if (day) return `${version}-nightly.${day}${commit}`
  return found ? `${version}-dev${commit}` : version
}

/** What the `/podium` command of every harness says about versions, the same line in each: the reporter's label, then the server's when a reply has told it. */
export function versionsLine(
  reporter: { version: string; build?: string | null; nightly?: string | null },
  server: { version: string | null; build?: string | null; nightly?: string | null },
): string {
  const mine = versionLabel(reporter.version, reporter.build, reporter.nightly)
  return `Versions: reporter ${mine}${server.version ? `, server ${versionLabel(server.version, server.build, server.nightly)}` : ''}`
}
