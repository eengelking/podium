#!/usr/bin/env node
// Lists the mockups in mockup/ so an agent can reuse one instead of drawing a new page, and lints a mockup against the rules of /podium-mockup.
// Usage: node scripts/mockup-inventory.mjs [--find <word> ...] [--json] | --check <file> | --help
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitBin } from "./git-bin.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE = `mockup-inventory: what mockups exist, and whether one follows the rules.

  node scripts/mockup-inventory.mjs                 list every mockup: kind, last change, issues, title (boards first). Pages that exist only in
                                                    another worktree, or differ there, are listed too, marked [worktree name]: look there before
                                                    saying a page is missing or drawing a new one.
  node scripts/mockup-inventory.mjs --find chat     only the mockups about chat. Words match the START of a word in the file name, the title
                                                    or the first comment, so "memor" finds memories and "dm" does not find admin.
                                                    Repeat the flag to narrow: every word must match (--find chat --find end).
  node scripts/mockup-inventory.mjs --json          the same list as JSON
  node scripts/mockup-inventory.mjs --check <file>  lint one mockup: own :root, color literals, scrollbars, missing tokens.css, too many states or frames

Run it BEFORE drawing anything. One mockup per element: extend the one that exists. No match for all your words? Try fewer, or a synonym.`;

const words = (s) => (String(s).toLowerCase().match(/[a-z0-9]+/g) || []);

/** The words a mockup is known by: its file name, its title and the first comment in its head. */
export function tagWords(file, src) {
  const title = (src.match(/<title>([^<]*)<\/title>/) || [, ""])[1];
  const comment = (src.slice(0, 6000).match(/\/\*([\s\S]*?)\*\/|<!--([\s\S]*?)-->/) || [, "", ""]).slice(1).join(" ").slice(0, 700);
  return new Set([...words(file.replace(/\.html$/, "")), ...words(title), ...words(comment)]);
}

/** True when every needle is the start of one of the page's words. */
export function matchesAll(tags, needles) {
  return needles.every((n) => n.length >= 2 && [...tags].some((t) => t.startsWith(n)));
}

/** Turns the shell palette block of the board template into nothing, once each, so the palette itself is not reported. */
function withoutShellPalette(css) {
  let light = false, dark = false;
  return css
    .replace(/\.al-shell\s*\{[^}]*\}/g, (m) => (!light && /--al-bg:/.test(m) ? ((light = true), "") : m))
    .replace(/html\[data-theme="dark"\]\s*\.al-shell\s*\{[^}]*\}/g, (m) => (!dark && /--al-bg:/.test(m) ? ((dark = true), "") : m));
}

/** The text inside every <tag ...>...</tag>, found by searching and not by a pattern, so a closing tag such as </script > or </SCRIPT> still ends it. */
export function bodies(src, tag) {
  const lower = src.toLowerCase(), found = [];
  for (let at = lower.indexOf(`<${tag}`); at >= 0; ) {
    const start = lower.indexOf(">", at), end = start < 0 ? -1 : lower.indexOf(`</${tag}`, start);
    if (end < 0) break;
    found.push(src.slice(start + 1, end));
    at = lower.indexOf(`<${tag}`, end);
  }
  return found;
}

/** The markup with its comments, style elements and script elements removed. It searches again after every cut, so text that a cut joins into a new opener is removed too. */
export function stripBlocks(src) {
  let out = src;
  for (const [open, close] of [["<!--", "-->"], ["<style", "</style"], ["<script", "</script"]]) {
    for (let at = out.toLowerCase().indexOf(open); at >= 0; at = out.toLowerCase().indexOf(open)) {
      const end = out.toLowerCase().indexOf(close, at + open.length);
      if (end < 0) { out = out.slice(0, at); break; }
      const gt = close === "-->" ? end + 2 : out.indexOf(">", end);
      out = out.slice(0, at) + out.slice(gt < 0 ? out.length : gt + 1);
    }
  }
  return out;
}

/** The CSS without its selectors and at-rule preludes: whatever comes before a "{" is dropped, and a declaration is kept up to its ";" or "}". One pass, no pattern. */
export function declarationsOf(css) {
  let out = "", pending = "";
  for (const ch of css) {
    if (ch === "{") pending = "";
    else if (ch === "}" || ch === ";") { out += pending + ch; pending = ""; }
    else pending += ch;
  }
  return out + pending;
}

/** The rules of /podium-mockup that a script can check. Returns one sentence per finding. */
export function lintMockup(src, file) {
  const css = bodies(src, "style").join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const markup = stripBlocks(src);
  const findings = [];
  if (/:root\s*[{,]/.test(css)) findings.push("own :root block: colors are tokens from frontend/src/fleet/tokens.css (a board's shell palette lives on .al-shell, never :root)");
  const declarations = declarationsOf(withoutShellPalette(css)); // selectors dropped, so an id selector such as #cafe is not read as a color
  const lit = declarations.match(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g) || [];
  const attrs = markup.match(/(?:style="[^"]*|\b(?:fill|stroke|stop-color|color)=")(?:#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\))/g) || [];
  if (lit.length || attrs.length) findings.push(`color literal outside the shell palette (${[...new Set([...lit, ...attrs])].slice(0, 5).join(", ")}): use a var(--token)`);
  if (/overflow(-x|-y)?\s*:\s*(auto|scroll)/.test(css) || /style="[^"]*overflow(-x|-y)?\s*:\s*(auto|scroll)/.test(markup)) findings.push("overflow auto/scroll: only the page may scroll, nothing nested, vertical or horizontal");
  if (!/tokens\.css/.test(src)) findings.push("does not link frontend/src/fleet/tokens.css");
  if (!/aria-|role=/.test(src)) findings.push("no aria- or role= attributes: controls need names");
  if (!/light/.test(src) || !/narrow|400/.test(src)) findings.push("no way to see light and dark and a narrow width");
  if (/podium-align-/.test(basename(file)) && !/Copy/.test(src)) findings.push("a board with no Copy button");
  if (/claude\.ai\/code/.test(src)) findings.push("a Claude Code session link: not allowed anywhere");
  if (/\/Users\/\w/.test(src)) findings.push("a home-folder path in the file");
  const frames = Math.max(0, ...markup.split(/<section\b/).slice(1).map((s) => (s.match(/class="[^"]*\bal-frame\b/g) || []).length));
  if (frames > 8) findings.push(`${frames} app frames in one section: too many to compare; use a state switcher (at most five states), or split the section`);
  const groups = src.split(/<div class="al-states"/).slice(1).map((g) => (g.split(/<\/section>/)[0].match(/class="al-state"/g) || []).length);
  if (groups.some((n) => n > 5)) findings.push(`a state switcher with ${Math.max(...groups)} states: at most five per frame, then split the section or ask a question`);
  if (/REPLACE/.test(src)) findings.push("a REPLACE marker from the template is still in the file");
  return findings;
}

// git is run by its full path, found in fixed system folders and not on PATH (scripts/git-bin.mjs, Sonar S4036)
const lastChange = (f) => {
  try { return execFileSync(gitBin(), ["log", "-1", "--format=%cs", "--", f], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || "uncommitted"; } catch { return "unknown"; }
};

/** The mockup folders of the other worktrees of this repository: a mockup can sit there, uncommitted, and still be the page for its element. */
export function worktreeDirs(rootDir) {
  try {
    const out = execFileSync(gitBin(), ["worktree", "list", "--porcelain"], { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return out.split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice(9)).filter((p) => resolve(p) !== resolve(rootDir)).map((p) => join(p, "mockup")).filter((d) => existsSync(d));
  } catch { return []; }
}

/** Every mockup with its kind, its words and its last change. Boards first, then the newest. A label marks a page found in another worktree. */
export function readRows(dir, label = "") {
  return readdirSync(dir).filter((f) => f.endsWith(".html")).map((f) => {
    const src = readFileSync(join(dir, f), "utf8");
    const title = (src.match(/<title>([^<]*)<\/title>/) || [, ""])[1].replace(/^Podium:?\s*/i, "").trim();
    const issues = [...new Set([...src.slice(0, 4000).matchAll(/#(\d{3,5})\b/g)].map((m) => m[1]))].slice(0, 4);
    return { file: label ? `[${label}] mockup/${f}` : `mockup/${f}`, name: f, size: src.length, kind: f.startsWith("podium-align-") ? "board" : "mockup", changed: label ? "in a worktree" : lastChange(`mockup/${f}`), issues, title, tags: tagWords(f, src) };
  }).sort((a, b) => (a.kind === b.kind ? b.changed.localeCompare(a.changed) || a.file.localeCompare(b.file) : a.kind === "board" ? -1 : 1));
}

/** The command line. `rootDir` is the repository whose mockup/ folder is listed; the tests give it a temporary one. Returns the exit code. */
export function main(args, rootDir = root) {
  if (args.includes("--help") || args.includes("-h")) { console.log(USAGE); return 0; }
  const checkIdx = args.indexOf("--check");
  if (checkIdx >= 0) {
    const file = args[checkIdx + 1];
    if (!file) { console.error("--check needs a file"); return 2; }
    if (!existsSync(file)) { console.error(`no such file: ${file}`); return 2; }
    const findings = lintMockup(readFileSync(file, "utf8"), file);
    if (!findings.length) { console.log(`OK: ${file} (${statSync(file).size} bytes). The lint cannot see nesting from the app's stylesheets: also run the scroller probe in /podium-mockup, step 5.`); return 0; }
    console.log(`${findings.length} finding(s) in ${file}:`);
    findings.forEach((f, i) => console.log(` ${i + 1}. ${f}`));
    return 1;
  }
  const needles = args.flatMap((a, i) => (a === "--find" && args[i + 1] ? words(args[i + 1]) : []));
  const mine = readRows(join(rootDir, "mockup"));
  const have = new Map(mine.map((r) => [r.name, r.size]));
  const elsewhere = worktreeDirs(rootDir).flatMap((d) => readRows(d, basename(dirname(d)))).filter((r) => !have.has(r.name) || have.get(r.name) !== r.size);
  const rows = [...mine, ...elsewhere].filter((r) => !needles.length || matchesAll(r.tags, needles));
  if (args.includes("--json")) console.log(JSON.stringify(rows.map(({ tags, ...r }) => r), null, 2));
  else {
    rows.forEach((r) => console.log(`${r.kind.padEnd(6)} ${r.changed}  ${r.file}  ${r.issues.map((i) => "#" + i).join(" ")}  ${r.title}`));
    console.log(`${rows.length} mockup(s)${needles.length ? ` matching all of: ${needles.join(", ")}` : ""}`);
  }
  return 0;
}

// realpath on both sides, so the script also runs when it is reached through a symlinked scripts folder
const here = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(here)) process.exit(main(process.argv.slice(2)));
