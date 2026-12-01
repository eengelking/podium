#!/usr/bin/env node
// Check docs/DEPRECATIONS.md against the version in package.json. A feature is removed within three minor releases of the one that
// announced it, and a release does not go out with a removal still listed as pending. The check reads the "Deprecated now" table.
// development carries the next release's number from the start of its cycle (DECISIONS 84), so a removal is due there while the work
// is still ahead: an overdue removal is a warning, and fails only with --release.
// Usage: node scripts/check-deprecations.mjs [--release] [--root <repo folder>]
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `Usage: node scripts/check-deprecations.mjs [--release] [--root <repo folder>]
Reads the "Deprecated now" table in docs/DEPRECATIONS.md (Feature, Announced, Removed, Use instead) and the version in package.json.
Always fails (exit 1) when a row's Announced or Removed is not MAJOR.MINOR, or when Removed is not after Announced or is more than
three minor releases later (or in another major).
A removal is overdue when Removed is at or before the current version: the feature must be gone and its row moved to "Removed".
An overdue removal prints a warning and passes, except with --release, which fails it. --release is for what is about to be released:
a PR into main, a push to main, and the release-prep branch.`;

export const MAX_MINORS = 3;
const VERSION = /^(\d+)\.(\d+)$/;

/** `"1.5"` as `[1, 5]`, or null when it is not MAJOR.MINOR. */
const parse = (s) => {
  const m = VERSION.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
};

/** The rows of the "Deprecated now" table, with the line each is on. */
export function deprecatedRows(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^##\s+Deprecated now\s*$/.test(l));
  if (start === -1) return null;
  const rows = [];
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) {
    if (!lines[i].startsWith("|")) continue;
    const cells = lines[i].split("|").slice(1, -1).map((c) => c.trim());
    if (cells.length < 4 || cells[0] === "Feature" || /^-+$/.test(cells[0].replace(/\s/g, ""))) continue;
    rows.push({ line: i + 1, feature: cells[0], announced: cells[1], removed: cells[2] });
  }
  return rows;
}

/**
 * What the check finds in the repository at `root`, as `file:line: message` lines: `errors` are wrong wherever they are found,
 * `overdue` are removals that are due, which only a release may not carry.
 */
export function deprecationProblems(root) {
  const file = "docs/DEPRECATIONS.md";
  const path = join(root, file);
  const errors = [];
  const overdue = [];
  if (!existsSync(path)) return { errors: [`${file}: the file is missing`], overdue };
  const rows = deprecatedRows(readFileSync(path, "utf8"));
  if (rows === null) return { errors: [`${file}: there is no "Deprecated now" section`], overdue };
  const current = parse(String(JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version).split(".").slice(0, 2).join("."));
  for (const r of rows) {
    const at = `${file}:${r.line}`;
    const a = parse(r.announced);
    const d = parse(r.removed);
    if (!a || !d) {
      errors.push(`${at}: ${r.feature}: Announced and Removed must each be MAJOR.MINOR, such as 1.5`);
      continue;
    }
    if (d[0] !== a[0]) errors.push(`${at}: ${r.feature}: removal in ${r.removed} is in another major than ${r.announced}; the policy covers minor releases only`);
    else if (d[1] <= a[1]) errors.push(`${at}: ${r.feature}: Removed ${r.removed} must be after Announced ${r.announced}`);
    else if (d[1] - a[1] > MAX_MINORS) errors.push(`${at}: ${r.feature}: Removed ${r.removed} is more than ${MAX_MINORS} minor releases after Announced ${r.announced}`);
    if (current && (current[0] > d[0] || (current[0] === d[0] && current[1] >= d[1]))) {
      overdue.push(`${at}: ${r.feature}: removal is due in ${r.removed} and the version is ${current.join(".")}; remove the feature and move its row to "Removed"`);
    }
  }
  return { errors, overdue };
}

export function run(argv, cwd) {
  if (argv.includes("--help") || argv.includes("-h")) return { code: 0, out: HELP };
  const i = argv.indexOf("--root");
  const root = i === -1 ? cwd : argv[i + 1];
  const release = argv.includes("--release");
  const { errors, overdue } = deprecationProblems(root);
  const failed = errors.length > 0 || (release && overdue.length > 0);
  const lines = [...errors, ...(release ? overdue : overdue.map((o) => `warning: ${o} (a release cannot go out like this)`))];
  if (!failed) lines.push(overdue.length ? `docs/DEPRECATIONS.md: ${overdue.length} removal(s) overdue, a warning outside a release` : "docs/DEPRECATIONS.md agrees with the version");
  return { code: failed ? 1 : 0, out: lines.join("\n") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { code, out } = run(process.argv.slice(2), process.cwd());
  console.log(out);
  process.exit(code);
}
