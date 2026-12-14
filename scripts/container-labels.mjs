#!/usr/bin/env node
// The labels every container, volume, network and image the test scripts create carries (#1619): the issue, the branch and the worktree
// they were made for, so scripts/podman-sweep.mjs can tell whose an object is. One place derives them; scripts/e2e-up.sh, db-servers.sh
// and any other script that creates something take them from here and never parse a branch themselves.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gitBin } from "./git-bin.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export const LABEL_ISSUE = "dev.podium.issue";
export const LABEL_BRANCH = "dev.podium.branch";
export const LABEL_WORKTREE = "dev.podium.worktree";

const HELP = `Usage: node scripts/container-labels.mjs [--flags | --shell | --json | --issue] [--cwd DIR]

Prints the labels for what a script creates in a container engine: ${LABEL_ISSUE} (the issue number from an
issue/<n>-slug, review/<n>-slug or hotfix/<n>-slug branch, "none" when the branch has no number; PODIUM_ISSUE overrides it),
${LABEL_BRANCH} and ${LABEL_WORKTREE} (the absolute path of the checkout).

  --flags   the arguments for the engine's run, create, build, volume create and network create commands, on one line (the default)
  --shell   bash: PODIUM_LABELS=(--label k=v ...) and PODIUM_ISSUE=<n>, for eval
  --json    the three labels as an object
  --issue   the issue number alone
  --cwd DIR the checkout to read, default the one this script is in`;

/** The issue a branch is for: the number after issue/, review/ or hotfix/, else "none". PODIUM_ISSUE (a number or "none") overrides it. */
export function issueOf(branch, env = {}) {
  const forced = String(env.PODIUM_ISSUE ?? "").trim();
  if (/^(\d+|none)$/.test(forced)) return forced;
  return /^(?:issue|review|hotfix)\/(\d+)(?:-|$)/.exec(String(branch ?? ""))?.[1] ?? "none";
}

/** The three labels as an object. */
export function labelsFor({ branch, worktree, env = {} }) {
  return { [LABEL_ISSUE]: issueOf(branch, env), [LABEL_BRANCH]: branch || "none", [LABEL_WORKTREE]: worktree };
}

/** `--label k=v` for each label, as separate words. */
export function labelArgs(labels) {
  return Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]);
}

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** bash assignments: PODIUM_LABELS as an array of words and PODIUM_ISSUE. */
export function shellOf(labels) {
  return `PODIUM_LABELS=(${labelArgs(labels).map(q).join(" ")})\nPODIUM_ISSUE=${q(labels[LABEL_ISSUE])}`;
}

/** The checkout's branch and top folder; a folder that is not a git checkout has branch "none" and is its own worktree. */
export function readCheckout(cwd, gitPath = gitBin()) {
  const git = (...a) => {
    const r = spawnSync(gitPath, ["-C", cwd, ...a], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : "";
  };
  const branch = git("branch", "--show-current") || (git("rev-parse", "--short", "HEAD") ? "detached" : "none");
  return { branch, worktree: git("rev-parse", "--show-toplevel") || resolve(cwd) };
}

/** The command. Returns the exit code. */
export function run(argv, { out = (s) => void process.stdout.write(`${s}\n`), env = process.env } = {}) {
  let mode = "--flags";
  let cwd = resolve(HERE, "..");
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      out(HELP);
      return 0;
    }
    if (["--flags", "--shell", "--json", "--issue"].includes(a)) mode = a;
    else if (a === "--cwd" && argv[i + 1]) cwd = resolve(argv[++i]);
    else throw new Error(`unknown argument "${a}" (see --help)`);
  }
  const labels = labelsFor({ ...readCheckout(cwd), env });
  out(mode === "--shell" ? shellOf(labels) : mode === "--json" ? JSON.stringify(labels) : mode === "--issue" ? labels[LABEL_ISSUE] : labelArgs(labels).join(" "));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = run(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`container-labels: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 2;
  }
}
