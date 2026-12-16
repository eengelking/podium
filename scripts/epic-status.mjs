#!/usr/bin/env node
// Where an epic stands, worked out from GitHub and the worktrees rather than from the epic's own DONE column alone: each child's
// real state, whether it is claimed (a worktree or an open PR carries its number), what it waits for, and where the epic's table
// and checklist disagree with GitHub. Read only. The epic is a tracking issue whose body holds an "Order of work" table (a
// column of issues and one of "Depends on") and a checklist of `- [ ] #N` lines (the format is in the podium-epic-create skill, and the podium-epic-work skill reads it).
// Usage: node scripts/epic-status.mjs <epic-number> [--json] [--repo owner/name]
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HELP = `Usage: node scripts/epic-status.mjs <epic-number> [--json] [--repo owner/name]
Reads the epic's body and says, for each child issue in every table that has an Issue (or Child) column and a Depends on column:
  DONE         the issue is closed (also when closed as not planned: check that by hand)
  IN PROGRESS  open and claimed: a worktree, an open PR or a branch pushed to origin has its number in the branch name
  READY        open, unclaimed, and every issue it depends on is closed
  BLOCKED      open, unclaimed, and something it depends on is still open (named)
  DB SLOT      READY, but it has the db label and another db issue is claimed, so it waits (one db issue at a time)
Then lists drift: closed but not checked or not marked done in the epic, and open but marked done. Read only.
The status is a starting point. The epic's text (gates, mockups, open points, Serial rows) decides the rest.
  --json         print { children, drift } as JSON
  --repo R       the repo (default: the repo of the current folder, from gh)`;

