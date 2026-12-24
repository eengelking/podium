#!/usr/bin/env node
// Decides whether a pull request changes documentation only, so CI can skip the jobs that cannot be affected by it (the PostgreSQL and
// MariaDB test jobs, the reporters' tests, the coverage run and the SonarCloud scan). The workflows keep triggering on every PR, because a
// required check that never starts blocks the merge; a small `changes` job runs this script and the heavy jobs read its output.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: git diff --name-only origin/<base>...HEAD | node scripts/ci-changed.mjs [--event <name>] [--base <branch>]
       node scripts/ci-changed.mjs [--event <name>] [--base <branch>] <file> [<file> ...]

Reads the changed file paths (one per line on stdin, or as arguments) and prints docs_only=true or docs_only=false, ready to append to
$GITHUB_OUTPUT. Exits 0 either way, and 2 for a bad argument.

docs_only is true only for a pull request into development (--event pull_request --base development) whose every changed file is
documentation: a Markdown file in docs/, in changelog.d/ (a changelog fragment, or its README) or at the repository root. Anything else is
false, and everything runs:
  - a push, a schedule, a manual run, and a pull request into main (a release or a hotfix) are never docs only
  - an empty list is never docs only
  - a file that is not Markdown is code, even in docs/ (docs/downloads/, docs/fixtures/)
  - a Markdown file under docs/standards/ (a test compares it to the app), docs/atlas/ (a test checks it against the code), docs/e2e/ and
    docs/images/ is code; so is one outside docs/, changelog.d/ and the root: .claude/, .github/, plugin/, scripts/, site/, demo/ and mockup/
When --event or --base is left out, the answer is false.`;

/** Folders of docs/ that tests outside the docs checks read, or that are not prose. A file in one of them is code. */
export const CODE_UNDER_DOCS = ["docs/standards/", "docs/atlas/", "docs/e2e/", "docs/fixtures/", "docs/images/", "docs/downloads/"];

/** The path as git prints it, with no leading ./ and with / as the separator. */
const clean = (p) => p.trim().replace(/\\/g, "/").replace(/^\.\//, "");

/** Whether one changed file is documentation. A path that is not Markdown, or that sits in a code folder, is not. */
export function isDoc(file) {
  const f = clean(file);
  if (!f.endsWith(".md")) return false;
  if (CODE_UNDER_DOCS.some((d) => f.startsWith(d))) return false;
  // A changelog fragment is prose: nearly every PR adds one, and only the changelog check in `npm test` (test-and-build) reads it.
  return f.startsWith("docs/") || !f.includes("/") || /^changelog\.d\/[^/]+$/.test(f);
}

/** The answer for an event, a base branch and the changed files. Fails safe: anything in doubt is false. */
export function docsOnly(event, base, files) {
  if (event !== "pull_request" || base !== "development") return false;
  const list = files.map(clean).filter(Boolean);
  return list.length > 0 && list.every(isDoc);
}

/** The command. Returns the exit status and writes through `out` and `err` so a test can read what it said. */
export function run(argv, stdin = () => readFileSync(0, "utf8"), out = console.log, err = console.error) {
  if (argv.includes("--help") || argv.includes("-h")) return out(USAGE), 0;
  const opts = {};
  const files = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--event" || a === "--base") {
      if (argv[i + 1] === undefined) return err(`${a} needs a value`), 2;
      opts[a.slice(2)] = argv[++i];
    } else if (a.startsWith("--")) return err(`Unknown option ${a}`), 2;
    else files.push(a);
  }
  const list = files.length ? files : stdin().split("\n");
  out(`docs_only=${docsOnly(opts.event, opts.base, list)}`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = run(process.argv.slice(2));
