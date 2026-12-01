#!/usr/bin/env node
// Builds the folder a harness's plugin is installed and zipped from (#927): dist/<harness>/, tracked in git on `main` (#983).
//
//   node scripts/plugin-build.mjs [claudecode] [opencode] [--out <dir>] [--with-tests] [--dev-stamp [--nightly YYYYMMDD]] [--check]
//
// Why a build at all: a plugin installed from a marketplace (git-subdir) is only its own folder, and an import that leaves that
// folder is refused. The source keeps each harness in plugin/<harness>/ and the code every harness shares in plugin/core/, with
// imports such as `../../core/git.ts`. The build lays the source tree out under the plugin's folder with no import rewritten:
//
// OpenCode (#855) has no Claude plugin manifest or hooks. Its folder is a package: package.json (version, and `main` pointing at the
// plugin entry), plugin/opencode/** and plugin/core/**. It is built with the others when none is named (#857), and --check and the
// zip and check scripts treat it the same way. The Git specifier that installs it from `main` names the folder:
// `#main::path:dist/opencode`.
//
//   dist/claudecode/
//     .claude-plugin/plugin.json      the manifest
//     types/                          the plugin API declarations the manifest names
//     hooks/hooks.json                generated: its `modules` entry points at the real register module in the tree below
//     plugin/claudecode/**            the harness's own source
//     plugin/core/**                  the shared source, including the TLS helper (plugin/core/tls/helper.mjs, run by path from the root)
//
// --dev-stamp (npm run plugin:build, never CI) also writes .claude-plugin/dev-build.json: the commit, tag and dirtiness of the checkout
// the build came from, so a reporter run from the built folder still shows `dev: <hash>` (#400). Without it nothing is stamped.
// A stamped build goes to dist-dev/ (git-ignored), never to dist/: dist/ is tracked and holds only the release build (#983).
// The nightly alone zips a stamped build, so its reporter says which commit it is (#1394, DECISIONS 84).
//
// A build that names no harness is a full build, and it empties the output folder first, so nothing from an earlier build can stay in
// the tracked dist/. A build that names a harness replaces only that harness's folder. `node scripts/plugin-dist-check.mjs` rebuilds
// in memory and fails when dist/ is not what the build produces; it gates every PR into `main`.
//
// The build then checks that the folder is self-contained (checkTree) and refuses to finish when it is not. The same bytes come
// from the same source tree: files are written in name order with a fixed mode and no timestamp. Only node builtins are used.
// podium-reporter-zip.mjs zips what this builds, and `npm run test:mod:claudecode` builds with --with-tests to .build-test/ for
// `claude plugin test`.
import { spawnSync } from "node:child_process";
import { gitBin } from "./git-bin.mjs";
import {
  existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE = `Usage: node scripts/plugin-build.mjs [claudecode] [opencode] [--out <dir>] [--with-tests] [--dev-stamp [--nightly YYYYMMDD]] [--check]

Builds dist/<harness>/ for each harness named: the folder a plugin is installed and zipped from.
  <harness>      claudecode or opencode. With none named, every harness that has its manifest:
                 .claude-plugin/plugin.json (claudecode) or package.json (opencode).
  --out <dir>    where to build (default: dist/ in the repo, or dist-dev/ with --dev-stamp). The harness's folder is <dir>/<harness>/
                 and is replaced. With no harness named and no --out, dist/ (dist-dev/ with --dev-stamp) is emptied first; a folder
                 named with --out is never emptied, only the harness folders in it are replaced.
  --with-tests   keep the *.test.ts files, so the harness's own test runner can run them (npm run test:mod:claudecode, test:mod:opencode).
  --dev-stamp    when the repo is a git checkout, write .claude-plugin/dev-build.json (commit, tag, dirty) so the mod shows
                 \`dev: <commit>\`. For a developer's own build and the nightly's: plugin-dist-check refuses a tree that has it, and so does the
                 zip script unless the nightly asks for it (--dev-stamped).
                 Without --out it builds into dist-dev/, never into the tracked dist/.
  --nightly <day>  with --dev-stamp: the day (YYYYMMDD, UTC) of the nightly this is, recorded in the stamp so the reporter says so.
  --check        build nothing; only run the self-containment check on the existing <out>/<harness>/ folders.
  -h, --help     this text.
Left out: *.test.ts (unless --with-tests), .DS_Store, node_modules, tsconfig.json and the types the typecheck script lays in
.claude-plugin/types/. The build fails on a symlink, an import that leaves the folder or names a missing file, a missing
plugin.json (opencode: package.json), and a hooks/hooks.json whose modules do not exist inside the folder.`;

/** The harnesses and where their source lives. Shared code is plugin/core, copied into every harness's tree. */
export const HARNESSES = ["claudecode", "opencode"];

/** The file that names a harness's version and marks its folder as a plugin: relative to plugin/<harness>/ and to dist/<harness>/. */
export function manifestPath(harness) {
  return harness === "opencode" ? "package.json" : ".claude-plugin/plugin.json";
}

/** The version in the manifest of the built or source folder `dir`, or null when the manifest is missing or has none. */
export function manifestVersion(dir, harness) {
  const text = readIfPresent(join(dir, ...manifestPath(harness).split("/")));
  if (!text) return null;
  try {
    const v = JSON.parse(text.toString("utf8")).version;
    return typeof v === "string" ? v : null;
  } catch {
    return null;
  }
}

const CODE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;
const SKIPPED_DIRS = new Set(["node_modules"]);

/** Whether a source file ships. */
export function included(rel, withTests = false) {
  const name = rel.split("/").at(-1);
  if (name === ".DS_Store") return false;
  // A test runner's configuration is for developing the plugin, not for running it (#971).
  if (name === "vitest.config.ts") return false;
  if (!withTests && name.endsWith(".test.ts")) return false;
  // A harness's test runner only lets a test import its own files and the harness API, not `node:` modules. A test that needs them
  // (a real temp folder, a child process, `openssl`) is named *.node.test.ts and runs under `npm run test:core` and the server suite.
  if (name.endsWith(".node.test.ts")) return false;
  return true;
}

/** Every file under `dir` as a path relative to it with forward slashes, in name order. Throws on a symlink. */
export function walk(dir, rel = "") {
  const out = [];
  const entries = readdirSync(join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isSymbolicLink()) throw new Error(`${join(dir, r)} is a symlink; a plugin folder must hold real files only.`);
    if (e.isDirectory()) {
      if (!SKIPPED_DIRS.has(e.name)) out.push(...walk(dir, r));
    } else out.push(r);
  }
  return out;
}