/** The issue numbers named in a piece of text. */
export function refs(text) {
  return [...String(text).matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
}

/**
 * The children of an epic: one entry per issue in the issue column of every table that has an issue (or child) column and a
 * "depends on" column, and which of them the checklist ticks.
 * @param {string} body
 * @returns {{ children: { number: number, wave: string, depends: number[], serial: boolean, marked: boolean | null }[], checked: Set<number>, unchecked: Set<number> }}
 */
export function parseEpic(body) {
  const children = new Map();
  const lines = String(body).split(/\r?\n/);
  const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
  for (let i = 0; i + 1 < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i]) || !/^\s*\|[\s:|-]*$/.test(lines[i + 1])) continue;
    const head = cells(lines[i]).map((h) => h.toLowerCase());
    const col = (re) => head.findIndex((h) => re.test(h));
    const issue = col(/^(issue|child)$/);
    const dep = col(/^depends on/);
    if (issue < 0 || dep < 0) continue;
    const wave = col(/^wave$/);
    const par = col(/^parallel/);
    const done = col(/^done$/);
    for (let j = i + 2; j < lines.length && /^\s*\|/.test(lines[j]); j++) {
      const row = cells(lines[j]);
      const depends = refs(row[dep] ?? "");
      for (const number of refs(row[issue] ?? "")) {
        if (children.has(number)) continue;
        children.set(number, {
          number,
          wave: wave >= 0 ? (row[wave] ?? "") : "",
          depends: depends.filter((d) => d !== number),
          serial: par >= 0 ? /serial/i.test(row[par] ?? "") : false,
          marked: done >= 0 ? /\S/.test(row[done] ?? "") : null,
        });
      }
    }
  }
  const checked = new Set();
  const unchecked = new Set();
  for (const m of String(body).matchAll(/^[ \t]*[-*][ \t]+\[([ xX])\][ \t]+#(\d+)/gm)) (m[1] === " " ? unchecked : checked).add(Number(m[2]));
  return { children: [...children.values()], checked, unchecked };
}

/** Whether a branch or worktree name carries an issue number as one of its words: issue/1515-pin, hotfix/12-x, issue-1515-pin. */
export function claims(name, number) {
  return new RegExp(`(^|[/-])${number}([/-]|$)`).test(name);
}

/**
 * The status of each child.
 * @param {ReturnType<typeof parseEpic>} epic
 * @param {Map<number, { state: string, labels: string[], title: string }>} issues  every issue by number
 * @param {string[]} claimNames  branch names of the worktrees and of the open PRs
 */
export function classify(epic, issues, claimNames) {
  const info = (n) => issues.get(n) ?? { state: "UNKNOWN", labels: [], title: "" };
  const isDone = (n) => info(n).state === "CLOSED";
  const claimed = (n) => !isDone(n) && claimNames.some((c) => claims(c, n));
  const dbClaimed = epic.children.some((c) => claimed(c.number) && info(c.number).labels.includes("db"));
  const children = epic.children.map((c) => {
    const i = info(c.number);
    const open = c.depends.filter((d) => !isDone(d));
    let status = "READY";
    if (isDone(c.number)) status = "DONE";
    else if (claimed(c.number)) status = "IN PROGRESS";
    else if (open.length) status = "BLOCKED";
    else if (i.labels.includes("db") && dbClaimed) status = "DB SLOT";
    return { number: c.number, title: i.title, wave: c.wave, status, waitingFor: status === "BLOCKED" ? open : [], db: i.labels.includes("db"), serial: c.serial };
  });
  const drift = [];
  for (const c of epic.children) {
    const done = isDone(c.number);
    if (done && c.marked === false) drift.push(`#${c.number} is closed but its DONE cell in the table is empty`);
    if (!done && c.marked === true) drift.push(`#${c.number} is marked done in the table but is ${info(c.number).state.toLowerCase()}`);
    if (done && epic.unchecked.has(c.number)) drift.push(`#${c.number} is closed but its checklist box is not ticked`);
    if (!done && epic.checked.has(c.number)) drift.push(`#${c.number} is ticked in the checklist but is ${info(c.number).state.toLowerCase()}`);
  }
  return { children, drift };
}

/** The status as text, grouped by status so the next move is at the top. */
export function format(epicNumber, result) {
  const order = ["IN PROGRESS", "READY", "DB SLOT", "BLOCKED", "DONE"];
  const out = [`Epic #${epicNumber}: ${result.children.filter((c) => c.status === "DONE").length} of ${result.children.length} done`];
  for (const status of order) {
    const rows = result.children.filter((c) => c.status === status);
    if (!rows.length) continue;
    out.push("", `${status} (${rows.length})`);
    for (const c of rows) {
      const wait = c.waitingFor.length ? `  waits for ${c.waitingFor.map((n) => `#${n}`).join(", ")}` : "";
      out.push(`  #${c.number}${c.wave ? `  wave ${c.wave}` : ""}${c.db ? "  db" : ""}${c.serial ? "  serial" : ""}  ${c.title}${wait}`);
    }
  }
  out.push("", result.drift.length ? `Drift between the epic and GitHub (${result.drift.length}):` : "No drift between the epic and GitHub.");
  for (const d of result.drift) out.push(`  ${d}`);
  return out.join("\n");
}

/** The branch names that claim work: every worktree's branch, every open PR's head branch and every branch pushed to origin. */
export function claimNames(worktreePorcelain, prs, lsRemote = "") {
  const names = [];
  for (const l of String(worktreePorcelain).split(/\r?\n/)) {
    const m = /^branch refs\/heads\/(.+)$/.exec(l);
    if (m) names.push(m[1]);
    const w = /^worktree (.+)$/.exec(l);
    if (w) names.push(w[1].split("/").pop() ?? "");
  }
  for (const p of prs) names.push(p.headRefName ?? "");
  for (const l of String(lsRemote).split(/\r?\n/)) {
    const m = /\trefs\/heads\/(.+)$/.exec(l);
    if (m) names.push(m[1]);
  }
  return names;
}

const sh = (bin, args) => execFileSync(bin, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

/**
 * @param {string[]} argv
 * @param {{ gh?: (args: string[]) => string, git?: (args: string[]) => string, out?: (s: string) => void, err?: (s: string) => void }} [io]
 */
export function run(argv, io = {}) {
  const gh = io.gh ?? ((a) => sh("gh", a));
  const git = io.git ?? ((a) => sh("git", a));
  const out = io.out ?? ((s) => console.log(s));
  const err = io.err ?? ((s) => console.error(s));
  if (argv.includes("--help") || argv.includes("-h")) return out(HELP), 0;
  const flag = argv.indexOf("--repo");
  const repo = flag >= 0 ? ["--repo", argv[flag + 1] ?? ""] : [];
  const epicNumber = argv.find((a, i) => /^\d+$/.test(a) && argv[i - 1] !== "--repo");
  if (!epicNumber) return err("epic-status: give the epic's issue number (see --help)"), 2;
  try {
    const body = JSON.parse(gh(["issue", "view", epicNumber, "--json", "body", ...repo])).body ?? "";
    const epic = parseEpic(body);
    if (!epic.children.length) return err(`epic-status: no table with an Issue column and a Depends on column in #${epicNumber}`), 1;
    const all = JSON.parse(gh(["issue", "list", "--state", "all", "--limit", "2000", "--json", "number,state,title,labels", ...repo]));
    const issues = new Map(all.map((i) => [i.number, { state: i.state, title: i.title, labels: (i.labels ?? []).map((l) => l.name) }]));
    const prs = JSON.parse(gh(["pr", "list", "--state", "open", "--limit", "200", "--json", "headRefName", ...repo]));
    let remote = "";
    try {
      remote = git(["ls-remote", "--heads", "origin"]);
    } catch {
      // offline or no origin: a pushed branch cannot be seen, and the worktrees and open PRs still count
    }
    const result = classify(epic, issues, claimNames(git(["worktree", "list", "--porcelain"]), prs, remote));
    out(argv.includes("--json") ? JSON.stringify(result) : format(epicNumber, result));
    return 0;
  } catch (e) {
    return err(`epic-status: ${e instanceof Error ? e.message : e}`), 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = run(process.argv.slice(2));
