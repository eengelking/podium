#!/usr/bin/env node
// Opens a mockup in headless Chrome at 1440 px (dark and light) and 400 px, and reports every element that scrolls inside the page and any sideways
// scroll of the page itself. The lint of scripts/mockup-inventory.mjs reads text and cannot see nesting that comes from the app's own stylesheets;
// this does. It serves the repository over http on a free port (so ../frontend/ resolves), uses scripts/page-shot.mjs for the browser, and stops both.
// Usage: node scripts/mockup-probe.mjs <mockup/file.html> [--shots <folder>] | --help
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const run = promisify(execFile);

const USAGE = `mockup-probe: does a mockup scroll anywhere but the page?

  node scripts/mockup-probe.mjs mockup/podium-align-chat.html
  node scripts/mockup-probe.mjs mockup/podium-align-chat.html --shots /path/to/folder   also save the screenshots there, to open and look at

Checks the page at 1440 px dark, 1440 px light and 400 px narrow (?theme and ?w=narrow). Those two switches belong to boards built from the
template; an old page ignores them, so its "light" shot is dark and its narrow shot is only 400 px wide: use the page's own controls there. Prints each element that scrolls inside the page, and whether
the page scrolls sideways. Exits 1 when either is found. It needs Chrome (see scripts/page-shot.mjs) and takes about a minute.
Without --shots the screenshots go to a new private folder under the system temporary folder, and its path is printed.`;

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".woff2": "font/woff2" };
export const contentType = (p) => TYPES[extname(p).toLowerCase()] || "application/octet-stream";

/** The repository folder a mockup belongs to: the nearest folder above it that holds frontend/ (so ../frontend/ resolves), or null. */
export function findRoot(file, exists = existsSync) {
  for (let d = dirname(resolve(file)); d !== dirname(d); d = dirname(d)) if (exists(join(d, "frontend"))) return d;
  return null;
}

/** The file a request path maps to, inside the folder, or null when it would leave it. */
export function resolveRequest(rootDir, urlPath) {
  let clean;
  try { clean = decodeURIComponent(urlPath.split("?")[0]); } catch { return null; } // a malformed %-escape is a bad request, not a crash
  if (clean.includes("\0")) return null;
  const full = resolve(rootDir, "." + clean);
  return full === resolve(rootDir) || full.startsWith(resolve(rootDir) + sep) ? full : null;
}

/** Runs in the page: elements that scroll inside it, and whether the page itself scrolls sideways. */
export const probeExpression = `(() => { const s = [...document.querySelectorAll('*')].filter((e) => { const o = getComputedStyle(e); return /(auto|scroll)/.test(o.overflowY + o.overflowX) && (e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1); }).map((e) => e.tagName + '.' + String(e.className.baseVal ?? e.className)); return { scrollers: s, sideways: document.documentElement.scrollWidth > innerWidth }; })()`;

/** One line per problem, from the runs. */
export function summarize(runs) {
  const out = [];
  for (const r of runs) {
    for (const s of r.result.scrollers || []) out.push(`${r.label}: scrolls inside the page: ${s}`);
    if (r.result.sideways) out.push(`${r.label}: the page scrolls sideways`);
  }
  return out;
}

/** Serves the folder over http on a free port. Only a file inside the folder is sent: the path is checked here, once more, before it is read. */
export function serve(rootDir) {
  const base = resolve(rootDir) + sep;
  return new Promise((ok) => {
    const server = createServer((req, res) => {
      const f = resolveRequest(rootDir, req.url || "/");
      if (!f || !f.startsWith(base)) { res.writeHead(404).end(); return; }
      let body;
      try { body = readFileSync(f); } catch { res.writeHead(404).end(); return; } // a missing file, or a folder
      res.writeHead(200, { "content-type": contentType(f) }).end(body);
    });
    server.listen(0, "127.0.0.1", () => ok(server));
  });
}

/** Asynchronous on purpose: the server above lives in this process, and a blocking wait would stop it answering the browser. */
export async function shoot(url, width, evalJs, out) {
  const { stdout } = await run(process.execPath, [join(root, "scripts", "page-shot.mjs"), "--url", url, "--width", String(width), "--height", "900", "--out", out, "--eval", evalJs], { encoding: "utf8", timeout: 120000 });
  return JSON.parse(stdout.slice(0, stdout.lastIndexOf("saved ")));
}

/** Serves the page's repository, looks at the page in three ways with `shootFn`, and returns what scrolls. The tests give it a stand-in for the browser. */
export async function probe(file, shots, shootFn = shoot) {
  const repo = findRoot(file);
  if (!repo) return { error: `no folder with frontend/ above ${file}` };
  const rel = "/" + resolve(file).slice(resolve(repo).length + 1).split(sep).join("/");
  const server = await serve(repo);
  try {
    const base = `http://127.0.0.1:${server.address().port}${rel}`, name = rel.split("/").pop().replace(/\.html$/, "");
    const views = [
      { label: "1440 px dark", url: base, width: 1440 },
      { label: "1440 px light", url: `${base}?theme=light`, width: 1440 },
      { label: "400 px narrow", url: `${base}?theme=light&w=narrow`, width: 400 },
    ];
    const runs = [];
    for (const [i, v] of views.entries()) runs.push({ label: v.label, result: await shootFn(v.url, v.width, probeExpression, join(shots, `${name}-${i + 1}.png`)) });
    return { runs, problems: summarize(runs) };
  } finally { server.close(); }
}

/** The command line. Returns the exit code. */
export async function main(args, shootFn = shoot) {
  if (args.includes("--help") || args.includes("-h") || !args.length) { console.log(USAGE); return args.length ? 0 : 1; }
  const file = args[0], si = args.indexOf("--shots");
  if (!existsSync(resolve(file))) { console.error(`no such file: ${file}`); return 2; }
  const shots = si >= 0 ? resolve(args[si + 1]) : mkdtempSync(join(tmpdir(), "mockup-probe-"));
  mkdirSync(shots, { recursive: true });
  const r = await probe(file, shots, shootFn);
  if (r.error) { console.error(r.error); return 2; }
  console.log(r.problems.length ? r.problems.join("\n") : `OK: no scroller inside the page and no sideways scroll (${r.runs.length} runs). Screenshots: ${shots}`);
  return r.problems.length ? 1 : 0;
}

const here = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(here)) {
  main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