/** The bytes of a file, or null when it does not exist (one read, so nothing can change between a check and the use). */
export function readIfPresent(path) {
  try {
    return readFileSync(path);
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/** Where a stamped (developer's) build goes by default: a git-ignored folder, so the tracked dist/ never holds a dev stamp (#983). */
export const DEV_OUT = "dist-dev";

/** Whether `day` is a real calendar day written YYYYMMDD (the same rule as parseNightly in plugin/core/versionLabel.ts). */
export function isNightlyDay(day) {
  if (!/^\d{8}$/.test(day)) return false;
  const d = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8))));
  return d.toISOString().slice(0, 10).replaceAll("-", "") === day;
}

/** Runs git in `root`; the exit code and stdout, or a failure code when git cannot start. */
function gitIn(root, args) {
  const r = spawnSync(gitBin(), ["-C", root, ...args], { encoding: "utf8" });
  return { code: r.status ?? 128, out: r.stdout ?? "" };
}

/** The stamp of the checkout at `root`: { commit, tag, dirty }, or null when git cannot say. Output folders do not count as edits. */
export function devStamp(root = ROOT, git = (args) => gitIn(root, args)) {
  try {
    const head = git(["rev-parse", "--short=8", "HEAD"]);
    const commit = head.out.trim();
    if (head.code !== 0 || !commit) return null;
    const tag = git(["describe", "--exact-match", "--tags", "HEAD"]);
    const status = git(["status", "--porcelain", "--", ".", ":(exclude)dist-dev", ":(exclude).build-test", ":(exclude)dist-zips"]);
    if (status.code !== 0) return null;
    return { commit, tag: tag.code === 0 ? tag.out.trim() : "", dirty: status.out.trim() !== "" };
  } catch {
    return null;
  }
}

