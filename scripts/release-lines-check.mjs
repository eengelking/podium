#!/usr/bin/env node
// A release never ships a "next" release line (#1394, DECISIONS 84): the last entry of RELEASE_LINES
// (server/src/fleet/releaseLines.ts) must be the line of the version in package.json. ci.yml runs it on a PR into main and on a push
// to main; on development the list may run one line ahead, which scripts/versions.test.ts allows. Node loads the .ts file itself.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RELEASE_LINES, lineOf } from "../server/src/fleet/releaseLines.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE = `Usage: node scripts/release-lines-check.mjs   (npm run release:lines:check)

Fails (exit 1) unless the last entry of RELEASE_LINES in server/src/fleet/releaseLines.ts is the MAJOR.MINOR of the version in
package.json. For what is about to reach main: release-prep adds the release's line, or removes a next line it is not releasing.`;

/** What is wrong with the list for a release of `version`, or null when nothing is. */
export function releaseLinesProblem(version, lines = RELEASE_LINES) {
  const line = lineOf(version);
  if (line === null) return `The version in package.json, ${version}, is not MAJOR.MINOR.PATCH.`;
  if (lines.at(-1) === line) return null;
  return `RELEASE_LINES ends at ${lines.at(-1)}, but version ${version} is on the ${line} line. A release must end the list at its own line (server/src/fleet/releaseLines.ts).`;
}

/** Runs the command line `args`; returns the exit code and what to print to stdout and stderr. */
export function run(args, root = ROOT) {
  if (args.includes("--help") || args.includes("-h")) return { code: 0, out: USAGE };
  if (args.length) return { code: 1, err: `Unknown argument "${args[0]}".\n\n${USAGE}` };
  const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
  const problem = releaseLinesProblem(version);
  return problem ? { code: 1, err: problem } : { code: 0, out: `RELEASE_LINES ends at the line of version ${version}.` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { code, out, err } = run(process.argv.slice(2));
  if (out) console.log(out);
  if (err) console.error(err);
  process.exitCode = code;
}
