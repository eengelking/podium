import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCATIONS, anchorLines, buildTables, findStale, main, readRefs, readRows, render, repin } from "./atlas-functions.mjs";
import { gitBin } from "./git-bin.mjs";

const ROOT = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

// The page's source references, cut down: only "name: what it does" is a key function.
const KNOWN = ["hooks", "sse"];
// Every part in the table order needs an entry in REFS, so the fixture gives the others an empty one.
const others = LOCATIONS.flatMap(([, ids]) => ids).filter((id) => !KNOWN.includes(id)).map((id) => ` ${id}:[],`).join("\n");
const PAGE = `const pM="m/",pS="s/",pSF="sf/",pF="f/";
const REFS={
${others}
 hooks:[[pM+"state.ts",1,"newSession: creates the model"],[pM+"state.ts",2,"BACKOFF_MS: 1 s, 2 s"],[pM+"register.ts",3,"on('tool.call')"]],
 sse:[[pSF+"sse.ts",4,"class SseHub: the browser streams"],[pSF+"sse.ts",5,"maxClients: 100"],[pSF+"routes.ts",6,"GET /state"]]
};
`;

describe("readRows", () => {
  it("keeps 'name: what' and 'class Name: what', and drops constants, bare values and plain text", () => {
    const rows = readRows(PAGE).map((r) => `${r.kind}${r.name}${r.call}`);
    expect(rows).toEqual(["newSession", "class SseHub"]);
  });

  it("fails when a part on the page is missing from the table order", () => {
    expect(() => readRows(PAGE.replace(" hooks:[", " newpart:[],\n hooks:["))).toThrow(/newpart/);
  });

  it("fails when a part in the table order has gone from the page", () => {
    expect(() => readRows(PAGE.replace(" tx:[],", ""))).toThrow(/"tx"/);
  });
});

describe("buildTables", () => {
  it("groups rows under a heading per location, with the file named and the first letter capital", () => {
    const md = buildTables(readRows(PAGE));
    expect(md).toContain("### Reporter");
    expect(md).toContain("| Reporter | `newSession` | Creates the model. In `m/state.ts`. |");
    expect(md).toContain("| Server | `class SseHub` | The browser streams. In `sf/sse.ts`. |");
  });
});