/** The files of `harness`'s built tree: a Map from path inside the tree to bytes, sorted by path. */
export function planTree(harness, { root = ROOT, withTests = false, stamp = /** @type {{ commit: string, tag: string, dirty: boolean, nightly?: string } | null} */ (null) } = {}) {
  if (!HARNESSES.includes(harness)) throw new Error(`Unknown harness "${harness}". Known: ${HARNESSES.join(", ")}.`);
  const src = join(root, "plugin", harness);
  const manifest = manifestPath(harness);
  if (!existsSync(join(src, ...manifest.split("/")))) {
    throw new Error(`plugin/${harness} has no ${manifest}, so there is nothing to build for ${harness}.`);
  }
  const files = new Map();
  const put = (name, data) => files.set(name, Buffer.isBuffer(data) ? data : Buffer.from(data));
  if (harness === "opencode") return planOpencode({ root, src, withTests, stamp, files, put });
  const nested = (prefix, dir, skip = () => false) => {
    for (const rel of walk(dir)) {
      if (included(rel, withTests) && !skip(rel)) put(`${prefix}/${rel}`, readFileSync(join(dir, rel)));
    }
  };

  // The harness's own files: manifest and types at the root, the rest where the source has them under plugin/<harness>/.
  const top = (rel) => rel === ".claude-plugin/plugin.json" || rel.startsWith("types/");
  for (const rel of walk(src)) {
    if (!included(rel, withTests)) continue;
    if (rel.startsWith(".claude-plugin/types/") || rel === "tsconfig.json") continue; // laid by the typecheck script / dev only
    if (rel === "hooks/hooks.json") continue; // handled below
    const bytes = readFileSync(join(src, rel));
    put(top(rel) ? rel : `plugin/${harness}/${rel}`, bytes);
  }

  // hooks/hooks.json: the source's modules, repointed from the source's hooks/ to the same files under plugin/<harness>/hooks/.
  const hooksJson = join(src, "hooks", "hooks.json");
  const hooksText = readIfPresent(hooksJson);
  if (hooksText) {
    const source = JSON.parse(hooksText.toString("utf8"));
    const modules = (source.modules ?? []).map((m) => {
      const inTree = posix.join("plugin", harness, "hooks", m);
      return posix.relative("hooks", inTree);
    });
    put("hooks/hooks.json", `${JSON.stringify({ ...source, modules }, null, 2)}\n`);
  }

  if (existsSync(join(root, "plugin", "core"))) nested("plugin/core", join(root, "plugin", "core"));

  if (stamp) put(".claude-plugin/dev-build.json", `${JSON.stringify(stamp)}\n`);

  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** OpenCode's tree: package.json at the root with `main` repointed at the entry in the tree, the harness's source, and the shared source. */
function planOpencode({ root, src, withTests, stamp, files, put }) {
  for (const rel of walk(src)) {
    if (!included(rel, withTests)) continue;
    if (rel === "tsconfig.json" || rel === "package.json") continue; // dev only / handled below
    put(`plugin/opencode/${rel}`, readFileSync(join(src, rel)));
  }
  const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
  // OpenCode finds a local plugin's entries through the package's name and `exports` (`.` is the server part, `./tui` the TUI part, #858); `main` is kept for tools that read it.
  put("package.json", `${JSON.stringify({ ...pkg, main: "plugin/opencode/index.ts", exports: { ".": "./plugin/opencode/index.ts", "./tui": "./plugin/opencode/tui.ts" } }, null, 2)}\n`);
  const core = join(root, "plugin", "core");
  if (existsSync(core)) for (const rel of walk(core)) if (included(rel, withTests)) put(`plugin/core/${rel}`, readFileSync(join(core, rel)));
  if (stamp) put(".claude-plugin/dev-build.json", `${JSON.stringify(stamp)}\n`);
  return new Map([...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Every relative module specifier a source file names (static import and export-from, side-effect import, import("literal")). */
export function relativeSpecifiers(text) {
  const found = new Set();
  const patterns = [
    /^[ \t]*(?:import|export)\s[^'";]*?\bfrom\s*['"](\.{1,2}(?:\/[^'"]*)?)['"]/gm,
    /^[ \t]*import\s*['"](\.{1,2}(?:\/[^'"]*)?)['"]/gm,
    /\bimport\s*\(\s*['"](\.{1,2}(?:\/[^'"]*)?)['"]\s*\)/g,
  ];
  for (const p of patterns) for (const m of text.matchAll(p)) found.add(m[1]);
  return [...found];
}

/** The file inside `dir` that `spec` names from `fromRel` (a file in the tree), or null when none exists. */
function resolveSpecifier(dir, fromRel, spec) {
  const base = posix.join(posix.dirname(fromRel), spec);
  if (base.startsWith("../") || base === "..") return { outside: true, target: base };
  for (const candidate of [base, ...[".ts", ".mts", ".js", ".mjs", ".cjs", ".json"].map((e) => base + e), ...["index.ts", "index.js", "index.mjs"].map((i) => `${base}/${i}`)]) {
    const p = join(dir, ...candidate.split("/"));
    if (existsSync(p) && lstatSync(p).isFile()) return { outside: false, target: candidate };
  }
  return { outside: false, target: null, wanted: base };
}

/** Problems with an OpenCode folder's package.json: valid JSON, a version, and a `main` that names a file in the folder. */
function checkOpencodeManifest(dir, files) {
  try {
    const m = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const problems = [];
    if (typeof m.version !== "string") problems.push("package.json has no version.");
    if (typeof m.main !== "string" || !files.includes(m.main)) problems.push("package.json main does not name a file in the folder.");
    const entry = m.exports?.["."];
    if (typeof m.name !== "string" || typeof entry !== "string" || !files.includes(entry.replace(/^\.\//, ""))) {
      problems.push("package.json needs a name and an exports entry for \".\" that names a file in the folder (OpenCode loads a local plugin through them).");
    }
    return problems;
  } catch {
    return ["package.json is not valid JSON."];
  }
}

/** Problems with a Claude Code plugin's manifest and hooks. */
function checkClaudeManifest(dir, files) {
  const problems = [];
  if (!files.includes(".claude-plugin/plugin.json")) problems.push(".claude-plugin/plugin.json is missing.");
  else {
    try {
      const m = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8"));
      if (typeof m.version !== "string") problems.push(".claude-plugin/plugin.json has no version.");
    } catch {
      problems.push(".claude-plugin/plugin.json is not valid JSON.");
    }
  }
  if (files.includes("hooks/hooks.json")) {
    let modules;
    let valid = true;
    try {
      modules = JSON.parse(readFileSync(join(dir, "hooks", "hooks.json"), "utf8")).modules;
    } catch {
      valid = false;
      problems.push("hooks/hooks.json is not valid JSON.");
    }
    if (valid) {
      if (!Array.isArray(modules) || modules.length === 0 || modules.some((m) => typeof m !== "string")) {
        problems.push("hooks/hooks.json needs a non-empty modules array of strings.");
      } else {
        for (const m of modules) {
          const target = posix.join("hooks", m);
          if (target.startsWith("../")) problems.push(`hooks/hooks.json module ${m} leaves the plugin's folder.`);
          else if (!existsSync(join(dir, ...target.split("/"))) || !lstatSync(join(dir, ...target.split("/"))).isFile()) {
            problems.push(`hooks/hooks.json module ${m} does not exist in the folder.`);
          }
        }
      }
    }
  } else problems.push("hooks/hooks.json is missing.");
  return problems;
}

/** Problems with the built folder `dir`: empty when it is self-contained and complete. */
export function checkTree(dir) {
  const problems = [];
  if (!existsSync(dir)) return [`${dir} does not exist; run node scripts/plugin-build.mjs first.`];
  let files;
  try {
    files = walk(dir);
  } catch (e) {
    return [e.message];
  }
  // A symlink can also be a dangling one that readdir lists as a link; walk() throws on every link, so only real files remain.
  if (!files.includes(".claude-plugin/plugin.json") && files.includes("package.json")) problems.push(...checkOpencodeManifest(dir, files));
  else problems.push(...checkClaudeManifest(dir, files));
  for (const rel of files.filter((f) => CODE.test(f))) {
    for (const spec of relativeSpecifiers(readFileSync(join(dir, ...rel.split("/")), "utf8"))) {
      const r = resolveSpecifier(dir, rel, spec);
      if (r.outside) problems.push(`${rel} imports ${spec}, which leaves the plugin's folder.`);
      else if (!r.target) problems.push(`${rel} imports ${spec}, but ${r.wanted} is not in the folder.`);
    }
  }
  return problems;
}

/** Builds `harness` into `<outDir>/<harness>/` (replacing it), checks it, and returns the folder and its files. Throws on a problem. */
export function buildHarness(harness, { root = ROOT, outDir = join(root, "dist"), withTests = false, stamp = false, nightly = null } = {}) {
  const found = stamp ? devStamp(root) : null;
  const files = planTree(harness, { root, withTests, stamp: found && nightly ? { ...found, nightly } : found });
  const dir = resolve(outDir, harness);
  rmSync(dir, { recursive: true, force: true });
  for (const [name, data] of files) {
    const p = join(dir, ...name.split("/"));
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, data, { mode: 0o644 });
  }
  const problems = checkTree(dir);
  if (problems.length) {
    throw new Error(`The ${harness} build is not self-contained:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  }
  return { dir, files: [...files.keys()] };
}

/**
 * Removes everything inside `dir` and keeps `dir` itself; a folder that does not exist is left alone. Refuses the repo root `root`, a
 * folder above it, plugin/ or .git (or a folder inside them) and a folder that holds either, so a wrong --out cannot empty the checkout.
 */
export function emptyDir(dir, root = ROOT) {
  const target = resolve(dir);
  const repo = resolve(root);
  const contains = (outer, inner) => inner === outer || inner.startsWith(outer.endsWith(sep) ? outer : outer + sep);
  const protectedPaths = [join(repo, "plugin"), join(repo, ".git")];
  if (contains(target, repo) || protectedPaths.some((p) => contains(p, target)) || existsSync(join(target, "plugin")) || existsSync(join(target, ".git"))) {
    throw new Error(`Refusing to empty ${target}: it is the repo root, a folder above it, plugin/ or .git or a folder inside them, or it holds plugin/ or .git. Name an output folder with --out.`);
  }
  if (!existsSync(target)) return;
  for (const name of readdirSync(target)) rmSync(join(target, name), { recursive: true, force: true });
}

/** Harnesses to build when none is named: those with their manifest (plugin.json, or package.json for opencode). */
export function defaultHarnesses(root = ROOT) {
  return HARNESSES.filter((h) => existsSync(join(root, "plugin", h, ...manifestPath(h).split("/"))));
}

/** Runs the command line `args`; returns the exit code and what to print to stdout and stderr. */
export function run(args, root = ROOT) {
  if (args.includes("--help") || args.includes("-h")) return { code: 0, out: USAGE };
  const named = [];
  let outDir = null;
  let withTests = false;
  let checkOnly = false;
  let stamp = false;
  let nightly = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--out") {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) return { code: 1, err: `--out needs a value.\n\n${USAGE}` };
      outDir = resolve(v);
    } else if (a === "--with-tests") withTests = true;
    else if (a === "--dev-stamp") stamp = true;
    else if (a === "--nightly") {
      nightly = args[++i] ?? "";
      if (!isNightlyDay(nightly)) return { code: 1, err: `--nightly needs a day written YYYYMMDD.\n\n${USAGE}` };
    }
    else if (a === "--check") checkOnly = true;
    else if (HARNESSES.includes(a)) named.push(a);
    else return { code: 1, err: `Unknown argument "${a}".\n\n${USAGE}` };
  }
  if (nightly !== null && !stamp) return { code: 1, err: `--nightly goes with --dev-stamp.\n\n${USAGE}` };
  // A stamped build is a developer's: it goes to the git-ignored dist-dev/, never into the tracked dist/ (#983).
  // Only the repo's own output folders are emptied (below); a folder named with --out is not ours, so only the harness folders in it are replaced.
  const ownOut = outDir === null;
  outDir ??= join(root, stamp ? DEV_OUT : "dist");
  const harnesses = named.length ? named : defaultHarnesses(root);
  if (harnesses.length === 0) return { code: 1, err: "No harness has its manifest (.claude-plugin/plugin.json, or package.json for opencode); nothing to build." };
  const out = [];
  try {
    // A full build starts from an empty folder (#983), so a file the source no longer produces cannot stay in dist/.
    if (!checkOnly && named.length === 0 && ownOut) emptyDir(outDir, root);
    for (const h of harnesses) {
      if (checkOnly) {
        const problems = checkTree(resolve(outDir, h));
        if (problems.length) return { code: 1, err: `The ${h} folder is not self-contained:\n${problems.map((p) => `  - ${p}`).join("\n")}` };
        out.push(`${h}: self-contained (${relative(process.cwd(), resolve(outDir, h)) || "."})`);
      } else {
        const r = buildHarness(h, { root, outDir, withTests, stamp, nightly });
        out.push(`${h}: ${r.files.length} files in ${r.dir.split(sep).join("/")}`);
      }
    }
  } catch (e) {
    return { code: 1, err: e.message };
  }
  return { code: 0, out: out.join("\n") };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { code, out, err } = run(process.argv.slice(2));
  if (out) console.log(out);
  if (err) console.error(err);
  process.exitCode = code;
}