describe("docs/atlas/ATLAS.md", () => {
  it("has the key functions the page names, written by scripts/atlas-functions.mjs", () => {
    expect(read("docs/atlas/ATLAS.md")).toBe(render(ROOT));
  });

  it("names only files and functions that are still in the code", () => {
    const rows = readRows(read("docs/atlas/podium-atlas.html"));
    expect(rows.length).toBeGreaterThan(50);
    expect(findStale(rows, ROOT)).toEqual([]);
  });

  it("has a row for every hook the reporter registers", () => {
    const doc = read("docs/atlas/ATLAS.md");
    const hooks = [...read("plugin/claudecode/hooks/register.ts").matchAll(/^ {2}on\('([\w.]+)'/gm)].map((m) => m[1]);
    expect(hooks.length).toBeGreaterThan(15);
    // A row: its Item cell holds the hook's name in backticks (a mention elsewhere in the text does not count).
    const row = (h: string) => new RegExp(`^\\| \\w+ \\| [^|]*\`${h.replaceAll(".", "\\.")}\``, "m");
    expect(hooks.filter((h) => !row(h).test(doc))).toEqual([]);
  });
});

describe("docs/atlas/podium-atlas.html", () => {
  it("says which version it was read at, and it is the version in package.json", () => {
    const page = read("docs/atlas/podium-atlas.html");
    const v = JSON.parse(read("package.json")).version as string;
    expect(page).toContain(`Reads from the repo at v${v}`);
    expect(page).toContain(`at version ${v}`);
  });
});

describe("readRefs", () => {
  it("reads each part's references as text: a prefix and a path, a bare path, and escaped quotes", () => {
    const refs = readRefs(`const pM="m/",pS="s/",pSF="sf/",pF="f/";\nconst REFS={\n a:[[pM+"x.ts",3,"f: says \\"hi\\""],["scripts/y.ts",4,"g: two"]],\n b:[],\n};`);
    expect(refs).toEqual({ a: [["m/x.ts", 3, 'f: says "hi"'], ["scripts/y.ts", 4, "g: two"]], b: [] });
  });

  it("does not run anything in the page", () => {
    const g = globalThis as { __ran?: boolean };
    readRefs(`const pM="m/",pS="s/",pSF="sf/",pF="f/";\nconst REFS={\n a:[[pM+"x.ts",1,(globalThis.__ran=true,"f: x")]],\n};`);
    expect(g.__ran).toBeUndefined();
  });

  it("fails when the page has no REFS list", () => {
    expect(() => readRefs("nothing here")).toThrow(/REFS/);
  });
});

describe("a description ending in a full stop", () => {
  it("gets one full stop, not two", () => {
    const md = buildTables([{ location: "Reporter", id: "hooks", file: "m/x.ts", kind: "", name: "f", call: "", what: "does x..." }]);
    expect(md).toContain("| Reporter | `f` | Does x. In `m/x.ts`. |");
  });
});

describe("the command line", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const quiet = () => ({ log: vi.spyOn(console, "log").mockImplementation(() => {}), err: vi.spyOn(console, "error").mockImplementation(() => {}) });
  // A copy of the page and the document, so a write cannot touch the repo's own.
  const copy = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-"));
    dirs.push(d);
    fs.mkdirSync(path.join(d, "docs/atlas"), { recursive: true });
    for (const f of ["docs/atlas/podium-atlas.html", "docs/atlas/ATLAS.md"]) fs.copyFileSync(path.join(ROOT, f), path.join(d, f));
    return d;
  };

  it("--help says how to use it and changes nothing", () => {
    const { log } = quiet();
    expect(main(["--help"])).toBe(0);
    expect(log.mock.calls[0]![0]).toContain("Usage: node scripts/atlas-functions.mjs");
  });

  it("--check passes on the repo as it is", () => {
    const { log } = quiet();
    expect(main(["--check"])).toBe(0);
    expect(log.mock.calls[0]![0]).toMatch(/^ok: \d+ key functions$/);
  });

  it("--check fails, and writes nothing, when the document is out of date", () => {
    const { err } = quiet();
    const d = copy();
    const doc = path.join(d, "docs/atlas/ATLAS.md");
    const stale = fs.readFileSync(doc, "utf8").replace("`redact`", "`redactX`");
    fs.writeFileSync(doc, stale);
    expect(main(["--check"], d)).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("out of date");
    expect(fs.readFileSync(doc, "utf8")).toBe(stale);
  });

  it("writes the document from the page", () => {
    const { log } = quiet();
    const d = copy();
    const doc = path.join(d, "docs/atlas/ATLAS.md");
    fs.writeFileSync(doc, fs.readFileSync(doc, "utf8").replace("`redact`", "`redactX`"));
    expect(main([], d)).toBe(0);
    expect(fs.readFileSync(doc, "utf8")).toBe(fs.readFileSync(path.join(ROOT, "docs/atlas/ATLAS.md"), "utf8"));
    expect(log.mock.calls[0]![0]).toMatch(/^wrote \d+ key functions/);
  });
});

describe("anchorLines", () => {
  const SOURCE = [
    "import { Hub } from './x';", // 1
    "// Hub is described here", // 2
    "new Hub();", // 3
    "export class Hub {", // 4
    "  private sweep(now: number) {", // 5
    "    version: 7,", // 6
    "router.get('/state', h);", // 7
    "  on('tool.call', h);", // 8
  ].join("\n");

  it.each([
    ["class Hub: the streams", [4]],
    ["sweep: ticks", [5]],
    ["migration 7: a table", [6]],
    ["step 7: a table, as migration 7", [6]],
    ["GET /api/fleet/state: the fleet", [7]],
    ["on('tool.call'), the main hook", [8]],
    ["gone: not there", []],
    ["GET /nowhere", []],
  ])("places %j", (text, lines) => {
    expect(anchorLines(text, SOURCE)).toEqual(lines);
  });

  it("does not take a longer route that ends the same way for one that is gone", () => {
    expect(anchorLines("DELETE /people/:id: gone", "r.delete('/tags/:id', h);")).toEqual([]);
  });

  it("matches a route parameter by its place, not its name", () => {
    expect(anchorLines("GET /brain/projects/:id/record: x", "r.get('/brain/projects/:projectId/record', h);")).toEqual([1]);
  });

  it("has nothing to look for in plain prose", () => {
    for (const text of ["listens on the socket", "class of its own", "403 refused", "HTTP only", "RETAIN_* settings"]) expect(anchorLines(text, SOURCE)).toBeNull();
  });

  it.each([
    ["sweepNow does it", [1]],
    ["RETAIN_MS settings", [2]],
    ["sweep() ticks", [3]],
    ["sweep", [3]],
  ])("takes the name %j starts with", (text, lines) => {
    expect(anchorLines(text, "const sweepNow = 1;\nconst RETAIN_MS = 1;\nfunction sweep() {}")).toEqual(lines);
  });

  it("falls back to a use of the name, never an import or a comment", () => {
    expect(anchorLines("Hub: x", "import { Hub } from './x';\n// Hub\nnew Hub();")).toEqual([3]);
  });
});

describe("repin", () => {
  const page = `const COMMIT="aaaaaaa";\nconst pM="m/",pS="s/",pSF="sf/",pF="f/";\nconst REFS={\n a:[[pM+"x.ts",9,"f: does"],["y.ts",2,"some prose"]],\n};`;
  const files: Record<string, string> = { "m/x.ts": "\nfunction f() {}", "y.ts": "one\ntwo" };

  it("moves each link to its line and points the page at the commit", () => {
    const out = repin(page, "bbbbbbb", (f: string) => files[f] ?? null);
    expect(out.problems).toEqual([]);
    expect(out.html).toContain('const COMMIT="bbbbbbb"');
    expect(out.html).toContain('[pM+"x.ts",2,"f: does"],["y.ts",2,"some prose"]');
  });

  it("reports a file the commit lacks, a name that is gone and a line past the end", () => {
    expect(repin(page, "bbbbbbb", () => null).problems).toHaveLength(2);
    expect(repin(page, "bbbbbbb", () => "x").problems).toEqual([
      'm/x.ts: nothing in bbbbbbb matches "f: does"',
      "y.ts:2: past the end of the file (some prose)",
    ]);
  });

  it("fails on a page with no pinned commit", () => {
    expect(() => repin("nothing", "bbbbbbb", () => null)).toThrow(/pinned commit/);
  });
});

describe("--pin", () => {
  const dirs: string[] = [];
  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });
  const quiet = () => ({ log: vi.spyOn(console, "log").mockImplementation(() => {}), err: vi.spyOn(console, "error").mockImplementation(() => {}) });
  const page = (commit: string, line: number) => `const COMMIT="${commit}";\nconst pM="m/",pS="s/",pSF="sf/",pF="f/";\nconst REFS={\n a:[["x.ts",${line},"f: does"]],\n};`;
  // Its own repository, so the test needs no history of this one (CI clones are shallow).
  const repo = () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-pin-"));
    dirs.push(d);
    const git = (...args: string[]) => execFileSync(gitBin(), ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: d, encoding: "utf8" }).trim();
    git("init", "-q");
    fs.writeFileSync(path.join(d, "x.ts"), "\nfunction f() {}\n");
    git("add", "x.ts");
    git("commit", "-q", "-m", "x");
    fs.mkdirSync(path.join(d, "docs/atlas"), { recursive: true });
    const file = path.join(d, "docs/atlas/podium-atlas.html");
    fs.writeFileSync(file, page("aaaaaaa", 9));
    return { d, file, head: git("rev-parse", "HEAD") };
  };

  it("pins the page, and --check-pin then passes", () => {
    quiet();
    const { d, file, head } = repo();
    expect(main(["--pin", head], d)).toBe(0);
    expect(fs.readFileSync(file, "utf8")).toBe(page(head, 2));
    expect(main(["--check-pin"], d)).toBe(0);
  });

  it("--check-pin fails on a link off its line and writes nothing", () => {
    const { err } = quiet();
    const { d, file, head } = repo();
    fs.writeFileSync(file, page(head, 9));
    expect(main(["--check-pin"], d)).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("off their lines");
    expect(fs.readFileSync(file, "utf8")).toBe(page(head, 9));
  });

  it("changes nothing for a commit the repository does not have", () => {
    const { err } = quiet();
    const { d, file } = repo();
    expect(main(["--pin", "deadbee"], d)).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("not in this repository");
    expect(fs.readFileSync(file, "utf8")).toBe(page("aaaaaaa", 9));
  });

  it("refuses anything but a commit id", () => {
    const { err } = quiet();
    expect(main(["--pin", "--oops"])).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("needs a commit");
  });

  it("refuses an unknown argument rather than writing the document", () => {
    const { err } = quiet();
    expect(main(["--pin=deadbee"])).toBe(1);
    expect(err.mock.calls[0]![0]).toContain("unknown argument");
  });
});
